//! `GeminiReader` (R254): `researchOutbox`, `leaseEvents`, `tell` and `checkNotes` of
//! `packages/core/src/gemini-reader.ts`, with `parseLeaseEvents` of `packages/shared/src/research-agents.ts`.
//! A library: nothing calls it yet.

use kesher_base::js;
use kesher_base::json::Value;

use crate::gemini_reader_agents::AgentHooks;
use crate::gemini_reader_lists::{check_titles, truthy};
use crate::gemini_reader_state::{as_parsed, field, set, GeminiReader, Obj, ReaderStore};
use crate::js_coerce;
use crate::research_notify::{overdue_note, waiting_note, Lang, NoteState, Scheduled};
use crate::research_queue::{self, Event, Kind, Queue, Waiting};
use crate::research_refill::day_of;

/// The most events one call takes.
const MAX_EVENTS: usize = 50;
/// `AGENT_LIMITS.titleChars`.
const TITLE_CHARS: usize = 200;

/// What the outbox and the notes need from outside.
pub trait OutboxHooks: AgentHooks {
    /// A fresh revision (9 random bytes as base64url).
    fn revision(&mut self) -> String;
    /// The notify host: a research note and where it opens.
    fn notify_research(&mut self, title: &str, body: &str, path: &str);
    /// The language of the notes.
    fn lang(&self) -> Option<Lang>;
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// `/^[\w-]{1,64}$/`.
fn plain_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The valid events of what the hub sealed, each as `parseLeaseEvents` gives it.
fn parse_lease_events(raw: &Value) -> Vec<Value> {
    let Value::Arr(items) = raw else { return Vec::new() };
    let finite = |v: Option<&Value>| v.filter(|v| matches!(v, Value::Num(_))).and_then(Value::as_f64).filter(|n| n.is_finite());
    let mut out = Vec::new();
    for r in items.iter().take(MAX_EVENTS) {
        let Some(event) = r.get("event").and_then(Value::as_str).filter(|e| ["leased", "expired", "done", "idle"].contains(e)) else { continue };
        let agent = r.get("agent").and_then(Value::as_str).filter(|a| a.len() == 1 && "ABCDEFGH?".contains(a));
        let (Some(agent), Some(at)) = (agent, finite(r.get("at"))) else { continue };
        let id = r.get("id").and_then(Value::as_str).filter(|id| plain_id(id));
        if event != "idle" && id.is_none() {
            continue;
        }
        let title: String = text(r, "title").chars().map(|c| if matches!(c, '\0'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{7f}') { ' ' } else { c }).collect();
        let title = js::head(js::trim(&title), TITLE_CHARS);
        let mut e = vec![("event", Value::text(event)), ("agent", Value::text(agent)), ("at", Value::number(at))];
        e.extend(id.map(|id| ("id", Value::text(id))));
        if !title.is_empty() {
            e.push(("title", Value::text(title)));
        }
        if let Some(queue) = r.get("queue").and_then(Value::as_str).filter(|q| *q == "design" || *q == "code") {
            e.push(("queue", Value::text(queue)));
        }
        e.extend(finite(r.get("until")).map(|until| ("until", Value::number(until))));
        out.push(object(e));
    }
    out
}

fn event_of(e: &Value) -> Event {
    let kind = match text(e, "event") {
        "leased" => Kind::Leased,
        "expired" => Kind::Expired,
        "done" => Kind::Done,
        _ => Kind::Idle,
    };
    let string = |key: &str| e.get(key).and_then(Value::as_str).map(str::to_owned);
    Event { kind, agent: text(e, "agent").to_owned(), at: e.get("at").and_then(Value::as_f64).unwrap_or_default(), id: string("id"), title: string("title"), until: e.get("until").and_then(Value::as_f64) }
}

/// The log members these events write, in order (the conditions of `applyLeaseEvents`).
fn touched(events: &[Event]) -> Vec<(String, &'static str)> {
    let mut out = Vec::new();
    for e in events {
        let has_id = e.id.as_deref().is_some_and(|id| !id.is_empty());
        match e.kind {
            Kind::Leased if has_id && e.until.is_some_and(|u| u != 0.0) => out.push((e.agent.clone(), "lastPullAt")),
            Kind::Done if has_id && e.agent != "?" => {
                out.push((e.agent.clone(), "lastSubmitAt"));
                if e.title.as_deref().is_some_and(|t| !t.is_empty()) {
                    out.push((e.agent.clone(), "lastTitle"));
                }
            }
            Kind::Idle => out.push((e.agent.clone(), "lastPullAt")),
            _ => {}
        }
    }
    out
}

/// The saved memory of what was told.
fn note_state(notes: &Obj) -> NoteState {
    NoteState {
        waiting_day: field(notes, "waitingDay").and_then(Value::as_str).map(str::to_owned),
        waiting_count: field(notes, "waitingCount").and_then(Value::as_f64).map(|n| n as i64),
        overdue_told: match field(notes, "overdueTold") {
            Some(Value::Arr(keys)) => Some(keys.iter().map(js_coerce::string).collect()),
            _ => None,
        },
    }
}

/// Writes what changed into the saved object, so its other members and their order stay.
fn keep_notes(notes: &mut Obj, before: &NoteState, after: &NoteState) {
    if after.waiting_day != before.waiting_day {
        if let Some(day) = &after.waiting_day {
            set(notes, "waitingDay", Value::text(day.clone()));
        }
    }
    if after.waiting_count != before.waiting_count {
        if let Some(count) = after.waiting_count {
            set(notes, "waitingCount", Value::number(count as f64));
        }
    }
    if after.overdue_told != before.overdue_told {
        if let Some(told) = &after.overdue_told {
            set(notes, "overdueTold", Value::Arr(told.iter().map(|t| Value::text(t.clone())).collect()));
        }
    }
}

impl<S: ReaderStore> GeminiReader<S> {
    /// The outbox to publish to the hub.
    pub fn research_outbox(&mut self, hooks: &mut dyn OutboxHooks) -> Result<Value, String> {
        self.load();
        check_titles(&self.saved)?;
        let q = self.queue_state();
        let waiting = self.waiting_prompts();
        let queue = research_queue::order(&q, &waiting);
        let ending = format!("Output rule: {}", self.output_rule());
        let revision = hooks.revision();
        let (outbox, held) = research_queue::outbox(&q, &queue, &ending, &|t| self.leaks(t), &revision, self.store.now());
        if !held.is_empty() {
            self.store.log(&format!("research agents: {} prompt(s) held back by the privacy scan", held.len()));
        }
        // Reports read from the agents' chats: the hub closes their leases.
        let done: Vec<Value> = self.list_of("agentDone").iter().map(|v| Value::text(js_coerce::string(v))).collect();
        let design_done = self.list_of("designDone");
        let designs = hooks.design_queue(&design_done, &|t| self.leaks(t));
        let codes = hooks.code_queue(&|t| self.leaks(t));
        let items = outbox.items.into_iter().map(|i| object(vec![("id", Value::text(i.id)), ("title", Value::text(i.title)), ("prompt", Value::text(i.prompt))])).collect();
        let mut out = vec![
            ("rev", Value::text(outbox.rev)),
            ("at", Value::number(outbox.at)),
            ("agents", Value::number(f64::from(outbox.agents))),
            ("leaseHours", Value::number(f64::from(outbox.lease_hours))),
            ("ending", Value::text(outbox.ending)),
            ("items", Value::Arr(items)),
        ];
        if !done.is_empty() {
            out.push(("done", Value::Arr(done)));
        }
        if let Some(d) = designs.filter(|d| !d.items.is_empty()) {
            out.extend([("designs", Value::Arr(d.items)), ("designEnding", Value::text(d.ending))]);
        }
        if let Some(c) = codes.filter(|c| !c.items.is_empty()) {
            out.extend([("codes", Value::Arr(c.items)), ("codeEnding", Value::text(c.ending))]);
        }
        if !design_done.is_empty() {
            out.push(("designDone", Value::Arr(design_done)));
        }
        Ok(as_parsed(object(out)))
    }

    /// The hub's lease events: who works on what and what was submitted.
    pub fn lease_events(&mut self, hooks: &mut dyn OutboxHooks, raw: &Value) -> Result<(), String> {
        let all = parse_lease_events(raw);
        // A finished design only refreshes the outbox: it leaves the queue.
        if all.iter().any(|e| text(e, "queue") == "design" && text(e, "event") == "done") {
            self.store.agents_changed();
        }
        let code: Vec<Value> = all.iter().filter(|e| text(e, "queue") == "code").cloned().collect();
        if !code.is_empty() {
            hooks.code_leases(&code);
        }
        let events: Vec<Event> = all.iter().filter(|e| text(e, "queue").is_empty()).map(event_of).collect();
        if events.is_empty() {
            return Ok(());
        }
        self.load();
        check_titles(&self.saved)?;
        let waiting: Vec<Waiting> = self.waiting_prompts();
        let now = self.store.now();
        // Queue items an agent could still take: not paused, not leased now.
        let left = |q: &Queue| research_queue::order(q, &waiting).iter().filter(|w| !q.paused.contains(&w.id) && !q.leases.get(&w.id.to_string()).is_some_and(|l| l.until > now)).count();
        let (queue, notes) = research_queue::apply(&self.queue_state(), &events, &left);
        self.set_queue(&queue, true, &touched(&events));
        self.save()?;
        for n in notes {
            self.tell_research(hooks, &n.title, &n.body, &n.path);
        }
        if events.iter().any(|e| e.kind == Kind::Done) {
            self.store.agents_changed();
        }
        Ok(())
    }

    /// Sends a research note, unless the research tab's toggle turned them off.
    pub fn tell_research(&mut self, hooks: &mut dyn OutboxHooks, title: &str, body: &str, path: &str) {
        if self.settings().notify_on {
            hooks.notify_research(title, body, path);
        }
    }

    /// The "prompts waiting" and "scheduled research hasn't answered" notes. Whether the state changed.
    pub fn check_notes(&mut self, hooks: &mut dyn OutboxHooks) -> Result<bool, String> {
        if !self.settings().notify_on {
            return Ok(false);
        }
        let before = self.members("notes");
        let now = self.store.now();
        let day = day_of(now + hooks.offset_minutes(now) * 60_000.0);
        let count = self.waiting_count()?;
        let mut notes = self.members("notes");
        let state = note_state(&notes);
        let (waiting, waited) = waiting_note(hooks.lang(), count as i64, &state, &day);
        keep_notes(&mut notes, &state, &waited);
        if let Some(n) = waiting {
            self.tell_research(hooks, &n.title, &n.body, n.path);
        }
        let mut scheduled = Vec::new();
        let due = |v: &Value| v.get("dueAt").filter(|d| truthy(d)).and_then(Value::as_f64);
        for (id, m) in self.members("chats") {
            if m.get("scheduled").is_some_and(truthy) && !m.get("file").is_some_and(truthy) {
                if let Some(due_at) = due(&m) {
                    scheduled.push(Scheduled { key: format!("chat:{id}"), title: text(&m, "title").to_owned(), due_at });
                }
            }
        }
        for (id, m) in self.members("mega") {
            let Some(Value::Arr(pending)) = m.get("pending") else { continue };
            for p in pending {
                if let Some(due_at) = due(p) {
                    scheduled.push(Scheduled { key: format!("{id}:{}", text(p, "key")), title: text(p, "title").to_owned(), due_at });
                }
            }
        }
        let (overdue, told) = overdue_note(hooks.lang(), &scheduled, &waited, now);
        keep_notes(&mut notes, &waited, &told);
        if let Some(n) = overdue {
            self.tell_research(hooks, &n.title, &n.body, n.path);
        }
        let changed = as_parsed(Value::Obj(before)).write() != as_parsed(Value::Obj(notes.clone())).write();
        set(&mut self.saved, "notes", Value::Obj(notes));
        Ok(changed)
    }
}
