//! `GeminiReader` (R250): `promptList`, `cancelPrompt`, `chatList` and `markChat` of
//! `packages/core/src/gemini-reader.ts`. A library: nothing calls it yet. State only: no browser.

use std::collections::HashSet;
use kesher_base::json::Value;

use crate::gemini_reader_7::{build_prompt, output_rule_from};
use crate::gemini_reader_state::{as_parsed, field, queue_value, set, GeminiReader, Obj, ReaderStore};
use crate::js_coerce;
use crate::research_adopt::build_deep_submit_prompt;
use crate::research_queue::{self, Queue};
use crate::research_tasks::{delete_hints, next_prompt, ChatRecord};

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(_) => v.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::Str(s) => !s.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

/// The queue as `queueState()` gives it: the saved one, or the defaults.
fn queue_state(saved: &Obj) -> Queue {
    match field(saved, "queue").filter(|v| truthy(v)) {
        Some(q) => research_queue::clean(q),
        None => Queue::default(),
    }
}

/// `promptIdOf` calls `title.replace`: a non-string title throws.
fn check_titles(saved: &Obj) -> Result<(), String> {
    for (_, probe) in match field(saved, "probed") {
        Some(Value::Obj(m)) => m.iter().collect::<Vec<_>>(),
        _ => Vec::new(),
    } {
        if let Some(seen_as) = probe.get("as") {
            if truthy(seen_as) && !matches!(seen_as, Value::Str(_)) {
                return Err("title.replace is not a function".to_owned());
            }
        }
    }
    for (_, memo) in match field(saved, "chats") {
        Some(Value::Obj(m)) => m.iter().collect::<Vec<_>>(),
        _ => Vec::new(),
    } {
        if let Some(title) = memo.get("title") {
            if !matches!(title, Value::Str(_)) {
                return Err("title.replace is not a function".to_owned());
            }
        }
    }
    Ok(())
}

impl<S: ReaderStore> GeminiReader<S> {
    /// The research tab's prompts, newest first, with the next prompt to send after a done one.
    pub fn prompt_list(&mut self) -> Result<Value, String> {
        self.load();
        self.store.adopt_inbox_tasks();
        check_titles(&self.saved)?;
        let chats = self.chat_records();
        let (dir, repo) = self.target();
        let docs = if repo { dir.join("docs") } else { dir };
        let rule = output_rule_from(&self.store.read(&docs.join("GEMINI_RESEARCH_PROMPTS.md")).unwrap_or_default());
        let removed: HashSet<u64> = queue_state(&self.saved).removed.into_iter().collect();
        let mut prompts: Vec<Value> = Vec::new();
        for (_, r) in self.members("requests") {
            let id = number(&r, "id");
            if id.fract() == 0.0 && removed.contains(&(id as u64)) {
                continue;
            }
            let status = self.status_of(&r, &chats);
            let file = r.get("file").filter(|v| truthy(v)).cloned().or_else(|| {
                chats.iter().find(|c| c.get("reqId").and_then(Value::as_f64).is_some_and(|x| x as u64 == id as u64) && c.get("file").is_some_and(truthy)).and_then(|c| c.get("file").cloned())
            });
            let mut entry: Obj = Vec::new();
            set(&mut entry, "id", Value::number(id));
            set(&mut entry, "kind", Value::text(text(&r, "kind")));
            set(&mut entry, "title", Value::text(text(&r, "title")));
            set(&mut entry, "topic", Value::text(text(&r, "topic")));
            if !text(&r, "ref").is_empty() {
                set(&mut entry, "ref", Value::text(text(&r, "ref")));
            }
            set(&mut entry, "at", Value::number(number(&r, "at")));
            let deep = r.get("deep") == Some(&Value::Bool(true));
            let made = build_prompt(id as i64, text(&r, "kind") == "plan", text(&r, "topic"), Some(&rule), deep);
            set(&mut entry, "prompt", Value::text(made.prompt));
            set(&mut entry, "status", Value::text(status));
            if deep {
                set(&mut entry, "deep", Value::Bool(true));
                set(&mut entry, "deepSubmit", Value::text(build_deep_submit_prompt(id as i64)));
            }
            if let Some(file) = file {
                set(&mut entry, "file", file);
            }
            prompts.push(Value::Obj(entry));
        }
        prompts.sort_by(|a, b| number(b, "id").total_cmp(&number(a, "id")));
        let next = next_prompt(&prompts.iter().map(|p| (number(p, "id") as u64, text(p, "status"))).collect::<Vec<_>>());
        let mut out: Obj = Vec::new();
        set(&mut out, "prompts", Value::Arr(prompts));
        if let Some(next) = next {
            set(&mut out, "next", Value::number(next as f64));
        }
        Ok(as_parsed(Value::Obj(out)))
    }

    /// Cancels a prompt that was not sent yet: marks it as removed in the queue.
    pub fn cancel_prompt(&mut self, id: &Value) -> Result<(), String> {
        self.load();
        check_titles(&self.saved)?;
        let n = js_coerce::number(id);
        if !n.is_finite() || n.fract() != 0.0 || n <= 0.0 {
            return Err("Bad prompt id.".to_owned());
        }
        let key = js_coerce::string(&Value::number(n));
        let Some(Value::Obj(requests)) = field(&self.saved, "requests").cloned() else {
            return Err("No such prompt.".to_owned());
        };
        let Some((_, r)) = requests.iter().find(|(k, _)| *k == key) else {
            return Err("No such prompt.".to_owned());
        };
        let chats = self.chat_records();
        if self.status_of(r, &chats) != "not-sent" {
            return Err("Cannot cancel a prompt that was already sent, scheduled or done.".to_owned());
        }
        let mut q = queue_state(&self.saved);
        if !q.removed.contains(&(n as u64)) {
            q.removed.retain(|&x| x != n as u64);
            q.removed.push(n as u64);
            set(&mut self.saved, "queue", queue_value(&q));
            self.save()?;
        }
        Ok(())
    }

    /// The recognised chats for the research tab, each with its prompt's status and a delete suggestion.
    pub fn chat_list(&mut self, days: f64) -> Value {
        self.load();
        if let Err(e) = check_titles(&self.saved) {
            return Value::Obj(vec![("error".to_owned(), Value::text(e))]);
        }
        let chats = self.chat_records();
        let mut done: HashSet<u64> = self.members("requests").iter().filter(|(_, r)| text(r, "status") == "done").map(|(_, r)| number(r, "id") as u64).collect();
        for c in &chats {
            if !text(c, "file").is_empty() {
                if let Some(req) = c.get("reqId").and_then(Value::as_f64) {
                    done.insert(req as u64);
                }
            }
        }
        let records: Vec<ChatRecord> = chats.iter().map(|c| ChatRecord {
            id: text(c, "id").to_owned(),
            title: text(c, "title").to_owned(),
            req_id: c.get("reqId").and_then(Value::as_f64).map(|x| x as u64),
            at: number(c, "at"),
            scheduled: c.get("scheduled") == Some(&Value::Bool(true)),
            file: c.get("file").and_then(Value::as_str).map(str::to_owned),
            mark: c.get("mark").and_then(Value::as_str).map(str::to_owned),
        }).collect();
        let hints: Vec<(String, &'static str)> = delete_hints(&records, &done, self.store.now(), days);
        let mut out = Vec::new();
        for c in chats {
            let req_id = c.get("reqId").and_then(Value::as_f64).map(|x| x as u64);
            let req = req_id.and_then(|id| self.members("requests").into_iter().find(|(k, _)| k == &id.to_string()).map(|(_, r)| r));
            let has_file = c.get("file").is_some_and(truthy);
            let status = if has_file || (req_id.is_some_and(|id| done.contains(&id)) && c.get("scheduled") != Some(&Value::Bool(true))) {
                "done"
            } else if c.get("scheduled") == Some(&Value::Bool(true)) {
                if req.as_ref().is_some_and(|r| text(r, "status") == "done") { "done" } else { "scheduled" }
            } else {
                "sent"
            };
            let mut entry = match c {
                Value::Obj(m) => m,
                _ => Vec::new(),
            };
            set(&mut entry, "status", Value::text(status));
            let id = field(&entry, "id").and_then(Value::as_str).unwrap_or_default().to_owned();
            if let Some((_, reason)) = hints.iter().find(|(hint_id, _)| *hint_id == id) {
                set(&mut entry, "hint", Value::text(*reason));
            }
            out.push(Value::Obj(entry));
        }
        as_parsed(Value::Arr(out))
    }

    /// The owner's mark on a recognised chat: "deleted" or "keep".
    pub fn mark_chat(&mut self, id: &str, mark: &Value) -> Result<(), String> {
        self.load();
        check_titles(&self.saved)?;
        let Some(mark) = mark.as_str() else {
            return Err("mark must be deleted or keep.".to_owned());
        };
        if mark != "deleted" && mark != "keep" {
            return Err("mark must be deleted or keep.".to_owned());
        }
        if !self.chat_records().iter().any(|c| text(c, "id") == id) {
            return Err("Not a recognised KesherAI chat.".to_owned());
        }
        let mut marks = self.members("marks");
        set(&mut marks, id, Value::text(mark));
        set(&mut self.saved, "marks", Value::Obj(marks));
        self.save()?;
        Ok(())
    }
}
