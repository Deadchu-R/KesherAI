//! The "mega chat" mode of the Gemini research reader (packages/core/src/gemini-mega.ts): one standing chat cut into
//! segments (a prompt and its answers), what of them is new, what still waits for its report, and the HTML boards of a
//! design answer. The page text is from outside: it is only cut up and named; a board's file name is made of `a-z0-9-`.
//! Pure. Library only: the app's reader still does this.

use std::collections::{HashMap, HashSet};

use grep_matcher::{Captures, Matcher};
use kesher_base::js::{head, js_space, len, one_space, pattern, tail, trim};

use crate::hash::sha256;
use crate::json::Value;

/// How many prompt segments of a standing chat's tail are read per run (`MEGA_TAIL`).
pub const MEGA_TAIL: usize = 10;
/// The most page text read of a mega chat, its end (`MEGA_MAX_TEXT`).
pub const MEGA_MAX_TEXT: usize = 150_000;
/// A bound on the standing chats set in the research tab.
pub const MAX_MEGA_CHATS: usize = 50;
/// The largest design board saved, in bytes.
pub const MAX_BOARD_BYTES: usize = 200 * 1024;
const KEEP_KNOWN: usize = 200;
const KEEP_PENDING: usize = 50;
const MAX_SLUG: usize = 60;

fn strip(s: &str) -> String {
    let shown: String = s.chars().filter(|&c| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')).collect();
    trim(&one_space(&shown)).to_string()
}

fn hash(s: &str) -> String {
    sha256(s.as_bytes())[..16].to_string()
}

/// The text after `prefix`, in any ASCII case.
fn after<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let start = s.get(..prefix.len())?;
    start.eq_ignore_ascii_case(prefix).then(|| &s[prefix.len()..])
}

fn last_of<T: Clone>(items: &[T], keep: usize) -> Vec<T> {
    items[items.len().saturating_sub(keep)..].to_vec()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Research,
    Plan,
    Design,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Research => "research",
            Kind::Plan => "plan",
            Kind::Design => "design",
        }
    }
}

/// Recognises one line of a user message (the reader's own `chatKind`): the kind and the prompt id.
pub type LineKind<'a> = dyn Fn(&str) -> Option<(Kind, Option<f64>)> + 'a;

/// One result of a mega chat.
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    pub index: usize,
    pub kind: Kind,
    pub id: Option<f64>,
    pub title: String,
    pub prompt: String,
    pub answers: Vec<String>,
    /// Empty while only a scheduling confirmation came.
    pub report: String,
    pub hash: String,
    pub prompt_key: String,
    pub date: Option<String>,
}

fn object(members: Vec<(&str, Option<Value>)>) -> Value {
    Value::Obj(members.into_iter().filter_map(|(k, v)| Some((k.to_string(), v?))).collect())
}

fn texts(items: &[String]) -> Value {
    Value::Arr(items.iter().map(|t| Value::text(t.as_str())).collect())
}

impl Segment {
    pub fn to_value(&self) -> Value {
        object(vec![
            ("index", Some(Value::number(self.index as f64))),
            ("kind", Some(Value::text(self.kind.name()))),
            ("id", self.id.map(Value::number)),
            ("title", Some(Value::text(self.title.as_str()))),
            ("prompt", Some(Value::text(self.prompt.as_str()))),
            ("answers", Some(texts(&self.answers))),
            ("report", Some(Value::text(self.report.as_str()))),
            ("hash", Some(Value::text(self.hash.as_str()))),
            ("promptKey", Some(Value::text(self.prompt_key.as_str()))),
            ("date", self.date.as_deref().map(Value::text)),
        ])
    }
}

/// A prompt that got only a scheduling confirmation so far.
#[derive(Debug, Clone, PartialEq)]
pub struct Pending {
    pub key: String,
    pub title: String,
    pub id: Option<f64>,
    pub at: f64,
    pub due_at: Option<f64>,
}

impl Pending {
    pub fn to_value(&self) -> Value {
        object(vec![
            ("key", Some(Value::text(self.key.as_str()))),
            ("title", Some(Value::text(self.title.as_str()))),
            ("id", self.id.map(Value::number)),
            ("at", Some(Value::number(self.at))),
            ("dueAt", self.due_at.map(Value::number)),
        ])
    }
}

/// What the reader remembers of one mega chat.
#[derive(Debug, Clone, PartialEq)]
pub struct Memo {
    pub last_index: f64,
    pub last_hash: String,
    pub known: Vec<String>,
    pub pending: Vec<Pending>,
    pub read_at: f64,
    pub last_date: Option<String>,
}

impl Memo {
    pub fn to_value(&self) -> Value {
        object(vec![
            ("lastIndex", Some(Value::number(self.last_index))),
            ("lastHash", Some(Value::text(self.last_hash.as_str()))),
            ("known", Some(texts(&self.known))),
            ("pending", Some(Value::Arr(self.pending.iter().map(Pending::to_value).collect()))),
            ("readAt", Some(Value::number(self.read_at))),
            ("lastDate", self.last_date.as_deref().map(Value::text)),
        ])
    }

    /// Reads a saved memo; `None` for another shape.
    pub fn from_value(v: &Value) -> Option<Memo> {
        let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::to_string);
        let number = |v: &Value, key: &str| v.get(key).and_then(Value::as_f64);
        let (Some(Value::Arr(known)), Some(Value::Arr(pending))) = (v.get("known"), v.get("pending")) else { return None };
        Some(Memo {
            last_index: number(v, "lastIndex")?,
            last_hash: text(v, "lastHash")?,
            known: known.iter().filter_map(|k| k.as_str().map(str::to_string)).collect(),
            pending: pending
                .iter()
                .map(|p| Some(Pending { key: text(p, "key")?, title: text(p, "title")?, id: number(p, "id"), at: number(p, "at")?, due_at: number(p, "dueAt") }))
                .collect::<Option<_>>()?,
            read_at: number(v, "readAt")?,
            last_date: text(v, "lastDate"),
        })
    }
}

/// `isMegaChat`: set in the research tab, or its title starts with "KesherAI hub".
pub fn is_mega_chat(id: &str, title: &str, ids: &[String]) -> bool {
    ids.iter().any(|i| i == id) || after(&strip(title), "kesherai hub").is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'))
}

/// `promptLine`: the matching line of one user message.
fn prompt_line(message: &[String], kind_of: &LineKind<'_>) -> Option<(Kind, Option<f64>, String)> {
    for raw in message.iter().take(4) {
        let l = after(raw, "schedule this task:").map_or_else(|| raw.clone(), strip);
        if l.is_empty() {
            continue;
        }
        // A schedule line that carries the start on the same line counts from "KesherAI".
        let line = match l.to_ascii_lowercase().find("kesherai") {
            Some(at) if at > 0 => &l[at..],
            _ => &l,
        };
        if let Some(title) = after(line, "kesherai design:").filter(|rest| !rest.is_empty()) {
            return Some((Kind::Design, None, head(&strip(title), 200).to_string()));
        }
        if let Some((kind, id)) = kind_of(line) {
            return Some((kind, id, head(line, 200).to_string()));
        }
    }
    None
}

#[derive(Default)]
struct Turn {
    user: Vec<String>,
    answers: Vec<Vec<String>>,
    date: Option<String>,
}

/// `megaSegments`: each user message with a KesherAI prompt line and the answers after it, oldest first. `confirmation`
/// says an answer only confirms a schedule, `labels` are the sidebar's titles in lower case, `writing` that the page's
/// last answer is still coming.
pub fn mega_segments(text: &str, kind_of: &LineKind<'_>, confirmation: &dyn Fn(&str) -> bool, labels: &HashSet<String>, writing: bool) -> Vec<Segment> {
    let starts = pattern("^(?:(?i-u:gemini said|show thinking)|(?i-u:gemini) אמר|הצגת תהליך החשיבה|הצג את תהליך החשיבה)$", false);
    let months = "(?i-u:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?i-u:[a-z])*";
    let date = pattern(
        &format!(
            "^(?:(?i-u:today|yesterday)|היום|אתמול|[0-9]{{1,2}}[./-][0-9]{{1,2}}(?:[./-][0-9]{{2,4}})?|{months} [0-9]{{1,2}}(?:, [0-9]{{4}})?|[0-9]{{1,2}} {months}(?: [0-9]{{4}})?)$"
        ),
        false,
    );
    let mut turns: Vec<Turn> = Vec::new();
    let (mut in_answer, mut last_was_start) = (false, false);
    for l in text.split('\n').map(strip).filter(|l| !l.is_empty() && !labels.contains(&head(l, 200).to_lowercase())) {
        if l.eq_ignore_ascii_case("you said") || l == "אמרת" {
            turns.push(Turn::default());
            (in_answer, last_was_start) = (false, false);
            continue;
        }
        let Some(cur) = turns.last_mut() else { continue };
        if starts.is_match(l.as_bytes()).unwrap_or(false) {
            if !last_was_start {
                cur.answers.push(Vec::new());
            }
            (in_answer, last_was_start) = (true, true);
            continue;
        }
        last_was_start = false;
        if date.is_match(l.as_bytes()).unwrap_or(false) {
            cur.date = Some(l);
            continue;
        }
        match cur.answers.last_mut().filter(|_| in_answer) {
            Some(answer) => answer.push(l),
            None => cur.user.push(l),
        }
    }
    let mut out: Vec<Segment> = Vec::new();
    let count = turns.len();
    for (i, t) in turns.into_iter().enumerate() {
        let Some((kind, id, title)) = prompt_line(&t.user, kind_of) else { continue };
        if writing && i == count - 1 {
            continue;
        }
        let answers: Vec<String> = t.answers.iter().map(|a| a.join("\n")).filter(|a| !a.is_empty()).collect();
        let report = answers.iter().rev().find(|a| !confirmation(a)).cloned().unwrap_or_default();
        let prompt = t.user.join("\n");
        out.push(Segment {
            index: out.len(),
            kind,
            id,
            hash: hash(&format!("{title}\n{report}")),
            prompt_key: hash(&prompt),
            title,
            prompt,
            answers,
            report,
            date: t.date,
        });
    }
    out
}

/// `megaTail`: the last `keep` segments (at least one).
pub fn mega_tail(segments: &[Segment], keep: usize) -> Vec<Segment> {
    last_of(segments, keep.max(1))
}

/// `megaText`: the page's end, at most `max` UTF-16 units, from a whole line.
pub fn mega_text(text: &str, max: usize) -> &str {
    if len(text) <= max {
        return text;
    }
    // `slice(-0)` is the whole text.
    let cut = if max == 0 { text } else { tail(text, max) };
    cut.find('\n').map_or(cut, |at| &cut[at + 1..])
}

/// `newMegaSegments`: those after the last handled one, and an earlier waiting prompt whose report came.
pub fn new_mega_segments(segments: &[Segment], memo: Option<&Memo>) -> Vec<Segment> {
    let Some(memo) = memo else { return segments.iter().filter(|s| !s.report.is_empty()).cloned().collect() };
    let known: HashSet<&str> = memo.known.iter().map(String::as_str).collect();
    let waiting: HashSet<&str> = memo.pending.iter().map(|p| p.key.as_str()).collect();
    let from = segments.iter().rposition(|s| s.hash == memo.last_hash);
    segments
        .iter()
        .enumerate()
        .filter(|(i, s)| !s.report.is_empty() && !known.contains(s.hash.as_str()) && (from.is_none_or(|from| *i > from) || waiting.contains(s.prompt_key.as_str())))
        .map(|(_, s)| s.clone())
        .collect()
}

/// `megaPending`: the prompts still without a report, merged with those already waiting.
pub fn mega_pending(segments: &[Segment], before: &[Pending], handled: &HashSet<String>, now: f64, due: &dyn Fn(&Segment) -> Option<f64>) -> Vec<Pending> {
    let mut out: Vec<Pending> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for p in before.iter().filter(|p| !handled.contains(&p.key)) {
        match at.get(&p.key) {
            Some(&i) => out[i] = p.clone(),
            None => {
                at.insert(p.key.clone(), out.len());
                out.push(p.clone());
            }
        }
    }
    for s in segments {
        if !s.report.is_empty() || handled.contains(&s.prompt_key) || at.contains_key(&s.prompt_key) || s.answers.is_empty() {
            continue;
        }
        at.insert(s.prompt_key.clone(), out.len());
        out.push(Pending { key: s.prompt_key.clone(), title: s.title.clone(), id: s.id, at: now, due_at: due(s) });
    }
    last_of(&out, KEEP_PENDING)
}

/// `nextMegaMemo`: the cursor moves to the newest handled segment and the handled hashes are added.
pub fn next_mega_memo(before: Option<&Memo>, segments: &[Segment], handled: &[Segment], pending: Vec<Pending>, now: f64) -> Memo {
    let last = handled.iter().fold(None::<&Segment>, |a, s| if a.is_none_or(|a| s.index > a.index) { Some(s) } else { a });
    let date = segments.iter().rev().find_map(|s| s.date.clone()).or_else(|| before.and_then(|b| b.last_date.clone()));
    let known: Vec<String> = before.map(|b| b.known.clone()).unwrap_or_default().into_iter().chain(handled.iter().map(|s| s.hash.clone())).collect();
    Memo {
        last_index: last.map(|s| s.index as f64).or_else(|| before.map(|b| b.last_index)).unwrap_or(-1.0),
        last_hash: last.map(|s| s.hash.clone()).or_else(|| before.map(|b| b.last_hash.clone())).unwrap_or_default(),
        known: last_of(&known, KEEP_KNOWN),
        pending,
        read_at: now,
        last_date: date.filter(|d| !d.is_empty()),
    }
}

/// `megaFromHere`: every segment on the page now counts as read.
pub fn mega_from_here(segments: &[Segment], now: f64) -> Memo {
    next_mega_memo(None, segments, segments, Vec::new(), now)
}

/// `segmentText`: what is saved for one segment.
pub fn segment_text(s: &Segment) -> String {
    format!("You said\n{}\nGemini said\n{}", s.prompt, s.report)
}

/// One HTML code block of a design answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Board {
    pub slug: String,
    pub html: String,
    pub partial: bool,
    pub too_big: bool,
}

/// `boardSlug`: the file name the first line's HTML comment gives, else `fallback`.
pub fn board_slug(html: &str, fallback: &str) -> String {
    let first = html.split('\n').find(|l| !trim(l).is_empty()).unwrap_or("");
    let comment = pattern(r"^{S}*<!--{S}*(?:(?i-u:file)(?:{S}*(?i-u:name))?{S}*:{S}*)?(.+?){S}*-->", false);
    let named = comment.new_captures().ok().and_then(|mut found| {
        comment.captures(first.as_bytes(), &mut found).ok().filter(|hit| *hit)?;
        found.get(1).and_then(|m| first.get(m.start()..m.end()))
    });
    let lower = named.unwrap_or("").to_lowercase();
    let stem = lower.strip_suffix(".html").or_else(|| lower.strip_suffix(".htm")).unwrap_or(&lower);
    let words: Vec<&str> = stem.split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit())).filter(|w| !w.is_empty()).collect();
    let joined = words.join("-");
    let clean = joined[..joined.len().min(MAX_SLUG)].trim_end_matches('-');
    if clean.is_empty() { fallback } else { clean }.to_string()
}

/// `designBoards`: every ```` ```html ```` block of an answer; one still open, or without `</html>`, is partial.
pub fn design_boards(report: &str) -> Vec<Board> {
    fn finish(lines: Vec<&str>, out: &mut Vec<Board>) {
        let html = trim(&lines.join("\n")).to_string();
        if !html.is_empty() {
            let slug = board_slug(&html, &format!("board-{}", out.len() + 1));
            let partial = !html.to_ascii_lowercase().ends_with("</html>");
            out.push(Board { slug, partial, too_big: html.len() > MAX_BOARD_BYTES, html });
        }
    }
    let mut out = Vec::new();
    let mut block: Option<Vec<&str>> = None;
    for raw in report.split('\n') {
        let fence = trim(raw).strip_prefix("```").map(|rest| rest.trim_start_matches(js_space));
        match &mut block {
            Some(lines) if fence != Some("") => lines.push(raw),
            Some(_) => finish(block.take().unwrap_or_default(), &mut out),
            None if fence.is_some_and(|lang| lang.eq_ignore_ascii_case("html")) => block = Some(Vec::new()),
            None => {}
        }
    }
    if let Some(lines) = block {
        finish(lines, &mut out);
    }
    out
}
