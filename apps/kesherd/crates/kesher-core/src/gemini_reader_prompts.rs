//! `GeminiReader` (R249): `makePrompt`, `recentResearch`, `askedCount`, `chatRecords` and `statusOf` of
//! `packages/core/src/gemini-reader.ts`. A library: nothing calls it yet.

use std::path::Path;

use kesher_base::js;
use kesher_base::json::Value;

use crate::gemini_reader_2::MAX_WAITING_PROMPTS;
use crate::gemini_reader_7::{build_prompt, output_rule_from};
use crate::gemini_reader_state::{as_parsed, field, set, GeminiReader, Obj, ReaderStore};
use crate::js_coerce;
use crate::research_adopt::is_deep_topic;
use crate::research_tasks::{prompt_id_of, prompt_status, ChatRecord};
use crate::tasks::task_file::{classify_category, CATEGORIES};

/// `oneLine`: the value as one line, without invisible marks and leading Markdown marks, cut to `max`.
fn one_line(v: Option<&Value>, max: usize) -> String {
    let text = v.filter(|v| **v != Value::Null).map(js_coerce::string).unwrap_or_default();
    let kept: String = text.chars().filter(|c| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')).collect();
    let line = js::one_space(&kept);
    let line = js::trim(&line).trim_start_matches(|c: char| matches!(c, '#' | '>' | '*' | '-') || c.is_whitespace());
    js::head(line, max).to_owned()
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

impl<S: ReaderStore> GeminiReader<S> {
    /// The members of one of the state's objects, in order.
    pub(crate) fn members(&self, key: &str) -> Obj {
        match field(&self.saved, key) {
            Some(Value::Obj(m)) => m.clone(),
            _ => Vec::new(),
        }
    }

    /// How many prompts have no Gemini result yet.
    pub fn asked_count(&self) -> usize {
        self.members("requests").iter().filter(|(_, r)| text(r, "status") == "asked").count()
    }

    /// Makes a prompt for a new Gemini chat and gives it the next id.
    pub fn make_prompt(&mut self, input: &Value) -> Result<Value, String> {
        self.load();
        let plan = input.get("kind").and_then(Value::as_str) == Some("plan");
        let topic = one_line(input.get("topic"), 300);
        if !plan && topic.is_empty() {
            return Err("Say what to research.".to_owned());
        }
        if self.asked_count() >= MAX_WAITING_PROMPTS {
            return Err(format!("{MAX_WAITING_PROMPTS} prompts are already waiting for their Gemini chat; wait for the reader or clear some first."));
        }
        let id = field(&self.saved, "counter").and_then(Value::as_f64).unwrap_or_default() + 1.0;
        set(&mut self.saved, "counter", Value::number(id));
        let (dir, repo) = self.target();
        let docs = if repo { dir.join("docs") } else { dir };
        let file = self.store.read(&Path::new(&docs).join("GEMINI_RESEARCH_PROMPTS.md")).unwrap_or_default();
        let rule = output_rule_from(&file);
        let deep = !plan && is_deep_topic(&topic, input.get("deep"));
        let made = build_prompt(id as i64, plan, &topic, Some(&rule), deep);
        let reference = one_line(input.get("ref"), 120);
        let category = match input.get("category").and_then(Value::as_str).filter(|c| CATEGORIES.contains(c)) {
            Some(c) => c.to_owned(),
            None => classify_category(&topic, &reference, "").to_owned(),
        };
        let mut request: Obj = Vec::new();
        set(&mut request, "id", Value::number(id));
        set(&mut request, "kind", Value::text(if plan { "plan" } else { "research" }));
        set(&mut request, "title", Value::text(made.title.clone()));
        set(&mut request, "topic", Value::text(topic));
        if !reference.is_empty() {
            set(&mut request, "ref", Value::text(reference));
        }
        set(&mut request, "category", Value::text(category));
        if deep {
            set(&mut request, "deep", Value::Bool(true));
        }
        set(&mut request, "at", Value::number(self.store.now()));
        set(&mut request, "status", Value::text("asked"));
        let mut requests = self.members("requests");
        set(&mut requests, &js_coerce::string(&Value::number(id)), Value::Obj(request));
        let Value::Obj(mut requests) = as_parsed(Value::Obj(requests)) else { return Err("requests".to_owned()) };
        // Done requests are forgotten after 200; the counter never goes back.
        let mut over = requests.len().saturating_sub(200);
        requests.retain(|(_, r)| {
            let drop = over > 0 && text(r, "status") == "done";
            over -= usize::from(drop);
            !drop
        });
        set(&mut self.saved, "requests", Value::Obj(requests));
        self.save()?;
        self.store.agents_changed();
        Ok(Value::Obj([("id", Value::number(id)), ("title", Value::text(made.title)), ("prompt", Value::text(made.prompt)), ("deep", Value::Bool(deep))].map(|(k, v)| (k.to_owned(), v)).into()))
    }

    /// The newest prompt with the same topic made lately and not removed.
    pub fn recent_research(&mut self, topic: &Value, within_ms: f64, want: &Value) -> Option<Value> {
        self.load();
        let norm = |t: &str| js::trim(&js::one_space(t)).to_lowercase();
        let wanted = norm(&one_line(Some(topic), 300));
        if wanted.is_empty() {
            return None;
        }
        let wanted_ref = one_line(want.get("ref"), 120);
        let removed = match field(&self.saved, "queue").and_then(|q| q.get("removed")) {
            Some(Value::Arr(ids)) => ids.clone(),
            _ => Vec::new(),
        };
        let since = self.store.now() - within_ms;
        let deep_only = want.get("deep") == Some(&Value::Bool(true));
        let mut found: Vec<Value> = self
            .members("requests")
            .into_iter()
            .map(|(_, r)| r)
            .filter(|r| {
                text(r, "kind") == "research" && number(r, "at") >= since && !removed.iter().any(|x| x.as_f64() == Some(number(r, "id"))) && norm(text(r, "topic")) == wanted && text(r, "ref") == wanted_ref && (!deep_only || r.get("deep") == Some(&Value::Bool(true)))
            })
            .collect();
        found.sort_by(|a, b| number(b, "id").total_cmp(&number(a, "id")));
        let first = found.first()?;
        let out = [("id", Value::number(number(first, "id"))), ("title", Value::text(text(first, "title"))), ("deep", Value::Bool(first.get("deep") == Some(&Value::Bool(true))))];
        Some(Value::Obj(out.map(|(k, v)| (k.to_owned(), v)).into()))
    }

    /// The recognised KesherAI chats, newest first: ids, titles and state only.
    pub fn chat_records(&mut self) -> Vec<Value> {
        self.load();
        let marks = self.members("marks");
        let mut out: Obj = Vec::new();
        let mut add = |id: &str, title: &str, at: Option<&Value>, extra: Vec<(&str, Value)>| {
            let mut record: Obj = Vec::new();
            set(&mut record, "id", Value::text(id));
            set(&mut record, "title", Value::text(js::head(title, 200)));
            if let Some(at) = at {
                set(&mut record, "at", at.clone());
            }
            if let Some(req) = prompt_id_of(title) {
                set(&mut record, "reqId", Value::number(req as f64));
            }
            for (k, v) in extra {
                set(&mut record, k, v);
            }
            if let Some(mark) = field(&marks, id).and_then(Value::as_str).filter(|m| !m.is_empty()) {
                set(&mut record, "mark", Value::text(mark));
            }
            set(&mut out, id, Value::Obj(record));
        };
        for (id, probe) in self.members("probed") {
            let seen_as = text(&probe, "as");
            if !seen_as.is_empty() {
                add(&id, seen_as, probe.get("at"), Vec::new());
            }
        }
        for (id, memo) in self.members("chats") {
            let file = text(&memo, "file");
            let mut extra = Vec::new();
            if memo.get("scheduled") == Some(&Value::Bool(true)) && file.is_empty() {
                extra.push(("scheduled", Value::Bool(true)));
            }
            if !file.is_empty() {
                extra.push(("file", Value::text(file)));
            }
            add(&id, text(&memo, "title"), memo.get("readAt"), extra);
        }
        let mut records: Vec<Value> = out.into_iter().map(|(_, r)| r).collect();
        records.sort_by(|a, b| number(b, "at").partial_cmp(&number(a, "at")).unwrap_or(std::cmp::Ordering::Equal));
        records
    }

    /// Where one request stands, given the chat records.
    pub fn status_of(&self, request: &Value, chats: &[Value]) -> &'static str {
        let records: Vec<ChatRecord> = chats
            .iter()
            .map(|c| ChatRecord {
                id: text(c, "id").to_owned(),
                title: text(c, "title").to_owned(),
                req_id: c.get("reqId").and_then(Value::as_f64).map(|x| x as u64),
                at: number(c, "at"),
                scheduled: c.get("scheduled") == Some(&Value::Bool(true)),
                file: c.get("file").and_then(Value::as_str).map(str::to_owned),
                mark: c.get("mark").and_then(Value::as_str).map(str::to_owned),
            })
            .collect();
        let id = number(request, "id");
        let status = prompt_status(id as u64, text(request, "status") == "done", &records);
        if status != "not-sent" {
            return status;
        }
        let in_mega = self.members("mega").iter().any(|(_, m)| m.as_str() != Some("from-here") && matches!(m.get("pending"), Some(Value::Arr(p)) if p.iter().any(|p| number(p, "id") == id)));
        if in_mega {
            return "scheduled";
        }
        let batched = request.get("batchAt").is_some_and(|v| v.as_f64().is_some_and(|x| x != 0.0));
        if batched { "sent" } else { status }
    }
}
