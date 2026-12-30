//! The night self-check (packages/core/src/night-self-check.ts): between 23:00 and 08:00 KesherAI looks after its own
//! task inbox without a model: it starts the top waiting task on an idle Claude Code, moves tasks that are stuck or out
//! of quota (a security or private-data task only to Claude Code), runs a task that failed on a test approval once more,
//! restores tasks that vanished and keeps a short summary. A task is the inbox's JSON view. The host does every change.
//! Where the work list cannot be read as JavaScript reads it, the "Not in WORK_LIST" lines are left out.
//! Library only: the app still runs the check.

use std::collections::HashSet;
use std::path::PathBuf;

use kesher_base::js::{head, len, one_space};

use crate::engines::js::truthy;
use crate::json::Value;
use crate::local_time::{iso, local, Zone};
use crate::port::{category_from_title, category_rank, names_task_id, norm, work_list_titles};
use crate::tasks::task_file::{classify_category, is_category};

/// How often the host calls [`NightSelfCheck::tick`].
pub const INTERVAL_MS: u64 = 20 * 60_000;
const STUCK_AFTER_MS: f64 = 40.0 * 60_000.0;
const MAX_MOVES: usize = 5;
const REPORT_MS: f64 = 12.0 * 60.0 * 60_000.0;
const KEPT: usize = 200;
/// Where a blocked task may go, in order.
const ORDER: [&str; 7] = ["claude", "opencode", "gemini-code", "codex", "gemini", "local", "ghostcli"];

/// What the self-check needs from the inbox runner and the rest of KesherAI.
pub trait Host {
    /// The time now, ms since 1970.
    fn now_ms(&self) -> f64;
    /// The owner's switch.
    fn enabled(&self) -> bool;
    fn tasks(&mut self) -> Result<Vec<Value>, String>;
    /// The text of docs/WORK_LIST.md.
    fn work_list(&mut self) -> Option<String>;
    /// Whether Claude Code is on and has nothing of its own waiting or running.
    fn claude_idle(&mut self) -> Result<bool, String>;
    fn start_on_claude(&mut self, id: &str, why: &str) -> Result<(), String>;
    fn move_to(&mut self, id: &str, to: &str, why: &str) -> Result<(), String>;
    /// Whether the executor can take work now.
    fn provider_open(&mut self, id: &str, to: &str) -> bool;
    fn rerun(&mut self, id: &str) -> Result<(), String>;
    /// Puts a vanished task back; nothing when this computer cannot.
    fn restore(&mut self, task: &Value) -> Option<Result<(), String>>;
    /// Frees what is stuck as busy (a line per item); nothing when this computer cannot.
    fn release_busy(&mut self) -> Option<Result<Vec<String>, String>>;
    /// Whether the task is about security or holds private data.
    fn sensitive(&mut self, task: &Value) -> bool;
    /// Whether it is a research task; nothing to go by the task's `kind`.
    fn research(&mut self, task: &Value) -> Option<bool>;
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn fail_note(t: &Value) -> Option<&str> {
    t.get("lastFail").and_then(|f| f.get("note")).and_then(Value::as_str)
}

fn own_category(t: &Value) -> Option<&str> {
    Some(text(t, "category")).filter(|c| is_category(c))
}

/// `categoryOf`.
fn category_of(t: &Value) -> &str {
    let own = own_category(t);
    let manual = own.filter(|_| t.get("categoryManual").is_some_and(truthy));
    manual.or_else(|| category_from_title(text(t, "title"))).or(own).unwrap_or_else(|| classify_category(text(t, "title"), text(t, "source"), text(t, "goal")))
}

/// `inNightWindow`.
fn night(zone: &dyn Zone, ms: f64) -> bool {
    let hour = local(zone, ms).hour;
    !(8..23).contains(&hour)
}

/// Whether the task belongs to a work list item: the anchor in its goal or note, or the item's title in its own.
fn belongs(t: &Value, (anchor, title): &(String, String)) -> bool {
    let notes: Vec<&str> = [text(t, "goal"), text(t, "note")].into_iter().filter(|n| !n.is_empty()).collect();
    let title = norm(title);
    notes.join("\n").contains(anchor.as_str()) || (len(&title) >= 8 && norm(text(t, "title")).contains(&title))
}

fn last<T>(items: &[T], keep: usize) -> &[T] {
    &items[items.len().saturating_sub(keep)..]
}

/// The night self-check: its actions and one check.
pub struct NightSelfCheck<H: Host, Z: Zone> {
    host: H,
    zone: Z,
    /// The actions file; none keeps them in memory only.
    file: Option<PathBuf>,
    actions: Vec<Value>,
    loaded: bool,
    /// The tasks open at the last check, to see and restore the ones that vanished.
    seen: Vec<(String, Value)>,
    /// Tasks already run once more.
    reran: Vec<String>,
    /// What was already reported, so the summary does not repeat it.
    told: HashSet<String>,
}

impl<H: Host, Z: Zone> NightSelfCheck<H, Z> {
    pub fn new(host: H, zone: Z, file: Option<PathBuf>) -> Self {
        NightSelfCheck { host, zone, file, actions: Vec::new(), loaded: false, seen: Vec::new(), reran: Vec::new(), told: HashSet::new() }
    }

    /// Reads the actions file once.
    ///
    /// # Errors
    /// The file is not JSON, as the app fails then too.
    pub fn load(&mut self) -> Result<(), &'static str> {
        let Some(file) = self.file.as_ref().filter(|_| !self.loaded) else { return Ok(()) };
        // Only a file that is not there is empty: one that cannot be read is never written over.
        let saved = match std::fs::read(file) {
            Ok(b) => String::from_utf8_lossy(&b).into_owned(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => "{}".to_string(),
            Err(_) => return Err("the actions file cannot be read"),
        };
        let saved = Value::parse(&saved).filter(|v| *v != Value::Null).ok_or("the actions file cannot be read")?;
        if let Some(Value::Arr(actions)) = saved.get("actions") {
            let good: Vec<Value> = actions.iter().filter(|a| number(a, "at").is_some()).cloned().collect();
            self.actions = last(&good, KEPT).to_vec();
        }
        if let Some(Value::Arr(ids)) = saved.get("reran") {
            let good: Vec<&str> = ids.iter().filter_map(Value::as_str).collect();
            self.reran = Vec::new();
            for id in last(&good, KEPT) {
                if !self.reran.iter().any(|r| r == id) {
                    self.reran.push((*id).to_string());
                }
            }
        }
        self.loaded = true;
        Ok(())
    }

    fn save(&self) {
        let Some(file) = &self.file else { return };
        let reran = Value::Arr(self.reran.iter().map(|id| Value::text(id.as_str())).collect());
        let body = Value::Obj(vec![("actions".into(), Value::Arr(self.actions.clone())), ("reran".into(), reran)]);
        // The safe save: a flushed temporary file renamed over, so a power cut never leaves half a file.
        if let Some(lock) = kesher_base::owned::FileLock::take(file) {
            let _ = lock.replace(body.write().as_bytes());
        }
    }

    fn note(&mut self, kind: &str, line: &str, task: Option<&str>) {
        let mut action = vec![("at".to_string(), Value::number(self.host.now_ms())), ("kind".to_string(), Value::text(kind)), ("text".to_string(), Value::text(head(line, 240)))];
        if let Some(id) = task.filter(|id| !id.is_empty()) {
            action.push(("taskId".to_string(), Value::text(id)));
        }
        self.actions.push(Value::Obj(action));
        if self.actions.len() > KEPT {
            self.actions.remove(0);
        }
    }

    /// Records how a change went; true when it did.
    fn outcome(&mut self, kind: &str, id: &str, line: &str, result: Result<(), String>) -> bool {
        match result {
            Ok(()) => {
                self.note(kind, line, Some(id));
                true
            }
            Err(error) => {
                self.note("failed", &format!("{line}: {}", head(&error, 120)), Some(id));
                false
            }
        }
    }

    /// The first open provider for this task, by the rules.
    fn target(&mut self, t: &Value, claude_free: bool) -> Option<&'static str> {
        let (id, run_by) = (text(t, "id"), text(t, "runBy"));
        let sensitive = self.host.sensitive(t);
        let research = self.host.research(t).unwrap_or_else(|| text(t, "kind") == "research");
        for to in ORDER {
            if to == run_by {
                continue;
            }
            let open = if to == "claude" {
                claude_free
            } else {
                // The local models run at night only.
                let barred = sensitive || (to == "gemini" && !research) || (to == "local" && !night(&self.zone, self.host.now_ms()));
                !barred && self.host.provider_open(id, to)
            };
            if open {
                return Some(to);
            }
        }
        // Nothing else can run it: it goes to Claude Code's own line, never left on a provider that is off.
        (run_by != "claude" && self.host.provider_open(id, "claude")).then_some("claude")
    }

    /// One check: only inside the night window and when the owner left it on. Answers the actions of this check.
    ///
    /// # Errors
    /// See [`NightSelfCheck::load`].
    pub fn tick(&mut self) -> Result<Vec<Value>, &'static str> {
        let now = self.host.now_ms();
        if !night(&self.zone, now) || !self.host.enabled() {
            return Ok(Vec::new());
        }
        self.load()?;
        // `actions.slice(before)`: after the list is cut to the last 200 the start does not move with it.
        let before = self.actions.len();
        self.check(now);
        Ok(self.actions[before.min(self.actions.len())..].to_vec())
    }

    fn check(&mut self, now: f64) {
        let tasks = match self.host.tasks() {
            Ok(tasks) => tasks,
            Err(error) => {
                self.note("failed", &format!("could not read the inbox: {}", head(&error, 120)), None);
                self.save();
                return;
            }
        };
        // 1. Tasks that vanished from the inbox since the last check.
        let ids: HashSet<&str> = tasks.iter().map(|t| text(t, "id")).collect();
        let (kept, lost): (Vec<_>, Vec<_>) = std::mem::take(&mut self.seen).into_iter().partition(|(id, _)| ids.contains(id.as_str()));
        self.seen = kept;
        for (id, was) in lost {
            let gone = format!("{id} ({}) disappeared from the inbox", text(&was, "title"));
            match self.host.restore(&was) {
                Some(result) => {
                    self.outcome("restored", &id, &format!("{gone} and was put back"), result);
                }
                None => {
                    if self.told.insert(format!("lost:{id}")) {
                        self.note("needs-roee", &gone, Some(&id));
                    }
                }
            }
        }
        // 2. Agents stuck as busy.
        if let Some(freed) = self.host.release_busy() {
            for line in freed.unwrap_or_default().iter().take(5) {
                self.note("released", line, None);
            }
        }
        let mut moves = 0;
        let mut claude_free = self.host.claude_idle().unwrap_or(false);
        // 3. A task that failed on a test approval runs once more.
        for t in &tasks {
            let id = text(t, "id");
            if text(t, "status") != "failed" || self.reran.iter().any(|r| r == id) {
                continue;
            }
            let why = format!("{} {}", fail_note(t).unwrap_or(""), text(t, "note")).to_ascii_lowercase();
            if !["approv", "permission", "not allowed", "denied"].iter().any(|w| why.contains(w)) || !["test", "check"].iter().any(|w| why.contains(w)) {
                continue;
            }
            self.reran.push(id.to_string());
            let result = self.host.rerun(id);
            self.outcome("rerun", id, &format!("{id} failed on a test approval; ran again once"), result);
        }
        // 4. Stuck on Claude's own agent, or waiting on a provider out of quota or on Run.
        let mut ranked: Vec<&Value> = tasks.iter().collect();
        ranked.sort_by_key(|t| category_rank(category_of(t)));
        for t in ranked {
            if moves >= MAX_MOVES {
                break;
            }
            let (id, run_by, status) = (text(t, "id"), text(t, "runBy"), text(t, "status"));
            if run_by == "claude" || !["waiting", "deferred-quota"].contains(&status) {
                continue;
            }
            let aged = now - number(t, "addedAt").unwrap_or(now) > STUCK_AFTER_MS;
            let stuck = run_by == "opus" && aged;
            let quota = status == "deferred-quota" && number(t, "retryAt").unwrap_or(0.0) > now;
            let needs_run = status == "waiting" && run_by == "antigravity" && aged;
            if !stuck && !quota && !needs_run {
                continue;
            }
            if stuck {
                if !claude_free {
                    continue;
                }
                let result = self.host.start_on_claude(id, "night self-check: stuck on Claude's own agent");
                if self.outcome("moved", id, &format!("{id} was stuck on Claude's own agent; moved to Claude Code"), result) {
                    claude_free = false;
                    moves += 1;
                }
                continue;
            }
            let reason = if quota { "out of quota" } else { "needs Run" };
            let Some(to) = self.target(t, claude_free) else {
                if self.told.insert(format!("nowhere:{id}")) {
                    self.note("needs-roee", &format!("{id} ({}) waits on {run_by} ({reason}) and no provider can take it", text(t, "title")), Some(id));
                }
                continue;
            };
            let why = format!("night self-check: {run_by} {reason}");
            let line = format!("{id} waited on {run_by} ({reason}); moved to {to}");
            let done = if to == "claude" {
                let result = self.host.start_on_claude(id, &why);
                self.outcome("started", id, &line, result)
            } else {
                let result = self.host.move_to(id, to, &why);
                self.outcome("moved", id, &line, result)
            };
            if done {
                moves += 1;
                if to == "claude" {
                    claude_free = false;
                }
            }
        }
        // 5. Claude Code is idle while tasks wait: the top one by category starts.
        if claude_free {
            let added = |t: &Value| number(t, "addedAt").unwrap_or(0.0);
            let top = tasks
                .iter()
                .filter(|t| text(t, "runBy") != "claude" && text(t, "status") == "waiting")
                .min_by(|a, b| category_rank(category_of(a)).cmp(&category_rank(category_of(b))).then(added(a).total_cmp(&added(b))));
            if let Some(top) = top {
                let id = text(top, "id");
                let line = format!("Claude Code was idle; started {id} ({}, category {})", text(top, "title"), category_of(top));
                let result = self.host.start_on_claude(id, "night self-check: Claude Code idle");
                self.outcome("started", id, &line, result);
            }
        }
        self.seen = Vec::new();
        for t in tasks.iter().filter(|t| !["done", "declined", "skipped"].contains(&text(t, "status"))) {
            let id = text(t, "id");
            match self.seen.iter_mut().find(|(seen, _)| seen == id) {
                Some(entry) => entry.1 = t.clone(),
                None => self.seen.push((id.to_string(), t.clone())),
            }
        }
        self.save();
    }

    /// The recorded actions.
    pub fn list(&self) -> &[Value] {
        &self.actions
    }

    /// The short night summary for the connector.
    ///
    /// # Errors
    /// See [`NightSelfCheck::load`].
    pub fn report(&mut self) -> Result<String, &'static str> {
        self.load()?;
        let from = self.host.now_ms() - REPORT_MS;
        let on = if self.host.enabled() { "on" } else { "OFF (Settings › Task inbox)" };
        let header = format!("Night self-check (every 20 min, 23:00-08:00): {on}.");
        let kept = self.kept_failures(from);
        let mut order = self.out_of_order();
        order.extend(self.not_in_work_list());
        let mine: Vec<&Value> = self.actions.iter().filter(|a| number(a, "at").is_some_and(|at| at >= from)).collect();
        if mine.is_empty() && kept.is_empty() && order.is_empty() {
            return Ok(format!("{header}\nNothing to report in the last 12 hours."));
        }
        let kinds = [("started", "Started"), ("moved", "Moved"), ("rerun", "Re-run"), ("restored", "Restored"), ("released", "Released"), ("failed", "Failed"), ("needs-roee", "Needs Roee")];
        let mut lines = vec![header];
        for (kind, label) in kinds {
            let rows: Vec<&&Value> = mine.iter().filter(|a| text(a, "kind") == kind).collect();
            if rows.is_empty() {
                continue;
            }
            lines.push(format!("{label} ({}):", rows.len()));
            for a in last(&rows, 8) {
                let when = iso(number(a, "at").unwrap_or(0.0));
                lines.push(format!("- {} {}", when.get(11..16).unwrap_or(""), text(a, "text")));
            }
        }
        lines.extend(kept);
        lines.extend(order);
        Ok(lines.join("\n"))
    }

    /// Open tasks with no category, and running ones whose category comes after one that still has a waiting task.
    fn out_of_order(&mut self) -> Vec<String> {
        let Ok(tasks) = self.host.tasks() else { return Vec::new() };
        let open = ["waiting", "queued", "running", "needs-approval", "deferred-quota", "waiting-batch"];
        let tasks: Vec<(&Value, Option<&str>)> = tasks
            .iter()
            .filter(|t| open.contains(&text(t, "status")))
            .map(|t| (t, own_category(t).or_else(|| category_from_title(text(t, "title")))))
            .collect();
        let first = tasks
            .iter()
            .filter(|(t, _)| ["queued", "waiting", "pending", "todo", "inbox"].contains(&text(t, "status")))
            .filter_map(|(_, c)| *c)
            .min_by_key(|c| category_rank(c));
        let mut ids: Vec<String> = Vec::new();
        if let Some(first) = first {
            for (t, c) in &tasks {
                if let Some(c) = c.filter(|c| text(t, "status") == "running" && category_rank(c) > category_rank(first)) {
                    ids.push(format!("{} (running {c}, {first} waits)", text(t, "id")));
                }
            }
        }
        ids.extend(tasks.iter().filter(|(_, c)| c.is_none()).map(|(t, _)| format!("{} (no category)", text(t, "id"))));
        if ids.is_empty() {
            return Vec::new();
        }
        let header = format!("Out of order / no category ({}):", ids.len());
        std::iter::once(header).chain(ids.iter().take(10).map(|x| format!("- {x}"))).collect()
    }

    /// Open, failed and partial tasks that no work list item points to.
    fn not_in_work_list(&mut self) -> Vec<String> {
        let Some(list) = self.host.work_list().filter(|l| !l.is_empty()) else { return Vec::new() };
        let Ok(tasks) = self.host.tasks() else { return Vec::new() };
        let Some(items) = work_list_titles(&list).filter(|items| !items.is_empty()) else { return Vec::new() };
        let rows: Vec<&Value> = tasks
            .iter()
            .filter(|t| !["done", "skipped", "declined"].contains(&text(t, "status")))
            .filter(|t| !items.iter().any(|item| belongs(t, item)) && !names_task_id(&list, text(t, "id")))
            .collect();
        if rows.is_empty() {
            return Vec::new();
        }
        let header = format!("Not in WORK_LIST ({}):", rows.len());
        std::iter::once(header).chain(last(&rows, 10).iter().map(|t| format!("- {} {}", text(t, "id"), head(text(t, "title"), 60)))).collect()
    }

    /// The tasks that ended failed or partial since `from` and are still on the board, with the reason.
    fn kept_failures(&mut self, from: f64) -> Vec<String> {
        let Ok(tasks) = self.host.tasks() else { return Vec::new() };
        let rows: Vec<&Value> = tasks
            .iter()
            .filter(|t| ["failed", "partial"].contains(&text(t, "status")) && number(t, "endedAt").or_else(|| number(t, "addedAt")).unwrap_or(0.0) >= from)
            .collect();
        if rows.is_empty() {
            return Vec::new();
        }
        let header = format!("Failed or partial, kept on the board ({}):", rows.len());
        let line = |t: &&Value| {
            let why = one_space(t.get("note").and_then(Value::as_str).or_else(|| fail_note(t)).unwrap_or("no reason recorded"));
            format!("- {} {}: {} — {}", text(t, "id"), text(t, "status"), head(text(t, "title"), 60), head(&why, 140))
        };
        std::iter::once(header).chain(last(&rows, 12).iter().map(line)).collect()
    }
}
