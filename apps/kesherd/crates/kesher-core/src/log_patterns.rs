//! Groups parsed log entries by level, category, and message shape.

use std::cmp::Reverse;
use std::collections::{HashMap, VecDeque};

use crate::websocket::sha1;

const TREND_BUCKETS: usize = 12;
const LINES_KEPT: usize = 200;
const MAX_PATTERNS: usize = 2000;
const WILD: &str = "<*>";

/// Severity in descending order.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum LogLevel {
    Error,
    Warning,
    Info,
    Debug,
}

/// The fields from a parsed line needed for grouping.
#[derive(Clone, Copy, Debug)]
pub struct LogEntry<'a> {
    pub line: usize,
    pub time_ms: Option<i64>,
    pub level: LogLevel,
    pub category: Option<&'a str>,
    pub message: &'a str,
}

/// A group of similar messages, with its newest sample and timing statistics.
#[derive(Debug, PartialEq)]
pub struct LogPattern<'a> {
    pub id: String,
    pub template: String,
    pub level: LogLevel,
    pub category: Option<&'a str>,
    pub count: usize,
    pub first: Option<i64>,
    pub last: Option<i64>,
    pub trend: Vec<usize>,
    pub slice_ms: Option<f64>,
    pub rising: bool,
    pub sample: &'a str,
    pub sample_line: usize,
    pub lines: Vec<usize>,
}

struct Cluster<'a> {
    words: Vec<String>,
    count: usize,
    times: Vec<i64>,
    sample: LogEntry<'a>,
    lines: VecDeque<usize>,
}

/// Groups entries in input order (oldest first), then sorts by count and severity.
/// If supplied, `times` replaces the entries' timestamps for the timing statistics.
pub fn group_patterns<'a>(
    source: &str,
    entries: &[LogEntry<'a>],
    times: Option<&[Option<i64>]>,
) -> Vec<LogPattern<'a>> {
    let entry_times;
    let times = match times {
        Some(times) => times,
        None => {
            entry_times = entries.iter().map(|entry| entry.time_ms).collect::<Vec<_>>();
            &entry_times
        }
    };
    let lo = times.iter().flatten().copied().min().unwrap_or_default();
    let hi = times.iter().flatten().copied().max().unwrap_or_default();
    let span = ((i128::from(hi) - i128::from(lo)) as f64).max(1.0);
    let mut indices = HashMap::new();
    let mut groups: Vec<Vec<Cluster<'a>>> = Vec::new();
    let mut total = 0;

    for (index, &entry) in entries.iter().enumerate() {
        let masked = mask_message(entry.message);
        let words: Vec<_> = masked.split(' ').collect();
        let key = (entry.level, entry.category.unwrap_or_default(), words.len());
        // Keep the buckets in first-seen order for stable output when counts tie.
        let bucket = *indices.entry(key).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        let clusters = &mut groups[bucket];
        // Short messages must match exactly. Longer ones need 60% matching words.
        let required = if words.len() <= 2 {
            words.len()
        } else {
            (words.len() * 3).div_ceil(5)
        };
        let mut best = None;
        let mut best_score = required - 1;
        for (i, cluster) in clusters.iter().enumerate() {
            let score = cluster
                .words
                .iter()
                .zip(&words)
                .filter(|(a, b)| words_match(a, b))
                .count();
            if score > best_score {
                best = Some(i);
                best_score = score;
            }
        }

        let cluster = if let Some(best) = best {
            let cluster = &mut clusters[best];
            for (current, word) in cluster.words.iter_mut().zip(words) {
                if current != word {
                    *current = WILD.to_owned();
                }
            }
            cluster
        } else {
            if total == MAX_PATTERNS {
                continue;
            }
            total += 1;
            clusters.push(Cluster {
                words: words.into_iter().map(str::to_owned).collect(),
                count: 0,
                times: Vec::new(),
                sample: entry,
                lines: VecDeque::new(),
            });
            clusters.last_mut().unwrap()
        };

        cluster.count += 1;
        cluster.times.extend(times.get(index).copied().flatten());
        cluster.sample = entry;
        if cluster.lines.len() == LINES_KEPT {
            cluster.lines.pop_front();
        }
        cluster.lines.push_back(entry.line);
    }

    let mut patterns = Vec::with_capacity(total);
    for cluster in groups.into_iter().flatten() {
        let template = cluster.words.join(" ");
        let mut trend = Vec::new();
        let mut slice_ms = None;
        let mut rising = false;
        if !cluster.times.is_empty() {
            trend.resize(TREND_BUCKETS, 0);
            for &time in &cluster.times {
                let elapsed = (i128::from(time) - i128::from(lo)) as f64;
                let bucket = (elapsed / span * TREND_BUCKETS as f64) as usize;
                trend[bucket.min(TREND_BUCKETS - 1)] += 1;
            }
            slice_ms = Some(span / TREND_BUCKETS as f64);
            let tail: usize = trend[TREND_BUCKETS - 3..].iter().sum();
            rising = cluster.count >= 4 && tail > cluster.count / 2;
        }
        let sample = cluster.sample;
        let category = sample.category.filter(|category| !category.is_empty());
        patterns.push(LogPattern {
            id: pattern_id(source, sample.level, category, &template),
            template,
            level: sample.level,
            category,
            count: cluster.count,
            first: cluster.times.iter().copied().min(),
            last: cluster.times.iter().copied().max(),
            trend,
            slice_ms,
            rising,
            sample: sample.message,
            sample_line: sample.line,
            lines: cluster.lines.into_iter().collect(),
        });
    }
    patterns.sort_by_key(|pattern| (Reverse(pattern.count), pattern.level));
    patterns
}

fn words_match(a: &str, b: &str) -> bool {
    a == b || a == WILD || b == WILD
}

/// Whether each word in two templates agrees or is covered by a wildcard.
pub fn template_matches(saved: &str, template: &str) -> bool {
    let mut expected = template.split(' ');
    saved
        .split(' ')
        .all(|word| expected.next().is_some_and(|other| words_match(word, other)))
        && expected.next().is_none()
}

type Mask = fn(&[char], usize) -> Option<usize>;

/// Masks changing values in the first 600 UTF-16 code units and collapses whitespace.
pub fn mask_message(message: &str) -> String {
    let prefix: Vec<_> = message.encode_utf16().take(600).collect();
    let mut text: Vec<_> = char::decode_utf16(prefix)
        .map(|value| value.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect();
    // Earlier masks consume text that subsequent masks would otherwise break up.
    let masks: [(Mask, &str); 11] = [
        (double_quote, "<str>"),
        (single_quote, "<str>"),
        (url, "<url>"),
        (windows_path, "<path>"),
        (unix_path, "<path>"),
        (uuid, "<id>"),
        (ip, "<ip>"),
        (prefixed_hex, "<hex>"),
        (bare_hex, "<hex>"),
        (named_id, "<id>"),
        (number, "<num>"),
    ];
    for (find_end, placeholder) in masks {
        let mut masked = Vec::with_capacity(text.len());
        let mut start = 0;
        while start < text.len() {
            if let Some(end) = find_end(&text, start) {
                masked.extend(placeholder.chars());
                start = end;
            } else {
                masked.push(text[start]);
                start += 1;
            }
        }
        text = masked;
    }
    let text: String = text.into_iter().collect();
    text.split(js_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn js_space(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn boundary(text: &[char], index: usize) -> bool {
    let before = index > 0 && word(text[index - 1]);
    let after = text.get(index).copied().is_some_and(word);
    before != after
}

fn consume(text: &[char], start: usize, predicate: impl Fn(char) -> bool) -> usize {
    start + text[start..].iter().take_while(|&&c| predicate(c)).count()
}

fn double_quote(text: &[char], start: usize) -> Option<usize> {
    quoted(text, start, '"')
}

fn single_quote(text: &[char], start: usize) -> Option<usize> {
    if text.get(start + 1).is_none_or(|&c| js_space(c) || c == '\'') {
        return None;
    }
    quoted(text, start, '\'')
}

fn quoted(text: &[char], start: usize, quote: char) -> Option<usize> {
    if text[start] != quote {
        return None;
    }
    let mut index = start + 1;
    while let Some(&c) = text.get(index) {
        if c == quote {
            return Some(index + 1);
        }
        if c == '\\' {
            index += 1;
            if matches!(*text.get(index)?, '\n' | '\r' | '\u{2028}' | '\u{2029}') {
                return None;
            }
        }
        index += 1;
    }
    None
}

fn url(text: &[char], start: usize) -> Option<usize> {
    if !text[start].is_ascii_alphabetic() || !boundary(text, start) {
        return None;
    }
    let scheme = consume(text, start + 1, |c| {
        c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-')
    });
    if !text[scheme..].starts_with(&[':', '/', '/']) {
        return None;
    }
    let body = scheme + 3;
    let end = consume(text, body, |c| !js_space(c) && !matches!(c, '"' | '\'' | '<' | '>'));
    (end > body).then_some(end)
}

fn windows_path(text: &[char], start: usize) -> Option<usize> {
    if !text[start].is_ascii_alphabetic()
        || !boundary(text, start)
        || text.get(start + 1) != Some(&':')
        || !matches!(text.get(start + 2), Some('/' | '\\'))
    {
        return None;
    }
    Some(consume(text, start + 3, |c| {
        !js_space(c) && !matches!(c, '"' | '\'' | '<' | '>' | '|')
    }))
}

fn unix_path(text: &[char], start: usize) -> Option<usize> {
    let mut end = match text[start] {
        '~' => start + 1,
        '.' if text.get(start + 1) == Some(&'.') => start + 2,
        '.' => start + 1,
        _ => start,
    };
    let mut components = 0;
    while text.get(end) == Some(&'/') {
        let next = consume(text, end + 1, |c| word(c) || matches!(c, '.' | '@' | '+' | '-'));
        if next == end + 1 {
            break;
        }
        components += 1;
        end = next;
    }
    (components >= 2).then(|| end + usize::from(text.get(end) == Some(&'/')))
}

fn uuid(text: &[char], start: usize) -> Option<usize> {
    if !text[start].is_ascii_hexdigit() || !boundary(text, start) {
        return None;
    }
    let candidate = text.get(start..start + 36)?;
    let valid = candidate.iter().enumerate().all(|(index, c)| match index {
        8 | 13 | 18 | 23 => *c == '-',
        _ => c.is_ascii_hexdigit(),
    });
    (valid && boundary(text, start + 36)).then_some(start + 36)
}

fn ip(text: &[char], start: usize) -> Option<usize> {
    if !text[start].is_ascii_digit() || !boundary(text, start) {
        return None;
    }
    let mut end = start;
    for octet in 0..4 {
        let first = end;
        end = consume(text, first, |c| c.is_ascii_digit());
        if !(1..=3).contains(&(end - first)) {
            return None;
        }
        if octet < 3 {
            if text.get(end) != Some(&'.') {
                return None;
            }
            end += 1;
        }
    }
    if text.get(end) == Some(&':') {
        let port_end = consume(text, end + 1, |c| c.is_ascii_digit());
        if port_end > end + 1 && boundary(text, port_end) {
            return Some(port_end);
        }
    }
    boundary(text, end).then_some(end)
}

fn prefixed_hex(text: &[char], start: usize) -> Option<usize> {
    if text[start] != '0'
        || !boundary(text, start)
        || !matches!(text.get(start + 1), Some('x' | 'X'))
    {
        return None;
    }
    let end = consume(text, start + 2, |c| c.is_ascii_hexdigit());
    (end > start + 2 && boundary(text, end)).then_some(end)
}

fn bare_hex(text: &[char], start: usize) -> Option<usize> {
    if !text[start].is_ascii_hexdigit() || !boundary(text, start) {
        return None;
    }
    let end = consume(text, start, |c| c.is_ascii_hexdigit());
    let hex = &text[start..end];
    (hex.len() >= 8
        && boundary(text, end)
        && hex.iter().any(char::is_ascii_digit)
        && hex.iter().any(char::is_ascii_alphabetic))
    .then_some(end)
}

fn named_id(text: &[char], start: usize) -> Option<usize> {
    if !text[start].is_ascii_alphabetic() || !boundary(text, start) {
        return None;
    }
    let mut next = start;
    loop {
        let end = consume(text, next, |c| c.is_ascii_alphabetic());
        if end == next || !matches!(text.get(end), Some('-' | '_')) {
            return None;
        }
        next = end + 1;
        if text.get(next).is_some_and(char::is_ascii_digit) {
            let end = consume(text, next, |c| word(c) || c == '-');
            let last_word = text[next..end].iter().rposition(|&c| word(c))?;
            return Some(next + last_word + 1);
        }
    }
}

fn number(text: &[char], start: usize) -> Option<usize> {
    let digits = start + usize::from(matches!(text[start], '+' | '-'));
    if !text.get(digits).is_some_and(char::is_ascii_digit) || !boundary(text, digits) {
        return None;
    }
    let mut end = consume(text, digits, |c| c.is_ascii_digit());
    let mut best = None;
    loop {
        let suffix = consume(&text[..text.len().min(end + 3)], end, |c| {
            c.is_ascii_alphabetic() || c == '%'
        });
        if let Some(match_end) = (end..=suffix).rev().find(|&index| boundary(text, index)) {
            best = Some(match_end);
        }
        if !matches!(text.get(end), Some('.' | ',' | ':'))
            || !text.get(end + 1).is_some_and(char::is_ascii_digit)
        {
            return best;
        }
        end = consume(text, end + 1, |c| c.is_ascii_digit());
    }
}

// Keep the Smart log reader's existing identifier format.
fn pattern_id(source: &str, level: LogLevel, category: Option<&str>, template: &str) -> String {
    let level = match level {
        LogLevel::Error => "error",
        LogLevel::Warning => "warning",
        LogLevel::Info => "info",
        LogLevel::Debug => "debug",
    };
    let key = format!(
        "{source}\0{level}\0{}\0{template}",
        category.unwrap_or_default()
    );
    let digest = sha1(key.as_bytes());
    format!("{:016x}", u64::from_be_bytes(digest[..8].try_into().unwrap()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use LogLevel::{Debug, Error, Info, Warning};

    fn entry<'a>(
        line: usize,
        level: LogLevel,
        category: Option<&'a str>,
        message: &'a str,
    ) -> LogEntry<'a> {
        LogEntry {
            line,
            level,
            category,
            message,
            time_ms: None,
        }
    }

    #[test]
    fn masks_changing_values() {
        for (message, expected) in [
            (r#"took 12 ms for "a b.png""#, "took <num> ms for <str>"),
            (r"open C:\logs\archive\x.log failed", "open <path> failed"),
            ("read /var/log/x/y.txt", "read <path>"),
            ("job 3f2a9c1e-1234-4abc-9def-0123456789ab at 0xDEADBEEF commit a1b2c3d4e5", "job <id> at <hex> commit <hex>"),
            ("connect 192.168.1.20:8080 via https://example.com/a?b=1", "connect <ip> via <url>"),
            ("task r-20261122-01 used 3.5GB", "task <id> used <num>"),
        ] {
            assert_eq!(mask_message(message), expected, "{message}");
        }
    }

    #[test]
    fn groups_the_same_shape_and_merges_similar_templates() {
        let mut entries = [
            entry(1, Error, None, "Failed to load model alpha after 3 tries"),
            entry(2, Error, None, "Failed to load model beta after 4 tries"),
            entry(3, Error, None, "Failed to load model gamma after 5 tries"),
            entry(4, Info, None, "Server started on port 3000"),
            entry(5, Error, None, "Failed to load model delta after 9 tries"),
        ];
        // 2026-11-24 10:00 through 11:00 UTC.
        let first = 1_795_514_400_000;
        for (entry, minutes) in entries.iter_mut().zip([0, 5, 10, 20, 60]) {
            entry.time_ms = Some(first + minutes * 60_000);
        }
        let patterns = group_patterns("src", &entries, None);
        assert_eq!(patterns.len(), 2);
        let errors = &patterns[0];
        assert_eq!(errors.template, "Failed to load model <*> after <num> tries");
        assert_eq!(errors.id, "43570ab3c65e185c");
        assert_eq!(errors.count, 4);
        assert_eq!(errors.first, Some(first));
        assert_eq!(errors.last, Some(first + 3_600_000));
        assert_eq!(errors.sample, "Failed to load model delta after 9 tries");
        assert_eq!(errors.sample_line, 5);
        assert_eq!(errors.lines, [1, 2, 3, 5]);
        assert_eq!(errors.trend, [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
        assert_eq!(errors.slice_ms, Some(300_000.0));
        assert_eq!(patterns[1].template, "Server started on port <num>");
    }

    #[test]
    fn keeps_levels_categories_and_different_short_lines_separate() {
        let entries = [
            entry(1, Error, None, "boom"),
            entry(2, Warning, None, "boom"),
            entry(3, Error, None, "crash"),
            entry(4, Error, Some("LogTemp"), "disk full"),
            entry(5, Error, Some("LogNet"), "disk full"),
        ];
        let patterns = group_patterns("s", &entries, None);
        assert_eq!(patterns.iter().map(|pattern| pattern.sample_line).collect::<Vec<_>>(), [1, 3, 4, 5, 2]);
        assert!(patterns.iter().all(|pattern| pattern.count == 1 && pattern.trend.is_empty()));
    }

    #[test]
    fn marks_a_pattern_with_most_lines_in_the_last_quarter_as_rising() {
        let messages: Vec<_> = (0..8).map(|i| format!("timeout {i}")).collect();
        let mut entries = vec![entry(1, Info, None, "start")];
        entries.extend(messages.iter().enumerate().map(|(i, message)| entry(i + 2, Error, None, message)));
        let midnight = 1_795_478_400_000;
        let mut times = vec![Some(midnight)];
        times.extend((0..8).map(|i| Some(midnight + (11 * 60 + 50 + i) * 60_000)));
        let patterns = group_patterns("s", &entries, Some(&times));
        assert_eq!(patterns[0].template, "timeout <num>");
        assert_eq!(patterns[0].count, 8);
        assert!(patterns[0].rising);
        assert!(!patterns[1].rising);
    }

    #[test]
    fn matches_saved_templates_after_wildcards_appear() {
        assert!(template_matches("Failed to load model alpha after <num> tries", "Failed to load model <*> after <num> tries"));
        assert!(!template_matches("Failed to load model alpha", "Something else entirely here"));
    }

    #[test]
    fn groups_hebrew_messages_and_retains_the_full_sample() {
        let entries = [
            entry(1, Error, None, "טעינת המודל אלפא נכשלה אחרי 3 ניסיונות"),
            entry(2, Error, None, "טעינת המודל בטא נכשלה אחרי 4 ניסיונות"),
            entry(3, Info, None, "השרת עלה ביציאה 3000"),
        ];
        let patterns = group_patterns("s", &entries, None);
        assert_eq!(patterns.len(), 2);
        assert_eq!(patterns[0].template, "טעינת המודל <*> נכשלה אחרי <num> ניסיונות");
        assert_eq!(patterns[0].id, "1a3520a58f77bd47");
        assert_eq!(patterns[0].lines, [1, 2]);
        assert_eq!(patterns[0].sample, entries[1].message);
    }

    #[test]
    fn groups_very_long_lines_by_the_utf16_prefix() {
        let prefix = "א".repeat(598) + "😀";
        let first = format!("{prefix}{}", " a".repeat(50_000));
        let second = format!("{prefix}{}", " b".repeat(50_000));
        let entries = [entry(1, Debug, None, &first), entry(2, Debug, None, &second)];
        let patterns = group_patterns("s", &entries, None);
        assert_eq!(patterns.len(), 1);
        assert_eq!(patterns[0].template, prefix);
        assert_eq!(patterns[0].count, 2);
        assert_eq!(patterns[0].sample, second);
        assert_eq!(mask_message(&("א".repeat(599) + "😀")), "א".repeat(599) + "�");
    }
}
