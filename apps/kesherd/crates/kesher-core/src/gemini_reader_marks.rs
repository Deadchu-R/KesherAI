//! `GeminiReader` (R251): `markSent`, `setDeep`, `promptIdFor`, `researchModes`, `promptRows` and `waitingCount` of
//! `packages/core/src/gemini-reader.ts`. A library: nothing calls it yet. State only.

use kesher_base::json::Value;

use crate::gemini_reader_lists::{check_titles, truthy};
use crate::gemini_reader_state::{as_parsed, set, GeminiReader, Obj, ReaderStore};
use crate::js_coerce;
use crate::research_adopt::inbox_id_of;

const NO_PROMPT: &str = "No such prompt.";

fn object(members: Vec<(&str, Value)>) -> Value {
    as_parsed(Value::Obj(members.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()))
}

impl<S: ReaderStore> GeminiReader<S> {
    /// The request `this.saved.requests[String(Number(id))]` names: its number, its key and the record.
    pub(crate) fn request_of(&self, id: &Value) -> Option<(f64, String, Value)> {
        let n = js_coerce::number(id);
        if !n.is_finite() {
            return None;
        }
        let key = js_coerce::string(&Value::number(n));
        let (_, r) = self.members("requests").into_iter().find(|(k, _)| *k == key)?;
        truthy(&r).then_some((n, key, r))
    }

    /// Puts a changed record back under its key.
    pub(crate) fn put_request(&mut self, key: &str, r: Value) {
        let mut requests = self.members("requests");
        set(&mut requests, key, r);
        set(&mut self.saved, "requests", Value::Obj(requests));
    }

    /// Marks a waiting prompt as sent to Gemini by hand.
    pub fn mark_sent(&mut self, id: &Value) -> Result<(), String> {
        self.load();
        let Some((_, key, r)) = self.request_of(id).filter(|(n, ..)| n.fract() == 0.0) else {
            return Err(NO_PROMPT.to_owned());
        };
        check_titles(&self.saved)?;
        let chats = self.chat_records();
        if self.status_of(&r, &chats) != "not-sent" {
            return Ok(());
        }
        if let Value::Obj(mut r) = r {
            set(&mut r, "batchAt", Value::number(self.store.now()));
            self.put_request(&key, Value::Obj(r));
        }
        self.save()?;
        self.store.agents_changed();
        Ok(())
    }

    /// The owner's "Make regular" / "Make deep" for a research prompt that was not sent.
    pub fn set_deep(&mut self, id: &Value, deep: &Value) -> Result<Value, String> {
        self.load();
        let Some((n, key, r)) = self.request_of(id).filter(|(n, ..)| n.fract() == 0.0) else {
            return Err(NO_PROMPT.to_owned());
        };
        let Value::Bool(deep) = *deep else { return Err("deep must be true or false.".to_owned()) };
        if r.get("kind").and_then(Value::as_str) != Some("research") {
            return Err("Only a research prompt can change mode.".to_owned());
        }
        check_titles(&self.saved)?;
        let chats = self.chat_records();
        if self.status_of(&r, &chats) != "not-sent" {
            return Err("The prompt was already sent; it cannot change mode.".to_owned());
        }
        if let Value::Obj(mut r) = r {
            set(&mut r, "deep", Value::Bool(deep));
            self.put_request(&key, Value::Obj(r));
        }
        self.save()?;
        self.store.agents_changed();
        Ok(object(vec![("id", Value::number(n)), ("deep", Value::Bool(deep))]))
    }

    /// The prompt a connector reference names: a prompt's number or the inbox task it was made for.
    pub fn prompt_id_for(&mut self, reference: &str) -> Option<Value> {
        self.load();
        if (1..=9).contains(&reference.len()) && reference.bytes().all(|b| b.is_ascii_digit()) {
            let n = Value::number(reference.parse::<f64>().ok()?);
            return self.request_of(&n).map(|_| n);
        }
        self.members("requests")
            .into_iter()
            .map(|(_, r)| r)
            .find(|r| r.get("kind").and_then(Value::as_str) == Some("research") && inbox_id_of(r.get("ref").and_then(Value::as_str)) == Some(reference))
            .and_then(|r| r.get("id").cloned())
    }

    /// Every research prompt's number, inbox link and mode.
    pub fn research_modes(&mut self) -> Value {
        self.load();
        let rows = self.members("requests").into_iter().map(|(_, r)| r).filter(|r| r.get("kind").and_then(Value::as_str) == Some("research")).map(|r| {
            let mut row: Obj = Vec::new();
            if let Some(id) = r.get("id") {
                set(&mut row, "id", id.clone());
            }
            if let Some(reference) = r.get("ref").filter(|v| truthy(v)) {
                set(&mut row, "ref", reference.clone());
            }
            set(&mut row, "deep", Value::Bool(r.get("deep") == Some(&Value::Bool(true))));
            Value::Obj(row)
        });
        as_parsed(Value::Arr(rows.collect()))
    }

    /// Every prompt's number, title, status and times for the task lists.
    pub fn prompt_rows(&mut self) -> Result<Value, String> {
        self.load();
        check_titles(&self.saved)?;
        let chats = self.chat_records();
        let removed = self.queue_state().removed;
        let mut rows = Vec::new();
        for (_, r) in self.members("requests") {
            let id = r.get("id").and_then(Value::as_f64);
            // Where it ran: the chat with its saved report, else its newest chat.
            let mine: Vec<&Value> = chats.iter().filter(|c| id.is_some() && c.get("reqId").and_then(Value::as_f64) == id).collect();
            let ran = mine.iter().find(|c| c.get("file").is_some_and(truthy)).or(mine.last());
            let mut row: Obj = Vec::new();
            for key in ["id", "title", "at"] {
                if let Some(v) = r.get(key) {
                    set(&mut row, key, v.clone());
                }
            }
            set(&mut row, "status", Value::text(self.status_of(&r, &chats)));
            if let Some(why) = r.get("readFail").filter(|v| truthy(v)).and_then(|f| f.get("why")) {
                set(&mut row, "readFail", why.clone());
            }
            for key in ["ref", "doneAt"] {
                if let Some(v) = r.get(key).filter(|v| truthy(v)) {
                    set(&mut row, key, v.clone());
                }
            }
            if r.get("deep").is_some_and(truthy) {
                set(&mut row, "deep", Value::Bool(true));
            }
            if id.is_some_and(|id| removed.iter().any(|&x| x as f64 == id)) {
                set(&mut row, "cancelled", Value::Bool(true));
            }
            for (of, to) in [("title", "chat"), ("file", "report")] {
                if let Some(v) = ran.and_then(|c| c.get(of)).filter(|v| truthy(v)) {
                    set(&mut row, to, v.clone());
                }
            }
            rows.push(Value::Obj(row));
        }
        Ok(as_parsed(Value::Arr(rows)))
    }

    /// How many prompts are waiting to be sent to Gemini.
    pub fn waiting_count(&mut self) -> Result<usize, String> {
        self.load();
        self.store.adopt_inbox_tasks();
        check_titles(&self.saved)?;
        let chats = self.chat_records();
        Ok(self.members("requests").iter().filter(|(_, r)| self.status_of(r, &chats) == "not-sent").count())
    }
}
