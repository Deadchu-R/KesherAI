//! A client for coding agents that speak the Agent Client Protocol over stdio (Antigravity: `agy acp`), as
//! packages/core/src/acp.ts over its SDK: change them together. The agent keeps its own sign-in, tools and files: only
//! prompts go to it, what it shows comes back, and its permission questions are answered by the caller. No file-system
//! or terminal capability is advertised. Nothing in the service starts one yet.
//!
//! What the program sends is untrusted: a message over [`Limits::line`] bytes ends the connection, lists are capped, a
//! line that is not JSON is skipped, and a member written twice counts as its last value (as `JSON.parse`, so what is
//! asked about is what a JavaScript reader would run). A permission question's title, changes and options are never
//! shortened: the caller's gates see all of them.
//!
//! One caller at a time: updates and permission questions are handled on the caller's thread while a request waits.
//! [`Link`] cancels a turn or ends the program from another thread. The program has its own process group; closing or
//! dropping the client, and any failure of the connection, ends it with what it started.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use grep_matcher::Matcher;

use crate::json::Value;
use crate::protocol::TOKEN_ENV;
use crate::pty;

/// Messages read and not yet handled: with [`Limits::line`] it bounds what is held in memory.
const QUEUED_IN: usize = 4;
/// Messages not yet written: an agent that asks without reading ends the connection.
const QUEUED_OUT: usize = 64;
/// How long after the program ended its output may still be held open by what it started.
const GRACE: Duration = Duration::from_secs(2);
/// How often a wait looks at [`Link::close`] and at the program.
const TICK: Duration = Duration::from_millis(50);
/// `rawInput` is kept to this many characters (UTF-16 units, as the app).
const RAW_INPUT: usize = 6000;

/// The bounds of one connection.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// The longest message, in bytes.
    pub line: usize,
    /// How long a request other than a prompt may wait for its answer. A prompt has no limit of its own: the run guard
    /// and the user's Stop end it through [`Link`].
    pub request: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self { line: 8 << 20, request: Duration::from_secs(120) }
    }
}

/// A change to one file.
#[derive(Debug, Clone, PartialEq)]
pub struct Diff {
    /// The file.
    pub path: String,
    /// Its text before, when said.
    pub old_text: Option<String>,
    /// Its text after.
    pub new_text: String,
}

/// A tool call, or a change to one.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Tool {
    /// The call.
    pub id: String,
    /// What it does, in words.
    pub title: Option<String>,
    /// `read`, `edit`, `execute`…
    pub kind: Option<String>,
    /// `pending`, `completed`…
    pub status: Option<String>,
    /// The files it changes.
    pub diffs: Vec<Diff>,
    /// Its text output.
    pub text: Option<String>,
}

/// What the agent sent (`AcpUpdate`).
#[derive(Debug, Clone, PartialEq)]
pub enum Update {
    /// A piece of its answer.
    Text(String),
    /// A piece of its thinking.
    Thought(String),
    /// A tool call.
    Tool(Tool),
    /// Its plan: each entry's content and status.
    Plan(Vec<(String, String)>),
    /// The session's mode changed.
    Mode(String),
    /// The session's choices changed.
    Options(Vec<Choice>),
}

/// One answer a permission question offers.
#[derive(Debug, Clone, PartialEq)]
pub struct PermissionOption {
    /// What is sent back.
    pub id: String,
    /// Its words.
    pub name: String,
    /// `allow_once`, `allow_always`, `reject_once` or `reject_always`.
    pub kind: String,
}

/// A permission question the agent asks before a tool runs.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Permission {
    /// The call.
    pub tool_call_id: String,
    /// What it asks to do.
    pub title: String,
    /// `read`, `edit`, `execute`…
    pub tool_kind: Option<String>,
    /// The change it asks to make, when it says.
    pub diffs: Vec<Diff>,
    /// What the step gets, as the agent sent it (JSON, indented by one space).
    pub raw_input: Option<String>,
    /// The answers offered.
    pub options: Vec<PermissionOption>,
}

/// What the caller does with updates and permission questions.
pub trait Handlers {
    /// Something to show.
    fn update(&mut self, update: Update);
    /// The id of the option chosen, or `None` to cancel. The answer must be `None` once the turn was cancelled.
    fn permission(&mut self, question: &Permission) -> Option<String>;
}

/// One value of a choice.
#[derive(Debug, Clone, PartialEq)]
pub struct Pick {
    /// What is set.
    pub value: String,
    /// Its words.
    pub name: String,
    /// More words.
    pub description: Option<String>,
}

/// A choice the session offers (model, thinking level…).
#[derive(Debug, Clone, PartialEq)]
pub struct Choice {
    /// Its id.
    pub id: String,
    /// Its words.
    pub name: String,
    /// `model`, `mode`…
    pub category: Option<String>,
    /// The value in use.
    pub current: String,
    /// The values, groups flattened.
    pub choices: Vec<Pick>,
}

/// A model the agent offers.
#[derive(Debug, Clone, PartialEq)]
pub struct Model {
    /// Its id.
    pub id: String,
    /// Its name.
    pub name: String,
    /// More words.
    pub description: Option<String>,
    /// False when the agent marks it unavailable for the user's plan.
    pub available: bool,
    /// Listed in `models` (set with `session/set_model`), not only in the model choice (`session/set_config_option`).
    pub listed: bool,
}

/// What `initialize` returned.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Info {
    /// The agent's name.
    pub name: Option<String>,
    /// Its version.
    pub version: Option<String>,
    /// Its sign-in methods: id and name.
    pub auth_methods: Vec<(String, String)>,
    /// It can load a session.
    pub load_session: bool,
}

/// The program to start.
pub struct Program<'a> {
    /// The program (e.g. `agy`).
    pub command: &'a str,
    /// Its arguments (the app: `acp --add-dir <folder>`).
    pub args: &'a [String],
    /// The folder it starts in.
    pub cwd: &'a str,
    /// Variables added to the service's own (its token is taken out).
    pub env: &'a [(String, String)],
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The hold on the running program that another thread may keep.
#[derive(Clone)]
pub struct Link {
    out: SyncSender<String>,
    child: Arc<Mutex<Option<Child>>>,
    closed: Arc<AtomicBool>,
    session: Arc<Mutex<Option<String>>>,
}

impl Link {
    fn send(&self, message: Value) -> Result<(), String> {
        let mut line = message.write();
        line.push('\n');
        self.out.try_send(line).map_err(|_| "The agent does not read what it is sent.".to_string())
    }

    fn message(&self, members: Vec<(&str, Value)>) -> Result<(), String> {
        let all = [("jsonrpc", Value::text("2.0"))].into_iter().chain(members);
        self.send(Value::Obj(all.map(|(k, v)| (k.to_string(), v)).collect()))
    }

    /// Stops the current turn (`session/cancel`).
    pub fn cancel(&self) -> Result<(), String> {
        let Some(session) = lock(&self.session).clone() else { return Ok(()) };
        self.message(vec![("method", Value::text("session/cancel")), ("params", object([("sessionId", Value::text(session))]))])
    }

    /// Ends the program and what it started.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        if let Some(mut child) = lock(&self.child).take() {
            pty::kill_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
            pty::untrack(child.id());
        }
    }

    /// Whether the program ended by itself.
    fn exited(&self) -> bool {
        lock(&self.child).as_mut().is_none_or(|c| !matches!(c.try_wait(), Ok(None)))
    }
}

/// One line from the program.
enum Incoming {
    Line(Vec<u8>),
    TooLong,
}

fn read_lines(mut from: impl Read, limit: usize, to: SyncSender<Incoming>) {
    let (mut buf, mut line) = ([0u8; 8192], Vec::new());
    loop {
        let n = match from.read(&mut buf) {
            Ok(0) => return,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return,
        };
        let mut rest = &buf[..n];
        while !rest.is_empty() {
            let end = rest.iter().position(|&b| b == b'\n');
            let part = &rest[..end.unwrap_or(rest.len())];
            if line.len() + part.len() > limit {
                let _ = to.send(Incoming::TooLong);
                return;
            }
            line.extend_from_slice(part);
            let Some(end) = end else { break };
            rest = &rest[end + 1..];
            if to.send(Incoming::Line(std::mem::take(&mut line))).is_err() {
                return;
            }
        }
    }
}

/// The connection to one agent, with one session at a time.
pub struct Agent {
    link: Link,
    incoming: Receiver<Incoming>,
    limits: Limits,
    next_id: u64,
    /// What `initialize` returned.
    pub info: Info,
    /// The models the agent offers.
    pub models: Vec<Model>,
    /// The one in use.
    pub model: Option<String>,
    /// The session's choices, as the agent last sent them.
    pub options: Vec<Choice>,
    /// The session's modes.
    pub modes: Vec<String>,
    /// The current one.
    pub mode: Option<String>,
    /// The top-level keys of the last `session/new` answer (logged, to see what an agent version sends).
    pub session_keys: Vec<String>,
}

impl Drop for Agent {
    fn drop(&mut self) {
        self.link.close();
    }
}

impl Agent {
    /// Starts the agent's program and sends `initialize`.
    pub fn start(program: &Program, limits: Limits, handlers: &mut dyn Handlers) -> Result<Self, String> {
        let mut command = Command::new(program.command);
        command
            .args(program.args)
            .current_dir(program.cwd)
            .envs(program.env.iter().map(|(k, v)| (k, v)))
            .env_remove(TOKEN_ENV)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // Not read: nothing it prints there is used.
            .stderr(Stdio::null());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        // No console window.
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        let mut child = command.spawn().map_err(|e| format!("the program could not start: {e}"))?;
        // Listed, so a kesherd told to stop ends it too.
        pty::track(child.id());
        let (input, output) = (child.stdin.take(), child.stdout.take());
        let (out, to_write) = sync_channel::<String>(QUEUED_OUT);
        let (send, incoming) = sync_channel(QUEUED_IN);
        if let Some(mut input) = input {
            thread::spawn(move || {
                for line in to_write {
                    if input.write_all(line.as_bytes()).and_then(|()| input.flush()).is_err() {
                        break;
                    }
                }
            });
        }
        if let Some(output) = output {
            thread::spawn(move || read_lines(output, limits.line, send));
        }
        let link = Link { out, child: Arc::new(Mutex::new(Some(child))), closed: Arc::default(), session: Arc::default() };
        let mut agent = Self { link, incoming, limits, next_id: 0, info: Info::default(), models: Vec::new(), model: None, options: Vec::new(), modes: Vec::new(), mode: None, session_keys: Vec::new() };
        let no = || Value::Bool(false);
        let params = object([
            ("protocolVersion", Value::number(1.0)),
            (
                "clientCapabilities",
                object([("fs", object([("readTextFile", no()), ("writeTextFile", no())])), ("terminal", no()), ("auth", object([("terminal", no())]))]),
            ),
            ("clientInfo", object([("name", Value::text("KesherAI")), ("version", Value::text("1"))])),
        ]);
        let answer = agent.request("initialize", params, handlers)?;
        agent.info = info_of(&answer);
        Ok(agent)
    }

    /// A hold for another thread: cancel and close.
    pub fn link(&self) -> Link {
        self.link.clone()
    }

    /// Ends the program and what it started.
    pub fn close(&self) {
        self.link.close();
    }

    /// Signs in with one of the agent's own methods (the agent opens its sign-in itself).
    pub fn authenticate(&mut self, method_id: &str, handlers: &mut dyn Handlers) -> Result<(), String> {
        self.request("authenticate", object([("methodId", Value::text(method_id))]), handlers).map(drop)
    }

    /// Starts a session in a folder; returns its id.
    pub fn new_session(&mut self, cwd: &str, handlers: &mut dyn Handlers) -> Result<String, String> {
        let r = self.request("session/new", object([("cwd", Value::text(cwd)), ("mcpServers", Value::Arr(Vec::new()))]), handlers)?;
        let id = str_of(&r, "sessionId").filter(|id| !id.is_empty() && id.len() <= 500).ok_or("The agent gave no session.")?.to_string();
        *lock(&self.link.session) = Some(id.clone());
        self.take_session(&r);
        Ok(id)
    }

    /// Opens an earlier session again without replaying it (`session/resume`).
    pub fn resume_session(&mut self, session: &str, cwd: &str, handlers: &mut dyn Handlers) -> Result<(), String> {
        let params = object([("sessionId", Value::text(session)), ("cwd", Value::text(cwd)), ("mcpServers", Value::Arr(Vec::new()))]);
        let r = self.request("session/resume", params, handlers)?;
        *lock(&self.link.session) = Some(session.to_string());
        self.take_session(&r);
        Ok(())
    }

    fn take_session(&mut self, r: &Value) {
        let modes = r.get("modes");
        self.modes = items(modes.and_then(|m| m.get("availableModes"))).iter().filter_map(|m| str_of(m, "id")).take(30).map(str::to_string).collect();
        self.mode = modes.and_then(|m| str_of(m, "currentModeId")).map(str::to_string);
        self.options = options_of(r.get("configOptions"));
        (self.models, self.model) = read_models(r, &self.options);
        self.session_keys = match r {
            Value::Obj(members) => members.iter().take(20).map(|(k, _)| clip(k, 100)).collect(),
            _ => Vec::new(),
        };
    }

    fn session(&self) -> Result<String, String> {
        lock(&self.link.session).clone().ok_or_else(|| "No session yet.".to_string())
    }

    /// Switches the session's model, only to one the agent listed as available; returns the model in use.
    pub fn set_model(&mut self, id: &str, handlers: &mut dyn Handlers) -> Result<Option<String>, String> {
        let session = self.session()?;
        let listed = self.models.iter().find(|m| m.id == id && m.available).map(|m| m.listed).ok_or("The agent does not offer that model.")?;
        if self.model.as_deref() != Some(id) {
            if listed {
                self.request("session/set_model", object([("sessionId", Value::text(session)), ("modelId", Value::text(id))]), handlers)?;
            } else {
                let choice = model_choice(&self.options).ok_or("The agent has no model choice.")?.id.clone();
                self.set_option(&choice, id, handlers)?;
            }
            self.model = Some(id.to_string());
        }
        Ok(self.model.clone())
    }

    /// Picks a value for one of the session's choices.
    pub fn set_option(&mut self, config_id: &str, value: &str, handlers: &mut dyn Handlers) -> Result<(), String> {
        let session = self.session()?;
        let offered = self.options.iter().any(|o| o.id == config_id && o.choices.iter().any(|c| c.value == value));
        if !offered {
            return Err("The agent does not offer that.".into());
        }
        let params = object([("sessionId", Value::text(session)), ("configId", Value::text(config_id)), ("value", Value::text(value))]);
        let r = self.request("session/set_config_option", params, handlers)?;
        match r.get("configOptions") {
            Some(list @ Value::Arr(_)) => self.options = options_of(Some(list)),
            _ => self.options.iter_mut().filter(|o| o.id == config_id).for_each(|o| o.current = value.to_string()),
        }
        Ok(())
    }

    /// Switches the session's mode when the agent has it; returns whether it switched.
    pub fn set_mode(&mut self, mode: &str, handlers: &mut dyn Handlers) -> Result<bool, String> {
        let Ok(session) = self.session() else { return Ok(false) };
        if !self.modes.iter().any(|m| m == mode) || self.mode.as_deref() == Some(mode) {
            return Ok(false);
        }
        self.request("session/set_mode", object([("sessionId", Value::text(session)), ("modeId", Value::text(mode))]), handlers)?;
        self.mode = Some(mode.to_string());
        Ok(true)
    }

    /// Sends a message and waits for the turn to end; returns why it stopped (`end_turn`, `cancelled`…).
    pub fn prompt(&mut self, text: &str, handlers: &mut dyn Handlers) -> Result<String, String> {
        let session = self.session()?;
        let block = object([("type", Value::text("text")), ("text", Value::text(text))]);
        let params = object([("sessionId", Value::text(session)), ("prompt", Value::Arr(vec![block]))]);
        let r = self.request("session/prompt", params, handlers)?;
        str_of(&r, "stopReason").map(|s| clip(s, 100)).ok_or_else(|| "The agent gave no reason to stop.".to_string())
    }

    /// One request and its answer; what arrives meanwhile is handled.
    fn request(&mut self, method: &str, params: Value, handlers: &mut dyn Handlers) -> Result<Value, String> {
        let id = Value::number(self.next_id as f64);
        self.next_id += 1;
        let answer = self
            .link
            .message(vec![("id", id.clone()), ("method", Value::text(method)), ("params", params)])
            .and_then(|()| self.wait(method, &id, handlers));
        match answer {
            Ok(answer) => answer,
            // The connection failed: nothing more can be asked of this program.
            Err(e) => {
                self.link.close();
                Err(e)
            }
        }
    }

    /// The outer error ends the connection; the inner one is the agent's own answer.
    fn wait(&mut self, method: &str, id: &Value, handlers: &mut dyn Handlers) -> Result<Result<Value, String>, String> {
        let deadline = (method != "session/prompt").then(|| Instant::now() + self.limits.request);
        let mut exited: Option<Instant> = None;
        loop {
            if self.link.closed.load(Ordering::SeqCst) {
                return Err("The connection to the agent was closed.".into());
            }
            if deadline.is_some_and(|d| Instant::now() >= d) {
                return Err(format!("The agent did not answer {method}."));
            }
            let line = match self.incoming.recv_timeout(TICK) {
                Ok(Incoming::Line(line)) => line,
                Ok(Incoming::TooLong) => return Err(format!("The agent sent a message over {} bytes.", self.limits.line)),
                // A close from another thread also ends the output: the check above says so.
                Err(RecvTimeoutError::Disconnected) if self.link.closed.load(Ordering::SeqCst) => continue,
                Err(RecvTimeoutError::Disconnected) => return Err("The agent closed the connection.".into()),
                Err(RecvTimeoutError::Timeout) => {
                    // What it left running may keep the output open.
                    if self.link.exited() && exited.get_or_insert_with(Instant::now).elapsed() >= GRACE {
                        return Err("The agent's process ended.".into());
                    }
                    continue;
                }
            };
            let Some(message) = std::str::from_utf8(&line).ok().and_then(Value::parse) else { continue };
            let message = last_wins(message);
            match (str_of(&message, "method"), message.get("id")) {
                (Some(asked), Some(theirs)) => self.answer(asked, theirs, message.get("params"), handlers)?,
                (Some("session/update"), None) => {
                    if let Some(update) = message.get("params").and_then(|p| p.get("update")).and_then(update_of) {
                        if let Update::Options(options) = &update {
                            self.options = options.clone();
                        }
                        handlers.update(update);
                    }
                }
                (None, Some(theirs)) if theirs == id => {
                    return Ok(match message.get("error") {
                        Some(e) if *e != Value::Null => Err(str_of(e, "message").filter(|m| !m.is_empty()).map_or_else(|| "The agent answered with an error.".to_string(), |m| clip(m, 4000))),
                        _ => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                    });
                }
                _ => {}
            }
        }
    }

    /// Answers a request of the agent: only the permission question is offered.
    fn answer(&mut self, method: &str, id: &Value, params: Option<&Value>, handlers: &mut dyn Handlers) -> Result<(), String> {
        let refuse = |code: f64, words: &str| ("error", object([("code", Value::number(code)), ("message", Value::text(words))]));
        let reply = if method != "session/request_permission" {
            refuse(-32601.0, "Method not found")
        } else if let Some(question) = params.and_then(permission_of) {
            let chosen = handlers.permission(&question).filter(|c| question.options.iter().any(|o| &o.id == c));
            let outcome = match chosen {
                Some(option) => object([("outcome", Value::text("selected")), ("optionId", Value::text(option))]),
                None => object([("outcome", Value::text("cancelled"))]),
            };
            ("result", object([("outcome", outcome)]))
        } else {
            refuse(-32602.0, "Invalid params")
        };
        self.link.message(vec![("id", id.clone()), reply])
    }
}

/// Objects with each name once, holding its last value at its first place, as `JSON.parse`.
fn last_wins(value: Value) -> Value {
    match value {
        Value::Arr(items) => Value::Arr(items.into_iter().map(last_wins).collect()),
        Value::Obj(members) => {
            let mut out: Vec<(String, Value)> = Vec::with_capacity(members.len());
            let mut at: HashMap<String, usize> = HashMap::with_capacity(members.len());
            for (name, v) in members {
                let v = last_wins(v);
                match at.get(&name) {
                    Some(&i) => out[i].1 = v,
                    None => {
                        at.insert(name.clone(), out.len());
                        out.push((name, v));
                    }
                }
            }
            Value::Obj(out)
        }
        other => other,
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn owned(v: &Value, key: &str) -> Option<String> {
    str_of(v, key).filter(|s| !s.is_empty()).map(str::to_string)
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// The first `n` characters.
fn clip(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn info_of(r: &Value) -> Info {
    let agent = r.get("agentInfo");
    Info {
        name: agent.and_then(|a| owned(a, "name")).map(|s| clip(&s, 200)),
        version: agent.and_then(|a| owned(a, "version")).map(|s| clip(&s, 100)),
        auth_methods: items(r.get("authMethods")).iter().filter_map(|m| Some((owned(m, "id")?, owned(m, "name").unwrap_or_default()))).take(20).collect(),
        load_session: r.get("agentCapabilities").and_then(|c| c.get("loadSession")) == Some(&Value::Bool(true)),
    }
}

fn diffs_of(content: Option<&Value>) -> Vec<Diff> {
    items(content)
        .iter()
        .filter(|c| str_of(c, "type") == Some("diff"))
        .filter_map(|c| Some(Diff { path: str_of(c, "path")?.to_string(), old_text: str_of(c, "oldText").map(str::to_string), new_text: str_of(c, "newText")?.to_string() }))
        .collect()
}

fn block_text(block: Option<&Value>) -> String {
    block.filter(|b| str_of(b, "type") == Some("text")).and_then(|b| str_of(b, "text")).unwrap_or_default().to_string()
}

/// `mapUpdate`: `None` for updates that are not shown.
fn update_of(u: &Value) -> Option<Update> {
    Some(match str_of(u, "sessionUpdate")? {
        "agent_message_chunk" => Update::Text(block_text(u.get("content"))),
        "agent_thought_chunk" => Update::Thought(block_text(u.get("content"))),
        "tool_call" | "tool_call_update" => {
            let text: Vec<String> = items(u.get("content")).iter().filter(|c| str_of(c, "type") == Some("content")).map(|c| block_text(c.get("content"))).filter(|t| !t.is_empty()).collect();
            let mut diffs = diffs_of(u.get("content"));
            diffs.truncate(200);
            Update::Tool(Tool {
                id: clip(str_of(u, "toolCallId")?, 500),
                title: owned(u, "title").map(|s| clip(&s, 4000)),
                kind: owned(u, "kind").map(|s| clip(&s, 100)),
                status: owned(u, "status").map(|s| clip(&s, 100)),
                diffs,
                text: Some(text.join("\n")).filter(|t| !t.is_empty()),
            })
        }
        "plan" => Update::Plan(
            items(u.get("entries"))
                .iter()
                .take(200)
                .map(|e| (clip(str_of(e, "content").unwrap_or_default(), 4000), clip(str_of(e, "status").unwrap_or_default(), 100)))
                .collect(),
        ),
        "current_mode_update" => Update::Mode(clip(str_of(u, "currentModeId")?, 200)),
        "config_option_update" => Update::Options(options_of(u.get("configOptions"))),
        _ => return None,
    })
}

/// `None` when the question is not whole: it is refused, never answered from part of it.
fn permission_of(params: &Value) -> Option<Permission> {
    let call = params.get("toolCall")?;
    let asked = items(params.get("options"));
    if asked.len() > 50 {
        return None;
    }
    let options = asked
        .iter()
        .map(|o| {
            let kind = str_of(o, "kind").filter(|k| ["allow_once", "allow_always", "reject_once", "reject_always"].contains(k))?;
            Some(PermissionOption { id: str_of(o, "optionId")?.to_string(), name: str_of(o, "name")?.to_string(), kind: kind.to_string() })
        })
        .collect::<Option<Vec<_>>>()?;
    Some(Permission {
        tool_call_id: str_of(call, "toolCallId")?.to_string(),
        title: str_of(call, "title").or_else(|| str_of(call, "name")).unwrap_or_default().to_string(),
        tool_kind: owned(call, "kind"),
        diffs: diffs_of(call.get("content")),
        raw_input: call.get("rawInput").filter(|v| **v != Value::Null).map(indented),
        options,
    })
}

/// `JSON.stringify(value, null, 1).slice(0, 6000)`.
fn indented(value: &Value) -> String {
    let mut out = String::new();
    indent(value, 0, &mut out);
    let mut units = 0;
    out.chars().take_while(|c| {
        units += c.len_utf16();
        units <= RAW_INPUT
    })
    .collect()
}

fn indent(value: &Value, depth: usize, out: &mut String) {
    // Past the cut nothing more is needed.
    if out.len() > RAW_INPUT * 4 {
        return;
    }
    let (open, close, parts): (char, char, Vec<(Option<&String>, &Value)>) = match value {
        Value::Arr(items) => ('[', ']', items.iter().map(|v| (None, v)).collect()),
        Value::Obj(members) => ('{', '}', members.iter().map(|(k, v)| (Some(k), v)).collect()),
        Value::Num(_) => return out.push_str(&value.as_f64().map_or(Value::Null, Value::number).write()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (name, v)) in parts.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push('\n');
        out.extend(std::iter::repeat_n(' ', depth + 1));
        if let Some(name) = name {
            out.push_str(&Value::text(name.as_str()).write());
            out.push_str(": ");
        }
        indent(v, depth + 1, out);
        if out.len() > RAW_INPUT * 4 {
            return;
        }
    }
    if !parts.is_empty() {
        out.push('\n');
        out.extend(std::iter::repeat_n(' ', depth));
    }
    out.push(close);
}

/// `flattenOptions`: select options only, groups flattened.
fn options_of(list: Option<&Value>) -> Vec<Choice> {
    items(list)
        .iter()
        .filter(|o| str_of(o, "type") == Some("select"))
        .filter_map(|o| {
            let choices = items(o.get("options"))
                .iter()
                .flat_map(|x| match x.get("options") {
                    Some(Value::Arr(group)) if x.get("group").is_some() => group.iter().collect::<Vec<_>>(),
                    _ => vec![x],
                })
                .filter_map(|c| Some(Pick { value: str_of(c, "value")?.to_string(), name: clip(str_of(c, "name")?, 200), description: owned(c, "description").map(|s| clip(&s, 1000)) }))
                .take(200)
                .collect();
            Some(Choice { id: str_of(o, "id")?.to_string(), name: clip(str_of(o, "name").unwrap_or_default(), 200), category: owned(o, "category"), current: str_of(o, "currentValue").unwrap_or_default().to_string(), choices })
        })
        .take(50)
        .collect()
}

fn model_choice(options: &[Choice]) -> Option<&Choice> {
    options.iter().find(|o| o.category.as_deref() == Some("model") || o.id.to_lowercase().contains("model"))
}

/// `readModels`: the model choice, then `models` (which wins for an id in both); at most 30, and the current one.
fn read_models(raw: &Value, options: &[Choice]) -> (Vec<Model>, Option<String>) {
    let unavailable = kesher_base::js::pattern(r"{B}(unavailable|not available|upgrade|requires? (a )?(higher|paid|ultra|pro\+)|disabled){B}", true);
    let open = |name: &str, description: &str| !unavailable.is_match(format!("{name} {description}").as_bytes()).unwrap_or(false);
    let mut out: Vec<Model> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut put = |m: Model| match at.get(&m.id) {
        Some(&i) => out[i] = m,
        None => {
            at.insert(m.id.clone(), out.len());
            out.push(m);
        }
    };
    let choice = model_choice(options);
    for c in choice.map_or(&[][..], |o| &o.choices) {
        let available = open(&c.name, c.description.as_deref().unwrap_or_default());
        put(Model { id: c.value.clone(), name: c.name.clone(), description: c.description.clone(), available, listed: false });
    }
    let state = raw.get("models");
    let no = Some(&Value::Bool(false));
    let yes = Some(&Value::Bool(true));
    for m in items(state.and_then(|s| s.get("availableModels"))) {
        let Some(id) = str_of(m, "modelId").or_else(|| str_of(m, "id")).filter(|id| !id.is_empty()) else { continue };
        let name = str_of(m, "name").filter(|n| !n.is_empty()).unwrap_or(id);
        let meta = m.get("_meta");
        let barred = m.get("available") == no || m.get("disabled") == yes || meta.and_then(|x| x.get("available")) == no || meta.and_then(|x| x.get("disabled")) == yes;
        let available = !barred && open(str_of(m, "name").unwrap_or_default(), str_of(m, "description").unwrap_or_default());
        put(Model { id: id.to_string(), name: clip(name, 80), description: owned(m, "description").map(|d| clip(&d, 200)), available, listed: true });
    }
    out.truncate(30);
    let current = state.and_then(|s| str_of(s, "currentModelId")).map(str::to_string).or_else(|| choice.map(|o| o.current.clone()));
    (out, current.filter(|c| !c.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(text: &str) -> Value {
        last_wins(Value::parse(text).unwrap())
    }

    #[test]
    fn models_come_from_both_shapes_and_unavailable_ones_are_marked() {
        let r = json(
            r#"{"configOptions":[{"type":"select","id":"model","name":"Model","category":"model","currentValue":"a","options":[{"group":"g","options":[{"value":"a","name":"Opus"},{"value":"b","name":"Neon (Unavailable)"}]}]},{"type":"boolean","id":"x"}],
                "models":{"currentModelId":"c","availableModels":[{"modelId":"c","name":"Flash"},{"id":"d","_meta":{"disabled":true}},{"modelId":"a","name":"Opus 2","description":"Requires a higher plan"},{"name":"no id"}]}}"#,
        );
        let options = options_of(r.get("configOptions"));
        let (models, current) = read_models(&r, &options);
        let got: Vec<(&str, &str, bool, bool)> = models.iter().map(|m| (m.id.as_str(), m.name.as_str(), m.available, m.listed)).collect();
        assert_eq!(got, [("a", "Opus 2", false, true), ("b", "Neon (Unavailable)", false, false), ("c", "Flash", true, true), ("d", "d", false, true)]);
        assert_eq!((options.len(), current.as_deref()), (1, Some("c")));
    }

    #[test]
    fn a_step_is_shown_as_javascript_would_read_and_write_it() {
        let q = permission_of(&json(r#"{"toolCall":{"toolCallId":"c","title":"t","rawInput":{"command":"git status","a":[1.0,{}],"command":"rm x"}},"options":[{"optionId":"y","name":"Allow","kind":"allow_once"}]}"#)).unwrap();
        assert_eq!(q.raw_input.as_deref(), Some("{\n \"command\": \"rm x\",\n \"a\": [\n  1,\n  {}\n ]\n}"));
        let long = Value::Arr(vec![Value::text("😀".repeat(9000))]);
        assert!(indented(&long).encode_utf16().count() <= RAW_INPUT);
        assert!(permission_of(&json(r#"{"toolCall":{"toolCallId":"c"},"options":[{"optionId":"y","name":"Allow","kind":"always"}]}"#)).is_none());
    }
}
