//! `GeminiReader` (R253): `agentQueue`, `setPromptCategory`, `configureAgents`, `setAgentAddress`, `connectorAddress` and
//! `queueAction` of `packages/core/src/gemini-reader.ts`, with the agents' prompt texts of
//! `packages/shared/src/research-agents.ts`. A library: nothing calls it yet.

use kesher_base::js;
use kesher_base::json::Value;

use crate::gemini_reader_lists::{check_titles, truthy};
use crate::gemini_reader_refill::RefillStore;
use crate::gemini_reader_state::{as_parsed, field, queue_value, set, GeminiReader, Obj, ReaderStore};
use crate::js_coerce;
use crate::js_exp::exp;
use crate::research_queue::{self, Act, Queue};
use crate::research_refill::{day_of, REFILL, REFILL_DEFAULTS};
use crate::tasks::task_file::{classify_category, CATEGORIES};

/// When each agent's scheduled action runs, by letter (`AGENT_RUN_HOURS`).
const RUN_HOURS: [&str; 4] = ["02:00", "08:00", "14:00", "20:00"];
/// Pulls one run makes at most.
const RUN_PULLS: u32 = 3;
/// The batch size the copied prompts ask for.
const BATCH: u32 = 3;
const LETTERS: &str = "ABCDEFGH";
const ACTIONS: [(&str, Act); 7] = [("up", Act::Up), ("down", Act::Down), ("top", Act::Top), ("pause", Act::Pause), ("resume", Act::Resume), ("remove", Act::Remove), ("restore", Act::Restore)];
const BAD_ADDRESS: &str = "Paste the Gemini connector address: https://<hub>/mcp/gemini/<secret> (Settings \u{203a} Kesher Cloud \u{203a} Gemini connector).";

/// What another queue offers the agents: its prompts, as given, and their common ending.
pub struct Offer {
    pub items: Vec<Value>,
    pub ending: String,
}

/// What the reader's agents need from outside. The queue methods may stay as they are: nothing is offered.
pub trait AgentHooks {
    /// Minutes the local clock is ahead of UTC at a time.
    fn offset_minutes(&self, ms: f64) -> f64;
    /// `designQueue`; `None` when it is not wired or failed. `done` are the designs already saved.
    fn design_queue(&mut self, _done: &[Value], _leaks: &dyn Fn(&str) -> bool) -> Option<Offer> {
        None
    }
    /// `codeQueue`.
    fn code_queue(&mut self, _leaks: &dyn Fn(&str) -> bool) -> Option<Offer> {
        None
    }
    /// `codeLeases`: the code queue's lease events.
    fn code_leases(&mut self, _events: &[Value]) {}
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

fn run_hour(agent: char) -> &'static str {
    RUN_HOURS[LETTERS.find(agent).unwrap_or(0) % RUN_HOURS.len()]
}

/// `pullUrl`: the agent's plain-text pull address, from the Gemini connector's address.
fn pull_url(address: &str, agent: char) -> Option<String> {
    let m = exp!(r"^(https:\/\/[^\s/?#]+)\/mcp\/gemini\/([\w-]{16,128})$").exec(js::trim(address))?;
    Some(format!("{}/g/{}/{agent}", m.get(1)?, m.get(2)?))
}

fn schedule_head(agent: char) -> String {
    format!("Schedule this task: run it every day at {} (Israel time). Title each chat exactly: KesherAI agent {agent}.", run_hour(agent))
}

fn schedule_pull_prompt(agent: char, url: &str) -> String {
    [
        schedule_head(agent),
        format!("Open this link: {url} . Do the research it describes now, thoroughly (many searches, at least 15 sources), and write the WHOLE report here in this chat, following its format exactly, starting with the line it gives."),
        "If the link says idle, reply only \"idle\".".to_owned(),
        format!("Then do it again up to {RUN_PULLS} times (open the link again for the next one)."),
    ]
    .join(" ")
}

fn schedule_prompt(agent: char) -> String {
    [
        schedule_head(agent),
        format!("Each run repeats up to {RUN_PULLS} times: call the KesherAI connector tool kesher_next_research with agent \"{agent}\"."),
        format!("If it returns a prompt, do that research fully and submit it with kesher_submit_research (with its research_id and agent \"{agent}\"), then repeat."),
        "If it returns idle (the queue is empty), stop at once and reply only \"idle\".".to_owned(),
    ]
    .join(" ")
}

fn schedule_batch_pull_prompt(agent: char, url: &str) -> String {
    [
        schedule_head(agent),
        format!("Open this link: {url}?n={BATCH} . It gives up to {BATCH} researches. Do each of them now, thoroughly (many searches, at least 15 sources each), and write each as a separate, WHOLE report here in this chat, one after another, following its format exactly and starting with the lines it gives. No merging, no shortening."),
        "If the link says idle, reply only \"idle\".".to_owned(),
    ]
    .join(" ")
}

fn manual_batch_prompt(agent: char) -> String {
    [
        format!("Call the KesherAI connector tool kesher_next_research with agent \"{agent}\" and count {BATCH}."),
        "Do every research it returns fully (many searches, at least 15 sources each) and write each as a separate, complete report: no merging, no shortening.".to_owned(),
        format!("When all are done, call kesher_submit_research once with agent \"{agent}\" and reports: one entry per research with its research_id, the title exactly as given, report_markdown, sources and tasks."),
        "If it returns idle, reply only \"idle\".".to_owned(),
    ]
    .join(" ")
}

impl<S: ReaderStore> GeminiReader<S> {
    /// A list of the saved state, empty when it is not there.
    pub(crate) fn list_of(&self, key: &str) -> Vec<Value> {
        match field(&self.saved, key) {
            Some(Value::Arr(items)) => items.clone(),
            _ => Vec::new(),
        }
    }

    /// `this.saved.queue = q`, keeping what [`Queue`] does not hold: the order of the agents' log, and an
    /// `emptyTold: false`. `keep_keys` also keeps the order inside each log entry (`cleanQueue` would not);
    /// `touched` are log members about to be written, in the order JavaScript adds them.
    pub(crate) fn set_queue(&mut self, q: &Queue, keep_keys: bool, touched: &[(String, &'static str)]) {
        let old = field(&self.saved, "queue").cloned().unwrap_or(Value::Null);
        let Value::Obj(mut next) = queue_value(q) else { return };
        if let Some(Value::Obj(log)) = next.iter().find(|(k, _)| k == "log").map(|(_, v)| v.clone()) {
            let mut shape: Vec<(String, Vec<String>)> = match old.get("log") {
                Some(Value::Obj(m)) => m.iter().map(|(k, v)| (k.clone(), match v { Value::Obj(e) => e.iter().map(|(k, _)| k.clone()).collect(), _ => Vec::new() })).collect(),
                _ => Vec::new(),
            };
            for (agent, key) in touched {
                let i = shape.iter().position(|(a, _)| a == agent).unwrap_or_else(|| {
                    shape.push((agent.clone(), Vec::new()));
                    shape.len() - 1
                });
                if !shape[i].1.iter().any(|k| k == key) {
                    shape[i].1.push((*key).to_owned());
                }
            }
            let mut ordered: Obj = Vec::new();
            for (agent, keys) in &shape {
                let Some((_, entry)) = log.iter().find(|(k, _)| k == agent) else { continue };
                let entry = match entry {
                    Value::Obj(e) if keep_keys => {
                        let mut e = e.clone();
                        e.sort_by_key(|(k, _)| keys.iter().position(|x| x == k).unwrap_or(keys.len()));
                        Value::Obj(e)
                    }
                    other => other.clone(),
                };
                ordered.push((agent.clone(), entry));
            }
            for (agent, entry) in log {
                if !ordered.iter().any(|(k, _)| *k == agent) {
                    ordered.push((agent, entry));
                }
            }
            set(&mut next, "log", Value::Obj(ordered));
        }
        if keep_keys && q.empty_told != Some(true) && (q.empty_told == Some(false) || old.get("emptyTold") == Some(&Value::Bool(false))) {
            set(&mut next, "emptyTold", Value::Bool(false));
        }
        set(&mut self.saved, "queue", Value::Obj(next));
    }

    /// `this.refillState()` as the saved object.
    fn refill_object(&self) -> Obj {
        match field(&self.saved, "refill") {
            Some(Value::Obj(o)) => o.clone(),
            _ => match REFILL_DEFAULTS.to_value(false) {
                Value::Obj(o) => o,
                _ => Vec::new(),
            },
        }
    }

    /// The research tab's "Agents" card and queue.
    pub fn agent_queue(&mut self, hooks: &mut dyn AgentHooks) -> Result<Value, String> {
        self.load();
        check_titles(&self.saved)?;
        let q = self.queue_state();
        let waiting = self.waiting_prompts();
        let queue = research_queue::order(&q, &waiting);
        let now = self.store.now();
        let mut on = q.clone();
        on.on = true;
        let (_, held) = research_queue::outbox(&on, &queue, "", &|t| self.leaks(t), "x", now);
        let done = self.list_of("designDone");
        let offer = hooks.design_queue(&done, &|t| self.leaks(t));
        let designs = offer.as_ref().map_or_else(Vec::new, |o| {
            o.items
                .iter()
                .map(|d| {
                    let mut entry: Obj = Vec::new();
                    for key in ["id", "title"] {
                        if let Some(v) = d.get(key) {
                            set(&mut entry, key, v.clone());
                        }
                    }
                    let prompt = text(d, "prompt");
                    let prompt = if o.ending.is_empty() { prompt.to_owned() } else { format!("{prompt}\n\n{}", o.ending) };
                    set(&mut entry, "prompt", Value::text(prompt));
                    Value::Obj(entry)
                })
                .collect()
        });
        let logs = field(&self.saved, "queue").and_then(|v| v.get("log")).cloned().unwrap_or(Value::Null);
        let slots = research_queue::slots(&q, now).into_iter().map(|s| {
            let mut slot = vec![("agent", Value::text(s.agent.clone())), ("state", Value::text(if s.working.is_some() { "working" } else { "idle" }))];
            if let Some((id, l)) = s.working {
                slot.extend([("id", Value::number(js_coerce::number(&Value::text(id)))), ("title", Value::text(l.title)), ("since", Value::number(l.at)), ("until", Value::number(l.until))]);
            }
            let mut slot: Obj = slot.into_iter().map(|(k, v)| (k.to_owned(), v)).collect();
            if let Some(Value::Obj(log)) = logs.get(&s.agent) {
                for (k, v) in log {
                    set(&mut slot, k, v.clone());
                }
            }
            Value::Obj(slot)
        });
        let slots: Vec<Value> = slots.collect();
        let requests = self.members("requests");
        let items = queue.iter().map(|w| {
            let state = research_queue::item_state(&q, w.id, &held, now);
            let r = requests.iter().find(|(k, _)| *k == w.id.to_string()).map(|(_, r)| r);
            let mut item = vec![("id", Value::number(w.id as f64)), ("title", Value::text(w.title.clone()))];
            if let Some(topic) = r.and_then(|r| r.get("topic")) {
                item.push(("topic", topic.clone()));
            }
            item.push(("category", Value::text(w.category.clone().unwrap_or_else(|| "future".to_owned()))));
            if r.and_then(|r| r.get("categoryManual")).is_some_and(truthy) {
                item.push(("categoryManual", Value::Bool(true)));
            }
            item.push(("state", Value::text(state)));
            if let Some(l) = q.leases.get(&w.id.to_string()).filter(|_| state == "working") {
                item.extend([("agent", Value::text(l.agent.clone())), ("since", Value::number(l.at)), ("until", Value::number(l.until))]);
            }
            object(item)
        });
        let items: Vec<Value> = items.collect();
        let removed = waiting.iter().filter(|w| q.removed.contains(&w.id)).map(|w| object(vec![("id", Value::number(w.id as f64)), ("title", Value::text(w.title.clone()))])).collect();
        let address = field(&self.saved, "agentAddress").filter(|v| truthy(v)).map(js_coerce::string);
        // The scheduled action without tools opens the agent's pull address; the tool-based one stays for a manual chat.
        let prompts = LETTERS.chars().take(q.agents.clamp(1, 8) as usize).map(|agent| {
            let mut entry = vec![("agent", Value::text(agent.to_string()))];
            if let Some(url) = address.as_deref().and_then(|a| pull_url(a, agent)) {
                entry.extend([("prompt", Value::text(schedule_pull_prompt(agent, &url))), ("batch", Value::text(schedule_batch_pull_prompt(agent, &url)))]);
            }
            entry.extend([("manual", Value::text(schedule_prompt(agent))), ("manualBatch", Value::text(manual_batch_prompt(agent)))]);
            object(entry)
        });
        let prompts: Vec<Value> = prompts.collect();
        let r = self.refill_state();
        let refill = object(vec![
            ("on", Value::Bool(r.on)),
            ("addedToday", Value::number(if r.day == day_of(now + hooks.offset_minutes(now) * 60_000.0) { r.added_today } else { 0.0 })),
            ("dailyCap", Value::number(REFILL.daily_cap)),
            ("low", Value::number(REFILL.low)),
            ("fill", Value::number(REFILL.fill)),
            ("nextAt", Value::number(r.last_check_at.map_or(now, |at| at + REFILL.every_ms))),
        ]);
        Ok(as_parsed(object(vec![
            ("designs", Value::Arr(designs)),
            ("on", Value::Bool(q.on)),
            ("agents", Value::number(f64::from(q.agents))),
            ("leaseHours", Value::number(f64::from(q.lease_hours))),
            ("everyHours", Value::number(f64::from(q.every_hours))),
            ("slots", Value::Arr(slots)),
            ("queue", Value::Arr(items)),
            ("removed", Value::Arr(removed)),
            ("prompts", Value::Arr(prompts)),
            ("addressKnown", Value::Bool(address.is_some())),
            ("refill", refill),
        ])))
    }

    /// Sets a research topic's category by hand; "" goes back to the guess.
    pub fn set_prompt_category(&mut self, hooks: &mut dyn AgentHooks, id: &Value, category: &Value) -> Result<Value, String> {
        self.load();
        let Some((_, key, Value::Obj(mut r))) = self.request_of(id) else {
            return Err("No such prompt.".to_owned());
        };
        match category.as_str() {
            Some("") => {
                r.retain(|(k, _)| k != "categoryManual");
                let of = |k: &str| field(&r, k).and_then(Value::as_str).unwrap_or_default();
                let guess = classify_category(of("topic"), of("ref"), "");
                set(&mut r, "category", Value::text(guess));
            }
            Some(c) if CATEGORIES.contains(&c) => {
                set(&mut r, "category", Value::text(c));
                set(&mut r, "categoryManual", Value::Bool(true));
            }
            _ => return Err("Unknown category.".to_owned()),
        }
        self.put_request(&key, Value::Obj(r));
        self.save()?;
        self.store.agents_changed();
        self.agent_queue(hooks)
    }

    /// Keeps (or forgets, with null or "") the Gemini connector's address. Nothing is saved here.
    fn set_agent_address(&mut self, address: &Value) -> Result<(), String> {
        if *address == Value::Null || address.as_str() == Some("") {
            self.saved.retain(|(k, _)| k != "agentAddress");
            return Ok(());
        }
        let a = address.as_str().map_or("", js::trim);
        if pull_url(a, 'A').is_none() {
            return Err(BAD_ADDRESS.to_owned());
        }
        set(&mut self.saved, "agentAddress", Value::text(a));
        Ok(())
    }

    /// The Gemini connector was made (its address) or revoked (`None`).
    pub fn connector_address(&mut self, address: Option<&str>) -> Result<(), String> {
        self.load();
        self.set_agent_address(&address.map_or(Value::Null, Value::text))?;
        self.save()
    }

    /// One queue action on a waiting prompt.
    pub fn queue_action(&mut self, hooks: &mut dyn AgentHooks, id: &Value, action: &Value) -> Result<Value, String> {
        self.load();
        let Some(&(_, act)) = ACTIONS.iter().find(|(name, _)| action.as_str() == Some(name)) else {
            return Err(format!("action must be one of {}.", ACTIONS.map(|(name, _)| name).join(", ")));
        };
        let Some((n, ..)) = self.request_of(id).filter(|(n, ..)| n.fract() == 0.0) else {
            return Err("No such prompt.".to_owned());
        };
        check_titles(&self.saved)?;
        let q = self.queue_state();
        let current: Vec<u64> = research_queue::order(&q, &self.waiting_prompts()).iter().map(|w| w.id).collect();
        // A number that is not a prompt id the queue keeps (zero or less) never reaches the lists.
        let next = if n > 0.0 { research_queue::act(&q, &current, n as u64, act) } else { q };
        self.set_queue(&next, true, &[]);
        self.save()?;
        self.store.agents_changed();
        self.agent_queue(hooks)
    }
}

impl<S: RefillStore> GeminiReader<S> {
    /// The agents' settings: on/off, how many, lease hours, how often their scheduled actions run.
    pub fn configure_agents(&mut self, hooks: &mut dyn AgentHooks, input: &Value) -> Result<Value, String> {
        self.load();
        let mut next = match queue_value(&self.queue_state()) {
            Value::Obj(m) => m,
            _ => Vec::new(),
        };
        if let Some(&Value::Bool(on)) = input.get("on") {
            set(&mut next, "on", Value::Bool(on));
        }
        for key in ["agents", "leaseHours", "everyHours"] {
            if let Some(v) = input.get(key) {
                let n = js_coerce::number(v);
                // Not a number: the default, as for a missing one.
                next.retain(|(k, _)| k != key);
                if n.is_finite() {
                    set(&mut next, key, Value::number(n));
                }
            }
        }
        let next = research_queue::clean(&Value::Obj(next));
        self.set_queue(&next, false, &[]);
        if let Some(&Value::Bool(on)) = input.get("refill") {
            let mut refill = self.refill_object();
            set(&mut refill, "on", Value::Bool(on));
            set(&mut self.saved, "refill", Value::Obj(refill));
        }
        if let Some(address) = input.get("address") {
            self.set_agent_address(address)?;
        }
        self.save()?;
        // Turned on: fill the queue now, not at the next hourly check.
        if input.get("refill") == Some(&Value::Bool(true)) || input.get("on") == Some(&Value::Bool(true)) {
            if let Err(e) = self.refill() {
                self.store.log(&format!("research refill failed: {e}"));
            }
        }
        self.store.agents_changed();
        self.agent_queue(hooks)
    }
}
