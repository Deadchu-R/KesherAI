//! Live agent activity for the hub, ported from `packages/core/src/agent-activity.ts` with `cleanAgentPath` and
//! `sameLabel` (library only, nothing calls it yet). Snapshots, events and states are JSON values, so their member
//! order is the TypeScript's. The clock and the two opt-ins are passed in; the caller keeps the timers ([`FLUSH_MS`],
//! [`AgentActivity::flush_delay`], [`BEAT_MS`]), sends the batches it gets back and does the stopping.

use crate::json::Value;
use crate::lead_inbox::truthy;
use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::{head, pattern, tail, trim};
use std::sync::LazyLock;

/// The heartbeat of a going run.
pub const BEAT_MS: f64 = 25_000.0;
/// The most events of one batch.
const BATCH_EVENTS: usize = 20;
/// The wait before a flush.
pub const FLUSH_MS: f64 = 2000.0;
const SLOW_FLUSH_MS: f64 = 10_000.0;
const STEP_GAP_MS: f64 = 1000.0;
const FILES_PER_BATCH: usize = 5;
const ENDED_KEEP: usize = 500;
/// The conversation id of a helper's yes/no ask answered through the hub.
pub const HELPER_ASKS: &str = "helper-asks";
/// The conversation id of an inbox run's tool approval answered through the hub.
pub const INBOX_APPROVALS: &str = "inbox-approvals";

/// What the owner allows now.
#[derive(Debug, Clone, Copy)]
pub struct OptIns {
    /// Activity is reported at all.
    pub enabled: bool,
    /// File names are reported.
    pub file_names: bool,
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn set(v: &mut Value, key: &str, value: Value) {
    crate::resume_board::set(v, key, value);
}

fn going(snap: &Value) -> bool {
    matches!(str_of(snap, "state"), Some("queued" | "running" | "waiting"))
}

/// A file path as an event may carry it: relative, forward slashes, no `..`, no drive or home prefix, at most 160.
pub fn clean_agent_path(p: &str) -> Option<String> {
    let mut s = trim(p).replace('\\', "/");
    let drive = s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && s.get(1..3) == Some(":/");
    if s.starts_with('/') || drive || s.starts_with('~') {
        let parts: Vec<&str> = s.split('/').filter(|x| !x.is_empty() && *x != "~").collect();
        s = parts[parts.len().saturating_sub(3)..].join("/");
    }
    if s.is_empty() || s.split('/').any(|x| x == "..") || s.chars().any(|c| c < ' ') {
        return None;
    }
    Some(tail(&s, 160).to_string())
}

fn same_label(a: &Value, b: &Value) -> bool {
    ["name", "note"].iter().all(|k| str_of(a, k).unwrap_or("") == str_of(b, k).unwrap_or(""))
}

struct Tracked {
    snap: Value,
    seq: u64,
    pending: Vec<Value>,
    last_step_at: f64,
    last_sent_at: f64,
    files: u64,
    file_names: Vec<String>,
    seen_files: Vec<String>,
    last_event_at: f64,
    can_stop: bool,
    relabelled: bool,
}

impl Tracked {
    fn new(snap: Value, at: f64) -> Self {
        Tracked { snap, seq: 0, pending: Vec::new(), last_step_at: 0.0, last_sent_at: 0.0, files: 0, file_names: Vec::new(), seen_files: Vec::new(), last_event_at: at, can_stop: false, relabelled: false }
    }

    fn add(&mut self, mut event: Vec<(&str, Value)>, t: f64) {
        self.last_event_at = t;
        self.seq += 1;
        event.push(("seq", Value::number(self.seq as f64)));
        event.push(("t", Value::number(t)));
        self.pending.push(object(event));
    }

    fn queued(&mut self, kind: &str) -> Option<&mut Value> {
        self.pending.iter_mut().rev().find(|e| str_of(e, "type") == Some(kind))
    }

    fn state_of(&self, file_names: bool) -> Value {
        let s = &self.snap;
        let mut out: Vec<(&str, Value)> = Vec::new();
        let copy = |out: &mut Vec<(&str, Value)>, key: &'static str| {
            if let Some(v) = s.get(key) {
                out.push((key, v.clone()));
            }
        };
        let kept = |out: &mut Vec<(&str, Value)>, key: &'static str| {
            if truthy(s.get(key)) {
                copy(out, key);
            }
        };
        let cut = |out: &mut Vec<(&str, Value)>, key: &'static str, max: usize| {
            if let Some(v) = str_of(s, key).filter(|v| !v.is_empty()) {
                out.push((key, Value::text(head(v, max))));
            }
        };
        copy(&mut out, "runId");
        out.push(("title", Value::text(head(str_of(s, "title").unwrap_or(""), 120))));
        copy(&mut out, "source");
        copy(&mut out, "state");
        kept(&mut out, "model");
        copy(&mut out, "step");
        kept(&mut out, "of");
        cut(&mut out, "label", 80);
        copy(&mut out, "startedAt");
        out.push(("lastEventAt", Value::number(self.last_event_at)));
        kept(&mut out, "endedAt");
        if let Some(tokens) = s.get("tokensIn") {
            out.push(("tokensIn", tokens.clone()));
            out.push(("tokensOut", s.get("tokensOut").filter(|v| **v != Value::Null).cloned().unwrap_or_else(|| Value::number(0.0))));
        }
        out.push(("files", Value::number(self.files as f64)));
        let names = if file_names { self.file_names.iter().map(|n| Value::text(n.clone())).collect() } else { Vec::new() };
        out.push(("fileNames", Value::Arr(names)));
        if str_of(s, "state") == Some("waiting") {
            kept(&mut out, "waiting");
        }
        kept(&mut out, "branch");
        kept(&mut out, "link");
        cut(&mut out, "name", 80);
        cut(&mut out, "note", 500);
        kept(&mut out, "labelAt");
        object(out)
    }
}

/// Watches the agents and makes the batches.
#[derive(Default)]
pub struct AgentActivity {
    runs: Vec<(String, Tracked)>,
    ended: Vec<String>,
    slow_until: f64,
}

fn batch(run_id: &str, state: Value, events: Vec<Value>) -> Value {
    object(vec![("runId", Value::text(run_id)), ("state", state), ("events", Value::Arr(events))])
}

impl AgentActivity {
    /// The hub refused for the rate: batches go every 10 seconds for the next 5 minutes.
    pub fn slow_down(&mut self, now: f64) {
        self.slow_until = now + 5.0 * 60_000.0;
    }

    /// How long the next flush waits.
    pub fn flush_delay(&self, now: f64) -> f64 {
        if now < self.slow_until { SLOW_FLUSH_MS } else { FLUSH_MS }
    }

    fn find(&self, run_id: &str) -> Option<usize> {
        self.runs.iter().position(|r| r.0 == run_id)
    }

    /// Whether a run id is one this activity reports.
    pub fn has(&self, run_id: &str) -> bool {
        self.find(run_id).is_some()
    }

    /// Stops a going run from the hub page; `stop` does it and answers whether it did.
    pub fn cancel(&self, run_id: &str, stop: &mut dyn FnMut(&str) -> Result<bool, String>) -> bool {
        match self.find(run_id).map(|at| &self.runs[at].1) {
            Some(r) if r.can_stop && going(&r.snap) => stop(run_id).unwrap_or(false),
            _ => false,
        }
    }

    fn remember(&mut self, run_id: &str) {
        if !self.ended.iter().any(|e| e == run_id) {
            self.ended.push(run_id.to_string());
        }
        if self.ended.len() > ENDED_KEEP {
            self.ended.remove(0);
        }
    }

    /// One run as it is now; the difference from what was seen becomes events.
    pub fn observe(&mut self, s: &Value, can_stop: bool, opt: OptIns, t: f64) {
        if !opt.enabled {
            self.runs.clear();
            return;
        }
        let run_id = str_of(s, "runId").unwrap_or("").to_string();
        let (at, before) = match self.find(&run_id) {
            Some(at) => (at, Some(self.runs[at].1.snap.clone())),
            None => {
                // A run that ended before it was seen is not reported.
                if self.ended.contains(&run_id) || !going(s) {
                    self.remember(&run_id);
                    return;
                }
                let mut r = Tracked::new(s.clone(), t);
                let mut event = vec![("type", Value::text("started")), ("title", Value::text(head(str_of(s, "title").unwrap_or(""), 120)))];
                if let Some(source) = s.get("source") {
                    event.push(("source", source.clone()));
                }
                if truthy(s.get("model")) {
                    event.extend(s.get("model").map(|m| ("model", m.clone())));
                }
                r.add(event, t);
                self.runs.push((run_id, r));
                (self.runs.len() - 1, None)
            }
        };
        let r = &mut self.runs[at].1;
        r.can_stop |= can_stop;
        if before.as_ref().is_some_and(|b| !same_label(b, s)) {
            r.relabelled = true;
        }
        r.snap = s.clone();
        let was = |key: &str| before.as_ref().and_then(|b| b.get(key));
        let step = num(s, "step").unwrap_or(f64::NAN);
        if step > was("step").and_then(Value::as_f64).unwrap_or(0.0) {
            let mut event = vec![("type", Value::text("step")), ("n", Value::number(step))];
            if truthy(s.get("of")) {
                event.extend(s.get("of").map(|v| ("of", v.clone())));
            }
            event.push(("label", Value::text(head(str_of(s, "label").unwrap_or(""), 80))));
            let soon = t - r.last_step_at < STEP_GAP_MS;
            match r.queued("step").filter(|_| soon) {
                Some(queued) => {
                    for (k, v) in event {
                        set(queued, k, v);
                    }
                    set(queued, "t", Value::number(t));
                }
                None => {
                    r.last_step_at = t;
                    r.add(event, t);
                }
            }
        }
        if s.get("tokensIn").is_some() && (s.get("tokensIn") != was("tokensIn") || s.get("tokensOut") != was("tokensOut")) {
            let or_zero = |k: &str| s.get(k).filter(|v| **v != Value::Null).cloned().unwrap_or_else(|| Value::number(0.0));
            let (tokens_in, tokens_out) = (or_zero("tokensIn"), or_zero("tokensOut"));
            match r.queued("usage") {
                Some(queued) => {
                    set(queued, "tokensIn", tokens_in);
                    set(queued, "tokensOut", tokens_out);
                }
                None => r.add(vec![("type", Value::text("usage")), ("tokensIn", tokens_in), ("tokensOut", tokens_out)], t),
            }
        }
        if let Some(Value::Arr(files)) = s.get("files") {
            for f in files {
                let Some(path) = str_of(f, "path").and_then(clean_agent_path) else { continue };
                let op = str_of(f, "op").unwrap_or("");
                let seen = format!("{op}:{path}");
                if r.seen_files.contains(&seen) {
                    continue;
                }
                r.seen_files.push(seen);
                r.files += 1;
                if !opt.file_names {
                    continue;
                }
                r.file_names.retain(|p| *p != path);
                r.file_names.push(path.clone());
                r.file_names.drain(..r.file_names.len().saturating_sub(5));
                if r.pending.iter().filter(|e| str_of(e, "type") == Some("file")).count() < FILES_PER_BATCH {
                    r.add(vec![("type", Value::text("file")), ("path", Value::text(path)), ("op", Value::text(op))], t);
                }
            }
        }
        let request = |snap: Option<&Value>| snap.and_then(|v| v.get("waiting")).and_then(|w| w.get("requestId")).cloned();
        if s.get("state") != was("state") || request(Some(s)) != request(before.as_ref()) {
            let event = match str_of(s, "state") {
                Some("waiting") => match s.get("waiting") {
                    Some(Value::Obj(members)) => {
                        let mut event = vec![("type", Value::text("waiting"))];
                        event.extend(members.iter().map(|(k, v)| (k.as_str(), v.clone())));
                        event
                    }
                    _ => return,
                },
                Some("done") => {
                    let mut event = vec![("type", Value::text("done"))];
                    event.extend(s.get("step").map(|v| ("steps", v.clone())));
                    for key in ["branch", "link"] {
                        if truthy(s.get(key)) {
                            event.extend(s.get(key).map(|v| (key, v.clone())));
                        }
                    }
                    event
                }
                Some("failed") => vec![("type", Value::text("failed")), ("reason", Value::text(head(str_of(s, "failReason").unwrap_or(""), 200)))],
                Some("cancelled") => vec![("type", Value::text("cancelled"))],
                _ => return,
            };
            r.add(event, t);
        }
    }

    /// The owner renamed a run: a going one is observed; an ended one is sent once now.
    pub fn relabel(&mut self, s: &Value, opt: OptIns, t: f64) -> Vec<Value> {
        if !opt.enabled {
            return Vec::new();
        }
        let run_id = str_of(s, "runId").unwrap_or("");
        if self.has(run_id) || going(s) {
            self.observe(s, false, opt, t);
            return Vec::new();
        }
        let last = ["endedAt", "startedAt"].iter().find_map(|k| num(s, k)).unwrap_or(t);
        let mut r = Tracked::new(s.clone(), last);
        r.files = match s.get("files") {
            Some(Value::Arr(f)) => f.len() as u64,
            _ => 0,
        };
        vec![batch(run_id, r.state_of(opt.file_names), Vec::new())]
    }

    /// One batch for every run with new events; an ended run is then forgotten.
    pub fn flush(&mut self, opt: OptIns, t: f64) -> Vec<Value> {
        let mut out = Vec::new();
        for (_, r) in &mut self.runs {
            if r.pending.is_empty() && !r.relabelled {
                continue;
            }
            r.relabelled = false;
            let state = r.state_of(opt.file_names);
            let events = r.pending.drain(..r.pending.len().min(BATCH_EVENTS)).collect();
            out.push(batch(str_of(&r.snap, "runId").unwrap_or(""), state, events));
            r.last_sent_at = t;
        }
        let done: Vec<String> = self.runs.iter().filter(|(_, r)| !going(&r.snap) && r.pending.is_empty()).map(|r| r.0.clone()).collect();
        for id in done {
            self.runs.retain(|r| r.0 != id);
            self.remember(&id);
        }
        out
    }

    /// Whether events are left over for another flush.
    pub fn has_pending(&self) -> bool {
        self.runs.iter().any(|r| !r.1.pending.is_empty())
    }

    /// The heartbeat: a batch without events for each going run that sent nothing for 25 seconds.
    pub fn beat(&mut self, opt: OptIns, t: f64) -> Vec<Value> {
        if !opt.enabled {
            return Vec::new();
        }
        let mut out = Vec::new();
        for (id, r) in &mut self.runs {
            if !going(&r.snap) || !r.pending.is_empty() || t - r.last_sent_at < BEAT_MS - 1000.0 {
                continue;
            }
            out.push(batch(id, r.state_of(opt.file_names), Vec::new()));
            r.last_sent_at = t;
        }
        out
    }
}

/// A step text's tool name: the label, never its argument.
fn tool_name(step: &str) -> &str {
    static NAME: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"\A[0-9A-Za-z_.-]{1,60}\z", false));
    let name = trim(step.split(':').next().unwrap_or(""));
    if NAME.is_match(name.as_bytes()).unwrap_or(false) { name } else { "step" }
}

fn waiting(reason: &str, request: Option<&Value>, conversation: Option<&Value>, summary: &str) -> Value {
    let mut out = vec![("reason", Value::text(reason))];
    out.extend(request.map(|v| ("requestId", v.clone())));
    out.extend(conversation.map(|v| ("conversationId", v.clone())));
    out.push(("summary", Value::text(summary)));
    object(out)
}

fn copy<'a>(out: &mut Vec<(&'a str, Value)>, from: &Value, key: &str, to: &'a str) {
    if let Some(v) = from.get(key) {
        out.push((to, v.clone()));
    }
}

/// A helper run's info as a snapshot.
pub fn helper_snapshot(r: &Value, inbox_asks: &str) -> Value {
    let steps: Vec<&str> = match r.get("steps") {
        Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    };
    let files: Vec<Value> = steps
        .iter()
        .filter_map(|s| {
            let op = match tool_name(s) {
                "read_file" => "read",
                "edit_file" => "edit",
                "write_file" => "create",
                "delete_file" => "delete",
                _ => return None,
            };
            let (_, path) = s.split_once(':').filter(|p| !p.0.is_empty())?;
            Some(object(vec![("path", Value::text(trim(path))), ("op", Value::text(op))]))
        })
        .collect();
    let run_state = str_of(r, "state").unwrap_or("");
    let state = match run_state {
        "waiting" => Some("queued"),
        "asking" => Some("waiting"),
        "running" => Some("running"),
        "done" => Some("done"),
        "failed" => Some("failed"),
        "stopped" => Some("cancelled"),
        _ => None,
    };
    let asks = Value::text(inbox_asks);
    let wait = (run_state == "asking").then(|| {
        if let Some(a) = r.get("approval").filter(|a| truthy(Some(a))) {
            let summary = format!("Approve {}?", str_of(a, "tool").unwrap_or("undefined"));
            waiting("approval", a.get("requestId"), a.get("chatId"), &summary)
        } else if let Some(a) = r.get("runAsk").filter(|a| truthy(Some(a))) {
            waiting("run-press", a.get("requestId"), Some(&asks), "Run this message in Antigravity?")
        } else {
            let helper = Value::text(HELPER_ASKS);
            waiting("ask", r.get("id"), Some(&helper), head(str_of(r, "waitReason").unwrap_or(""), 200))
        }
    });
    let mut out = Vec::new();
    copy(&mut out, r, "id", "runId");
    out.push(("source", Value::text(if str_of(r, "kind") == Some("external") { "antigravity" } else { "chat-helper" })));
    copy(&mut out, r, "title", "title");
    copy(&mut out, r, "model", "model");
    out.extend(state.map(|s| ("state", Value::text(s))));
    copy(&mut out, r, "step", "step");
    copy(&mut out, r, "maxSteps", "of");
    if let Some(last) = steps.last().filter(|s| !s.is_empty()) {
        out.push(("label", Value::text(tool_name(last))));
    }
    match r.get("startedAt").filter(|v| **v != Value::Null) {
        Some(v) => out.push(("startedAt", v.clone())),
        None => copy(&mut out, r, "queuedAt", "startedAt"),
    }
    if truthy(r.get("endedAt")) {
        copy(&mut out, r, "endedAt", "endedAt");
    }
    out.push(("files", Value::Arr(files)));
    out.extend(wait.map(|w| ("waiting", w)));
    if run_state == "failed" {
        let long = str_of(r, "error").is_some_and(|e| e.starts_with("Took longer"));
        out.push(("failReason", Value::text(if long { "Took too long" } else { "Failed" })));
    }
    for key in ["name", "note", "labelAt"] {
        if truthy(r.get(key)) {
            copy(&mut out, r, key, key);
        }
    }
    object(out)
}

/// The run id of an inbox task (letters, digits, `_`, `-`; at most 64).
pub fn inbox_run_id(task_id: &str) -> String {
    let clean: String = task_id
        .chars()
        .flat_map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { vec![c] } else { vec!['-'; c.len_utf16()] })
        .take(60)
        .collect();
    format!("in-{clean}")
}

/// An inbox task run as a snapshot; `None` when the inbox's runner does not run its executor.
pub fn inbox_snapshot(t: &Value, ask: Option<&Value>, inbox_asks: &str) -> Option<Value> {
    let run_by = str_of(t, "runBy").filter(|r| ["antigravity", "opencode", "ghostcli", "gemini-code", "claude", "codex"].contains(r))?;
    let status = str_of(t, "status").unwrap_or("");
    let state = match status {
        "waiting" => Some(if ask.is_some() { "waiting" } else { "queued" }),
        "queued" | "deferred-quota" | "waiting-batch" | "held" => Some("queued"),
        "running" => Some("running"),
        "needs-approval" => Some("waiting"),
        "done" | "partial" => Some("done"),
        "failed" => Some("failed"),
        "declined" | "skipped" => Some("cancelled"),
        _ => None,
    };
    let approvals = Value::text(INBOX_APPROVALS);
    let asks = Value::text(inbox_asks);
    let pending = t.get("pending").filter(|p| truthy(Some(p)));
    let wait = match (status, pending, ask) {
        ("needs-approval", Some(p), _) => Some(waiting("approval", p.get("requestId"), Some(&approvals), "Antigravity asks to do a step")),
        ("waiting", _, Some(a)) => Some(waiting("run-press", a.get("requestId"), Some(&asks), "Waiting for Run")),
        _ => None,
    };
    let decisions = match t.get("decisions") {
        Some(Value::Arr(a)) => Some(a),
        _ => None,
    };
    let last = decisions.and_then(|d| d.last()).and_then(|d| str_of(d, "what")).filter(|w| !w.is_empty());
    let id = str_of(t, "id").unwrap_or("");
    let mut out = vec![("runId", Value::text(inbox_run_id(id))), ("source", Value::text(if run_by == "antigravity" { "antigravity" } else { "inbox" }))];
    copy(&mut out, t, "title", "title");
    if truthy(t.get("modelUsed")) {
        copy(&mut out, t, "modelUsed", "model");
    }
    out.extend(state.map(|s| ("state", Value::text(s))));
    let steps = t.get("steps").filter(|v| **v != Value::Null).cloned();
    out.push(("step", steps.unwrap_or_else(|| Value::number(decisions.map_or(0, Vec::len) as f64))));
    match last {
        // `split(/\s+/)[0]`: a text that starts with a space gives an empty verb.
        Some(what) => out.push(("label", Value::text(head(what.split(kesher_base::js::js_space).next().unwrap_or(""), 20)))),
        None if status == "deferred-quota" => out.push(("label", Value::text("quota"))),
        None => {}
    }
    out.push(("startedAt", t.get("startedAt").filter(|v| **v != Value::Null).cloned().unwrap_or_else(|| Value::number(0.0))));
    if truthy(t.get("endedAt")) {
        copy(&mut out, t, "endedAt", "endedAt");
    }
    let files = match t.get("files") {
        Some(Value::Arr(a)) => a.iter().map(|f| {
            let mut file = Vec::new();
            copy(&mut file, f, "path", "path");
            file.push(("op", Value::text("edit")));
            object(file)
        }).collect(),
        _ => Vec::new(),
    };
    out.push(("files", Value::Arr(files)));
    out.extend(wait.map(|w| ("waiting", w)));
    if status == "done" || status == "partial" {
        copy(&mut out, t, "branch", "branch");
    }
    if status == "failed" {
        out.push(("failReason", Value::text("Failed")));
    }
    Some(object(out))
}
