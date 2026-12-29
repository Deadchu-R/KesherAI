//! What the task engine asks of the app (docs/KESHERD.md, "Host calls"; WORK_PARTS TR8). The engine calls
//! [`AppLink::tell`] or [`AppLink::ask`]; the app takes the calls and posts its answers with [`AppLink::exchange`]
//! (`POST /v1/task-engine`). The app may be closed at any time, so each call says what happens then ([`CALLS`]), and no
//! answer is always an error to the engine, never a yes. An answer here cannot answer an owner's ask: those come only by
//! the routes that name who answered (`port/task_engine.rs`).
//!
//! It also holds what the app hands over: the last settings copy, the GitHub sign-in token and the model connections'
//! keys ([`super::keys`]), all in memory only. The token and the keys are dropped when the app says goodbye, restarts or
//! stops answering.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::keys::{Keys, APP_CLOSED};
use crate::json::Value;
use crate::providers::api::ProviderConfig;

/// How long after its last exchange the app still counts as connected.
const CONNECTED_FOR: Duration = Duration::from_secs(10);
/// The most calls held for the app.
const MAX_QUEUED: usize = 500;
/// The longest GitHub token taken.
const MAX_TOKEN: usize = 1024;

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

/// Every host call by name. A name that is not here is refused.
pub const CALLS: &[(&str, Closed)] = &[
    ("notify", Closed::Keep),
    ("asksClosed", Closed::Keep),
    ("messageAnswered", Closed::Keep),
    ("saveReport", Closed::Keep),
    ("forClaude", Closed::Keep),
    ("onStuckStop", Closed::Keep),
    ("chatCodeChanged", Closed::Keep),
    ("progress", Closed::Drop),
    ("progressEnd", Closed::Drop),
    ("changed", Closed::Drop),
    ("cancel", Closed::Drop),
    ("board.read", Closed::Fail),
    ("board.change", Closed::Fail),
    ("chat.open", Closed::Fail),
    ("coder.ready", Closed::Fail),
    ("coder.models", Closed::Fail),
    ("coder.free", Closed::Fail),
    ("coder.run", Closed::Fail),
    ("research.ready", Closed::Fail),
    ("research.run", Closed::Fail),
    ("research.viaModel", Closed::Fail),
    ("batch.create", Closed::Fail),
    ("batch.poll", Closed::Fail),
    ("batch.results", Closed::Fail),
    ("helpers.ask", Closed::Fail),
    ("helpers.look", Closed::Fail),
    ("dispatchModel.ask", Closed::Fail),
    ("dispatchModel.peakRssMb", Closed::Fail),
    ("designProposals", Closed::Fail),
    ("busy", Closed::Fail),
    ("gameActive", Closed::Fail),
    ("heavy", Closed::Fail),
    ("localRuns", Closed::Fail),
    ("selfWorkDown", Closed::Fail),
    ("draining", Closed::Fail),
    ("lowSpace", Closed::Fail),
];

/// Why a question has no answer.
#[derive(Debug, Clone, PartialEq)]
pub enum Unanswered {
    /// No app is connected, or it restarted while it had the question.
    Closed,
    /// No answer in time.
    TimedOut,
    /// The app answered with an error.
    Failed(String),
    /// Not a call of [`CALLS`], or too many are waiting.
    Refused,
}

/// A secret held in memory: `Debug` never shows it, and nothing writes it.
#[derive(Clone, PartialEq)]
pub struct Secret(String);

impl Secret {
    /// The value, for the one place that hands it to git.
    pub fn reveal(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret")
    }
}

struct Entry {
    id: u64,
    name: &'static str,
    args: Value,
    /// Handed to the app, not yet answered or acknowledged.
    sent: bool,
}

#[derive(Default)]
struct State {
    queue: Vec<Entry>,
    /// Answers of the questions still waited for.
    answers: Vec<(u64, Result<Value, Unanswered>)>,
    last: u64,
    seen: Option<Instant>,
    /// Exchanges waiting for a call now.
    polls: usize,
    copy: Option<Value>,
    github: Option<Secret>,
    keys: Keys,
}

impl State {
    fn connected(&self) -> bool {
        self.polls > 0 || self.seen.is_some_and(|at| at.elapsed() < CONNECTED_FOR)
    }

    /// Queues a call; a full queue drops its oldest note.
    fn push(&mut self, name: &'static str, args: Value) -> Option<u64> {
        if self.queue.len() >= MAX_QUEUED {
            let note = self.queue.iter().position(|e| closed_of(e.name).is_some_and(|(_, c)| c != Closed::Fail))?;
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

    fn drop_if_gone(&mut self) {
        if !self.connected() {
            self.forget();
        }
    }

    /// A new app: what the last one had is lost to the questions and sent again for the notes.
    fn hello(&mut self) {
        let mut lost = Vec::new();
        self.queue.retain_mut(|e| {
            let keeps = closed_of(e.name).is_some_and(|(_, c)| c == Closed::Keep);
            if e.sent && !keeps {
                lost.push(e.id);
                return false;
            }
            e.sent = false;
            true
        });
        self.answers.extend(lost.into_iter().map(|id| (id, Err(Unanswered::Closed))));
        self.forget();
    }

    fn forget(&mut self) {
        self.github = None;
        self.keys = Keys::default();
    }

    /// One entry of `done`: a note is forgotten, a question gets its answer.
    fn done(&mut self, item: &Value) {
        let Some(id) = item.get("id").and_then(Value::as_f64).map(|n| n as u64) else { return };
        let Some(at) = self.queue.iter().position(|e| e.id == id && e.sent) else { return };
        let entry = self.queue.remove(at);
        if closed_of(entry.name).is_some_and(|(_, c)| c == Closed::Fail) {
            let answer = match item.get("error").and_then(Value::as_str) {
                Some(error) => Err(Unanswered::Failed(error.to_string())),
                None => Ok(item.get("result").cloned().unwrap_or(Value::Null)),
            };
            self.answers.push((id, answer));
        }
    }

    /// The calls not handed out yet, now marked as handed out.
    fn take(&mut self) -> Vec<Value> {
        let mut out = Vec::new();
        self.queue.retain_mut(|e| {
            if !e.sent {
                e.sent = true;
                out.push(Value::Obj(vec![("id".into(), Value::number(e.id as f64)), ("name".into(), Value::text(e.name)), ("args".into(), e.args.clone())]));
            }
            // A note of the moment needs no acknowledgement.
            closed_of(e.name).is_some_and(|(_, c)| c != Closed::Drop)
        });
        out
    }
}

fn closed_of(name: &str) -> Option<(&'static str, Closed)> {
    CALLS.iter().find(|(n, _)| *n == name).copied()
}

fn token(value: &Value) -> Option<Secret> {
    let text = value.as_str()?;
    (!text.is_empty() && text.len() <= MAX_TOKEN && text.bytes().all(|b| b.is_ascii_graphic())).then(|| Secret(text.to_string()))
}

/// The one channel between the engine and the app.
pub struct AppLink {
    state: Mutex<Option<State>>,
    changed: Condvar,
}

/// The server's channel: what `POST /v1/task-engine` and the engine share.
pub static APP: AppLink = AppLink::new();

impl Default for AppLink {
    fn default() -> Self {
        AppLink::new()
    }
}

impl AppLink {
    /// An empty channel with no app.
    pub const fn new() -> Self {
        AppLink { state: Mutex::new(None), changed: Condvar::new() }
    }

    fn lock(&self) -> MutexGuard<'_, Option<State>> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn with<R>(&self, work: impl FnOnce(&mut State) -> R) -> R {
        work(self.lock().get_or_insert_with(State::default))
    }

    /// Whether an app exchanged lately.
    pub fn connected(&self) -> bool {
        self.with(|s| s.connected())
    }

    /// A note for the app; `false` when it was not taken (unknown, a question, or dropped with no app).
    pub fn tell(&self, name: &str, args: Value) -> bool {
        let taken = match closed_of(name) {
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

    /// [`AppLink::ask`] that ends when `stop` is set: the app is told to `cancel` the call.
    pub fn ask_until(&self, name: &str, args: Value, wait: Duration, stop: Option<&AtomicBool>) -> Result<Value, Unanswered> {
        let Some((name, Closed::Fail)) = closed_of(name) else { return Err(Unanswered::Refused) };
        let deadline = Instant::now() + wait;
        let mut guard = self.lock();
        let state = guard.get_or_insert_with(State::default);
        if !state.connected() {
            return Err(Unanswered::Closed);
        }
        let id = state.push(name, args).ok_or(Unanswered::Refused)?;
        self.changed.notify_all();
        loop {
            let state = guard.get_or_insert_with(State::default);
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

    /// One turn of the app: `{"hello"?: true, "github"?: string | null, "keys"?: [..] | null, "done"?: [{"id", "result"
    /// | "error"}]}`. Answers the calls waiting for it, after at most `wait` when there are none. `{"bye": true}`, the
    /// app closing, drops the token and the keys and hands out nothing.
    pub fn exchange(&self, body: &Value, wait: Duration) -> Vec<Value> {
        let deadline = Instant::now() + wait;
        let mut guard = self.lock();
        let state = guard.get_or_insert_with(State::default);
        if matches!(body.get("bye"), Some(Value::Bool(true))) {
            state.forget();
            state.seen = None;
            self.changed.notify_all();
            return Vec::new();
        }
        state.seen = Some(Instant::now());
        if matches!(body.get("hello"), Some(Value::Bool(true))) {
            state.hello();
        }
        if let Some(value) = body.get("github") {
            state.github = token(value);
        }
        if let Some(value) = body.get("keys") {
            state.keys = Keys::from_value(value);
        }
        if let Some(Value::Arr(done)) = body.get("done") {
            done.iter().for_each(|item| state.done(item));
        }
        state.polls += 1;
        self.changed.notify_all();
        loop {
            let state = guard.get_or_insert_with(State::default);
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

    /// Keeps the app's last copy of the settings (and `me`, `lang`, `worktreesRoot`).
    pub fn set_copy(&self, copy: Value) {
        self.with(|s| s.copy = Some(copy));
    }

    /// The last copy; `None` until an app sent one.
    pub fn copy(&self) -> Option<Value> {
        self.with(|s| s.copy.clone())
    }

    /// The GitHub sign-in token the app handed over; without one git uses its own sign-in.
    pub fn github_token(&self) -> Option<Secret> {
        self.with(|s| {
            s.drop_if_gone();
            s.github.clone()
        })
    }

    /// Puts the handed-over key into a connection ([`Keys::fill`]); with no app a connection that needs a key fails with
    /// [`APP_CLOSED`] and has none.
    pub fn fill_key(&self, config: &mut ProviderConfig) -> Result<(), &'static str> {
        self.with(|s| {
            s.drop_if_gone();
            if !s.connected() && config.api_key.is_some() {
                config.api_key = None;
                return Err(APP_CLOSED);
            }
            s.keys.fill(config)
        })
    }

    /// Whether any key or token is held.
    pub fn holds_secrets(&self) -> bool {
        self.with(|s| s.github.is_some() || !s.keys.is_empty())
    }

    /// Drops the token and the keys when the app stopped answering; the engine's clock calls it.
    pub fn sweep(&self) {
        self.with(State::drop_if_gone);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::keys::NO_KEY;
    use std::sync::Arc;

    const SOON: Duration = Duration::from_millis(20);
    const LONG: Duration = Duration::from_secs(5);

    fn json(text: &str) -> Value {
        Value::parse(text).expect("JSON")
    }

    fn names(calls: &[Value]) -> Vec<String> {
        calls.iter().filter_map(|c| c.get("name").and_then(Value::as_str).map(str::to_string)).collect()
    }

    #[test]
    fn with_no_app_a_note_is_kept_or_dropped_and_a_question_fails() {
        let link = AppLink::new();
        assert!(link.tell("notify", json("{}")));
        assert!(!link.tell("progress", json("{}")));
        assert_eq!(link.ask("board.read", json("{}"), LONG), Err(Unanswered::Closed));
        assert_eq!(link.ask("rm", json("{}"), LONG), Err(Unanswered::Refused));
        assert!(!link.tell("board.read", json("{}")));
        assert_eq!(names(&link.exchange(&json(r#"{"hello":true}"#), SOON)), ["notify"]);
    }

    #[test]
    fn a_note_of_the_moment_is_handed_out_once() {
        let link = AppLink::new();
        link.exchange(&json("{}"), Duration::ZERO);
        assert!(link.tell("progress", json("{}")));
        assert_eq!(names(&link.exchange(&json("{}"), SOON)), ["progress"]);
        assert!(link.exchange(&json(r#"{"hello":true}"#), SOON).is_empty());
    }

    #[test]
    fn a_kept_note_is_sent_again_to_a_new_app_until_it_is_acknowledged() {
        let link = AppLink::new();
        link.tell("notify", json("{}"));
        assert_eq!(link.exchange(&json("{}"), SOON).len(), 1);
        assert!(link.exchange(&json("{}"), SOON).is_empty());
        assert_eq!(link.exchange(&json(r#"{"hello":true}"#), SOON).len(), 1);
        assert!(link.exchange(&json(r#"{"done":[{"id":1}]}"#), SOON).is_empty());
        assert!(link.exchange(&json(r#"{"hello":true}"#), SOON).is_empty());
    }

    fn asked(link: &Arc<AppLink>, wait: Duration) -> (std::thread::JoinHandle<Result<Value, Unanswered>>, f64) {
        link.exchange(&json("{}"), Duration::ZERO);
        let engine = Arc::clone(link);
        let waiting = std::thread::spawn(move || engine.ask("board.read", json("{}"), wait));
        let calls = link.exchange(&json("{}"), LONG);
        let id = calls[0].get("id").and_then(Value::as_f64).expect("an id");
        (waiting, id)
    }

    #[test]
    fn a_question_gets_the_apps_answer_or_its_error() {
        let link = Arc::new(AppLink::new());
        let (waiting, id) = asked(&link, LONG);
        link.exchange(&json(&format!(r#"{{"done":[{{"id":{id},"result":[1]}}]}}"#)), Duration::ZERO);
        assert_eq!(waiting.join().unwrap(), Ok(json("[1]")));
        let (waiting, id) = asked(&link, LONG);
        link.exchange(&json(&format!(r#"{{"done":[{{"id":{id},"error":"no"}}]}}"#)), Duration::ZERO);
        assert_eq!(waiting.join().unwrap(), Err(Unanswered::Failed("no".into())));
    }

    #[test]
    fn no_answer_in_time_is_an_error_and_the_app_is_told_to_stop() {
        let link = Arc::new(AppLink::new());
        let (waiting, id) = asked(&link, Duration::from_millis(100));
        assert_eq!(waiting.join().unwrap(), Err(Unanswered::TimedOut));
        let calls = link.exchange(&json("{}"), SOON);
        assert_eq!(names(&calls), ["cancel"]);
        assert_eq!(calls[0].get("args").and_then(|a| a.get("id")).and_then(Value::as_f64), Some(id));
    }

    #[test]
    fn a_restarted_app_ends_the_questions_the_old_one_had() {
        let link = Arc::new(AppLink::new());
        let (waiting, _) = asked(&link, LONG);
        link.exchange(&json(r#"{"hello":true}"#), Duration::ZERO);
        assert_eq!(waiting.join().unwrap(), Err(Unanswered::Closed));
    }

    #[test]
    fn the_token_stays_in_memory_and_out_of_debug_text() {
        let link = AppLink::new();
        link.exchange(&json(r#"{"github":"gho_made-up"}"#), Duration::ZERO);
        let held = link.github_token().expect("held");
        assert_eq!(held.reveal(), "gho_made-up");
        assert_eq!(format!("{held:?}"), "Secret");
        link.exchange(&json("{}"), Duration::ZERO);
        assert!(link.github_token().is_some(), "an exchange without it changes nothing");
        link.exchange(&json(r#"{"github":null}"#), Duration::ZERO);
        assert!(link.github_token().is_none());
        link.exchange(&json(r#"{"github":"a b"}"#), Duration::ZERO);
        assert!(link.github_token().is_none());
        link.exchange(&json(r#"{"github":"x"}"#), Duration::ZERO);
        link.exchange(&json(r#"{"hello":true}"#), Duration::ZERO);
        assert!(link.github_token().is_none(), "a new app hands it over again");
    }

    const HANDED: &str = r#"{"keys":[{"id":"c1","type":"openai-compatible","baseUrl":"https://api.example.test/v1","key":"made-up-key-1"}]}"#;

    fn connection() -> ProviderConfig {
        use crate::json::Wire;
        ProviderConfig::from_value(&json(r#"{"id":"c1","type":"openai-compatible","baseUrl":"https://api.example.test/v1","apiKey":"enc:v1:sealed"}"#)).unwrap()
    }

    fn filled(link: &AppLink) -> Result<Option<String>, &'static str> {
        let mut config = connection();
        let out = link.fill_key(&mut config);
        let key = config.api_key.map(|k| k.0);
        out.map(|()| key.clone()).inspect_err(|_| assert_eq!(key, None, "no key is left on an error"))
    }

    #[test]
    fn keys_are_there_only_while_the_app_is() {
        let link = AppLink::new();
        assert_eq!(filled(&link), Err(APP_CLOSED));
        link.exchange(&json(HANDED), Duration::ZERO);
        assert_eq!(filled(&link), Ok(Some("made-up-key-1".into())));

        // Goodbye.
        link.exchange(&json(r#"{"bye":true}"#), Duration::ZERO);
        assert!(!link.holds_secrets() && !link.connected());
        assert_eq!(filled(&link), Err(APP_CLOSED));

        // A new app hands them over again, and `null` takes them back.
        link.exchange(&json(HANDED), Duration::ZERO);
        link.exchange(&json(r#"{"hello":true}"#), Duration::ZERO);
        assert_eq!(filled(&link), Err(NO_KEY));
        link.exchange(&json(HANDED), Duration::ZERO);
        link.exchange(&json(r#"{"keys":null}"#), Duration::ZERO);
        assert_eq!(filled(&link), Err(NO_KEY));
    }

    #[test]
    fn an_app_that_stops_answering_loses_its_keys() {
        let link = AppLink::new();
        link.exchange(&json(HANDED), Duration::ZERO);
        link.sweep();
        assert!(link.holds_secrets(), "still connected");
        link.with(|s| s.seen = Instant::now().checked_sub(CONNECTED_FOR));
        link.sweep();
        assert!(!link.holds_secrets());
    }

    #[test]
    fn a_key_goes_only_to_the_connection_it_came_with() {
        use crate::json::Wire;
        let link = AppLink::new();
        link.exchange(&json(HANDED), Duration::ZERO);
        for other in [
            r#"{"id":"c2","type":"openai-compatible","baseUrl":"https://api.example.test/v1","apiKey":"x"}"#,
            r#"{"id":"c1","type":"anthropic","baseUrl":"https://api.example.test/v1","apiKey":"x"}"#,
            r#"{"id":"c1","type":"openai-compatible","baseUrl":"https://elsewhere.example.test/v1","apiKey":"x"}"#,
            r#"{"id":"c1","type":"openai-compatible","apiKey":"x"}"#,
        ] {
            let mut config = ProviderConfig::from_value(&json(other)).unwrap();
            assert_eq!(link.fill_key(&mut config), Err(NO_KEY), "{other}");
            assert!(config.api_key.is_none());
        }
        let mut keyless = ProviderConfig::from_value(&json(r#"{"id":"c1","type":"ollama"}"#)).unwrap();
        assert_eq!(link.fill_key(&mut keyless), Ok(()));
        assert!(keyless.api_key.is_none());
    }

    #[test]
    fn the_keys_are_never_in_debug_text() {
        let held = Keys::from_value(json(HANDED).get("keys").unwrap());
        assert_eq!(format!("{held:?}"), "Keys(1 held)");
        let link = AppLink::new();
        link.exchange(&json(HANDED), Duration::ZERO);
        let mut config = connection();
        link.fill_key(&mut config).unwrap();
        assert!(!format!("{config:?}").contains("made-up-key"));
    }

    #[test]
    fn a_full_queue_drops_notes_and_not_questions() {
        let link = AppLink::new();
        for _ in 0..MAX_QUEUED + 5 {
            link.tell("notify", Value::Null);
        }
        let calls = link.exchange(&json("{}"), Duration::ZERO);
        assert_eq!(calls.len(), MAX_QUEUED);
        assert_eq!(calls[0].get("id").and_then(Value::as_f64), Some(6.0));
    }
}
