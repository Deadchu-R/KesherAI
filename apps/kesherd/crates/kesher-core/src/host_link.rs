//! What a group of kesherd asks of the app (docs/KESHERD.md, "Host calls"; RUST_SPLIT.md, "Fast track", W-2). Each group
//! has its own [`HostLink`] with its own table of calls: it calls [`HostLink::tell`] or [`HostLink::ask`], the app takes
//! the calls and posts its answers with [`HostLink::exchange`]. The app may be closed at any time, so each call of a table
//! says what happens then ([`Closed`]), and no answer is always an error, never a yes. An answer here cannot answer an
//! owner's ask.
//!
//! A group's channel is a `static` of this type and a `POST` module in `src/endpoints/` that hands it to [`accept`] and
//! [`answer`]. The server checks the bearer token before any endpoint (`routing.rs`), so a new one needs no check of its
//! own; it declines while its group is off, and has its own rule in the guard and line in `rpc-v1.json`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Reply};

/// How long after its last exchange the app still counts as connected.
const CONNECTED_FOR: Duration = Duration::from_secs(10);
/// The most calls held for the app, per group.
pub(crate) const MAX_QUEUED: usize = 500;
/// The largest answer: a whole task board, or a batch's results.
const MAX_BODY: usize = 8 * 1024 * 1024;
/// The longest wait for a call, in seconds; the app counts as connected all through it.
const MAX_WAIT: f64 = 20.0;
/// The call every group has: the app is told to stop one it was given.
const CANCEL: &str = "cancel";

/// What a call does when no app is connected.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Closed {
    /// A note held until an app says it has handled it.
    Keep,
    /// A note that is only of use now: dropped.
    Drop,
    /// A question: it fails at once, and the engine waits, skips or takes the free answer (docs table).
    Fail,
}

/// A group's calls by name. A name that is not there is refused; `cancel` is every group's.
pub type Calls = &'static [(&'static str, Closed)];

/// Why a question has no answer.
#[derive(Debug, Clone, PartialEq)]
pub enum Unanswered {
    /// No app is connected, or it restarted while it had the question.
    Closed,
    /// No answer in time.
    TimedOut,
    /// The app answered with an error.
    Failed(String),
    /// Not a call of the group's table, or too many are waiting.
    Refused,
}

struct Entry {
    id: u64,
    name: &'static str,
    args: Value,
    /// Handed to the app, not yet answered or acknowledged.
    sent: bool,
}

struct State {
    calls: Calls,
    queue: Vec<Entry>,
    /// Answers of the questions still waited for.
    answers: Vec<(u64, Result<Value, Unanswered>)>,
    last: u64,
    seen: Option<Instant>,
    /// Exchanges waiting for a call now.
    polls: usize,
}

impl State {
    fn new(calls: Calls) -> Self {
        State { calls, queue: Vec::new(), answers: Vec::new(), last: 0, seen: None, polls: 0 }
    }

    fn connected(&self) -> bool {
        self.polls > 0 || self.seen.is_some_and(|at| at.elapsed() < CONNECTED_FOR)
    }

    fn closed_of(&self, name: &str) -> Option<(&'static str, Closed)> {
        closed_of(self.calls, name)
    }

    /// Queues a call; a full queue drops its oldest note.
    fn push(&mut self, name: &'static str, args: Value) -> Option<u64> {
        if self.queue.len() >= MAX_QUEUED {
            let calls = self.calls;
            let note = self.queue.iter().position(|e| closed_of(calls, e.name).is_some_and(|(_, c)| c != Closed::Fail))?;
            self.queue.remove(note);
        }
        self.last += 1;
        self.queue.push(Entry { id: self.last, name, args, sent: false });
        Some(self.last)
    }

    /// A question ends without an answer from the app. One it already has is told to stop.
    fn give_up(&mut self, id: u64) {
        let Some(at) = self.queue.iter().position(|e| e.id == id) else { return };
        if self.queue.remove(at).sent {
            self.push("cancel", Value::Obj(vec![("id".into(), Value::number(id as f64))]));
        }
    }

    /// A new app: what the last one had is lost to the questions and sent again for the notes.
    fn hello(&mut self) {
        let calls = self.calls;
        let mut lost = Vec::new();
        self.queue.retain_mut(|e| {
            let keeps = closed_of(calls, e.name).is_some_and(|(_, c)| c == Closed::Keep);
            if e.sent && !keeps {
                lost.push(e.id);
                return false;
            }
            e.sent = false;
            true
        });
        self.answers.extend(lost.into_iter().map(|id| (id, Err(Unanswered::Closed))));
    }

    /// One entry of `done`: a note is forgotten, a question gets its answer.
    fn done(&mut self, item: &Value) {
        let Some(id) = item.get("id").and_then(Value::as_f64).map(|n| n as u64) else { return };
        let Some(at) = self.queue.iter().position(|e| e.id == id && e.sent) else { return };
        let entry = self.queue.remove(at);
        if self.closed_of(entry.name).is_some_and(|(_, c)| c == Closed::Fail) {
            let answer = match item.get("error").and_then(Value::as_str) {
                Some(error) => Err(Unanswered::Failed(error.to_string())),
                None => Ok(item.get("result").cloned().unwrap_or(Value::Null)),
            };
            self.answers.push((id, answer));
        }
    }

    /// The calls not handed out yet, now marked as handed out.
    fn take(&mut self) -> Vec<Value> {
        let calls = self.calls;
        let mut out = Vec::new();
        self.queue.retain_mut(|e| {
            if !e.sent {
                e.sent = true;
                out.push(Value::Obj(vec![("id".into(), Value::number(e.id as f64)), ("name".into(), Value::text(e.name)), ("args".into(), e.args.clone())]));
            }
            // A note of the moment needs no acknowledgement.
            closed_of(calls, e.name).is_some_and(|(_, c)| c != Closed::Drop)
        });
        out
    }
}

fn closed_of(calls: Calls, name: &str) -> Option<(&'static str, Closed)> {
    calls.iter().copied().find(|(n, _)| *n == name).or((name == CANCEL).then_some((CANCEL, Closed::Drop)))
}

/// The one channel between a group and the app.
pub struct HostLink {
    calls: Calls,
    state: Mutex<Option<State>>,
    changed: Condvar,
}

impl HostLink {
    /// An empty channel with no app, for the calls of one group.
    pub const fn new(calls: Calls) -> Self {
        HostLink { calls, state: Mutex::new(None), changed: Condvar::new() }
    }

    fn lock(&self) -> MutexGuard<'_, Option<State>> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn with<R>(&self, work: impl FnOnce(&mut State) -> R) -> R {
        work(self.lock().get_or_insert_with(|| State::new(self.calls)))
    }

    /// Whether an app exchanged lately.
    pub fn connected(&self) -> bool {
        self.with(|s| s.connected())
    }

    /// A note for the app; `false` when it was not taken (unknown, a question, or dropped with no app).
    pub fn tell(&self, name: &str, args: Value) -> bool {
        let taken = match closed_of(self.calls, name) {
            Some((name, kind @ (Closed::Keep | Closed::Drop))) => self.with(|s| (kind == Closed::Keep || s.connected()) && s.push(name, args).is_some()),
            _ => false,
        };
        self.changed.notify_all();
        taken
    }

    /// A question for the app, waited for at most `wait`.
    pub fn ask(&self, name: &str, args: Value, wait: Duration) -> Result<Value, Unanswered> {
        self.ask_until(name, args, wait, None)
    }

    /// [`HostLink::ask`] that ends when `stop` is set: the app is told to `cancel` the call.
    pub fn ask_until(&self, name: &str, args: Value, wait: Duration, stop: Option<&AtomicBool>) -> Result<Value, Unanswered> {
        let Some((name, Closed::Fail)) = closed_of(self.calls, name) else { return Err(Unanswered::Refused) };
        let deadline = Instant::now() + wait;
        let mut guard = self.lock();
        let state = guard.get_or_insert_with(|| State::new(self.calls));
        if !state.connected() {
            return Err(Unanswered::Closed);
        }
        let id = state.push(name, args).ok_or(Unanswered::Refused)?;
        self.changed.notify_all();
        loop {
            let state = guard.get_or_insert_with(|| State::new(self.calls));
            if let Some(at) = state.answers.iter().position(|(n, _)| *n == id) {
                return state.answers.remove(at).1;
            }
            if stop.is_some_and(|s| s.load(Ordering::SeqCst)) {
                state.give_up(id);
                state.push("cancel", Value::Obj(vec![("id".into(), Value::number(id as f64))]));
                self.changed.notify_all();
                return Err(Unanswered::Failed("stopped".into()));
            }
            let why = if Instant::now() >= deadline {
                Some(Unanswered::TimedOut)
            } else if state.connected() {
                None
            } else {
                Some(Unanswered::Closed)
            };
            if let Some(why) = why {
                state.give_up(id);
                self.changed.notify_all();
                return Err(why);
            }
            let left = deadline.saturating_duration_since(Instant::now()).min(Duration::from_secs(1));
            guard = self.changed.wait_timeout(guard, left).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
    }

    /// Counts the app as connected now: it is at the other end of an exchange.
    pub(crate) fn seen(&self) {
        self.with(|s| s.seen = Some(Instant::now()));
    }

    /// Makes the app one that stopped answering.
    #[cfg(test)]
    pub(crate) fn go_quiet(&self) {
        self.with(|s| s.seen = None);
    }

    /// One turn of the app: `{"hello"?: true, "done"?: [{"id", "result" | "error"}]}`. Answers the calls waiting for it,
    /// after at most `wait` when there are none. `{"bye": true}`, the app closing, disconnects it and hands out nothing.
    pub fn exchange(&self, body: &Value, wait: Duration) -> Vec<Value> {
        let deadline = Instant::now() + wait;
        let mut guard = self.lock();
        let state = guard.get_or_insert_with(|| State::new(self.calls));
        if matches!(body.get("bye"), Some(Value::Bool(true))) {
            state.seen = None;
            self.changed.notify_all();
            return Vec::new();
        }
        state.seen = Some(Instant::now());
        if matches!(body.get("hello"), Some(Value::Bool(true))) {
            state.hello();
        }
        if let Some(Value::Arr(done)) = body.get("done") {
            done.iter().for_each(|item| state.done(item));
        }
        state.polls += 1;
        self.changed.notify_all();
        loop {
            let state = guard.get_or_insert_with(|| State::new(self.calls));
            let calls = state.take();
            let left = deadline.saturating_duration_since(Instant::now());
            if !calls.is_empty() || left.is_zero() {
                state.polls -= 1;
                state.seen = Some(Instant::now());
                return calls;
            }
            guard = self.changed.wait_timeout(guard, left).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
    }
}

/// Checks the length of a host channel's `POST`; `serve` gets the body.
pub(crate) fn accept(req: &Request, serve: fn(&[u8]) -> (u16, String)) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, move |body, _| serve(body)),
        _ => error_json(400, "a Content-Length of at most 8 MiB is required"),
    }
}

/// One turn of the app over the wire: reads the body and its `wait`, and answers `{"calls": [...]}`.
pub(crate) fn answer(body: &[u8], exchange: impl FnOnce(&Value, Duration) -> Vec<Value>) -> (u16, String) {
    let Some(body @ Value::Obj(_)) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is a JSON object")) };
    let wait = body.get("wait").and_then(Value::as_f64).map_or(0.0, |n| n.clamp(0.0, MAX_WAIT));
    let calls = exchange(&body, Duration::from_secs_f64(wait));
    (200, Value::Obj(vec![("calls".into(), Value::Arr(calls))]).write())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::app_link::APP;

    /// A made-up second group.
    static SECOND: HostLink = HostLink::new(&[("file.pick", Closed::Fail), ("said", Closed::Keep)]);

    fn serve(body: &[u8]) -> (u16, String) {
        answer(body, |body, wait| SECOND.exchange(body, wait))
    }

    fn turn(body: &str) -> Value {
        let (code, text) = serve(body.as_bytes());
        assert_eq!(code, 200, "{text}");
        Value::parse(&text).expect("JSON").get("calls").cloned().expect("calls")
    }

    #[test]
    fn a_second_group_calls_the_app_over_its_own_channel() {
        assert_eq!(turn(r#"{"hello":true}"#).write(), "[]");
        std::thread::scope(|scope| {
            let asked = scope.spawn(|| SECOND.ask("file.pick", Value::Obj(Vec::new()), Duration::from_secs(10)));
            assert_eq!(turn(r#"{"wait":10}"#).write(), r#"[{"id":1,"name":"file.pick","args":{}}]"#);
            turn(r#"{"done":[{"id":1,"result":"a"}]}"#);
            assert_eq!(asked.join().unwrap(), Ok(Value::text("a")));
        });
        assert_eq!(serve(b"[]").0, 400);
    }

    #[test]
    fn a_group_has_only_its_own_calls_and_queue() {
        let link = HostLink::new(&[("said", Closed::Keep)]);
        assert!(link.tell("said", Value::Null));
        assert!(!link.tell("notify", Value::Null), "the task engine's call");
        assert_eq!(link.ask("board.read", Value::Null, Duration::ZERO), Err(Unanswered::Refused));
        assert!(APP.exchange(&Value::Null, Duration::ZERO).iter().all(|c| c.get("name").and_then(Value::as_str) != Some("said")));
        assert_eq!(link.exchange(&Value::Null, Duration::ZERO).len(), 1);
    }

    #[test]
    fn every_group_can_be_told_to_stop_a_call() {
        let link = HostLink::new(&[("file.pick", Closed::Fail)]);
        link.exchange(&Value::Null, Duration::ZERO);
        let stop = AtomicBool::new(true);
        std::thread::scope(|scope| {
            let asked = scope.spawn(|| link.ask_until("file.pick", Value::Null, Duration::from_secs(10), Some(&stop)));
            assert_eq!(asked.join().unwrap(), Err(Unanswered::Failed("stopped".into())));
        });
        let names: Vec<_> = link.exchange(&Value::Null, Duration::ZERO).iter().filter_map(|c| c.get("name").and_then(Value::as_str).map(str::to_string)).collect();
        assert_eq!(names, ["cancel"]);
    }
}
