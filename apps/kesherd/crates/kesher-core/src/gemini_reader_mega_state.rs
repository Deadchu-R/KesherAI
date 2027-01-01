//! `GeminiReader` (R252): `batch`, `batchSource`, `batchDone`, `markBatchSent`, `unmarkBatchSent` and `megaReadFromHere`
//! of `packages/core/src/gemini-reader.ts`. A library: nothing calls it yet. State only.

use kesher_base::js;
use kesher_base::json::Value;

use crate::gemini_reader_6::DEFAULT_OUTPUT_RULE;
use crate::gemini_reader_7::{output_rule_from, KESHER_CONTEXT};
use crate::gemini_reader_lists::{check_titles, truthy};
use crate::gemini_reader_refill::category_of_request;
use crate::gemini_reader_repair::Layout;
use crate::gemini_reader_state::{as_parsed, field, set, GeminiReader, Obj, ReaderStore};
use crate::js_coerce;
use crate::research_adopt::{build_batch_prompt, build_deep_prompt, BatchItem, BatchWording, DeepPrompt, MAX_BATCH};
use crate::research_tasks::with_schedule;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn research(r: &Value) -> bool {
    text(r, "kind") == "research"
}

impl<S: ReaderStore> GeminiReader<S> {
    /// `this.saved.requests[String(id)]`, when truthy, with its key.
    fn request_at(&self, id: &Value) -> Option<(String, Value)> {
        let key = js_coerce::string(id);
        let (_, r) = self.members("requests").into_iter().find(|(k, _)| *k == key)?;
        truthy(&r).then_some((key, r))
    }

    /// Writes (or with `None` drops) a record's sent mark.
    fn set_batch_at(&mut self, key: &str, r: Value, at: Option<f64>) {
        let Value::Obj(mut r) = r else { return };
        match at {
            Some(at) => set(&mut r, "batchAt", Value::number(at)),
            None => r.retain(|(k, _)| k != "batchAt"),
        }
        self.put_request(key, Value::Obj(r));
    }

    /// "Copy as one batch": one prompt for several waiting research prompts, each marked sent.
    pub fn batch(&mut self, input: &Value) -> Result<Value, String> {
        self.load();
        let mut ids: Vec<f64> = Vec::new();
        if let Some(Value::Arr(list)) = input.get("ids") {
            for n in list.iter().map(js_coerce::number) {
                if n.is_finite() && n.fract() == 0.0 && n > 0.0 && !ids.contains(&n) {
                    ids.push(n);
                }
            }
        }
        let picked: Vec<(String, Value)> = ids
            .iter()
            .filter_map(|&n| self.request_at(&Value::number(n)))
            .filter(|(_, r)| research(r) && !r.get("deep").is_some_and(truthy) && text(r, "status") != "done")
            .take(MAX_BATCH)
            .collect();
        if picked.len() < 2 {
            return Err("Pick at least two waiting research prompts.".to_owned());
        }
        let items: Vec<BatchItem> = picked
            .iter()
            .map(|(_, r)| BatchItem { id: r.get("id").and_then(Value::as_f64).unwrap_or_default() as i64, title: text(r, "title").to_owned(), topic: text(r, "topic").to_owned() })
            .collect();
        let (dir, repo) = self.target();
        let log = Layout::new(&dir, repo).log;
        let file = log.parent().map(|p| p.join("GEMINI_RESEARCH_PROMPTS.md")).and_then(|p| self.store.read(&p)).unwrap_or_default();
        let mut rule = output_rule_from(&file);
        if rule.is_empty() {
            rule = DEFAULT_OUTPUT_RULE.to_owned();
        }
        let prefix = field(&self.saved, "settings").and_then(|s| s.get("prefix")).and_then(Value::as_str).unwrap_or_default().to_owned();
        let prompt = build_batch_prompt(&items, &BatchWording { prefix: &prefix, context: KESHER_CONTEXT, rule: js::head(&rule, 3000) });
        let at = self.store.now();
        let mut out_ids = Vec::new();
        for (item, (key, r)) in items.iter().zip(picked) {
            out_ids.push(Value::number(item.id as f64));
            self.set_batch_at(&key, r, Some(at));
        }
        self.save()?;
        let prompt = match input.get("time").and_then(Value::as_str) {
            Some(time) => with_schedule(&prompt, time),
            None => prompt,
        };
        Ok(as_parsed(Value::Obj(vec![("prompt".to_owned(), Value::text(prompt)), ("ids".to_owned(), Value::Arr(out_ids))])))
    }

    /// The research prompts a "Copy many for Gemini" batch may take, with the context and the output rule.
    pub fn batch_source(&mut self) -> Result<Value, String> {
        self.load();
        check_titles(&self.saved)?;
        let chats = self.chat_records();
        let rule = self.output_rule();
        let mut items = Vec::new();
        for (_, r) in self.members("requests") {
            if !research(&r) {
                continue;
            }
            let status = self.status_of(&r, &chats);
            let sent_at = r.get("batchAt").filter(|v| truthy(v));
            if !(status == "not-sent" || status == "sent" || (status == "scheduled" && sent_at.is_some())) {
                continue;
            }
            let deep = r.get("deep").is_some_and(truthy);
            let mut entry: Obj = Vec::new();
            for key in ["id", "title", "topic"] {
                if let Some(v) = r.get(key) {
                    set(&mut entry, key, v.clone());
                }
            }
            set(&mut entry, "category", Value::text(category_of_request(&r)));
            set(&mut entry, "deep", Value::Bool(deep));
            if let Some(at) = sent_at {
                set(&mut entry, "sentAt", at.clone());
            }
            let prompt = if deep {
                let id = r.get("id").and_then(Value::as_f64).unwrap_or_default() as i64;
                build_deep_prompt(&DeepPrompt { id, title: text(&r, "title"), topic: text(&r, "topic"), context: KESHER_CONTEXT, rule: &rule })
            } else {
                format!("Research topic: {}", text(&r, "topic"))
            };
            set(&mut entry, "prompt", Value::text(prompt));
            items.push(Value::Obj(entry));
        }
        let out = [("items", Value::Arr(items)), ("context", Value::text(KESHER_CONTEXT)), ("rule", Value::text(rule))];
        Ok(as_parsed(Value::Obj(out.map(|(k, v)| (k.to_owned(), v)).into())))
    }

    /// Of some research prompts, those that are done or no longer exist.
    pub fn batch_done(&mut self, ids: &[Value]) -> Result<Vec<Value>, String> {
        self.load();
        check_titles(&self.saved)?;
        let chats = self.chat_records();
        Ok(ids
            .iter()
            .filter(|id| self.request_at(id).is_none_or(|(_, r)| !research(&r) || self.status_of(&r, &chats) == "done"))
            .cloned()
            .collect())
    }

    /// Marks research prompts as sent in a batch; how many were marked.
    pub fn mark_batch_sent(&mut self, ids: &[Value]) -> Result<usize, String> {
        self.load();
        let at = self.store.now();
        let mut n = 0;
        for id in ids {
            if let Some((key, r)) = self.request_at(id).filter(|(_, r)| research(r) && text(r, "status") != "done") {
                self.set_batch_at(&key, r, Some(at));
                n += 1;
            }
        }
        if n > 0 {
            self.save()?;
        }
        Ok(n)
    }

    /// Puts research prompts back to "not sent"; how many were put back.
    pub fn unmark_batch_sent(&mut self, ids: &[Value]) -> Result<usize, String> {
        self.load();
        let mut n = 0;
        for id in ids {
            let found = self.request_at(id).filter(|(_, r)| research(r) && text(r, "status") != "done" && r.get("batchAt").is_some_and(truthy));
            if let Some((key, r)) = found {
                self.set_batch_at(&key, r, None);
                n += 1;
            }
        }
        if n > 0 {
            self.save()?;
            self.store.agents_changed();
        }
        Ok(n)
    }

    /// "Read from here" for one standing chat: its next read only marks the page as read.
    pub fn mega_read_from_here(&mut self, id: &Value) -> Result<(), String> {
        self.load();
        let id = js_coerce::string(id);
        if !(1..=64).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
            return Err("No such chat.".to_owned());
        }
        let mut mega = self.members("mega");
        // JavaScript sets the prototype for this key instead of a member.
        if id != "__proto__" {
            set(&mut mega, &id, Value::text("from-here"));
        }
        set(&mut self.saved, "mega", Value::Obj(mega));
        self.save()
    }
}
