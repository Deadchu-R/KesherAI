//! Chats with people (WhatsApp, Instagram), read from their exports: `packages/core/src/people-chats.ts` without
//! `writePeopleChat` (it writes files). Library only, no endpoint.
//!
//! - WhatsApp's "Export chat" `.txt`: Android `13/11/2026, 16:20 - Dana: hi`, iPhone `[13/11/2026, 16:20:11] Dana: hi`.
//!   A line with no date continues the message above it; a line with no "Name:" is WhatsApp's own notice.
//! - Instagram's `message_N.json`: newest first, text that was UTF-8 written out as Latin-1 (put back here).
//!
//! The one place this differs from the TypeScript: [`chat_slug`] does not apply Unicode NFKC (no table is kept for
//! it); it folds the full-width ASCII forms and the no-break space, which is what titles bring in practice.

use crate::json::Value;

/// One message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonMessage {
    /// ISO time; empty when the line's date could not be read.
    pub at: String,
    pub sender: String,
    pub text: String,
}

/// Where a chat comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChatSource {
    WhatsApp,
    Instagram,
}

impl ChatSource {
    /// The name the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            ChatSource::WhatsApp => "whatsapp",
            ChatSource::Instagram => "instagram",
        }
    }
}

/// A chat with people.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeopleChat {
    pub source: ChatSource,
    pub title: String,
    pub messages: Vec<PersonMessage>,
}

/// What one person wrote.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonStats {
    pub name: String,
    pub messages: usize,
    pub words: usize,
}

/// What a chat holds in one month.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonthStats {
    pub month: String,
    pub messages: usize,
}

/// What a chat holds, in numbers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeopleChatStats {
    pub messages: usize,
    pub from: String,
    pub to: String,
    pub people: Vec<PersonStats>,
    pub months: Vec<MonthStats>,
}

/// JavaScript's `\s` (and `trim`): Rust's white space without U+0085, with U+FEFF.
fn is_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_space)
}

fn is_mark(c: char) -> bool {
    matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

/// One line that starts with a date.
struct Row {
    a: u32,
    b: u32,
    c: u32,
    h: u32,
    mi: u32,
    s: u32,
    pm: bool,
    am: bool,
    rest: String,
}

/// A run of one to `max` ASCII digits at the start of `s`, and what follows it (`None` when it is longer or absent).
fn digits(s: &str, max: usize) -> Option<(u32, &str)> {
    let n = s.bytes().take_while(u8::is_ascii_digit).count();
    if n == 0 || n > max {
        return None;
    }
    Some((s[..n].parse().ok()?, &s[n..]))
}

fn separator(s: &str) -> Option<&str> {
    s.strip_prefix(['.', '/', '-'])
}

/// What the TypeScript's `WA_LINE` regular expression makes of a line; `None` when it does not match.
fn whatsapp_line(line: &str) -> Option<Row> {
    // `.` does not match a line end, and the pattern is anchored at both ends.
    if line.contains(['\r', '\u{2028}', '\u{2029}']) {
        return None;
    }
    let s = line.strip_prefix('[').unwrap_or(line);
    let (a, s) = digits(s, 4)?;
    let (b, s) = digits(separator(s)?, 2)?;
    let (c, s) = digits(separator(s)?, 4)?;
    let s = s.strip_prefix(',').unwrap_or(s);
    let after = s.trim_start_matches(is_space);
    if after.len() == s.len() {
        return None;
    }
    let (h, s) = digits(after, 2)?;
    let s = s.strip_prefix([':', '.'])?;
    let (mi, mut s) = digits_exact_two(s)?;
    let mut sec = 0;
    if let Some(t) = s.strip_prefix([':', '.']) {
        if let Some((v, t)) = digits_exact_two(t) {
            sec = v;
            s = t;
        }
    }
    s = s.trim_start_matches(is_space);
    let (mut pm, mut am) = (false, false);
    if let Some((half, t)) = half_of_day(s) {
        pm = half.starts_with(['p', 'P', 'א']);
        am = !pm;
        s = t;
    }
    s = s.strip_prefix(']').unwrap_or(s);
    s = s.trim_start_matches(is_space);
    if let Some(t) = s.strip_prefix('-') {
        s = t.trim_start_matches(is_space);
    }
    Some(Row { a, b, c, h, mi, s: sec, pm, am, rest: s.to_string() })
}

/// Exactly two digits (the next character may be anything, a digit included).
fn digits_exact_two(s: &str) -> Option<(u32, &str)> {
    let b = s.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_digit() && b[1].is_ascii_digit() {
        Some((u32::from(b[0] - b'0') * 10 + u32::from(b[1] - b'0'), &s[2..]))
    } else {
        None
    }
}

/// `[AaPp]\.?[Mm]\.?`, `לפנה״צ` or `אחה״צ` at the start of `s`.
fn half_of_day(s: &str) -> Option<(&str, &str)> {
    for word in ["לפנה״צ", "אחה״צ"] {
        if let Some(t) = s.strip_prefix(word) {
            return Some((word, t));
        }
    }
    let mut it = s.char_indices();
    let (_, first) = it.next()?;
    if !matches!(first, 'A' | 'a' | 'P' | 'p') {
        return None;
    }
    let mut end = 1;
    let mut rest = &s[1..];
    if let Some(t) = rest.strip_prefix('.') {
        rest = t;
        end += 1;
    }
    if !rest.starts_with(['M', 'm']) {
        return None;
    }
    rest = &rest[1..];
    end += 1;
    if let Some(t) = rest.strip_prefix('.') {
        rest = t;
        end += 1;
    }
    Some((&s[..end], rest))
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// Reads a WhatsApp "Export chat" text file; `title` is the chat's name (from the file's name).
pub fn parse_whatsapp(text: &str, title: &str) -> PeopleChat {
    let mut rows: Vec<Row> = Vec::new();
    for raw in text.split('\n') {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        let line: String = raw.chars().filter(|&c| !is_mark(c)).map(|c| if c == '\u{202f}' || c == '\u{a0}' { ' ' } else { c }).collect();
        if let Some(row) = whatsapp_line(&line) {
            rows.push(row);
        } else if let Some(last) = rows.last_mut() {
            if !js_trim(&line).is_empty() {
                last.rest.push('\n');
                last.rest.push_str(&line);
            }
        }
    }
    // Which number is the day? A year first means year-month-day; otherwise a number above 12 settles it; with no
    // such number, day first.
    let year_first = rows.iter().any(|r| r.a > 31);
    let month_first = !year_first && !rows.iter().any(|r| r.a > 12) && rows.iter().any(|r| r.b > 12);
    let mut messages = Vec::new();
    for r in &rows {
        let Some(at) = r.rest.find(": ") else { continue };
        let sep = utf16_len(&r.rest[..at]);
        // WhatsApp's own notices have no sender.
        if !(1..=60).contains(&sep) {
            continue;
        }
        let sender = js_trim(&r.rest[..at]);
        let body = js_trim(&r.rest[at + 2..]);
        if body.is_empty() {
            continue;
        }
        let (y, mo, d) = if year_first {
            (r.a, r.b, r.c)
        } else if month_first {
            (r.c, r.a, r.b)
        } else {
            (r.c, r.b, r.a)
        };
        let year = if y < 100 { 2000 + y } else { y };
        let hour = if r.pm && r.h < 12 {
            r.h + 12
        } else if r.am && r.h == 12 {
            0
        } else {
            r.h
        };
        let ok = (1..=12).contains(&mo) && (1..=31).contains(&d) && hour < 24;
        let at = if ok { format!("{year}-{mo:02}-{d:02}T{hour:02}:{:02}:{:02}", r.mi, r.s) } else { String::new() };
        messages.push(PersonMessage { at, sender: sender.to_string(), text: body.to_string() });
    }
    PeopleChat { source: ChatSource::WhatsApp, title: title.to_string(), messages }
}

/// Instagram writes UTF-8 bytes as Latin-1 characters: put the text back.
fn fix_instagram_text(s: &str) -> String {
    if !s.chars().any(|c| c as u32 >= 0x80) || s.chars().any(|c| c as u32 > 0xff) {
        return s.to_string();
    }
    let bytes: Vec<u8> = s.chars().map(|c| c as u32 as u8).collect();
    match String::from_utf8(bytes) {
        Ok(fixed) if !fixed.contains('\u{fffd}') => fixed,
        _ => s.to_string(),
    }
}

/// `new Date(ms).toISOString().slice(0, 19)`; `Err` where JavaScript throws (a time out of its range).
fn iso_seconds(ms: f64) -> Result<String, String> {
    if ms.abs() > 8.64e15 {
        return Err("Invalid time value".to_string());
    }
    let ms = ms.trunc() as i64;
    let secs = ms.div_euclid(1000);
    let (days, rest) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    let year = if (0..=9999).contains(&y) { format!("{y:04}") } else { format!("{}{:06}", if y < 0 { '-' } else { '+' }, y.abs()) };
    Ok(format!("{year}-{m:02}-{d:02}T{:02}:{:02}:{:02}", rest / 3600, rest % 3600 / 60, rest % 60))
}

/// Reads Instagram's `message_N.json` files of one thread (any order, already parsed); oldest message first.
pub fn parse_instagram(parts: &[Value]) -> Result<PeopleChat, String> {
    let mut messages = Vec::new();
    let mut title = String::new();
    for part in parts {
        if !matches!(part, Value::Obj(_)) {
            continue;
        }
        if title.is_empty() {
            if let Some(t) = part.get("title").and_then(Value::as_str) {
                title = fix_instagram_text(t);
            }
        }
        let Some(Value::Arr(list)) = part.get("messages") else { continue };
        for m in list {
            let sender = m.get("sender_name").and_then(Value::as_str).map(fix_instagram_text).unwrap_or_default();
            let time = match m.get("timestamp_ms") {
                Some(Value::Num(_)) => m.get("timestamp_ms").and_then(Value::as_f64).filter(|t| t.is_finite()),
                _ => None,
            };
            let mut text = m.get("content").and_then(Value::as_str).map(fix_instagram_text).unwrap_or_default();
            if text.is_empty() {
                let is_list = |key: &str| matches!(m.get(key), Some(Value::Arr(_)));
                text = if is_list("photos") {
                    "[photo]".to_string()
                } else if is_list("videos") {
                    "[video]".to_string()
                } else if is_list("audio_files") {
                    "[voice message]".to_string()
                } else if let Some(link) = m.get("share").and_then(|s| s.get("link")).and_then(Value::as_str) {
                    format!("[shared] {link}")
                } else {
                    String::new()
                };
            }
            if sender.is_empty() || text.is_empty() {
                continue;
            }
            let at = match time {
                Some(t) => iso_seconds(t)?,
                None => String::new(),
            };
            messages.push(PersonMessage { at, sender, text });
        }
    }
    if messages.is_empty() {
        return Err("This file has no Instagram messages. Use message_1.json from messages/inbox/<the chat> in Instagram's export (JSON format).".to_string());
    }
    messages.sort_by(|a, b| a.at.cmp(&b.at));
    Ok(PeopleChat { source: ChatSource::Instagram, title: if title.is_empty() { "Instagram".to_string() } else { title }, messages })
}

/// Who wrote how much, and when.
pub fn chat_stats(chat: &PeopleChat) -> PeopleChatStats {
    let mut people: Vec<PersonStats> = Vec::new();
    let mut months: Vec<MonthStats> = Vec::new();
    for m in &chat.messages {
        let at = match people.iter().position(|p| p.name == m.sender) {
            Some(i) => i,
            None => {
                people.push(PersonStats { name: m.sender.clone(), messages: 0, words: 0 });
                people.len() - 1
            }
        };
        people[at].messages += 1;
        people[at].words += m.text.split(is_space).filter(|w| !w.is_empty()).count();
        let month = if m.at.is_empty() { "unknown" } else { m.at.get(..7).unwrap_or(&m.at) };
        match months.iter_mut().find(|x| x.month == month) {
            Some(x) => x.messages += 1,
            None => months.push(MonthStats { month: month.to_string(), messages: 1 }),
        }
    }
    let day = |at: &str| at.get(..10).unwrap_or(at).to_string();
    let dated: Vec<&PersonMessage> = chat.messages.iter().filter(|m| !m.at.is_empty()).collect();
    people.sort_by_key(|p| std::cmp::Reverse(p.messages));
    months.sort_by(|a, b| a.month.cmp(&b.month));
    PeopleChatStats {
        messages: chat.messages.len(),
        from: dated.first().map(|m| day(&m.at)).unwrap_or_default(),
        to: dated.last().map(|m| day(&m.at)).unwrap_or_default(),
        people,
        months,
    }
}

/// `\p{L}` or `\p{N}`: Rust's `is_alphabetic` also takes combining marks that have the Alphabetic property.
fn is_letter_or_number(c: char) -> bool {
    if matches!(c, '\u{300}'..='\u{36f}' | '\u{591}'..='\u{5c7}' | '\u{610}'..='\u{61a}' | '\u{64b}'..='\u{65f}') {
        return false;
    }
    c.is_alphabetic() || c.is_numeric()
}

/// A folder-safe name.
pub fn chat_slug(source: &str, title: &str) -> String {
    let folded: String = title
        .chars()
        .map(|c| match c {
            '\u{ff01}'..='\u{ff5e}' => char::from_u32(c as u32 - 0xff01 + 0x21).unwrap_or(c),
            '\u{3000}' | '\u{a0}' => ' ',
            _ => c,
        })
        .collect();
    let mut base = String::new();
    let mut dash = false;
    for c in folded.chars() {
        if is_letter_or_number(c) {
            if dash {
                base.push('-');
            }
            dash = false;
            base.push(c);
        } else {
            // A dash for each run of other characters; one at the start or the end is trimmed.
            dash = !base.is_empty();
        }
    }
    // `.slice(0, 50)` counts UTF-16 units; a dash left at the cut is not trimmed (the TypeScript trims first).
    let mut kept = String::new();
    let mut units = 0;
    for c in base.chars() {
        if units + c.len_utf16() > 50 {
            break;
        }
        units += c.len_utf16();
        kept.push(c);
    }
    if kept.is_empty() {
        kept = "chat".to_string();
    }
    format!("{source}-{kept}")
}
