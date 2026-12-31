//! Pure research queue refill rules (packages/core/src/research-refill.ts). Nothing calls them yet.
//!
//! `day_of` reads the day in UTC: the identity cases fix the time zone to UTC.

use std::collections::HashSet;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{found, head, len, one_space, pattern, trim};
use kesher_base::json::Value;

use crate::tasks::task_file::classify_category;

/// Thresholds for checking and filling the research queue.
pub struct RefillLimits {
    pub low: f64,
    pub fill: f64,
    pub daily_cap: f64,
    pub every_ms: f64,
    pub done_days: f64,
}

pub const REFILL: RefillLimits =
    RefillLimits { low: 4.0, fill: 6.0, daily_cap: 8.0, every_ms: 3_600_000.0, done_days: 30.0 };
pub const NEXT_REF: &str = "research-next";
pub const LOOK_AHEAD: usize = 3;

/// The categories in their order (`TASK_CATEGORIES`).
const CATEGORIES: [&str; 20] = ["0a", "0b", "redesign", "0c", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "engines", "models", "editors", "study", "platform", "future"];

/// The refill's state, kept in the reader's file.
#[derive(Debug, Clone, PartialEq)]
pub struct RefillState {
    pub on: bool,
    pub day: String,
    pub added_today: f64,
    pub last_check_at: Option<f64>,
    pub next: Vec<String>,
}

/// A fresh refill state.
pub const REFILL_DEFAULTS: RefillState = RefillState { on: true, day: String::new(), added_today: 0.0, last_check_at: None, next: Vec::new() };

impl RefillState {
    /// The state as `JSON.stringify` writes it; `check_last` puts `lastCheckAt` after `next` (a spread that adds it).
    pub fn to_value(&self, check_last: bool) -> Value {
        let check = self.last_check_at.map(|x| ("lastCheckAt".to_string(), Value::number(x)));
        let mut members = vec![("on".to_string(), Value::Bool(self.on)), ("day".to_string(), Value::text(self.day.clone())), ("addedToday".to_string(), Value::number(self.added_today))];
        if !check_last {
            members.extend(check.clone());
        }
        members.push(("next".to_string(), Value::Arr(self.next.iter().map(|t| Value::text(t.clone())).collect())));
        if check_last {
            members.extend(check);
        }
        Value::Obj(members)
    }

    /// Reads a state of the right shape (the plan's input).
    pub fn from_value(v: &Value) -> Option<RefillState> {
        let Value::Obj(_) = v else { return None };
        Some(RefillState {
            on: matches!(v.get("on")?, Value::Bool(true)),
            day: v.get("day")?.as_str()?.to_string(),
            added_today: v.get("addedToday")?.as_f64()?,
            last_check_at: v.get("lastCheckAt").and_then(Value::as_f64),
            next: match v.get("next")? {
                Value::Arr(items) => items.iter().filter_map(|t| t.as_str().map(str::to_string)).collect(),
                _ => return None,
            },
        })
    }
}

/// JavaScript's `Number(x)` for a JSON value (NaN as `None`).
fn number_of(x: Option<&Value>) -> Option<f64> {
    match x {
        None => None,
        Some(Value::Null) => Some(0.0),
        Some(Value::Bool(b)) => Some(f64::from(u8::from(*b))),
        Some(Value::Num(n)) => n.parse().ok(),
        Some(Value::Str(s)) => {
            let s = trim(s);
            if s.is_empty() {
                return Some(0.0);
            }
            let radix = [("0x", 16), ("0X", 16), ("0b", 2), ("0B", 2), ("0o", 8), ("0O", 8)].into_iter().find(|(p, _)| s.starts_with(p));
            if let Some((p, r)) = radix {
                return u64::from_str_radix(&s[p.len()..], r).ok().map(|n| n as f64);
            }
            let plain = s.trim_start_matches(['+', '-']);
            if s.len() - plain.len() > 1 {
                return None;
            }
            if plain == "Infinity" {
                return Some(if s.starts_with('-') { f64::NEG_INFINITY } else { f64::INFINITY });
            }
            if !plain.starts_with(|c: char| c.is_ascii_digit() || c == '.') {
                return None;
            }
            s.parse().ok()
        }
        Some(Value::Arr(items)) => match items.as_slice() {
            [] => Some(0.0),
            [one @ (Value::Null | Value::Num(_) | Value::Str(_) | Value::Bool(_))] => number_of(Some(one)),
            _ => None,
        },
        Some(Value::Obj(_)) => None,
    }
}

/// Checks a saved (or partly saved) refill state.
pub fn clean_refill(x: &Value) -> RefillState {
    let added = number_of(x.get("addedToday")).unwrap_or(f64::NAN);
    let day = x.get("day").and_then(Value::as_str).filter(|d| is_day(d));
    RefillState {
        on: !matches!(x.get("on"), Some(Value::Bool(false))),
        day: day.unwrap_or("").to_string(),
        added_today: if added.fract() == 0.0 && added > 0.0 { added.min(1000.0) } else { 0.0 },
        last_check_at: x.get("lastCheckAt").and_then(Value::as_f64).filter(|n| n.is_finite()),
        next: match x.get("next") {
            Some(Value::Arr(items)) => {
                let kept: Vec<String> = items.iter().filter_map(Value::as_str).filter(|t| !trim(t).is_empty()).map(|t| head(t, 300).to_string()).collect();
                kept[kept.len().saturating_sub(20)..].to_vec()
            }
            _ => Vec::new(),
        },
    }
}

fn is_day(d: &str) -> bool {
    let b = d.as_bytes();
    b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
}

/// Where a candidate topic came from, and the rest of a candidate.
#[derive(Debug, Clone, PartialEq)]
pub struct RefillCandidate {
    pub topic: String,
    pub reference: String,
    pub source: String,
    pub category: Option<String>,
}

impl RefillCandidate {
    fn new(topic: String, reference: &str, source: &str) -> RefillCandidate {
        RefillCandidate { topic, reference: reference.to_string(), source: source.to_string(), category: None }
    }

    pub fn to_value(&self) -> Value {
        let mut members = vec![("topic".to_string(), Value::text(self.topic.clone())), ("ref".to_string(), Value::text(self.reference.clone())), ("source".to_string(), Value::text(self.source.clone()))];
        members.extend(self.category.clone().map(|c| ("category".to_string(), Value::text(c))));
        Value::Obj(members)
    }

    pub fn from_value(v: &Value) -> Option<RefillCandidate> {
        Some(RefillCandidate {
            topic: v.get("topic")?.as_str()?.to_string(),
            reference: v.get("ref")?.as_str()?.to_string(),
            source: v.get("source")?.as_str()?.to_string(),
            category: v.get("category").and_then(Value::as_str).map(str::to_string),
        })
    }
}

/// A topic already asked or researched.
#[derive(Debug, Clone, PartialEq)]
pub struct TakenTopic {
    pub topic: String,
    pub done_at: Option<f64>,
}

/// The day of a time, as YYYY-MM-DD (UTC).
pub fn day_of(ms: f64) -> String {
    head(&kesher_base::date::iso(ms), 10).to_string()
}

/// Whether the hourly check is due.
pub fn refill_due(s: &RefillState, now: f64) -> bool {
    s.last_check_at.is_none_or(|at| now - at >= REFILL.every_ms)
}

// Keep the owner-name filter from the TypeScript without storing the name as text.
const PRIVATE: &str = r"[A-Za-z]:[\\/]|(?:^|{S})[~/](?:home|Users|mnt|sessions){B}|\\Users\\|[A-Za-z0-9_.+-]{1,254}@[A-Za-z0-9_-]+\.[A-Za-z0-9_.]+|{B}\x52\x6f\x65\x65{B}|https?://(?:localhost|127\.|192\.168\.|10\.)";

/// Removes work-list markup and discards short or private topics.
pub fn clean_topic(text: &str) -> String {
    let text = text.replace("**", "").replace(['✅', '⬜', '🔨'], "");
    let text = replace(
        &text,
        r"\((?:[^()]*{B}(?:research first|\x52\x6f\x65\x65|inbox|r-[0-9]{8}|c-[0-9]{8}|[0-9]{1,2}\.[0-9]{1,2}){B}[^()]*)\)",
        "",
    );
    let text = replace(&text, r"{B}(?:research first|not built){B}", "");
    let text = one_space(&text);
    let mut tidy = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if matches!(ch, ',' | ':' | ';' | '.') && matches!(chars.peek(), None | Some(' ')) && tidy.ends_with(' ') {
            tidy.pop();
        }
        tidy.push(ch);
    }
    let tidy = tidy.trim_start_matches([' ', ',', ':', ';', '.', '—', '-']);
    let tidy = tidy.trim_end_matches([' ', ',', ':', ';', '—', '-']);
    let topic = head(trim(tidy), 300);
    if len(topic) < 8 || found(&pattern(PRIVATE, true), topic) {
        String::new()
    } else {
        topic.to_owned()
    }
}

/// `text.replace(/…/gi, replacement)`.
fn replace(text: &str, regex: &str, replacement: &str) -> String {
    let re = pattern(regex, true);
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    re.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[last..m.start()]);
        out.push_str(replacement);
        last = m.end();
        true
    })
    .expect("a fixed pattern runs");
    out.push_str(&text[last..]);
    out
}

/// The text of group `n` of the first match.
fn capture(re: &RegexMatcher, text: &str, n: usize) -> Option<String> {
    let mut caps = re.new_captures().ok()?;
    if !re.captures(text.as_bytes(), &mut caps).ok()? {
        return None;
    }
    let m = caps.get(n)?;
    Some(text[m.start()..m.end()].to_string())
}

/// Splits at `sep` outside brackets.
fn split_top(text: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut cur = String::new();
    for ch in text.chars() {
        if ch == '(' {
            depth += 1;
        } else if ch == ')' {
            depth = depth.saturating_sub(1);
        }
        if ch == sep && depth == 0 {
            out.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
    }
    out.push(cur);
    out.iter().map(|s| trim(s).to_string()).filter(|s| !s.is_empty()).collect()
}

struct Entry {
    head: String,
    text: String,
    section: String,
}

fn lines_of(list: &str) -> impl Iterator<Item = &str> {
    list.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l))
}

const BULLET: &str = r"^({S}*)(?:[-*]|[0-9]+\.){S}+(.*)$";
const HEADER: &str = r"^#{1,4}{S}+(.*)$";

fn entries(list: &str) -> Vec<Entry> {
    let (header, bullet) = (pattern(HEADER, false), pattern(BULLET, false));
    let mut out: Vec<Entry> = Vec::new();
    let mut section = String::new();
    let mut open = false;
    for line in lines_of(list) {
        if let Some(h) = capture(&header, line, 1) {
            let cut = h.find('(').map_or(h.as_str(), |i| &h[..i]);
            section = trim(cut).to_string();
            open = false;
            continue;
        }
        if let Some(b) = capture(&bullet, line, 2) {
            let b = trim(&b).to_string();
            out.push(Entry { head: b.clone(), text: b, section: section.clone() });
            open = true;
        } else if open && line.starts_with(kesher_base::js::js_space) && !trim(line).is_empty() {
            let last = out.last_mut().expect("an open entry exists");
            last.text.push(' ');
            last.text.push_str(trim(line));
        } else {
            open = false;
        }
    }
    out
}

fn is_open(e: &Entry) -> bool {
    !(e.head.starts_with('✅') || e.head.starts_with('🔨') || e.head.starts_with("(old)"))
}

const THIN: &str = r"{B}research{B}[^;]{0,80}?{B}(?:came back thin|is thin|missing|to redo|redo){B}|{B}redo{B}[^.;]{0,40}{B}research{B}";

fn bold_of(head: &str) -> Option<String> {
    capture(&pattern(r"\*\*([^*]+)\*\*", false), head, 1)
}

/// The text before the first `\s(?:—|First:)\s?`.
fn before_note(head: &str) -> &str {
    for (i, c) in head.char_indices() {
        if kesher_base::js::js_space(c) {
            let rest = &head[i + c.len_utf8()..];
            if rest.starts_with('—') || rest.starts_with("First:") {
                return &head[..i];
            }
        }
    }
    head
}

/// The work list's items that still need research.
pub fn work_list_research(list: &str) -> Vec<RefillCandidate> {
    let (thin, first, inbox) = (pattern(THIN, true), pattern(r"{B}research first{B}", true), pattern(r"{B}inbox [rc]-[0-9]{8}", true));
    let split_re = pattern(r"split (?:it )?into [0-9]+ small asks \(([^)]+)\)", true);
    let mut out = Vec::new();
    for e in entries(list) {
        if !is_open(&e) {
            continue;
        }
        if !found(&thin, &e.text) && !(found(&first, &e.text) && !found(&inbox, &e.text)) {
            continue;
        }
        let bold = bold_of(&e.head);
        let title = clean_topic(bold.as_deref().unwrap_or_else(|| before_note(&e.head)));
        if title.is_empty() {
            continue;
        }
        let section = clean_topic(&e.section);
        let reference = if section.is_empty() { "work list" } else { section.as_str() };
        if let Some(asks) = capture(&split_re, &e.text, 1) {
            for ask in split_top(&asks, ';') {
                let topic = clean_topic(&format!("{title}: {ask}"));
                if !topic.is_empty() {
                    out.push(RefillCandidate::new(topic, reference, "work-list"));
                }
            }
            continue;
        }
        let topic = match &bold {
            Some(b) => {
                let at = e.head.find(b.as_str()).unwrap_or(0) + b.len();
                let rest = e.head[at..].chars().skip(2).collect::<String>();
                clean_topic(&format!("{b}{rest}"))
            }
            None => title,
        };
        if !topic.is_empty() {
            out.push(RefillCandidate::new(topic, reference, "work-list"));
        }
    }
    out
}

/// The work list's "Skipped until their Gemini research arrives: a, b, c" lines: one topic each.
pub fn skipped_for_research(list: &str) -> Vec<RefillCandidate> {
    let (skipped, bullet) = (pattern(r"^{S}*skipped until (?:its|their) (?:gemini )?research arrives:{S}*(.*)$", true), pattern(BULLET, false));
    let lines: Vec<&str> = lines_of(list).collect();
    let mut out = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let Some(mut text) = capture(&skipped, line, 1) else { continue };
        for next in &lines[i + 1..] {
            if trim(next).is_empty() || found(&bullet, next) || next.starts_with('#') {
                break;
            }
            text.push(' ');
            text.push_str(trim(next));
        }
        let text = trim_end_period(&text);
        for part in split_top(text, ',') {
            let topic = clean_topic(&part);
            if !topic.is_empty() {
                out.push(RefillCandidate::new(topic, "waiting for research", "waiting"));
            }
        }
    }
    out
}

/// `text.replace(/\.\s*$/, "")` (the pieces are trimmed after).
fn trim_end_period(text: &str) -> &str {
    let t = text.trim_end_matches(kesher_base::js::js_space);
    t.strip_suffix('.').unwrap_or(text)
}

fn in_order_section(section: &str) -> bool {
    found(&pattern(r"^order of work by whole categories", true), section)
}

/// The work list's categories still open, in order (their bold names).
pub fn category_order(list: &str) -> Vec<String> {
    entries(list)
        .iter()
        .filter(|e| in_order_section(&e.section) && is_open(e) && e.head.starts_with("**"))
        .map(|e| clean_topic(&bold_of(&e.head).unwrap_or_default()))
        .filter(|t| !t.is_empty())
        .collect()
}

/// The "What to research next" topic.
pub fn next_topics_prompt(categories: &[String]) -> String {
    let cats = &categories[..categories.len().min(4)];
    let focus = if cats.is_empty() { String::new() } else { format!(" Follow the order of work by categories: {} (the first is in progress).", cats.join("; ")) };
    let text = format!("What to research next — pick the next research topics for KesherAI.{focus} Give 3–6 topics, each one small, answerable research question in the Tasks: line (size S or M).");
    head(&text, 300).to_string()
}

/// The categories still open in "Order of work by whole categories", in that order.
pub fn open_category_ids(list: &str) -> Vec<String> {
    let (header, numbered) = (pattern(HEADER, false), pattern(r"^(0a|0b|0c|10|[1-9])\.{S}", false));
    let mut out = Vec::new();
    let mut in_section = false;
    let mut cur: Option<(String, String)> = None;
    let mut close = |cur: &mut Option<(String, String)>| {
        if let Some((id, text)) = cur.take() {
            if text.contains('⬜') || !text.contains('✅') {
                out.push(id);
            }
        }
    };
    for line in lines_of(list) {
        if let Some(h) = capture(&header, line, 1) {
            close(&mut cur);
            in_section = in_order_section(&h);
            continue;
        }
        if !in_section {
            continue;
        }
        if let Some(id) = capture(&numbered, line, 1) {
            close(&mut cur);
            cur = Some((id, line.to_string()));
        } else if let Some((_, text)) = cur.as_mut() {
            text.push('\n');
            text.push_str(line);
        }
    }
    close(&mut cur);
    out
}

fn category_rank(category: &str) -> usize {
    CATEGORIES.iter().position(|c| *c == category).unwrap_or(CATEGORIES.len())
}

/// Puts candidate topics in the order research should arrive.
pub fn order_candidates(candidates: &[RefillCandidate], open: &[String]) -> Vec<RefillCandidate> {
    let window: HashSet<&str> = open.iter().take(LOOK_AHEAD).map(String::as_str).collect();
    let mut rows: Vec<(usize, usize, usize, RefillCandidate)> = candidates
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let category = c.category.clone().unwrap_or_else(|| classify_category(&c.topic, &c.reference, "").to_string());
            let tier = match c.source.as_str() {
                "plan" => 3,
                "waiting" => 0,
                _ if !window.is_empty() && !window.contains(category.as_str()) => 2,
                _ => 1,
            };
            (tier, category_rank(&category), i, RefillCandidate { category: Some(category), ..c.clone() })
        })
        .collect();
    rows.sort_by_key(|r| (r.0, r.1, r.2));
    rows.into_iter().map(|r| r.3).collect()
}

fn norm_title(title: &str) -> String {
    let spaced = replace_chars(&title.to_lowercase());
    let mut words: Vec<&str> = spaced.split(' ').filter(|w| len(w) > 2 && !["the", "and", "for", "with", "from", "into", "add"].contains(w)).collect();
    words.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    words.join(" ")
}

/// `replace(/[^\p{L}\p{N}]+/gu, " ")`.
fn replace_chars(text: &str) -> String {
    let re = pattern(r"[^\p{L}\p{N}]+", false);
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    re.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[last..m.start()]);
        out.push(' ');
        last = m.end();
        true
    })
    .expect("a fixed pattern runs");
    out.push_str(&text[last..]);
    out
}

/// Whether two titles name the same task (research-tasks.ts `sameTask`).
fn same_task(a: &str, b: &str) -> bool {
    let (x, y) = (norm_title(a), norm_title(b));
    let x: Vec<&str> = x.split(' ').filter(|w| !w.is_empty()).collect();
    let y: Vec<&str> = y.split(' ').filter(|w| !w.is_empty()).collect();
    if x.is_empty() || y.is_empty() {
        return false;
    }
    if x == y {
        return true;
    }
    let (small, big) = if x.len() <= y.len() { (&x, &y) } else { (&y, &x) };
    let big: HashSet<&str> = big.iter().copied().collect();
    let hit = small.iter().filter(|w| big.contains(**w)).count();
    small.len() >= 3 && hit as f64 / small.len() as f64 >= 0.85
}

fn taken(topic: &str, done: &[TakenTopic], now: f64) -> bool {
    let since = now - REFILL.done_days * 86_400_000.0;
    done.iter().any(|d| d.done_at.is_none_or(|at| at >= since) && same_task(&d.topic, topic))
}

/// What `refill_plan` takes.
pub struct PlanInput {
    pub waiting: f64,
    pub state: RefillState,
    pub now: f64,
    pub candidates: Vec<RefillCandidate>,
    pub taken: Vec<TakenTopic>,
    pub queue_on: bool,
    pub open_categories: Vec<String>,
}

/// The refill's decision.
#[derive(Debug, Clone, PartialEq)]
pub struct RefillPlan {
    pub add: Vec<RefillCandidate>,
    pub state: RefillState,
}

impl RefillPlan {
    /// As `JSON.stringify` writes it; `check_last` puts the state's `lastCheckAt` after `next` (the input's key order is kept).
    pub fn to_value(&self, check_last: bool) -> Value {
        Value::Obj(vec![("add".to_string(), Value::Arr(self.add.iter().map(RefillCandidate::to_value).collect())), ("state".to_string(), self.state.to_value(check_last))])
    }
}

/// The refill's decision: how many prompts to make now and which topics, and the state after the check.
pub fn refill_plan(p: &PlanInput) -> RefillPlan {
    let day = day_of(p.now);
    let added = if p.state.day == day { p.state.added_today } else { 0.0 };
    let s = RefillState { day, added_today: added, last_check_at: Some(p.now), ..p.state.clone() };
    if !s.on || !p.queue_on || p.waiting >= REFILL.low {
        return RefillPlan { add: Vec::new(), state: s };
    }
    let room = (REFILL.fill - p.waiting).min(REFILL.daily_cap - s.added_today);
    let mut add: Vec<RefillCandidate> = Vec::new();
    let mut seen = p.taken.clone();
    for c in order_candidates(&p.candidates, &p.open_categories) {
        if add.len() as f64 >= room {
            break;
        }
        if c.source == "plan" && !add.is_empty() {
            continue;
        }
        if taken(&c.topic, &seen, p.now) {
            continue;
        }
        seen.push(TakenTopic { topic: c.topic.clone(), done_at: None });
        add.push(c);
    }
    let added_today = s.added_today + add.len() as f64;
    RefillPlan { add, state: RefillState { added_today, ..s } }
}
