// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

//! lrc.red (<https://lrc.red>, once BiniLyrics), a community catalogue of word-synced lyrics
//! keyed by ISRC: a search by title and artist, then the track's TTML. Its terms ask for a
//! User-Agent that says who we are, and a credit wherever its lyrics show (the lyrics page).

use isle_core::ttml;
use serde::Deserialize;

use super::{Failure, Found, TrackQuery, get_json, get_text, same_artist, same_title};

pub(super) const NAME: &str = "lrc.red";
pub(super) const SITE: &str = "https://lrc.red";

#[derive(Deserialize)]
struct Search {
    #[serde(default)]
    hits: Vec<Hit>,
}

/// One search result; the lyrics are a request away, by `isrc`.
#[derive(Deserialize)]
struct Hit {
    isrc: String,
    title: Option<String>,
    artist: Option<String>,
    duration: Option<f64>,
}

/// What lrc.red has for the track, if anything.
pub(super) fn lookup(
    query: &TrackQuery,
    title: &str,
    artist: &str,
) -> Result<Option<Found>, Failure> {
    let q = format!("{title} {artist}");
    let Some(search) = get_json::<Search>(NAME, &format!("{SITE}/search.json"), &[("q", &q)])?
    else {
        return Ok(None);
    };
    let Some(hit) = pick(search.hits, query, title, artist) else {
        return Ok(None);
    };
    let Some(text) = get_text(NAME, &format!("{SITE}/s/{}.ttml", hit.isrc), &[])? else {
        return Ok(None);
    };
    let synced = ttml::parse(&text);
    let plain = if synced.is_empty() {
        ttml::text(&text)
    } else {
        Vec::new()
    };
    let found = Found {
        synced,
        plain,
        instrumental: false,
    };
    Ok((!found.is_empty()).then_some(found))
}

/// The first hit that is this track: the artist's, the title's, and about as long.
fn pick(hits: Vec<Hit>, query: &TrackQuery, title: &str, artist: &str) -> Option<Hit> {
    hits.into_iter().find(|hit| {
        same_artist(hit.artist.as_deref(), artist)
            && same_title(hit.title.as_deref(), title)
            && query.fits(hit.duration)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(isrc: &str, title: &str, artist: &str, duration: f64) -> Hit {
        Hit {
            isrc: isrc.into(),
            title: Some(title.into()),
            artist: Some(artist.into()),
            duration: Some(duration),
        }
    }

    #[test]
    fn the_first_fitting_hit_is_picked() {
        let query = TrackQuery {
            title: "Yellow".into(),
            artist: "Coldplay".into(),
            album: String::new(),
            length_s: 267.0,
        };
        let hits = vec![
            hit("A", "Yellow", "Someone", 267.0),
            hit("B", "Yellow (Live)", "Coldplay", 310.0),
            hit("C", "Yellow", "Coldplay", 266.8),
            hit("D", "Yellow", "Coldplay", 267.0),
        ];
        assert_eq!(pick(hits, &query, "Yellow", "Coldplay").unwrap().isrc, "C");
    }

    #[test]
    fn a_search_answer_reads() {
        let json = r##"{"hits":[{"isrc":"GBAYE9200070","title":"Creep","artist":"Radiohead","album":"Pablo Honey","year":1992,"duration":238.64,"cover":"x","color":"#e9a615"}],"next":"p24"}"##;
        let search: Search = serde_json::from_str(json).unwrap();
        assert_eq!(search.hits[0].isrc, "GBAYE9200070");
        let empty: Search = serde_json::from_str(r#"{"hits":[]}"#).unwrap();
        assert!(empty.hits.is_empty());
    }
}
