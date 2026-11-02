// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

//! Parser for TTML lyrics as Apple Music, Unison and lrc.red write them: each `<p>` is a line
//! and its `begin` the moment it is sung; the words inside (`<span>`s) are joined into the line.
//! Background vocals, translations and romanizations are left out, as the island shows one text.

use crate::lrc::LyricLine;

/// Spans with one of these roles are not part of the line itself.
const ASIDE_ROLES: [&str; 3] = ["x-bg", "x-translation", "x-roman"];

/// The timed lines, sorted by time. Lines without a time are skipped.
pub fn parse(source: &str) -> Vec<LyricLine> {
    let mut lines: Vec<LyricLine> = paragraphs(source)
        .into_iter()
        .filter_map(|(time_ms, text)| time_ms.map(|time_ms| LyricLine { time_ms, text }))
        .collect();
    lines.sort_by_key(|line| line.time_ms);
    lines
}

/// Every line as unsynced text (`time_ms` -1), for a TTML without times.
pub fn text(source: &str) -> Vec<LyricLine> {
    paragraphs(source)
        .into_iter()
        .filter(|(_, text)| !text.is_empty())
        .map(|(_, text)| LyricLine { time_ms: -1, text })
        .collect()
}

/// Each `<p>`: its time (its `begin`, else its first word's), and its text.
fn paragraphs(source: &str) -> Vec<(Option<i64>, String)> {
    let mut found = Vec::new();
    let mut rest = source;
    while let Some(start) = find_tag(rest, "p") {
        let after_tag = &rest[start..];
        let Some(open_end) = after_tag.find('>') else {
            break;
        };
        let attributes = &after_tag[..open_end];
        let body = &after_tag[open_end + 1..];
        let Some(close) = body.find("</p") else {
            break;
        };
        let inner = &body[..close];
        let mut time_ms = attribute(attributes, "begin").and_then(parse_clock);
        let text = inner_text(inner, &mut time_ms);
        found.push((time_ms, text));
        rest = &body[close + 3..];
    }
    found
}

/// Where the next `<name` tag (not `<name-else`) starts in `text`.
fn find_tag(text: &str, name: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(at) = text[from..].find('<') {
        let at = from + at;
        let after = &text[at + 1..];
        if let Some(following) = after.strip_prefix(name)
            && following
                .chars()
                .next()
                .is_some_and(|c| c.is_whitespace() || c == '>' || c == '/')
        {
            return Some(at + 1);
        }
        from = at + 1;
    }
    None
}

/// The text of a line: its words joined, tags dropped, asides skipped, entities read.
/// Without a `begin` on the line, `time_ms` takes the first word's.
fn inner_text(inner: &str, time_ms: &mut Option<i64>) -> String {
    let mut text = String::new();
    let mut rest = inner;
    let mut skipping = 0usize;
    while let Some(at) = rest.find('<') {
        if skipping == 0 {
            text.push_str(&unescape(&rest[..at]));
        }
        let Some(end) = rest[at..].find('>') else {
            break;
        };
        let tag = &rest[at + 1..at + end];
        rest = &rest[at + end + 1..];
        let name = tag
            .trim_start_matches('/')
            .split(|c: char| c.is_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let closing = tag.starts_with('/');
        let self_closing = tag.ends_with('/');
        if name == "br" && skipping == 0 {
            text.push(' ');
        } else if name == "span" {
            if closing {
                skipping = skipping.saturating_sub(1);
            } else if skipping > 0 {
                if !self_closing {
                    skipping += 1;
                }
            } else if attribute(tag, "ttm:role").is_some_and(|role| ASIDE_ROLES.contains(&role)) {
                if !self_closing {
                    skipping = 1;
                }
            } else if time_ms.is_none() {
                *time_ms = attribute(tag, "begin").and_then(parse_clock);
            }
        }
    }
    if skipping == 0 {
        text.push_str(&unescape(rest));
    }
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The value of `name="..."` in a tag's attributes.
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let mut rest = tag;
    while let Some(at) = rest.find(name) {
        let before = rest[..at].chars().last();
        let after = &rest[at + name.len()..];
        if before.is_none_or(|c| c.is_whitespace()) {
            let after = after.trim_start();
            if let Some(after) = after.strip_prefix('=') {
                let after = after.trim_start();
                let quote = after.chars().next()?;
                if quote == '"' || quote == '\'' {
                    let value = &after[1..];
                    return value.find(quote).map(|end| &value[..end]);
                }
                return None;
            }
        }
        rest = &rest[at + name.len()..];
    }
    None
}

/// `h:mm:ss.fff`, `mm:ss.fff`, `ss.fff`, `12.5s` or `500ms` as milliseconds; `None` if unreadable.
fn parse_clock(value: &str) -> Option<i64> {
    let value = value.trim();
    if let Some(ms) = value.strip_suffix("ms") {
        return Some(ms.trim().parse::<f64>().ok()?.round() as i64);
    }
    if let Some(seconds) = value.strip_suffix('s') {
        return seconds_to_ms(seconds.trim().parse().ok()?);
    }
    let parts: Vec<&str> = value.split(':').collect();
    // `hh:mm:ss:ff` counts frames at the end; they are not worth a frame rate here.
    let parts = if parts.len() == 4 {
        &parts[..3]
    } else {
        &parts[..]
    };
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    let mut total = 0.0;
    for part in parts {
        total = total * 60.0 + part.trim().parse::<f64>().ok()?;
    }
    seconds_to_ms(total)
}

fn seconds_to_ms(seconds: f64) -> Option<i64> {
    (seconds >= 0.0 && seconds.is_finite() && seconds < 1e9)
        .then(|| (seconds * 1000.0).round() as i64)
}

/// The few entities lyrics use; others are left as written.
fn unescape(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let after = &rest[at..];
        let Some(end) = after.find(';').filter(|end| *end <= 8) else {
            out.push('&');
            rest = &after[1..];
            continue;
        };
        let entity = &after[1..end];
        let replacement = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            _ => entity
                .strip_prefix('#')
                .and_then(|number| match number.strip_prefix('x') {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => number.parse().ok(),
                })
                .and_then(char::from_u32),
        };
        match replacement {
            Some(c) => out.push(c),
            None => out.push_str(&after[..=end]),
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORDS: &str = r#"<tt xmlns="http://www.w3.org/ns/ttml" itunes:timing="Word"><body dur="4:26.774"><div>
      <p begin="0:33.642" end="0:35.909" itunes:key="L1" ttm:agent="v1"><span begin="0:33.642" end="0:33.958">Look</span> <span begin="0:33.958" end="0:34.278">at</span> <span begin="0:34.278" end="0:34.577">the</span> <span begin="0:34.577" end="0:35.909">stars</span></p>
      <p begin="0:36.381" end="0:40.029"><span begin="0:36.381">Look</span> <span begin="0:36.697">how</span> <span ttm:role="x-bg" begin="0:37.0"><span begin="0:37.0">(ooh)</span></span> <span begin="0:37.362">they shine &amp; glow</span></p>
    </div></body></tt>"#;

    #[test]
    fn words_join_into_timed_lines() {
        let lines = parse(WORDS);
        assert_eq!(
            lines,
            vec![
                LyricLine {
                    time_ms: 33_642,
                    text: "Look at the stars".into()
                },
                LyricLine {
                    time_ms: 36_381,
                    text: "Look how they shine & glow".into()
                },
            ]
        );
    }

    #[test]
    fn a_line_without_begin_takes_its_first_word() {
        let lines = parse(
            r#"<p><span begin="1:02.5">Hello</span><br/><span begin="1:03">there</span></p>"#,
        );
        assert_eq!(lines[0].time_ms, 62_500);
        assert_eq!(lines[0].text, "Hello there");
    }

    #[test]
    fn untimed_lines_read_as_text() {
        let ttml = "<body><div><p>First line</p><p>Second &lt;line&gt;</p><p></p></div></body>";
        assert!(parse(ttml).is_empty());
        let plain: Vec<_> = text(ttml).into_iter().map(|line| line.text).collect();
        assert_eq!(plain, ["First line", "Second <line>"]);
    }

    #[test]
    fn clocks_in_every_spelling() {
        assert_eq!(parse_clock("0:33.642"), Some(33_642));
        assert_eq!(parse_clock("1:02:03.5"), Some(3_723_500));
        assert_eq!(parse_clock("12.25"), Some(12_250));
        assert_eq!(parse_clock("12.5s"), Some(12_500));
        assert_eq!(parse_clock("750ms"), Some(750));
        assert_eq!(parse_clock("00:01:02:12"), Some(62_000));
        assert_eq!(parse_clock("soon"), None);
        assert_eq!(parse_clock("-1"), None);
    }

    #[test]
    fn attributes_are_read_whole_words_only() {
        let tag = r#"span ttm:role="x-bg" begin='0:01' xbegin="9""#;
        assert_eq!(attribute(tag, "begin"), Some("0:01"));
        assert_eq!(attribute(tag, "ttm:role"), Some("x-bg"));
        assert_eq!(attribute(tag, "end"), None);
    }

    #[test]
    fn other_p_tags_are_not_lines() {
        let lines = parse(r#"<para/><p begin="2s">Yes</p><pre>no</pre>"#);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].text, "Yes");
    }
}
