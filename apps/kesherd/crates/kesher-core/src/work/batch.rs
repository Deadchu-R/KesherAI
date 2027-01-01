//! The host of the Batch API runner ([`crate::batch_runner`], UA-13): the inbox's queue file, under the same lock as
//! every other writer of it, and the providers, asked of the app (`batch.create` and `batch.poll`, which the app already
//! answers), so no key is read or held here. `config.json` is read only to know which provider has a connection of its
//! own, never written. A queue file that is damaged, or written otherwise than JavaScript would, is left as it is.
//!
//! The task engine's seat calls [`BatchLoop::tick`] every [`crate::batch_runner::BATCH_POLL_MS`], only while the inbox
//! is kesherd's: the app's own collector is part of its task runner, so this pass belongs to the inbox, not to a work loop.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use kesher_base::owned::FileLock;

use crate::batch_runner::{batch_connection, clean_batch_saved, BatchRunner, Deps};
use crate::json::Value;
use crate::tasks::policy::scan_diff;
use super::now_ms;

use super::app_calls::{object, why, AppCalls};

/// The largest queue file, as `tasks/queue_file.rs` reads it.
const MAX_FILE: u64 = 32 * 1024 * 1024;
/// A send that is given up on too early could be sent twice.
const SEND: Duration = Duration::from_secs(10 * 60);
/// An ended batch's answers can be large.
const POLL: Duration = Duration::from_secs(5 * 60);

fn get<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn put(object: &mut Value, key: &str, value: Option<&Value>) {
    let Value::Obj(members) = object else { return };
    let at = members.iter().position(|(k, _)| k == key);
    match (at, value) {
        (Some(i), Some(v)) => members[i].1 = v.clone(),
        (None, Some(v)) => members.push((key.to_string(), v.clone())),
        (Some(i), None) => {
            members.remove(i);
        }
        (None, None) => {}
    }
}

fn keys(v: &Value) -> Vec<&str> {
    match v {
        Value::Obj(members) => members.iter().map(|m| m.0.as_str()).collect(),
        _ => Vec::new(),
    }
}

/// Puts the runner's change of one task (`was` to `mine`) on the newest one. Nothing when another writer moved the task.
fn merge(newest: &mut Value, was: &Value, mine: &Value, now: f64) {
    if newest.get("status") != was.get("status") {
        return;
    }
    let mut names = keys(mine);
    names.extend(keys(was).into_iter().filter(|k| mine.get(k).is_none()));
    for key in names {
        if mine.get(key) != was.get(key) {
            put(newest, key, mine.get(key));
        }
    }
    put(newest, "updatedAt", Some(&Value::number(now)));
}

/// The queue as the runner holds it: what it changes, and what it read, to know what it changed.
pub(crate) struct BatchHost {
    data: PathBuf,
    app: Arc<dyn AppCalls>,
    tasks: Vec<Value>,
    saved: Value,
    read_tasks: Vec<Value>,
    read_saved: Value,
    clock: fn() -> f64,
}

impl BatchHost {
    pub(crate) fn new(data: &Path, app: Arc<dyn AppCalls>) -> BatchHost {
        let saved = clean_batch_saved(&Value::Null);
        BatchHost { data: data.to_path_buf(), app, tasks: Vec::new(), saved: saved.clone(), read_tasks: Vec::new(), read_saved: saved, clock: now_ms }
    }

    fn file(&self) -> PathBuf {
        self.data.join("task-inbox.json")
    }

    /// The file under its lock: `None` when there is none.
    fn read(lock: &FileLock) -> Result<Option<Value>, String> {
        let unreadable = || "the queue file cannot be read".to_string();
        match lock.read_json(MAX_FILE).ok_or_else(unreadable)? {
            None => Ok(None),
            Some(file) => match file.get("tasks") {
                Some(Value::Arr(tasks)) if tasks.iter().all(|t| t.get("id").and_then(Value::as_str).is_some()) => Ok(Some(file)),
                _ => Err(unreadable()),
            },
        }
    }

    fn take(&mut self, file: Option<&Value>) {
        self.tasks = match file.and_then(|f| f.get("tasks")) {
            Some(Value::Arr(tasks)) => tasks.clone(),
            _ => Vec::new(),
        };
        self.saved = clean_batch_saved(file.and_then(|f| f.get("batch")).unwrap_or(&Value::Null));
        self.read_tasks = self.tasks.clone();
        self.read_saved = self.saved.clone();
    }

    /// Reads the newest queue.
    ///
    /// # Errors
    /// Another writer keeps the lock, or the file cannot be read.
    pub(crate) fn load(&mut self) -> Result<(), String> {
        let lock = FileLock::take(&self.file()).ok_or("another save of the queue file is still running")?;
        let file = Self::read(&lock)?;
        self.take(file.as_ref());
        Ok(())
    }

    /// Writes what the runner changed onto the newest file.
    fn write(&mut self, lock: &FileLock) -> Result<(), String> {
        let Some(mut file) = Self::read(lock)? else { return Ok(()) };
        let now = (self.clock)();
        let mut changed = false;
        if let Value::Obj(members) = &mut file {
            if let Some((_, Value::Arr(newest))) = members.iter_mut().find(|m| m.0 == "tasks") {
                for mine in &self.tasks {
                    let Some(was) = self.read_tasks.iter().find(|t| get(t, "id") == get(mine, "id")).filter(|was| *was != mine) else { continue };
                    if let Some(task) = newest.iter_mut().find(|t| get(t, "id") == get(mine, "id")) {
                        let before = task.clone();
                        merge(task, was, mine, now);
                        changed |= *task != before;
                    }
                }
            }
        }
        if self.saved != self.read_saved {
            put(&mut file, "batch", Some(&self.saved));
            changed = true;
        }
        if changed {
            lock.replace(file.write().as_bytes()).map_err(|e| e.to_string())?;
        }
        self.read_tasks = self.tasks.clone();
        self.read_saved = self.saved.clone();
        Ok(())
    }

    fn settings(&self) -> Value {
        self.app.copy().and_then(|c| c.get("settings").cloned()).unwrap_or_else(|| Value::Obj(Vec::new()))
    }

    fn english(&self) -> bool {
        self.app.copy().is_some_and(|c| get(&c, "lang") == "en")
    }
}

impl Deps for BatchHost {
    /// The setting is on, the inbox is on and not paused, and its project is there.
    fn enabled(&self) -> bool {
        let s = self.settings();
        let on = |key: &str| matches!(s.get(key), Some(Value::Bool(true)));
        let repo = get(&s, "repo");
        on("batchApi") && on("enabled") && !on("paused") && (repo.is_empty() || Path::new(repo).is_dir())
    }

    fn has_provider(&self, name: &str) -> bool {
        let text = std::fs::read_to_string(self.data.join("config.json")).ok();
        let config = text.and_then(|t| Value::parse(&t));
        let Some(Value::Arr(connections)) = config.as_ref().and_then(|c| c.get("providers")) else { return false };
        batch_connection(connections, name).is_some()
    }

    fn submit(&mut self, provider: &str, items: &Value) -> Result<String, String> {
        let args = object(vec![("provider", Value::text(provider)), ("items", items.clone())]);
        let answer = self.app.ask("batch.create", args, SEND).map_err(why)?;
        answer.as_str().filter(|id| !id.is_empty()).map(String::from).ok_or_else(|| "no batch id in the answer".into())
    }

    fn poll(&mut self, provider: &str, id: &str) -> Result<Value, String> {
        let args = object(vec![("provider", Value::text(provider)), ("batchId", Value::text(id))]);
        self.app.ask("batch.poll", args, POLL).map_err(why)
    }

    fn cancel(&mut self, provider: &str, id: &str) -> Result<(), String> {
        let args = object(vec![("provider", Value::text(provider)), ("batchId", Value::text(id))]);
        self.app.ask("batch.cancel", args, SEND).map(drop).map_err(why)
    }

    fn tasks(&mut self) -> &mut Vec<Value> {
        &mut self.tasks
    }

    fn saved(&mut self) -> &mut Value {
        &mut self.saved
    }

    /// `researchQuestion` of inbox-runner.ts (a handed-over task is never batched).
    fn question(&self, task: &Value) -> String {
        let part = |key: &str, head: &str| Some(get(task, key)).filter(|v| !v.is_empty()).map(|v| format!("{head}{v}"));
        [part("title", ""), part("goal", ""), part("acceptance", "Acceptance:\n"), part("outOfScope", "Out of scope:\n")].into_iter().flatten().collect::<Vec<_>>().join("\n\n")
    }

    /// Without the names to look for (no settings copy yet) every text counts as private.
    fn leaks(&self, text: &str) -> bool {
        let copy = self.app.copy();
        let Some(me) = copy.as_ref().and_then(|c| c.get("me")) else { return true };
        let added = text.split('\n').map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n");
        let part = |key: &str| me.get(key).and_then(Value::as_str);
        !scan_diff(&added, part("username"), part("home")).is_empty()
    }

    fn finish(&mut self, task_id: &str, text: &str, model: &str) -> Result<(), String> {
        let now = (self.clock)();
        let title = {
            let task = self.tasks.iter_mut().find(|t| get(t, "id") == task_id).ok_or("No such task.")?;
            put(task, "status", Some(&Value::text("done")));
            put(task, "endedAt", Some(&Value::number(now)));
            put(task, "modelUsed", Some(&Value::text(model)));
            put(task, "researchReport", Some(&Value::text(kesher_base::js::head(text, 60_000))));
            put(task, "summary", Some(&Value::text(kesher_base::js::head(text, 2000))));
            put(task, "note", None);
            get(task, "title").to_string()
        };
        // Into the research library, which the app writes.
        let day = kesher_base::date::iso(now);
        let report = if text.split('\n').any(|l| l.starts_with("# ")) { text.to_string() } else { format!("# {title}\n\n{text}") };
        self.app.tell("saveReport", object(vec![("name", Value::text(format!("{}-{task_id}", kesher_base::js::head(&day, 10)))), ("text", Value::text(report))]));
        let head = if self.english() { "✓ Batch research done" } else { "✓ מחקר באצווה הסתיים" };
        self.notify(head, &format!("{task_id}: {title}"));
        Ok(())
    }

    fn save(&mut self) -> Result<(), String> {
        let lock = FileLock::take(&self.file()).ok_or("another save of the queue file is still running")?;
        self.write(&lock)
    }

    fn hold(&mut self, decide: &mut dyn FnMut(&mut Self)) -> Result<(), String> {
        let lock = FileLock::take(&self.file()).ok_or("another save of the queue file is still running")?;
        // What the runner changed and did not write yet goes first, so reading the newest queue does not lose it.
        self.write(&lock)?;
        let file = Self::read(&lock)?;
        self.take(file.as_ref());
        decide(self);
        self.write(&lock)
    }

    fn notify(&mut self, title: &str, body: &str) {
        self.app.tell("notify", object(vec![("title", Value::text(title)), ("body", Value::text(body)), ("opts", object(Vec::new()))]));
    }

    fn now_ms(&self) -> f64 {
        (self.clock)()
    }
}

/// The runner with its host.
pub(crate) struct BatchLoop {
    runner: BatchRunner<BatchHost>,
    app: Arc<dyn AppCalls>,
}

impl BatchLoop {
    pub(crate) fn new(data: &Path, app: Arc<dyn AppCalls>) -> BatchLoop {
        BatchLoop { runner: BatchRunner::new(BatchHost::new(data, app.clone())), app }
    }

    /// One pass on the newest queue. Nothing while no app is connected: the providers are asked of it.
    ///
    /// # Errors
    /// The queue file cannot be read; it is then left as it is.
    pub(crate) fn tick(&mut self) -> Result<bool, String> {
        if !self.app.connected() {
            return Ok(false);
        }
        self.runner.deps().load()?;
        Ok(self.runner.tick())
    }
}

#[cfg(test)]
#[path = "batch_tests.rs"]
mod tests;
