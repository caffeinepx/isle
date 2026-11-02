// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

//! KuGou (<https://www.kugou.com>), whose lyrics service answers a search by name and length
//! with candidates, each downloaded as LRC. The last resort: its files open with credit lines
//! (who wrote and produced the song), which are dropped.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use isle_core::lrc::{self, LyricLine};
use serde::Deserialize;

use super::{Failure, Found, TrackQuery, get_json, same_artist, same_title};

pub(super) const NAME: &str = "KuGou";
pub(super) const SITE: &str = "https://www.kugou.com";
const SEARCH: &str = "https://lyrics.kugou.com/search";
const DOWNLOAD: &str = "https://lyrics.kugou.com/download";

/// Credit lines at the top of a KuGou file say one of these.
const CREDITS: [&str; 12] = [
    "作词",
    "作曲",
    "编曲",
    "制作",
    "混音",
    "监制",
    "lyrics by",
    "composed by",
    "produced by",
    "arranged by",
    "written by",
    "mixed by",
];

#[derive(Deserialize)]
struct Search {
    #[serde(default)]
    candidates: Vec<Candidate>,
}

/// One lyrics file on offer; `id` and `accesskey` fetch it.
#[derive(Deserialize)]
struct Candidate {
    id: String,
    accesskey: String,
    song: Option<String>,
    singer: Option<String>,
    /// Milliseconds.
    duration: Option<f64>,
    #[serde(default)]
    score: f64,
}

#[derive(Deserialize)]
struct Download {
    content: Option<String>,
}

/// What KuGou has for the track, if anything.
pub(super) fn lookup(
    query: &TrackQuery,
    title: &str,
    artist: &str,
) -> Result<Option<Found>, Failure> {
    let keyword = format!("{artist} - {title}");
    let duration = format!("{:.0}", query.length_s * 1000.0);
    let mut params = vec![
        ("ver", "1"),
        ("man", "yes"),
        ("client", "pc"),
        ("keyword", keyword.as_str()),
    ];
    if query.length_s > 0.0 {
        params.push(("duration", &duration));
    }
    let Some(search) = get_json::<Search>(NAME, SEARCH, &params)? else {
        return Ok(None);
    };
    let Some(candidate) = pick(search.candidates, query, title, artist) else {
        return Ok(None);
    };
    let Some(download) = get_json::<Download>(
        NAME,
        DOWNLOAD,
        &[
            ("ver", "1"),
            ("client", "pc"),
            ("id", &candidate.id),
            ("accesskey", &candidate.accesskey),
            ("fmt", "lrc"),
            ("charset", "utf8"),
        ],
    )?
    else {
        return Ok(None);
    };
    let Some(content) = download.content else {
        return Ok(None);
    };
    let bytes = STANDARD
        .decode(content.split_whitespace().collect::<String>())
        .map_err(|err| Failure::Service(format!("{NAME} sent unreadable lyrics: {err}")))?;
    let text = String::from_utf8_lossy(&bytes);
    let synced = without_credits(lrc::parse(&text), title, artist);
    Ok((!synced.is_empty()).then(|| Found {
        synced,
        ..Found::default()
    }))
}

/// The best candidate that is this track: the artist's, the title's, about as long, best scored.
fn pick(
    candidates: Vec<Candidate>,
    query: &TrackQuery,
    title: &str,
    artist: &str,
) -> Option<Candidate> {
    candidates
        .into_iter()
        .filter(|candidate| {
            same_artist(candidate.singer.as_deref(), artist)
                && same_title(candidate.song.as_deref(), title)
                && query.fits(candidate.duration.map(|ms| ms / 1000.0))
        })
        .max_by(|a, b| a.score.total_cmp(&b.score))
}

/// The lines after the file's opening credits: its "Title - Artist" and who made the song.
fn without_credits(lines: Vec<LyricLine>, title: &str, artist: &str) -> Vec<LyricLine> {
    let heading = |text: &str| {
        let lower = text.to_lowercase();
        lower.contains(" - ")
            && lower.contains(&title.to_lowercase())
            && lower.contains(&artist.to_lowercase())
    };
    let credit = |text: &str| {
        let lower = text.to_lowercase();
        (lower.contains('：') || lower.contains(':'))
            && CREDITS.iter().any(|credit| lower.contains(credit))
    };
    let skip = lines
        .iter()
        .take_while(|line| line.text.is_empty() || heading(&line.text) || credit(&line.text))
        .count();
    lines.into_iter().skip(skip).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opening_credits_are_dropped() {
        let lines = lrc::parse(
            "[00:00.00]Yellow - Coldplay (酷玩乐队)\n[00:08.39]Lyrics by：Guy Berryman\n[00:16.79]作曲：Chris Martin\n[00:33.58]Look at the stars\n[00:36.30]Produced by: nobody",
        );
        let kept = without_credits(lines, "Yellow", "Coldplay");
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].text, "Look at the stars");
    }

    #[test]
    fn candidates_read_and_the_best_fit_wins() {
        let json = r#"{"status":200,"candidates":[
            {"id":"1","accesskey":"A","song":"Yellow","singer":"Coldplay","duration":266000,"score":60},
            {"id":"2","accesskey":"B","song":"Yellow","singer":"Coldplay","duration":266448,"score":70},
            {"id":"3","accesskey":"C","song":"Yellow","singer":"Cover Band","duration":267000,"score":99},
            {"id":"4","accesskey":"D","song":"Yellow","singer":"Coldplay","duration":200000,"score":99}]}"#;
        let search: Search = serde_json::from_str(json).unwrap();
        let query = TrackQuery {
            title: "Yellow".into(),
            artist: "Coldplay".into(),
            album: String::new(),
            length_s: 267.0,
        };
        assert_eq!(
            pick(search.candidates, &query, "Yellow", "Coldplay")
                .unwrap()
                .id,
            "2"
        );
    }
}
