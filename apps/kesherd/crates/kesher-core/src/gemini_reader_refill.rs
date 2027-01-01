//! `GeminiReader`'s research queue refill (`queueState`, `refillState`, `refill`, `libraryTopics`, `outputRule`,
//! `waitingPrompts`, `leaks`). Library only: nothing calls it yet.

use kesher_base::json::Value;

use crate::gemini_reader_2::MAX_WAITING_PROMPTS;
use crate::gemini_reader_6::DEFAULT_OUTPUT_RULE;
use crate::gemini_reader_7::{output_rule_from, KESHER_CONTEXT};
use crate::gemini_reader_files::FilesStore;
use crate::gemini_reader_repair::Layout;
use crate::gemini_reader_state::{field, set, GeminiReader, ReaderStore};
use crate::leak_guard::{find_leaks, looks_fake_key, Context, Kind};
use crate::research_queue::{self, Queue, Waiting};
use crate::research_refill::{category_order, clean_refill, clean_topic, next_topics_prompt, open_category_ids, refill_plan, skipped_for_research, work_list_research, PlanInput, RefillCandidate, RefillState, TakenTopic, NEXT_REF, REFILL, REFILL_DEFAULTS};
use crate::research_tasks::same_task;
use crate::tasks::task_file::{classify_category, CATEGORIES};

/// What the refill needs beyond the report files.
pub trait RefillStore: FilesStore {
    /// Minutes the local clock is ahead of UTC at a time.
    fn offset_minutes(&self, ms: f64) -> f64;
    /// The work list used when the folder has none; empty when none is wired.
    fn work_list(&mut self) -> String {
        String::new()
    }
    /// The work waiting for research.
    fn research_waits(&mut self) -> Vec<String> {
        Vec::new()
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// JavaScript truthiness.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Str(s) => !s.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
        _ => v.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
    }
}

/// `Date.parse("YYYY-MM-DDT12:00:00")` as if it were UTC; `None` where JavaScript gives `NaN`.
fn noon(date: &str) -> Option<f64> {
    let b = date.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let num = |s: &str| s.bytes().all(|c| c.is_ascii_digit()).then(|| s.parse::<i64>().ok()).flatten();
    let (y, m, d) = (num(&date[..4])?, num(&date[5..7])?, num(&date[8..])?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    Some((days * 86_400_000 + 43_200_000) as f64)
}

/// A report file's topic: its name without `.md`, a leading date (and `gemini-`), dashes and underscores as spaces.
fn file_topic(name: &str) -> Option<(String, Option<&str>)> {
    let stem = name.strip_suffix(".md")?;
    let rest = stem.strip_prefix("gemini-").unwrap_or(stem);
    let dated = rest.get(..10).filter(|d| d.bytes().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == b'-' } else { c.is_ascii_digit() }));
    let topic = dated.and_then(|d| rest[10..].strip_prefix('-').filter(|t| !t.is_empty() && !t.contains(['\n', '\r', '\u{2028}', '\u{2029}'])).map(|t| (t, d)));
    let (topic, date) = topic.map_or((stem, None), |(t, d)| (t, Some(d)));
    let mut spaced = String::new();
    let mut dash = false;
    for c in topic.chars() {
        if c == '-' || c == '_' {
            if !dash {
                spaced.push(' ');
            }
            dash = true;
        } else {
            spaced.push(c);
            dash = false;
        }
    }
    Some((spaced, date))
}

/// `categoryOfRequest`: the request's own category, else the guess from its topic.
pub(crate) fn category_of_request(r: &Value) -> String {
    match Some(text(r, "category")).filter(|c| CATEGORIES.contains(c)) {
        Some(c) => c.to_owned(),
        None => classify_category(text(r, "topic"), text(r, "ref"), "").to_owned(),
    }
}

/// What the queue's other methods share; it needs the reader's files only.
impl<S: ReaderStore> GeminiReader<S> {
    pub(crate) fn queue_state(&self) -> Queue {
        research_queue::clean(field(&self.saved, "queue").unwrap_or(&Value::Null))
    }

    pub(crate) fn refill_state(&self) -> RefillState {
        field(&self.saved, "refill").map_or(REFILL_DEFAULTS, clean_refill)
    }

    /// The privacy scan of anything about to leave; a text that cannot be checked counts as a leak.
    pub fn leaks(&self, text: &str) -> bool {
        find_leaks(text, &Context::default()).map_or(true, |hits| hits.iter().any(|h| !(h.kind == Kind::Key && looks_fake_key(&text[h.start..h.end]))))
    }

    /// The common output rule every queued prompt ends with.
    pub fn output_rule(&mut self) -> String {
        let (dir, repo) = self.target();
        let log = Layout::new(&dir, repo).log;
        let file = log.parent().map(|p| p.join("GEMINI_RESEARCH_PROMPTS.md")).and_then(|p| self.store.read(&p)).unwrap_or_default();
        let rule = output_rule_from(&file);
        let rule = kesher_base::js::head(kesher_base::js::trim(&rule), 3000);
        if rule.is_empty() { DEFAULT_OUTPUT_RULE.to_owned() } else { rule.to_owned() }
    }

    /// The waiting research prompts (not sent anywhere, not done), each with its own text.
    pub fn waiting_prompts(&mut self) -> Vec<Waiting> {
        let chats = self.chat_records();
        self.members("requests")
            .iter()
            .filter(|(_, r)| text(r, "kind") == "research" && !r.get("deep").is_some_and(truthy) && self.status_of(r, &chats) == "not-sent")
            .map(|(_, r)| {
                let (title, topic) = (text(r, "title"), text(r, "topic"));
                Waiting {
                    id: r.get("id").and_then(Value::as_f64).unwrap_or(0.0) as u64,
                    title: title.to_owned(),
                    prompt: format!("{title}\n\nResearch topic: {topic}\n\nContext: {KESHER_CONTEXT}"),
                    category: Some(category_of_request(r)),
                }
            })
            .collect()
    }
}

impl<S: RefillStore> GeminiReader<S> {
    /// The research library's report topics, by file name (dated names count as done that day).
    pub fn library_topics(&mut self) -> Vec<TakenTopic> {
        let dir = self.research_dir();
        let mut names = self.store.list(&dir);
        names.sort();
        names.retain(|n| n.ends_with(".md"));
        let from = names.len().saturating_sub(500);
        names[from..]
            .iter()
            .filter_map(|n| file_topic(n))
            .map(|(topic, date)| {
                let done_at = date.and_then(noon).map(|local| local - self.store.offset_minutes(local) * 60_000.0);
                TakenTopic { topic, done_at }
            })
            .collect()
    }

    /// Makes new research prompts when few wait. How many were made. `&mut self` keeps it one at a time.
    pub fn refill(&mut self) -> Result<usize, String> {
        self.load();
        let now = self.store.now();
        let q = self.queue_state();
        let prompts = self.waiting_prompts();
        let waiting = research_queue::order(&q, &prompts).into_iter().filter(|w| !q.paused.contains(&w.id) && !self.leaks(&w.prompt)).count() as f64;
        let state = self.refill_state();
        if !state.on || !q.on || waiting >= REFILL.low {
            let plan = refill_plan(&PlanInput { waiting, state, now, candidates: Vec::new(), taken: Vec::new(), queue_on: q.on, open_categories: Vec::new() });
            self.keep_refill(&plan.state, plan.state.added_today, None);
            self.save()?;
            return Ok(0);
        }
        let (dir, repo) = self.target();
        let mut list = self.store.read(&Layout::new(&dir, repo).work_list).unwrap_or_default();
        if kesher_base::js::trim(&list).is_empty() {
            list = self.store.work_list();
        }
        let proposed = |topic: &str, reference: &str, source: &str| {
            let topic = clean_topic(topic);
            (!topic.is_empty()).then(|| RefillCandidate { topic, reference: reference.to_owned(), source: source.to_owned(), category: None })
        };
        let waits = self.store.research_waits();
        let mut candidates = work_list_research(&list);
        candidates.extend(skipped_for_research(&list));
        candidates.extend(waits.iter().filter_map(|t| proposed(t, "inbox", "waiting")));
        candidates.extend(state.next.iter().filter_map(|t| proposed(t, "proposed next", "next")));
        let requests = self.members("requests");
        // Nothing left to research from the lists: one "what to research next" prompt, unless one already waits.
        if !requests.iter().any(|(_, r)| text(r, "ref") == NEXT_REF && text(r, "status") != "done") {
            candidates.push(RefillCandidate { topic: next_topics_prompt(&category_order(&list)), reference: NEXT_REF.to_owned(), source: "plan".to_owned(), category: None });
        }
        let mut taken: Vec<TakenTopic> = requests
            .iter()
            .filter(|(_, r)| text(r, "kind") == "research" && text(r, "ref") != NEXT_REF)
            .map(|(_, r)| {
                let done = text(r, "status") == "done";
                let done_at = done.then(|| r.get("doneAt").filter(|v| **v != Value::Null).or_else(|| r.get("at")).and_then(Value::as_f64)).flatten();
                TakenTopic { topic: text(r, "topic").to_owned(), done_at }
            })
            .collect();
        taken.extend(self.library_topics());
        let plan = refill_plan(&PlanInput { waiting, state: state.clone(), now, candidates, taken: taken.clone(), queue_on: q.on, open_categories: open_category_ids(&list) });
        let mut made = 0;
        for c in &plan.add {
            // The privacy scan runs again before anything leaves; a topic it would hold is not made at all.
            if self.leaks(&c.topic) {
                continue;
            }
            if self.asked_count() >= MAX_WAITING_PROMPTS {
                break;
            }
            let mut input = vec![("topic".to_owned(), Value::text(c.topic.clone())), ("ref".to_owned(), Value::text(c.reference.clone()))];
            if let Some(category) = c.category.as_ref().filter(|c| !c.is_empty()) {
                input.push(("category".to_owned(), Value::text(category.clone())));
            }
            self.make_prompt(&Value::Obj(input))?;
            made += 1;
        }
        // Proposed topics made into prompts (or already taken) leave the list.
        let left: Vec<String> = state
            .next
            .iter()
            .filter(|t| {
                let c = clean_topic(t);
                !c.is_empty() && !plan.add.iter().any(|a| a.source == "next" && a.topic == c) && !taken.iter().any(|x| same_task(&x.topic, &c))
            })
            .cloned()
            .collect();
        let added = plan.state.added_today - (plan.add.len() - made) as f64;
        self.keep_refill(&plan.state, added, Some(left));
        self.save()?;
        if made > 0 {
            self.store.log(&format!("research refill: {made} new prompt(s)"));
        }
        Ok(made)
    }

    /// Spreads the plan's state onto the saved one (`{...state, day, addedToday, lastCheckAt, next}`).
    fn keep_refill(&mut self, state: &RefillState, added: f64, next: Option<Vec<String>>) {
        let strings = |a: &[String]| Value::Arr(a.iter().map(|t| Value::text(t.clone())).collect());
        let mut saved = match field(&self.saved, "refill") {
            Some(Value::Obj(o)) => o.clone(),
            _ => vec![("on".to_owned(), Value::Bool(state.on)), ("day".to_owned(), Value::text("")), ("addedToday".to_owned(), Value::number(0.0)), ("next".to_owned(), strings(&state.next))],
        };
        set(&mut saved, "day", Value::text(state.day.clone()));
        set(&mut saved, "addedToday", Value::number(added));
        if let Some(at) = state.last_check_at {
            set(&mut saved, "lastCheckAt", Value::number(at));
        }
        if let Some(next) = next {
            set(&mut saved, "next", strings(&next));
        }
        set(&mut self.saved, "refill", Value::Obj(saved));
    }
}
