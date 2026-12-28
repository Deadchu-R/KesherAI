//! The research queue on the computer (UA5.2), as a library: the same pure rules as
//! packages/core/src/research-queue.ts (with the agent limits of shared research-agents.ts), which stays the one in use:
//! change both together. Nothing calls it yet. `tests/research_queue.rs` replays a fixture that the TypeScript writes
//! (tools/identity/fixtures/research-queue.ts).

use std::collections::BTreeMap;

use kesher_base::js;

use crate::js_coerce;
use crate::json::Value;
use crate::line_order::CATEGORIES;

/// Agent slots by default.
pub const AGENTS_DEFAULT: u32 = 4;
/// Lease hours by default.
pub const LEASE_HOURS_DEFAULT: u32 = 3;
/// Prompts one outbox may hold.
pub const OUTBOX_ITEMS: usize = 10;
const AGENTS_MAX: u32 = 8;
const LEASE_HOURS_MAX: u32 = 24;
const PROMPT_CHARS: usize = 6000;
const ENDING_CHARS: usize = 4000;
const TITLE_CHARS: usize = 200;
const LETTERS: &str = "ABCDEFGH";
const PATH: &str = "#/task-inbox?research";

/// What one agent slot did last.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AgentLog {
    /// Its last pull, ms.
    pub last_pull_at: Option<f64>,
    /// Its last submission, ms.
    pub last_submit_at: Option<f64>,
    /// What it submitted last.
    pub last_title: Option<String>,
}

/// A live lease on a prompt.
#[derive(Debug, Clone, PartialEq)]
pub struct Lease {
    /// The agent's letter.
    pub agent: String,
    /// The prompt's title.
    pub title: String,
    /// Since when, ms.
    pub at: f64,
    /// Until when, ms.
    pub until: f64,
}

/// A JavaScript object's place for a key: whole numbers first, ascending, then the rest as added.
fn index(key: &str) -> Option<u32> {
    key.parse::<u32>().ok().filter(|n| n.to_string() == key && *n != u32::MAX)
}

/// Live leases by prompt id, in the order a JavaScript object keeps them.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Leases(Vec<(String, Lease)>);

impl Leases {
    /// The leases in order.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &Lease)> {
        self.0.iter().map(|(k, l)| (k.as_str(), l))
    }

    /// The lease of a prompt.
    pub fn get(&self, id: &str) -> Option<&Lease> {
        self.0.iter().find(|(k, _)| k == id).map(|(_, l)| l)
    }

    /// Drops the lease of a prompt.
    pub fn remove(&mut self, id: &str) {
        self.0.retain(|(k, _)| k != id);
    }

    /// Sets the lease of a prompt.
    pub fn insert(&mut self, id: &str, lease: Lease) {
        if let Some(old) = self.0.iter_mut().find(|(k, _)| k == id) {
            old.1 = lease;
            return;
        }
        let at = index(id).and_then(|n| self.0.iter().position(|(k, _)| index(k).is_none_or(|other| other > n)));
        self.0.insert(at.unwrap_or(self.0.len()), (id.to_string(), lease));
    }

    fn retain(&mut self, keep: impl Fn(&str, &Lease) -> bool) {
        self.0.retain(|(k, l)| keep(k, l));
    }
}

/// The queue's state.
#[derive(Debug, Clone, PartialEq)]
pub struct Queue {
    /// Agents publish only while this is on.
    pub on: bool,
    /// Agent slots in use.
    pub agents: u32,
    /// Hours a lease lasts.
    pub lease_hours: u32,
    /// How often the agents' scheduled actions run.
    pub every_hours: u32,
    /// Prompt ids in the owner's order.
    pub order: Vec<u64>,
    /// Paused prompts.
    pub paused: Vec<u64>,
    /// Removed prompts.
    pub removed: Vec<u64>,
    /// Live leases.
    pub leases: Leases,
    /// Prompts an agent submitted.
    pub submitted: Vec<u64>,
    /// By agent letter.
    pub log: BTreeMap<String, AgentLog>,
    /// "The queue is empty" was told.
    pub empty_told: Option<bool>,
}

impl Default for Queue {
    fn default() -> Queue {
        Queue {
            on: false,
            agents: AGENTS_DEFAULT,
            lease_hours: LEASE_HOURS_DEFAULT,
            every_hours: 2,
            order: Vec::new(),
            paused: Vec::new(),
            removed: Vec::new(),
            leases: Leases::default(),
            submitted: Vec::new(),
            log: BTreeMap::new(),
            empty_told: None,
        }
    }
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn clamped(v: Option<&Value>, max: u32, default: u32) -> u32 {
    match v {
        Some(v @ Value::Num(_)) if js_coerce::number(v).is_finite() => round(js_coerce::number(v)).clamp(1.0, f64::from(max)) as u32,
        _ => default,
    }
}

/// The last `max` of the distinct positive whole numbers of a list.
fn ids(v: Option<&Value>, max: usize) -> Vec<u64> {
    let Some(Value::Arr(items)) = v else { return Vec::new() };
    let mut seen = std::collections::HashSet::new();
    let out: Vec<u64> = items.iter().map(js_coerce::number).filter(|n| n.fract() == 0.0 && *n > 0.0 && *n <= 9_007_199_254_740_991.0).map(|n| n as u64).filter(|n| seen.insert(*n)).collect();
    out[out.len().saturating_sub(max)..].to_vec()
}

fn members(v: Option<&Value>) -> Vec<(String, &Value)> {
    match v {
        Some(Value::Obj(m)) => m.iter().map(|(k, v)| (k.clone(), v)).collect(),
        Some(Value::Arr(items)) => items.iter().enumerate().map(|(i, v)| (i.to_string(), v)).collect(),
        _ => Vec::new(),
    }
}

fn lease(l: &Value) -> Option<Lease> {
    let agent = l.get("agent")?.as_str()?;
    let until = l.get("until").filter(|v| matches!(v, Value::Num(_)))?;
    let title = l.get("title").filter(|v| **v != Value::Null).map(js_coerce::string).unwrap_or_default();
    let at = l.get("at").map_or(f64::NAN, js_coerce::number);
    Some(Lease { agent: js::head(agent, 1).to_string(), title: js::head(&title, TITLE_CHARS).to_string(), at: if at.is_nan() { 0.0 } else { at }, until: js_coerce::number(until) })
}

fn agent_log(v: &Value) -> AgentLog {
    let number = |key: &str| v.get(key).filter(|v| matches!(v, Value::Num(_))).map(js_coerce::number);
    AgentLog { last_pull_at: number("lastPullAt"), last_submit_at: number("lastSubmitAt"), last_title: v.get("lastTitle").and_then(Value::as_str).map(|t| js::head(t, TITLE_CHARS).to_string()) }
}

/// Checks a saved (or partly saved) queue state (`cleanQueue`).
pub fn clean(x: &Value) -> Queue {
    let mut leases = Leases::default();
    for (k, l) in members(x.get("leases")) {
        if (1..=9).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_digit()) {
            if let Some(l) = lease(l) {
                leases.insert(&k, l);
            }
        }
    }
    let log = members(x.get("log"))
        .into_iter()
        .filter(|(k, v)| k.len() == 1 && LETTERS.contains(k.as_str()) && matches!(v, Value::Obj(_) | Value::Arr(_)))
        .map(|(k, v)| (k, agent_log(v)))
        .collect();
    let every = x.get("everyHours").map_or(f64::NAN, js_coerce::number);
    Queue {
        on: x.get("on") == Some(&Value::Bool(true)),
        agents: clamped(x.get("agents"), AGENTS_MAX, AGENTS_DEFAULT),
        lease_hours: clamped(x.get("leaseHours"), LEASE_HOURS_MAX, LEASE_HOURS_DEFAULT),
        every_hours: if every.is_finite() { round(every).clamp(1.0, 24.0) as u32 } else { 2 },
        order: ids(x.get("order"), 500),
        paused: ids(x.get("paused"), 500),
        removed: ids(x.get("removed"), 500),
        leases,
        submitted: ids(x.get("submitted"), 200),
        log,
        empty_told: (x.get("emptyTold") == Some(&Value::Bool(true))).then_some(true),
    }
}

/// One waiting research prompt.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Waiting {
    /// Its id.
    pub id: u64,
    /// The title the report must carry.
    pub title: String,
    /// Its own text.
    pub prompt: String,
    /// Its category.
    pub category: Option<String>,
}

fn rank(category: Option<&str>) -> usize {
    category.and_then(|c| CATEGORIES.iter().position(|x| *x == c)).unwrap_or(CATEGORIES.len())
}

/// The queue in order: the owner's moves first, then by category, oldest first (`queueOrder`).
pub fn order<'a>(q: &Queue, waiting: &'a [Waiting]) -> Vec<&'a Waiting> {
    let out: std::collections::HashSet<u64> = q.removed.iter().chain(&q.submitted).copied().collect();
    let place: BTreeMap<u64, usize> = q.order.iter().enumerate().map(|(i, id)| (*id, i)).collect();
    let mut left: Vec<&Waiting> = waiting.iter().filter(|w| !out.contains(&w.id)).collect();
    left.sort_by_key(|w| (place.get(&w.id).copied().unwrap_or(usize::MAX), rank(w.category.as_deref()), w.id));
    left
}

/// What the owner can do to one queue item.
#[allow(missing_docs)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Act {
    Up,
    Down,
    Top,
    Pause,
    Resume,
    Remove,
    Restore,
}

/// One queue action (`queueAct`). `current` is the queue now, for moves.
pub fn act(q: &Queue, current: &[u64], id: u64, action: Act) -> Queue {
    let without = |list: &[u64]| list.iter().copied().filter(|x| *x != id).collect::<Vec<u64>>();
    let with = |list: &[u64]| {
        let mut list = without(list);
        list.push(id);
        list
    };
    let mut next = q.clone();
    match action {
        Act::Pause => next.paused = with(&q.paused),
        Act::Resume => next.paused = without(&q.paused),
        Act::Remove => (next.removed, next.paused) = (with(&q.removed), without(&q.paused)),
        Act::Restore => next.removed = without(&q.removed),
        Act::Up | Act::Down | Act::Top => {
            let Some(i) = current.iter().position(|x| *x == id) else { return next };
            let mut order = current.to_vec();
            order.remove(i);
            let to = match action {
                Act::Top => 0,
                Act::Up => i.saturating_sub(1),
                _ => order.len().min(i + 1),
            };
            order.insert(to, id);
            next.order = order;
        }
    }
    next
}

/// One prompt the computer shares with the hub.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromptItem {
    /// The prompt id as text.
    pub id: String,
    /// Its title.
    pub title: String,
    /// Its text.
    pub prompt: String,
}

/// The outbox for the hub.
#[derive(Debug, Clone, PartialEq)]
pub struct Outbox {
    /// Its revision.
    pub rev: String,
    /// Now, ms.
    pub at: f64,
    /// Agent slots in use.
    pub agents: u32,
    /// Hours a lease lasts.
    pub lease_hours: u32,
    /// The common ending.
    pub ending: String,
    /// In queue order.
    pub items: Vec<PromptItem>,
}

/// The outbox and the ids the privacy scan held back (`buildOutbox`). `leaks` is that scan: true holds a text back.
pub fn outbox(q: &Queue, queue: &[&Waiting], ending: &str, leaks: &dyn Fn(&str) -> bool, rev: &str, now: f64) -> (Outbox, Vec<u64>) {
    let mut held = Vec::new();
    let mut items = Vec::new();
    if q.on && !leaks(ending) {
        for w in queue {
            if items.len() >= OUTBOX_ITEMS {
                break;
            }
            if q.paused.contains(&w.id) {
                continue;
            }
            if leaks(&format!("{}\n{}", w.title, w.prompt)) {
                held.push(w.id);
                continue;
            }
            items.push(PromptItem { id: w.id.to_string(), title: js::head(&w.title, TITLE_CHARS).to_string(), prompt: js::head(&w.prompt, PROMPT_CHARS).to_string() });
        }
    }
    let out = Outbox { rev: rev.to_string(), at: now, agents: q.agents, lease_hours: q.lease_hours, ending: js::head(ending, ENDING_CHARS).to_string(), items };
    (out, held)
}

/// What a lease event says happened.
#[allow(missing_docs)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Leased,
    Expired,
    Done,
    Idle,
}

/// One lease change from the hub, checked already.
#[derive(Debug, Clone, PartialEq)]
pub struct Event {
    /// What happened.
    pub kind: Kind,
    /// The agent's letter, `?` when not known.
    pub agent: String,
    /// When, ms.
    pub at: f64,
    /// The prompt.
    pub id: Option<String>,
    /// Its title.
    pub title: Option<String>,
    /// When a lease ends.
    pub until: Option<f64>,
}

/// Something to tell the owner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Note {
    /// Its title.
    pub title: String,
    /// Its text.
    pub body: String,
    /// Where it opens.
    pub path: String,
}

/// The hub's lease events change the queue (`applyLeaseEvents`). `waiting_left` counts what waits, not leased.
pub fn apply(q: &Queue, events: &[Event], waiting_left: &dyn Fn(&Queue) -> usize) -> (Queue, Vec<Note>) {
    let mut next = q.clone();
    let mut notes = Vec::new();
    let mut saw_idle = false;
    for e in events {
        let id = e.id.as_deref().filter(|id| !id.is_empty());
        let mut log = next.log.get(&e.agent).cloned().unwrap_or_default();
        match (e.kind, id) {
            (Kind::Leased, Some(id)) => {
                let Some(until) = e.until.filter(|u| *u != 0.0 && !u.is_nan()) else { continue };
                next.leases.retain(|_, l| l.agent != e.agent);
                next.leases.insert(id, Lease { agent: e.agent.clone(), title: e.title.clone().unwrap_or_default(), at: e.at, until });
                log.last_pull_at = Some(e.at);
                next.log.insert(e.agent.clone(), log);
            }
            (Kind::Expired, Some(id)) => next.leases.retain(|k, l| k != id || l.agent != e.agent),
            (Kind::Done, Some(id)) => {
                next.leases.retain(|k, _| k != id);
                let n = js_coerce::number(&Value::text(id));
                if n.fract() == 0.0 && n > 0.0 {
                    let n = n as u64;
                    next.submitted.retain(|x| *x != n);
                    next.submitted.push(n);
                    next.submitted.drain(..next.submitted.len().saturating_sub(200));
                }
                if e.agent != "?" {
                    log.last_submit_at = Some(e.at);
                    if let Some(title) = e.title.clone().filter(|t| !t.is_empty()) {
                        log.last_title = Some(title);
                    }
                    next.log.insert(e.agent.clone(), log);
                }
                notes.push(Note { title: format!("Research agent {} finished", e.agent), body: e.title.clone().unwrap_or_else(|| format!("research {id}")), path: PATH.into() });
            }
            (Kind::Idle, _) => {
                log.last_pull_at = Some(e.at);
                next.log.insert(e.agent.clone(), log);
                saw_idle = true;
            }
            _ => {}
        }
    }
    if waiting_left(&next) > 0 {
        next.empty_told = Some(false);
    } else if saw_idle && q.empty_told != Some(true) {
        next.empty_told = Some(true);
        notes.push(Note { title: "Research queue is empty".into(), body: "The research agents have nothing to do. Add a topic in Tasks \u{203a} Research.".into(), path: PATH.into() });
    }
    (next, notes)
}

/// One agent slot as the Research tab shows it.
#[derive(Debug, Clone, PartialEq)]
pub struct Slot {
    /// Its letter.
    pub agent: String,
    /// The prompt it works on and its lease.
    pub working: Option<(String, Lease)>,
    /// What it did last.
    pub log: AgentLog,
}

/// The slots in use, A first (`agentSlots`).
pub fn slots(q: &Queue, now: f64) -> Vec<Slot> {
    LETTERS
        .chars()
        .take(q.agents.clamp(1, AGENTS_MAX) as usize)
        .map(|letter| {
            let agent = letter.to_string();
            let working = q.leases.iter().find(|(_, l)| l.agent == agent && l.until > now).map(|(id, l)| (id.to_string(), l.clone()));
            let log = q.log.get(&agent).cloned().unwrap_or_default();
            Slot { agent, working, log }
        })
        .collect()
}

/// Where one queue item stands (`itemState`).
pub fn item_state(q: &Queue, id: u64, held: &[u64], now: f64) -> &'static str {
    if q.leases.get(&id.to_string()).is_some_and(|l| l.until > now) {
        "working"
    } else if q.paused.contains(&id) {
        "paused"
    } else if held.contains(&id) {
        "held"
    } else {
        "waiting"
    }
}
