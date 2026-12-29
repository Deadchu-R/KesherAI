//! SH3.1: searching parsed log entries (packages/core/src/log-search.ts) and which error patterns are new
//! (log-alerts.ts). A library: nothing calls it yet, and the app keeps the TypeScript.
//!
//! Entries and patterns come in through small traits, so this file does not depend on the log reader. A regular
//! expression is run only when it can be written for Rust with JavaScript's meaning; anything else (and anything
//! JavaScript itself would refuse as broken, whose message only JavaScript can give) is [`Refusal::Unsupported`],
//! and the app searches itself.

use std::collections::HashSet;

use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};

use crate::leak_guard;
use kesher_base::js;

/// The most hits returned (`MAX_HITS`).
pub const MAX_HITS: usize = 500;
/// Hits returned when no limit is asked (`DEFAULT_HITS`).
pub const DEFAULT_HITS: usize = 200;
/// The most entries of context on each side (`MAX_CONTEXT`).
pub const MAX_CONTEXT: usize = 5;
/// The longest pattern accepted, in UTF-16 units (`MAX_PATTERN_CHARS`).
pub const MAX_PATTERN_CHARS: usize = 200;
/// How much of an entry a regular expression reads.
const REGEX_READS: usize = 8000;
/// How often KesherAI's main log is checked while the alert is on (`LOG_ALERT_EVERY_MS`).
pub const LOG_ALERT_EVERY_MS: u64 = 10 * 60_000;
/// The most pattern ids remembered as already told (`LOG_ALERT_KEEP`).
pub const LOG_ALERT_KEEP: usize = 500;

/// What the search needs from one entry.
pub trait Entry {
    /// When it was written (ms), when the line says.
    fn time(&self) -> Option<f64>;
    fn level(&self) -> &str;
    fn category(&self) -> Option<&str>;
    fn message(&self) -> &str;
    /// Lines that belong to it (a stack trace).
    fn extra(&self) -> &[String];
}

/// What to look for (`LogQuery`); the numbers are as the request gave them.
#[derive(Debug, Default)]
pub struct Query<'a> {
    pub q: Option<&'a str>,
    pub regex: bool,
    pub levels: &'a [&'a str],
    pub cats: &'a [&'a str],
    pub since: Option<f64>,
    pub until: Option<f64>,
    pub context: Option<f64>,
    pub limit: Option<f64>,
}

/// Why a pattern is not searched.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    TooLong,
    RepeatedGroup,
    /// Not written for Rust with the same meaning: the app searches itself.
    Unsupported,
}

impl Refusal {
    /// The words the TypeScript answers with; `None` where only the app can answer.
    pub fn message(self) -> Option<String> {
        match self {
            Refusal::TooLong => Some(format!("The search is longer than {MAX_PATTERN_CHARS} characters.")),
            Refusal::RepeatedGroup => Some(
                "This pattern repeats a repeated group (like (a+)+), which can freeze the search. Write it without the nested repeat.".to_string(),
            ),
            Refusal::Unsupported => None,
        }
    }
}

/// The test made from the user's text.
pub enum Search {
    /// Plain text, lower-cased.
    Text(String),
    Pattern(Box<RegexMatcher>),
}

impl Search {
    pub fn matches(&self, text: &str) -> bool {
        match self {
            Search::Text(needle) => text.to_lowercase().contains(needle.as_str()),
            Search::Pattern(re) => {
                let text = js::head(text, REGEX_READS);
                // Rust's case folding takes the Kelvin sign for k and the long s for s; JavaScript's `i` does not.
                let kept = if text.contains(['\u{212a}', '\u{17f}']) {
                    std::borrow::Cow::Owned(text.replace(['\u{212a}', '\u{17f}'], "\u{fffd}"))
                } else {
                    std::borrow::Cow::Borrowed(text)
                };
                re.is_match(kept.as_bytes()).unwrap_or(false)
            }
        }
    }
}

/// `makeMatcher`: plain text (any case), or a regular expression that cannot freeze the app's own search.
pub fn make_matcher(q: &str, regex: bool) -> Result<Search, Refusal> {
    if js::len(q) > MAX_PATTERN_CHARS {
        return Err(Refusal::TooLong);
    }
    if !regex {
        return Ok(Search::Text(q.to_lowercase()));
    }
    let nested = js::pattern(r"\((?:[^()\\]|\\[^\n\r\x{2028}\x{2029}])*[+*}](?:[^()\\]|\\[^\n\r\x{2028}\x{2029}])*\){S}*[+*{]", false);
    let stars = js::pattern(r"(?:\.\*){3,}", false);
    if [nested, stars].iter().any(|p| p.is_match(q.as_bytes()).unwrap_or(true)) {
        return Err(Refusal::RepeatedGroup);
    }
    let source = translate(q).ok_or(Refusal::Unsupported)?;
    let re = RegexMatcherBuilder::new().case_insensitive(true).size_limit(10 << 20).build(&source);
    re.map(|re| Search::Pattern(Box::new(re))).map_err(|_| Refusal::Unsupported)
}

const SPACE: &str = r"\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";

/// A JavaScript pattern (flag `i`, no `u`) written for Rust, or `None` outside the part both read the same way.
fn translate(q: &str) -> Option<String> {
    let chars: Vec<char> = q.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    // Whether what was just written can be repeated.
    let mut atom = false;
    let mut depth = 0u32;
    while i < chars.len() {
        let c = chars[i];
        i += 1;
        match c {
            '.' => out.push_str(r"[^\n\r\x{2028}\x{2029}]"),
            '^' => out.push_str(r"\A"),
            '$' => out.push_str(r"\z"),
            '|' => out.push('|'),
            '(' => {
                depth += 1;
                if chars.get(i) == Some(&'?') {
                    if chars.get(i + 1) != Some(&':') {
                        return None;
                    }
                    i += 2;
                }
                out.push_str("(?:");
            }
            ')' => {
                depth = depth.checked_sub(1)?;
                out.push(')');
            }
            '*' | '+' | '?' | '{' => {
                if !atom {
                    return None;
                }
                if c == '{' {
                    let end = i + chars[i..].iter().position(|&c| c == '}')?;
                    let inside: String = chars[i..end].iter().collect();
                    let number = |n: &str| (!n.is_empty() && n.len() <= 3 && n.bytes().all(|b| b.is_ascii_digit())).then(|| n.parse::<u32>().ok()).flatten();
                    let good = match inside.split_once(',') {
                        None => number(&inside).is_some(),
                        Some((low, "")) => number(low).is_some(),
                        Some((low, high)) => number(low)? <= number(high)?,
                    };
                    if !good {
                        return None;
                    }
                    out.push('{');
                    out.push_str(&inside);
                    out.push('}');
                    i = end + 1;
                } else {
                    out.push(c);
                }
                // A lazy mark may follow; anything else that repeats a repeat is broken in JavaScript.
                if chars.get(i) == Some(&'?') {
                    out.push('?');
                    i += 1;
                }
                atom = false;
                continue;
            }
            '[' => i = class(&chars, i, &mut out)?,
            ']' | '}' => return None,
            '\\' => {
                let e = *chars.get(i)?;
                i += 1;
                match e {
                    'd' => out.push_str("[0-9]"),
                    'D' => out.push_str("[^0-9]"),
                    'w' => out.push_str("[0-9A-Za-z_]"),
                    'W' => out.push_str("(?-i:[^0-9A-Za-z_])"),
                    's' => out.push_str(&format!("[{SPACE}]")),
                    'S' => out.push_str(&format!("[^{SPACE}]")),
                    'b' | 'B' => {
                        out.push_str(if e == 'b' { r"(?-u:\b)" } else { return None });
                        atom = false;
                        continue;
                    }
                    't' | 'n' | 'r' => {
                        out.push('\\');
                        out.push(e);
                    }
                    e if e.is_ascii_punctuation() => literal(e, &mut out)?,
                    _ => return None,
                }
            }
            c => literal(c, &mut out)?,
        }
        atom = !matches!(c, '^' | '$' | '|' | '(');
    }
    (depth == 0).then_some(out)
}

/// One character as itself. A letter outside ASCII that has cases is left to JavaScript.
fn literal(c: char, out: &mut String) -> Option<()> {
    if c.is_ascii_alphanumeric() || c == ' ' || c == '_' {
        out.push(c);
    } else if c.is_ascii_punctuation() {
        out.push('\\');
        // `\<` and `\>` are word edges in Rust.
        if matches!(c, '<' | '>') {
            out.pop();
        }
        out.push(c);
    } else {
        let uncased = c.to_lowercase().eq([c]) && c.to_uppercase().eq([c]);
        if !uncased || c.is_control() {
            return None;
        }
        out.push(c);
    }
    Some(())
}

/// A simple `[...]`: characters, ranges between letters or digits, `\d`. Returns where it ends.
fn class(chars: &[char], mut i: usize, out: &mut String) -> Option<usize> {
    out.push('[');
    if chars.get(i) == Some(&'^') {
        out.push('^');
        i += 1;
    }
    let start = i;
    loop {
        let c = *chars.get(i)?;
        i += 1;
        match c {
            // `[]` and `[^]` mean something else in JavaScript.
            ']' => {
                if i - 1 == start {
                    return None;
                }
                out.push(']');
                return Some(i);
            }
            '\\' => {
                let e = *chars.get(i)?;
                i += 1;
                match e {
                    'd' => out.push_str("0-9"),
                    '\\' | ']' | '[' | '-' | '^' | '.' | '(' | ')' | '/' => {
                        out.push('\\');
                        out.push(e);
                    }
                    _ => return None,
                }
                // A range that starts at an escape is left to JavaScript.
                if chars.get(i) == Some(&'-') && chars.get(i + 1) != Some(&']') {
                    return None;
                }
            }
            '[' | '&' | '~' => return None,
            c if chars.get(i) == Some(&'-') && chars.get(i + 1).is_some_and(|&n| n != ']') => {
                let high = chars[i + 1];
                let same = (c.is_ascii_digit() && high.is_ascii_digit())
                    || (c.is_ascii_lowercase() && high.is_ascii_lowercase())
                    || (c.is_ascii_uppercase() && high.is_ascii_uppercase())
                    || (('א'..='ת').contains(&c) && ('א'..='ת').contains(&high));
                if !same || c > high {
                    return None;
                }
                out.push(c);
                out.push('-');
                out.push(high);
                i += 2;
            }
            '-' => out.push_str(r"\-"),
            c if c.is_ascii_punctuation() => {
                out.push('\\');
                if matches!(c, '<' | '>') {
                    out.pop();
                }
                out.push(c);
            }
            c => literal(c, out)?,
        }
    }
}

/// One hit: the entry's place and the entries of context around it.
#[derive(Debug, PartialEq)]
pub struct Hit {
    pub at: usize,
    pub before: std::ops::Range<usize>,
    pub after: std::ops::Range<usize>,
}

/// The newest hits (oldest first), how many matched in all, and whether that is more than returned.
#[derive(Debug, PartialEq)]
pub struct Found {
    pub hits: Vec<Hit>,
    pub matched: usize,
    pub truncated: bool,
}

/// `searchEntries` over entries, oldest first.
pub fn search_entries<E: Entry>(entries: &[E], query: &Query) -> Result<Found, Refusal> {
    let test = match query.q.map(js::trim) {
        Some(q) if !q.is_empty() => Some(make_matcher(q, query.regex)?),
        _ => None,
    };
    // `Math.floor(Number(x) || fallback)`.
    let number = |v: Option<f64>, fallback: f64| v.filter(|v| *v != 0.0 && !v.is_nan()).unwrap_or(fallback).floor();
    let limit = number(query.limit, DEFAULT_HITS as f64).clamp(1.0, MAX_HITS as f64) as usize;
    let context = number(query.context, 0.0).clamp(0.0, MAX_CONTEXT as f64) as usize;
    // A line without a time takes the one before it.
    let mut last = None;
    let times: Vec<Option<f64>> = entries
        .iter()
        .map(|e| {
            last = e.time().or(last);
            last
        })
        .collect();
    let mut found = Vec::new();
    let mut matched = 0;
    for (i, e) in entries.iter().enumerate().rev() {
        if !query.levels.is_empty() && !query.levels.contains(&e.level()) {
            continue;
        }
        if !query.cats.is_empty() && !query.cats.contains(&e.category().unwrap_or("")) {
            continue;
        }
        if query.since.is_some_and(|since| times[i].is_none_or(|t| t < since)) || query.until.is_some_and(|until| times[i].is_none_or(|t| t > until)) {
            continue;
        }
        if let Some(test) = &test {
            let message = if e.extra().is_empty() {
                test.matches(e.message())
            } else {
                test.matches(&format!("{}\n{}", e.message(), e.extra().join("\n")))
            };
            if !message && !e.category().is_some_and(|c| !c.is_empty() && test.matches(c)) {
                continue;
            }
        }
        matched += 1;
        if found.len() < limit {
            found.push(i);
        }
    }
    found.reverse();
    let truncated = matched > found.len();
    let hits = found.into_iter().map(|i| Hit { at: i, before: i.saturating_sub(context)..i, after: i + 1..(i + 1 + context).min(entries.len()) }).collect();
    Ok(Found { hits, matched, truncated })
}

/// What the alert needs from one pattern.
pub trait Pattern {
    fn id(&self) -> &str;
    fn template(&self) -> &str;
    fn level(&self) -> &str;
    fn label(&self) -> Option<&str>;
    fn count(&self) -> f64;
}

/// `freshErrorPatterns`: the error patterns new since the last check (most lines first), and the ids to keep.
pub fn fresh_error_patterns<'a, P: Pattern>(patterns: &'a [P], told: Option<&[String]>) -> (Vec<&'a P>, Vec<String>) {
    let errors = || patterns.iter().filter(|p| p.level() == "error");
    let known: HashSet<&str> = told.unwrap_or(&[]).iter().map(String::as_str).collect();
    let mut fresh: Vec<&P> = match told {
        None => Vec::new(),
        Some(_) => errors().filter(|p| !known.contains(p.id()) && !matches!(p.label(), Some("known" | "ignore"))).collect(),
    };
    fresh.sort_by(|a, b| b.count().total_cmp(&a.count()));
    let mut seen = HashSet::new();
    let mut keep = Vec::new();
    for id in told.unwrap_or(&[]).iter().cloned().chain(errors().map(|p| p.id().to_string())) {
        if seen.insert(id.clone()) {
            keep.push(id);
        }
    }
    keep.drain(..keep.len().saturating_sub(LOG_ALERT_KEEP));
    (fresh, keep)
}

/// The phone note.
#[derive(Debug, PartialEq, Eq)]
pub struct AlertNote {
    pub title: String,
    pub body: String,
    pub path: &'static str,
}

/// `logAlertNote`. A line the leak guard cannot check is not sent ([`leak_guard::Refused`]).
pub fn log_alert_note<P: Pattern>(fresh: &[&P], he: bool) -> Result<AlertNote, leak_guard::Refused> {
    let template = fresh.first().map_or("", |p| p.template());
    let (safe, _) = leak_guard::redact(template, &leak_guard::Context::default())?;
    let line = js::head(&safe, 160);
    let more = fresh.len().saturating_sub(1);
    let title = match (he, fresh.len() > 1) {
        (true, true) => format!("{} שגיאות חדשות ביומן של KesherAI", fresh.len()),
        (true, false) => "שגיאה חדשה ביומן של KesherAI".to_string(),
        (false, true) => format!("{} new errors in KesherAI's log", fresh.len()),
        (false, false) => "New error in KesherAI's log".to_string(),
    };
    let body = match more {
        0 => line.to_string(),
        _ if he => format!("{line}\nועוד {more}"),
        _ => format!("{line}\nand {more} more"),
    };
    Ok(AlertNote { title, body, path: "#/logs?source=kesher-main" })
}
