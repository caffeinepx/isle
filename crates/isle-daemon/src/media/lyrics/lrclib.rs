// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

//! LRCLIB (<https://lrclib.net>), a free database of synced lyrics, asked in three steps,
//! from the most exact to the loosest.

use isle_core::lrc;
use isle_core::track::full_title;
use serde::Deserialize;

use super::{Failure, Found, TrackQuery, get_json, same_artist};

pub(super) const NAME: &str = "LRCLIB";
pub(super) const SITE: &str = "https://lrclib.net";
const API: &str = "https://lrclib.net/api";

/// One LRCLIB entry, as its API sends it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    #[serde(default)]
    artist_name: Option<String>,
    synced_lyrics: Option<String>,
    plain_lyrics: Option<String>,
    // `Option` so a `null` reads as `false` instead of failing the whole list.
    #[serde(default)]
    instrumental: Option<bool>,
    duration: Option<f64>,
}

impl Record {
    /// Unknown counts as not instrumental.
    fn instrumental(&self) -> bool {
        self.instrumental.unwrap_or(false)
    }
}

/// What LRCLIB has for the track, if anything.
pub(super) fn lookup(
    query: &TrackQuery,
    title: &str,
    artist: &str,
) -> Result<Option<Found>, Failure> {
    Ok(records(query, title, artist)?.map(from_record))
}

fn records(query: &TrackQuery, title: &str, artist: &str) -> Result<Option<Record>, Failure> {
    let duration = format!("{:.0}", query.length_s);

    // An exact match on title, artist, album and duration is the most precise.
    // LRCLIB takes a length of 1 s to an hour; under a second rounds to 0, which it refuses.
    if !artist.is_empty() && query.length_s >= 0.5 {
        let exact = get_json::<Record>(
            NAME,
            &format!("{API}/get"),
            &[
                ("track_name", title),
                ("artist_name", artist),
                ("album_name", &query.album),
                ("duration", &duration),
            ],
        )?;
        if let Some(record) = exact.filter(has_lyrics) {
            return Ok(Some(record));
        }
    }

    // Otherwise search, preferring synced lyrics of about the right length.
    // Without an artist any song of that name matches, so the length must fit.
    let mut params = vec![("track_name", title)];
    if !artist.is_empty() {
        params.push(("artist_name", artist));
    }
    let results =
        get_json::<Vec<Record>>(NAME, &format!("{API}/search"), &params)?.unwrap_or_default();
    if let Some(record) = best_match(results, query, artist, artist.is_empty()) {
        return Ok(Some(record));
    }

    // Last, for YouTube-style titles, search the whole title as free text (catches a wrongly
    // split "Artist - Song"). Any song can turn up here, so the length must fit.
    let text = full_title(&query.title);
    if text == title && !text.contains(" - ") {
        return Ok(None);
    }
    let results = get_json::<Vec<Record>>(NAME, &format!("{API}/search"), &[("q", &text)])?
        .unwrap_or_default();
    Ok(best_match(results, query, artist, true))
}

/// Some lines to show, or marked instrumental.
fn has_lyrics(record: &Record) -> bool {
    record
        .synced_lyrics
        .as_deref()
        .is_some_and(|l| !l.trim().is_empty())
        || record
            .plain_lyrics
            .as_deref()
            .is_some_and(|l| !l.trim().is_empty())
        || record.instrumental()
}

/// Picks the best result: right artist and length first, then synced over plain lyrics.
/// With `strict`, a result whose known length does not fit is never picked.
fn best_match(
    results: Vec<Record>,
    query: &TrackQuery,
    artist: &str,
    strict: bool,
) -> Option<Record> {
    let score = |record: &Record| {
        (
            same_artist(record.artist_name.as_deref(), artist),
            query.fits(record.duration),
            record.synced_lyrics.is_some(),
            record.plain_lyrics.is_some(),
        )
    };
    results
        .into_iter()
        .filter(has_lyrics)
        .filter(|record| !strict || query.fits(record.duration))
        .max_by_key(score)
}

/// Synced lines, plain ones and the instrumental mark, as the record has them.
fn from_record(record: Record) -> Found {
    Found {
        synced: record
            .synced_lyrics
            .as_deref()
            .map(lrc::parse)
            .unwrap_or_default(),
        plain: record
            .plain_lyrics
            .as_deref()
            .filter(|p| !p.trim().is_empty())
            .map(lrc::plain)
            .unwrap_or_default(),
        instrumental: record.instrumental(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(artist: &str, duration: Option<f64>, synced: bool) -> Record {
        Record {
            artist_name: Some(artist.into()),
            synced_lyrics: synced.then(|| "[00:01.00] la".into()),
            plain_lyrics: Some("la".into()),
            instrumental: None,
            duration,
        }
    }

    fn query(length_s: f64) -> TrackQuery {
        TrackQuery {
            title: "Song".into(),
            artist: "Lumen Coast".into(),
            album: String::new(),
            length_s,
        }
    }

    #[test]
    fn records_with_null_fields_parse() {
        let json = r#"[{"artistName":null,"syncedLyrics":null,"plainLyrics":"la",
            "instrumental":null,"duration":null}]"#;
        let records: Vec<Record> = serde_json::from_str(json).unwrap();
        assert!(has_lyrics(&records[0]));
        assert!(!records[0].instrumental());
    }

    #[test]
    fn the_right_artist_wins_over_synced_lyrics() {
        let results = vec![
            record("Someone Else", Some(216.0), true),
            record("Lumen Coast", Some(216.0), false),
        ];
        let best = best_match(results, &query(216.0), "Lumen Coast", false).unwrap();
        assert_eq!(best.artist_name.as_deref(), Some("Lumen Coast"));
    }

    #[test]
    fn strict_matching_rejects_the_wrong_length() {
        let results = vec![record("Lumen Coast", Some(198.0), true)];
        assert!(best_match(results, &query(216.0), "Lumen Coast", true).is_none());
        let results = vec![record("Lumen Coast", Some(198.0), true)];
        assert!(best_match(results, &query(216.0), "Lumen Coast", false).is_some());
        // An unknown track length cannot rule anything out.
        let results = vec![record("Lumen Coast", Some(198.0), true)];
        assert!(best_match(results, &query(0.0), "", true).is_some());
    }

    #[test]
    fn records_without_lyrics_are_skipped() {
        let mut empty = record("Lumen Coast", Some(216.0), false);
        empty.plain_lyrics = Some("  ".into());
        assert!(best_match(vec![empty], &query(216.0), "Lumen Coast", false).is_none());
    }

    #[test]
    fn a_record_gives_both_kinds_of_lines() {
        let found = from_record(record("Lumen Coast", Some(216.0), true));
        assert_eq!(found.synced.len(), 1);
        assert_eq!(found.plain.len(), 1);
        assert!(!found.instrumental);
        let mut instrumental = record("Lumen Coast", None, false);
        instrumental.plain_lyrics = None;
        instrumental.instrumental = Some(true);
        let found = from_record(instrumental);
        assert!(found.synced.is_empty() && found.plain.is_empty() && found.instrumental);
    }
}
