//! A chat's turn whose loop runs here (design D5, stage D): kesherd asks the local model and decides what happens next
//! (`agent::run`); the app keeps the chat and does everything else. Every tool call goes back to the app, which runs it
//! with its own permission rules, approvals and taint, so kesherd runs no program, reads and writes no file, and takes
//! no path from a request. A turn lives in memory; when anything goes wrong the app goes on with its own loop.
//!
//! `POST /v1/turns` starts one and answers `{"turn", "key"}`. `POST /v1/turns/next` with them takes the answer to the
//! last question and waits for the next items, in order: `delta`, `event`, `message`, `reply`, `load`, then one `ask`
//! (`step`, `again`, `send` or `tools`) or `end`. `POST /v1/turns/cancel` stops it.
//! A start with `single` is one call for a model route, without the loop ([`single`]).

pub mod chat_pass;
pub mod chat_run;
pub mod cloud;
pub mod model;
mod plain;
pub mod single;

use std::collections::hash_map::RandomState;
use std::collections::VecDeque;
use std::hash::{BuildHasher, Hasher};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use crate::agent::api::{AgentMessage, Event, EventSink, ModelReply, ModelTurn, Role, ToolCall, ToolOutput, ToolRunner, ToolSpec};
use crate::agent::execute::{Asker, CallInfo, Chat, Mode};
use crate::agent::run::{run_with, Host, Limits, Options};
use crate::json::{Value, Wire};
use crate::providers::api::ToolChatRequest;
use crate::providers::openai_request::LlamaCpp;
use cloud::{CloudModel, Upstream};
use model::{LocalModel, Template};

/// The most chat turns at work at once; single calls have a count of their own, so suggestions never keep a chat out.
pub const MAX_TURNS: usize = 8;
/// A turn the app does not come back to for this long is stopped: a tool may wait hours for an approval.
const FORGOTTEN: Duration = Duration::from_secs(24 * 3600);

/// What a new turn is told.
#[derive(Debug, Clone, PartialEq)]
pub struct Start {
    /// The local engine's port (0 for a cloud turn).
    pub port: u16,
    /// A cloud turn: the app's connection.
    pub cloud: Option<String>,
    /// That connection's address and kind, which kesherd reads from the settings; never from the request.
    pub upstream: Option<Upstream>,
    /// The id of a home-network connection (instead of a port).
    pub server: Option<String>,
    /// Its address, from the app's settings.
    pub home: Option<String>,
    /// The app reaches it as `localhost` (127.0.0.1, then ::1), not as 127.0.0.1.
    pub localhost: bool,
    /// Its key.
    pub key: Option<String>,
    /// The model calls left for this message.
    pub max_steps: usize,
    /// The last step has no tools.
    pub final_step_report: bool,
    /// "Keep answers short": the most lines.
    pub short_answers: Option<usize>,
    /// Made files are asked to be sent.
    pub send_files: bool,
    /// The message asks for several steps.
    pub many_steps: bool,
    /// The names of the app's tools: the nudges ask what exists.
    pub tools: Vec<String>,
    /// One call for a model route instead of a chat's turn.
    pub single: Option<single::Kind>,
}

/// The body of `POST /v1/turns`; anything unknown in it is ignored, and nothing in it is a path or a command.
pub fn parse_start(body: &Value) -> Result<Start, &'static str> {
    let whole = |key: &str, max: f64| body.get(key).and_then(Value::as_f64).filter(|n| n.fract() == 0.0 && *n >= 1.0 && *n <= max);
    let flag = |key: &str| matches!(body.get(key), Some(Value::Bool(true)));
    let cloud = body.get("cloud").and_then(Value::as_str).map(str::to_string);
    let server = body.get("server").and_then(Value::as_str).map(str::to_string);
    if cloud.is_some() && server.is_some() {
        return Err("cloud or server, not both");
    }
    let port = if cloud.is_some() || server.is_some() { 0 } else { whole("port", 65535.0).ok_or("a port is required")? as u16 };
    let key = body.get("apiKey").and_then(Value::as_str).map(str::to_string);
    if key.as_ref().is_some_and(|k| !k.bytes().all(|b| (0x20..=0x7e).contains(&b))) {
        return Err("bad apiKey");
    }
    let single = match body.get("single") {
        None => None,
        Some(v) => Some(v.as_str().and_then(single::Kind::parse).ok_or("unknown single")?),
    };
    Ok(Start {
        single,
        port,
        cloud,
        upstream: None,
        server,
        home: None,
        localhost: flag("localhost"),
        key,
        max_steps: whole("maxSteps", 1000.0).ok_or("maxSteps is required")? as usize,
        final_step_report: flag("finalStepReport"),
        short_answers: whole("shortAnswers", 1000.0).map(|n| n as usize),
        send_files: flag("sendFiles"),
        many_steps: flag("manySteps"),
        tools: match body.get("tools") {
            Some(Value::Arr(a)) => a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
            _ => Vec::new(),
        },
    })
}

#[derive(Default)]
struct Inner {
    out: VecDeque<Value>,
    answer: Option<Value>,
    asking: bool,
    ended: bool,
}

/// One held turn.
pub struct Turn {
    key: String,
    inner: Mutex<Inner>,
    changed: Condvar,
    stop: AtomicBool,
    single: bool,
    seen: Mutex<Instant>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn item(kind: &str, value: Value) -> Value {
    Value::Obj(vec![(kind.to_string(), value)])
}

impl Turn {
    fn put(&self, value: Value) {
        lock(&self.inner).out.push_back(value);
        self.changed.notify_all();
    }

    /// Asks the app and waits for its answer; an error when the turn is stopped. No answer is never taken as one.
    fn ask(&self, ask: Value) -> Result<Value, String> {
        let mut inner = lock(&self.inner);
        inner.asking = true;
        inner.answer = None;
        inner.out.push_back(item("ask", ask));
        self.changed.notify_all();
        loop {
            if self.stop.load(Ordering::Relaxed) {
                return Err("Stopped.".to_string());
            }
            if let Some(answer) = inner.answer.take() {
                return Ok(answer);
            }
            if lock(&self.seen).elapsed() > FORGOTTEN {
                return Err("the app did not come back".to_string());
            }
            inner = self.changed.wait_timeout(inner, Duration::from_millis(500)).unwrap_or_else(PoisonError::into_inner).0;
        }
    }

    /// Takes `answer` for the open question, then waits up to `wait` for items and hands them over. `true`: the turn
    /// has ended and nothing is left.
    pub fn next(&self, answer: Option<Value>, wait: Duration) -> (Vec<Value>, bool) {
        *lock(&self.seen) = Instant::now();
        let mut inner = lock(&self.inner);
        if let Some(answer) = answer.filter(|_| inner.asking) {
            inner.asking = false;
            inner.answer = Some(answer);
            self.changed.notify_all();
        }
        let deadline = Instant::now() + wait;
        while inner.out.is_empty() && !inner.ended {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            inner = self.changed.wait_timeout(inner, left).unwrap_or_else(PoisonError::into_inner).0;
        }
        let items = inner.out.drain(..).collect();
        (items, inner.ended)
    }

    /// Answers the open question without taking items, for a reader that waits on [`next`](Self::next) elsewhere.
    pub fn answer(&self, answer: Value) {
        *lock(&self.seen) = Instant::now();
        let mut inner = lock(&self.inner);
        if inner.asking {
            inner.asking = false;
            inner.answer = Some(answer);
            self.changed.notify_all();
        }
    }

    /// Stops it: the model call ends at its next piece, and an open question is given up.
    pub fn cancel(&self) {
        self.stop.store(true, Ordering::Relaxed);
        self.changed.notify_all();
    }
}

/// The turns kesherd holds.
#[derive(Default)]
pub struct Turns {
    held: Mutex<Vec<(u64, Arc<Turn>)>>,
    last: AtomicU64,
}

/// kesherd's own.
pub static TURNS: std::sync::LazyLock<Turns> = std::sync::LazyLock::new(Turns::default);

fn secret() -> String {
    let part = || RandomState::new().build_hasher().finish();
    format!("{:016x}{:016x}", part(), part())
}

impl Turns {
    /// Starts a turn; `None` when too many are at work.
    pub fn start(&self, start: Start) -> Option<(u64, String)> {
        let single = start.single.is_some();
        let turn = Arc::new(Turn { single, key: secret(), inner: Mutex::default(), changed: Condvar::new(), stop: AtomicBool::new(false), seen: Mutex::new(Instant::now()) });
        let id = {
            let mut held = lock(&self.held);
            held.retain(|(_, t)| !lock(&t.inner).ended || lock(&t.seen).elapsed() < Duration::from_secs(60));
            if held.iter().filter(|(_, t)| t.single == single && !lock(&t.inner).ended).count() >= MAX_TURNS {
                return None;
            }
            let id = self.last.fetch_add(1, Ordering::Relaxed) + 1;
            held.push((id, turn.clone()));
            id
        };
        let key = turn.key.clone();
        thread::spawn(move || {
            let result = catch_unwind(AssertUnwindSafe(|| work(&turn, start))).unwrap_or_else(|_| Err("kesherd failed".to_string()));
            let end = match result {
                Ok(()) => vec![("ok".to_string(), Value::Bool(true))],
                Err(message) => vec![("ok".to_string(), Value::Bool(false)), ("error".to_string(), Value::Str(message))],
            };
            let mut inner = lock(&turn.inner);
            inner.out.push_back(item("end", Value::Obj(end)));
            inner.ended = true;
            drop(inner);
            turn.changed.notify_all();
        });
        Some((id, key))
    }

    /// The turn of this number, only with its key.
    pub fn get(&self, id: u64, key: &str) -> Option<Arc<Turn>> {
        lock(&self.held).iter().find(|(i, t)| *i == id && t.key == key).map(|(_, t)| t.clone())
    }
}

/// The offered tools, as the app last listed them. Running one here is refused: the app runs them.
struct Offered(Arc<Mutex<Vec<ToolSpec>>>);

impl ToolRunner for Offered {
    fn specs(&self) -> Vec<ToolSpec> {
        lock(&self.0).clone()
    }
    fn run(&mut self, _call: &ToolCall, _stop: &AtomicBool) -> Result<ToolOutput, String> {
        Err("kesherd runs no tool".to_string())
    }
}

/// Never asked in a turn whose tools the app runs; if it were, the answer is no.
struct Refuse;

impl Asker for Refuse {
    fn info(&self, _call: &ToolCall) -> Option<CallInfo> {
        None
    }
    fn approve(&mut self, _request: &Event) -> (String, String) {
        ("deny".to_string(), String::new())
    }
    fn answer(&mut self, _question: &Event) -> String {
        String::new()
    }
}

/// The loop's notes and answers go to the app. Its status and pieces do not: the app has its own, and the pieces are
/// sent while the model writes.
struct Out<'a> {
    turn: &'a Turn,
    error: &'a Mutex<Option<String>>,
}

impl EventSink for Out<'_> {
    fn push(&mut self, event: Event, _persist: bool) {
        match event.kind() {
            "assistant_delta" => {}
            "status" => {
                if event.get("status").and_then(Value::as_str) == Some("error") {
                    *lock(self.error) = event.get("message").and_then(Value::as_str).map(str::to_string);
                }
            }
            _ => self.turn.put(item("event", event.to_value())),
        }
    }
}

struct App<'a> {
    turn: &'a Turn,
    template: Arc<Mutex<Option<Template>>>,
    specs: Arc<Mutex<Vec<ToolSpec>>>,
    /// How many of `chat.messages` the app has.
    sent: usize,
    many_steps: bool,
}

impl App<'_> {
    /// What the loop added to the conversation; tool results are the app's own.
    fn sync(&mut self, chat: &Chat) {
        for message in chat.messages.iter().skip(self.sent).filter(|m| m.role != Role::Tool) {
            self.turn.put(item("message", message.to_value()));
        }
        self.sent = chat.messages.len();
    }
}

fn list<T: Wire>(value: &Value, key: &str) -> Result<Vec<T>, String> {
    let Some(Value::Arr(items)) = value.get(key) else { return Err(format!("the answer has no {key}")) };
    items.iter().map(|v| T::from_value(v).ok_or_else(|| format!("a bad item in {key}"))).collect()
}

/// llama.cpp's slots in the app's answer to `step`.
fn llama_of(answer: &Value) -> Option<LlamaCpp> {
    let number = |key: &str| answer.get("llama").and_then(|l| l.get(key)).and_then(Value::as_f64);
    number("slots").map(|slots| LlamaCpp { slots: slots as u64, parallel_chats: number("parallelChats").map_or(1, |n| n as u64) })
}

/// The app's request in its answer to `step`.
fn template_of(answer: &Value) -> Result<Template, String> {
    let request = answer.get("request").and_then(ToolChatRequest::from_value).ok_or("the answer has no request")?;
    let llama = llama_of(answer);
    let bare = answer.get("bare").and_then(ToolChatRequest::from_value);
    Ok(Template { request, bare, llama })
}

impl Host for App<'_> {
    fn step(&mut self, chat: &mut Chat, last: bool) -> Result<Vec<AgentMessage>, String> {
        self.sync(chat);
        let answer = self.turn.ask(Value::Obj(vec![("kind".to_string(), Value::text("step")), ("last".to_string(), Value::Bool(last))]))?;
        chat.messages = list(&answer, "messages")?;
        chat.events = list(&answer, "events")?;
        self.sent = chat.messages.len();
        let template = template_of(&answer)?;
        let (conversation, specs) = (template.request.messages.clone(), template.request.tools.clone());
        *lock(&self.specs) = specs;
        *lock(&self.template) = Some(template);
        Ok(conversation)
    }

    fn replied(&mut self, reply: &ModelReply, timing: Option<(u64, u64)>, extra: bool) {
        let mut members = vec![("reply".to_string(), reply.to_value()), ("extra".to_string(), Value::Bool(extra))];
        if let Some((wait, write)) = timing {
            members.push(("waitMs".to_string(), Value::number(wait as f64)));
            members.push(("writeMs".to_string(), Value::number(write as f64)));
        }
        self.turn.put(item("reply", Value::Obj(members)));
    }

    fn again(&mut self) -> Result<bool, String> {
        let answer = self.turn.ask(Value::Obj(vec![("kind".to_string(), Value::text("again"))]))?;
        Ok(matches!(answer.get("ok"), Some(Value::Bool(true))))
    }

    fn tools(&mut self, chat: &mut Chat, calls: &[ToolCall]) -> Result<(), String> {
        self.sync(chat);
        let calls = Value::Arr(calls.iter().map(Wire::to_value).collect());
        self.turn.ask(Value::Obj(vec![("kind".to_string(), Value::text("tools")), ("calls".to_string(), calls)])).map(|_| ())
    }

    fn load(&mut self, name: &str) {
        self.turn.put(item("load", Value::text(name)));
    }

    fn many_steps(&self) -> bool {
        self.many_steps
    }
}

fn work(turn: &Turn, start: Start) -> Result<(), String> {
    if start.single == Some(single::Kind::Plain) {
        return plain::run(turn, &start);
    }
    let template = Arc::new(Mutex::new(None));
    let specs = Arc::new(Mutex::new(Vec::new()));
    // A single call hands its text over as `out` items, shaped for its route.
    let delta = |text: &str| {
        if start.single.is_none() {
            turn.put(item("delta", Value::text(text)));
        }
    };
    let mut model: Box<dyn ModelTurn + '_> = match &start.upstream {
        Some(upstream) => Box::new(CloudModel { turn, upstream: upstream.clone(), template: template.clone(), delta: &delta }),
        None => Box::new(LocalModel { port: start.port, localhost: start.localhost, home: start.home.clone(), key: start.key.clone(), template: template.clone(), delta: &delta }),
    };
    if let Some(kind) = start.single {
        return single::run(turn, kind, &template, &mut *model);
    }
    let mut app = App { turn, template, specs: specs.clone(), sent: 0, many_steps: start.many_steps };
    let error = Mutex::new(None);
    let mut out = Out { turn, error: &error };
    let (mut tools, mut asker) = (Offered(specs), Refuse);
    let now = String::new;
    let mut chat = Chat::new(Mode::Ask, &mut tools, &mut asker, &mut out, &now);
    let limits = Limits { max_steps: start.max_steps, final_step_report: start.final_step_report, short_answers: start.short_answers };
    let registry: Vec<&str> = start.tools.iter().map(String::as_str).collect();
    let options = Options { host: Some(&mut app), send_files: start.send_files, ..Options::default() };
    run_with(&mut chat, &mut *model, &registry, limits, options, &mut Vec::new, &turn.stop);
    app.sync(&chat);
    drop(chat);
    if turn.stop.load(Ordering::Relaxed) {
        return Err("Stopped.".to_string());
    }
    let failed = lock(&error).take();
    failed.map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(body: &str) -> Result<Start, &'static str> {
        parse_start(&Value::parse(body).unwrap())
    }

    #[test]
    fn a_start_takes_a_port_and_limits_only() {
        let start = parsed(r#"{"port":8080,"maxSteps":60,"tools":["peek"],"path":"/etc","command":"sh"}"#).unwrap();
        assert_eq!((start.port, start.max_steps, start.tools.len(), start.short_answers), (8080, 60, 1, None));
        for bad in ["{}", r#"{"port":0,"maxSteps":1}"#, r#"{"port":70000,"maxSteps":1}"#, r#"{"port":"80","maxSteps":1}"#, r#"{"port":80}"#, "{\"port\":80,\"maxSteps\":1,\"apiKey\":\"a\\r\\nb\"}"] {
            assert!(parsed(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn single_calls_are_named_and_counted_apart_from_chats() {
        assert!(parsed(r#"{"port":9,"maxSteps":1,"single":"shell"}"#).is_err());
        let turns = Turns::default();
        let one = parsed(r#"{"port":9,"maxSteps":1,"single":"inline"}"#).unwrap();
        assert_eq!(one.single, Some(single::Kind::Inline));
        for _ in 0..MAX_TURNS {
            turns.start(one.clone()).unwrap();
        }
        assert!(turns.start(one).is_none());
        assert!(turns.start(parsed(r#"{"port":9,"maxSteps":1}"#).unwrap()).is_some(), "a chat still starts");
        for (_, t) in lock(&turns.held).iter() {
            t.cancel();
        }
    }

    /// Items until one is an `ask` or the end.
    fn until_stop(turn: &Turn, answer: Option<Value>) -> Vec<Value> {
        let mut all = Vec::new();
        let mut answer = answer;
        for _ in 0..100 {
            let (items, ended) = turn.next(answer.take(), Duration::from_millis(100));
            let asked = items.iter().any(|i| i.get("ask").is_some());
            all.extend(items);
            if asked || ended {
                break;
            }
        }
        all
    }

    #[test]
    fn a_question_without_an_answer_runs_nothing_and_cancel_ends_the_turn() {
        let turns = Turns::default();
        let start = parsed(r#"{"port":9,"maxSteps":3}"#).unwrap();
        let (id, key) = turns.start(start.clone()).unwrap();
        assert!(turns.get(id, "wrong").is_none());
        let turn = turns.get(id, &key).unwrap();
        let asked = until_stop(&turn, None);
        assert!(asked.last().unwrap().get("ask").is_some());
        // Nothing comes while the question is open.
        assert!(turn.next(None, Duration::from_millis(50)).0.is_empty());
        turn.cancel();
        let end = until_stop(&turn, None);
        let end = end.iter().find_map(|i| i.get("end")).unwrap();
        assert_eq!(end.get("ok"), Some(&Value::Bool(false)));
        for _ in 1..MAX_TURNS {
            turns.start(start.clone()).unwrap();
        }
        turns.start(start.clone()).unwrap();
        assert!(turns.start(start).is_none(), "a full table takes no more");
        for (_, t) in lock(&turns.held).iter() {
            t.cancel();
        }
    }
}
