//! JSON-RPC to one program server over its stdin and stdout, as `StdioTransport` in mcp-transports.ts, and how such a
//! program is started (`McpManager.connect` in mcp.ts). What only the app knows is behind [`ProgramHost`]: the
//! shell's environment, a package's real command and the computer's sandbox.
//!
//! The program is started in its own process group and the whole tree is killed when it is closed, when it goes idle,
//! when its owner is dropped and when kesherd is told to stop. No shell is used. On Windows a bare name is looked up on
//! `PATH` (`npx` is `npx.cmd` there) and the standard library quotes the arguments of a batch file or refuses them.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use super::{refused, Error};
use crate::json::Value;
use crate::plugins::host::child_env;
use crate::protocol::TOKEN_ENV;
use crate::pty;

/// The most of one unfinished line.
const MAX_LINE: usize = 16 * 1024 * 1024;
/// How much of the program's error output is kept.
const MAX_STDERR: usize = 2000;
/// Messages waiting to be written; a program that does not read gets no more.
const MAX_UNWRITTEN: usize = 64;
/// How long after the program ended its output is still read: what it started may hold the pipes open.
const DRAIN: Duration = Duration::from_millis(500);

/// Environment variables.
pub type Env = Vec<(String, String)>;

/// The time limits of program servers.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// A tool call.
    pub call: Duration,
    /// Any other request.
    pub request: Duration,
    /// A packaged server stops after this long without a call.
    pub idle: Duration,
}

impl Default for Timing {
    fn default() -> Timing {
        Timing { call: Duration::from_secs(300), request: Duration::from_secs(60), idle: Duration::from_secs(600) }
    }
}

/// What the app knows about starting programs.
pub trait ProgramHost: Send + Sync {
    /// The shell's environment, with KesherAI's own runtimes on `PATH`.
    fn environment(&self) -> Env;

    /// The real command of a packaged server (an extension's or a plugin's), as a server entry.
    ///
    /// # Errors
    /// Why it cannot start, as the user reads it.
    fn resolve(&self, server: &Value) -> Result<Value, String>;

    /// A packaged server's entry with its command inside the computer's sandbox (the same entry where there is none).
    /// `env` is what the program would get.
    ///
    /// # Errors
    /// Why it must not start.
    fn sandbox(&self, server: &Value, env: &[(String, String)]) -> Result<Value, String>;

    /// The time limits.
    fn timing(&self) -> Timing {
        Timing::default()
    }
}

/// A host for the servers the user added by hand only: packaged ones are refused, since their command and their
/// sandbox belong to the package stores.
pub struct HandAdded;

impl ProgramHost for HandAdded {
    fn environment(&self) -> Env {
        std::env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).collect()
    }

    fn resolve(&self, _server: &Value) -> Result<Value, String> {
        Err("Packaged connectors cannot be started here yet.".into())
    }

    fn sandbox(&self, _server: &Value, _env: &[(String, String)]) -> Result<Value, String> {
        Err("Packaged connectors cannot be started here yet.".into())
    }
}

/// What is started.
pub(super) struct Start {
    command: String,
    args: Vec<String>,
    env: Env,
    cwd: Option<PathBuf>,
    /// The command before the sandbox, for messages.
    named: String,
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// `{...base, ...server.env}`.
fn merged(base: &[(String, String)], server: &Value) -> Env {
    let mut env = base.to_vec();
    if let Some(Value::Obj(more)) = server.get("env") {
        for (name, value) in more.iter().filter_map(|(k, v)| Some((k, v.as_str()?))) {
            env.retain(|(k, _)| k != name);
            env.push((name.clone(), value.to_string()));
        }
    }
    env
}

/// What to start for a saved server. A packaged one is resolved, gets only what a program needs from the environment,
/// and goes through the sandbox; a step that fails starts nothing.
pub(super) fn plan(host: &dyn ProgramHost, server: &Value) -> Result<Start, Error> {
    let packaged = matches!(server.get("managed"), Some(Value::Obj(_)));
    let resolved = if packaged { host.resolve(server).map_err(refused)? } else { server.clone() };
    if text(&resolved, "transport") != Some("stdio") {
        return Err(refused("Packaged online connectors cannot be started here yet."));
    }
    let named = text(&resolved, "command").map(str::trim).filter(|c| !c.is_empty()).ok_or_else(|| refused("Enter the program to run."))?.to_string();
    let mut shell = host.environment();
    shell.retain(|(name, _)| !name.eq_ignore_ascii_case(TOKEN_ENV));
    let base = if packaged { child_env(&shell) } else { shell };
    let wrapped = if packaged { host.sandbox(&resolved, &merged(&base, &resolved)).map_err(refused)? } else { resolved };
    let command = text(&wrapped, "command").ok_or_else(|| refused("Enter the program to run."))?.to_string();
    let args = match wrapped.get("args") {
        Some(Value::Arr(args)) => args.iter().filter_map(|a| a.as_str().map(str::to_string)).collect(),
        _ => Vec::new(),
    };
    Ok(Start { command, args, env: merged(&base, &wrapped), cwd: text(&wrapped, "cwd").map(PathBuf::from), named })
}

/// The file a bare name means on Windows: `PATH` in order, with the endings of `PATHEXT`. The current folder is not
/// searched.
fn on_windows_path(name: &str, env: &[(String, String)], exists: &dyn Fn(&str) -> bool) -> Option<String> {
    if name.contains(['/', '\\', ':']) {
        return None;
    }
    let get = |key: &str| env.iter().rev().find(|(k, _)| k.eq_ignore_ascii_case(key)).map(|(_, v)| v.as_str());
    let endings: Vec<&str> = get("PATHEXT").unwrap_or(".COM;.EXE;.BAT;.CMD").split(';').filter(|e| !e.is_empty()).collect();
    let has_ending = endings.iter().any(|e| name.to_ascii_lowercase().ends_with(&e.to_ascii_lowercase()));
    for folder in get("PATH")?.split(';').map(|f| f.trim_matches('"')).filter(|f| !f.is_empty()) {
        let stem = format!("{}\\{name}", folder.trim_end_matches('\\'));
        if has_ending && exists(&stem) {
            return Some(stem);
        }
        if let Some(found) = endings.iter().map(|e| format!("{stem}{}", e.to_ascii_lowercase())).find(|f| exists(f)) {
            return Some(found);
        }
    }
    None
}

/// What to install when a server's program is missing (`missingTool` in mcp-transports.ts).
pub(super) fn missing_tool(command: &str, error: &str) -> Option<String> {
    let said = error.to_lowercase();
    if !["not recognized as an internal or external command", "enoent", "command not found", "no such file or directory"].iter().any(|m| said.contains(m)) {
        return None;
    }
    let lower = command.to_lowercase();
    let stem = lower.strip_suffix(".cmd").or_else(|| lower.strip_suffix(".exe")).unwrap_or(&lower);
    let name = stem.rsplit(['/', '\\']).next().unwrap_or(stem);
    Some(match name {
        "npx" | "npm" | "node" => "This server needs Node.js, which is not installed on this computer. Press Install Node.js and KesherAI sets it up in its own folder.".into(),
        "uvx" | "uv" => "This server needs uv, which is not installed on this computer. Press Install uv and KesherAI sets it up in its own folder.".into(),
        "python" | "python3" | "py" => "This server needs Python, which is not installed on this computer. Install it from python.org, then press Reconnect.".into(),
        "docker" => "This server needs Docker, which is not installed or not running on this computer.".into(),
        _ => format!("The program \"{command}\" was not found on this computer. Install it, then press Reconnect."),
    })
}

/// Why a program that ran is gone.
fn stopped_text(command: &str, code: Option<i32>, stderr: &str, help: &dyn Fn(&str) -> Option<String>) -> String {
    help(stderr).or_else(|| missing_tool(command, stderr)).unwrap_or_else(|| {
        let lines: Vec<&str> = stderr.trim().split('\n').collect();
        let last = lines[lines.len().saturating_sub(3)..].join(" ");
        let code = code.map_or_else(|| "null".to_string(), |c| c.to_string());
        format!("The program stopped (code {code}). {last}").trim().to_string()
    })
}

type Help = Box<dyn Fn(&str) -> Option<String> + Send>;
type Idle = (Duration, Box<dyn Fn() + Send>);

/// What the owner of a connection is told, on the connection's own thread.
pub(super) struct Events {
    /// The error text to show for a preset (`presetHelp`).
    pub help: Help,
    /// The program ended by itself.
    pub ended: Box<dyn FnOnce(String) + Send>,
    /// Nothing was asked of it for the idle time (only with one); asked again until it is closed.
    pub idle: Option<Idle>,
}

type Answer = Result<(Value, bool), Error>;

#[derive(Default)]
struct State {
    waiting: HashMap<u64, SyncSender<Answer>>,
    ended: Option<String>,
    stderr: Vec<u8>,
}

struct Shared {
    child: Mutex<Option<Child>>,
    pid: u32,
    input: Mutex<Option<SyncSender<String>>>,
    state: Mutex<State>,
    used: Mutex<Instant>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Shared {
    /// Hands one message to the writer; false when the program takes no more.
    fn write(&self, message: &Value) -> bool {
        lock(&self.input).as_ref().is_some_and(|input| input.try_send(message.write() + "\n").is_ok())
    }

    /// Fails what waits, with why; the first why stays.
    fn end(&self, why: &str) {
        let mut state = lock(&self.state);
        state.ended.get_or_insert_with(|| why.to_string());
        for (_, waiting) in state.waiting.drain() {
            let _ = waiting.send(Err(refused(why)));
        }
        drop(state);
        lock(&self.input).take();
    }

    /// One line of the program's output.
    fn message(&self, line: &str) {
        // Not JSON: a server that logs to stdout.
        let Some(message) = Value::parse(line) else { return };
        let method = message.get("method").and_then(Value::as_str).filter(|m| !m.is_empty());
        let Some(id) = message.get("id") else { return };
        let Some(method) = method else {
            let number = match id {
                Value::Num(n) => n.parse::<f64>().ok(),
                Value::Str(s) => s.trim().parse::<f64>().ok(),
                _ => None,
            };
            let Some(number) = number.filter(|n| n.fract() == 0.0 && *n >= 0.0) else { return };
            let Some(waiting) = lock(&self.state).waiting.remove(&(number as u64)) else { return };
            let answer = match message.get("error").filter(|e| **e != Value::Null) {
                Some(error) => Err(refused(error.get("message").and_then(Value::as_str).unwrap_or("The service answered with an error."))),
                None => Ok((message.get("result").cloned().unwrap_or(Value::Null), crate::mcp_pin::half_surrogate(line))),
            };
            let _ = waiting.send(answer);
            return;
        };
        // A request from the server: answer what we can.
        let result = match method {
            "ping" => Some(Value::Obj(Vec::new())),
            "roots/list" => Some(Value::Obj(vec![("roots".into(), Value::Arr(Vec::new()))])),
            _ => None,
        };
        let outcome = match result {
            Some(result) => ("result".to_string(), result),
            None => ("error".to_string(), Value::Obj(vec![("code".into(), Value::number(-32601.0)), ("message".into(), Value::text("Not supported"))])),
        };
        self.write(&Value::Obj(vec![("jsonrpc".into(), Value::text("2.0")), ("id".into(), id.clone()), outcome]));
    }
}

fn read_messages(shared: &Shared, mut from: impl Read) {
    let mut chunk = [0u8; 8192];
    let mut buffer: Vec<u8> = Vec::new();
    while let Ok(n @ 1..) = from.read(&mut chunk) {
        let mut scan = buffer.len();
        buffer.extend_from_slice(&chunk[..n]);
        while let Some(end) = buffer[scan..].iter().position(|b| *b == b'\n').map(|at| scan + at) {
            let line = String::from_utf8_lossy(&buffer[..end]).into_owned();
            buffer.drain(..=end);
            scan = 0;
            if !line.trim().is_empty() {
                shared.message(line.trim());
            }
        }
        if buffer.len() > MAX_LINE {
            buffer = Vec::new();
        }
    }
}

fn read_errors(shared: &Shared, mut from: impl Read) {
    let mut chunk = [0u8; 4096];
    while let Ok(n @ 1..) = from.read(&mut chunk) {
        let mut state = lock(&shared.state);
        state.stderr.extend_from_slice(&chunk[..n]);
        let extra = state.stderr.len().saturating_sub(MAX_STDERR);
        state.stderr.drain(..extra);
    }
}

/// Watches the program until it ends or is closed.
fn watch(shared: &Shared, named: &str, read: &Receiver<()>, events: Events) {
    let status = loop {
        thread::sleep(Duration::from_millis(20));
        {
            let mut child = lock(&shared.child);
            let Some(running) = child.as_mut() else { return };
            if let Ok(Some(status)) = running.try_wait() {
                *child = None;
                break status;
            }
        }
        if let Some((after, idle)) = &events.idle {
            if lock(&shared.used).elapsed() >= *after {
                idle();
            }
        }
    };
    // What it started and left behind keeps its group's number, so the group is still its own.
    #[cfg(unix)]
    pty::kill_tree(shared.pid);
    pty::untrack(shared.pid);
    let deadline = Instant::now() + DRAIN;
    for _ in 0..2 {
        let _ = read.recv_timeout(deadline.saturating_duration_since(Instant::now()));
    }
    let stderr = String::from_utf8_lossy(&lock(&shared.state).stderr).into_owned();
    let why = stopped_text(named, status.code(), &stderr, &events.help);
    shared.end(&why);
    (events.ended)(why);
}

/// One running program server.
pub(super) struct Program {
    shared: Arc<Shared>,
    next: AtomicU64,
    busy: AtomicUsize,
    timing: Timing,
}

/// A call in flight: the program does not count as idle while one is held.
pub(super) struct Busy(Arc<Program>);

impl Drop for Busy {
    fn drop(&mut self) {
        self.0.touch();
        self.0.busy.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Program {
    /// Starts the program.
    pub(super) fn start(start: &Start, timing: Timing, events: Events) -> Result<Program, Error> {
        let looked_up = cfg!(windows).then(|| on_windows_path(&start.command, &start.env, &|file| std::path::Path::new(file).is_file())).flatten();
        let mut command = Command::new(looked_up.as_deref().unwrap_or(&start.command));
        command.args(&start.args).env_clear().envs(start.env.iter().map(|(k, v)| (k, v)));
        if let Some(cwd) = &start.cwd {
            command.current_dir(cwd);
        }
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        // CREATE_NO_WINDOW
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        let mut child = command.spawn().map_err(|e| {
            let said = if e.kind() == std::io::ErrorKind::NotFound { format!("spawn {} ENOENT", start.named) } else { e.to_string() };
            let why = (events.help)(&said).or_else(|| missing_tool(&start.named, &said));
            refused(why.unwrap_or_else(|| format!("Could not start {}: {said}", start.named)))
        })?;
        let pid = child.id();
        pty::track(pid);
        let (input, unwritten) = mpsc::sync_channel::<String>(MAX_UNWRITTEN);
        let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        let shared = Arc::new(Shared { child: Mutex::new(Some(child)), pid, input: Mutex::new(Some(input)), state: Mutex::default(), used: Mutex::new(Instant::now()) });
        if let Some(mut stdin) = stdin {
            thread::spawn(move || {
                for line in unwritten {
                    if stdin.write_all(line.as_bytes()).and_then(|()| stdin.flush()).is_err() {
                        break;
                    }
                }
            });
        }
        let (done, read) = mpsc::channel();
        if let Some(stdout) = stdout {
            let (shared, done) = (Arc::clone(&shared), done.clone());
            thread::spawn(move || {
                read_messages(&shared, stdout);
                let _ = done.send(());
            });
        }
        if let Some(stderr) = stderr {
            let shared = Arc::clone(&shared);
            thread::spawn(move || {
                read_errors(&shared, stderr);
                let _ = done.send(());
            });
        }
        let (watched, named) = (Arc::clone(&shared), start.named.clone());
        thread::spawn(move || watch(&watched, &named, &read, events));
        Ok(Program { shared, next: AtomicU64::new(1), busy: AtomicUsize::new(0), timing })
    }

    fn message(id: Option<u64>, method: &str, params: Option<Value>) -> Value {
        let mut members = vec![("jsonrpc".to_string(), Value::text("2.0"))];
        members.extend(id.map(|id| ("id".to_string(), Value::number(id as f64))));
        members.push(("method".to_string(), Value::text(method)));
        members.extend(params.map(|p| ("params".to_string(), p)));
        Value::Obj(members)
    }

    /// Sends a request and waits for its answer; as [`super::http::Http::request`].
    pub(super) fn request(&self, method: &str, params: Value, stop: Option<&AtomicBool>) -> Answer {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (give, answer) = mpsc::sync_channel(1);
        {
            let mut state = lock(&self.shared.state);
            if state.ended.is_some() {
                return Err(Error::NotSent("The program is not running.".into()));
            }
            state.waiting.insert(id, give);
        }
        let forget = || {
            lock(&self.shared.state).waiting.remove(&id);
        };
        if !self.shared.write(&Self::message(Some(id), method, Some(params))) {
            forget();
            return Err(Error::NotSent("The program is not reading.".into()));
        }
        let deadline = Instant::now() + if method == "tools/call" { self.timing.call } else { self.timing.request };
        loop {
            match answer.recv_timeout(Duration::from_millis(20)) {
                Ok(answer) => return answer,
                Err(mpsc::RecvTimeoutError::Disconnected) => return Err(refused("The program is not running.")),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            if stop.is_some_and(|s| s.load(Ordering::SeqCst)) {
                forget();
                let params = Value::Obj(vec![("requestId".into(), Value::number(id as f64)), ("reason".into(), Value::text("stopped"))]);
                self.shared.write(&Self::message(None, "notifications/cancelled", Some(params)));
                return Err(refused("Stopped."));
            }
            if Instant::now() >= deadline {
                forget();
                return Err(refused(format!("{method} took too long.")));
            }
        }
    }

    /// Sends a notification.
    pub(super) fn notify(&self, method: &str) {
        self.shared.write(&Self::message(None, method, None));
    }

    /// Why it ended, once it has.
    pub(super) fn ended(&self) -> Option<String> {
        lock(&self.shared.state).ended.clone()
    }

    /// Counts a call.
    pub(super) fn hold(self: &Arc<Self>) -> Busy {
        self.busy.fetch_add(1, Ordering::SeqCst);
        Busy(Arc::clone(self))
    }

    /// Restarts the idle time.
    pub(super) fn touch(&self) {
        *lock(&self.shared.used) = Instant::now();
    }

    /// No call in flight and none for `after`.
    pub(super) fn idle_for(&self, after: Duration) -> bool {
        self.busy.load(Ordering::SeqCst) == 0 && lock(&self.shared.used).elapsed() >= after
    }

    /// Kills the program and what it started.
    pub(super) fn close(&self) {
        let child = lock(&self.shared.child).take();
        if let Some(mut child) = child {
            // Not reaped yet, so the number is still its own.
            pty::kill_tree(self.shared.pid);
            let _ = child.kill();
            let _ = child.wait();
            pty::untrack(self.shared.pid);
        }
        self.shared.end("The program is not running.");
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bare_name_is_looked_up_on_the_path_only() {
        let env = vec![("Path".to_string(), r#"C:\one;"C:\two\""#.to_string()), ("PATHEXT".to_string(), ".EXE;.CMD".to_string())];
        let there = |file: &str| [r"C:\two\npx.cmd", r"C:\two\tool.exe", "npx.cmd"].contains(&file);
        assert_eq!(on_windows_path("npx", &env, &there).as_deref(), Some(r"C:\two\npx.cmd"));
        assert_eq!(on_windows_path("tool.exe", &env, &there).as_deref(), Some(r"C:\two\tool.exe"));
        for other in ["missing", r".\npx", "a/npx", r"C:npx"] {
            assert_eq!(on_windows_path(other, &env, &there), None, "{other}");
        }
    }

    #[test]
    fn says_what_to_install_and_why_a_program_stopped() {
        assert!(missing_tool("npx.cmd", "'npx' is not recognized as an internal or external command").unwrap().contains("Node.js"));
        assert!(missing_tool("/usr/bin/uvx", "spawn uvx ENOENT").unwrap().contains("needs uv"));
        assert_eq!(missing_tool("tool", "no such file or directory").unwrap(), "The program \"tool\" was not found on this computer. Install it, then press Reconnect.");
        assert_eq!(missing_tool("tool", "crashed"), None);
        let none = |_: &str| None;
        assert_eq!(stopped_text("tool", Some(3), "a\nb\nc\nd\n", &none), "The program stopped (code 3). b c d");
        assert_eq!(stopped_text("tool", None, "", &none), "The program stopped (code null).");
    }
}
