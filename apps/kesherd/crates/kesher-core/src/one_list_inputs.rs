//! Inputs for the "one list" report, whole-category rollup, deadline plan, work-list caches, and task splitting
//! across computers (R63). As `packages/core/src/one-list-inputs.ts` and `packages/core/src/split-task.ts` (with the
//! pure helpers from `work-list.ts`, `one-list-sync.ts`, `work-estimate.ts`, `needs-you.ts` and `task-category.ts`
//! that are not already in `kesher-core`). Reuses `tasks::eta`, `tasks::sensitivity::task_size` and
//! `tasks::task_file::{category_from_title, classify_category, is_category}`. Nothing in the app calls this yet.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Condvar, Mutex, OnceLock, PoisonError};
use std::thread;
use std::time::Instant;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;

use kesher_base::js::{found, head, js_space, one_space, pattern, trim};
use crate::json::Value;
use crate::tasks::eta::{accuracy_factor, default_lanes, is_real_run, median, AccuracyGroup, AccuracyRecord};
use crate::tasks::sensitivity::{task_size, Task};
use crate::tasks::task_file::{classify_category, is_category};

// ---------------------------------------------------------------------------------------------------------------------
// Fixed patterns (compiled once; kesher_base::js::pattern).

fn re_cached(cell: &'static OnceLock<RegexMatcher>, source: &str, any_case: bool) -> &'static RegexMatcher {
    cell.get_or_init(|| pattern(source, any_case))
}

macro_rules! pat {
    ($source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        re_cached(&CELL, $source, false)
    }};
    (i $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        re_cached(&CELL, $source, true)
    }};
}

fn is_ascii_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn is_ascii_word_or_dash(c: char) -> bool {
    is_ascii_word(c) || c == '-'
}

fn prev_char(s: &str, at: usize) -> Option<char> {
    s[..at].chars().next_back()
}

fn next_char(s: &str, at: usize) -> Option<char> {
    s[at..].chars().next()
}

fn js_round(x: f64) -> f64 {
    let low = x.floor();
    if x - low >= 0.5 { low + 1.0 } else { low }
}

/// JavaScript's `Number.prototype.toFixed(1)` for finite non-negative numbers.
fn to_fixed_1(x: f64) -> String {
    if !x.is_finite() {
        return x.to_string();
    }
    let sign = if x < 0.0 { "-" } else { "" };
    let abs = x.abs();
    let scaled = js_round(abs * 10.0) as u64;
    format!("{sign}{}.{}", scaled / 10, scaled % 10)
}

/// JavaScript's `s.replace(/\r\n?/g, "\n")`.
fn normalize_lf(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}

/// JavaScript's `s.toLowerCase().replace(/\s+/g, " ").trim()`.
fn norm_text(s: &str) -> String {
    trim(&one_space(&s.to_lowercase())).to_string()
}

/// A line separator in JS regex where `.` does not match.
fn is_js_line_term(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// Replaces all non-overlapping matches of `re` with `repl`.
fn replace_all_with(s: &str, re: &RegexMatcher, mut repl: impl FnMut(&grep_regex::RegexCaptures, &str) -> String) -> String {
    let Ok(mut caps) = re.new_captures() else { return s.to_string() };
    let mut out = String::with_capacity(s.len());
    let mut last = 0;
    let mut at = 0;
    while at <= s.len() {
        match re.captures_at(s.as_bytes(), at, &mut caps) {
            Ok(true) => {}
            _ => break,
        }
        let Some(m) = caps.get(0) else { break };
        out.push_str(&s[last..m.start()]);
        out.push_str(&repl(&caps, s));
        last = m.end();
        if m.start() == m.end() {
            match next_char(s, at) {
                Some(c) => at += c.len_utf8(),
                None => break,
            }
        } else {
            at = m.end();
        }
    }
    out.push_str(&s[last..]);
    out
}

// ---------------------------------------------------------------------------------------------------------------------
// Task categories (packages/shared/src/task-category.ts).

pub const TASK_CATEGORIES: [&str; 20] = [
    "0a", "0b", "redesign", "0c", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "engines", "models", "editors", "study", "platform", "future",
];

fn category_rank(c: Option<&str>) -> usize {
    c.and_then(|id| TASK_CATEGORIES.iter().position(|&x| x == id)).unwrap_or(TASK_CATEGORIES.len())
}


fn number_to_category(raw: &str) -> Option<&'static str> {
    match raw {
        "0a2" => Some("0a"),
        "11" => Some("engines"),
        "12" => Some("models"),
        "13" => Some("editors"),
        "14" => Some("study"),
        "15" => Some("platform"),
        "16" => Some("redesign"),
        "17" => Some("future"),
        _ => TASK_CATEGORIES.iter().copied().find(|&c| c == raw),
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Work-list parsing (packages/shared/src/work-list.ts).

pub const WORK_LIST_TITLE_CHARS: usize = 140;
pub const WORK_LIST_TEXT_BYTES: usize = 2048;
pub const WORK_LIST_SECTION_CHARS: usize = 200;
pub const WORK_LIST_ID_PREFIX_CHARS: usize = 60;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkListItem {
    pub id: String,
    pub section: String,
    /// `done`, `doing`, `next`, `roee`, `paused`.
    pub status: &'static str,
    pub title: String,
    pub text: String,
    pub order: usize,
    pub line: usize,
}

fn status_from_mark(mark: &str) -> &'static str {
    match mark {
        "✅" => "done",
        "🔨" => "doing",
        "⬜" => "next",
        "👤" => "roee",
        "⏸" => "paused",
        _ => "doing",
    }
}

fn mark_of_status(status: &str) -> &'static str {
    match status {
        "done" => "✅",
        "doing" => "🟨",
        "next" => "⬜",
        "roee" => "👤",
        "paused" => "⏸",
        _ => "",
    }
}

/// Replaces `/(\*\*|__)(.+?)\1/g` with `$2` (`.` does not cross JS line terminators).
fn strip_bold_underline(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < bytes.len() {
        let delim = if bytes[i..].starts_with(b"**") {
            Some("**")
        } else if bytes[i..].starts_with(b"__") {
            Some("__")
        } else {
            None
        };
        if let Some(d) = delim {
            let content_start = i + 2;
            let mut j = content_start;
            let mut found_end = None;
            while j < bytes.len() {
                let c = s[j..].chars().next().unwrap();
                if is_js_line_term(c) {
                    break;
                }
                if j > content_start && bytes[j..].starts_with(d.as_bytes()) {
                    found_end = Some(j);
                    break;
                }
                j += c.len_utf8();
            }
            if let Some(end) = found_end {
                out.push_str(&s[content_start..end]);
                i = end + 2;
                continue;
            }
        }
        let c = s[i..].chars().next().unwrap();
        out.push(c);
        i += c.len_utf8();
    }
    out
}

/// Replaces `/(^|[\s(])\*(\S(?:.*?\S)?)\*(?=[\s).,:;!?]|$)/g` with `$1$2`.
fn strip_italic_star(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        let c = s[i..].chars().next().unwrap();
        let before_ok = i == 0 || prev_char(s, i).is_some_and(|p| js_space(p) || p == '(');
        if c == '*' && before_ok {
            let start = i + 1;
            if let Some(first) = next_char(s, start) {
                if !js_space(first) && !is_js_line_term(first) {
                    // Check single-char italic `*a*` first, else scan non-greedily for `\S*(?=[\s).,:;!?]|$)`.
                    let mut j = start + first.len_utf8();
                    let mut matched_end = None;
                    if next_char(s, j) == Some('*') {
                        let after = j + 1;
                        if next_char(s, after).is_none_or(|nc| js_space(nc) || ").,:;!?".contains(nc)) {
                            matched_end = Some(j);
                        }
                    }
                    if matched_end.is_none() {
                        let mut prev = first;
                        while j < s.len() {
                            let ch = s[j..].chars().next().unwrap();
                            if is_js_line_term(ch) {
                                break;
                            }
                            if ch == '*' && !js_space(prev) {
                                let after = j + 1;
                                if next_char(s, after).is_none_or(|nc| js_space(nc) || ").,:;!?".contains(nc)) {
                                    matched_end = Some(j);
                                    break;
                                }
                            }
                            prev = ch;
                            j += ch.len_utf8();
                        }
                    }
                    if let Some(end) = matched_end {
                        out.push_str(&s[start..end]);
                        i = end + 1;
                        continue;
                    }
                }
            }
        }
        out.push(c);
        i += c.len_utf8();
    }
    out
}

/// Removes inline markdown (`stripMarkdown`).
pub fn strip_markdown(s: &str) -> String {
    let links = pat!(r"!?\[([^\]]*)\]\([^)]*\)");
    let strike = pat!(r"~~(.+?)~~");
    let code = pat!(r"`([^`]*)`");
    let html = pat!(r"<[^>]{1,100}>");
    let s = replace_all_with(s, links, |caps, src| caps.get(1).map_or("", |m| &src[m.start()..m.end()]).to_string());
    let s = strip_bold_underline(&s);
    let s = replace_all_with(&s, strike, |caps, src| caps.get(1).map_or("", |m| &src[m.start()..m.end()]).to_string());
    let s = strip_italic_star(&s);
    let s = replace_all_with(&s, code, |caps, src| caps.get(1).map_or("", |m| &src[m.start()..m.end()]).to_string());
    replace_all_with(&s, html, |_, _| String::new())
}

/// `hash53` (cyrb53 over UTF-16 code units, base 36 padded to 11).
fn hash53(s: &str) -> String {
    let mut h1: u32 = 0xdead_beef;
    let mut h2: u32 = 0x41c6_ce57;
    for unit in s.encode_utf16() {
        let c = u32::from(unit);
        h1 = (h1 ^ c).wrapping_mul(2_654_435_761);
        h2 = (h2 ^ c).wrapping_mul(1_597_334_677);
    }
    h1 = (h1 ^ (h1 >> 16)).wrapping_mul(2_246_822_507) ^ (h2 ^ (h2 >> 13)).wrapping_mul(3_266_489_909);
    h2 = (h2 ^ (h2 >> 16)).wrapping_mul(2_246_822_507) ^ (h1 ^ (h1 >> 13)).wrapping_mul(3_266_489_909);
    let mut val = 4_294_967_296u64 * u64::from(2_097_151 & h2) + u64::from(h1);
    if val == 0 {
        return "00000000000".to_string();
    }
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut buf = Vec::with_capacity(11);
    while val > 0 {
        buf.push(DIGITS[(val % 36) as usize]);
        val /= 36;
    }
    while buf.len() < 11 {
        buf.push(b'0');
    }
    buf.reverse();
    String::from_utf8(buf).unwrap()
}

/// `workListId`.
pub fn work_list_id(section: &str, text: &str) -> String {
    let flat = one_space(text);
    let trimmed = trim(&flat);
    let start = head(trimmed, WORK_LIST_ID_PREFIX_CHARS);
    format!("w-{}", hash53(&format!("{section}\n{start}")))
}

fn cut_bytes(s: &str, bytes: usize) -> String {
    if s.len() <= bytes {
        return s.to_string();
    }
    let mut out = String::new();
    let mut used = 3usize;
    for ch in s.chars() {
        let n = ch.len_utf8();
        if used + n > bytes {
            break;
        }
        out.push(ch);
        used += n;
    }
    format!("{}…", out.trim_end_matches(js_space))
}

fn first_sentence(s: &str) -> String {
    let flat = one_space(s);
    let flat = trim(&flat);
    let end_re = pat!(r"[.!?]({S}|$)");
    let one = match end_re.find(flat.as_bytes()).ok().flatten() {
        Some(m) => {
            let first = flat[m.start()..].chars().next().map_or(1, char::len_utf8);
            &flat[..m.start() + first]
        }
        None => flat,
    };
    if one.encode_utf16().count() <= WORK_LIST_TITLE_CHARS {
        one.to_string()
    } else {
        format!("{}…", head(one, WORK_LIST_TITLE_CHARS - 1).trim_end_matches(js_space))
    }
}

fn indent_of(s: &str) -> usize {
    s.replace('\t', "    ").encode_utf16().count()
}

fn leading_space(s: &str) -> &str {
    let end = s.find(|c: char| !js_space(c)).unwrap_or(s.len());
    &s[..end]
}

fn strip_mark(s: &str, partial: bool) -> Option<(&'static str, &str)> {
    let marks: &[&str] = if partial { &["✅", "🔨", "⬜", "👤", "⏸", "🟨"] } else { &["✅", "🔨", "⬜", "👤", "⏸"] };
    for &mark in marks {
        if let Some(mut rest) = s.strip_prefix(mark) {
            if let Some(after) = rest.strip_prefix('\u{fe0f}') {
                rest = after;
            }
            rest = rest.trim_start_matches(js_space);
            return Some((mark, rest));
        }
    }
    None
}

fn collapse_triple_newlines(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut count = 0usize;
    for c in s.chars() {
        if c == '\n' {
            count += 1;
            if count <= 2 {
                out.push('\n');
            }
        } else {
            count = 0;
            out.push(c);
        }
    }
    out
}

/// `workListLines(markdown, { partial })`.
pub fn work_list_lines(markdown: &str, partial: bool) -> Vec<WorkListItem> {
    let normalized = normalize_lf(markdown);
    let lines: Vec<&str> = normalized.split('\n').collect();
    let fence_re = pat!(r"^{S}*(```|~~~)");
    let head_re = pat!(r"^#{1,6}{S}+(.+?){S}*#*{S}*$");
    let bullet_re = pat!(r"^({S}*)(?:[-*+]|\d{1,3}[.)]){S}+(?:(.*))$");

    let mut out: Vec<WorkListItem> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut section = String::new();
    let mut in_fence = false;
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i];
        if found(fence_re, line) {
            in_fence = !in_fence;
        }
        if in_fence {
            i += 1;
            continue;
        }
        if let Ok(mut caps) = head_re.new_captures() {
            if head_re.captures(line.as_bytes(), &mut caps).unwrap_or(false) {
                if let Some(m) = caps.get(1) {
                    let h = strip_markdown(&line[m.start()..m.end()]);
                    section = head(trim(&h), WORK_LIST_SECTION_CHARS).to_string();
                }
                i += 1;
                continue;
            }
        }
        let mut bullet_indent = None;
        let mut bullet_rest = None;
        if let Ok(mut caps) = bullet_re.new_captures() {
            if bullet_re.captures(line.as_bytes(), &mut caps).unwrap_or(false) {
                bullet_indent = caps.get(1).map(|m| &line[m.start()..m.end()]);
                bullet_rest = caps.get(2).map(|m| &line[m.start()..m.end()]);
            }
        }
        let (Some(b_ind), Some(b_rest)) = (bullet_indent, bullet_rest) else {
            i += 1;
            continue;
        };
        let Some((mark, after_mark)) = strip_mark(b_rest, partial) else {
            i += 1;
            continue;
        };
        let status = status_from_mark(mark);
        let indent = indent_of(b_ind);
        let mut first = vec![after_mark.to_string()];
        let mut sub: Vec<String> = Vec::new();
        let mut j = i + 1;
        while j < lines.len() {
            let next = lines[j];
            if trim(next).is_empty() {
                let after = lines[j + 1..].iter().copied().find(|l| !trim(l).is_empty());
                if after.is_none_or(|a| indent_of(leading_space(a)) <= indent) {
                    break;
                }
                sub.push(String::new());
                j += 1;
                continue;
            }
            if indent_of(leading_space(next)) <= indent || found(head_re, next) {
                break;
            }
            if sub.is_empty() && !found(bullet_re, next) {
                first.push(trim(next).to_string());
            } else {
                let expanded = next.replace('\t', "    ");
                let drop_units = (indent + 2).min(indent_of(leading_space(next)));
                let mut units = 0usize;
                let mut byte_at = expanded.len();
                for (bi, ch) in expanded.char_indices() {
                    if units >= drop_units {
                        byte_at = bi;
                        break;
                    }
                    units += ch.len_utf16();
                }
                sub.push(expanded[byte_at..].to_string());
            }
            j += 1;
        }
        let at = i;
        i = j;
        let lead = trim(&strip_markdown(&first.join(" "))).to_string();
        if lead.is_empty() {
            continue;
        }
        let mut body_parts = Vec::with_capacity(1 + sub.len());
        body_parts.push(lead.clone());
        for s in &sub {
            body_parts.push(strip_markdown(s).trim_end_matches(js_space).to_string());
        }
        let body = trim(&collapse_triple_newlines(&body_parts.join("\n"))).to_string();
        let mut id = work_list_id(&section, &lead);
        let n = *seen.entry(id.clone()).and_modify(|c| *c += 1).or_insert(1);
        if n > 1 {
            id = format!("{id}-{n}");
        }
        out.push(WorkListItem {
            id,
            section: section.clone(),
            status,
            title: first_sentence(&lead),
            text: cut_bytes(&body, WORK_LIST_TEXT_BYTES),
            order: out.len(),
            line: at,
        });
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------------
// Sync helpers (packages/shared/src/one-list-sync.ts).

/// Finds all `ITEM_ID = /(?<![\w-])w-[0-9a-z]{11}(?:-\d+)?(?![\w-])/g` matches.
fn find_item_ids(text: &str) -> Vec<&str> {
    let re = pat!(r"w-[0-9a-z]{11}(?:-\d+)?");
    let mut out = Vec::new();
    let mut at = 0;
    while at < text.len() {
        let Ok(Some(m)) = re.find_at(text.as_bytes(), at) else { break };
        let before_ok = prev_char(text, m.start()).is_none_or(|c| !is_ascii_word_or_dash(c));
        let after_ok = next_char(text, m.end()).is_none_or(|c| !is_ascii_word_or_dash(c));
        if before_ok && after_ok {
            out.push(&text[m.start()..m.end()]);
            at = m.end();
        } else {
            at = m.start() + next_char(text, m.start()).map_or(1, char::len_utf8);
        }
    }
    out
}

/// Finds all `TASK_ID = /(?<![\w-])[rs]-\d{8}-\d+(?!\w)/g` matches.
fn find_task_ids(text: &str) -> Vec<&str> {
    let re = pat!(r"[rs]-\d{8}-\d+");
    let mut out = Vec::new();
    let mut at = 0;
    while at < text.len() {
        let Ok(Some(m)) = re.find_at(text.as_bytes(), at) else { break };
        let before_ok = prev_char(text, m.start()).is_none_or(|c| !is_ascii_word_or_dash(c));
        let after_ok = next_char(text, m.end()).is_none_or(|c| !is_ascii_word(c));
        if before_ok && after_ok {
            out.push(&text[m.start()..m.end()]);
            at = m.end();
        } else {
            at = m.start() + next_char(text, m.start()).map_or(1, char::len_utf8);
        }
    }
    out
}

fn names_work_item(goal: &str, note: Option<&str>, notes: Option<&str>) -> bool {
    let text = [Some(goal), note, notes].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n");
    !find_item_ids(&text).is_empty()
}

fn work_item_line_of(goal: &str, note: Option<&str>, notes: Option<&str>, items: &[WorkListItem]) -> Option<String> {
    let text = [Some(goal), note, notes].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n");
    for id in find_item_ids(&text) {
        if let Some(item) = items.iter().find(|i| i.id == id) {
            return Some(format!("{} {}", mark_of_status(item.status), item.title));
        }
    }
    None
}

fn cat_exec(text: &str, re: &RegexMatcher) -> Option<String> {
    let mut at = 0;
    let Ok(mut caps) = re.new_captures() else { return None };
    while at <= text.len() {
        if !re.captures_at(text.as_bytes(), at, &mut caps).unwrap_or(false) {
            break;
        }
        let m = caps.get(0)?;
        let cap1 = caps.get(1)?;
        let after_ok = next_char(text, m.end()).is_none_or(|c| !is_ascii_word(c) && c != '.');
        if after_ok {
            return Some(text[cap1.start()..cap1.end()].to_lowercase());
        }
        at = m.start() + next_char(text, m.start()).map_or(1, char::len_utf8);
    }
    None
}

fn item_category(title: &str, section: &str) -> Option<&'static str> {
    let title_re = pat!(i r"{B}cat{S}+(0a2|0a|0b|0c|1[0-7]|[1-9])");
    let section_re = pat!(i r"^{S}*(?:backlog{S}+)?(0a2|0a|0b|0c|1[0-7]|[1-9])");
    let raw = cat_exec(title, title_re).or_else(|| cat_exec(section, section_re))?;
    let id = number_to_category(&raw)?;
    is_category(id).then_some(id)
}

fn item_name(title: &str) -> String {
    let date_re = pat!(r"^\d{1,2}\.\d{1,2}(?:\.\d{2,4})?{S}+");
    let s = if let Ok(Some(m)) = date_re.find(title.as_bytes()) { &title[m.end()..] } else { title };
    let cat_re = pat!(i r"^cat{S}+(0a2|0a|0b|0c|1[0-7]|[1-9])");
    let s = if let Ok(mut caps) = cat_re.new_captures() {
        if cat_re.captures(s.as_bytes(), &mut caps).unwrap_or(false) {
            let m = caps.get(0).unwrap();
            let after_ok = next_char(s, m.end()).is_none_or(|c| !is_ascii_word(c) && c != '.');
            if after_ok {
                let mut rest = &s[m.end()..];
                let word_re = pat!(r"^{S}+[–-]{S}+(?:אוטונומיה|שליטה מרחוק|אישורים מהשעון|בדיקת מה שיצא|כמו [Cc]laude|כלים בצ'אט|תצוגת סצנה חיה|מתזמן על המעבד|מודל בטלפון|נסיעות|מחברים|טלפון ורכז|ביצועים|מנועי משחק|מודלים|עורכים|לימוד|פלטפורמה|עיצוב מחדש|עתיד|[^ \t\r\n\f\v:·,;]+)");
                if let Ok(Some(wm)) = word_re.find(rest.as_bytes()) {
                    rest = &rest[wm.end()..];
                }
                rest = rest.trim_start_matches(|c: char| js_space(c) || ":·,;–-".contains(c));
                rest
            } else {
                s
            }
        } else {
            s
        }
    } else {
        s
    };
    trim(head(s, 150)).to_string()
}

fn needs_person(text: &str) -> bool {
    let re = pat!(i r"👤|check(?:ed)? on (?:the |a )?(?:pc|phone|device|mac)|on a (?:real )?device|not (?:run|checked) on the pc|roee'?s (?:choice|decision)|needs (?:roee|a mac|a device|an? (?-u:[\w-]+) account)|waits on an? (?-u:[\w-]+) account|store release");
    found(re, text)
}

// ---------------------------------------------------------------------------------------------------------------------
// Needs you (packages/shared/src/needs-you.ts).

fn decision_matches(text: &str) -> bool {
    let fixed = pat!(i r"roee'?s (?:choice|decision|call)|roee (?:to )?(?:decides?|chooses?|picks?)|owner decision|decide first|להחלטת");
    if found(fixed, text) {
        return true;
    }
    let prefix = pat!(i r"(?:needs?|waits? (?:for|on)|waiting for) (?:roee|the owner|a decision|your decision)");
    let exclude = pat!(i r"^'?s? (?:pc|phone|device|check|approval)");
    let mut at = 0;
    while at < text.len() {
        let Ok(Some(m)) = prefix.find_at(text.as_bytes(), at) else { break };
        if !found(exclude, &text[m.end()..]) {
            return true;
        }
        at = m.start() + next_char(text, m.start()).map_or(1, char::len_utf8);
    }
    false
}

fn check_first(text: &str) -> bool {
    let first = text.split('\n').next().unwrap_or("");
    let re = pat!(i r"^(?:\d[\d.]* )?(?:cat \S+ (?:– \S+ )?)?(?:\[[SML]\]\s*|\([SML]\)\s*|[SML][:,]?\s+)?(?:check(?-u:\b)|measure(?-u:\b)|confirm(?-u:\b)|when the pc is back|on the pc(?-u:\b))|(?-u:\b)on roee'?s (?:pc|phone)(?-u:\b)|(?-u:\b)pc only(?-u:\b)");
    found(re, first)
}

fn need_reason(status: &str, text: &str, partial: bool) -> Option<&'static str> {
    if found(pat!(i r"date has passed; no code"), text) {
        return None;
    }
    if found(pat!(i r"(?:needs?|waits? (?:for|on)|waiting for) (?:roee to |the owner to |roee'?s |the owner'?s )?(?:an? |the |your |his )?(?:(?-u:[\w-]+) ){0,2}?(?:account|sign-?in|log-?in|api key|password|oauth client)|needs roee to sign in|roee:? (?:sign|log) ?in|(?:try|once roee) (?:google )?sign(?:s| |-)?in"), text) {
        return Some("login");
    }
    if found(pat!(i r"waits? for (?:roee|the owner) \([^)]*(?-u:\b)(?:run|check|test|testing|benchmark|measure(?-u:\w)*|pc|phone|device|laptop|real)(?-u:\b)"), text) {
        return Some("pc");
    }
    if found(pat!(i r"(?:needs?|waits? (?:for|on)|waiting for) (?:roee'?s |the owner'?s |your )?(?:an? |the )?(?:(?:design )?board )?(?:approval|a download)|(?:design )?board (?:waits for|needs) approval|needs a download|not approved yet|(?:until roee|needs roee to) approves?|waits for roee \((?:ok for|the (?-u:[\w ])*dependency)|לאישור"), text) {
        return Some("approval");
    }
    if decision_matches(text) {
        return Some("decision");
    }
    if found(pat!(i r"no ((?-u:\w)+ )?(?:live|phone|pc|device|app) checks?|no check in the app|not (?:yet )?(?:run|tested|checked|seen|measured|tried|verified)|waiting for (?:a |an |the )?(?:(?-u:[\w-]+) ){0,3}?(?:check|measurement|test|device|phone|pc)|(?:needs|waits? (?:for|on)) (?:a |the )?(?:real )?(?:phone|device|pc|check)|needs? a (?:real |quick )?(?:look|check|run)|(?:check|look|test|measure|run|try|read|verify)(?-u:\w)*\b[^.;]{0,60}\b(?:on|in) (?:a |an |the |his |roee'?s )?(?:real )?(?:pc|phone|device|watch|mac|laptop|unity|unreal|godot|blender)\b|real[- ](?:device|world|export|sleep)[^.;]{0,30}(?:check|test)|live check|to be checked|⬜ (?:check|roee|measure|open|try|run)|(?:(?-u:\b)left|(?-u:\b)still open|(?-u:\b)still missing|(?-u:\b)missing){S}*:{S}*[^.]{0,200}(?-u:\b)(?:check|look|try|measure|hear|roee|pc|phone|device)(?-u:\b)|when convenient|at the weekend|לבדוק|בדיקה"), text)
        || check_first(text)
    {
        return Some("pc");
    }
    if status == "roee" || status == "paused" {
        return Some("decision");
    }
    if partial { None } else { Some("pc") }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeedEntry {
    pub id: String,
    pub category: String,
    pub name: String,
    pub why: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeedsYou {
    pub needs_you: Vec<NeedEntry>,
    pub built: Vec<NeedEntry>,
}

fn needs_you_list(items: &[OpenWorkItem], tasks: &[RollupTask]) -> NeedsYou {
    let held: Vec<&RollupTask> = tasks.iter().filter(|t| t.waits_for_owner == Some(true) && (t.status == "failed" || t.status == "partial")).collect();
    let held_text: Vec<String> = held.iter().map(|t| format!("{}\n{}", t.goal.as_deref().unwrap_or(""), t.note.as_deref().unwrap_or(""))).collect();
    let mut entries: Vec<NeedEntry> = Vec::new();
    for t in held.iter().copied().chain(tasks.iter().filter(|t| t.status == "needs-approval")) {
        let name = if t.title.is_empty() { t.id.clone() } else { t.title.clone() };
        entries.push(NeedEntry { id: t.id.clone(), category: t.category.clone().unwrap_or_else(|| "other".to_string()), name, why: Some("approval") });
    }
    for i in items.iter().filter(|i| i.waits && !held_text.iter().any(|h| h.contains(&i.id))) {
        let name = if i.name.is_empty() { head(&i.text, 80).to_string() } else { i.name.clone() };
        entries.push(NeedEntry { id: i.id.clone(), category: i.category.clone(), name, why: i.why });
    }
    entries.sort_by_key(|e| category_rank(Some(&e.category)));
    let (needs_you, built): (Vec<_>, Vec<_>) = entries.into_iter().partition(|e| e.why.is_some());
    NeedsYou { needs_you, built }
}

// ---------------------------------------------------------------------------------------------------------------------
// Work estimate (packages/shared/src/work-estimate.ts).

pub const WORK_SIZES: [&str; 3] = ["S", "M", "L"];
pub const DEFAULT_ITEM_SIZE: &str = "M";
pub const MIN_SIZE_SAMPLES: usize = 3;
pub const MIN_PROVIDER_SAMPLES: usize = 5;
pub const DEFAULT_HIGH_FACTOR: f64 = 2.0;
const PACE_CAP: f64 = 5.0;
const Z90: f64 = 1.2816;
const ROLLUP_OPEN: [&str; 6] = ["running", "waiting", "queued", "held", "deferred-quota", "waiting-batch"];

fn default_size_minutes(size: &str) -> f64 {
    match size {
        "S" => 15.0,
        "L" => 90.0,
        _ => 35.0,
    }
}

fn size_scale(size: &str) -> f64 {
    match size {
        "S" => 0.5,
        "L" => 2.5,
        _ => 1.0,
    }
}

fn size_index(size: &str) -> usize {
    match size {
        "S" => 0,
        "L" => 2,
        _ => 1,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SizePace {
    pub minutes: f64,
    pub mean: f64,
    pub variance: f64,
    pub p90: f64,
    pub basis: &'static str,
    pub samples: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SizePaces {
    pub s: SizePace,
    pub m: SizePace,
    pub l: SizePace,
}

impl SizePaces {
    pub fn get(&self, size: &str) -> &SizePace {
        match size {
            "S" => &self.s,
            "L" => &self.l,
            _ => &self.m,
        }
    }
}

fn pace_from(samples: &[f64], scale: f64, basis: &'static str, count: usize) -> SizePace {
    let mid = (median(samples) * scale).max(1.0);
    let capped: Vec<f64> = samples.iter().map(|x| (x * scale).min(mid * PACE_CAP)).collect();
    let mean = capped.iter().sum::<f64>() / capped.len() as f64;
    let variance = capped.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / capped.len() as f64;
    let mut sorted = capped;
    sorted.sort_by(f64::total_cmp);
    let p90_idx = (sorted.len() as f64 * 0.9).ceil() as usize;
    let p90 = mid.max(sorted[p90_idx.saturating_sub(1)]);
    SizePace { minutes: mid, mean: mean.max(1.0), variance, p90, basis, samples: count }
}

fn default_pace(size: &str, count: usize) -> SizePace {
    let m = default_size_minutes(size);
    let high = m * DEFAULT_HIGH_FACTOR;
    SizePace { minutes: m, mean: m, variance: ((high - m) / Z90).powi(2), p90: high, basis: "default", samples: count }
}

#[derive(Debug, Clone)]
struct RealRun {
    provider: String,
    size: String,
    ms: f64,
    steps: Option<f64>,
}

fn size_pace(runs: &[RealRun]) -> SizePaces {
    let real: Vec<&RealRun> = runs.iter().filter(|r| is_real_run(r.ms, r.steps)).collect();
    let all: Vec<f64> = real.iter().map(|r| r.ms / 60_000.0).collect();
    let one = |size: &str| {
        let own: Vec<f64> = real.iter().filter(|r| r.size == size).map(|r| r.ms / 60_000.0).collect();
        if own.len() >= MIN_SIZE_SAMPLES {
            pace_from(&own, 1.0, "measured", own.len())
        } else if all.len() >= MIN_SIZE_SAMPLES {
            pace_from(&all, size_scale(size), "scaled", own.len())
        } else {
            default_pace(size, own.len())
        }
    };
    SizePaces { s: one("S"), m: one("M"), l: one("L") }
}

/// `markedSize`: handles `/(?:^|[\s)])([SML])(?=[,:] )|[[(]([SML])(?:[\])]|, | spike)|\bsize:? ([SML])\b/`.
pub fn marked_size(text: &str) -> Option<&'static str> {
    let line = text.split('\n').next().unwrap_or("");
    let bytes = line.as_bytes();
    let mut best: Option<(usize, &'static str)> = None;
    let to_sz = |b: u8| match b {
        b'S' => Some("S"),
        b'M' => Some("M"),
        b'L' => Some("L"),
        _ => None,
    };
    let mut i = 0;
    while i < bytes.len() {
        let c = line[i..].chars().next().unwrap();
        let next_i = i + c.len_utf8();
        // Form 1: (?:^|[\s)])([SML])(?=[,:] )
        if let Some(sz) = to_sz(bytes[i]) {
            let before_ok = i == 0 || prev_char(line, i).is_some_and(|p| js_space(p) || p == ')');
            let after_ok = line[next_i..].starts_with(", ") || line[next_i..].starts_with(": ");
            if before_ok && after_ok {
                best = Some(best.map_or((i, sz), |b| if i < b.0 { (i, sz) } else { b }));
            }
        }
        // Form 2: [[(]([SML])(?:[\])]|, | spike)
        if (c == '[' || c == '(') && next_i < bytes.len() {
            if let Some(sz) = to_sz(bytes[next_i]) {
                let rest = &line[next_i + 1..];
                if rest.starts_with(']') || rest.starts_with(')') || rest.starts_with(", ") || rest.starts_with(" spike") {
                    best = Some(best.map_or((i, sz), |b| if i < b.0 { (i, sz) } else { b }));
                }
            }
        }
        // Form 3: \bsize:? ([SML])\b
        let before_word = prev_char(line, i).is_none_or(|p| !is_ascii_word(p));
        if before_word && line[i..].starts_with("size") {
            let mut rest = &line[i + 4..];
            if let Some(r) = rest.strip_prefix(':') {
                rest = r;
            }
            if let Some(r) = rest.strip_prefix(' ') {
                if let Some(&b) = r.as_bytes().first() {
                    if let Some(sz) = to_sz(b) {
                        if next_char(r, 1).is_none_or(|nc| !is_ascii_word(nc)) {
                            best = Some(best.map_or((i, sz), |b| if i < b.0 { (i, sz) } else { b }));
                        }
                    }
                }
            }
        }
        i = next_i;
    }
    best.map(|(_, s)| s)
}

fn code_left(text: &str) -> bool {
    if found(pat!(i r"(?-u:\b)not (?:yet )?built(?-u:\b)|(?-u:\b)not done yet(?-u:\b)|(?-u:\b)is still open(?-u:\b)"), text) {
        return true;
    }
    let left_re = pat!(i r"(?:(?-u:\b)left|(?-u:\b)still open|(?-u:\b)still missing|(?-u:\b)missing|(?-u:\b)remaining){S}*:{S}*([^.]{0,200})");
    let only_check = pat!(i r"(?-u:\b)(?:check|look|try|test on|hear|measure|render|boards?|roee|owner|on (?:the |a )?(?:real )?(?:pc|phone|device|watch|mac)|real (?-u:[\w-]+) (?:check|export|installer)|at (?:the )?weekend|after the next|needs a download)(?-u:\b)|בדיקה|לבדוק");
    let Ok(mut caps) = left_re.new_captures() else { return false };
    let mut at = 0;
    while at < text.len() {
        if !left_re.captures_at(text.as_bytes(), at, &mut caps).unwrap_or(false) {
            break;
        }
        let Some(m) = caps.get(0) else { break };
        if let Some(g) = caps.get(1) {
            if !found(only_check, &text[g.start()..g.end()]) {
                return true;
            }
        }
        at = if m.start() == m.end() { m.end() + next_char(text, m.end()).map_or(1, char::len_utf8) } else { m.end() };
    }
    false
}

fn item_waits(status: &str, text: &str, partial: bool) -> bool {
    if status == "roee" || status == "paused" {
        return true;
    }
    if partial {
        return !code_left(text);
    }
    let waits_re = pat!(i r"waiting for (?:a |an |the )?(?:(?-u:[\w-]+) ){0,3}?(?:check|measurement|approval|test|download|account|roee|device|phone|pc)|no (?:live|phone|pc|device) check|not (?:yet )?(?:run|tested|checked|seen) (?:yet )?on (?:the |a )?(?:real )?(?:pc|phone|device|watch|mac)|(?:needs|waits? (?:for|on)) (?:the )?(?:owner|roee|a (?:real )?(?:phone|device|check)|approval|a download|sign-?in)|(?:design )?board (?:waits for |needs )?approval|when convenient|ממתינ\S* (?:ל(?:ך|אישור|בדיקה))");
    let check_re = pat!(i r"^(?:\d[\d.]* )?(?:cat \S+ (?:– \S+ )?)?(?:\[[SML]\]\s*|\([SML]\)\s*|[SML][:,]?\s+)?(?:check(?-u:\b)|real-device|real-world test|measure(?-u:\b)|confirm(?-u:\b)|when the pc is back|on the pc(?-u:\b))|(?-u:\b)on roee'?s (?:pc|phone)(?-u:\b)|(?-u:\b)pc only(?-u:\b)");
    needs_person(text) || found(waits_re, text) || found(check_re, text.split('\n').next().unwrap_or(""))
}

fn bullet_category(lines: &[&str], at: usize) -> Option<&'static str> {
    let re = pat!(r"^(0a2|0a|0b|0c|1[0-7]|[1-9])\. \*\*");
    for i in (0..at).rev() {
        let l = lines[i];
        if l.starts_with('#') {
            return None;
        }
        if let Ok(mut caps) = re.new_captures() {
            if re.captures(l.as_bytes(), &mut caps).unwrap_or(false) {
                if let Some(m) = caps.get(1) {
                    return item_category("", &l[m.start()..m.end()]);
                }
            }
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenWorkItem {
    pub id: String,
    pub category: String,
    pub name: String,
    pub text: String,
    pub section: String,
    pub size: String,
    pub marked: bool,
    pub waits: bool,
    pub why: Option<&'static str>,
}

/// `openWorkItems(markdown)`.
pub fn open_work_items(markdown: &str) -> Vec<OpenWorkItem> {
    let normalized = normalize_lf(markdown);
    let lines: Vec<&str> = normalized.split('\n').collect();
    let mut out = Vec::new();
    for i in work_list_lines(markdown, true) {
        if i.status == "done" {
            continue;
        }
        let partial = lines.get(i.line).is_some_and(|l| head(l, 40).contains('🟨'));
        let size = marked_size(&i.text);
        let category = item_category(&i.title, &i.section)
            .or_else(|| bullet_category(&lines, i.line))
            .unwrap_or_else(|| classify_category(&i.title, "", &i.text));
        let waits = item_waits(i.status, &i.text, partial);
        let why = if waits { need_reason(i.status, &i.text, partial) } else { None };
        out.push(OpenWorkItem {
            id: i.id,
            category: category.to_string(),
            name: item_name(&i.title),
            text: i.text,
            section: i.section,
            size: if partial { "S" } else { size.unwrap_or(DEFAULT_ITEM_SIZE) }.to_string(),
            marked: partial || size.is_some(),
            waits,
            why,
        });
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------------
// Input types from one-list-inputs.ts.

#[derive(Debug, Clone, Default)]
pub struct InboxTaskView {
    pub id: String,
    pub title: String,
    pub goal: String,
    pub note: Option<String>,
    pub status: String,
    pub category: Option<String>,
    pub size: Option<String>,
    pub max_files: Option<f64>,
    pub risk: String,
    pub run_by: String,
    pub started_at: Option<f64>,
    pub ended_at: Option<f64>,
    pub steps: Option<f64>,
}

impl InboxTaskView {
    fn task_size_of(&self) -> String {
        task_size(&Task {
            size: self.size.clone().unwrap_or_default(),
            max_files: self.max_files,
            risk: self.risk.clone(),
            ..Task::default()
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OneListTask {
    pub id: String,
    pub title: String,
    pub notes: String,
    pub status: String,
    pub category: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OneListItem {
    pub id: String,
    pub category: String,
    pub status: &'static str,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RollupTask {
    pub id: String,
    pub status: String,
    pub title: String,
    pub goal: Option<String>,
    pub size: String,
    pub provider: String,
    pub note: Option<String>,
    pub waits_for_owner: Option<bool>,
    pub category: Option<String>,
    pub run_minutes: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PaceResult {
    pub pace: SizePaces,
    pub providers: Vec<(String, Vec<(String, SizePace)>)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkRow {
    pub category: String,
    pub tasks: usize,
    pub task_minutes: f64,
    pub items: [usize; 3],
    pub item_minutes: f64,
    pub open: usize,
    pub est_minutes: f64,
    pub high_minutes: f64,
    pub variance: f64,
    pub p90_sum: f64,
    pub eta_at: f64,
    pub waiting: usize,
    pub guess: bool,
    pub covers_rough: bool,
}

impl WorkRow {
    fn empty(category: String) -> Self {
        Self { category, tasks: 0, task_minutes: 0.0, items: [0; 3], item_minutes: 0.0, open: 0, est_minutes: 0.0, high_minutes: 0.0, variance: 0.0, p90_sum: 0.0, eta_at: 0.0, waiting: 0, guess: false, covers_rough: false }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkRollup {
    pub categories: Vec<WorkRow>,
    pub total: WorkRow,
    pub pace: SizePaces,
    pub needs: NeedsYou,
    pub unmarked: usize,
    pub list_read: bool,
    pub providers: Vec<(String, Vec<(String, SizePace)>)>,
    pub accuracy: Option<(f64, usize)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CategoryPlanItem {
    pub id: String,
    pub category: String,
    pub provider: String,
    pub minutes: f64,
    pub minutes90: f64,
    pub running: bool,
    pub no_task: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PlanData {
    pub items: Vec<CategoryPlanItem>,
    pub lanes: Vec<(String, usize)>,
    pub extra: Vec<(String, Value)>,
}

#[derive(Debug, Clone, Default)]
pub struct EtaInputSummary {
    pub run_minutes: HashMap<String, f64>,
    pub tasks_est_minutes: HashMap<String, f64>,
    pub accuracy: Option<(f64, usize)>,
}

// ---------------------------------------------------------------------------------------------------------------------
// Exported functions from packages/core/src/one-list-inputs.ts.

const OWNER_HELD: &str = "Held for you";

/// `oneListTasksOf(tasks)`.
pub fn one_list_tasks_of(tasks: &[InboxTaskView]) -> Vec<OneListTask> {
    tasks
        .iter()
        .map(|t| {
            let mut parts = Vec::new();
            if !t.goal.is_empty() {
                parts.push(t.goal.as_str());
            }
            if let Some(note) = t.note.as_deref().filter(|s| !s.is_empty()) {
                parts.push(note);
            }
            OneListTask { id: t.id.clone(), title: t.title.clone(), notes: parts.join("\n"), status: t.status.clone(), category: t.category.clone() }
        })
        .collect()
}

/// `oneListItemsOf(markdown)`.
pub fn one_list_items_of(markdown: &str) -> Vec<OneListItem> {
    let section_re = pat!(i r"^{S}*(?:backlog{S}+)?(0a2|0a|0b|0c|1[0-7]|[1-9]){B}");
    work_list_lines(markdown, true)
        .into_iter()
        .map(|i| {
            let category = section_re
                .new_captures()
                .ok()
                .and_then(|mut caps| {
                    section_re.captures(i.section.as_bytes(), &mut caps).ok().filter(|&ok| ok).and_then(|_| caps.get(1)).map(|m| i.section[m.start()..m.end()].to_lowercase())
                })
                .unwrap_or_default();
            let status = match i.status {
                "done" => "done",
                "doing" => "partial",
                _ => "todo",
            };
            OneListItem { id: i.id, category, status, title: i.title }
        })
        .collect()
}

/// `workLineReader(read, ttlMs, now)`: caches parsed work-list lines and reads at most once per `ttl_ms` when a task
/// names a work-list item.
pub struct WorkLineReader {
    items: Vec<WorkListItem>,
    at: Option<f64>,
    ttl_ms: f64,
}

impl WorkLineReader {
    pub fn new(ttl_ms: f64) -> Self {
        Self { items: Vec::new(), at: None, ttl_ms }
    }

    pub fn lines_for(&mut self, tasks: &[InboxTaskView], now: f64, mut read: impl FnMut() -> Option<String>) -> Vec<Option<String>> {
        let due = self.at.is_none_or(|at| now - at >= self.ttl_ms);
        if due && tasks.iter().any(|t| names_work_item(&t.goal, t.note.as_deref(), None)) {
            if let Some(md) = read() {
                self.items = work_list_lines(&md, true);
            }
            self.at = Some(now);
        }
        tasks.iter().map(|t| work_item_line_of(&t.goal, t.note.as_deref(), None, &self.items)).collect()
    }
}

/// `rollupTasksOf(tasks, runMinutes)`.
pub fn rollup_tasks_of(tasks: &[InboxTaskView], run_minutes: &HashMap<String, f64>) -> Vec<RollupTask> {
    tasks
        .iter()
        .map(|t| {
            let note = t.note.clone().filter(|s| !s.is_empty());
            let waits_for_owner = note.as_deref().map(|n| n.starts_with(OWNER_HELD));
            RollupTask {
                id: t.id.clone(),
                status: t.status.clone(),
                title: t.title.clone(),
                goal: Some(t.goal.clone()),
                size: t.task_size_of(),
                provider: t.run_by.clone(),
                note,
                waits_for_owner,
                category: t.category.clone().filter(|s| !s.is_empty()),
                run_minutes: run_minutes.get(&t.id).copied(),
            }
        })
        .collect()
}

fn runs_of(tasks: &[InboxTaskView]) -> Vec<RealRun> {
    let mut out = Vec::new();
    for t in tasks {
        if t.status != "done" && t.status != "partial" {
            continue;
        }
        let (Some(start), Some(end)) = (t.started_at.filter(|&x| x != 0.0), t.ended_at.filter(|&x| x != 0.0)) else { continue };
        let run = RealRun { provider: t.run_by.clone(), size: t.task_size_of(), ms: end - start, steps: t.steps.filter(|&x| x != 0.0) };
        if is_real_run(run.ms, run.steps) {
            out.push(run);
        }
    }
    out
}

/// `paceOf(tasks)`.
pub fn pace_of(tasks: &[InboxTaskView]) -> PaceResult {
    let runs = runs_of(tasks);
    let mut seen = Vec::<String>::new();
    for r in &runs {
        if !seen.contains(&r.provider) {
            seen.push(r.provider.clone());
        }
    }
    let mut providers = Vec::new();
    for name in seen {
        let own: Vec<RealRun> = runs.iter().filter(|r| r.provider == name).cloned().collect();
        let sizes: Vec<&str> = WORK_SIZES.into_iter().filter(|&s| own.iter().filter(|r| r.size == s).count() >= MIN_PROVIDER_SAMPLES).collect();
        if !sizes.is_empty() {
            let all = size_pace(&own);
            let entries = sizes.into_iter().map(|s| (s.to_string(), all.get(s).clone())).collect();
            providers.push((name, entries));
        }
    }
    PaceResult { pace: size_pace(&runs), providers }
}

fn guess_correction(pace: &SizePaces, accuracy_records: &[AccuracyRecord], size: &str) -> f64 {
    if pace.get(size).basis == "measured" {
        1.0
    } else {
        accuracy_factor(accuracy_records, AccuracyGroup { provider: Some("claude"), size: Some(size), ..AccuracyGroup::default() })
    }
}

fn uncovered_items(items: &[OpenWorkItem], tasks: &[RollupTask]) -> Vec<OpenWorkItem> {
    let mut named: HashMap<String, Vec<&RollupTask>> = HashMap::new();
    for t in tasks {
        let text = format!("{}\n{}", t.goal.as_deref().unwrap_or(""), t.note.as_deref().unwrap_or(""));
        for id in find_item_ids(&text) {
            named.entry(id.to_string()).or_default().push(t);
        }
    }
    let titles: Vec<(&RollupTask, String)> = tasks.iter().map(|t| (t, norm_text(&t.title))).collect();
    let open: HashSet<&str> = tasks.iter().filter(|t| ROLLUP_OPEN.contains(&t.status.as_str()) || t.status == "needs-approval").map(|t| t.id.as_str()).collect();
    let mut out = Vec::new();
    for item in items {
        let name = norm_text(&item.name);
        let mut own: Vec<&RollupTask> = named.get(&item.id).cloned().unwrap_or_default();
        if name.encode_utf16().count() >= 8 {
            for (t, title) in &titles {
                if title.contains(&name) {
                    own.push(t);
                }
            }
        }
        if own.iter().any(|t| open.contains(t.id.as_str())) || find_task_ids(&item.text).iter().any(|id| open.contains(id)) {
            continue;
        }
        if own.iter().any(|t| t.status != "done" && t.waits_for_owner == Some(true)) {
            let mut copy = item.clone();
            copy.waits = true;
            copy.why = item.why.or(Some("approval"));
            out.push(copy);
        } else if own.iter().any(|t| t.status == "done") {
            let mut copy = item.clone();
            copy.waits = true;
            out.push(copy);
        } else {
            out.push(item.clone());
        }
    }
    out
}

/// A list item no open task covers, written as the task it would be.
#[derive(Debug, Clone, PartialEq)]
pub struct HeldDraft {
    pub item_id: String,
    pub category: String,
    pub size: String,
    pub title: String,
    pub goal: String,
}

/// The number a title starts with, and the category's Hebrew name.
fn title_parts(category: &str) -> (&str, &str) {
    let he = match category {
        "0a" => "אוטונומיה",
        "0b" => "שליטה מרחוק",
        "0c" => "אישורים מהשעון",
        "1" => "בדיקת מה שיצא",
        "2" => "כמו Claude",
        "3" => "כלים בצ'אט",
        "4" => "תצוגת סצנה חיה",
        "5" => "מתזמן על המעבד",
        "6" => "מודל בטלפון",
        "7" => "נסיעות",
        "8" => "מחברים",
        "9" => "טלפון ורכז",
        "10" => "ביצועים",
        "engines" => "מנועי משחק",
        "models" => "מודלים",
        "editors" => "עורכים",
        "study" => "לימוד",
        "platform" => "פלטפורמה",
        "redesign" => "עיצוב מחדש",
        "future" => "עתיד",
        other => other,
    };
    let number = match category {
        "engines" => "11",
        "models" => "12",
        "editors" => "13",
        "study" => "14",
        "platform" => "15",
        "redesign" => "16",
        "future" => "17",
        other => other,
    };
    (number, he)
}

/// `heldDrafts` (work-estimate.ts): in category order.
pub fn held_drafts(items: &[OpenWorkItem], tasks: &[RollupTask]) -> Vec<HeldDraft> {
    let mut seen = HashSet::new();
    let mut out: Vec<HeldDraft> = uncovered_items(items, tasks)
        .into_iter()
        .filter(|i| !i.waits && seen.insert(i.id.clone()))
        .map(|i| {
            let (number, he) = title_parts(&i.category);
            let name = if i.name.is_empty() { &i.id } else { &i.name };
            HeldDraft {
                title: format!("{number} – {he}: {name}"),
                goal: format!("{}\n\nWORK_LIST item: {} (docs/WORK_LIST.md, \"{}\")", i.text, i.id, i.section),
                item_id: i.id,
                category: i.category,
                size: i.size,
            }
        })
        .collect();
    out.sort_by_key(|d| category_rank(Some(&d.category)));
    out
}

#[derive(Debug, Clone, Copy)]
struct Unit {
    task: bool,
    median: f64,
    mean: f64,
    variance: f64,
    p90: f64,
}

fn provider_pace<'a>(providers: &'a [(String, Vec<(String, SizePace)>)], provider: &str, size: &str) -> Option<&'a SizePace> {
    providers.iter().find(|(p, _)| p == provider)?.1.iter().find(|(s, _)| s == size).map(|(_, sp)| sp)
}

fn task_unit(t: &RollupTask, pace: &SizePaces, providers: &[(String, Vec<(String, SizePace)>)]) -> Unit {
    let size = if t.size.is_empty() { DEFAULT_ITEM_SIZE } else { t.size.as_str() };
    let p = provider_pace(providers, &t.provider, size).unwrap_or_else(|| pace.get(size));
    let med = t.run_minutes.unwrap_or(p.minutes);
    let k = med / p.minutes;
    Unit { task: true, median: med, mean: p.mean * k, variance: p.variance * k * k, p90: p.p90 * k }
}

fn high_of(est: f64, variance: f64, p90_sum: f64) -> f64 {
    js_round(est.max(p90_sum.min(est + Z90 * variance.sqrt())))
}

fn sum_rows(rows: &[WorkRow], now: f64) -> WorkRow {
    let mut sum = WorkRow::empty("total".to_string());
    for r in rows {
        sum.tasks += r.tasks;
        sum.task_minutes += r.task_minutes;
        sum.item_minutes += r.item_minutes;
        sum.open += r.open;
        sum.est_minutes += r.est_minutes;
        sum.variance += r.variance;
        sum.p90_sum += r.p90_sum;
        sum.waiting += r.waiting;
        for idx in 0..3 {
            sum.items[idx] += r.items[idx];
        }
        if r.guess {
            sum.guess = true;
        }
    }
    sum.high_minutes = if rows.len() == 1 { rows[0].high_minutes } else { high_of(sum.est_minutes, sum.variance, sum.p90_sum) };
    sum.eta_at = now + sum.est_minutes * 60_000.0;
    sum
}

/// `rollupOf(items, tasks, eta, at)`.
pub fn rollup_of(items: &[OpenWorkItem], tasks: &[InboxTaskView], eta: &EtaInputSummary, at: f64, accuracy_records: &[AccuracyRecord]) -> WorkRollup {
    let PaceResult { pace, providers } = pace_of(tasks);
    let rtasks = rollup_tasks_of(tasks, &eta.run_minutes);
    let mut order: Vec<String> = Vec::new();
    let mut by: HashMap<String, WorkRow> = HashMap::new();
    let mut units: HashMap<String, Vec<Unit>> = HashMap::new();
    let ensure = |c: &str, order: &mut Vec<String>, by: &mut HashMap<String, WorkRow>| {
        if !by.contains_key(c) {
            order.push(c.to_string());
            by.insert(c.to_string(), WorkRow::empty(c.to_string()));
        }
    };
    for t in &rtasks {
        let c = t.category.as_deref().unwrap_or("other");
        if ROLLUP_OPEN.contains(&t.status.as_str()) {
            ensure(c, &mut order, &mut by);
            by.get_mut(c).unwrap().tasks += 1;
            units.entry(c.to_string()).or_default().push(task_unit(t, &pace, &providers));
        }
    }
    let uncovered = uncovered_items(items, &rtasks);
    let needs = needs_you_list(&uncovered, &rtasks);
    for e in &needs.needs_you {
        ensure(&e.category, &mut order, &mut by);
        by.get_mut(&e.category).unwrap().waiting += 1;
    }
    let mut unmarked = 0usize;
    let rough_redesign = pat!(i r"(?-u:\b)rust(?-u:\b)|kesherd");
    for i in &uncovered {
        if i.waits {
            continue;
        }
        ensure(&i.category, &mut order, &mut by);
        let r = by.get_mut(&i.category).unwrap();
        let p = pace.get(&i.size);
        r.items[size_index(&i.size)] += 1;
        let k = guess_correction(&pace, accuracy_records, &i.size);
        units.entry(i.category.clone()).or_default().push(Unit { task: false, median: p.minutes * k, mean: p.mean * k, variance: p.variance * k * k, p90: p.p90 * k });
        if p.basis != "measured" {
            r.guess = true;
        }
        if i.category == "redesign" && found(rough_redesign, &i.text) {
            r.covers_rough = true;
        }
        if !i.marked {
            unmarked += 1;
        }
    }
    order.sort_by_key(|c| category_rank(Some(c)));
    let mut categories = Vec::with_capacity(order.len());
    for c in order {
        let mut r = by.remove(&c).unwrap();
        let own = units.get(&c).map(Vec::as_slice).unwrap_or(&[]);
        let likely = |u: &Unit| if own.len() == 1 { u.median } else { u.mean };
        r.task_minutes = js_round(own.iter().filter(|u| u.task).map(likely).sum::<f64>());
        r.item_minutes = js_round(own.iter().filter(|u| !u.task).map(likely).sum::<f64>());
        r.open = r.tasks + r.items[0] + r.items[1] + r.items[2];
        r.est_minutes = r.task_minutes + r.item_minutes;
        r.variance = js_round(own.iter().map(|u| u.variance).sum::<f64>());
        r.p90_sum = js_round(own.iter().map(|u| u.p90).sum::<f64>());
        r.high_minutes = if own.len() == 1 { r.est_minutes.max(r.p90_sum) } else { high_of(r.est_minutes, r.variance, r.p90_sum) };
        r.eta_at = at + r.est_minutes * 60_000.0;
        categories.push(r);
    }
    let total = sum_rows(&categories, at);
    WorkRollup { categories, total, pace, needs, unmarked, list_read: !items.is_empty(), providers, accuracy: eta.accuracy }
}

/// `planDataOf(items, tasks, eta, claude)`.
pub fn plan_data_of(items: &[OpenWorkItem], tasks: &[InboxTaskView], eta: &EtaInputSummary, claude: &[(String, Value)], accuracy_records: &[AccuracyRecord]) -> PlanData {
    let PaceResult { pace, providers } = pace_of(tasks);
    let rtasks = rollup_tasks_of(tasks, &eta.run_minutes);
    let mut units: Vec<CategoryPlanItem> = Vec::new();
    for t in rtasks.iter().filter(|t| ROLLUP_OPEN.contains(&t.status.as_str())) {
        let u = task_unit(t, &pace, &providers);
        let running = t.status == "running";
        let minutes = if running { eta.tasks_est_minutes.get(&t.id).copied().unwrap_or(u.median) } else { u.median };
        let minutes90 = if u.median != 0.0 { (minutes * u.p90) / u.median } else { u.p90 };
        units.push(CategoryPlanItem {
            id: t.id.clone(),
            category: t.category.clone().unwrap_or_else(|| "other".to_string()),
            provider: if t.provider.is_empty() { "claude".to_string() } else { t.provider.clone() },
            minutes: js_round(minutes),
            minutes90: js_round(minutes90),
            running,
            no_task: false,
        });
    }
    for i in uncovered_items(items, &rtasks).into_iter().filter(|i| !i.waits) {
        let k = guess_correction(&pace, accuracy_records, &i.size);
        let p = pace.get(&i.size);
        units.push(CategoryPlanItem {
            id: i.id,
            category: i.category,
            provider: "claude".to_string(),
            minutes: js_round(p.minutes * k),
            minutes90: js_round(p.p90 * k),
            running: false,
            no_task: true,
        });
    }
    units.sort_by_key(|u| category_rank(Some(&u.category)));
    let mut lanes: Vec<(String, usize)> = Vec::new();
    for u in &units {
        let l = default_lanes(&u.provider);
        match lanes.iter_mut().find(|(k, _)| k == &u.provider) {
            Some(entry) => entry.1 = l,
            None => lanes.push((u.provider.clone(), l)),
        }
    }
    PlanData { items: units, lanes, extra: claude.to_vec() }
}

/// `workItemsCache(read, ttlMs, now)`.
pub struct WorkItemsCache {
    items: Vec<OpenWorkItem>,
    text: Option<String>,
    at: Option<f64>,
    ttl_ms: f64,
}

impl WorkItemsCache {
    pub fn new(ttl_ms: f64) -> Self {
        Self { items: Vec::new(), text: None, at: None, ttl_ms }
    }

    pub fn refresh(&mut self, now: f64, mut read: impl FnMut() -> Option<String>) {
        if self.at.is_some_and(|at| now - at < self.ttl_ms) {
            return;
        }
        if let Some(md) = read() {
            if self.text.as_deref() != Some(md.as_str()) {
                self.items = open_work_items(&md);
                self.text = Some(md);
            }
        }
        self.at = Some(now);
    }

    pub fn now(&mut self, now: f64, read: impl FnMut() -> Option<String>) -> &[OpenWorkItem] {
        self.refresh(now, read);
        &self.items
    }

    pub fn fresh(&mut self, now: f64, read: impl FnMut() -> Option<String>) -> &[OpenWorkItem] {
        self.refresh(now, read);
        &self.items
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Task splitting across computers (packages/core/src/split-task.ts).

pub const WORKER_PROMPT: &str = "You are one of several computers working on parts of one bigger task at the same time. Do ONLY the part you are given, completely and carefully, using the shared context. Do not do the other parts, do not ask questions, and do not add an introduction: reply with the result of your part only. Reply in the language of the task.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SplitPart {
    pub title: String,
    pub task: String,
}

pub type SplitTurnFn = Arc<dyn Fn(&str, &str) -> Result<String, String> + Send + Sync>;

#[derive(Clone)]
pub struct SplitWorker {
    pub name: String,
    pub model_id: String,
    pub turn: SplitTurnFn,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SplitResult {
    pub title: String,
    pub computer: String,
    pub model_id: String,
    pub ok: bool,
    pub text: String,
    pub ms: u64,
}

#[derive(Default)]
pub struct SplitOptions<'a> {
    pub context: Option<&'a str>,
    pub aborted: Option<&'a (dyn Fn() -> bool + Send + Sync)>,
    pub on_progress: Option<&'a (dyn Fn(usize, usize) + Send + Sync)>,
    pub on_step: Option<&'a (dyn Fn(&str) + Send + Sync)>,
}

/// `runSplit(parts, workers, opts)`: runs parts in parallel (one part at a time per worker), keeping result order, and
/// retrying a failed part once on another worker.
pub fn run_split(parts: &[SplitPart], workers: &[SplitWorker], opts: &SplitOptions<'_>) -> Result<Vec<Option<SplitResult>>, &'static str> {
    if workers.is_empty() {
        return Err("No computer is available.");
    }
    struct Shared {
        waiting: VecDeque<usize>,
        failed_by: HashMap<usize, HashSet<String>>,
        results: Vec<Option<SplitResult>>,
        done: usize,
        busy: usize,
    }
    /// Counts a running part out, also when its turn panics, and wakes the workers that wait for it.
    struct Busy<'a>(&'a Mutex<Shared>, &'a Condvar);
    impl Drop for Busy<'_> {
        fn drop(&mut self) {
            self.0.lock().unwrap_or_else(PoisonError::into_inner).busy -= 1;
            self.1.notify_all();
        }
    }
    let freed = Condvar::new();
    let shared = Mutex::new(Shared {
        waiting: (0..parts.len()).collect(),
        failed_by: HashMap::new(),
        results: vec![None; parts.len()],
        done: 0,
        busy: 0,
    });
    let worker_count = workers.len();
    thread::scope(|s| {
        for w in workers {
            let (shared, freed) = (&shared, &freed);
            s.spawn(move || loop {
                if opts.aborted.is_some_and(|f| f()) {
                    return;
                }
                let next_i = {
                    let mut st = shared.lock().unwrap();
                    loop {
                        let pos = st.waiting.iter().position(|i| st.failed_by.get(i).is_none_or(|set| !set.contains(&w.name)));
                        if let Some(p) = pos {
                            st.busy += 1;
                            break st.waiting.remove(p);
                        }
                        // A part another worker is running may still come back for this one.
                        if st.busy == 0 {
                            break None;
                        }
                        st = freed.wait(st).unwrap();
                    }
                };
                let Some(i) = next_i else { return };
                let _busy = Busy(shared, freed);
                let p = &parts[i];
                let short_model = w.model_id.rsplit('/').next().unwrap_or(&w.model_id);
                if let Some(cb) = opts.on_step {
                    cb(&format!("▶ {} → {} ({short_model})", p.title, w.name));
                }
                let user = match opts.context.filter(|c| !c.is_empty()) {
                    Some(c) => format!("Shared context:\n{c}\n\nYour part: {}\n{}", p.title, p.task),
                    None => format!("Your part: {}\n{}", p.title, p.task),
                };
                let started = Instant::now();
                let res = match (w.turn)(WORKER_PROMPT, &user) {
                    Ok(text) => {
                        let t = trim(&text).to_string();
                        SplitResult { title: p.title.clone(), computer: w.name.clone(), model_id: w.model_id.clone(), ok: !t.is_empty(), text: t, ms: started.elapsed().as_millis() as u64 }
                    }
                    Err(err) => SplitResult { title: p.title.clone(), computer: w.name.clone(), model_id: w.model_id.clone(), ok: false, text: err, ms: started.elapsed().as_millis() as u64 },
                };
                if let Some(cb) = opts.on_step {
                    let secs = js_round(res.ms as f64 / 1000.0) as u64;
                    if res.ok {
                        cb(&format!("✓ {} — {}, {secs} s", p.title, w.name));
                    } else {
                        cb(&format!("✗ {} — {}, {secs} s: {}", p.title, w.name, head(&res.text, 120)));
                    }
                }
                let progress = {
                    let mut st = shared.lock().unwrap();
                    if !res.ok {
                        let len = {
                            let set = st.failed_by.entry(i).or_default();
                            set.insert(w.name.clone());
                            set.len()
                        };
                        if len < worker_count {
                            st.waiting.push_back(i);
                            continue;
                        }
                    }
                    st.results[i] = Some(res);
                    st.done += 1;
                    st.done
                };
                if let Some(cb) = opts.on_progress {
                    cb(progress, parts.len());
                }
            });
        }
    });
    // The TypeScript's `results.map` steps over the holes of its sparse array: a part that never finished stays a hole
    // (`null` in JSON) and its `?? "Stopped."` is never reached. Copied as it is.
    Ok(shared.into_inner().unwrap().results)
}

#[derive(Debug, Clone, Default)]
pub struct CardLoad {
    pub temp: f64,
    pub util: f64,
    pub mem_used: f64,
    pub mem_total: f64,
}

#[derive(Debug, Clone, Default)]
pub struct SystemLoad {
    pub ram_used: f64,
    pub ram_total: f64,
    pub cpu: f64,
    pub cpu_temp: Option<f64>,
}

#[derive(Debug, Clone, Default)]
pub struct RemoteLoad {
    pub paused: bool,
    pub cooling: bool,
    pub system_hold: Option<String>,
    pub cards: Vec<CardLoad>,
    pub system: Option<SystemLoad>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HardwarePick {
    Model(String),
    Skip(String),
}

/// `paramsOf(id)`: `/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)\s*b(?![a-z])/i` on `id.replace(/[_/]/g, "-")`.
pub fn params_of(id: &str) -> Option<f64> {
    let cleaned = id.replace(['_', '/'], "-");
    let re = pat!(i r"(?:^|[^a-z0-9.])(\d+(?:\.\d+)?){S}*b");
    let Ok(mut caps) = re.new_captures() else { return None };
    let mut at = 0;
    while at < cleaned.len() {
        if !re.captures_at(cleaned.as_bytes(), at, &mut caps).unwrap_or(false) {
            break;
        }
        let m = caps.get(0)?;
        let num = caps.get(1)?;
        if next_char(&cleaned, m.end()).is_none_or(|c| !c.is_ascii_alphabetic()) {
            let n: f64 = cleaned[num.start()..num.end()].parse().ok()?;
            return (n.is_finite() && n > 0.0 && n < 2000.0).then_some(n);
        }
        at = m.start() + next_char(&cleaned, m.start()).map_or(1, char::len_utf8);
    }
    None
}

/// `pickForHardware(models, load, preferred)`.
pub fn pick_for_hardware(models: &[String], load: Option<&RemoteLoad>, preferred: Option<&str>) -> HardwarePick {
    if models.is_empty() {
        return HardwarePick::Skip("no chat model loaded".to_string());
    }
    if let Some(l) = load {
        if l.paused {
            return HardwarePick::Skip("its owner paused local work".to_string());
        }
        if l.cooling {
            return HardwarePick::Skip("its graphics card is cooling down".to_string());
        }
        if let Some(hold) = l.system_hold.as_deref().filter(|s| !s.is_empty()) {
            return HardwarePick::Skip(format!("busy: {hold}"));
        }
        if l.cards.iter().any(|c| c.util >= 85.0) {
            return HardwarePick::Skip("its graphics card is busy with other work".to_string());
        }
    }
    let vram = load.filter(|l| !l.cards.is_empty()).map_or(0.0, |l| l.cards.iter().map(|c| c.mem_total).fold(f64::NEG_INFINITY, f64::max));
    let ram = load.and_then(|l| l.system.as_ref()).map_or(0.0, |s| s.ram_total);
    let has_cards = load.is_some_and(|l| !l.cards.is_empty());
    let budget = ((if has_cards { vram } else { ram * 0.5 }) * 0.8) / 1_073_741_824.0;
    let first_or_pref = || {
        preferred
            .filter(|p| !p.is_empty() && models.iter().any(|m| m == p))
            .map_or_else(|| models[0].clone(), str::to_string)
    };
    if load.is_none() || budget <= 0.0 {
        return HardwarePick::Model(first_or_pref());
    }
    let fits = |id: &str| params_of(id).is_none_or(|p| p * 0.6 <= budget);
    if let Some(pref) = preferred.filter(|p| !p.is_empty() && models.iter().any(|m| m == p) && fits(p)) {
        return HardwarePick::Model(pref.to_string());
    }
    let mut sized: Vec<(&String, f64)> = models.iter().filter_map(|m| params_of(m).filter(|&p| p * 0.6 <= budget).map(|p| (m, p))).collect();
    sized.sort_by(|a, b| b.1.total_cmp(&a.1));
    if let Some((best, _)) = sized.first() {
        return HardwarePick::Model((*best).clone());
    }
    if let Some(unknown) = models.iter().find(|m| params_of(m).is_none()) {
        return HardwarePick::Model(unknown.clone());
    }
    HardwarePick::Skip(format!("its models are too big for its memory ({} GB usable)", to_fixed_1(budget)))
}

// ---------------------------------------------------------------------------------------------------------------------
// JSON serializers matching the exact TypeScript key order.

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn pace_json(p: &SizePace) -> Value {
    obj(vec![
        ("minutes", Value::number(p.minutes)),
        ("mean", Value::number(p.mean)),
        ("variance", Value::number(p.variance)),
        ("p90", Value::number(p.p90)),
        ("basis", Value::text(p.basis)),
        ("samples", Value::number(p.samples as f64)),
    ])
}

fn paces_json(p: &SizePaces) -> Value {
    obj(vec![("S", pace_json(&p.s)), ("M", pace_json(&p.m)), ("L", pace_json(&p.l))])
}

fn providers_json(providers: &[(String, Vec<(String, SizePace)>)]) -> Value {
    Value::Obj(
        providers
            .iter()
            .map(|(name, sizes)| (name.clone(), Value::Obj(sizes.iter().map(|(s, sp)| (s.clone(), pace_json(sp))).collect())))
            .collect(),
    )
}

fn row_json(r: &WorkRow) -> Value {
    let mut m = vec![
        ("category", Value::text(&r.category)),
        ("tasks", Value::number(r.tasks as f64)),
        ("taskMinutes", Value::number(r.task_minutes)),
        ("items", obj(vec![("S", Value::number(r.items[0] as f64)), ("M", Value::number(r.items[1] as f64)), ("L", Value::number(r.items[2] as f64))])),
        ("itemMinutes", Value::number(r.item_minutes)),
        ("open", Value::number(r.open as f64)),
        ("estMinutes", Value::number(r.est_minutes)),
        ("highMinutes", Value::number(r.high_minutes)),
        ("variance", Value::number(r.variance)),
        ("p90Sum", Value::number(r.p90_sum)),
        ("etaAt", Value::number(r.eta_at)),
        ("waiting", Value::number(r.waiting as f64)),
    ];
    if r.guess {
        m.push(("guess", Value::Bool(true)));
    }
    if r.covers_rough {
        m.push(("coversRough", Value::Bool(true)));
    }
    obj(m)
}

fn need_entry_json(e: &NeedEntry) -> Value {
    let mut m = vec![("id", Value::text(&e.id)), ("category", Value::text(&e.category)), ("name", Value::text(&e.name))];
    if let Some(why) = e.why {
        m.push(("why", Value::text(why)));
    }
    obj(m)
}

pub fn one_list_tasks_json(tasks: &[OneListTask]) -> Value {
    Value::Arr(
        tasks
            .iter()
            .map(|t| {
                let mut m = vec![("id", Value::text(&t.id)), ("title", Value::text(&t.title)), ("notes", Value::text(&t.notes)), ("status", Value::text(&t.status))];
                if let Some(c) = &t.category {
                    m.push(("category", Value::text(c)));
                }
                obj(m)
            })
            .collect(),
    )
}

pub fn one_list_items_json(items: &[OneListItem]) -> Value {
    Value::Arr(items.iter().map(|i| obj(vec![("id", Value::text(&i.id)), ("category", Value::text(&i.category)), ("status", Value::text(i.status)), ("title", Value::text(&i.title))])).collect())
}

pub fn rollup_tasks_json(tasks: &[RollupTask]) -> Value {
    Value::Arr(
        tasks
            .iter()
            .map(|t| {
                let mut m = vec![("id", Value::text(&t.id)), ("status", Value::text(&t.status)), ("title", Value::text(&t.title))];
                if let Some(g) = &t.goal {
                    m.push(("goal", Value::text(g)));
                }
                m.push(("size", Value::text(&t.size)));
                m.push(("provider", Value::text(&t.provider)));
                if let Some(note) = &t.note {
                    m.push(("note", Value::text(note)));
                    if let Some(w) = t.waits_for_owner {
                        m.push(("waitsForOwner", Value::Bool(w)));
                    }
                }
                if let Some(c) = &t.category {
                    m.push(("category", Value::text(c)));
                }
                if let Some(rm) = t.run_minutes {
                    m.push(("runMinutes", Value::number(rm)));
                }
                obj(m)
            })
            .collect(),
    )
}

pub fn pace_result_json(p: &PaceResult) -> Value {
    obj(vec![("pace", paces_json(&p.pace)), ("providers", providers_json(&p.providers))])
}

pub fn rollup_json(r: &WorkRollup) -> Value {
    let mut m = vec![
        ("categories", Value::Arr(r.categories.iter().map(row_json).collect())),
        ("total", row_json(&r.total)),
        ("pace", paces_json(&r.pace)),
        ("needs", obj(vec![("needsYou", Value::Arr(r.needs.needs_you.iter().map(need_entry_json).collect())), ("built", Value::Arr(r.needs.built.iter().map(need_entry_json).collect()))])),
        ("unmarked", Value::number(r.unmarked as f64)),
        ("listRead", Value::Bool(r.list_read)),
        ("providers", providers_json(&r.providers)),
    ];
    if let Some((factor, runs)) = r.accuracy {
        m.push(("accuracy", obj(vec![("factor", Value::number(factor)), ("runs", Value::number(runs as f64))])));
    }
    obj(m)
}

pub fn plan_data_json(p: &PlanData) -> Value {
    let items = Value::Arr(
        p.items
            .iter()
            .map(|u| {
                let mut m = vec![
                    ("id", Value::text(&u.id)),
                    ("category", Value::text(&u.category)),
                    ("provider", Value::text(&u.provider)),
                    ("minutes", Value::number(u.minutes)),
                    ("minutes90", Value::number(u.minutes90)),
                ];
                if u.running {
                    m.push(("running", Value::Bool(true)));
                }
                if u.no_task {
                    m.push(("noTask", Value::Bool(true)));
                }
                obj(m)
            })
            .collect(),
    );
    let lanes = Value::Obj(p.lanes.iter().map(|(k, v)| (k.clone(), Value::number(*v as f64))).collect());
    let mut m = vec![("items".to_string(), items), ("lanes".to_string(), lanes)];
    for (k, v) in &p.extra {
        m.push((k.clone(), v.clone()));
    }
    Value::Obj(m)
}

pub fn open_work_items_json(items: &[OpenWorkItem]) -> Value {
    Value::Arr(
        items
            .iter()
            .map(|i| {
                let mut m = vec![
                    ("id", Value::text(&i.id)),
                    ("category", Value::text(&i.category)),
                    ("name", Value::text(&i.name)),
                    ("text", Value::text(&i.text)),
                    ("section", Value::text(&i.section)),
                    ("size", Value::text(&i.size)),
                    ("marked", Value::Bool(i.marked)),
                    ("waits", Value::Bool(i.waits)),
                ];
                if let Some(why) = i.why {
                    m.push(("why", Value::text(why)));
                }
                obj(m)
            })
            .collect(),
    )
}

pub fn hardware_pick_json(p: &HardwarePick) -> Value {
    match p {
        HardwarePick::Model(m) => obj(vec![("model", Value::text(m))]),
        HardwarePick::Skip(s) => obj(vec![("skip", Value::text(s))]),
    }
}
