//! KesherLink, kesherd's side (`unity-link.ts`; GE2.3): a server on 127.0.0.1 that Unity's `KesherLink.cs` connects out
//! to. One JSON object per line; the first is a hello with this run's token. Unity pushes its state, so a wait ends on
//! an event; commands go back and are answered by id. Change it with the TypeScript. `tests/games_unity_link.rs`
//! replays the recording. Library only, no endpoint.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::path::Path;
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use kesher_core::auth::same_bytes;
use kesher_core::json::Value;

use crate::unity_edit::fold;

/// The longest line an editor may send.
pub const MAX_LINE: usize = 1024 * 1024;
/// How long a new connection has to say hello.
pub const HELLO: Duration = Duration::from_millis(5000);
/// The fallback file KesherLink.cs writes into the project.
pub const READY_FILE: [&str; 2] = ["Temp", "kesher_ready.json"];
/// The most connections at once; more are closed.
const MAX_CONNECTIONS: usize = 32;
/// How long a write to an editor that stopped reading may block.
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
/// The most compiler messages kept.
const MAX_ERRORS: usize = 50;
const NOT_CONNECTED: &str = "Unity's KesherLink is not connected for this project.";
const CLOSED: &str = "Unity closed the connection (domain reload or exit) before it answered.";

type Answer = Result<Value, String>;
type Writer = Arc<Mutex<TcpStream>>;

/// The last state Unity pushed for one project.
#[derive(Default)]
struct Project {
    /// The connection that speaks for it now, and where to write to it.
    socket: Option<(u64, Writer)>,
    state: Option<&'static str>,
    errors: Vec<Value>,
    /// How many "ready" pushes came.
    readies: u64,
}

#[derive(Default)]
struct State {
    port: u16,
    stopped: bool,
    projects: HashMap<String, Project>,
    /// Commands not answered yet: their project and who waits.
    pending: HashMap<u64, (String, Sender<Answer>)>,
    next_id: u64,
    /// Every open connection, with or without a hello.
    open: HashMap<u64, TcpStream>,
    connections: u64,
}

impl State {
    fn reject(&mut self, key: &str) {
        self.pending.retain(|_, (project, waiter)| {
            let other = project != key;
            if !other {
                let _ = waiter.send(Err(CLOSED.to_string()));
            }
            other
        });
    }
}

struct Shared {
    token: String,
    state: Mutex<State>,
    changed: Condvar,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// Whether an address is this computer (IPv4, IPv6, or IPv4 mapped into IPv6).
pub fn is_loopback(address: &str) -> bool {
    address == "::1" || address.strip_prefix("::ffff:").unwrap_or(address).starts_with("127.")
}

/// Compares a token in time that depends only on the lengths.
pub fn token_matches(expected: &str, given: Option<&Value>) -> bool {
    given.and_then(Value::as_str).is_some_and(|g| same_bytes(expected.as_bytes(), g.as_bytes()))
}

/// A project folder as a map key (case does not matter on Windows, nor do trailing separators).
pub fn project_key(project: &str) -> String {
    let full = std::path::absolute(project).unwrap_or_else(|_| project.into());
    let text = fold(&full).to_string_lossy().trim_end_matches(['\\', '/']).to_string();
    if cfg!(windows) { text.to_lowercase() } else { text }
}

/// `Temp/kesher_ready.json` as `{state, errors, at}`; `None` when missing or broken.
pub fn read_ready_file(project: &str) -> Option<Value> {
    let file = Path::new(project).join(READY_FILE[0]).join(READY_FILE[1]);
    let mut text = Vec::new();
    fs::File::open(file).ok()?.take(MAX_LINE as u64).read_to_end(&mut text).ok()?;
    let value = Value::parse(&String::from_utf8_lossy(&text))?;
    let state = value.get("state").and_then(Value::as_str).and_then(known_state)?;
    let errors = match value.get("errors") {
        Some(Value::Arr(list)) => list.iter().take(MAX_ERRORS).cloned().collect(),
        _ => Vec::new(),
    };
    let at = match value.get("at") {
        Some(at @ Value::Num(_)) => at.clone(),
        _ => Value::number(0.0),
    };
    Some(object(vec![("state", Value::text(state)), ("errors", Value::Arr(errors)), ("at", at)]))
}

fn known_state(state: &str) -> Option<&'static str> {
    ["compiling", "reloading", "ready"].into_iter().find(|s| *s == state)
}

/// Sets a member as `{ ...args, key }` does: in its place when there, else last.
fn set(members: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(member) => member.1 = value,
        None => members.push((key.to_string(), value)),
    }
}

/// The loopback server: one per kesherd; projects connect as their editors start or reload.
pub struct UnityLink {
    shared: Arc<Shared>,
}

impl UnityLink {
    /// A server with a fresh token; [`UnityLink::start`] opens it.
    ///
    /// # Errors
    /// The system gives no randomness.
    pub fn new() -> Result<Self, String> {
        let token = kesher_core::hub::random::<24>()?.iter().map(|b| format!("{b:02x}")).collect();
        Ok(Self { shared: Arc::new(Shared { token, state: Mutex::default(), changed: Condvar::new() }) })
    }

    /// The secret an editor's hello must carry.
    pub fn token(&self) -> &str {
        &self.shared.token
    }

    /// Listens on 127.0.0.1 on a free port; later calls give the same port.
    ///
    /// # Errors
    /// The port cannot be opened.
    pub fn start(&self) -> Result<u16, String> {
        let mut state = lock(&self.shared.state);
        if state.port != 0 {
            return Ok(state.port);
        }
        let error = |e: std::io::Error| e.to_string();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(error)?;
        state.port = listener.local_addr().map_err(error)?.port();
        state.stopped = false;
        let shared = self.shared.clone();
        thread::spawn(move || {
            for stream in listener.incoming() {
                if lock(&shared.state).stopped {
                    break;
                }
                if let Ok(stream) = stream {
                    accept(&shared, stream);
                }
            }
        });
        Ok(state.port)
    }

    /// Stops listening and closes every connection.
    pub fn stop(&self) {
        let port = {
            let mut state = lock(&self.shared.state);
            state.stopped = true;
            for stream in state.open.values() {
                let _ = stream.shutdown(Shutdown::Both);
            }
            std::mem::take(&mut state.port)
        };
        if port != 0 {
            // Wakes the listener so that it sees it is stopped.
            let _ = TcpStream::connect((Ipv4Addr::LOCALHOST, port));
        }
    }

    /// How many connected editors are compiling or reloading now.
    pub fn busy_count(&self) -> usize {
        lock(&self.shared.state).projects.values().filter(|p| p.socket.is_some() && matches!(p.state, Some("compiling" | "reloading"))).count()
    }

    /// Whether the project's editor is connected now.
    pub fn connected(&self, project: &str) -> bool {
        lock(&self.shared.state).projects.get(&project_key(project)).is_some_and(|p| p.socket.is_some())
    }

    /// `{ connected, state?, errors, readies }`.
    pub fn status(&self, project: &str) -> Value {
        let state = lock(&self.shared.state);
        let found = state.projects.get(&project_key(project));
        let mut out = vec![("connected", Value::Bool(found.is_some_and(|p| p.socket.is_some())))];
        if let Some(s) = found.and_then(|p| p.state) {
            out.push(("state", Value::text(s)));
        }
        out.push(("errors", Value::Arr(found.map(|p| p.errors.clone()).unwrap_or_default())));
        out.push(("readies", Value::number(found.map_or(0, |p| p.readies) as f64)));
        object(out)
    }

    /// Waits until the editor is ready: at once when it already is (and `after` is `None`), else on a "ready" push
    /// (`after`: one newer than this count). With no live link the fallback file is read every second, and counts only
    /// when written at `since` (ms) or later. Answers `{ state, errors, via }`.
    pub fn wait_ready(&self, project: &str, timeout: Duration, after: Option<u64>, since: f64) -> Value {
        let key = project_key(project);
        let answer = |state: &str, errors: Vec<Value>, via: &str| object(vec![("state", Value::text(state)), ("errors", Value::Arr(errors)), ("via", Value::text(via))]);
        let end = Instant::now() + timeout;
        let mut poll = Instant::now() + Duration::from_secs(1);
        let mut state = lock(&self.shared.state);
        state.projects.entry(key.clone()).or_default();
        loop {
            let p = state.projects.entry(key.clone()).or_default();
            if after.map_or(p.state == Some("ready"), |n| p.readies > n) {
                return answer("ready", p.errors.clone(), "link");
            }
            let now = Instant::now();
            if now >= end {
                let via = if p.socket.is_some() { "link" } else { "none" };
                return answer("timeout", p.errors.clone(), via);
            }
            if now >= poll {
                poll = now + Duration::from_secs(1);
                if p.socket.is_none() {
                    drop(state);
                    if let Some(file) = read_ready_file(project) {
                        let at = match file.get("at") {
                            Some(Value::Num(n)) => n.parse().unwrap_or(0.0),
                            _ => 0.0,
                        };
                        if file.get("state").and_then(Value::as_str) == Some("ready") && at >= since {
                            let errors = match file.get("errors") {
                                Some(Value::Arr(list)) => list.clone(),
                                _ => Vec::new(),
                            };
                            return answer("ready", errors, "file");
                        }
                    }
                    state = lock(&self.shared.state);
                    continue;
                }
            }
            let wait = end.min(poll).saturating_duration_since(now);
            state = self.shared.changed.wait_timeout(state, wait).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
    }

    /// Sends a command to the project's editor and waits for its answer (KesherLink.cs runs it on Unity's main thread).
    ///
    /// # Errors
    /// The editor is not connected, refuses, closes or does not answer in time.
    pub fn send(&self, project: &str, command: &str, args: &[(String, Value)], timeout: Duration) -> Answer {
        let key = project_key(project);
        let (tx, rx) = channel();
        let (id, writer) = {
            let mut state = lock(&self.shared.state);
            let writer = state.projects.get(&key).and_then(|p| p.socket.as_ref()).map(|s| s.1.clone()).ok_or(NOT_CONNECTED)?;
            state.next_id += 1;
            let id = state.next_id;
            state.pending.insert(id, (key, tx));
            (id, writer)
        };
        let mut message = args.to_vec();
        set(&mut message, "type", Value::text("cmd"));
        set(&mut message, "id", Value::number(id as f64));
        set(&mut message, "cmd", Value::text(command));
        let line = format!("{}\n", Value::Obj(message).write());
        let sent = lock(&writer).write_all(line.as_bytes());
        if sent.is_err() {
            // A line may be half written: nothing more can be sent on this connection.
            let _ = lock(&writer).shutdown(Shutdown::Both);
            lock(&self.shared.state).pending.remove(&id);
            return Err(CLOSED.to_string());
        }
        match rx.recv_timeout(timeout) {
            Ok(answer) => answer,
            Err(RecvTimeoutError::Disconnected) => Err(CLOSED.to_string()),
            Err(RecvTimeoutError::Timeout) => {
                lock(&self.shared.state).pending.remove(&id);
                Err(format!("Unity did not answer {command} within {} s.", (timeout.as_millis() + 500) / 1000))
            }
        }
    }
}

impl Drop for UnityLink {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Takes one connection: from this computer only, and not more than [`MAX_CONNECTIONS`].
fn accept(shared: &Arc<Shared>, stream: TcpStream) {
    if !stream.peer_addr().is_ok_and(|a| a.ip().to_canonical().is_loopback()) {
        return;
    }
    let (Ok(kept), Ok(writer)) = (stream.try_clone(), stream.try_clone()) else { return };
    if writer.set_write_timeout(Some(WRITE_TIMEOUT)).is_err() {
        return;
    }
    let number = {
        let mut state = lock(&shared.state);
        if state.stopped || state.open.len() >= MAX_CONNECTIONS {
            return;
        }
        state.connections += 1;
        let number = state.connections;
        state.open.insert(number, kept);
        number
    };
    let shared = shared.clone();
    thread::spawn(move || {
        let mut connection = Connection { shared: &shared, number, writer: Arc::new(Mutex::new(writer)), key: None };
        connection.read(stream);
        connection.close();
    });
}

struct Connection<'a> {
    shared: &'a Shared,
    number: u64,
    writer: Writer,
    /// Its project, once it said hello.
    key: Option<String>,
}

impl Connection<'_> {
    /// Reads lines until the editor leaves or breaks the protocol.
    fn read(&mut self, mut stream: TcpStream) {
        let hello_by = Instant::now() + HELLO;
        let mut pending = Vec::new();
        let mut chunk = [0; 16 * 1024];
        loop {
            let wait = match self.key {
                Some(_) => None,
                None => match hello_by.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()) {
                    Some(left) => Some(left),
                    None => return,
                },
            };
            if stream.set_read_timeout(wait).is_err() {
                return;
            }
            let n = match stream.read(&mut chunk) {
                Ok(0) | Err(_) => return,
                Ok(n) => n,
            };
            let searched = pending.len();
            pending.extend_from_slice(&chunk[..n]);
            let mut start = 0;
            while let Some(end) = pending[searched.max(start)..].iter().position(|&b| b == b'\n') {
                let end = searched.max(start) + end;
                if end - start > MAX_LINE {
                    return;
                }
                let line = String::from_utf8_lossy(&pending[start..end]);
                let line = line.strip_suffix('\r').unwrap_or(&line);
                if !line.trim().is_empty() && !self.line(line) {
                    return;
                }
                start = end + 1;
            }
            pending.drain(..start);
            if pending.len() > MAX_LINE {
                return;
            }
        }
    }

    /// Takes one line; `false` closes the connection.
    fn line(&mut self, line: &str) -> bool {
        let Some(message) = Value::parse(line) else { return false };
        let kind = message.get("type").and_then(Value::as_str);
        let Some(key) = self.key.clone() else {
            let project = message.get("project").and_then(Value::as_str).filter(|p| !p.is_empty());
            let (Some("hello"), true, Some(project)) = (kind, token_matches(&self.shared.token, message.get("token")), project) else { return false };
            let key = project_key(project);
            let mut state = lock(&self.shared.state);
            let old = state.projects.entry(key.clone()).or_default().socket.replace((self.number, self.writer.clone()));
            if let Some((number, _)) = old {
                if let Some(stream) = state.open.get(&number) {
                    let _ = stream.shutdown(Shutdown::Both);
                }
                // What the replaced editor was asked will not be answered.
                state.reject(&key);
            }
            self.key = Some(key);
            self.shared.changed.notify_all();
            return true;
        };
        let mut guard = lock(&self.shared.state);
        let state = &mut *guard;
        let Some(project) = state.projects.get_mut(&key).filter(|p| p.socket.as_ref().is_some_and(|s| s.0 == self.number)) else { return false };
        if let (Some("state"), Some(new)) = (kind, message.get("state").and_then(Value::as_str).and_then(known_state)) {
            project.state = Some(new);
            if new == "compiling" {
                project.errors.clear();
            }
            if let Some(Value::Arr(errors)) = message.get("errors") {
                project.errors = errors.iter().take(MAX_ERRORS).cloned().collect();
            }
            if new == "ready" {
                project.readies += 1;
            }
            self.shared.changed.notify_all();
        } else if let (Some("result"), Some(Value::Num(id))) = (kind, message.get("id")) {
            let Ok(id) = id.parse::<u64>() else { return true };
            if state.pending.get(&id).is_some_and(|p| p.0 == key) {
                if let Some((_, waiter)) = state.pending.remove(&id) {
                    let ok = message.get("ok").is_some_and(kesher_core::engines::js::truthy);
                    let _ = waiter.send(if ok {
                        Ok(message.get("result").cloned().unwrap_or(Value::Null))
                    } else {
                        Err(message.get("error").and_then(Value::as_str).map_or_else(|| "Unity refused the command.".to_string(), |e| e.chars().take(2000).collect()))
                    });
                }
            }
        }
        true
    }

    fn close(&mut self) {
        let mut state = lock(&self.shared.state);
        if let Some(stream) = state.open.remove(&self.number) {
            let _ = stream.shutdown(Shutdown::Both);
        }
        let Some(key) = &self.key else { return };
        // A domain reload closes the socket on purpose (state "reloading" came first); the script connects again.
        if let Some(project) = state.projects.get_mut(key).filter(|p| p.socket.as_ref().is_some_and(|s| s.0 == self.number)) {
            project.socket = None;
            state.reject(key);
            self.shared.changed.notify_all();
        }
    }
}
