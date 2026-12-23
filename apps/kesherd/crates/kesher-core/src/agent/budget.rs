//! Context budgeting for stored chat histories.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use super::api::{AgentMessage, Event, Role, ToolSpec};
use crate::json::Value;


/// The tool that reopens a pruned result by call ID.
pub const TOOL_OUTPUT_TOOL: &str = "tool_output";
/// Number of recent turns whose results are kept in full.
pub const KEEP_TURNS: usize = 2;
pub const PRUNED_MARK: &str = "[pruned output";
pub const SUPERSEDED_MARK: &str = "[read_file";
pub const OPEN_CHARS: usize = 20_000;

pub(super) fn chars(text: &str) -> usize {
    text.encode_utf16().count()
}

// A UTF-16 offset can bisect a surrogate pair. Rust strings represent that
// unpaired surrogate with the replacement character.
fn slice(text: &str, from: usize, len: usize) -> String {
    let units: Vec<_> = text.encode_utf16().collect();
    let start = from.min(units.len());
    let end = start.saturating_add(len).min(units.len());
    String::from_utf16_lossy(&units[start..end])
}

fn meaningful_lines(content: &str) -> impl DoubleEndedIterator<Item = &str> {
    content.split('\n').map(|line| line.trim_matches(js_space)).filter(|line| {
        line.chars()
            .any(|c| !matches!(c, '-' | '=' | '`' | '*' | '#') && !js_space(c))
    })
}

fn shorten(text: &str, limit: usize) -> String {
    if chars(text) > limit {
        format!("{}…", slice(text, 0, limit - 3))
    } else {
        text.to_owned()
    }
}

/// The first meaningful line, shortened for a pruned result.
pub fn summary_line(content: &str) -> String {
    shorten(meaningful_lines(content).next().unwrap_or_default(), 160)
}

/// A result summary that preserves the last meaningful line for its status.
pub fn status_summary(content: &str) -> String {
    let mut lines = meaningful_lines(content);
    let first = shorten(lines.next().unwrap_or_default(), 160);
    match lines.next_back() {
        Some(last) if last != first => format!("{first} … {}", shorten(last, 80)),
        _ => first,
    }
}

const MIN_PRUNE_CHARS: usize = 400;
pub(super) const PICTURE_CHARS: usize = 6000;
pub const PINNED_CHARS: usize = 24_000;
pub const DEFAULT_TOOL_CAP: usize = 24;
pub const MIN_EXTRA_TOOLS: usize = 6;

/// Whether a user message opens a turn, excluding notes inserted during runs.
pub fn is_turn_start(message: &AgentMessage) -> bool {
    message.role == Role::User
        && !["[KesherAI]", "(A plan from your teammate", "Your teammate ", "(The user undid"]
            .iter().any(|prefix| message.content.starts_with(prefix))
}

pub(super) fn tool_id(message: &AgentMessage) -> Option<&str> {
    message.tool_call_id.as_deref().filter(|id| message.role == Role::Tool && !id.is_empty())
}

pub(super) fn js_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' |
        '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn argument_text(value: Option<&Value>, fallback: &str) -> String {
    match value {
        None | Some(Value::Null) => fallback.to_owned(),
        Some(Value::Str(text)) => text.clone(),
        Some(Value::Arr(items)) => items.iter().map(|value| argument_text(Some(value), "")).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".to_owned(),
        Some(value) => value.write(),
    }
}

fn numbered_read(content: &str) -> bool {
    content.split(['\n', '\r', '\u{2028}', '\u{2029}']).any(|line| {
        let line = line.trim_start_matches(js_space);
        let tail = line.trim_start_matches(|c: char| c.is_ascii_digit());
        tail.len() < line.len() && tail.starts_with("  ")
    })
}

fn truncated_read(content: &str) -> bool {
    let Some((_, last)) = content.rsplit_once('\n') else { return false };
    let Some((count, offset)) = last.strip_prefix("… ")
        .and_then(|tail| tail.split_once(" more lines: read on with offset ")) else { return false };
    [count, offset].iter().all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// Reads covered by a newer successful read of the same normalized path and range.
pub fn superseded_reads(messages: &[AgentMessage]) -> HashMap<String, String> {
    let mut calls = HashMap::new();
    for call in messages.iter().flat_map(|message| message.tool_calls.iter().flatten()) {
        let Some(path) = call.arguments.get("path").and_then(Value::as_str) else { continue };
        if call.name != "read_file" {
            continue;
        }
        let path = path.replace('\\', "/");
        let path = path.strip_prefix("./").unwrap_or(&path).to_owned();
        let offset = call.arguments.get("offset");
        let limit = call.arguments.get("limit");
        let range = if offset.is_none() && limit.is_none() {
            String::new()
        } else {
            format!("{}:{}", argument_text(offset, "1"), argument_text(limit, ""))
        };
        calls.insert(call.id.as_str(), (path, range));
    }
    let mut stale = HashMap::new();
    let mut whole = HashSet::new();
    let mut ranges = HashSet::new();
    for message in messages.iter().rev() {
        let Some(id) = tool_id(message) else { continue };
        let Some((path, range)) = calls.get(id) else { continue };
        if whole.contains(path) || ranges.contains(&(path, range)) {
            stale.insert(id.to_owned(), path.clone());
        } else if numbered_read(&message.content) {
            ranges.insert((path, range));
            if range.is_empty() && !truncated_read(&message.content) {
                whole.insert(path);
            }
        }
    }
    stale
}

#[derive(Debug, Default)]
pub struct PruneOptions<'a> {
    pub keep_turns: Option<usize>,
    pub pinned: Option<&'a HashSet<String>>,
}

#[derive(Debug)]
pub struct Pruned {
    pub messages: Vec<AgentMessage>,
    pub pruned_chars: usize,
    pub ids: Vec<String>,
    pub superseded: usize,
}

/// Summarizes older results and stale reads in a copy of the history.
pub fn prune_tool_outputs(messages: &[AgentMessage], opts: PruneOptions<'_>) -> Pruned {
    let keep = opts.keep_turns.unwrap_or(KEEP_TURNS).max(1);
    let line = messages.iter().enumerate().rev()
        .filter(|(_, message)| is_turn_start(message)).nth(keep - 1).map_or(0, |(i, _)| i);
    let last_tool = messages.iter().rposition(|message| message.role == Role::Tool);
    let stale = superseded_reads(messages);
    let mut out = Pruned { messages: messages.to_vec(), pruned_chars: 0, ids: Vec::new(), superseded: 0 };
    let mut removed = 0;
    let mut added = 0;
    for (i, (source, message)) in messages.iter().zip(&mut out.messages).enumerate() {
        message.original = None;
        let Some(id) = tool_id(source) else { continue };
        if Some(i) == last_tool || opts.pinned.is_some_and(|pinned| pinned.contains(id)) {
            continue;
        }
        let length = chars(&source.content);
        let name = source.tool_name.as_deref().unwrap_or("tool");
        let mut pictures = 0;
        let content = if let Some(path) = stale.get(id) {
            let marker = format!("{SUPERSEDED_MARK} {path} superseded by a later read] (id \"{id}\")");
            if chars(&marker) >= length {
                continue;
            }
            out.superseded += 1;
            marker
        } else if i >= line {
            continue;
        } else if name == "list_files" {
            format!("[list_files dropped (id \"{id}\")]")
        } else {
            pictures = source.images.as_ref().map_or(0, Vec::len);
            if length < MIN_PRUNE_CHARS && pictures == 0 {
                continue;
            }
            let summary = if matches!(name, "run_command" | "check_code") {
                status_summary(&source.content)
            } else {
                summary_line(&source.content)
            };
            let picture_note = if pictures == 0 { String::new() } else { format!(", {pictures} picture(s)") };
            message.images = None;
            format!("{PRUNED_MARK} {id}] {name}: {summary} ({length} characters{picture_note}; open it again with {TOOL_OUTPUT_TOOL} id \"{id}\")")
        };
        removed += length + pictures * PICTURE_CHARS;
        added += chars(&content);
        out.ids.push(id.to_owned());
        message.content = content;
    }
    out.pruned_chars = removed.saturating_sub(added);
    out
}

/// Opens one page of a stored result at a UTF-16 offset.
pub fn open_tool_output(messages: &[AgentMessage], id: &str, from: usize) -> Result<String, String> {
    let text = &messages.iter().find(|m| m.role == Role::Tool && m.tool_call_id.as_deref() == Some(id))
        .ok_or_else(|| format!("No tool output with id {id}. Use the id from a \"{PRUNED_MARK} …]\" line."))?
        .content;
    let length = chars(text);
    let start = from.min(length);
    let end = start.saturating_add(OPEN_CHARS).min(length);
    let mut part = slice(text, start, end - start);
    if end < length {
        part.push_str(&format!("\n… [characters {start}-{end} of {length}; the rest: {TOOL_OUTPUT_TOOL} id \"{id}\" from {end}]"));
    }
    Ok(part)
}

/// Applies pin and unpin events in order.
pub fn pinned_outputs(events: &[Event]) -> HashSet<String> {
    let mut pinned = HashSet::new();
    for event in events.iter().filter(|event| event.kind() == "tool_pin") {
        let Some(id) = event.get("callId").and_then(Value::as_str).filter(|id| !id.is_empty()) else {
            continue;
        };
        if event.get("pinned") == Some(&Value::Bool(true)) {
            pinned.insert(id.to_owned());
        } else {
            pinned.remove(id);
        }
    }
    pinned
}

/// Collects pinned results for a summary, using the available room on the newest first.
pub fn pinned_before(messages: &[AgentMessage], pinned: &HashSet<String>, max_chars: usize) -> String {
    let mut parts = Vec::new();
    let mut room = max_chars;
    for message in messages.iter().rev() {
        if room == 0 {
            break;
        }
        let Some(id) = tool_id(message).filter(|id| pinned.contains(*id)) else { continue };
        let name = message.tool_name.as_deref().unwrap_or("tool");
        let text = format!("[{name} {id}]\n{}", slice(&message.content, 0, room));
        room = room.saturating_sub(chars(&text));
        parts.push(text);
    }
    if parts.is_empty() {
        return String::new();
    }
    parts.reverse();
    format!("Pinned tool results (the user pinned them; they stay in full):\n{}", parts.join("\n\n"))
}

#[derive(Debug)]
pub struct ToolCapOptions<'a> {
    pub core: &'a [String],
    pub rank: &'a HashMap<String, i64>,
    pub since: i64,
    pub cap: usize,
    pub keep_core: bool,
}

#[derive(Debug)]
pub struct CappedTools {
    pub keep: Vec<ToolSpec>,
    pub over: Vec<String>,
}

/// Ranks loaded tools for the cap and returns the kept tools in prompt order.
pub fn cap_tools(full: &[ToolSpec], opts: ToolCapOptions<'_>) -> CappedTools {
    let rank = |name: &str| opts.rank.get(name).copied().unwrap_or(-1);
    let core_index = |name: &str| opts.core.iter().position(|core| core == name);
    let core_count = full.iter().filter(|tool| core_index(&tool.name).is_some()).count();
    let (limit, mut candidates): (usize, Vec<_>) = if opts.keep_core {
        (opts.cap.saturating_sub(core_count).max(MIN_EXTRA_TOOLS),
            full.iter().filter(|tool| core_index(&tool.name).is_none()).collect())
    } else {
        (opts.cap.max(core_count).max(1), full.iter().collect())
    };
    candidates.sort_by_cached_key(|tool| {
        let rank = rank(&tool.name) as i128;
        let score = if opts.keep_core {
            rank
        } else if rank > opts.since as i128 {
            2_000_000_000 + rank
        } else if let Some(index) = core_index(&tool.name) {
            1_000_000_000 - index as i128
        } else {
            rank
        };
        Reverse(score)
    });
    let kept: HashSet<_> = candidates.into_iter().take(limit).map(|tool| tool.name.as_str()).collect();
    let mut out = CappedTools { keep: Vec::new(), over: Vec::new() };
    for tool in full {
        if kept.contains(tool.name.as_str()) || (opts.keep_core && core_index(&tool.name).is_some()) {
            out.keep.push(tool.clone());
        } else {
            out.over.push(tool.name.clone());
        }
    }
    out
}

