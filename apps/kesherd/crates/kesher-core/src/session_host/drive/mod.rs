//! Hosted chats whose runs happen here: the routes of an open chat (open, message, stop, queue, goal, resume) over
//! [`SessionHost`](super::SessionHost), with everything outside behind [`Ports`]. Only `port/turn_chats.rs` calls it, and
//! the app still runs its chats. It replays the recordings `chat-open.jsonl` and `chat-queue.jsonl` (tests/session_scenarios.rs).
//!
//! A guest's turn gets no tools and only the thread as shown, whatever the owner lets guests do.
//!
//! Left to the app (answered 503, nothing taken): a message that asks for a web search first, or attaches what cannot
//! be read here ([`Attachments`]). Not here: guests' tools and resume, helpers, and making a chat.

mod attach;
mod brief;
mod goal;
mod guest;
mod lists;
mod owned;
mod ports;
mod real;
mod settings;
mod watch;
mod worker;
mod writing;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

pub use attach::{Added, Attachments, FolderAttachments, NoDocuments};
pub use owned::{OwnedSessions, Parts};
pub use ports::{Checkpoints, NoSavedRules, Ports, RunLists, SavedRules, ToolSource};
pub use real::{FileLists, FolderCheckpoints};
pub use watch::Watch;

use crate::agent::safety::{Taint, UNTAINTED};
use crate::json::Value;
use crate::port::Goals;
use crate::pre_search::pre_search;
use crate::store::owner::{Clock, SystemClock};

use super::chat::{Held, GUEST};
use super::{error, locked, object, Answer, LocalTurns, SessionHost};

/// The note on a card Stop closed.
const STOPPED: &str = "The user pressed Stop.";
const RESTARTED: &str = "KesherAI restarted (an update or a restart) while you were working on this. Continue the task from where you stopped. First look at the last tool results above to see what was already done, and do not repeat finished steps.";
/// `stuckResumePrompt(stuckMinutes(..))` (shared/stuck-stop.ts): what goes on a turn stopped for no progress.
fn stuck_prompt(minutes: Option<f64>) -> String {
    let minutes = minutes.map(f64::floor).filter(|m| *m >= 1.0).map_or(15, |m| m.min(120.0) as u32);
    format!("This turn was stopped by itself after {minutes} minutes without progress (autonomous mode). Continue the task from where it stopped. First look at the last tool results above to see what was already done, do not repeat finished steps, and if the same step keeps failing try another way or say what blocks you.")
}

/// How long Stop may take before "try again" gives up, and closing waits.
const STOP_WAIT: Duration = Duration::from_secs(15);

/// What a queued message's buttons do.
pub enum QueueChange<'a> {
    /// New text (the route's body).
    Edit(&'a str, &'a Value),
    /// Another place.
    Move(&'a str, &'a Value),
    /// "Send now".
    Now(&'a str),
    /// Removed.
    Remove(&'a str),
    /// All removed.
    Clear,
    /// Lets a paused queue go on.
    Resume,
}

/// What runs of one chat.
struct Live {
    stop: Arc<AtomicBool>,
    status: String,
    turns: u32,
    /// What the chat has read so far.
    taint: Taint,
    /// The goal is being judged.
    checking: bool,
    /// The status the run last told, and since when: what a watcher is shown.
    shown: (String, String),
    /// The open cards' answers.
    asks: HashMap<String, Option<(String, String)>>,
    workers: usize,
    /// The app's system prompt for the chat's runs.
    brief: Option<Arc<str>>,
    /// The text of the answer being written.
    writing: writing::Writing,
}

impl Default for Live {
    fn default() -> Self {
        Live { stop: Arc::default(), shown: ("idle".to_string(), SystemClock.now_iso()), status: "idle".to_string(), turns: 0, taint: UNTAINTED, checking: false, asks: HashMap::new(), workers: 0, brief: None, writing: writing::Writing::default() }
    }
}

struct Inner {
    host: SessionHost,
    ports: Ports,
    new_id: fn() -> String,
    /// Held over a command and what it starts or stops, so a Stop cannot pass a run that is starting.
    order: Mutex<()>,
    live: Mutex<HashMap<String, Live>>,
    changed: Condvar,
    goals: Mutex<Goals>,
    closing: AtomicBool,
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn ok() -> Answer {
    (200, object(vec![("ok", Value::Bool(true))]))
}

impl Inner {
    /// One command of the host: its answer, and the run it asks for.
    fn issue(&self, id: &str, command: &Value) -> (Answer, Option<Value>) {
        let _order = locked(&self.order);
        self.issue_held(id, command)
    }

    fn issue_held(&self, id: &str, command: &Value) -> (Answer, Option<Value>) {
        let (status, answer) = self.host.command(id, command);
        if status != 200 {
            return ((status, answer), None);
        }
        let mut items = match answer.get("items") {
            Some(Value::Arr(items)) => items.clone(),
            _ => Vec::new(),
        };
        // Takes what else waits for the runner, so the chat keeps no list of it.
        if let Some(Value::Arr(more)) = self.host.next(id, Duration::ZERO, None).1.get("items") {
            items.extend(more.iter().cloned());
        }
        let run = self.act(id, &items);
        let status = answer.get("status").and_then(Value::as_f64).unwrap_or_default() as u16;
        ((status, answer.get("body").cloned().unwrap_or(Value::Null)), run)
    }

    /// Does what the host's items ask of the one who runs the chat.
    fn act(&self, id: &str, items: &[Value]) -> Option<Value> {
        let mut run = None;
        let mut live = locked(&self.live);
        let chat = live.entry(id.to_string()).or_default();
        for item in items {
            if item.get("stop").is_some() {
                chat.stop.store(true, Ordering::Relaxed);
            }
            if let Some(answered) = item.get("answered") {
                let (card, said) = match answered.get("requestId").and_then(Value::as_str) {
                    Some(card) => (card, (text(answered, "decision"), text(answered, "feedback"))),
                    None => (text(answered, "questionId"), (text(answered, "text"), "")),
                };
                if let Some(slot) = chat.asks.get_mut(card) {
                    *slot = Some((said.0.to_string(), said.1.to_string()));
                }
            }
            if let Some(asked) = item.get("run") {
                (chat.stop, chat.status) = (Arc::default(), "running".to_string());
                run = Some(asked.clone());
            }
        }
        drop(live);
        self.changed.notify_all();
        run
    }

    /// A command from a route: a run it asks for gets its own thread.
    fn route(self: &Arc<Self>, id: &str, command: Vec<(&str, Value)>) -> Answer {
        let (status, opened) = self.open(id);
        if status != 200 {
            return (status, opened);
        }
        let (answer, run) = self.issue(id, &object(command));
        let _ = self.host.save(id);
        if let Some(run) = run {
            self.start(id, run);
        }
        answer
    }

    fn start(self: &Arc<Self>, id: &str, run: Value) {
        locked(&self.live).entry(id.to_string()).or_default().workers += 1;
        let (inner, id) = (self.clone(), id.to_string());
        thread::spawn(move || inner.work(&id, run));
    }

    fn send(self: &Arc<Self>, id: &str, body: &Value) -> (Answer, Option<Value>) {
        self.issue(id, &object(vec![("cmd", Value::text("send")), ("body", body.clone())]))
    }

    fn open(&self, id: &str) -> Answer {
        let answer = self.host.open(id);
        if let Some(record) = answer.1.get("record") {
            let mut goals = locked(&self.goals);
            // Only a chat not yet seen: afterwards the goal here is the newer one.
            if !locked(&self.live).contains_key(id) {
                goals.restore(id, record);
                locked(&self.live).entry(id.to_string()).or_default();
            }
        }
        answer
    }

    fn save_goal(&self, id: &str) {
        let mut members = Vec::new();
        locked(&self.goals).mark(id, &mut members);
        let nulls = if members.is_empty() { vec![Value::text("goal")] } else { Vec::new() };
        self.issue(id, &object(vec![("cmd", Value::text("set")), ("members", Value::Obj(members)), ("nulls", Value::Arr(nulls))]));
        // A save that fails is written by the chat's next one.
        let _ = self.host.save(id);
    }

    fn wait(&self, id: &str, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        let mut live = locked(&self.live);
        while live.get(id).is_some_and(|l| l.workers > 0) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            live = self.changed.wait_timeout(live, left).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
        true
    }
}

/// The open chats and their runs.
pub struct Sessions(Arc<Inner>);

impl Sessions {
    /// Sessions with no chat open. A chat the last run left working is offered to be continued. `new_id` names queued
    /// messages and cards, and must not be guessable.
    pub fn new(mut ports: Ports, new_id: fn() -> String) -> Sessions {
        lists::recover(ports.lists.as_ref());
        let store = std::mem::replace(&mut ports.store, Box::new(NoStore));
        // The host saves a rule itself, before the card is answered: a save that fails leaves the card waiting.
        let host = SessionHost::new(store, Box::new(LocalTurns), Box::new(SystemClock), Box::new(new_id)).saving_rules(ports.rules.clone());
        Sessions(Arc::new(Inner { host, ports, new_id, order: Mutex::default(), live: Mutex::default(), changed: Condvar::new(), goals: Mutex::default(), closing: AtomicBool::new(false) }))
    }

    /// The chat as it is now: `status`, `queued`, `queuePaused`, `interrupted` and `events`.
    pub fn view(&self, id: &str) -> Answer {
        // Before the events: a whole answer that is not among them yet is then still here.
        let writing = locked(&self.0.live).get(id).and_then(|l| l.writing.to_value());
        let (status, opened) = self.0.open(id);
        if status != 200 {
            return (status, opened);
        }
        let state = locked(&self.0.live).get(id).map_or_else(|| "idle".to_string(), |l| l.status.clone());
        let queue = opened.get("queue");
        let mut members = vec![("status", Value::Str(state)), ("queued", queue.and_then(|q| q.get("list")).cloned().unwrap_or(Value::Arr(Vec::new())))];
        if queue.and_then(|q| q.get("paused")) == Some(&Value::Bool(true)) {
            members.push(("queuePaused", Value::Bool(true)));
        }
        if lists::interrupted(self.0.ports.lists.as_ref(), id).is_some() {
            members.push(("interrupted", Value::Bool(true)));
        }
        members.extend(writing.map(|w| ("writing", w)));
        members.push(("events", opened.get("record").and_then(|r| r.get("events")).cloned().unwrap_or(Value::Arr(Vec::new()))));
        (200, object(members))
    }

    /// `POST /messages`.
    pub fn message(&self, id: &str, body: &Value) -> Answer {
        let mut body = body.clone();
        // A guest's message never steers the owner's running turn.
        if let Value::Obj(members) = &mut body {
            if members.iter().any(|(k, v)| k == "text" && v.as_str().is_some_and(|t| t.starts_with(GUEST))) {
                members.retain(|(k, _)| k != "steer");
            }
        }
        let said = text(&body, "text");
        let marks = said.contains('[');
        let web = body.get("web") == Some(&Value::Bool(true));
        if (marks || web) && !said.starts_with(GUEST) {
            let (status, opened) = self.0.open(id);
            if status != 200 {
                return (status, opened);
            }
            let folder = opened.get("record").and_then(|r| r.get("workspace")).and_then(Value::as_str);
            if pre_search(said, web, false).is_some() || self.0.ports.attachments.read(said, folder).is_none() {
                return error(503, "left to the app");
            }
        }
        self.0.route(id, vec![("cmd", Value::text("send")), ("body", body)])
    }

    /// `POST /stop`.
    pub fn stop(&self, id: &str, body: &Value) -> Answer {
        self.0.route(id, vec![("cmd", Value::text("stop")), ("body", body.clone())])
    }

    /// `POST /regenerate`: "Another answer".
    pub fn regenerate(&self, id: &str) -> Answer {
        self.0.route(id, vec![("cmd", Value::text("regenerate"))])
    }

    /// `POST /retry`: stops what runs, then answers the last message again.
    pub fn retry(&self, id: &str) -> Answer {
        let (status, opened) = self.0.open(id);
        if status != 200 {
            return (status, opened);
        }
        if opened.get("busy") == Some(&Value::Bool(true)) {
            self.stop(id, &object(Vec::new()));
            // Waited for here, not inside the command: the run needs the host to end.
            if !self.0.wait(id, STOP_WAIT) {
                return error(409, "The chat did not stop. Try again in a moment.");
            }
        }
        self.0.route(id, vec![("cmd", Value::text("retry"))])
    }

    /// The queue's buttons.
    pub fn queue(&self, id: &str, change: QueueChange<'_>) -> Answer {
        let (cmd, queued, body) = match change {
            QueueChange::Edit(q, body) => ("queue.edit", Some(q), Some(body)),
            QueueChange::Move(q, body) => ("queue.move", Some(q), Some(body)),
            QueueChange::Now(q) => ("queue.now", Some(q), None),
            QueueChange::Remove(q) => ("queue.remove", Some(q), None),
            QueueChange::Clear => ("queue.clear", None, None),
            QueueChange::Resume => ("queue.resume", None, None),
        };
        let mut command = vec![("cmd", Value::text(cmd))];
        command.extend(queued.map(|q| ("id", Value::text(q))));
        command.extend(body.map(|b| ("body", b.clone())));
        self.0.route(id, command)
    }

    /// `POST /approvals/:request`. `facts` is what only the app knows of the ask (number match, phone rules).
    pub fn approval(&self, id: &str, request: &str, body: &Value, local: bool, facts: &Value) -> Answer {
        self.0.route(id, vec![("cmd", Value::text("approval")), ("request", Value::text(request)), ("body", body.clone()), ("local", Value::Bool(local)), ("facts", facts.clone())])
    }

    /// `GET /approvals/:request/match`: the numbers of a high-risk ask answered from another device.
    pub fn approval_number(&self, id: &str, request: &str, local: bool, ttl: Duration, facts: &Value) -> Answer {
        self.0.route(id, vec![("cmd", Value::text("approval.number")), ("request", Value::text(request)), ("local", Value::Bool(local)), ("ttlMs", Value::number(ttl.as_millis() as f64)), ("facts", facts.clone())])
    }

    /// The answer to a question card.
    pub fn answer(&self, id: &str, question: &str, body: &Value) -> Answer {
        self.0.route(id, vec![("cmd", Value::text("answer")), ("question", Value::text(question)), ("body", body.clone())])
    }

    /// `GET /goal`.
    pub fn goal(&self, id: &str) -> Answer {
        let (status, opened) = self.0.open(id);
        if status != 200 {
            return (status, opened);
        }
        let response = locked(&self.0.goals).get(id);
        (response.status, Value::parse(&response.body).unwrap_or(Value::Null))
    }

    /// `POST /goal`: sets it and sends it; an empty one stops it.
    pub fn set_goal(&self, id: &str, body: &Value) -> Answer {
        let (status, opened) = self.0.open(id);
        if status != 200 {
            return (status, opened);
        }
        let Some(chat) = self.0.host.get(id) else { return error(404, "Conversation not found") };
        let set = {
            let mut held = Held::new(id, &chat, &self.0.host.given);
            locked(&self.0.goals).set(Some(&mut held), id, body)
        };
        chat.changed.notify_all();
        let answer = (set.response.status, Value::parse(&set.response.body).unwrap_or(Value::Null));
        if answer.0 != 200 {
            return answer;
        }
        self.0.save_goal(id);
        if let Some(said) = set.send {
            let sent = self.message(id, &object(vec![("text", Value::Str(said))]));
            if sent.0 != 200 {
                return sent;
            }
        }
        answer
    }

    /// `POST /resume`: continues a chat a restart cut, or with `dismiss` only takes it off the list.
    pub fn resume(&self, id: &str, body: &Value) -> Answer {
        let Some(entry) = lists::interrupted(self.0.ports.lists.as_ref(), id) else {
            return error(404, "Nothing to continue in this chat.");
        };
        if body.get("dismiss") == Some(&Value::Bool(true)) {
            lists::take(self.0.ports.lists.as_ref(), id);
            return ok();
        }
        let (status, opened) = self.0.open(id);
        if status != 200 {
            return (status, opened);
        }
        let asked = opened.get("record").and_then(|r| r.get("events")).and_then(|events| match events {
            Value::Arr(events) => events.iter().rev().find(|e| text(e, "type") == "user" && e.get("steered") != Some(&Value::Bool(true))),
            _ => None,
        });
        // A guest's turn would go on in the owner's words, with the owner's tools: left to the app.
        if asked.is_some_and(|e| text(e, "text").starts_with(GUEST)) {
            return error(503, "left to the app");
        }
        lists::take(self.0.ports.lists.as_ref(), id);
        let go_on = if text(&entry, "why") == "stuck" { stuck_prompt(entry.get("minutes").and_then(Value::as_f64)) } else { RESTARTED.to_string() };
        let sent = self.message(id, &object(vec![("text", Value::Str(go_on))]));
        if sent.0 == 200 {
            ok()
        } else {
            sent
        }
    }

    /// Lets a resting chat go and writes it, so that the app may write its file; 409 while a run of it goes.
    pub fn release(&self, id: &str) -> Answer {
        let _order = locked(&self.0.order);
        let mut live = locked(&self.0.live);
        if live.get(id).is_some_and(|l| l.workers > 0 || l.status == "running" || l.status == "waiting") {
            return error(409, "The chat is still answering.");
        }
        live.remove(id);
        drop(live);
        if !self.0.host.is_open(id) {
            return ok();
        }
        self.0.host.close(id, false)
    }

    /// Waits until no run of the chat is left, its goal check included.
    pub fn wait(&self, id: &str, limit: Duration) -> bool {
        self.0.wait(id, limit)
    }

    /// Stops every run and writes the chats. What was working stays on the list, for the next start.
    pub fn close(&self) {
        self.0.closing.store(true, Ordering::Relaxed);
        let ids: Vec<String> = locked(&self.0.live).keys().cloned().collect();
        for id in &ids {
            if locked(&self.0.live).get(id).is_some_and(|l| l.workers > 0) {
                self.0.route(id, vec![("cmd", Value::text("stop"))]);
            }
        }
        self.0.changed.notify_all();
        for id in &ids {
            self.0.wait(id, STOP_WAIT);
            self.0.host.close(id, false);
        }
    }
}

/// Stands in the ports once the host holds the store.
struct NoStore;

impl super::SessionStore for NoStore {
    fn load(&self, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn save(&self, _: &str, _: &str, _: &str) -> Result<super::Stamped, String> {
        Err(super::CONFLICT.to_string())
    }
}
