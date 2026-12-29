//! The readers of other apps' chats (K40): the export files (packages/core/src/chat-import.ts and import-stream.ts),
//! the upload and preview of import-session.ts, Jan's folders and the import of one Claude Code session
//! (claude-code-import.ts). Chats come out as the JSON the app's `ImportedChat` would be, members in its order, so
//! [`super::library_import::import_chats`] takes them. Change both sides together.
//!
//! No route here, and nothing calls it: saving chats is the live-chat owner's (D5, docs/KESHERD.md), so
//! `ImportSessions.commit` stays in the app. Zip files are read from disk, entry by entry, by `library_readers_zip.rs`
//! (over [`crate::zip_disk`]). Left to the app: what JavaScript would read another way
//! here (a date in an unusual form, half a surrogate pair, very deep JSON).
//!
//! The computer's clock and time zone are the caller's ([`Clock`]): std has no local time.
#![allow(dead_code)]

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use aws_lc_rs::rand::{SecureRandom, SystemRandom};

use super::library_chats::{leave, truthy, Refusal};
use super::library_import::imported_chat_id;
use super::Route;
use crate::agent::js;
use crate::date;
use crate::json::{Bad, Json, Value};
use crate::sessions_usage::iso_ms;

pub(super) static ROUTES: &[Route] = &[];

/// `NOT_AN_EXPORT`.
const NOT_AN_EXPORT: &str = "This is not a chat export KesherAI knows. Use the zip (or conversations.json) from ChatGPT or Claude, the chats export of Open WebUI, an LM Studio .conversation.json, or Google Takeout's My Activity for Gemini.";
/// The most branches kept for one chat.
const MAX_BRANCHES: usize = 20;
/// The biggest element of a JSON list read, in UTF-16 units.
const MAX_ITEM_UNITS: usize = 256 * 1024 * 1024;
/// The biggest card of Takeout's HTML read, in UTF-16 units.
const MAX_CARD_UNITS: usize = 4 * 1024 * 1024;
/// The size of the pieces a file is read in.
const CHUNK: usize = 1024 * 1024;
/// Claude Code files larger than this are not read.
const MAX_SESSION_BYTES: u64 = 60 * 1024 * 1024;

/// The time, as the app's computer has it.
#[derive(Clone, Copy)]
pub(super) struct Clock<'a> {
    /// `Date.now()`.
    pub now: f64,
    /// Local time minus UTC at a UTC instant, in ms.
    pub offset: &'a dyn Fn(f64) -> f64,
}

impl Clock<'_> {
    /// The UTC instant of a local wall-clock time.
    fn utc_of(&self, local: f64) -> f64 {
        local - (self.offset)(local - (self.offset)(local))
    }

    /// The local calendar day of an instant.
    fn day(&self, t: f64) -> f64 {
        ((t + (self.offset)(t)) / 86_400_000.0).floor()
    }
}

/// `new Date(ms).toISOString()`, for the years 1970 to 9999.
fn to_iso(ms: f64) -> Result<String, Refusal> {
    let ms = ms.trunc();
    if !(0.0..253_402_300_800_000.0).contains(&ms) {
        return Err(leave("a date outside 1970 to 9999"));
    }
    Ok(date::iso(ms))
}

/// `Date.parse` of the ISO shapes (`None` is `NaN`); other text with digits is left to the app.
fn parse_date(text: &str, clock: Clock<'_>) -> Result<Option<f64>, Refusal> {
    if !text.bytes().any(|b| b.is_ascii_digit()) {
        return Ok(None);
    }
    let odd = || leave("a date in an unusual form");
    let b = text.as_bytes();
    let shaped = |part: &[u8], shape: &str| part.len() == shape.len() && part.iter().zip(shape.bytes()).all(|(c, s)| if s == b'0' { c.is_ascii_digit() } else { *c == s });
    let date = b.get(..10).filter(|d| shaped(d, "0000-00-00")).ok_or_else(odd)?;
    let date = std::str::from_utf8(date).map_err(|_| odd())?;
    if b.len() == 10 {
        return iso_ms(format!("{date}T00:00:00Z").as_bytes()).map(Some).ok_or_else(odd);
    }
    if !matches!(b[10], b'T' | b' ') || !b.get(11..16).is_some_and(|t| shaped(t, "00:00")) {
        return Err(odd());
    }
    let zone_at = b[16..].iter().position(|c| matches!(c, b'Z' | b'+' | b'-')).map_or(b.len(), |i| i + 16);
    let seconds = text.get(16..zone_at).ok_or_else(odd)?;
    let seconds = if seconds.is_empty() { ":00" } else { seconds };
    let zone = text.get(zone_at..).ok_or_else(odd)?;
    let time = text.get(11..16).ok_or_else(odd)?;
    let full = format!("{date}T{time}{seconds}{}", if zone.is_empty() { "Z" } else { zone });
    let t = iso_ms(full.as_bytes()).ok_or_else(odd)?;
    Ok(Some(if zone.is_empty() { clock.utc_of(t) } else { t }))
}

/// A month's number from its English name or short name.
fn month(word: &str) -> Option<i64> {
    const NAMES: [&str; 12] = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
    let word = word.to_ascii_lowercase();
    let at = NAMES.iter().position(|name| word == *name || word == name[..3] || (word == "sept" && *name == "september"))?;
    Some(at as i64 + 1)
}

/// The minutes east of UTC a zone name stands for; `Some(None)` when `Date.parse` does not take the name.
fn zone_minutes(zone: &str) -> Option<Option<i64>> {
    const US: [(&str, i64); 8] = [("EST", -5), ("EDT", -4), ("CST", -6), ("CDT", -5), ("MST", -7), ("MDT", -6), ("PST", -8), ("PDT", -7)];
    if matches!(zone, "UTC" | "UT" | "GMT" | "Z") {
        return Some(Some(0));
    }
    if let Some((_, hours)) = US.iter().find(|(name, _)| *name == zone) {
        return Some(Some(hours * 60));
    }
    if let Some(offset) = zone.strip_prefix("GMT").or_else(|| zone.strip_prefix("UTC")) {
        let sign = match offset.bytes().next()? {
            b'+' => 1,
            b'-' => -1,
            _ => return None,
        };
        let (hours, minutes) = offset[1..].split_once(':').unwrap_or((&offset[1..], "00"));
        let number = |s: &str, most: i64| (matches!(s.len(), 1 | 2) && s.bytes().all(|c| c.is_ascii_digit())).then(|| s.parse::<i64>().ok()).flatten().filter(|n| *n <= most);
        return Some(Some(sign * (number(hours, 14)? * 60 + number(minutes, 59)?)));
    }
    // Another short name: V8 answers NaN, and the app then drops it.
    ((2..=5).contains(&zone.len()) && zone.bytes().all(|c| c.is_ascii_uppercase())).then_some(None)
}

/// `Date.parse(when) || Date.parse(when without its zone name)` for Takeout's English times, `Nov 3, 2025, 9:15:00 PM
/// UTC` or `3 Nov 2025, 21:15:00 GMT+02:00`. `None` is `NaN`.
fn parse_when(when: &str, clock: Clock<'_>) -> Result<Option<f64>, Refusal> {
    if !when.bytes().any(|b| b.is_ascii_digit()) {
        return Ok(None);
    }
    let odd = || leave("a time in an unusual form");
    let words: Vec<&str> = when.split([' ', ',']).filter(|w| !w.is_empty()).collect();
    let [first, second, year, time, rest @ ..] = words.as_slice() else { return Err(odd()) };
    let (name, day) = if month(first).is_some() { (first, second) } else { (second, first) };
    let number = |s: &str, len: std::ops::RangeInclusive<usize>| (len.contains(&s.len()) && s.bytes().all(|c| c.is_ascii_digit())).then(|| s.parse::<i64>().ok()).flatten();
    let month = month(name).ok_or_else(odd)?;
    let (day, year) = (number(day, 1..=2).ok_or_else(odd)?, number(year, 4..=4).ok_or_else(odd)?);
    let mut clock_parts = time.split(':');
    let mut hour = clock_parts.next().and_then(|h| number(h, 1..=2)).ok_or_else(odd)?;
    let minute = clock_parts.next().and_then(|m| number(m, 2..=2)).ok_or_else(odd)?;
    let second = clock_parts.next().map_or(Some(0), |s| number(s, 2..=2)).ok_or_else(odd)?;
    let rest = match rest {
        [half @ ("AM" | "PM"), rest @ ..] => {
            if !(1..=12).contains(&hour) {
                return Err(odd());
            }
            hour = hour % 12 + if *half == "PM" { 12 } else { 0 };
            rest
        }
        _ => rest,
    };
    let zone = match rest {
        [] => None,
        [zone] => zone_minutes(zone).ok_or_else(odd)?,
        _ => return Err(odd()),
    };
    let local = iso_ms(format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z").as_bytes()).ok_or_else(odd)?;
    Ok(Some(zone.map_or_else(|| clock.utc_of(local), |minutes| local - minutes as f64 * 60_000.0)))
}

/// `iso`: seconds, milliseconds or an ISO string, else 1970.
fn iso(v: Option<&Value>, clock: Clock<'_>) -> Result<String, Refusal> {
    match v {
        Some(Value::Num(_)) => match num(v) {
            Some(n) => to_iso(if n > 1e12 { n } else { n * 1000.0 }),
            None => to_iso(0.0),
        },
        Some(Value::Str(s)) => to_iso(parse_date(s, clock)?.unwrap_or(0.0)),
        _ => to_iso(0.0),
    }
}

/// An object as `JSON.parse` has it: the last of two equal names wins at the first's place, and names that are array
/// indexes come first, by number.
fn as_js(value: Value) -> Value {
    match value {
        Value::Arr(items) => Value::Arr(items.into_iter().map(as_js).collect()),
        Value::Obj(members) => {
            let mut at: HashMap<String, usize> = HashMap::with_capacity(members.len());
            let mut out: Vec<(String, Value)> = Vec::with_capacity(members.len());
            for (key, value) in members {
                match at.get(&key) {
                    Some(&i) => out[i].1 = as_js(value),
                    None => {
                        at.insert(key.clone(), out.len());
                        out.push((key, as_js(value)));
                    }
                }
            }
            let index = |key: &str| key.parse::<u32>().ok().filter(|n| *n < u32::MAX && n.to_string() == key);
            if out.iter().any(|(key, _)| index(key).is_some()) {
                out.sort_by_key(|(key, _)| index(key).map_or((1, 0), |n| (0, n)));
            }
            Value::Obj(out)
        }
        other => other,
    }
}

/// Whether the text escapes half a surrogate pair, which the app keeps and Rust cannot.
fn lone_surrogate(text: &str) -> bool {
    let b = text.as_bytes();
    let unit = |at: usize| (b.get(at..at + 2) == Some(b"\\u")).then(|| text.get(at + 2..at + 6).and_then(|h| u16::from_str_radix(h, 16).ok())).flatten();
    let mut at = 0;
    while at < b.len() {
        if b[at] != b'\\' {
            at += 1;
            continue;
        }
        match unit(at) {
            Some(0xd800..=0xdbff) if matches!(unit(at + 6), Some(0xdc00..=0xdfff)) => at += 12,
            Some(0xd800..=0xdfff) => return true,
            _ => at += 2,
        }
    }
    false
}

/// `JSON.parse`: `None` where it would throw.
fn parse_json(text: &str) -> Result<Option<Value>, Refusal> {
    match Value::parse(text) {
        Some(_) if lone_surrogate(text) => Err(leave("half a surrogate pair")),
        Some(value) => Ok(Some(as_js(value))),
        None => match (Json { b: text.as_bytes(), at: 0, depth: 0 }).skip() {
            Err(Bad::Depth) => Err(leave("very deep JSON")),
            _ => Ok(None),
        },
    }
}

fn is_obj(v: Option<&Value>) -> bool {
    matches!(v, Some(Value::Obj(_)))
}

/// `v?.[key]`.
fn get<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    v.and_then(|v| v.get(key))
}

/// `str`.
fn str_of(v: Option<&Value>) -> &str {
    v.and_then(Value::as_str).unwrap_or("")
}

/// `numOr`.
fn num(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(all)) => all,
        _ => &[],
    }
}

fn members(v: Option<&Value>) -> &[(String, Value)] {
    match v {
        Some(Value::Obj(all)) => all,
        _ => &[],
    }
}

/// `a ?? b`.
fn nullish<'a>(a: Option<&'a Value>, b: Option<&'a Value>) -> Option<&'a Value> {
    a.filter(|v| **v != Value::Null).or(b)
}

/// `${v}` for a value that is not an object or a list.
fn template(v: Option<&Value>) -> Result<String, Refusal> {
    Ok(match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Num(_)) => Value::number(v.and_then(Value::as_f64).filter(|n| n.is_finite()).ok_or_else(|| leave("an endless number"))?).write(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(_) | Value::Obj(_)) => return Err(leave("an object written into text")),
    })
}

/// `s.slice(0, n)`; a cut through a pair is left to the app, which keeps the half.
fn cut(s: &str, n: usize) -> Result<&str, Refusal> {
    let head = js::head(s, n);
    if head.len() < s.len() && js::len(head) < n {
        return Err(leave("a cut through an emoji"));
    }
    Ok(head)
}

/// An object with these members; a `None` is left out, as `JSON.stringify` leaves `undefined`.
fn object<const N: usize>(members: [(&str, Option<Value>); N]) -> Value {
    Value::Obj(members.into_iter().filter_map(|(key, value)| Some((key.to_string(), value?))).collect())
}

fn some_text(s: impl Into<String>) -> Option<Value> {
    Some(Value::text(s))
}

/// `name.replace(/^.*[\\/]/, "")`.
fn base_name(name: &str) -> String {
    let line = name.find(['\n', '\r', '\u{2028}', '\u{2029}']).unwrap_or(name.len());
    name[..line].rfind(['/', '\\']).map_or(name, |at| &name[at + 1..]).to_string()
}

/// `s` without `suffix`, whatever its ASCII case.
fn strip_suffix_any_case<'a>(s: &'a str, suffix: &str) -> Option<&'a str> {
    let at = s.len().checked_sub(suffix.len())?;
    s.get(at..).filter(|end| end.eq_ignore_ascii_case(suffix)).map(|_| &s[..at])
}

/// Replaces what `at` matches (given the text from there: the length taken and what goes instead), left to right.
fn replace(s: &str, at: impl Fn(&str) -> Option<(usize, &'static str)>) -> String {
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while let Some(c) = s[i..].chars().next() {
        match at(&s[i..]) {
            Some((len, with)) => {
                out.push_str(with);
                i += len;
            }
            None => {
                out.push(c);
                i += c.len_utf8();
            }
        }
    }
    out
}

fn starts_any_case(s: &str, with: &str) -> bool {
    s.get(..with.len()).is_some_and(|start| start.eq_ignore_ascii_case(with))
}

/// The length of `<br\s*\/?>` at the start of `s`, past `<` and any space the caller allows before `br`.
fn br_end(s: &str, from: usize) -> Option<usize> {
    let rest = s.get(from..).filter(|r| starts_any_case(r, "br"))?;
    let rest = rest[2..].trim_start_matches(js::js_space);
    let rest = rest.strip_prefix('/').unwrap_or(rest);
    rest.strip_prefix('>').map(|left| s.len() - left.len())
}

/// `htmlToText`.
fn html_to_text(html: &str) -> String {
    let s = replace(html, |s| {
        let inner = s.strip_prefix('<')?.trim_start_matches(js::js_space);
        br_end(s, s.len() - inner.len()).map(|len| (len, "\n"))
    });
    let s = replace(&s, |s| {
        ["p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "tr"].iter().map(|tag| format!("</{tag}>")).find(|end| starts_any_case(s, end)).map(|end| (end.len(), "\n"))
    });
    let s = replace(&s, |s| starts_any_case(s, "<li").then(|| s.find('>')).flatten().map(|end| (end + 1, "• ")));
    let s = replace(&s, |s| s.strip_prefix('<').and_then(|r| r.find('>')).filter(|end| *end > 0).map(|end| (end + 2, "")));
    let mut s = s;
    for (entity, with) in [("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&#x27;", "'"), ("&amp;", "&")] {
        s = s.replace(entity, with);
    }
    let s = replace(&s, |s| {
        let breaks = s.len() - s.trim_start_matches('\n').len();
        (breaks >= 3).then_some((breaks, "\n\n"))
    });
    js::trim(&s).to_string()
}

/// One message of an imported chat.
#[derive(Debug, Clone)]
struct Message {
    user: bool,
    text: String,
    at: Option<String>,
    files: Vec<Value>,
}

impl Message {
    fn value(&self) -> Value {
        object([
            ("role", some_text(if self.user { "user" } else { "assistant" })),
            ("text", some_text(&self.text)),
            ("at", self.at.as_ref().map(Value::text)),
            ("files", (!self.files.is_empty()).then(|| Value::Arr(self.files.clone()))),
        ])
    }
}

/// One chat of an export (`ImportedChat`).
#[derive(Debug, Clone)]
pub(super) struct Chat {
    source: &'static str,
    original_id: String,
    title: String,
    created_at: String,
    messages: Vec<Message>,
    /// A branch: the chat it splits from, the place, and the chat it belongs to.
    branch: Option<(String, usize, String)>,
}

impl Chat {
    pub(super) fn value(&self) -> Value {
        object([
            ("source", some_text(self.source)),
            ("originalId", some_text(&self.original_id)),
            ("title", some_text(&self.title)),
            ("createdAt", some_text(&self.created_at)),
            ("messages", Some(Value::Arr(self.messages.iter().map(Message::value).collect()))),
            ("branchOf", self.branch.as_ref().map(|(from, seq, _)| object([("originalId", some_text(from)), ("seq", Some(Value::number(*seq as f64)))]))),
            ("root", self.branch.as_ref().map(|(_, _, root)| Value::text(root))),
        ])
    }

    /// `title ||= messages[0].text.slice(0, 60) || otherwise`.
    fn name(&mut self, otherwise: &str) -> Result<(), Refusal> {
        if self.title.is_empty() {
            let first = cut(&self.messages[0].text, 60)?;
            self.title = if first.is_empty() { otherwise } else { first }.to_string();
        }
        Ok(())
    }
}

/// Instructions found in an export (`ExportPersona`).
#[derive(Debug, Clone)]
pub(super) struct Persona {
    name: String,
    instructions: String,
    temperature: Option<f64>,
    top_p: Option<f64>,
}

impl Persona {
    fn new(name: impl Into<String>, instructions: impl Into<String>) -> Persona {
        Persona { name: name.into(), instructions: instructions.into(), temperature: None, top_p: None }
    }

    /// `cleanTemps`.
    fn temps(mut self, temperature: Option<&Value>, top_p: Option<&Value>) -> Persona {
        self.temperature = num(temperature).filter(|t| (0.0..=2.0).contains(t));
        self.top_p = num(top_p).filter(|p| *p > 0.0 && *p <= 1.0);
        self
    }

    pub(super) fn value(&self) -> Value {
        let params = object([("temperature", self.temperature.map(Value::number)), ("topP", self.top_p.map(Value::number))]);
        object([("name", some_text(&self.name)), ("instructions", some_text(&self.instructions)), ("params", (params != Value::Obj(Vec::new())).then_some(params))])
    }
}

fn detect(item: &Value) -> Option<&'static str> {
    let Value::Obj(_) = item else { return None };
    let chat = item.get("chat");
    if is_obj(item.get("mapping")) {
        Some("chatgpt")
    } else if is_obj(chat) && is_obj(get(chat, "history")) || is_obj(item.get("history")) && is_obj(get(item.get("history"), "messages")) {
        Some("openwebui")
    } else if matches!(item.get("chat_messages"), Some(Value::Arr(_))) {
        Some("claude")
    } else if item.get("header").and_then(Value::as_str).is_some_and(gemini_named) {
        Some("gemini")
    } else if items(item.get("messages")).iter().any(|m| matches!(m.get("versions"), Some(Value::Arr(_)))) {
        Some("lmstudio")
    } else if matches!(item.get("uuid"), Some(Value::Str(_))) && item.get("prompt_template").is_some() {
        Some("claude-projects")
    } else {
        None
    }
}

/// `/gemini|bard/i`.
fn gemini_named(s: &str) -> bool {
    let s = s.to_ascii_lowercase();
    s.contains("gemini") || s.contains("bard")
}

/// A message tree's nodes in the object's order: each one's parent and children.
struct Tree<'a> {
    ids: Vec<&'a str>,
    at: HashMap<&'a str, (&'a str, Vec<String>)>,
}

impl<'a> Tree<'a> {
    fn new(nodes: &'a [(String, Value)], parent: &str, children: &str) -> Tree<'a> {
        let mut tree = Tree { ids: Vec::new(), at: HashMap::new() };
        for (id, node) in nodes {
            if !matches!(node, Value::Obj(_)) {
                continue;
            }
            let below = items(node.get(children)).iter().map(|c| str_of(Some(c)).to_string()).collect();
            tree.ids.push(id);
            tree.at.insert(id, (str_of(node.get(parent)), below));
        }
        tree
    }

    /// `treePaths`: the path the user last saw first, then every other leaf's.
    fn paths(&self, current: &str) -> Vec<Vec<&'a str>> {
        let up = |leaf: &'a str| {
            let mut chain = Vec::new();
            let mut seen = HashSet::new();
            let mut n = leaf;
            while !n.is_empty() {
                let Some((id, (parent, _))) = self.at.get_key_value(n) else { break };
                if !seen.insert(*id) {
                    break;
                }
                chain.push(*id);
                n = parent;
            }
            chain.reverse();
            chain
        };
        let leaves: Vec<&str> = self.ids.iter().copied().filter(|k| !self.at[k].1.iter().any(|c| self.at.contains_key(c.as_str()))).collect();
        let main = match self.at.get_key_value(current) {
            Some((id, _)) if !current.is_empty() => *id,
            _ => leaves.last().copied().unwrap_or(""),
        };
        if main.is_empty() {
            return Vec::new();
        }
        std::iter::once(main).chain(leaves.into_iter().filter(|l| *l != main).take(MAX_BRANCHES)).map(up).collect()
    }
}

/// `treeChats`: the first path is the chat, each other one a branch from the path it shares most with.
fn tree_chats(base: &Chat, paths: &[Vec<&str>], to_message: &dyn Fn(&str) -> Result<Option<Message>, Refusal>) -> Result<Vec<Chat>, Refusal> {
    let mut memo: HashMap<&str, Option<Message>> = HashMap::new();
    let mut out: Vec<(Chat, &[&str])> = Vec::new();
    for (i, path) in paths.iter().enumerate() {
        for id in path {
            if !memo.contains_key(id) {
                memo.insert(id, to_message(id)?);
            }
        }
        let messages: Vec<Message> = path.iter().filter_map(|id| memo[id].clone()).collect();
        if messages.is_empty() {
            continue;
        }
        if i == 0 || out.is_empty() {
            out.push((Chat { messages, ..base.clone() }, path));
            continue;
        }
        let (mut best, mut shared) = (0, 0);
        for (n, (_, other)) in out.iter().enumerate() {
            let k = path.iter().zip(other.iter()).take_while(|(a, b)| a == b).count();
            if k > shared {
                (best, shared) = (n, k);
            }
        }
        let before = path[..shared].iter().filter(|id| memo[*id].is_some()).count();
        if messages.len() <= before {
            continue;
        }
        let branch = Some((out[best].0.original_id.clone(), before + 1, base.original_id.clone()));
        let original_id = format!("{}#{}", base.original_id, path.last().copied().unwrap_or(""));
        out.push((Chat { original_id, messages, branch, ..base.clone() }, path));
    }
    Ok(out.into_iter().map(|(chat, _)| chat).collect())
}

/// `p.replace(/^[a-z-]+:\/\//i, "")`.
fn pointer_name(p: &str) -> &str {
    let scheme = p.bytes().take_while(|c| c.is_ascii_alphabetic() || *c == b'-').count();
    p[scheme..].strip_prefix("://").filter(|_| scheme > 0).unwrap_or(p)
}

fn chatgpt_message(node: Option<&Value>, clock: Clock<'_>) -> Result<Option<Message>, Refusal> {
    let m = get(node, "message");
    let author = get(m, "author");
    if !is_obj(m) || !is_obj(author) {
        return Ok(None);
    }
    let role = str_of(get(author, "role"));
    let content = get(m, "content").filter(|c| is_obj(Some(c)));
    let kind = Some(str_of(get(content, "content_type"))).filter(|k| !k.is_empty()).unwrap_or("text");
    let meta = get(m, "metadata").filter(|c| is_obj(Some(c)));
    if truthy(get(meta, "is_visually_hidden_from_conversation")) {
        return Ok(None);
    }
    // Each file: its name and its pointer.
    let mut files: Vec<(String, String)> = Vec::new();
    let mut texts: Vec<String> = Vec::new();
    if matches!(kind, "text" | "multimodal_text") {
        for p in items(get(content, "parts")) {
            if let Value::Str(s) = p {
                texts.push(s.clone());
                continue;
            }
            match (str_of(p.get("content_type")), p.get("asset_pointer").and_then(Value::as_str)) {
                ("image_asset_pointer", Some(pointer)) => files.push((pointer_name(pointer).to_string(), pointer.to_string())),
                _ => texts.extend(p.get("text").and_then(Value::as_str).map(str::to_string)),
            }
        }
        if texts.is_empty() {
            texts.extend(get(content, "text").and_then(Value::as_str).map(str::to_string));
        }
    } else if kind == "code" && role == "assistant" {
        let lang = str_of(get(content, "language"));
        let lang = match lang {
            "unknown" | "" => "python",
            lang => lang,
        };
        let code = js::trim(str_of(get(content, "text")));
        if !code.is_empty() {
            texts.push(format!("```{lang}\n{code}\n```"));
        }
    } else {
        return Ok(None);
    }
    for a in items(get(meta, "attachments")) {
        let Some(id) = a.get("id").and_then(Value::as_str) else { continue };
        let name = str_of(a.get("name"));
        match files.iter_mut().find(|(_, pointer)| pointer_name(pointer) == id) {
            Some(have) if !name.is_empty() => have.0 = name.to_string(),
            Some(_) => {}
            None => files.push((if name.is_empty() { id } else { name }.to_string(), format!("file-service://{id}"))),
        }
    }
    let user = match role {
        "user" => true,
        "assistant" => false,
        "tool" if !files.is_empty() && js::trim(&texts.join("")).is_empty() => false,
        _ => return Ok(None),
    };
    let text = js::trim(&texts.join("\n")).to_string();
    if text.is_empty() && files.is_empty() {
        return Ok(None);
    }
    let at = match get(m, "create_time").filter(|t| truthy(Some(t))) {
        Some(t) => Some(iso(Some(t), clock)?),
        None => None,
    };
    let files = files.into_iter().map(|(name, pointer)| object([("name", some_text(name)), ("ref", some_text(pointer))])).collect();
    Ok(Some(Message { user, text, at, files }))
}

fn chatgpt_chats(c: &Value, clock: Clock<'_>) -> Result<Vec<Chat>, Refusal> {
    let mapping = members(c.get("mapping"));
    let by_id: HashMap<&str, &Value> = mapping.iter().map(|(k, v)| (k.as_str(), v)).collect();
    let tree = Tree::new(mapping, "parent", "children");
    let paths = tree.paths(str_of(c.get("current_node")));
    let original_id = match [str_of(c.get("conversation_id")), str_of(c.get("id"))].into_iter().find(|s| !s.is_empty()) {
        Some(id) => id.to_string(),
        None => template(c.get("create_time"))?,
    };
    let base = Chat { source: "chatgpt", original_id, title: str_of(c.get("title")).to_string(), created_at: iso(c.get("create_time"), clock)?, messages: Vec::new(), branch: None };
    let mut chats = tree_chats(&base, &paths, &|id| chatgpt_message(by_id.get(id).copied(), clock))?;
    for chat in &mut chats {
        chat.name("ChatGPT")?;
    }
    Ok(chats)
}

/// `chatgptInstructions`: when they were written, and the persona.
fn chatgpt_instructions(c: &Value) -> Option<(f64, Persona)> {
    let mut best: Option<(f64, Persona)> = None;
    for (_, n) in members(c.get("mapping")) {
        let m = n.get("message");
        let content = get(m, "content");
        if get(content, "content_type").and_then(Value::as_str) != Some("user_editable_context") {
            continue;
        }
        let said = [js::trim(str_of(get(content, "user_profile"))), js::trim(str_of(get(content, "user_instructions")))];
        let said: Vec<&str> = said.into_iter().filter(|s| !s.is_empty()).collect();
        if said.is_empty() {
            continue;
        }
        let at = num(get(m, "create_time")).or_else(|| num(c.get("update_time"))).unwrap_or(0.0);
        if best.as_ref().is_none_or(|(when, _)| at > *when) {
            best = Some((at, Persona::new("ChatGPT custom instructions", said.join("\n\n"))));
        }
    }
    best
}

fn claude_chat(c: &Value, clock: Clock<'_>) -> Result<Option<Chat>, Refusal> {
    let mut messages = Vec::new();
    for m in items(c.get("chat_messages")) {
        let user = match m.get("sender").and_then(Value::as_str) {
            Some("human") => true,
            Some("assistant") => false,
            _ => continue,
        };
        let mut parts: Vec<String> = Vec::new();
        for p in items(m.get("content")) {
            let input = p.get("input");
            match p.get("type").and_then(Value::as_str) {
                Some("text") => parts.push(str_of(p.get("text")).to_string()),
                Some("tool_use") => {
                    let code = js::trim(str_of(get(input, "content")));
                    if code.is_empty() {
                        continue;
                    }
                    let kind = str_of(get(input, "type"));
                    let lang = match str_of(get(input, "language")) {
                        "" if kind.contains("markdown") => "markdown",
                        "" if kind.contains("html") => "html",
                        lang => lang,
                    };
                    let title = str_of(get(input, "title"));
                    let title = if title.is_empty() { String::new() } else { format!("**{title}**\n\n") };
                    parts.push(format!("{title}```{lang}\n{code}\n```"));
                }
                _ => {}
            }
        }
        let joined = js::trim(&parts.join("\n\n")).to_string();
        let text = js::trim(if joined.is_empty() { str_of(m.get("text")) } else { &joined }).to_string();
        let mut files: Vec<Value> = Vec::new();
        for a in items(m.get("attachments")) {
            let (name, said) = (str_of(a.get("file_name")), str_of(a.get("extracted_content")));
            if !name.is_empty() {
                files.push(object([("name", some_text(name)), ("text", (!said.is_empty()).then(|| Value::text(said)))]));
            }
        }
        for f in items(m.get("files")) {
            let name = str_of(f.get("file_name"));
            if !name.is_empty() && !files.iter().any(|x| str_of(x.get("name")) == name) {
                files.push(object([("name", some_text(name))]));
            }
        }
        if text.is_empty() && files.is_empty() {
            continue;
        }
        let at = match m.get("created_at").filter(|t| truthy(Some(t))) {
            Some(t) => Some(iso(Some(t), clock)?),
            None => None,
        };
        messages.push(Message { user, text, at, files });
    }
    if messages.is_empty() {
        return Ok(None);
    }
    let original_id = Some(str_of(c.get("uuid"))).filter(|s| !s.is_empty()).unwrap_or_else(|| str_of(c.get("created_at"))).to_string();
    let title = str_of(c.get("name")).to_string();
    let mut chat = Chat { source: "claude", original_id, title, created_at: iso(c.get("created_at"), clock)?, messages, branch: None };
    chat.name("Claude")?;
    Ok(Some(chat))
}

fn open_webui_message(m: Option<&Value>, clock: Clock<'_>) -> Result<Option<Message>, Refusal> {
    let user = match get(m, "role").and_then(Value::as_str) {
        Some("user") => true,
        Some("assistant") => false,
        _ => return Ok(None),
    };
    let mut files: Vec<Value> = Vec::new();
    for f in items(get(m, "files")) {
        if !matches!(f, Value::Obj(_)) {
            continue;
        }
        let url = str_of(f.get("url"));
        let kind = url.strip_prefix("data:").and_then(|r| r.split_once(';')).filter(|(kind, rest)| !kind.is_empty() && rest.starts_with("base64,"));
        let data = kind.and_then(|_| url.split_once(',')).map_or("", |(_, data)| data);
        let ext = url.strip_prefix("data:image/").map_or("", |r| &r[..r.bytes().take_while(|c| c.is_ascii_alphanumeric() || *c == b'_').count()]);
        let mut name = str_of(f.get("name")).to_string();
        if name.is_empty() && !ext.is_empty() {
            name = format!("image-{}.{}", files.len() + 1, if ext == "jpeg" { "jpg" } else { ext });
        }
        let said = str_of(get(get(f.get("file"), "data"), "content"));
        if !name.is_empty() {
            files.push(object([("name", some_text(name)), ("data", (!data.is_empty()).then(|| Value::text(data))), ("text", (!said.is_empty()).then(|| Value::text(said)))]));
        }
    }
    let text = js::trim(str_of(get(m, "content"))).to_string();
    if text.is_empty() && files.is_empty() {
        return Ok(None);
    }
    let at = match get(m, "timestamp") {
        Some(t @ Value::Num(_)) => Some(iso(Some(t), clock)?),
        _ => None,
    };
    Ok(Some(Message { user, text, at, files }))
}

fn open_webui_chats(c: &Value, clock: Clock<'_>) -> Result<(Vec<Chat>, Option<Persona>), Refusal> {
    let chat = c.get("chat").filter(|v| is_obj(Some(v))).unwrap_or(c);
    let history = chat.get("history");
    let messages = members(get(history, "messages"));
    let by_id: HashMap<&str, &Value> = messages.iter().map(|(k, v)| (k.as_str(), v)).collect();
    let mut tree = Tree::new(messages, "parentId", "childrenIds");
    // Older files have no childrenIds: rebuild them from the parents.
    for id in tree.ids.clone() {
        let parent = tree.at[id].0;
        if let Some((_, children)) = tree.at.get_mut(parent).filter(|_| !parent.is_empty()) {
            if !children.iter().any(|c| c == id) {
                children.push(id.to_string());
            }
        }
    }
    let created = nullish(c.get("created_at"), chat.get("timestamp"));
    let original_id = match str_of(c.get("id")) {
        "" => template(created)?,
        id => id.to_string(),
    };
    let title = str_of(chat.get("title"));
    let base = Chat { source: "openwebui", original_id, title: title.to_string(), created_at: iso(created, clock)?, messages: Vec::new(), branch: None };
    let paths = tree.paths(str_of(get(history, "currentId")));
    let mut chats = tree_chats(&base, &paths, &|id| open_webui_message(by_id.get(id).copied(), clock))?;
    for chat in &mut chats {
        chat.name("Open WebUI")?;
    }
    let params = chat.get("params");
    let system = Some(js::trim(str_of(get(params, "system")))).filter(|s| !s.is_empty()).unwrap_or_else(|| js::trim(str_of(chat.get("system"))));
    let persona = match system {
        "" => None,
        system => {
            let name = format!("Open WebUI: {}", cut(if title.is_empty() { "chat" } else { title }, 40)?);
            Some(Persona::new(name, system).temps(get(params, "temperature"), get(params, "top_p")))
        }
    };
    Ok((chats, persona))
}

fn lm_studio_version(v: Option<&Value>) -> Option<Message> {
    let user = match get(v, "role").and_then(Value::as_str)? {
        "user" => true,
        "assistant" => false,
        _ => return None,
    };
    let mut texts = String::new();
    let mut files = Vec::new();
    let mut read = |parts: Option<&Value>| {
        if let Some(Value::Str(s)) = parts {
            return texts.push_str(s);
        }
        for p in items(parts) {
            match (p.get("type").and_then(Value::as_str), p.get("text")) {
                (Some("text"), Some(Value::Str(s))) => texts.push_str(s),
                (Some("file"), _) => {
                    let name = [str_of(p.get("name")), str_of(p.get("fileIdentifier"))].into_iter().find(|s| !s.is_empty()).unwrap_or("file");
                    files.push(object([("name", some_text(name))]));
                }
                _ => {}
            }
        }
    };
    read(get(v, "content"));
    for step in items(get(v, "steps")) {
        if step.get("type").and_then(Value::as_str) == Some("contentBlock") {
            read(step.get("content"));
        }
    }
    let text = js::trim(&texts).to_string();
    (!text.is_empty() || !files.is_empty()).then_some(Message { user, text, at: None, files })
}

fn lm_studio_chats(c: &Value, file_name: &str, clock: Clock<'_>) -> Result<(Vec<Chat>, Option<Persona>), Refusal> {
    let rows: Vec<&Value> = items(c.get("messages")).iter().filter(|r| is_obj(Some(r))).collect();
    let versions = |r: &'_ Value| matches!(r.get("versions"), Some(Value::Arr(_)));
    let selected = |r: &Value| match r.get("versions") {
        Some(Value::Arr(all)) => num(r.get("currentlySelected")).unwrap_or(0.0).max(0.0).min(all.len() as f64 - 1.0),
        _ => 0.0,
    };
    let created_at = iso(nullish(c.get("createdAt"), c.get("created_at")), clock)?;
    let file = base_name(file_name);
    let name = match str_of(c.get("name")) {
        "" => strip_suffix_any_case(&file, ".conversation.json").or_else(|| strip_suffix_any_case(&file, ".json")).unwrap_or(&file).to_string(),
        name => name.to_string(),
    };
    let stamp = match num(c.get("createdAt")) {
        Some(n) => Value::number(n).write(),
        None => str_of(c.get("createdAt")).to_string(),
    };
    let original_id = format!("{stamp}:{}", if file.is_empty() { &name } else { &file });
    let main: Vec<Option<Message>> = rows
        .iter()
        .map(|r| {
            let at = selected(r);
            let picked = if !versions(r) { Some(*r) } else { items(r.get("versions")).get(at as usize).filter(|_| at >= 0.0 && at.fract() == 0.0) };
            lm_studio_version(picked)
        })
        .collect();
    let messages: Vec<Message> = main.iter().flatten().cloned().collect();
    if messages.is_empty() {
        return Ok((Vec::new(), None));
    }
    let title = if name.is_empty() { cut(&messages[0].text, 60)?.to_string() } else { name };
    let mut chats = vec![Chat { source: "lmstudio", original_id: original_id.clone(), title, created_at, messages, branch: None }];
    for (i, r) in rows.iter().enumerate() {
        for (k, v) in items(r.get("versions")).iter().enumerate() {
            if k as f64 == selected(r) || chats.len() > MAX_BRANCHES {
                continue;
            }
            let Some(other) = lm_studio_version(Some(v)) else { continue };
            let mut messages: Vec<Message> = main[..i].iter().flatten().cloned().collect();
            let branch = Some((original_id.clone(), messages.len() + 1, original_id.clone()));
            messages.push(other);
            chats.push(Chat { original_id: format!("{original_id}#{i}.{k}"), messages, branch, ..chats[0].clone() });
        }
    }
    // Settings this chat had of its own, `{ key, value }` fields (the last of a name wins).
    let fields: HashMap<&str, Option<&Value>> = items(get(c.get("perChatPredictionConfig"), "fields")).iter().filter(|f| is_obj(Some(f))).map(|f| (str_of(f.get("key")), f.get("value"))).collect();
    let field = |key| fields.get(key).copied().flatten();
    let system = Some(str_of(c.get("systemPrompt"))).filter(|s| !s.is_empty()).unwrap_or_else(|| str_of(field("llm.prediction.systemPrompt")));
    let persona = match js::trim(system) {
        "" => None,
        system => {
            let top_p = field("llm.prediction.topPSampling");
            let top_p = match top_p {
                Some(v) if v.get("value").is_some() => v.get("value"),
                other => other,
            };
            let name = format!("LM Studio: {}", cut(&chats[0].title, 40)?);
            Some(Persona::new(name, system).temps(field("llm.prediction.temperature"), top_p))
        }
    };
    Ok((chats, persona))
}

/// A Gemini activity entry.
struct GeminiEntry {
    at: String,
    prompt: String,
    answer: String,
    chat: Option<String>,
    files: Vec<Value>,
}

/// `s.replace(/^Prompted\s+/, "")` when `s` starts with `Prompted` and white space.
fn prompted(s: &str) -> Option<&str> {
    s.strip_prefix("Prompted").filter(|r| r.starts_with(js::js_space)).map(|r| r.trim_start_matches(js::js_space))
}

/// `/\/app\/(?:c\/)?([A-Za-z0-9_-]{6,})/`.
fn app_id(url: &str) -> Option<&str> {
    let word = |s: &str| s.bytes().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')).count();
    url.match_indices("/app/").find_map(|(at, mark)| {
        let rest = &url[at + mark.len()..];
        [rest.strip_prefix("c/"), Some(rest)].into_iter().flatten().find_map(|id| Some(&id[..word(id)]).filter(|id| id.len() >= 6))
    })
}

fn gemini_entry(d: &Value, clock: Clock<'_>) -> Result<Option<GeminiEntry>, Refusal> {
    if !gemini_named(str_of(d.get("header"))) {
        return Ok(None);
    }
    let title = str_of(d.get("title"));
    let mut prompt = match title.strip_prefix("Prompted ") {
        Some(_) => js::trim(prompted(title).unwrap_or(title)).to_string(),
        None => String::new(),
    };
    let html: Vec<&str> = items(d.get("safeHtmlItem")).iter().map(|h| str_of(h.get("html"))).collect();
    let mut answer = html_to_text(&html.join("\n"));
    for x in items(d.get("details")) {
        let name = str_of(x.get("name"));
        if name.eq_ignore_ascii_case("request") && prompt.is_empty() {
            prompt = js::trim(str_of(x.get("value"))).to_string();
        }
        if name.eq_ignore_ascii_case("response") && answer.is_empty() {
            answer = html_to_text(str_of(x.get("value")));
        }
    }
    if prompt.is_empty() {
        return Ok(None);
    }
    let files = items(d.get("attachedFiles"))
        .iter()
        .map(|f| str_of(Some(f)))
        .filter(|name| !name.is_empty())
        .map(|name| object([("name", some_text(name)), ("ref", some_text(format!("gemini:{name}")))]))
        .collect();
    let chat = app_id(str_of(d.get("titleUrl"))).map(str::to_string);
    Ok(Some(GeminiEntry { at: iso(d.get("time"), clock)?, prompt, answer, chat, files }))
}

/// How Gemini prompts with no chat id are grouped.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Split {
    Day,
    Gap,
    One,
}

impl Split {
    fn name(self) -> &'static str {
        match self {
            Split::Day => "day",
            Split::Gap => "gap",
            Split::One => "one",
        }
    }
}

fn gemini_chats(mut entries: Vec<GeminiEntry>, split: Split, clock: Clock<'_>) -> Result<Vec<Chat>, Refusal> {
    entries.sort_by(|a, b| a.at.cmp(&b.at));
    let mut out: Vec<Chat> = Vec::new();
    let mut by_id: HashMap<String, usize> = HashMap::new();
    let mut current = None;
    let mut last = 0.0;
    for e in entries {
        let start = |original_id: String, title: String| Chat { source: "gemini", original_id, title, created_at: e.at.clone(), messages: Vec::new(), branch: None };
        let at = match &e.chat {
            Some(id) => match by_id.get(id) {
                Some(&at) => at,
                None => {
                    out.push(start(format!("c:{id}"), cut(&e.prompt, 60)?.to_string()));
                    by_id.insert(id.clone(), out.len() - 1);
                    out.len() - 1
                }
            },
            None => {
                let t = iso_ms(e.at.as_bytes()).ok_or_else(|| leave("a time"))?;
                let new = match split {
                    Split::One => false,
                    Split::Gap => t - last > 30.0 * 60_000.0,
                    Split::Day => clock.day(t) != clock.day(last),
                };
                if current.is_none() || new {
                    out.push(match split {
                        Split::Gap => start(e.at.clone(), cut(&e.prompt, 60)?.to_string()),
                        _ => start(format!("{}:{}", split.name(), e.at), format!("{} · {}", &e.at[..10], cut(&e.prompt, 46)?)),
                    });
                    current = Some(out.len() - 1);
                }
                last = t;
                current.unwrap_or(0)
            }
        };
        let answer = (!e.answer.is_empty()).then(|| Message { user: false, text: e.answer, at: Some(e.at.clone()), files: Vec::new() });
        out[at].messages.push(Message { user: true, text: e.prompt, at: Some(e.at), files: e.files });
        out[at].messages.extend(answer);
    }
    Ok(out)
}

/// `ExportReader`: reads an export one item at a time.
pub(super) struct ExportReader<'a> {
    on_chat: &'a mut dyn FnMut(Chat),
    split: Split,
    clock: Clock<'a>,
    source: Option<&'static str>,
    personas: Vec<Persona>,
    gemini: Vec<GeminiEntry>,
    instructions: Option<(f64, Persona)>,
}

impl<'a> ExportReader<'a> {
    pub(super) fn new(on_chat: &'a mut dyn FnMut(Chat), split: Split, clock: Clock<'a>) -> ExportReader<'a> {
        ExportReader { on_chat, split, clock, source: None, personas: Vec::new(), gemini: Vec::new(), instructions: None }
    }

    fn persona(&mut self, p: Option<Persona>) -> Result<(), Refusal> {
        let Some(p) = p else { return Ok(()) };
        let said = js::trim(&p.instructions);
        if !said.is_empty() && !self.personas.iter().any(|x| js::trim(&x.instructions) == said) {
            let (name, instructions) = (cut(&p.name, 60)?.to_string(), cut(&p.instructions, 20_000)?.to_string());
            self.personas.push(Persona { name, instructions, ..p });
        }
        Ok(())
    }

    fn take(&mut self, source: &'static str, chats: impl IntoIterator<Item = Chat>) {
        self.source.get_or_insert(source);
        chats.into_iter().for_each(&mut self.on_chat);
    }

    /// Reads one element of a list in the export, or a file's single object, as `JSON.parse` gave it.
    pub(super) fn item(&mut self, item: &Value, file_name: &str) -> Result<(), Refusal> {
        match detect(item) {
            Some("chatgpt") => {
                if let Some(found) = chatgpt_instructions(item) {
                    if self.instructions.as_ref().is_none_or(|(at, _)| found.0 > *at) {
                        self.instructions = Some(found);
                    }
                }
                let chats = chatgpt_chats(item, self.clock)?;
                self.take("chatgpt", chats);
            }
            Some("claude") => {
                let chat = claude_chat(item, self.clock)?;
                self.take("claude", chat);
            }
            Some("openwebui") => {
                let (chats, persona) = open_webui_chats(item, self.clock)?;
                self.persona(persona)?;
                self.take("openwebui", chats);
            }
            Some("lmstudio") => {
                let (chats, persona) = lm_studio_chats(item, file_name, self.clock)?;
                self.persona(persona)?;
                self.take("lmstudio", chats);
            }
            Some("gemini") => {
                self.source.get_or_insert("gemini");
                let entry = gemini_entry(item, self.clock)?;
                self.gemini.extend(entry);
            }
            Some("claude-projects") => {
                let said = js::trim(str_of(item.get("prompt_template")));
                if !said.is_empty() {
                    let name = Some(js::trim(str_of(item.get("name")))).filter(|n| !n.is_empty()).unwrap_or("Claude project");
                    self.persona(Some(Persona::new(name, said)))?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// Ends the reading: Gemini's chats come out, and ChatGPT's newest instructions join the personas.
    pub(super) fn end(&mut self) -> Result<(), Refusal> {
        let entries = std::mem::take(&mut self.gemini);
        if !entries.is_empty() {
            gemini_chats(entries, self.split, self.clock)?.into_iter().for_each(&mut self.on_chat);
        }
        let instructions = self.instructions.take().map(|(_, p)| p);
        self.persona(instructions)
    }
}

/// `JsonItemSplitter`: cuts a JSON text that comes in pieces into the elements of its top-level list, or its one object.
pub(super) struct Splitter {
    mode: Mode,
    depth: i64,
    in_string: bool,
    escaped: bool,
    collecting: bool,
    item: String,
    units: usize,
    max: usize,
    pub broken: usize,
}

#[derive(PartialEq, Clone, Copy)]
enum Mode {
    Unknown,
    List,
    Object,
    Done,
    Bad,
}

impl Splitter {
    pub(super) fn new(max: usize) -> Splitter {
        Splitter { mode: Mode::Unknown, depth: 0, in_string: false, escaped: false, collecting: false, item: String::new(), units: 0, max, broken: 0 }
    }

    pub(super) fn not_json(&self) -> bool {
        self.mode == Mode::Bad
    }

    fn begin(&mut self) {
        (self.collecting, self.depth, self.in_string, self.escaped, self.units) = (true, 1, false, false, 0);
        self.item.clear();
    }

    pub(super) fn push(&mut self, s: &str, on_item: &mut dyn FnMut(Value) -> Result<(), Refusal>) -> Result<(), Refusal> {
        if matches!(self.mode, Mode::Done | Mode::Bad) {
            return Ok(());
        }
        let mut start = 0;
        for (i, c) in s.char_indices() {
            if self.collecting {
                if self.in_string {
                    if self.escaped {
                        self.escaped = false;
                    } else if c == '\\' {
                        self.escaped = true;
                    } else if c == '"' {
                        self.in_string = false;
                    }
                    continue;
                }
                match c {
                    '"' => self.in_string = true,
                    '{' | '[' => self.depth += 1,
                    '}' | ']' => {
                        self.depth -= 1;
                        if self.depth == 0 {
                            self.item.push_str(&s[start..=i]);
                            self.collecting = false;
                            match parse_json(&std::mem::take(&mut self.item))? {
                                Some(item) => on_item(item)?,
                                None => self.broken += 1,
                            }
                            if self.mode == Mode::Object {
                                self.mode = Mode::Done;
                                return Ok(());
                            }
                        }
                    }
                    _ => {}
                }
                continue;
            }
            if self.mode == Mode::Unknown {
                match c {
                    '\u{feff}' | ' ' | '\t' | '\n' | '\r' => {}
                    '[' => self.mode = Mode::List,
                    '{' => {
                        self.mode = Mode::Object;
                        self.begin();
                        start = i;
                    }
                    _ => {
                        self.mode = Mode::Bad;
                        return Ok(());
                    }
                }
                continue;
            }
            // Between the list's elements.
            if c == ']' {
                self.mode = Mode::Done;
                return Ok(());
            }
            if matches!(c, '{' | '[') {
                self.begin();
                start = i;
            }
        }
        if self.collecting {
            let rest = &s[start..];
            self.units += js::len(rest);
            if self.units > self.max {
                self.broken += 1;
                self.item.clear();
                self.mode = Mode::Bad;
                return Ok(());
            }
            self.item.push_str(rest);
        }
        Ok(())
    }

    /// Ends the text: an element still open counts as broken.
    pub(super) fn end(&mut self) {
        if self.collecting {
            self.broken += 1;
        }
        self.collecting = false;
        self.item.clear();
    }
}

/// `GeminiHtmlCards`: Takeout's "My Activity" HTML read card by card, each as `MyActivity.json` would hold it.
pub(super) struct Cards<'a> {
    buf: String,
    from: usize,
    last: f64,
    max: usize,
    clock: Clock<'a>,
}

const CARD_MARK: &str = "<div class=\"outer-cell";

/// The first `class="<start>…<has>…">` of a card: the text after it.
fn after_class<'s>(card: &'s str, start: &'static str, has: &'static str) -> impl Iterator<Item = &'s str> {
    card.match_indices("class=\"").filter_map(move |(at, mark)| {
        let (value, rest) = card[at + mark.len()..].split_once('"')?;
        rest.strip_prefix('>').filter(|_| value.strip_prefix(start).is_some_and(|v| v.contains(has)))
    })
}

/// `cell.split(/<br\s*\/?>/i)`.
fn split_br(cell: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let (mut from, mut scan) = (0, 0);
    while let Some(found) = cell[scan..].find('<') {
        let at = scan + found;
        match br_end(&cell[at..], 1) {
            Some(len) => {
                parts.push(&cell[from..at]);
                from = at + len;
                scan = from;
            }
            None => scan = at + 1,
        }
    }
    parts.push(&cell[from..]);
    parts
}

impl<'a> Cards<'a> {
    pub(super) fn new(clock: Clock<'a>, max: usize) -> Cards<'a> {
        Cards { buf: String::new(), from: 1, last: clock.now, max, clock }
    }

    /// Where the next card starts, when its mark is whole.
    fn next(&self) -> Option<usize> {
        let b = self.buf.as_bytes();
        let mut at = self.from.max(1);
        loop {
            let found = at + b.get(at..)?.windows(CARD_MARK.len()).position(|w| w == CARD_MARK.as_bytes())?;
            // A mark at the very end may still go on in the next piece.
            match b.get(found + CARD_MARK.len()) {
                None => return None,
                Some(c) if c.is_ascii_alphanumeric() || *c == b'_' => at = found + 1,
                Some(_) => return Some(found),
            }
        }
    }

    pub(super) fn push(&mut self, text: &str, on: &mut dyn FnMut(Value) -> Result<(), Refusal>) -> Result<(), Refusal> {
        self.buf.push_str(text);
        while let Some(at) = self.next() {
            let rest = self.buf.split_off(at);
            let card = std::mem::replace(&mut self.buf, rest);
            self.card(&card, on)?;
            self.from = 1;
        }
        self.from = self.buf.len().saturating_sub(32).max(1);
        // A card past the limit is skipped: its text is dropped (the tail is kept, in case a mark starts in it).
        if self.buf.len() > self.max && js::len(&self.buf) > self.max {
            self.buf = js::tail(&self.buf, 32).to_string();
            self.from = 1;
        }
        Ok(())
    }

    pub(super) fn end(&mut self, on: &mut dyn FnMut(Value) -> Result<(), Refusal>) -> Result<(), Refusal> {
        let card = std::mem::take(&mut self.buf);
        self.from = 1;
        self.card(&card, on)
    }

    fn card(&mut self, card: &str, on: &mut dyn FnMut(Value) -> Result<(), Refusal>) -> Result<(), Refusal> {
        if !card.starts_with(CARD_MARK) {
            return Ok(());
        }
        let header = after_class(card, "", "mdl-typography--title").find_map(|rest| rest.split_once("</p>"));
        let header = html_to_text(header.map_or("", |(header, _)| header));
        if !gemini_named(&header) {
            return Ok(());
        }
        let body = || after_class(card, "content-cell", "mdl-typography--body-1");
        let cell = body()
            .find_map(|rest| {
                rest.match_indices("</div>").find(|(at, end)| rest[at + end.len()..].trim_start_matches(js::js_space).starts_with("<div class=\"content-cell")).map(|(at, _)| &rest[..at])
            })
            .or_else(|| body().next())
            .unwrap_or("");
        let parts = split_br(cell);
        let first = html_to_text(parts.first().copied().unwrap_or(""));
        let when = html_to_text(parts.get(1).copied().unwrap_or("")).replace(['\u{202f}', '\u{a0}'], " ");
        let answer = parts.get(2..).unwrap_or(&[]).join("<br>");
        let answer = js::trim(&answer);
        self.last = match parse_when(&when, self.clock)? {
            Some(t) if t != 0.0 => t,
            _ => self.last - 60_000.0,
        };
        // English exports say "Prompted …"; in another language the first line is kept when an answer follows it.
        let prompt = prompted(&first).unwrap_or(if answer.is_empty() { "" } else { &first });
        let prompt = js::trim(prompt);
        if prompt.is_empty() {
            return Ok(());
        }
        let html = (!answer.is_empty()).then(|| object([("html", some_text(answer))]));
        on(object([
            ("header", some_text(&header)),
            ("title", some_text(format!("Prompted {prompt}"))),
            ("time", some_text(to_iso(self.last)?)),
            ("safeHtmlItem", Some(Value::Arr(html.into_iter().collect()))),
        ]))
    }
}

/// `TextDecoder` over pieces: bad bytes become U+FFFD, and a character cut between two pieces waits for its rest.
#[derive(Default)]
struct Decoder {
    carry: Vec<u8>,
    started: bool,
}

impl Decoder {
    fn decode(&mut self, piece: &[u8], last: bool) -> String {
        self.carry.extend_from_slice(piece);
        let mut keep = self.carry.len();
        if !last {
            // The start of a character that is not all here yet, among the last three bytes.
            for back in 1..=3.min(self.carry.len()) {
                let tail = &self.carry[self.carry.len() - back..];
                if std::str::from_utf8(tail).is_err_and(|e| e.valid_up_to() == 0 && e.error_len().is_none()) {
                    keep = self.carry.len() - back;
                    break;
                }
            }
        }
        let mut out = String::from_utf8_lossy(&self.carry[..keep]).into_owned();
        self.carry.drain(..keep);
        if !self.started && !out.is_empty() {
            self.started = true;
            if out.starts_with('\u{feff}') {
                out.remove(0);
            }
        }
        out
    }
}

/// Why an upload or a preview failed.
#[derive(Debug, PartialEq)]
pub(super) enum Fail {
    /// The app's error: its status and message.
    App(u16, &'static str),
    /// The TypeScript answers.
    Leave(String),
}

impl From<Refusal> for Fail {
    fn from(r: Refusal) -> Fail {
        match r {
            Refusal::Bad(message) => Fail::App(400, message),
            Refusal::Leave(why) => Fail::Leave(why),
        }
    }
}

fn io(e: std::io::Error) -> Fail {
    Fail::Leave(e.to_string())
}

/// Reads until `buf` is full or the reader ends.
fn fill(from: &mut dyn Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut at = 0;
    while at < buf.len() {
        match from.read(&mut buf[at..]) {
            Ok(0) => break,
            Ok(n) => at += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(at)
}

/// `textSink`: the text of one export file, JSON as it streams or HTML card by card.
struct TextSink<'a> {
    decoder: Decoder,
    json: Splitter,
    cards: Option<Cards<'a>>,
    decided: bool,
    clock: Clock<'a>,
}

impl<'a> TextSink<'a> {
    fn new(clock: Clock<'a>) -> TextSink<'a> {
        TextSink { decoder: Decoder::default(), json: Splitter::new(MAX_ITEM_UNITS), cards: None, decided: false, clock }
    }

    /// Takes the next piece of the file; `last` with an empty piece ends the text.
    fn push(&mut self, piece: &[u8], last: bool, reader: &mut ExportReader<'_>, file_name: &str) -> Result<(), Fail> {
        let text = self.decoder.decode(piece, last);
        if !self.decided {
            let start = text.trim_start_matches('\u{feff}').trim_start_matches(js::js_space);
            if !start.is_empty() {
                self.decided = true;
                if start.starts_with('<') {
                    self.cards = Some(Cards::new(self.clock, MAX_CARD_UNITS));
                }
            }
        }
        if self.decided {
            let mut on = |item: Value| match &item {
                Value::Arr(all) => all.iter().try_for_each(|x| reader.item(x, file_name)),
                one => reader.item(one, file_name),
            };
            match &mut self.cards {
                Some(cards) => cards.push(&text, &mut on)?,
                None => self.json.push(&text, &mut on)?,
            }
        }
        Ok(())
    }

    /// The text did not start like JSON.
    fn not_json(&self) -> bool {
        self.cards.is_none() && self.json.not_json()
    }

    /// Ends the text and says how many elements could not be read.
    fn finish(mut self, reader: &mut ExportReader<'_>, file_name: &str) -> Result<usize, Fail> {
        match &mut self.cards {
            Some(cards) => {
                cards.end(&mut |item| reader.item(&item, file_name))?;
                Ok(0)
            }
            None => {
                self.json.end();
                Ok(self.json.broken)
            }
        }
    }
}

/// `scanImportFile` for reading the chats: a zip entry by entry, any other file as it streams. Returns the elements
/// that could not be read. `chunk` is the size of the pieces read.
pub(super) fn scan_file(path: &Path, reader: &mut ExportReader<'_>, chunk: usize) -> Result<usize, Fail> {
    let file_name = path.to_str().ok_or_else(|| leave("a path that is not text"))?;
    let mut file = fs::File::open(path).map_err(io)?;
    let mut buf = vec![0; chunk.max(4)];
    let mut n = fill(&mut file, &mut buf).map_err(io)?;
    if buf[..n].starts_with(b"PK\x03\x04") {
        return from_zip::scan_zip(path, reader, chunk);
    }
    let mut sink = TextSink::new(reader.clock);
    loop {
        sink.push(&buf[..n], n == 0, reader, file_name)?;
        if n == 0 || sink.not_json() {
            break;
        }
        n = fill(&mut file, &mut buf).map_err(io)?;
    }
    let broken = sink.finish(reader, file_name)?;
    reader.end()?;
    Ok(broken)
}

#[path = "../library_readers_zip.rs"]
mod from_zip;

/// The limits of an upload.
#[derive(Debug, Clone, Copy)]
pub(super) struct Limits {
    /// The biggest export accepted.
    pub upload: u64,
    /// The disk space left free while one is written.
    pub free: u64,
    /// How long one nobody imported is kept, in ms.
    pub keep_ms: f64,
}

impl Default for Limits {
    fn default() -> Limits {
        Limits { upload: 20 << 30, free: 2 << 30, keep_ms: 6.0 * 3_600_000.0 }
    }
}

struct Upload {
    token: String,
    path: PathBuf,
    file_name: String,
    at: f64,
    preview: Option<Value>,
}

/// `ImportSessions` without `commit`: the uploaded exports waiting to be previewed.
pub(super) struct Uploads {
    dir: PathBuf,
    limits: Limits,
    uploads: Vec<Upload>,
}

const GONE: Fail = Fail::App(404, "That upload is gone: choose the file again.");

/// `randomUUID()`.
fn token() -> Result<String, Fail> {
    let mut b = [0u8; 16];
    SystemRandom::new().fill(&mut b).map_err(|_| Fail::Leave("no random bytes".to_string()))?;
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let hex: String = b.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]))
}

/// `rm(path, { recursive: true, force: true })`: a link is removed, not followed.
fn remove(path: &Path) {
    let _ = match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(path),
        _ => fs::remove_file(path),
    };
}

impl Uploads {
    pub(super) fn new(dir: PathBuf, limits: Limits) -> Uploads {
        Uploads { dir, limits, uploads: Vec::new() }
    }

    /// Writes an upload to disk as it comes and returns its token. `free` answers the disk's free bytes.
    pub(super) fn receive(&mut self, body: &mut dyn Read, file_name: &str, now: f64, free: &dyn Fn(&Path) -> Option<u64>) -> Result<String, Fail> {
        fs::create_dir_all(&self.dir).map_err(io)?;
        self.sweep(now);
        let token = token()?;
        let path = self.dir.join(format!("{token}.upload"));
        let written = self.write(body, &path, free).and_then(|bytes| if bytes == 0 { Err(Fail::App(400, "The file is empty.")) } else { Ok(()) });
        if let Err(e) = written {
            remove(&path);
            return Err(e);
        }
        let name = base_name(file_name);
        let name = cut(&name, 200)?;
        let file_name = if name.is_empty() { "export" } else { name }.to_string();
        self.uploads.push(Upload { token: token.clone(), path, file_name, at: now, preview: None });
        Ok(token)
    }

    fn write(&self, body: &mut dyn Read, path: &Path, free: &dyn Fn(&Path) -> Option<u64>) -> Result<u64, Fail> {
        let mut out = fs::File::create(path).map_err(io)?;
        let mut buf = vec![0; 64 * 1024];
        let (mut bytes, mut checked) = (0u64, 0u64);
        loop {
            let n = fill(body, &mut buf).map_err(io)?;
            if n == 0 {
                return Ok(bytes);
            }
            bytes += n as u64;
            if bytes > self.limits.upload {
                return Err(Fail::App(413, "The file is too big (over 20 GB)."));
            }
            if bytes - checked > 64 << 20 {
                checked = bytes;
                if free(&self.dir).is_some_and(|f| f < self.limits.free) {
                    return Err(Fail::App(507, "The disk is almost full: free some space and try again."));
                }
            }
            out.write_all(&buf[..n]).map_err(io)?;
        }
    }

    fn sweep(&mut self, now: f64) {
        let old: Vec<String> = self.uploads.iter().filter(|u| now - u.at > self.limits.keep_ms).map(|u| u.token.clone()).collect();
        for token in old {
            self.discard(&token);
        }
        for entry in fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            let changed = fs::metadata(entry.path()).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
            if changed.is_some_and(|t| now - t.as_secs_f64() * 1000.0 > self.limits.keep_ms) {
                remove(&entry.path());
            }
        }
    }

    /// Reads an upload and lists what it holds (`ImportPreview`). `exists` says whether a chat with that id is here,
    /// `persona_have` whether a persona with those instructions is.
    pub(super) fn preview(&mut self, token: &str, split: Split, clock: Clock<'_>, exists: &dyn Fn(&str) -> bool, persona_have: &dyn Fn(&str) -> bool) -> Result<Value, Fail> {
        let upload = self.uploads.iter_mut().find(|u| u.token == token).filter(|u| u.path.exists()).ok_or(GONE)?;
        struct Row {
            key: String,
            title: String,
            created: String,
            updated: String,
            messages: usize,
            branches: u32,
            files: usize,
            have: bool,
        }
        let mut rows: Vec<Row> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        let mut failure = None;
        let mut on_chat = |c: Chat| {
            let key = c.branch.as_ref().map_or(&c.original_id, |(_, _, root)| root).clone();
            if let Some(&i) = at.get(&key) {
                rows[i].branches += u32::from(c.branch.is_some());
                return;
            }
            let title = match cut(&c.title, 120) {
                Ok(title) => title.to_string(),
                Err(e) => return failure = Some(e),
            };
            at.insert(key.clone(), rows.len());
            rows.push(Row {
                key,
                title,
                created: c.created_at.clone(),
                updated: c.messages.last().and_then(|m| m.at.clone()).unwrap_or_else(|| c.created_at.clone()),
                messages: c.messages.len(),
                branches: 0,
                files: c.messages.iter().map(|m| m.files.len()).sum(),
                have: exists(&imported_chat_id(c.source, &c.original_id)),
            });
        };
        let mut reader = ExportReader::new(&mut on_chat, split, clock);
        let broken = scan_file(&upload.path, &mut reader, CHUNK)?;
        let (source, personas) = (reader.source, std::mem::take(&mut reader.personas));
        if let Some(failure) = failure {
            return Err(failure.into());
        }
        if source.is_none() && personas.is_empty() {
            return Err(Fail::App(400, NOT_AN_EXPORT));
        }
        rows.sort_by(|a, b| b.updated.cmp(&a.updated));
        let from = rows.iter().map(|r| &r.created).filter(|t| !t.starts_with("1970")).min().cloned();
        let newest = rows.iter().map(|r| &r.created).filter(|t| !t.starts_with("1970")).max();
        let to = newest.map(|newest| rows.iter().map(|r| &r.updated).fold(newest, |m, u| m.max(u)).clone());
        let chats = rows
            .into_iter()
            .map(|r| {
                object([
                    ("key", some_text(r.key)),
                    ("title", some_text(r.title)),
                    ("createdAt", some_text(r.created)),
                    ("updatedAt", some_text(r.updated)),
                    ("messages", Some(Value::number(r.messages as f64))),
                    ("branches", Some(Value::number(f64::from(r.branches)))),
                    ("files", Some(Value::number(r.files as f64))),
                    ("have", Some(Value::Bool(r.have))),
                ])
            })
            .collect();
        let personas = personas
            .iter()
            .map(|p| match p.value() {
                Value::Obj(mut m) => {
                    m.push(("have".to_string(), Value::Bool(persona_have(&p.instructions))));
                    Value::Obj(m)
                }
                other => other,
            })
            .collect();
        let preview = object([
            ("token", some_text(token)),
            ("fileName", some_text(&upload.file_name)),
            ("source", some_text(source.unwrap_or("claude"))),
            ("chats", Some(Value::Arr(chats))),
            ("personas", Some(Value::Arr(personas))),
            ("from", from.map(Value::Str)),
            ("to", to.map(Value::Str)),
            ("broken", Some(Value::number(broken as f64))),
            ("geminiSplit", some_text(split.name())),
        ]);
        upload.preview = Some(preview.clone());
        Ok(preview)
    }

    /// The newest preview not yet imported.
    pub(super) fn pending(&self) -> Option<&Value> {
        let mut newest: Option<&Upload> = None;
        for u in self.uploads.iter().filter(|u| u.preview.is_some()) {
            if newest.is_none_or(|n| u.at > n.at) {
                newest = Some(u);
            }
        }
        newest.and_then(|u| u.preview.as_ref())
    }

    /// Deletes an upload without importing it. Only a token this holds names a path.
    pub(super) fn discard(&mut self, token: &str) {
        let Some(at) = self.uploads.iter().position(|u| u.token == token) else { return };
        let upload = self.uploads.remove(at);
        remove(&upload.path);
        remove(&self.dir.join(format!("{}-media", upload.token)));
    }
}

/// The text of a Jan message: a string, or OpenAI-style parts.
fn jan_text(content: Option<&Value>) -> String {
    if let Some(Value::Str(s)) = content {
        return s.clone();
    }
    let part = |p| match get(Some(p), "text") {
        Some(Value::Str(s)) => s.as_str(),
        text @ Some(Value::Obj(_)) => str_of(get(text, "value")),
        _ => "",
    };
    items(content).iter().map(part).filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n")
}

/// `readJanThreads`: Jan's chats from its `threads` folder. Only reads.
pub(super) fn jan_threads(dir: &Path, clock: Clock<'_>) -> Result<Vec<Chat>, Refusal> {
    let Ok(entries) = fs::read_dir(dir) else { return Ok(Vec::new()) };
    let mut names = Vec::new();
    for entry in entries {
        let Ok(entry) = entry else { return Ok(Vec::new()) };
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            names.push(entry.file_name().into_string().map_err(|_| leave("a name that is not text"))?);
        }
    }
    names.sort();
    let read = |path: PathBuf| fs::read(path).ok().map(|b| String::from_utf8_lossy(&b).into_owned());
    let mut out = Vec::new();
    for name in names {
        let thread = match read(dir.join(&name).join("thread.json")) {
            // The app catches a file it cannot read, not one that is no JSON.
            Some(text) => parse_json(&text)?.ok_or_else(|| leave("a thread file that is not JSON"))?,
            None => Value::Obj(Vec::new()),
        };
        let lines = read(dir.join(&name).join("messages.jsonl")).unwrap_or_default();
        let mut messages = Vec::new();
        for line in lines.split('\n') {
            let Some(m) = parse_json(line.strip_suffix('\r').unwrap_or(line))? else { continue };
            if m == Value::Null {
                return Err(leave("an empty message"));
            }
            let user = match m.get("role").and_then(Value::as_str) {
                Some("user") => true,
                Some("assistant") => false,
                _ => continue,
            };
            let text = js::trim(&jan_text(m.get("content"))).to_string();
            if text.is_empty() {
                continue;
            }
            let (at, created) = (m.get("created_at"), m.get("created"));
            let stamped = matches!(at, Some(Value::Num(_))) || matches!(created, Some(Value::Num(_)));
            let at = if stamped { Some(iso(nullish(at, created), clock)?) } else { None };
            messages.push(Message { user, text, at, files: Vec::new() });
        }
        if messages.is_empty() {
            continue;
        }
        if thread == Value::Null {
            return Err(leave("an empty thread"));
        }
        let now = Value::number(clock.now / 1000.0);
        let created = nullish(thread.get("created"), nullish(thread.get("created_at"), Some(&now)));
        let original_id = Some(str_of(thread.get("id"))).filter(|s| !s.is_empty()).unwrap_or(&name).to_string();
        let title = match str_of(thread.get("title")) {
            "" => cut(&messages[0].text, 60)?.to_string(),
            title => title.to_string(),
        };
        out.push(Chat { source: "jan", original_id, title, created_at: iso(created, clock)?, messages, branch: None });
    }
    Ok(out)
}

/// `toolLine`: one short line for a tool call. `input` is `None` where the block has none.
fn tool_line(name: &str, input: Option<&Value>) -> Result<String, Refusal> {
    let s = |key| match input {
        Some(Value::Null) => Err(leave("a tool call with an empty input")),
        input => Ok(str_of(get(input, key))),
    };
    let short = |t: &str| -> Result<String, Refusal> { Ok(if js::len(t) > 160 { format!("{}…", cut(t, 160)?) } else { t.to_string() }) };
    let or = |a, b| -> Result<&str, Refusal> { Some(s(a)?).filter(|x| !x.is_empty()).map_or_else(|| s(b), Ok) };
    Ok(match name {
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => format!("edited: {}", or("file_path", "notebook_path")?),
        "Read" => format!("read: {}", s("file_path")?),
        "Bash" => format!("ran: {}", short(&js::one_space(s("command")?))?),
        "Grep" | "Glob" => format!("searched: {}", short(s("pattern")?)?),
        "Task" => match Some(or("description", "subagent_type")?).filter(|x| !x.is_empty()).map_or_else(|| s("prompt"), Ok)? {
            "" => "delegated a subtask".to_string(),
            what => format!("delegated: {}", short(what)?),
        },
        "WebSearch" => format!("searched the web: {}", short(s("query")?)?),
        "WebFetch" => format!("read the page: {}", short(s("url")?)?),
        "TodoWrite" | "TaskCreate" | "TaskUpdate" => "updated the task list".to_string(),
        name => format!("used {name}"),
    })
}

/// The lines of a session file that are JSON objects or lists.
fn session_lines(text: &str) -> Result<Vec<Value>, Refusal> {
    let mut out = Vec::new();
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if !js::trim(line).is_empty() {
            out.extend(parse_json(line)?.filter(|v| matches!(v, Value::Obj(_) | Value::Arr(_))));
        }
    }
    Ok(out)
}

/// Whether the user's text is one of Claude Code's own wrappers.
fn wrapper(text: &str, tags: &[&str]) -> bool {
    text.trim_start_matches(js::js_space).strip_prefix('<').is_some_and(|rest| tags.iter().any(|t| rest.starts_with(t)))
}

/// `sessionToChat`: the newest branch of a session as a chat, tool calls as short lines.
pub(super) fn session_to_chat(lines: &[Value], file: &str, clock: Clock<'_>) -> Result<Option<Value>, Refusal> {
    // Ids by their JSON text, so a number and a string stay apart.
    let id = |v: Option<&Value>| v.filter(|v| truthy(Some(v))).map(Value::write);
    let by_id: HashMap<String, &Value> = lines.iter().filter_map(|l| Some((id(l.get("uuid"))?, l))).collect();
    let spoken = |l: &Value| matches!(l.get("type").and_then(Value::as_str), Some("user" | "assistant")) && !truthy(l.get("isSidechain")) && truthy(l.get("message"));
    let Some(last) = lines.iter().rfind(|l| spoken(l)) else { return Ok(None) };
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut at = Some(last);
    while let Some(line) = at {
        if let Some(uuid) = id(line.get("uuid")) {
            if !seen.insert(uuid) {
                break;
            }
        }
        chain.push(line);
        at = id(line.get("parentUuid")).and_then(|p| by_id.get(&p).copied());
    }
    chain.reverse();
    // Each message: from the user, its text, its time as the file has it.
    let mut messages: Vec<(bool, String, Option<&Value>)> = Vec::new();
    for l in chain.iter().filter(|l| spoken(l)) {
        let content = get(l.get("message"), "content");
        let user = l.get("type").and_then(Value::as_str) == Some("user");
        let at = l.get("timestamp").filter(|t| truthy(Some(t)));
        let mut add = |user: bool, text: &str| {
            let text = js::trim(text);
            if text.is_empty() {
                return;
            }
            match messages.last_mut() {
                Some((by, said, _)) if *by == user => {
                    said.push('\n');
                    said.push_str(text);
                }
                _ => messages.push((user, text.to_string(), at)),
            }
        };
        if let Some(Value::Str(text)) = content {
            if !(user && wrapper(text, &["command-", "local-command", "system-reminder"])) {
                add(user, text);
            }
            continue;
        }
        for block in items(content) {
            if *block == Value::Null {
                return Err(leave("an empty block"));
            }
            let text_of = |v: &'_ Value| v.as_str().map(str::to_string).ok_or_else(|| leave("a block that is not text"));
            match block.get("type").and_then(Value::as_str) {
                Some("text") if truthy(block.get("text")) => {
                    let text = block.get("text").map(text_of).transpose()?.unwrap_or_default();
                    if !(user && wrapper(&text, &["system-reminder", "command-"])) {
                        add(user, &text);
                    }
                }
                Some("tool_use") if truthy(block.get("name")) => {
                    let name = block.get("name").map(text_of).transpose()?.unwrap_or_default();
                    add(false, &format!("({})", tool_line(&name, block.get("input"))?));
                }
                Some("tool_result") if truthy(block.get("is_error")) => add(false, "(that step failed)"),
                _ => {}
            }
        }
    }
    if messages.is_empty() {
        return Ok(None);
    }
    let file = file.rsplit('/').next().unwrap_or(file);
    let session = strip_suffix_any_case(file, ".jsonl").unwrap_or(file);
    let cwd = lines.iter().rev().find_map(|l| l.get("cwd").and_then(Value::as_str));
    let named = lines.iter().rev().find_map(|l| {
        let title = match l.get("type").and_then(Value::as_str) {
            Some("ai-title") => nullish(l.get("aiTitle"), l.get("title")),
            Some("summary") => l.get("summary"),
            _ => None,
        };
        Some(js::trim(str_of(title))).filter(|t| !t.is_empty())
    });
    let title = match named {
        Some(title) => title.to_string(),
        None => {
            let first = messages.iter().find(|(user, ..)| *user).map_or("Claude Code session", |(_, text, _)| text);
            cut(&js::one_space(first), 80)?.to_string()
        }
    };
    let created = match nullish(chain.first().and_then(|l| l.get("timestamp")), None) {
        Some(t) => t.clone(),
        None => Value::text(to_iso(clock.now)?),
    };
    messages.push((true, "(This chat continues a Claude Code session. Tool steps are shown as short lines. Read the last steps, look at the project, and carry on where it stopped.)".to_string(), None));
    let messages = messages
        .into_iter()
        .map(|(user, text, at)| object([("role", some_text(if user { "user" } else { "assistant" })), ("text", Some(Value::Str(text))), ("at", at.cloned())]))
        .collect();
    Ok(Some(object([
        ("source", some_text("claude-code")),
        ("originalId", some_text(session)),
        ("title", some_text(title)),
        ("createdAt", Some(created)),
        ("messages", Some(Value::Arr(messages))),
        ("workspace", cwd.filter(|c| !c.is_empty()).map(Value::text)),
    ])))
}

/// `readClaudeSession`: one session under `<home>/.claude/projects`, read for import.
pub(super) fn claude_session(file: &str, home: &Path, clock: Clock<'_>) -> Result<Option<Value>, Refusal> {
    let path = Path::new(file);
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::CurDir | Component::ParentDir)) {
        return Err(leave("a path not written in full"));
    }
    let inside = path.strip_prefix(home.join(".claude").join("projects")).ok().and_then(Path::to_str);
    if !inside.is_some_and(|rel| !rel.is_empty() && !rel.starts_with("..")) || !file.ends_with(".jsonl") {
        return Err(Refusal::Bad("That is not a Claude Code session on this computer."));
    }
    let meta = fs::metadata(path).ok().filter(fs::Metadata::is_file).ok_or(Refusal::Bad("That session is gone."))?;
    if meta.len() > MAX_SESSION_BYTES {
        return Err(Refusal::Bad("That session is too big to import."));
    }
    let bytes = fs::read(path).map_err(|e| leave(e.to_string()))?;
    session_to_chat(&session_lines(&String::from_utf8_lossy(&bytes))?, file, clock)
}

#[cfg(test)]
#[path = "../library_readers_tests.rs"]
mod tests;
