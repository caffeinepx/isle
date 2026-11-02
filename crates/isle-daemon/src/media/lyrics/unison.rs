// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

//! Unison (<https://unison.betterlyrics.org>), Better Lyrics' community database of word-synced
//! lyrics, as TTML, LRC or plain text. One request: it matches the track itself.

use isle_core::{lrc, ttml};
use serde::Deserialize;

use super::{Failure, Found, TrackQuery, get_json};

pub(super) const NAME: &str = "Unison";
pub(super) const SITE: &str = "https://betterlyrics.org";
const API: &str = "https://unison.betterlyrics.org/lyrics";

#[derive(Deserialize)]
struct Answer {
    data: Option<Record>,
}

/// A record as Unison sends it; only what the lines need.
#[derive(Deserialize)]
struct Record {
    format: Option<String>,
    lyrics: Option<String>,
    /// Taken down by its moderators, but still served.
    #[serde(default)]
    hidden: bool,
}

/// What Unison has for the track, if anything.
pub(super) fn lookup(
    query: &TrackQuery,
    title: &str,
    artist: &str,
) -> Result<Option<Found>, Failure> {
    let duration = format!("{:.0}", query.length_s);
    let mut params = vec![("song", title), ("artist", artist)];
    if query.length_s > 0.0 {
        params.push(("duration", &duration));
    }
    if !query.album.trim().is_empty() {
        params.push(("album", &query.album));
    }
    let Some(answer) = get_json::<Answer>(NAME, API, &params)? else {
        return Ok(None);
    };
    Ok(answer.data.and_then(|record| found(&record)))
}

/// The record's lines, by its format; none for one hidden or empty.
fn found(record: &Record) -> Option<Found> {
    let text = record
        .lyrics
        .as_deref()
        .filter(|text| !text.trim().is_empty())?;
    if record.hidden {
        return None;
    }
    let found = match record.format.as_deref().unwrap_or("plain") {
        "ttml" => {
            let synced = ttml::parse(text);
            let plain = if synced.is_empty() {
                ttml::text(text)
            } else {
                Vec::new()
            };
            Found {
                synced,
                plain,
                instrumental: false,
            }
        }
        "lrc" => {
            let synced = lrc::parse(text);
            let plain = if synced.is_empty() {
                lrc::plain(text)
            } else {
                Vec::new()
            };
            Found {
                synced,
                plain,
                instrumental: false,
            }
        }
        _ => Found {
            plain: lrc::plain(text),
            ..Found::default()
        },
    };
    (!found.is_empty()).then_some(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_format_reads() {
        let ttml = Record {
            format: Some("ttml".into()),
            lyrics: Some(r#"<p begin="0:01.5"><span begin="0:01.5">Hi</span></p>"#.into()),
            hidden: false,
        };
        let timed = found(&ttml).unwrap();
        assert_eq!(timed.synced[0].time_ms, 1500);
        let lrc = Record {
            format: Some("lrc".into()),
            lyrics: Some("[00:02.00]Hello".into()),
            hidden: false,
        };
        assert_eq!(found(&lrc).unwrap().synced[0].text, "Hello");
        let plain = Record {
            format: Some("plain".into()),
            lyrics: Some("One\nTwo".into()),
            hidden: false,
        };
        let found_plain = found(&plain).unwrap();
        assert!(found_plain.synced.is_empty());
        assert_eq!(found_plain.plain.len(), 2);
    }

    #[test]
    fn hidden_or_empty_records_count_as_nothing() {
        let hidden = Record {
            format: Some("lrc".into()),
            lyrics: Some("[00:02.00]Hello".into()),
            hidden: true,
        };
        assert!(found(&hidden).is_none());
        let empty = Record {
            format: Some("ttml".into()),
            lyrics: Some("  ".into()),
            hidden: false,
        };
        assert!(found(&empty).is_none());
    }

    #[test]
    fn a_miss_is_an_empty_answer() {
        let answer: Answer = serde_json::from_str(r#"{"success":false,"data":null}"#).unwrap();
        assert!(answer.data.is_none());
    }
}
