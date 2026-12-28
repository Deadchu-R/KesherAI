//! `tool-diagnostics.ts` (which engines and tools are here) and `steps-tool.ts` (the task's step list). Nothing calls
//! it yet (TO1.2).

use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

use kesher_base::js;

use crate::agent_rules::js_space;
use crate::js_coerce;
use crate::json::Value;

/// How long one lookup may take before its row says it timed out.
pub const DETECT_TIMEOUT_MS: u64 = 20_000;
/// The most versions one row lists.
const MAX_VERSIONS: usize = 8;

/// The rows in the order the page shows them: id, kind, name.
pub const ROWS: [(&str, &str, &str); 5] = [
    ("unreal", "engine", "Unreal Engine"),
    ("unity", "engine", "Unity"),
    ("godot", "engine", "Godot"),
    ("ffmpeg", "tool", "FFmpeg"),
    ("git", "tool", "Git"),
];

/// The version after the word `version` on the first line of a tool's `--version` output.
pub fn parse_tool_version(out: &str) -> Option<String> {
    let first = out.split('\n').next().unwrap_or_default();
    let first = first.strip_suffix('\r').filter(|_| out.len() > first.len()).unwrap_or(first);
    let bytes = first.as_bytes();
    let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    for at in 0..bytes.len() {
        if !bytes.get(at..at + 7).is_some_and(|w| w.eq_ignore_ascii_case(b"version")) || (at > 0 && word(bytes[at - 1])) {
            continue;
        }
        let rest = &first[at + 7..];
        let value = rest.trim_start_matches(js_space);
        if value.len() == rest.len() || value.is_empty() {
            continue;
        }
        let end = value.find(js_space).unwrap_or(value.len());
        return Some(js::head(&value[..end], 60).to_string());
    }
    None
}

/// What one engine or tool row shows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiagnosticRow {
    /// `unreal`, `unity`, `godot`, `ffmpeg` or `git`.
    pub id: &'static str,
    /// `engine` or `tool`.
    pub kind: &'static str,
    /// Its display name.
    pub name: &'static str,
    /// Whether at least one copy was found.
    pub found: bool,
    /// The versions found, each once, at most 8.
    pub versions: Vec<String>,
    /// Why the lookup failed.
    pub error: Option<String>,
}

impl DiagnosticRow {
    /// The row as the page reads it.
    pub fn to_value(&self) -> Value {
        let mut members = vec![
            ("id".to_string(), Value::text(self.id)),
            ("kind".to_string(), Value::text(self.kind)),
            ("name".to_string(), Value::text(self.name)),
            ("found".to_string(), Value::Bool(self.found)),
            ("versions".to_string(), Value::Arr(self.versions.iter().map(Value::text).collect())),
        ];
        if let Some(e) = &self.error {
            members.push(("error".to_string(), Value::text(e)));
        }
        Value::Obj(members)
    }
}

/// One detector: the versions found (none: not here), or why it failed.
pub type Detector = Box<dyn FnOnce() -> Result<Vec<String>, String> + Send>;

/// Runs the detectors at once, in the order of [`ROWS`]; one that fails, panics or takes longer than `limit` gives a
/// row with `error`. A detector that is still running after the limit is left to end on its own.
pub fn collect_diagnostics(detectors: [Detector; 5], limit: Duration) -> Vec<DiagnosticRow> {
    let started = Instant::now();
    let waiting: Vec<_> = detectors
        .into_iter()
        .map(|detect| {
            let (send, receive) = channel();
            std::thread::spawn(move || drop(send.send(detect())));
            receive
        })
        .collect();
    ROWS.iter()
        .zip(waiting)
        .map(|(&(id, kind, name), receive)| {
            let answer = match receive.recv_timeout(limit.saturating_sub(started.elapsed())) {
                Ok(answer) => answer,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err("the lookup timed out".to_string()),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err("the lookup failed".to_string()),
            };
            match answer {
                Ok(all) => {
                    let mut versions: Vec<String> = Vec::new();
                    for v in all.iter().map(|v| js::trim(v)).filter(|v| !v.is_empty()) {
                        if versions.len() < MAX_VERSIONS && !versions.iter().any(|seen| seen == v) {
                            versions.push(v.to_string());
                        }
                    }
                    DiagnosticRow { id, kind, name, found: !all.is_empty(), versions, error: None }
                }
                Err(why) => DiagnosticRow { id, kind, name, found: false, versions: Vec::new(), error: Some(js::head(&why, 160).to_string()) },
            }
        })
        .collect()
}

/// What the model is told about the tool.
pub const STEPS_NOTE: &str = "For work with three stages or more, call set_steps first with the steps (short, in the user's language), and call it again whenever one is done or the plan changes: the user watches this list. Exactly one step is \"doing\" while you work; the last call marks every step \"done\". Do not use it for a quick answer or a single action.";

/// The `set_steps` tool: `risk` and `spec` as the TypeScript declares them.
pub const STEPS_TOOL: &str = r#"{"risk":"read","spec":{"name":"set_steps","description":"Show the user the steps of the task you are working on, and update them as you go. Send the whole list every time.","inputSchema":{"type":"object","properties":{"steps":{"type":"array","description":"Every step of the task, in order (at most 12).","items":{"type":"object","properties":{"text":{"type":"string","description":"The step, in a few words."},"status":{"type":"string","enum":["pending","doing","done"]}},"required":["text","status"]}}},"required":["steps"]}}}"#;

/// One step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskStep {
    /// The step, at most 140 units, on one line.
    pub text: String,
    /// `pending`, `doing` or `done`.
    pub status: &'static str,
}

/// Checks a list the model sent.
pub fn clean_steps(raw: Option<&Value>) -> Result<Vec<TaskStep>, String> {
    let list = match raw {
        Some(Value::Arr(list)) if !list.is_empty() => list,
        _ => return Err("set_steps needs \"steps\": a list of { text, status }.".to_string()),
    };
    if list.len() > 12 {
        return Err("At most 12 steps: merge the small ones.".to_string());
    }
    let mut steps = Vec::new();
    for step in list {
        let member = |key| step.get(key).filter(|v| **v != Value::Null).map(js_coerce::string);
        let text = member("text").unwrap_or_default();
        let text = js::one_space(js::trim(&text));
        let text = js::head(&text, 140).to_string();
        if text.is_empty() {
            return Err("Every step needs a text.".to_string());
        }
        let status = match member("status").as_deref() {
            Some("done" | "completed") => "done",
            Some("doing" | "in_progress") => "doing",
            _ => "pending",
        };
        steps.push(TaskStep { text, status });
    }
    if steps.iter().filter(|s| s.status == "doing").count() > 1 {
        return Err("Only one step can be \"doing\" at a time.".to_string());
    }
    Ok(steps)
}

/// What the tool answers the model for `input.steps`.
pub fn run_steps(input: &Value) -> Result<String, String> {
    let steps = clean_steps(input.get("steps"))?;
    let done = steps.iter().filter(|s| s.status == "done").count();
    let now = steps.iter().find(|s| s.status == "doing").map_or_else(String::new, |s| format!("; now: {}", s.text));
    Ok(format!("Steps shown to the user: {done}/{} done{now}.", steps.len()))
}
