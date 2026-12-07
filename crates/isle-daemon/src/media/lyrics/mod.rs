// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

//! Lyrics for the playing song, from the first of several services that has them: Unison
//! (Better Lyrics' community database), lrc.red, LRCLIB and KuGou, in that order; synced lines
//! from any of them before unsynced ones from any. Cached on disk so each song is only looked up
//! once (a song none has, once a week).

mod kugou;
mod lrclib;
mod lrcred;
mod unison;

use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use isle_core::lrc::LyricLine;
use isle_core::track::search_terms;
use log::{debug, warn};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use ureq::Body;
use ureq::http::Response;

use super::art::fnv1a;
use super::netease;
use crate::store::cache_dir;

const TIMEOUT: Duration = Duration::from_secs(10);
/// Who is asking, as the services ask to be told (lrc.red wants a way to get in touch).
pub(super) const USER_AGENT: &str = concat!(
    "Isle/",
    env!("CARGO_PKG_VERSION"),
    " (https://github.com/zickrian/isle; contact: https://github.com/zickrian/isle/issues)"
);
/// How far a result's length may differ from the track's, in seconds.
const DURATION_TOLERANCE: f64 = 3.0;
/// A service often answers "busy" (HTTP 503) or "slow down" (429) for a moment;
/// ask again this many times before giving up on it.
const BUSY_RETRIES: u32 = 2;
/// Wait before asking again, unless the server says (`Retry-After`), and the
/// most we wait however long it asks for.
const BUSY_WAIT: Duration = Duration::from_secs(1);
const BUSY_WAIT_MAX: Duration = Duration::from_secs(5);
/// A song no service had lyrics for is looked up again after this, as they may have been added.
const NOT_FOUND_RETRY: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// Nothing longer is a song (LRCLIB refuses the length with HTTP 400): a mix, a podcast or a stream.
const LONGEST_SONG_S: f64 = 3600.0;

/// What the lyrics page shows for the track.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LyricsStatus {
    /// No track is playing.
    #[default]
    None,
    Loading,
    /// Lines have times; highlight them as the song plays.
    Synced,
    /// Lines have no times (`time_ms` is -1).
    Plain,
    Instrumental,
    NotFound,
    /// A service could not be reached, e.g. while offline, and none had the lyrics. Never
    /// cached, and retried after a growing delay for as long as the track stays current.
    Error,
    /// A service answered but could not serve the lyrics right now (busy, rate limited or
    /// broken), and none had them. Never cached, and retried like [`Self::Error`].
    Unavailable,
    /// Looking lyrics up online is turned off in Settings.
    Off,
}

impl LyricsStatus {
    /// Whether the lookup failed and should be tried again later.
    pub fn is_failure(self) -> bool {
        matches!(self, Self::Error | Self::Unavailable)
    }
}

/// Where lyrics came from, to credit on the page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    pub name: String,
    pub url: String,
}

/// A track's lyrics as sent to the extension and kept in the cache.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Lyrics {
    /// Identifies the track these lyrics belong to.
    pub track: String,
    pub status: LyricsStatus,
    pub lines: Vec<LyricLine>,
    /// The service the lines (or the instrumental mark) came from; none for a status alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
}

/// What we know about a track for looking up its lyrics.
#[derive(Debug, Clone, PartialEq)]
pub struct TrackQuery {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub length_s: f64,
}

impl TrackQuery {
    /// One string per track, for the cache file name and to match lyrics to the track.
    pub fn key(&self) -> String {
        format!(
            "{}\u{1f}{}\u{1f}{}\u{1f}{:.0}",
            self.artist, self.title, self.album, self.length_s
        )
    }

    /// Lyrics with no lines, only a status, for this track.
    pub fn status(&self, status: LyricsStatus) -> Lyrics {
        Lyrics {
            track: self.key(),
            status,
            lines: Vec::new(),
            source: None,
        }
    }

    /// Whether a result `duration_s` long could be this track: unknown lengths rule nothing out.
    fn fits(&self, duration_s: Option<f64>) -> bool {
        self.length_s <= 0.0
            || duration_s
                .is_none_or(|duration| (duration - self.length_s).abs() <= DURATION_TOLERANCE)
    }
}

/// What a service had for the track: lines with times, lines without, or the word that it has none.
#[derive(Debug, Default, PartialEq)]
struct Found {
    synced: Vec<LyricLine>,
    plain: Vec<LyricLine>,
    instrumental: bool,
}

impl Found {
    fn is_empty(&self) -> bool {
        self.synced.is_empty() && self.plain.is_empty() && !self.instrumental
    }
}

/// Why a lookup failed, which decides what the island tells the user.
#[derive(Debug)]
enum Failure {
    /// The service could not be reached: offline, DNS, TLS, a timeout.
    Network(&'static str, ureq::Error),
    /// The service answered with an error, or with something we could not read.
    Service(String),
}

impl fmt::Display for Failure {
    /// The reason, for the log.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Network(service, err) => write!(f, "could not reach {service}: {err}"),
            Self::Service(message) => f.write_str(message),
        }
    }
}

impl Failure {
    /// Offline shows as an error; a refusing server as unavailable.
    fn status(&self) -> LyricsStatus {
        match self {
            Self::Network(..) => LyricsStatus::Error,
            Self::Service(_) => LyricsStatus::Unavailable,
        }
    }
}

/// One service: its name and page for the credit, and its lookup of a track by the cleaned
/// title and artist (see `isle_core::track::search_terms`).
struct Service {
    name: &'static str,
    url: &'static str,
    lookup: fn(&TrackQuery, &str, &str) -> Result<Option<Found>, Failure>,
}

impl Service {
    fn source(&self) -> Source {
        Source {
            name: self.name.into(),
            url: self.url.into(),
        }
    }
}

/// The services in the order they are asked. The first with synced lines wins; failing that, the
/// first with unsynced lines; failing that, one that calls the track instrumental.
const SERVICES: [Service; 4] = [
    Service {
        name: unison::NAME,
        url: unison::SITE,
        lookup: unison::lookup,
    },
    Service {
        name: lrcred::NAME,
        url: lrcred::SITE,
        lookup: lrcred::lookup,
    },
    Service {
        name: lrclib::NAME,
        url: lrclib::SITE,
        lookup: lrclib::lookup,
    },
    Service {
        name: kugou::NAME,
        url: kugou::SITE,
        lookup: kugou::lookup,
    },
];

/// Looks up lyrics, consulting the disk cache first; with `netease`, there too when none of the
/// main services has them. Blocking.
pub fn fetch(query: &TrackQuery, netease: bool) -> Lyrics {
    let (title, artist) = search_terms(&query.title, &query.artist);
    // Without an artist it is rarely a song (a browser tab called
    // "Instagram"), and searching would match any song of that name.
    if title.is_empty() || artist.is_empty() || query.length_s > LONGEST_SONG_S {
        return query.status(LyricsStatus::NotFound);
    }
    let cache = cache_path(query, "lyrics");
    let lyrics = match cached(&cache) {
        Some(cached) => cached,
        None => {
            let lyrics = match ask_each(query, &title, &artist) {
                Ok(lyrics) => lyrics,
                Err(err) => {
                    warn!("lyrics lookup failed: {err}");
                    return query.status(err.status());
                }
            };
            // Misses too, with the file's time saying when (see `cached`).
            store(&cache, &lyrics);
            lyrics
        }
    };
    if !netease || lyrics.status != LyricsStatus::NotFound {
        return lyrics;
    }
    // Its answers in a cache of their own: the main services' miss stays one with NetEase off again.
    let cache = cache_path(query, "lyrics-netease");
    if let Some(cached) = cached(&cache) {
        return cached;
    }
    match netease::lookup(query, &title, &artist) {
        Ok(found) => {
            let (status, lines, source) = match found {
                Some((status, lines)) => (
                    status,
                    lines,
                    Some(Source {
                        name: "NetEase".into(),
                        url: "https://music.163.com".into(),
                    }),
                ),
                None => (LyricsStatus::NotFound, Vec::new(), None),
            };
            let lyrics = Lyrics {
                track: query.key(),
                status,
                lines,
                source,
            };
            store(&cache, &lyrics);
            lyrics
        }
        // Not kept, so the song is asked for again when it next plays; the earlier answer stands.
        Err(err) => {
            warn!("NetEase lyrics lookup failed: {err}");
            lyrics
        }
    }
}

/// Keeps `lyrics` at `path`, for [`cached`].
fn store(path: &Path, lyrics: &Lyrics) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string(lyrics) {
        let _ = fs::write(path, json);
    }
    if let Some(dir) = path.parent() {
        crate::store::prune_newest(dir, crate::store::CACHED_SONGS);
    }
}

/// Asks the services in turn, stopping at the first with synced lines; the rest of what they
/// said decides otherwise. A failure counts only when no service had anything.
fn ask_each(query: &TrackQuery, title: &str, artist: &str) -> Result<Lyrics, Failure> {
    let mut answers: Vec<(&Service, Found)> = Vec::new();
    let mut failure = None;
    for service in &SERVICES {
        match (service.lookup)(query, title, artist) {
            Ok(Some(found)) if !found.synced.is_empty() => {
                debug!("{} has synced lyrics for {title} by {artist}", service.name);
                return Ok(with(query, LyricsStatus::Synced, found.synced, service));
            }
            Ok(Some(found)) if !found.is_empty() => answers.push((service, found)),
            Ok(_) => {}
            Err(err) => {
                warn!("{} lyrics lookup failed: {err}", service.name);
                failure.get_or_insert(err);
            }
        }
    }
    if let Some((service, found)) = answers
        .iter_mut()
        .find(|(_, found)| !found.plain.is_empty())
    {
        debug!("{} has plain lyrics for {title} by {artist}", service.name);
        return Ok(with(
            query,
            LyricsStatus::Plain,
            std::mem::take(&mut found.plain),
            service,
        ));
    }
    if let Some((service, _)) = answers.iter().find(|(_, found)| found.instrumental) {
        return Ok(with(query, LyricsStatus::Instrumental, Vec::new(), service));
    }
    match failure {
        Some(err) => Err(err),
        None => Ok(query.status(LyricsStatus::NotFound)),
    }
}

/// Lyrics from `service` for the track.
fn with(
    query: &TrackQuery,
    status: LyricsStatus,
    lines: Vec<LyricLine>,
    service: &Service,
) -> Lyrics {
    Lyrics {
        track: query.key(),
        status,
        lines,
        source: Some(service.source()),
    }
}

/// The cached lyrics at `path`; a miss only while younger than [`NOT_FOUND_RETRY`].
fn cached(path: &Path) -> Option<Lyrics> {
    let lyrics: Lyrics = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    if lyrics.status == LyricsStatus::NotFound {
        let written = fs::metadata(path).and_then(|m| m.modified()).ok()?;
        if written.elapsed().unwrap_or_default() >= NOT_FOUND_RETRY {
            return None;
        }
    }
    Some(lyrics)
}

/// GETs `url` with `params` from `service` and hands back the answer; `None` on HTTP 404.
/// Asks again a few times while the service says it is busy.
fn get(
    service: &'static str,
    url: &str,
    params: &[(&str, &str)],
) -> Result<Option<Response<Body>>, Failure> {
    let mut attempt = 0;
    loop {
        let response = crate::http::get(url, TIMEOUT)
            .config()
            .user_agent(USER_AGENT)
            .http_status_as_error(false)
            .build()
            .query_pairs(params.iter().copied())
            .call()
            .map_err(|err| Failure::Network(service, err))?;
        let status = response.status().as_u16();
        match status {
            200 => return Ok(Some(response)),
            404 => return Ok(None),
            429 | 502..=504 if attempt < BUSY_RETRIES => {
                attempt += 1;
                let wait = response
                    .headers()
                    .get("retry-after")
                    .and_then(|value| value.to_str().ok())
                    .and_then(|value| value.trim().parse().ok())
                    .map(Duration::from_secs)
                    .unwrap_or(BUSY_WAIT * attempt)
                    .min(BUSY_WAIT_MAX);
                debug!("{service} answered HTTP {status} for {url}, asking again in {wait:?}");
                thread::sleep(wait);
            }
            _ => {
                return Err(Failure::Service(format!(
                    "{service} answered HTTP {status} for {url}"
                )));
            }
        }
    }
}

/// GETs JSON from `service`; `None` on HTTP 404.
fn get_json<T: DeserializeOwned>(
    service: &'static str,
    url: &str,
    params: &[(&str, &str)],
) -> Result<Option<T>, Failure> {
    let Some(mut response) = get(service, url, params)? else {
        return Ok(None);
    };
    match response.body_mut().read_json() {
        Ok(value) => Ok(Some(value)),
        Err(ureq::Error::Json(err)) => Err(Failure::Service(format!(
            "{service} sent an unreadable answer for {url}: {err}"
        ))),
        // The connection dropped while the body was coming in.
        Err(err) => Err(Failure::Network(service, err)),
    }
}

/// GETs text from `service`; `None` on HTTP 404.
fn get_text(
    service: &'static str,
    url: &str,
    params: &[(&str, &str)],
) -> Result<Option<String>, Failure> {
    let Some(mut response) = get(service, url, params)? else {
        return Ok(None);
    };
    response
        .body_mut()
        .read_to_string()
        .map(Some)
        .map_err(|err| Failure::Network(service, err))
}

/// Whether `name` from a service names our `artist` (either way round, any case).
fn same_artist(name: Option<&str>, artist: &str) -> bool {
    let artist = artist.trim().to_lowercase();
    !artist.is_empty()
        && name.is_some_and(|name| {
            let name = name.trim().to_lowercase();
            name.contains(&artist) || artist.contains(&name)
        })
}

/// Whether `name` from a service is our `title`, give or take what is round it (any case).
fn same_title(name: Option<&str>, title: &str) -> bool {
    let title = title.trim().to_lowercase();
    !title.is_empty()
        && name.is_some_and(|name| {
            let name = name.trim().to_lowercase();
            name.contains(&title) || title.contains(&name)
        })
}

/// Where the track's lyrics are cached in `folder`, named by a hash of its key.
fn cache_path(query: &TrackQuery, folder: &str) -> PathBuf {
    cache_dir()
        .join(folder)
        .join(format!("{:016x}.json", fnv1a(&query.key())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_longer_than_an_hour_is_looked_up() {
        let query = TrackQuery {
            title: "Lofi beats to study to".into(),
            artist: "Lofi Girl".into(),
            album: String::new(),
            length_s: 3.0 * 60.0 * 60.0,
        };
        // Answered at once, without the network or the cache.
        assert_eq!(fetch(&query, true).status, LyricsStatus::NotFound);
    }

    #[test]
    fn misses_are_cached_for_a_week() {
        let dir = std::env::temp_dir().join(format!("isle-lyrics-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let query = TrackQuery {
            title: "Song".into(),
            artist: "Lumen Coast".into(),
            album: String::new(),
            length_s: 216.0,
        };
        let path = dir.join("miss.json");
        fs::write(
            &path,
            serde_json::to_string(&query.status(LyricsStatus::NotFound)).unwrap(),
        )
        .unwrap();
        assert_eq!(cached(&path).unwrap().status, LyricsStatus::NotFound);
        let old = std::time::SystemTime::now() - NOT_FOUND_RETRY;
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(old).unwrap();
        assert!(cached(&path).is_none());
        // Lyrics found stay, however old.
        fs::write(
            &path,
            serde_json::to_string(&query.status(LyricsStatus::Plain)).unwrap(),
        )
        .unwrap();
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(old)
            .unwrap();
        assert_eq!(cached(&path).unwrap().status, LyricsStatus::Plain);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn lyrics_cached_before_the_sources_still_read() {
        let json = r#"{"track":"a","status":"synced","lines":[{"time_ms":1000,"text":"la"}]}"#;
        let lyrics: Lyrics = serde_json::from_str(json).unwrap();
        assert_eq!(lyrics.source, None);
        let json = serde_json::to_string(&lyrics).unwrap();
        assert!(!json.contains("source"));
    }

    #[test]
    fn failures_are_told_apart() {
        let offline = Failure::Network("LRCLIB", ureq::Error::ConnectionFailed);
        assert_eq!(offline.status(), LyricsStatus::Error);
        let busy = Failure::Service("LRCLIB answered HTTP 503".into());
        assert_eq!(busy.status(), LyricsStatus::Unavailable);
        assert!(LyricsStatus::Error.is_failure());
        assert!(LyricsStatus::Unavailable.is_failure());
        assert!(!LyricsStatus::NotFound.is_failure());
    }

    #[test]
    fn names_match_loosely() {
        assert!(same_artist(Some("Coldplay"), "coldplay"));
        assert!(same_artist(Some("Coldplay feat. Rihanna"), "Coldplay"));
        assert!(same_artist(Some("Coldplay"), "Coldplay, Rihanna"));
        assert!(!same_artist(Some("Someone Else"), "Coldplay"));
        assert!(!same_artist(None, "Coldplay"));
        assert!(same_title(Some("Yellow (Remastered)"), "Yellow"));
        assert!(!same_title(Some("Blue"), "Yellow"));
    }

    #[test]
    fn a_length_fits_within_the_tolerance() {
        let query = TrackQuery {
            title: "Song".into(),
            artist: "Band".into(),
            album: String::new(),
            length_s: 216.0,
        };
        assert!(query.fits(Some(218.0)));
        assert!(!query.fits(Some(222.0)));
        assert!(query.fits(None));
        let unknown = TrackQuery {
            length_s: 0.0,
            ..query
        };
        assert!(unknown.fits(Some(10.0)));
    }
}

#[cfg(test)]
mod live {
    use super::*;

    /// Asks the real services: `cargo test -p isle-daemon live -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs the network"]
    fn each_service_knows_a_well_known_song() {
        let query = TrackQuery {
            title: "Yellow".into(),
            artist: "Coldplay".into(),
            album: "Parachutes".into(),
            length_s: 267.0,
        };
        for service in &SERVICES {
            let found = (service.lookup)(&query, "Yellow", "Coldplay").unwrap();
            let found = found.unwrap_or_else(|| panic!("{} found nothing", service.name));
            println!(
                "{}: {} synced, {} plain lines; first: {:?}",
                service.name,
                found.synced.len(),
                found.plain.len(),
                found
                    .synced
                    .first()
                    .or(found.plain.first())
                    .map(|line| &line.text)
            );
            assert!(
                !found.synced.is_empty(),
                "{} has no synced lines",
                service.name
            );
        }
    }
}
