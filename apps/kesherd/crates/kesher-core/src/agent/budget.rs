//! What is left out of the copy sent to the model (budget.ts): old tool outputs as one summary line with their id,
//! reads a later read covers, and the pinned results. The stored conversation is never changed. Change both sides
//! together.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::api::{AgentMessage, Role};
use super::js::{found, head, len, pattern, trim};
use crate::json::Value;

/// The tool that opens a pruned tool output again by its id.
pub const TOOL_OUTPUT_TOOL: &str = "tool_output";
/// Tool results of this many recent turns are sent in full.
pub const KEEP_TURNS: usize = 2;
const MIN_PRUNE_CHARS: usize = 400;
/// The start of a pruned output's line.
pub const PRUNED_MARK: &str = "[pruned output";
/// The start of a superseded read's line.
pub const SUPERSEDED_MARK: &str = "[read_file";
/// The most characters one `tool_output` call returns.
pub const OPEN_CHARS: usize = 20_000;

/// Whether a message starts a turn: the person's own words, not one of KesherAI's notes inside a run.
pub fn is_turn_start(m: &AgentMessage) -> bool {
    const NOTES: [&str; 4] = ["[KesherAI]", "(A plan from your teammate", "Your teammate ", "(The user undid"];
    m.role == Role::User && !NOTES.iter().any(|p| m.content.starts_with(p))
}

/// `content.split(/\r?\n/)`, trimmed, without empty lines and lines of only rules and marks.
fn meaningful(content: &str) -> impl Iterator<Item = &str> {
    content.split('\n').map(trim).filter(|l| !l.is_empty() && !l.chars().all(|c| "-=`*#".contains(c) || super::js::js_space(c)))
}

fn cut(line: &str, at: usize, keep: usize) -> String {
    if len(line) > at {
        format!("{}…", head(line, keep))
    } else {
        line.to_string()
    }
}

/// The first meaningful line of an output, at most 160 characters.
pub fn summary_line(content: &str) -> String {
    cut(meaningful(content).next().unwrap_or_default(), 160, 157)
}

/// The first meaningful line and the last one (where the exit code is).
pub fn status_summary(content: &str) -> String {
    let lines: Vec<&str> = meaningful(content).collect();
    let first = summary_line(content);
    let last = lines.last().copied().unwrap_or_default();
    if last.is_empty() || last == first || lines.len() < 2 {
        return first;
    }
    format!("{first} … {}", cut(last, 80, 77))
}

/// `String(value)` for the values a read's range can hold.
fn js_string(value: Option<&Value>, missing: &str) -> String {
    match value {
        None | Some(Value::Null) => missing.to_string(),
        Some(Value::Str(s)) => s.clone(),
        Some(other) => other.write(),
    }
}

/// `/^\s*\d+ {2}/m`.
fn numbered(content: &str) -> bool {
    content.split(['\n', '\r', '\u{2028}', '\u{2029}']).any(|line| {
        let line = line.trim_start_matches(super::js::js_space);
        let digits = line.bytes().take_while(u8::is_ascii_digit).count();
        digits > 0 && line[digits..].starts_with("  ")
    })
}

/// The read_file results a later read of the same range makes stale: call id to path.
pub fn superseded_reads(messages: &[AgentMessage]) -> BTreeMap<String, String> {
    let mut calls: BTreeMap<&str, (String, String)> = BTreeMap::new();
    for c in messages.iter().filter_map(|m| m.tool_calls.as_ref()).flatten() {
        let Some(path) = c.arguments.get("path").and_then(Value::as_str).filter(|_| c.name == "read_file") else { continue };
        let path = path.replace('\\', "/");
        let path = path.strip_prefix("./").unwrap_or(&path).to_string();
        let (offset, limit) = (c.arguments.get("offset"), c.arguments.get("limit"));
        let range = if offset.is_none() && limit.is_none() { String::new() } else { format!("{}:{}", js_string(offset, "1"), js_string(limit, "")) };
        calls.insert(&c.id, (path, range));
    }
    static TAIL: OnceLock<RegexMatcher> = OnceLock::new();
    // Line breaks are swapped out first: the matcher reads line by line.
    let read_on = TAIL.get_or_init(|| pattern(r"\x{1}… [0-9]+ more lines: read on with offset [0-9]+$", false));
    let mut out = BTreeMap::new();
    let (mut whole, mut ranges) = (HashSet::new(), HashSet::new());
    for m in messages.iter().rev().filter(|m| m.role == Role::Tool) {
        let Some(id) = m.tool_call_id.as_deref() else { continue };
        let Some((path, range)) = calls.get(id) else { continue };
        if whole.contains(path) || ranges.contains(&(path, range)) {
            out.insert(id.to_string(), path.clone());
            continue;
        }
        // Only a read that returned numbered lines supersedes (not an error or a refusal).
        if !numbered(&m.content) {
            continue;
        }
        ranges.insert((path, range));
        if range.is_empty() && !found(read_on, &m.content.replace('\n', "\u{1}")) {
            whole.insert(path);
        }
    }
    out
}

/// What [`prune_tool_outputs`] sends instead of the conversation.
#[derive(Debug, Clone, Default)]
pub struct Pruned {
    /// The copy, same length and order.
    pub messages: Vec<AgentMessage>,
    /// Characters left out (a picture counts 6000).
    pub pruned_chars: usize,
    /// The call ids pruned.
    pub ids: Vec<String>,
    /// Of those, reads a later read made stale.
    pub superseded: usize,
}

/// Old tool results as summary lines and stale reads as marker lines; pinned and the latest result stay.
pub fn prune_tool_outputs(messages: &[AgentMessage], keep_turns: usize, pinned: &BTreeSet<String>) -> Pruned {
    let keep = keep_turns.max(1);
    let starts: Vec<usize> = (0..messages.len()).filter(|i| is_turn_start(&messages[*i])).collect();
    let line = if starts.len() >= keep { starts[starts.len() - keep] } else { 0 };
    let last_tool = messages.iter().rposition(|m| m.role == Role::Tool);
    let stale = superseded_reads(messages);
    let mut chars: i64 = 0;
    let mut out = Pruned::default();
    for (i, x) in messages.iter().enumerate() {
        let mut m = x.clone();
        // A distilled output's original is never sent to a model.
        m.original = None;
        let id = m.tool_call_id.clone().filter(|id| Some(i) != last_tool && m.role == Role::Tool && !pinned.contains(id));
        if let Some(id) = id {
            let tool = m.tool_name.clone();
            let size = len(&m.content);
            let pictures = m.images.as_ref().map_or(0, Vec::len);
            if let Some(path) = stale.get(&id) {
                let content = format!("{SUPERSEDED_MARK} {path} superseded by a later read] (id \"{id}\")");
                if len(&content) < size {
                    chars += (size - len(&content)) as i64;
                    out.superseded += 1;
                    out.ids.push(id);
                    m.content = content;
                }
            } else if i >= line {
            } else if tool.as_deref() == Some("list_files") {
                m.content = format!("[list_files dropped (id \"{id}\")]");
                chars += size as i64 - len(&m.content) as i64;
                out.ids.push(id);
            } else if size >= MIN_PRUNE_CHARS || pictures > 0 {
                let status = matches!(tool.as_deref(), Some("run_command" | "check_code"));
                let summary = if status { status_summary(&m.content) } else { summary_line(&m.content) };
                let shots = if pictures > 0 { format!(", {pictures} picture(s)") } else { String::new() };
                let content = format!("{PRUNED_MARK} {id}] {}: {summary} ({size} characters{shots}; open it again with {TOOL_OUTPUT_TOOL} id \"{id}\")", tool.as_deref().unwrap_or("tool"));
                chars += size as i64 - len(&content) as i64 + (pictures * 6000) as i64;
                out.ids.push(id);
                m.content = content;
                m.images = None;
            }
        }
        out.messages.push(m);
    }
    out.pruned_chars = chars.max(0) as usize;
    out
}

/// A stored tool output by its call id, for `tool_output`.
pub fn open_tool_output(messages: &[AgentMessage], id: &str, from: f64) -> Result<String, String> {
    let m = messages
        .iter()
        .find(|m| m.role == Role::Tool && m.tool_call_id.as_deref() == Some(id))
        .ok_or_else(|| format!("No tool output with id {id}. Use the id from a \"{PRUNED_MARK} …]\" line."))?;
    let total = len(&m.content);
    let start = if from.is_nan() { 0 } else { (from.floor().max(0.0) as usize).min(total) };
    let part = head(&m.content[head(&m.content, start).len()..], OPEN_CHARS);
    let end = start + len(part);
    Ok(if end < total { format!("{part}\n… [characters {start}-{end} of {total}; the rest: {TOOL_OUTPUT_TOOL} id \"{id}\" from {end}]") } else { part.to_string() })
}

/// The pinned results in the part a summary replaces, to go after the summary (the newest first to be kept).
pub fn pinned_before(messages: &[AgentMessage], pinned: &BTreeSet<String>, max_chars: usize) -> String {
    let mut parts = Vec::new();
    let mut room = max_chars as i64;
    for m in messages.iter().rev() {
        if room <= 0 {
            break;
        }
        let Some(id) = m.tool_call_id.as_ref().filter(|id| m.role == Role::Tool && pinned.contains(*id)) else { continue };
        let text = format!("[{} {id}]\n{}", m.tool_name.as_deref().unwrap_or("tool"), head(&m.content, room as usize));
        room -= len(&text) as i64;
        parts.push(text);
    }
    if parts.is_empty() {
        return String::new();
    }
    parts.reverse();
    format!("Pinned tool results (the user pinned them; they stay in full):\n{}", parts.join("\n\n"))
}
