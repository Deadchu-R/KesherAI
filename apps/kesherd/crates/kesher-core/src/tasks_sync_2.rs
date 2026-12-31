//! The task inbox and the user's Drive kept in step (R201): `scrubText`, `TasksSync`, `agentSyncId` and `agentBody`
//! of `packages/core/src/tasks-sync.ts` (change them together). Library only, nothing calls it. The Drive engine of
//! `@kesher/shared` is behind [`TaskDrive`]; the app (settings, Google, inbox, clock) is behind [`TasksHost`]. The
//! timers are deadlines the host asks about ([`TasksSync::next_due`], [`TasksSync::tick`]). `tests/tasks_sync_2.rs`
//! compares it with the TypeScript.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;

use crate::hash::sha256;
use crate::json::Value;
use crate::tasks_sync::{inbox_id_for, same_run, sync_id_for, TASKS_SYNC_EVERY_MS};
use crate::work_list_sync as work;
use kesher_base::date::iso;
use kesher_base::js;

const COMPACT_EVERY_MS: u64 = 6 * 3_600_000;
const COMPACT_DELETES: u32 = 400;
const MAX_BACKOFF_MS: u64 = 30 * 60_000;
const DEBOUNCE_MS: u64 = 5_000;
const KEEP_FINISHED_MS: u64 = 90 * 24 * 3_600_000;
const AGENTS_MAX: usize = 50;
const PING_PULL_DELAY_MS: u64 = 2_000;
const AGENT_WRITE_EVERY_MS: u64 = 5 * 60_000;

static WINDOWS_USER: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r#"{B}([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s\x{FEFF}"']+"#, true));
static UNIX_USER: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r#"(/(?:home|Users)/)[^/\s\x{FEFF}"']+"#, false));
static TOKEN: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r#"{B}(Bearer|token|access_token|refresh_token)([=: ]+)[^\s\x{FEFF}&"']{4,}"#, true));
static SCOPE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern("insufficient|scope|permission|forbidden", true));
static SIGNED_OUT: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern("invalid_grant|invalid_client|Not connected|unauthorized_client|sign-in failed: Unauthorized", true));

/// Replaces every match with the given capture groups followed by `tail`.
fn replaced(re: &RegexMatcher, text: &str, groups: &[usize], tail: &str) -> String {
    let mut out = Vec::new();
    let mut caps = re.new_captures().expect("matching in memory");
    re.replace_with_captures(text.as_bytes(), &mut caps, &mut out, |caps, dst| {
        for group in groups {
            if let Some(m) = caps.get(*group) {
                dst.extend_from_slice(&text.as_bytes()[m]);
            }
        }
        dst.extend_from_slice(tail.as_bytes());
        true
    })
    .expect("matching in memory");
    String::from_utf8_lossy(&out).into_owned()
}

/// Takes the home folder and user names out of a text.
pub fn scrub_text(text: &str, home: &str) -> String {
    let mut t = text.to_string();
    if js::len(home) > 3 {
        t = t.replace(home, "~").replace(&home.replace('\\', "/"), "~");
    }
    replaced(&UNIX_USER, &replaced(&WINDOWS_USER, &t, &[1], "~"), &[1], "~")
}

/// The Drive record id of an agent run.
pub fn agent_sync_id(run_id: &str) -> String {
    format!("a-{}", &sha256(run_id.as_bytes())[..20])
}

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn millis(v: &Value, key: &str) -> Option<u64> {
    v.get(key).and_then(Value::as_f64).filter(|n| *n > 0.0).map(|n| n as u64)
}

fn number(n: u64) -> Value {
    Value::Num(n.to_string())
}

fn put(v: &mut Value, key: &str, value: Value) {
    if let Value::Obj(m) = v {
        match m.iter_mut().find(|(k, _)| k == key) {
            Some(slot) => slot.1 = value,
            None => m.push((key.to_string(), value)),
        }
    }
}

fn delete(v: &mut Value, key: &str) {
    if let Value::Obj(m) = v {
        m.retain(|(k, _)| k != key);
    }
}

fn fields<'a>(v: &'a Value, key: &str) -> &'a [(String, Value)] {
    match v.get(key) {
        Some(Value::Obj(m)) => m,
        _ => &[],
    }
}

/// Adds `key` with the first `max` units of the scrubbed `value`, when there is a value.
fn scrubbed(out: &mut Vec<(&str, Value)>, key: &'static str, value: &str, max: usize, home: &str) {
    if !value.is_empty() {
        out.push((key, Value::text(js::head(&scrub_text(value, home), max))));
    }
}

fn times(out: &mut Vec<(&str, Value)>, from: &Value) {
    for key in ["startedAt", "endedAt"] {
        if let Some(ms) = millis(from, key) {
            out.push((key, Value::Str(iso(ms as f64))));
        }
    }
}

/// The `agent` record of a run's snapshot.
pub fn agent_body(run: &Value, summary: Option<&str>, home: &str) -> Value {
    let branch = Some(text(run, "branch")).filter(|b| !b.is_empty()).map(|b| format!("Branch {b}"));
    let result = summary.map(str::to_string).or_else(|| run.get("failReason").and_then(Value::as_str).map(str::to_string)).or(branch);
    let mut out = vec![("type", Value::text("agent")), ("title", Value::text(js::head(&scrub_text(text(run, "title"), home), 200)))];
    out.extend(["source", "state"].into_iter().filter_map(|k| run.get(k).map(|v| (k, v.clone()))));
    if !text(run, "model").is_empty() {
        out.push(("model", Value::text(js::head(text(run, "model"), 80))));
    }
    if let Some(step) = run.get("step").filter(|s| s.as_f64().is_some_and(|n| n != 0.0)) {
        out.push(("steps", step.clone()));
    }
    times(&mut out, run);
    scrubbed(&mut out, "summary", result.as_deref().unwrap_or(""), 500, home);
    scrubbed(&mut out, "name", text(run, "name"), 80, home);
    scrubbed(&mut out, "note", text(run, "note"), 500, home);
    object(out)
}

fn run_state(task: &Value) -> &'static str {
    match text(task, "status") {
        "waiting" if text(task, "runBy") == "antigravity" => "waiting-run",
        "running" | "needs-approval" => "running",
        "done" => "done",
        "partial" => "partial",
        "failed" => "failed",
        "declined" => "blocked",
        "skipped" => "cancelled",
        _ => "waiting",
    }
}

fn origin(from: &str) -> &'static str {
    match from {
        "claude" => "inbox-claude",
        "roee" => "inbox-roee",
        "self-work" => "self-work",
        "hub" => "page",
        _ => "phone",
    }
}

/// The first 22 characters of a text's SHA-256 in base64url.
fn hash(value: &Value) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let hex = sha256(value.write().as_bytes());
    let (mut out, mut bits, mut count) = (String::new(), 0u32, 0);
    for pair in hex.as_bytes().chunks(2) {
        let byte = u32::from_str_radix(std::str::from_utf8(pair).expect("hex"), 16).expect("hex");
        bits = (bits << 8 | byte) & 0xffff;
        count += 8;
        while count >= 6 {
            count -= 6;
            out.push(ALPHABET[(bits >> count & 63) as usize] as char);
        }
    }
    out.truncate(22);
    out
}

/// Why a Drive step failed.
#[derive(Debug, Clone, Default)]
pub struct DriveFail {
    /// The error's text (never the token).
    pub message: String,
    /// The HTTP status and reason, when Drive answered with one.
    pub drive: Option<(u16, String)>,
}

impl DriveFail {
    fn text(&self) -> String {
        js::head(&replaced(&TOKEN, &self.message, &[1, 2], "…"), 200).to_string()
    }

    fn needs_reconnect(&self) -> bool {
        let found = |re: &RegexMatcher, s: &str| re.is_match(s.as_bytes()).expect("matching in memory");
        match &self.drive {
            Some((status, reason)) => *status == 401 || (*status == 403 && found(&SCOPE, reason)),
            None => found(&SIGNED_OUT, &self.message),
        }
    }
}

/// The device's Drive sync engine (`DriveSync` of `@kesher/shared`).
pub trait TaskDrive {
    /// The records known here (`{head: {kind, id, writer, deleted}, body}`).
    fn records(&self) -> Vec<Value>;
    /// Reads what changed.
    ///
    /// # Errors
    /// Why Drive could not be read.
    fn pull(&mut self) -> Result<(), DriveFail>;
    /// Puts a record in the outbox; a null body tombstones it.
    ///
    /// # Errors
    /// Why it could not be written (it may be another computer's).
    fn write(&mut self, kind: &str, id: &str, body: &Value) -> Result<(), String>;
    /// Sends the outbox: how many went, and what stopped it.
    ///
    /// # Errors
    /// Why Drive could not be reached.
    fn flush(&mut self) -> Result<(u32, Option<DriveFail>), DriveFail>;
    /// Old revisions still to delete.
    fn compact_pending(&self) -> u64;
    /// Deletes at most `max` old revisions.
    ///
    /// # Errors
    /// Why Drive could not be reached.
    fn compact(&mut self, max: u32) -> Result<(), DriveFail>;
    /// The state to keep in the file (`DriveSyncState`).
    fn state(&self) -> Value;
}

/// The app, as the sync needs it.
pub trait TasksHost {
    /// The `tasksSync` settings: enabled, and whether the work list is shown.
    fn settings(&self) -> (bool, bool);
    /// Saves the switch.
    fn set_enabled(&self, on: bool);
    /// Saves the work list switch.
    fn set_work_list(&self, on: bool);
    /// Whether a Google account is connected.
    fn connected(&self) -> bool;
    /// Whether it gave the sync permission.
    fn may_sync(&self) -> bool;
    /// Opens the engine (the account key, then the sync) for this writer and kept state.
    ///
    /// # Errors
    /// Why it could not be opened.
    fn open(&self, writer: &str, state: Option<&Value>) -> Result<Box<dyn TaskDrive>, DriveFail>;
    /// The inbox's tasks (`InboxTaskView`).
    fn inbox(&self) -> Vec<Value>;
    /// Adds a task that came from Drive (`{id, title, goal, executor}`).
    ///
    /// # Errors
    /// Why it could not be added.
    fn take_from_drive(&self, task: Value) -> Result<(), String>;
    /// Claude's work list, parsed; `None` when it cannot be read now.
    fn work_list(&self) -> Option<Vec<work::Item>>;
    /// Now, ms.
    fn now(&self) -> u64;
    /// The home folder to take out of texts.
    fn home(&self) -> String;
    /// A new writer id (`pc-` and 9 random bytes in base64url).
    fn new_writer(&self) -> String;
    /// One log line.
    fn log(&self, line: &str);
    /// Something was written to Drive.
    fn wrote(&self);
}

struct Agent {
    run_id: String,
    snap: Value,
    summary: Option<String>,
    sent: Option<(u64, String)>,
}

fn going(run: &Value) -> bool {
    matches!(text(run, "state"), "queued" | "running" | "waiting")
}

/// The work list's view of the engine.
struct ListStore<'a>(&'a mut dyn TaskDrive);

impl work::Store for ListStore<'_> {
    fn records(&self) -> Vec<work::Head> {
        let head = |r: &Value| r.get("head").map(|h| work::Head { kind: text(h, "kind").into(), id: text(h, "id").into(), deleted: h.get("deleted") == Some(&Value::Bool(true)) });
        self.0.records().iter().filter_map(head).collect()
    }

    fn write(&mut self, rid: &str, body: Option<&work::Body>) -> Result<(), String> {
        let body = match body {
            Some(b) => Value::parse(&b.json()).ok_or("the item's text cannot be written")?,
            None => Value::Null,
        };
        self.0.write("task", rid, &body)
    }
}

/// Keeps the inbox and Drive in step.
pub struct TasksSync<H: TasksHost> {
    host: H,
    file: PathBuf,
    saved: Value,
    loaded: bool,
    drive: Option<Box<dyn TaskDrive>>,
    timer: Option<u64>,
    listening: bool,
    failures: u32,
    syncing: bool,
    agents: Vec<Agent>,
    wrote: bool,
    work_list_at: u64,
}

fn save(file: &Path, saved: &Value) {
    // A failed save is tried again with the next one.
    let _ = file.parent().map(std::fs::create_dir_all);
    let _ = crate::travel_watches::write_private(file, saved.write().as_bytes());
}

impl<H: TasksHost> TasksSync<H> {
    /// A sync that keeps its state in `file`.
    pub fn new(host: H, file: &Path) -> Self {
        TasksSync { host, file: file.to_path_buf(), saved: Value::Null, loaded: false, drive: None, timer: None, listening: false, failures: 0, syncing: false, agents: Vec::new(), wrote: false, work_list_at: 0 }
    }

    /// The app.
    pub fn host(&self) -> &H {
        &self.host
    }

    fn ready(&self) -> bool {
        self.host.settings().0 && self.host.connected() && self.host.may_sync()
    }

    fn load(&mut self) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        let raw = std::fs::read_to_string(&self.file).ok().and_then(|t| Value::parse(&t)).filter(|v| matches!(v, Value::Obj(_)));
        let mut saved = raw.unwrap_or_else(|| Value::Obj(Vec::new()));
        let writer = Some(text(&saved, "writer")).filter(|w| (1..=64).contains(&w.len()) && w.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')).map(str::to_string);
        put(&mut saved, "writer", Value::Str(writer.unwrap_or_else(|| self.host.new_writer())));
        for key in ["sent", "received"] {
            if !matches!(saved.get(key), Some(Value::Obj(_))) {
                put(&mut saved, key, Value::Obj(Vec::new()));
            }
        }
        self.saved = saved;
    }

    fn records(&self) -> Vec<Value> {
        self.drive.as_ref().map_or_else(|| fields(self.saved.get("sync").unwrap_or(&Value::Null), "records").iter().map(|(_, r)| r.clone()).collect(), |d| d.records())
    }

    /// What the settings page shows.
    pub fn status(&mut self) -> Value {
        self.load();
        let (enabled, work_list) = self.host.settings();
        let connected = self.host.connected();
        let (mut tasks, mut items) = (0, 0);
        for r in self.records() {
            let Some(head) = r.get("head") else { continue };
            if text(head, "kind") != "task" || head.get("deleted") == Some(&Value::Bool(true)) {
                continue;
            }
            if r.get("body").is_some_and(|b| text(b, "origin") == "work-list") {
                items += 1;
            } else {
                tasks += 1;
            }
        }
        let state = self.drive.as_ref().map(|d| d.state()).or_else(|| self.saved.get("sync").cloned());
        let pending = match state.as_ref().and_then(|s| s.get("outbox")) {
            Some(Value::Arr(a)) => a.len() as u64,
            _ => 0,
        };
        let kept = |key: &str| self.saved.get(key).cloned().unwrap_or(Value::Null);
        let reconnect = connected && (!self.host.may_sync() || self.saved.get("needsReconnect") == Some(&Value::Bool(true)));
        object(vec![
            ("enabled", Value::Bool(enabled)),
            ("workList", Value::Bool(work_list)),
            ("connected", Value::Bool(connected)),
            ("needsReconnect", Value::Bool(reconnect)),
            ("syncing", Value::Bool(self.syncing)),
            ("lastSync", kept("lastSync")),
            ("lastError", kept("lastError")),
            ("counts", object(vec![("tasks", number(tasks)), ("pending", number(pending)), ("received", number(fields(&self.saved, "received").len() as u64)), ("workList", number(items))])),
        ])
    }

    fn schedule(&mut self, ms: u64) {
        self.timer = Some(self.host.now() + ms);
    }

    /// Begins following the inbox; the host then calls [`TasksSync::inbox_changed`] on its changes.
    pub fn start(&mut self) {
        self.listening = true;
        self.schedule(DEBOUNCE_MS);
    }

    /// Stops the timer and the following.
    pub fn stop(&mut self) {
        self.listening = false;
        self.timer = None;
    }

    /// The inbox changed.
    pub fn inbox_changed(&mut self) {
        if self.listening {
            self.schedule(DEBOUNCE_MS);
        }
    }

    /// Another device wrote: read sooner.
    pub fn on_ping(&mut self) {
        let by = self.host.now() + PING_PULL_DELAY_MS;
        if self.ready() && self.listening && self.timer.is_none_or(|at| at > by) {
            self.timer = Some(by);
        }
    }

    /// When the next pass is due, ms.
    pub fn next_due(&self) -> Option<u64> {
        self.timer
    }

    /// Runs the pass when it is due, and sets the next one.
    pub fn tick(&mut self) {
        if self.timer.is_none_or(|at| at > self.host.now()) {
            return;
        }
        self.timer = None;
        self.sync_now();
        if self.timer.is_none() && self.listening {
            let wait = match self.failures {
                0 => TASKS_SYNC_EVERY_MS,
                n => MAX_BACKOFF_MS.min(TASKS_SYNC_EVERY_MS.saturating_mul(1 << (n - 1).min(20))),
            };
            self.schedule(wait);
        }
    }

    /// Follows an agent run.
    pub fn observe_agent(&mut self, run: &Value, summary: Option<&str>, relabel: bool) {
        if !self.ready() {
            self.agents.clear();
            return;
        }
        let run_id = text(run, "runId").to_string();
        let at = self.agents.iter().position(|a| a.run_id == run_id);
        match at {
            None if !going(run) && !relabel => return,
            Some(i) if !relabel => {
                let known = &self.agents[i];
                if summary.is_none_or(|s| known.summary.as_deref() == Some(s)) && same_run(&known.snap, run) {
                    return;
                }
            }
            _ => {}
        }
        let known = at.map(|i| self.agents.remove(i));
        let is_new = known.is_none();
        let (old, sent) = known.map_or((None, None), |a| (a.summary, a.sent));
        let summary = summary.filter(|s| !s.is_empty()).map(str::to_string).or(old);
        self.agents.push(Agent { run_id, snap: run.clone(), summary, sent });
        if self.agents.len() > AGENTS_MAX {
            self.agents.remove(0);
        }
        if is_new || !going(run) {
            self.schedule(DEBOUNCE_MS);
        }
    }

    /// Turns the sync on or off.
    pub fn set_enabled(&mut self, on: bool) -> Value {
        self.host.set_enabled(on);
        if on {
            self.sync_now();
        } else {
            self.drive = None;
        }
        self.status()
    }

    /// Shows or hides the work list.
    pub fn set_work_list(&mut self, on: bool) -> Value {
        self.host.set_work_list(on);
        self.work_list_at = 0;
        self.sync_now();
        self.status()
    }

    /// The inbox id of a task that came from Drive.
    pub fn inbox_id_of(&mut self, record_id: &str) -> Option<String> {
        self.load();
        fields(&self.saved, "received").iter().find(|(_, r)| r.as_str() == Some(record_id)).map(|(id, _)| id.clone())
    }

    /// One pass: read, take what was sent here, write the inbox, the agents and the work list, send.
    pub fn sync_now(&mut self) -> Value {
        self.syncing = true;
        let status = self.run_pass();
        self.syncing = false;
        status
    }

    fn run_pass(&mut self) -> Value {
        self.load();
        if !self.ready() {
            return self.status();
        }
        self.wrote = false;
        match self.pass() {
            Ok(()) => {
                put(&mut self.saved, "lastSync", Value::Str(iso(self.host.now() as f64)));
                delete(&mut self.saved, "lastError");
                delete(&mut self.saved, "needsReconnect");
                self.failures = 0;
                if self.wrote {
                    self.host.wrote();
                }
            }
            Err(e) => {
                self.failures += 1;
                let said = e.text();
                put(&mut self.saved, "lastError", Value::text(&said));
                if e.needs_reconnect() {
                    put(&mut self.saved, "needsReconnect", Value::Bool(true));
                }
                self.host.log(&format!("Tasks sync: {said}"));
            }
        }
        if let Some(state) = self.drive.as_ref().map(|d| d.state()) {
            put(&mut self.saved, "sync", state);
        }
        save(&self.file, &self.saved);
        self.status()
    }

    fn pass(&mut self) -> Result<(), DriveFail> {
        let mut drive = match self.drive.take() {
            Some(d) => d,
            None => self.host.open(text(&self.saved, "writer"), self.saved.get("sync"))?,
        };
        let done = self.steps(drive.as_mut());
        self.drive = Some(drive);
        done
    }

    fn steps(&mut self, drive: &mut dyn TaskDrive) -> Result<(), DriveFail> {
        drive.pull()?;
        self.receive(drive)?;
        self.send(drive)?;
        self.send_agents(drive);
        self.send_work_list(drive);
        let (sent, error) = drive.flush()?;
        if sent > 0 {
            self.wrote = true;
        }
        if let Some(error) = error {
            return Err(error);
        }
        let now = self.host.now();
        if drive.compact_pending() > 0 || now.saturating_sub(millis(&self.saved, "lastCompact").unwrap_or(0)) >= COMPACT_EVERY_MS {
            drive.compact(COMPACT_DELETES)?;
            put(&mut self.saved, "lastCompact", number(self.host.now()));
        }
        Ok(())
    }

    fn receive(&mut self, drive: &mut dyn TaskDrive) -> Result<(), DriveFail> {
        let records = drive.records();
        let head = |r: &Value, key: &str| r.get("head").map_or(String::new(), |h| text(h, key).to_string());
        let mut known: Vec<String> = fields(&self.saved, "received").iter().filter_map(|(_, r)| r.as_str().map(str::to_string)).collect();
        let writer = text(&self.saved, "writer").to_string();
        for r in &records {
            let id = head(r, "id");
            let deleted = r.get("head").is_some_and(|h| h.get("deleted") == Some(&Value::Bool(true)));
            if head(r, "kind") != "task" || deleted || head(r, "writer") == writer || known.contains(&id) {
                continue;
            }
            let Some(body) = r.get("body").filter(|b| matches!(text(b, "origin"), "phone" | "page")) else { continue };
            if !text(body, "target").is_empty() && text(body, "target") != writer {
                continue;
            }
            let run = records.iter().rev().find(|x| head(x, "kind") == "run" && head(x, "id") == id).and_then(|x| x.get("body"));
            if run.is_some_and(|b| matches!(text(b, "state"), "done" | "partial" | "failed" | "blocked" | "cancelled" | "running")) {
                continue;
            }
            let local = inbox_id_for(&id);
            let task = [("title", "title"), ("goal", "spec"), ("executor", "executor")].into_iter().filter_map(|(to, from)| body.get(from).map(|v| (to, v.clone())));
            let task = object(std::iter::once(("id", Value::text(&local))).chain(task).collect());
            self.host.take_from_drive(task).map_err(|message| DriveFail { message, drive: None })?;
            let mut received = self.saved.get("received").cloned().unwrap_or(Value::Obj(Vec::new()));
            put(&mut received, &local, Value::text(&id));
            put(&mut self.saved, "received", received);
            known.push(id);
        }
        Ok(())
    }

    fn send(&mut self, drive: &mut dyn TaskDrive) -> Result<(), DriveFail> {
        let now = self.host.now();
        let home = self.host.home();
        let list = self.host.inbox();
        let of_kind = |r: &Value| r.get("head").filter(|h| text(h, "kind") == "task").map(|h| text(h, "id").to_string());
        let known: Vec<String> = drive.records().iter().filter_map(of_kind).collect();
        let writer = text(&self.saved, "writer").to_string();
        let received = self.saved.get("received").cloned().unwrap_or(Value::Obj(Vec::new()));
        let mut sent = self.saved.get("sent").cloned().unwrap_or(Value::Obj(Vec::new()));
        let mut written = Vec::new();
        let mut failed = None;
        for t in &list {
            if millis(t, "endedAt").is_some_and(|at| now.saturating_sub(at) > KEEP_FINISHED_MS) {
                continue;
            }
            let local = text(t, "id").to_string();
            written.push(local.clone());
            let from_drive = received.get(&local).and_then(Value::as_str);
            let id = from_drive.map_or_else(|| sync_id_for(&local), str::to_string);
            if from_drive.is_none() && !known.contains(&id) {
                let cut = |key: &str, max: usize| Value::text(js::head(&scrub_text(text(t, key), &home), max));
                let mut task = vec![("type", Value::text("task")), ("title", cut("title", 200)), ("spec", cut("goal", 8000)), ("origin", Value::text(origin(text(t, "from"))))];
                task.extend(t.get("runBy").map(|v| ("executor", v.clone())));
                task.push(("target", Value::text(&writer)));
                task.push(("createdAt", Value::Str(iso(millis(t, "startedAt").unwrap_or(now) as f64))));
                task.extend(t.get("risk").map(|v| ("risk", v.clone())));
                if let Err(message) = drive.write("task", &id, &object(task)) {
                    failed = Some(DriveFail { message, drive: None });
                    break;
                }
                self.wrote = true;
            }
            let mut run = vec![("type", Value::text("run")), ("state", Value::text(run_state(t)))];
            scrubbed(&mut run, "status", text(t, "note"), 200, &home);
            scrubbed(&mut run, "result", text(t, "summary"), 4000, &home);
            if !text(t, "branch").is_empty() {
                run.push(("branch", Value::text(text(t, "branch"))));
            }
            if !text(t, "modelUsed").is_empty() {
                run.push(("model", Value::text(js::head(text(t, "modelUsed"), 80))));
            }
            times(&mut run, t);
            let run = object(run);
            let fp = hash(&run);
            if sent.get(&local).and_then(Value::as_str) == Some(&fp) {
                continue;
            }
            match drive.write("run", &id, &run) {
                Ok(()) => self.wrote = true,
                Err(e) => self.host.log(&format!("Tasks sync: a run was not written ({}).", js::head(&DriveFail { message: e, drive: None }.text(), 80))),
            }
            put(&mut sent, &local, Value::Str(fp));
        }
        if let Some(failed) = failed {
            put(&mut self.saved, "sent", sent);
            return Err(failed);
        }
        if let Value::Obj(m) = &mut sent {
            m.retain(|(id, _)| written.contains(id));
        }
        put(&mut self.saved, "sent", sent);
        // Forget what neither the inbox nor Drive holds.
        let in_inbox: Vec<&str> = list.iter().map(|t| text(t, "id")).collect();
        let live: Vec<String> = drive.records().iter().filter(|r| r.get("head").is_some_and(|h| h.get("deleted") != Some(&Value::Bool(true)))).filter_map(of_kind).collect();
        let mut received = received;
        if let Value::Obj(m) = &mut received {
            m.retain(|(id, rid)| in_inbox.contains(&id.as_str()) || rid.as_str().is_some_and(|r| live.iter().any(|l| l == r)));
        }
        put(&mut self.saved, "received", received);
        Ok(())
    }

    fn send_work_list(&mut self, drive: &mut dyn TaskDrive) {
        if !matches!(self.saved.get("workList"), Some(Value::Obj(_))) {
            put(&mut self.saved, "workList", Value::Obj(Vec::new()));
        }
        let mut sent: work::SentMap = fields(&self.saved, "workList")
            .iter()
            .map(|(id, s)| (id.clone(), work::Sent { rid: text(s, "rid").into(), fp: text(s, "fp").into(), created_at: text(s, "createdAt").into() }))
            .collect();
        let now = self.host.now();
        let items = if !self.host.settings().1 {
            if sent.is_empty() {
                return;
            }
            None
        } else {
            if self.work_list_at > 0 && now.saturating_sub(self.work_list_at) < work::EVERY_MS {
                return;
            }
            let Some(items) = self.host.work_list() else { return };
            self.work_list_at = now;
            Some(items)
        };
        let home = self.host.home();
        let scrub = |t: &str| scrub_text(t, &home);
        let mut log = |line: &str| self.host.log(line);
        let done = work::sync(&mut ListStore(drive), &mut sent, items.as_deref(), &mut work::Options { now: now as f64, scrub: &scrub, log: &mut log });
        let kept = |s: work::Sent| object(vec![("rid", Value::Str(s.rid)), ("fp", Value::Str(s.fp)), ("createdAt", Value::Str(s.created_at))]);
        put(&mut self.saved, "workList", Value::Obj(sent.into_iter().map(|(id, s)| (id, kept(s))).collect()));
        if done.written > 0 || done.removed > 0 {
            self.wrote = true;
        }
    }

    fn send_agents(&mut self, drive: &mut dyn TaskDrive) {
        let now = self.host.now();
        let home = self.host.home();
        for a in &mut self.agents {
            let body = agent_body(&a.snap, a.summary.as_deref(), &home);
            let fp = hash(&body);
            let due = a.sent.as_ref().is_none_or(|(at, last)| *last != fp && (!going(&a.snap) || now.saturating_sub(*at) >= AGENT_WRITE_EVERY_MS));
            if due {
                let mut record = body;
                put(&mut record, "updatedAt", Value::Str(iso(now as f64)));
                match drive.write("agent", &agent_sync_id(&a.run_id), &record) {
                    Ok(()) => self.wrote = true,
                    Err(e) => self.host.log(&format!("Tasks sync: an agent snapshot was not written ({}).", js::head(&DriveFail { message: e, drive: None }.text(), 80))),
                }
                a.sent = Some((now, fp));
            }
        }
        self.agents.retain(|a| going(&a.snap));
    }
}
