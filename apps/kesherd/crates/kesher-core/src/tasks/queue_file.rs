//! The queue file, `task-inbox.json`, as a [`TaskStore`] that can write (docs/KESHERD.md, "The task inbox", K97): every
//! change takes `<file>.lock` (`owned.rs`, the app's `store-lock.ts`), reads the file again, changes one task and writes
//! the whole file as `JSON.stringify` would, so the app takes it at its next look. `port/task_inbox.rs` edits one field
//! of a task with it, [`QueueFile::transact`] makes the engine's changes of [`super::state`]; starts, lines and the board
//! are still the runner's (inbox-runner.ts). A damaged file, or one
//! JavaScript would write otherwise, is neither read for a change nor written over.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::json::Value;
use crate::owned::FileLock;
use crate::store_files::{as_javascript, read_text};

use super::api::{TaskRecord, TaskStore};
use super::state::{Refusal, State};

/// The largest queue file read (300 tasks with their diffs and reports are several MB).
const MAX_FILE: u64 = 64 * 1024 * 1024;

/// The queue in one file.
pub struct QueueFile {
    file: PathBuf,
}

impl QueueFile {
    /// The queue of a data folder.
    pub fn in_folder(data: &Path) -> Self {
        QueueFile { file: data.join("task-inbox.json") }
    }

    /// The file's members and its tasks' place among them; a missing file is an empty queue.
    fn read(&self) -> Result<(Vec<(String, Value)>, usize), String> {
        if matches!(std::fs::metadata(&self.file), Err(e) if e.kind() == ErrorKind::NotFound) {
            return Ok((vec![("tasks".into(), Value::Arr(Vec::new()))], 0));
        }
        let unreadable = || "the queue file cannot be read as the app wrote it".to_string();
        let value = read_text(&self.file, MAX_FILE).and_then(|t| Value::parse(&t)).filter(as_javascript);
        let Some(Value::Obj(members)) = value else { return Err(unreadable()) };
        let at = members.iter().position(|(key, _)| key == "tasks").ok_or_else(unreadable)?;
        match &members[at].1 {
            Value::Arr(tasks) if tasks.iter().all(|t| t.get("id").and_then(Value::as_str).is_some()) => Ok((members, at)),
            _ => Err(unreadable()),
        }
    }

    /// Lets `change` edit the newest tasks under the lock; written only when it says they changed.
    fn edit(&self, change: impl FnOnce(&mut Vec<Value>) -> bool) -> Result<bool, String> {
        let lock = FileLock::take(&self.file).ok_or("another save of the queue file is still running")?;
        let (mut members, at) = self.read()?;
        let Value::Arr(tasks) = &mut members[at].1 else { return Err("no tasks".into()) };
        if !change(tasks) {
            return Ok(false);
        }
        lock.replace(Value::Obj(members).write().as_bytes()).map_err(|e| e.to_string())?;
        Ok(true)
    }

    /// Runs one change of the engine's state under the lock and stamps `updatedAt` on what changed. A refused change,
    /// or one that changes nothing, writes nothing.
    pub fn transact<R>(&self, now: f64, change: impl FnOnce(&mut State) -> Result<R, Refusal>) -> Result<R, Refusal> {
        let failed = |e: String| Refusal { code: 500, error: e };
        let lock = FileLock::take(&self.file).ok_or_else(|| failed("another save of the queue file is still running".into()))?;
        let (mut members, at) = self.read().map_err(failed)?;
        let (_, Value::Arr(tasks)) = members.remove(at) else { return Err(failed("no tasks".into())) };
        let mut state = State::new(members, tasks, at);
        let (before, signatures) = (state.clone(), state.signatures());
        let out = change(&mut state)?;
        if state != before {
            state.stamp(&signatures, now);
            lock.replace(state.into_value().write().as_bytes()).map_err(|e| failed(e.to_string()))?;
        }
        Ok(out)
    }

    /// Lets `change` edit one task's members, keeping their order. The task as written; `None` (nothing written) when it
    /// is not there.
    pub fn update(&self, id: &str, change: impl FnOnce(&mut Vec<(String, Value)>)) -> Result<Option<Value>, String> {
        let mut written = None;
        self.edit(|tasks| {
            let Some(task) = tasks.iter_mut().find(|t| is(t, id)) else { return false };
            let Value::Obj(members) = task else { return false };
            change(members);
            written = Some(task.clone());
            true
        })?;
        Ok(written)
    }

    /// Changes one task as it is in the file now, under the lock: what a run's claim and its later writes need, so no
    /// other writer's change between a read and a save is lost. False when the task is gone or `change` refused
    /// (nothing is written).
    pub fn change(&self, id: &str, change: impl FnOnce(&mut Value) -> bool) -> Result<bool, String> {
        self.edit(|tasks| tasks.iter_mut().find(|t| is(t, id)).is_some_and(change))
    }
}

const RUNNING: &str = "the task is running";

fn runs(task: &Value) -> bool {
    matches!(task.get("status").and_then(Value::as_str), Some("running" | "needs-approval"))
}

fn is(task: &Value, id: &str) -> bool {
    task.get("id").and_then(Value::as_str) == Some(id)
}

impl TaskStore for QueueFile {
    fn list(&self) -> Result<Vec<TaskRecord>, String> {
        let (mut members, at) = self.read()?;
        let Value::Arr(tasks) = members.swap_remove(at).1 else { return Err("no tasks".into()) };
        let mut all: Vec<TaskRecord> = tasks.into_iter().map(TaskRecord).collect();
        all.sort_by(|a, b| a.id().cmp(b.id()));
        Ok(all)
    }

    fn get(&self, id: &str) -> Result<Option<TaskRecord>, String> {
        Ok(self.list()?.into_iter().find(|t| t.id() == id))
    }

    /// A task that is there keeps its place; a new one goes to the end. The run state of a running task stays the app's.
    fn put(&mut self, task: TaskRecord) -> Result<(), String> {
        if task.id().is_empty() || !as_javascript(&task.0) {
            return Err("a task needs an id and values the app can write".into());
        }
        let mut running = false;
        self.edit(|tasks| {
            match tasks.iter().position(|t| is(t, task.id())) {
                Some(i) if runs(&tasks[i]) && tasks[i].get("status") != task.0.get("status") => running = true,
                Some(i) => tasks[i] = task.0.clone(),
                None => tasks.push(task.0.clone()),
            }
            !running
        })?;
        if running { Err(RUNNING.into()) } else { Ok(()) }
    }

    /// A running task, or one that waits for an approval, is not removed.
    fn remove(&mut self, id: &str) -> Result<bool, String> {
        let mut running = false;
        let removed = self.edit(|tasks| {
            running = tasks.iter().any(|t| is(t, id) && runs(t));
            let before = tasks.len();
            tasks.retain(|t| running || !is(t, id));
            tasks.len() != before
        })?;
        if running { Err(RUNNING.into()) } else { Ok(removed) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(text: &str) -> TaskRecord {
        TaskRecord(Value::parse(text).unwrap())
    }

    #[test]
    fn a_change_keeps_everything_else_byte_for_byte() {
        let dir = std::env::temp_dir().join(format!("kesherd-queue-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("task-inbox.json");
        let mut queue = QueueFile::in_folder(&dir);
        assert_eq!(queue.list().unwrap(), Vec::new());
        assert!(!queue.remove("b").unwrap());
        assert!(!file.exists(), "nothing to change, nothing written");

        // As JSON.stringify writes it: members, their order and numbers stay.
        let saved = r#"{"tasks":[{"id":"b","title":"שלום 😀\n","startedAt":1766500000000.5},{"id":"a","x":[1e+21]}],"today":{"date":"2026-12-24","used":1}}"#;
        std::fs::write(&file, saved).unwrap();
        assert_eq!(queue.list().unwrap().iter().map(TaskRecord::id).collect::<Vec<_>>(), ["a", "b"]);
        queue.put(record(r#"{"id":"a","priority":"high"}"#)).unwrap();
        queue.put(record(r#"{"id":"c"}"#)).unwrap();
        let expected = saved.replace(r#"{"id":"a","x":[1e+21]}"#, r#"{"id":"a","priority":"high"},{"id":"c"}"#);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), expected);
        assert!(queue.remove("c").unwrap() && queue.get("c").unwrap().is_none());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no lock or temporary file left");

        for status in ["running", "needs-approval"] {
            let now = format!(r#"{{"tasks":[{{"id":"r","status":"{status}"}}]}}"#);
            std::fs::write(&file, &now).unwrap();
            assert!(queue.remove("r").is_err());
            assert!(queue.put(record(r#"{"id":"r","status":"done"}"#)).is_err());
            assert_eq!(std::fs::read_to_string(&file).unwrap(), now);
        }

        for bad in [r#"{"tasks":["#, r#"{"tasks":[{"title":"no id"}]}"#, r#"{"tasks":[],"n":1.50}"#] {
            std::fs::write(&file, bad).unwrap();
            assert!(queue.put(record(r#"{"id":"d"}"#)).is_err());
            assert_eq!(std::fs::read_to_string(&file).unwrap(), bad);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
