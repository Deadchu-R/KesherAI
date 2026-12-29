//! One open chat: its members, messages, events, queue and cards, and the items for the app. [`Held`] is that state
//! under its lock, as the K38 rules ([`LiveChat`]) and the K39 rules ([`OpenChat`]) see it.

use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use crate::agent::api::{AgentMessage, Event};
use crate::agent::approvals::{expire_unanswered, Cards, Push};
use crate::json::{Value, Wire};
use crate::port::{EditRefused, LiveChat, OpenChat, Queued, Waiting};
use crate::store::owner::Clock;

use super::ports::{SessionStore, Stamped, TurnRun, CONFLICT};

/// How long changes may wait before the file is written, as the app's `scheduleSave`.
pub(super) const SAVE_AFTER: Duration = Duration::from_millis(300);
/// The wait after a write that failed.
const RETRY_AFTER: Duration = Duration::from_secs(5);
/// How many answers are kept for commands sent again.
const KEPT_ANSWERS: usize = 32;

/// What every hosted chat is given.
pub(super) struct Given {
    pub(super) store: Box<dyn SessionStore>,
    pub(super) clock: Box<dyn Clock + Send + Sync>,
    /// A new queued message's id.
    pub(super) new_id: Box<dyn Fn() -> String + Send + Sync>,
}

/// A chat and what waits on it.
#[derive(Default)]
pub(super) struct State {
    /// The file's members in order; `messages` and `events` are only their places.
    members: Vec<(String, Value)>,
    /// The messages as the file holds them, and the same read.
    raw: Vec<Value>,
    pub(super) messages: Vec<AgentMessage>,
    pub(super) events: Vec<Event>,
    pub(super) waiting: Waiting,
    pub(super) cards: Cards,
    /// A run is going: from `run` or `begin` to `done`.
    pub(super) running: bool,
    pub(super) steerable: bool,
    pub(super) turn: Option<Arc<dyn TurnRun>>,
    pub(super) closed: bool,
    /// Another writer changed the file: the chat is dropped, unwritten.
    pub(super) stale: bool,
    /// Items the app has not said it has, each with its `n`.
    out: VecDeque<(u64, Value)>,
    items: u64,
    /// The highest `n` given in an answer.
    handed: u64,
    /// The last commands with an id and their answers, for one that is sent again.
    done: VecDeque<(String, Value)>,
    dirty: Option<Instant>,
    /// The last write failed, and the app was told.
    failing: bool,
    /// Who follows the chat ([`super::watch`]).
    pub(super) watchers: Vec<super::watch::Watcher>,
}

/// The lock of one chat, and the signal that its state changed.
#[derive(Default)]
pub(super) struct Chat {
    pub(super) state: Mutex<State>,
    pub(super) changed: Condvar,
}

impl Chat {
    pub(super) fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// A guest's message in a shared chat starts so (shared-chat.ts `guestMessage`).
pub(super) const GUEST: &str = "[Guest: ";

/// The messages read, or `None` when one is no message.
pub(super) fn read_messages(raw: &[Value]) -> Option<Vec<AgentMessage>> {
    raw.iter().map(AgentMessage::from_value).collect()
}

impl State {
    /// The chat of a file's text; `None` when it could not be written back byte for byte.
    pub(super) fn open(id: &str, file: &str) -> Option<State> {
        let value = Value::parse(file)?;
        let Value::Obj(mut members) = value.clone() else { return None };
        // `ChatOwner` stamps `updatedAt`, so a file without one could never be written.
        if value.write() != file || text(&value, "id") != id || value.get("updatedAt").and_then(Value::as_str).is_none() {
            return None;
        }
        let mut list = |key: &str| {
            let (_, value) = members.iter_mut().find(|(k, _)| k == key)?;
            match std::mem::replace(value, Value::Null) {
                Value::Arr(items) => Some(items),
                _ => None,
            }
        };
        let (raw, events) = (list("messages")?, list("events")?);
        let messages = read_messages(&raw)?;
        let events = events.iter().map(Event::from_value).collect::<Option<Vec<_>>>()?;
        Some(State { members, raw, messages, events, steerable: true, ..State::default() })
    }

    /// The chat as its file holds it.
    pub(super) fn record(&self) -> Value {
        let members = self.members.iter().map(|(key, value)| {
            let value = match key.as_str() {
                "messages" => Value::Arr(self.raw.clone()),
                "events" => Value::Arr(self.events.iter().map(Wire::to_value).collect()),
                _ => value.clone(),
            };
            (key.clone(), value)
        });
        Value::Obj(members.collect())
    }

    pub(super) fn member(&self, key: &str) -> Option<&Value> {
        self.members.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    /// Sets a member to `null`, which [`Self::set`] takes as a removal.
    pub(super) fn set_null(&mut self, key: &str) {
        match self.members.iter_mut().find(|(k, _)| k == key) {
            Some((_, value)) => *value = Value::Null,
            None => self.members.push((key.to_string(), Value::Null)),
        }
        self.touch_file();
    }

    /// Sets a member, or takes it off with `Null`.
    pub(super) fn set(&mut self, key: &str, value: Value) {
        let at = self.members.iter().position(|(k, _)| k == key);
        match (at, value) {
            (Some(at), Value::Null) => {
                self.members.remove(at);
            }
            (Some(at), value) => self.members[at].1 = value,
            (None, Value::Null) => {}
            (None, value) => self.members.push((key.to_string(), value)),
        }
        self.touch_file();
    }

    fn touch_file(&mut self) {
        self.dirty.get_or_insert_with(Instant::now);
    }

    /// Adds an item for the app.
    pub(super) fn put(&mut self, kind: &str, value: Value) {
        self.items += 1;
        let item = object(vec![("n", Value::number(self.items as f64)), (kind, value)]);
        self.out.push_back((self.items, item));
    }

    /// The items not yet in any answer, for a command's. They stay until the app says it has them.
    pub(super) fn fresh_items(&mut self) -> Vec<Value> {
        let handed = std::mem::replace(&mut self.handed, self.items);
        self.out.iter().filter(|(n, _)| *n > handed).map(|(_, item)| item.clone()).collect()
    }

    /// `next`'s items. With `after` (the highest `n` the app applied) everything above it, again if need be; without,
    /// what no answer had yet, once.
    pub(super) fn take_items(&mut self, after: Option<u64>) -> Vec<Value> {
        let Some(after) = after else {
            let items = self.fresh_items();
            self.out.clear();
            return items;
        };
        self.out.retain(|(n, _)| *n > after);
        self.handed = self.items;
        self.out.iter().map(|(_, item)| item.clone()).collect()
    }

    pub(super) fn has_items(&self, after: Option<u64>) -> bool {
        self.items > after.unwrap_or(self.handed)
    }

    /// The answer this command id had.
    pub(super) fn answered_before(&self, id: &str) -> Option<Value> {
        self.done.iter().find(|(done, _)| done == id).map(|(_, answer)| answer.clone())
    }

    pub(super) fn remember(&mut self, id: &str, answer: Value) {
        if self.done.len() >= KEPT_ANSWERS {
            self.done.pop_front();
        }
        self.done.push_back((id.to_string(), answer));
    }

    pub(super) fn busy(&self) -> bool {
        self.running || !self.cards.nothing_waits()
    }

    /// Numbers and dates an event, keeps it when `persist`, and notes the card it opens or closes.
    pub(super) fn add_event(&mut self, kind: &str, mut members: Vec<(String, Value)>, persist: bool, clock: &dyn Clock) -> Event {
        members.retain(|(k, _)| !matches!(k.as_str(), "type" | "seq" | "at" | "persist"));
        let seq = if persist { self.events.len() as u64 + 1 } else { 0 };
        let event = Event::new(kind, members, seq, &clock.now_iso());
        let of = |key: &str| event.get(key).and_then(Value::as_str).unwrap_or_default();
        match kind {
            "approval_request" => self.cards.wait_for_approval(of("requestId")),
            // Nothing when the user's answer closed it already.
            "approval_result" => drop(self.cards.approve(of("requestId"), of("decision"), "")),
            "question" => self.cards.wait_for_answer(of("questionId")),
            "answer" => drop(self.cards.answer(of("questionId"))),
            _ => {}
        }
        if persist {
            self.events.push(event.clone());
            self.touch_file();
        }
        self.tell(&event);
        event
    }

    /// An event of kesherd's own, which the app is told.
    pub(super) fn push_event(&mut self, push: Push, clock: &dyn Clock) {
        let event = self.add_event(push.kind, push.members, push.persist, clock);
        self.put("event", event.to_value());
    }

    /// Closes the cards a restart left open, as a session does when it is built.
    pub(super) fn expire_unanswered(&mut self, clock: &dyn Clock) {
        for push in expire_unanswered(&self.events.clone()) {
            self.add_event(push.kind, push.members, push.persist, clock);
        }
    }

    /// Adds messages already read by [`read_messages`].
    pub(super) fn add_messages(&mut self, raw: Vec<Value>, read: Vec<AgentMessage>) {
        self.raw.extend(raw);
        self.messages.extend(read);
        self.touch_file();
    }

    pub(super) fn replace_messages(&mut self, raw: Vec<Value>, read: Vec<AgentMessage>) {
        (self.raw, self.messages) = (raw, read);
        self.touch_file();
    }

    fn keep(&mut self, count: usize) {
        self.raw.truncate(count);
        self.messages.truncate(count);
        self.touch_file();
    }

    /// The queue as the app shows it.
    pub(super) fn queue(&self) -> Value {
        let list = self.waiting.list.iter().map(|q| object(vec![("id", Value::text(&q.id)), ("text", Value::text(&q.text)), ("steer", Value::Bool(q.steer)), ("data", q.data.clone())]));
        object(vec![("list", Value::Arr(list.collect())), ("paused", Value::Bool(self.waiting.paused))])
    }

    /// Takes the queued steering messages for the running turn. A guest's message never joins it: it waits for its own.
    pub(super) fn take_steers(&mut self) -> Vec<Queued> {
        let (steers, rest) = std::mem::take(&mut self.waiting.list).into_iter().partition(|q| q.steer && !q.text.starts_with(GUEST));
        self.waiting.list = rest;
        steers
    }

    /// Closes the chat: nothing of it is written after this.
    pub(super) fn let_go(&mut self) {
        (self.closed, self.dirty) = (true, None);
    }

    /// Writes the chat when it changed and the wait is over (or `now`). A failure is told and tried again later.
    pub(super) fn flush(&mut self, id: &str, given: &Given, now: bool) -> Result<(), String> {
        let Some(since) = self.dirty else { return Ok(()) };
        if !now && since.elapsed() < SAVE_AFTER {
            return Ok(());
        }
        let was = self.member("updatedAt").and_then(Value::as_str).unwrap_or_default();
        match given.store.save(id, &self.record().write(), was) {
            Ok(Stamped { updated_at, copy_error }) => {
                (self.dirty, self.failing) = (None, false);
                if let Some((_, value)) = self.members.iter_mut().find(|(k, _)| k == "updatedAt") {
                    *value = Value::text(&updated_at);
                }
                let mut saved = vec![("updatedAt", Value::text(updated_at))];
                saved.extend(copy_error.map(|e| ("copyError", Value::text(e))));
                self.put("saved", object(saved));
                Ok(())
            }
            Err(error) if error == CONFLICT => {
                self.let_go();
                self.stale = true;
                Err(error)
            }
            Err(error) => {
                // A time ahead counts as no time passed until it comes.
                self.dirty = Some(Instant::now() + RETRY_AFTER - SAVE_AFTER);
                if !std::mem::replace(&mut self.failing, true) {
                    self.put("saveFailed", object(vec![("error", Value::text(&error))]));
                }
                Err(error)
            }
        }
    }
}

/// A locked chat, as the rules see it.
pub(super) struct Held<'a> {
    pub(super) id: &'a str,
    pub(super) chat: &'a Chat,
    pub(super) given: &'a Given,
    /// Only empty while [`LiveChat::wait_idle`] waits.
    guard: Option<MutexGuard<'a, State>>,
    /// The command's own options, kept with the message it sends or queues.
    pub(super) extra: Vec<(String, Value)>,
    /// The command's message as sent.
    pub(super) prepared: Option<String>,
    /// The app's policy on the command's edited call.
    pub(super) edit: Option<Result<(), EditRefused>>,
    /// The command's edit, told back with the answer.
    pub(super) edited: Option<Value>,
}

impl<'a> Held<'a> {
    pub(super) fn new(id: &'a str, chat: &'a Chat, given: &'a Given) -> Held<'a> {
        Held { id, chat, given, guard: Some(chat.lock()), extra: Vec::new(), prepared: None, edit: None, edited: None }
    }

    pub(super) fn state(&self) -> &State {
        self.guard.as_ref().expect("the chat is locked")
    }

    pub(super) fn state_mut(&mut self) -> &mut State {
        self.guard.as_mut().expect("the chat is locked")
    }

    /// Starts a run of the app for this.
    fn run(&mut self, members: Vec<(&str, Value)>) {
        let state = self.state_mut();
        (state.running, state.steerable) = (true, true);
        state.put("run", object(members));
    }

    fn answered(&mut self, members: Vec<(&str, Value)>) {
        self.state_mut().put("answered", object(members));
    }
}

impl LiveChat for Held<'_> {
    fn waiting(&mut self) -> &mut Waiting {
        &mut self.state_mut().waiting
    }
    fn busy(&self) -> bool {
        self.state().busy()
    }
    fn can_steer(&self) -> bool {
        self.state().steerable
    }
    fn queue_changed(&mut self) {
        // `send` tells the queue right after it adds its message, before anything else moves it.
        let extra = std::mem::take(&mut self.extra);
        if let Some(Value::Obj(data)) = self.state_mut().waiting.list.last_mut().map(|q| &mut q.data) {
            data.extend(extra);
        }
        let queue = self.state().queue();
        self.state_mut().put("queue", queue);
    }
    fn drain(&mut self) {
        let state = self.state_mut();
        if state.busy() || state.waiting.paused || state.waiting.list.is_empty() {
            return;
        }
        let next = state.waiting.list.remove(0);
        self.queue_changed();
        self.run(vec![("text", Value::text(next.text)), ("options", next.data)]);
    }
    fn send_now(&mut self, text: &str, options: &Value) -> Result<(), String> {
        let mut options = options.clone();
        if let Value::Obj(members) = &mut options {
            members.append(&mut self.extra);
        }
        self.run(vec![("text", Value::text(text)), ("options", options)]);
        Ok(())
    }
    fn new_id(&mut self) -> String {
        (self.given.new_id)()
    }
    fn stop_turn(&mut self) {
        let state = self.state_mut();
        if let Some(turn) = &state.turn {
            turn.cancel();
        }
        state.put("stop", object(Vec::new()));
    }
    fn wait_idle(&mut self, ms: u64) -> bool {
        let guard = self.guard.take().expect("the chat is locked");
        let (guard, _) = self.chat.changed.wait_timeout_while(guard, Duration::from_millis(ms), |s| s.busy() && !s.closed).unwrap_or_else(PoisonError::into_inner);
        let idle = !guard.busy();
        self.guard = Some(guard);
        idle
    }
    fn events(&self) -> &[Event] {
        &self.state().events
    }
    fn messages(&self) -> &[AgentMessage] {
        &self.state().messages
    }
    fn model_id(&self) -> &str {
        self.state().member("modelId").and_then(Value::as_str).unwrap_or_default()
    }
    fn touched(&mut self) {
        self.state_mut().put("touched", Value::Bool(true));
    }
    fn prepare(&mut self, typed: &str) -> String {
        self.prepared.clone().unwrap_or_else(|| typed.to_string())
    }
    fn regenerate(&mut self, keep: usize, of_user: u64) -> Result<(), String> {
        let clock = self.given.clock.as_ref();
        let state = self.guard.as_mut().expect("the chat is locked");
        state.keep(keep);
        let of_user = Value::number(of_user as f64);
        state.push_event(Push { kind: "regenerated", members: vec![("ofUser".to_string(), of_user.clone())], persist: true }, clock);
        self.run(vec![("again", Value::Bool(true)), ("ofUser", of_user)]);
        Ok(())
    }
    fn outcome(&self, request: &str) -> Option<String> {
        self.state().cards.outcome(request).map(str::to_string)
    }
    fn approve(&mut self, request: &str, decision: &str, feedback: Option<&str>) -> bool {
        let clock = self.given.clock.as_ref();
        let state = self.guard.as_mut().expect("the chat is locked");
        let Some(events) = state.cards.approve(request, decision, feedback.unwrap_or_default()) else { return false };
        for event in events {
            state.push_event(event, clock);
        }
        let mut members = vec![("requestId", Value::text(request)), ("decision", Value::text(decision))];
        members.extend(feedback.map(|f| ("feedback", Value::text(f))));
        members.extend(self.edited.take().map(|edit| ("edit", edit)));
        self.answered(members);
        true
    }
    fn approve_edited(&mut self, request: &str, edit: &Value, feedback: Option<&str>) -> Result<(), EditRefused> {
        // No policy sent: the edit was not checked, so nothing is allowed.
        self.edit.clone().unwrap_or_else(|| Err(EditRefused::Invalid("The edit was not checked.".to_string())))?;
        self.edited = Some(edit.clone());
        if LiveChat::approve(self, request, "allow", feedback) {
            Ok(())
        } else {
            Err(EditRefused::Gone("That request is no longer waiting.".to_string()))
        }
    }
    fn answer(&mut self, question: &str, text: &str) -> bool {
        if !self.state_mut().cards.answer(question) {
            return false;
        }
        self.answered(vec![("questionId", Value::text(question)), ("text", Value::text(text))]);
        true
    }
}

impl OpenChat for Held<'_> {
    fn busy(&self) -> bool {
        self.state().busy()
    }
    fn events(&self) -> &[Event] {
        &self.state().events
    }
    fn messages(&self) -> &[AgentMessage] {
        &self.state().messages
    }
    fn push(&mut self, event: Push) {
        let clock = self.given.clock.as_ref();
        self.guard.as_mut().expect("the chat is locked").push_event(event, clock);
    }
    fn say(&mut self, message: String) {
        let raw = object(vec![("role", Value::text("user")), ("content", Value::text(message))]);
        let read = read_messages(std::slice::from_ref(&raw)).unwrap_or_default();
        let state = self.state_mut();
        state.put("message", raw.clone());
        state.add_messages(vec![raw], read);
    }
    fn save(&mut self) -> Result<(), String> {
        let (id, given) = (self.id, self.given);
        self.state_mut().flush(id, given, true)
    }
}
