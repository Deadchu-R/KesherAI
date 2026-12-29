//! What goes into `history.db` (packages/core/src/history-db.ts: `chatHistoryItem`, `taskHistoryItem`,
//! `researchHistoryItem`, `wireHistory`). A library; nothing calls it yet. The feed owns its store, so there is one
//! writer; it takes the clock from its caller and runs no timer. Change both sides together;
//! `tests/fixtures/history-feed.jsonl` holds them.
//!
//! Guards: a chat that could not be read keeps its row, and a task whose write failed is
//! written again on the next pass.

use std::collections::{BTreeMap, BTreeSet};

use crate::agent::js::head;
use crate::agent_rules::js_space;
use crate::json::Value;
use crate::store::api::{HistoryItem, HistoryKind, HistoryStore};

/// The most text one item keeps, in UTF-16 units.
const MAX_TEXT: usize = 2 * 1024 * 1024;

/// Where the feed copies from: the library, the task inbox and the research folder.
pub trait Sources {
    /// A saved chat; `None` when there is none.
    fn chat(&self, id: &str) -> Result<Option<Value>, String>;
    /// Every chat's id and `updatedAt`.
    fn chats(&self) -> Vec<(String, String)>;
    /// The inbox's tasks as it lists them.
    fn tasks(&self) -> Result<Vec<Value>, String>;
    /// The research reports' names (their files without `.md`).
    fn reports(&self) -> Vec<String>;
    /// A report's text and the time it was written (ISO 8601).
    fn report(&self, name: &str) -> Option<(String, String)>;
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The members of `v` that are there, under new names: what `JSON.stringify` keeps of an object with `undefined`s.
fn picked(v: &Value, keys: &[(&str, &str)]) -> Vec<(String, Value)> {
    keys.iter().filter_map(|(from, to)| v.get(from).map(|x| (to.to_string(), x.clone()))).collect()
}

/// A chat's item; `None` for an incognito or test chat, which is never copied.
pub fn chat_item(chat: &Value) -> Option<HistoryItem> {
    let on = |k| matches!(chat.get(k), Some(Value::Bool(true)));
    if on("incognito") || on("test") {
        return None;
    }
    let mut lines = Vec::new();
    if let Some(Value::Arr(messages)) = chat.get("messages") {
        for m in messages {
            let who = match text(m, "role") {
                "user" => "User",
                "assistant" => "Assistant",
                _ => continue,
            };
            let said = text(m, "content").trim_matches(js_space);
            if !said.is_empty() {
                lines.push(format!("{who}: {said}"));
            }
        }
    }
    let mut meta = picked(chat, &[("kind", "chatKind"), ("modelId", "modelId"), ("projectId", "projectId"), ("createdAt", "createdAt")]);
    meta.push(("messages".into(), Value::number(lines.len() as f64)));
    Some(HistoryItem {
        kind: HistoryKind::Chat,
        id: text(chat, "id").to_string(),
        title: text(chat, "title").to_string(),
        updated_at: text(chat, "updatedAt").to_string(),
        text: head(&lines.join("\n\n"), MAX_TEXT).to_string(),
        meta: Some(Value::Obj(meta)),
    })
}

fn last_fail_at(task: &Value) -> Option<&Value> {
    task.get("lastFail").and_then(|f| f.get("at"))
}

/// A task's item: what was asked, what came back and its status.
pub fn task_item(task: &Value) -> HistoryItem {
    let at = [task.get("addedAt"), task.get("startedAt"), task.get("endedAt"), last_fail_at(task)].into_iter().filter_map(|v| v.and_then(Value::as_f64)).fold(0.0, f64::max);
    let parts = [("", "goal"), ("Acceptance: ", "acceptance"), ("Summary: ", "summary"), ("Note: ", "note"), ("", "researchReport")];
    let said: Vec<String> = parts
        .iter()
        .filter_map(|(label, key)| {
            let value = text(task, key);
            let line = format!("{label}{value}");
            (!value.is_empty() && !line.trim_matches(js_space).is_empty()).then_some(line)
        })
        .collect();
    let mut meta = picked(task, &[("status", "status")]);
    let kind = task.get("kind").filter(|v| **v != Value::Null).cloned().unwrap_or_else(|| Value::text("code"));
    meta.push(("taskKind".into(), kind));
    meta.extend(picked(task, &["runBy", "branch", "from", "risk", "pushed", "headSha", "category"].map(|k| (k, k))));
    HistoryItem {
        kind: HistoryKind::Task,
        id: text(task, "id").to_string(),
        title: text(task, "title").to_string(),
        updated_at: kesher_base::date::iso(at),
        text: head(&said.join("\n\n"), MAX_TEXT).to_string(),
        meta: Some(Value::Obj(meta)),
    }
}

/// The fields of a task that, when they change, mean its row is written again.
pub fn task_fingerprint(task: &Value) -> String {
    let get = |k| task.get(k).cloned().unwrap_or(Value::Null);
    let report = task.get("researchReport").and_then(Value::as_str).map_or(Value::Null, |r| Value::number(r.encode_utf16().count() as f64));
    Value::Arr(vec![get("status"), get("title"), get("endedAt"), get("startedAt"), get("summary"), get("note"), report, get("pushed"), get("headSha"), last_fail_at(task).cloned().unwrap_or(Value::Null)]).write()
}

/// `/^#\s+(.+)$/m`, trimmed: the report's first heading, which may stand on a later line than its `#`.
fn heading(report: &str) -> Option<&str> {
    let line_end = |c: char| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}');
    let starts = std::iter::once(0).chain(report.char_indices().filter(|(_, c)| line_end(*c)).map(|(at, c)| at + c.len_utf8()));
    for at in starts {
        let Some(rest) = report[at..].strip_prefix('#') else { continue };
        let words = rest.trim_start_matches(js_space);
        if words.len() == rest.len() {
            continue;
        }
        if !words.is_empty() {
            return Some(words.split(line_end).next().unwrap_or_default().trim_matches(js_space));
        }
        // Only spaces are left: two or more on a line give an empty title.
        if rest.chars().skip(1).any(|c| !line_end(c)) {
            return Some("");
        }
    }
    None
}

/// A research report's item.
pub fn research_item(name: &str, report: &str, updated_at: &str) -> HistoryItem {
    HistoryItem {
        kind: HistoryKind::Research,
        id: name.to_string(),
        title: heading(report).unwrap_or(name).to_string(),
        updated_at: updated_at.to_string(),
        text: head(report, MAX_TEXT).to_string(),
        meta: None,
    }
}

/// Keeps a history store in step with its sources. A failed write is told to the caller's log and does not stop the
/// others.
#[derive(Debug)]
pub struct HistoryFeed<S: HistoryStore> {
    store: S,
    /// How long saves are gathered before they are copied.
    pub delay_ms: f64,
    /// The chats waiting, with their time, in the order their wait began.
    waiting: Vec<(String, f64)>,
    tasks_due: Option<f64>,
    seen_tasks: BTreeMap<String, String>,
    /// What failed, for the caller's log.
    pub failed: Vec<String>,
}

impl<S: HistoryStore> HistoryFeed<S> {
    /// A feed into `store`, gathering saves for five seconds as the app does.
    pub fn new(store: S) -> HistoryFeed<S> {
        HistoryFeed { store, delay_ms: 5000.0, waiting: Vec::new(), tasks_due: None, seen_tasks: BTreeMap::new(), failed: Vec::new() }
    }

    /// The store, to read.
    pub fn store(&self) -> &S {
        &self.store
    }

    fn note(&mut self, what: String, done: Result<(), String>) -> bool {
        match done {
            Ok(()) => true,
            Err(e) => {
                self.failed.push(format!("history: {what}: {e}"));
                false
            }
        }
    }

    /// A chat was saved.
    pub fn chat_changed(&mut self, id: &str, now: f64) {
        self.waiting.retain(|(c, _)| c != id);
        self.waiting.push((id.to_string(), now + self.delay_ms));
    }

    /// A chat was deleted: its row goes at once.
    pub fn chat_deleted(&mut self, id: &str) {
        self.waiting.retain(|(c, _)| c != id);
        let done = self.store.remove(HistoryKind::Chat, id);
        self.note(format!("remove {id}"), done);
    }

    /// The inbox saved: one pass over its tasks follows.
    pub fn tasks_changed(&mut self, now: f64) {
        self.tasks_due.get_or_insert(now + self.delay_ms);
    }

    fn copy_chat(&mut self, id: &str, src: &dyn Sources) {
        let done = src.chat(id).and_then(|chat| match chat.as_ref().and_then(chat_item) {
            Some(item) => self.store.put(item),
            // An incognito or test chat (or one turned incognito later) is not kept.
            None => self.store.remove(HistoryKind::Chat, id),
        });
        self.note(format!("chat {id}"), done);
    }

    fn copy_tasks(&mut self, src: &dyn Sources) {
        let tasks = match src.tasks() {
            Ok(tasks) => tasks,
            Err(e) => {
                self.note("tasks".into(), Err(e));
                return;
            }
        };
        let ids: BTreeSet<&str> = tasks.iter().map(|t| text(t, "id")).collect();
        self.seen_tasks.retain(|id, _| ids.contains(id.as_str()));
        for task in &tasks {
            let (id, mark) = (text(task, "id").to_string(), task_fingerprint(task));
            if self.seen_tasks.get(&id) == Some(&mark) {
                continue;
            }
            let done = self.store.put(task_item(task));
            if self.note(format!("task {id}"), done) {
                self.seen_tasks.insert(id, mark);
            }
        }
    }

    /// Writes what has waited long enough.
    pub fn due(&mut self, now: f64, src: &dyn Sources) {
        if self.tasks_due.is_some_and(|at| at <= now) {
            self.tasks_due = None;
            self.copy_tasks(src);
        }
        let (ready, waiting) = std::mem::take(&mut self.waiting).into_iter().partition(|(_, at)| *at <= now);
        self.waiting = waiting;
        let ready: Vec<(String, f64)> = ready;
        for (id, _) in ready {
            self.copy_chat(&id, src);
        }
    }

    /// Writes everything still waiting.
    pub fn stop(&mut self, src: &dyn Sources) {
        self.due(f64::INFINITY, src);
    }

    fn report(&mut self, name: &str, report: &str, at: &str) {
        let done = self.store.put(research_item(name, report, at));
        self.note(format!("research {name}"), done);
    }

    /// The inbox wrote a research report.
    pub fn research(&mut self, name: &str, report: &str, now_iso: &str) {
        self.report(name, report, now_iso);
    }

    /// Copies what is not in the store yet, or changed: every chat, task and research report.
    pub fn backfill(&mut self, src: &dyn Sources) {
        match self.store.stamps(HistoryKind::Chat) {
            Ok(have) => {
                for (id, at) in src.chats() {
                    if have.get(&id) != Some(&at) {
                        self.waiting.retain(|(c, _)| *c != id);
                        self.copy_chat(&id, src);
                    }
                }
            }
            Err(e) => {
                self.note("chats".into(), Err(e));
            }
        }
        self.copy_tasks(src);
        match self.store.stamps(HistoryKind::Research) {
            Ok(have) => {
                for name in src.reports() {
                    if let Some((report, at)) = (!have.contains_key(&name)).then(|| src.report(&name)).flatten() {
                        self.report(&name, &report, &at);
                    }
                }
            }
            Err(e) => {
                self.note("research".into(), Err(e));
            }
        }
    }
}
