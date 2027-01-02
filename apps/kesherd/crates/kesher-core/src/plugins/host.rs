//! JSH-01: the plugins' Node processes, as `plugin-process.ts` starts and talks to them. One process per active plugin
//! (each has its own permissions) and none without one; a start, a call, a message and the number of processes are all
//! limited. A process ends with what it started: on [`PluginProcesses::stop`], when the host is dropped, and when
//! kesherd is told to stop.
//!
//! The messages are those of `plugin-runner.ts`, one JSON line each, a line of the process's output being a message
//! from its `\x1e` on and ordinary output before it. `bridge.mjs` gives the unchanged runner that channel.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use crate::json::Value;
use crate::pty;
use crate::websocket::base64;

/// The script loaded before the runner (`node --import`).
pub const BRIDGE: &str = include_str!("bridge.mjs");

/// The names of kesherd's environment a plugin gets (`childEnv` in `child-env.ts`).
const KEEP: [&str; 35] = [
    "PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE",
    "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
    "COMMONPROGRAMFILES", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "LANG", "LANGUAGE", "LC_ALL",
    "LC_CTYPE", "TZ", "TERM", "SHELL", "USER", "LOGNAME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
];

/// The part of an environment a plugin may see.
pub fn child_env(from: &[(String, String)]) -> Vec<(String, String)> {
    from.iter().filter(|(name, _)| KEEP.iter().any(|k| name.eq_ignore_ascii_case(k))).cloned().collect()
}

/// How one plugin's process starts. `env` is the whole environment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    /// The program.
    pub program: PathBuf,
    /// Its arguments.
    pub args: Vec<String>,
    /// Its environment.
    pub env: Vec<(String, String)>,
    /// Where it starts.
    pub cwd: PathBuf,
}

/// What the runner is told about the plugin (`KESHER_PLUGIN`).
#[derive(Debug, Clone)]
pub struct PluginSpec {
    /// Its id.
    pub id: String,
    /// Its folder.
    pub dir: PathBuf,
    /// Its main file, relative to the folder.
    pub main: String,
    /// Its data folder.
    pub data_dir: PathBuf,
    /// Its settings.
    pub settings: Value,
    /// What its manifest declares.
    pub permissions: Vec<String>,
    /// Whether Node's permission model closes the files (then the runner does not guard them itself).
    pub node_sandbox: bool,
}

/// The start of a plugin under Node: `node <flags> --import <bridge> <runner>`.
pub fn node_launch(node: &Path, flags: &[String], runner: &Path, spec: &PluginSpec, parent_env: &[(String, String)]) -> Launch {
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let about = Value::Obj(vec![
        ("id".to_string(), Value::text(&spec.id)),
        ("dir".to_string(), Value::text(text(&spec.dir))),
        ("main".to_string(), Value::text(text(&spec.dir.join(&spec.main)))),
        ("dataDir".to_string(), Value::text(text(&spec.data_dir))),
        ("settings".to_string(), spec.settings.clone()),
        ("permissions".to_string(), Value::Arr(spec.permissions.iter().map(Value::text).collect())),
        ("nodeSandbox".to_string(), Value::Bool(spec.node_sandbox)),
    ]);
    let mut env = child_env(parent_env);
    // Electron as Node (the app's own Node): kesherd sets it, and for any other Node it means nothing.
    env.extend(parent_env.iter().filter(|(name, _)| name == "ELECTRON_RUN_AS_NODE").cloned());
    env.push(("KESHER_PLUGIN".to_string(), about.write()));
    let mut args = vec!["--max-old-space-size=512".to_string()];
    args.extend_from_slice(flags);
    args.push("--import".to_string());
    args.push(format!("data:text/javascript;base64,{}", base64(BRIDGE.as_bytes())));
    args.push(text(runner));
    Launch { program: node.to_path_buf(), args, env, cwd: spec.dir.clone() }
}

/// The limits of the host.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// For a plugin to activate.
    pub start: Duration,
    /// For one call to answer.
    pub call: Duration,
    /// For a plugin to deactivate, or to answer a cancel.
    pub stop: Duration,
    /// Bytes of one line a process writes.
    pub message: usize,
    /// Tools, categories and factories one plugin may register, together.
    pub registered: usize,
    /// Processes at the same time.
    pub processes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            start: Duration::from_secs(30),
            call: Duration::from_secs(600),
            stop: Duration::from_secs(2),
            message: 64 * 1024 * 1024,
            registered: 500,
            processes: 32,
        }
    }
}

/// What a plugin registered: the runner's messages as they came.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Registered {
    /// `{t:"tool", name, description, inputSchema}`.
    pub tools: Vec<Value>,
    /// The categories themselves.
    pub categories: Vec<Value>,
    /// `{t:"factory", type, ...}`.
    pub factories: Vec<Value>,
}

/// Where a plugin's output goes: its id, `info`, `warn` or `error`, and the text.
pub type Log = Arc<dyn Fn(&str, &str, &str) + Send + Sync>;

/// The most of one output line that is logged.
const LOG_LINE: usize = 4000;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn head(text: &str) -> &str {
    let mut end = text.len().min(LOG_LINE);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

#[derive(Default)]
struct Waiting {
    /// Why the process ended, once it has.
    ended: Option<String>,
    /// Why kesherd ended it, when kesherd did.
    why: Option<String>,
    calls: HashMap<u64, SyncSender<Value>>,
    /// The end of the error output.
    errors: String,
}

struct Process {
    pid: u32,
    child: Mutex<Child>,
    input: Mutex<Option<Sender<String>>>,
    waiting: Mutex<Waiting>,
    next: AtomicU64,
}

impl Process {
    fn send(&self, message: &Value) {
        if let Some(input) = lock(&self.input).as_ref() {
            let _ = input.send(message.write() + "\n");
        }
    }

    /// Ends the process and what it started. Does nothing once it was reaped.
    fn kill(&self, why: Option<String>) {
        if let Some(why) = why {
            lock(&self.waiting).why.get_or_insert(why);
        }
        let mut child = lock(&self.child);
        if matches!(child.try_wait(), Ok(None)) {
            pty::kill_tree(self.pid);
            let _ = child.kill();
        }
    }

    fn ended(&self) -> Option<String> {
        lock(&self.waiting).ended.clone()
    }

    /// The reason once it ended, waiting at most `within`.
    fn wait_end(&self, within: Duration) -> Option<String> {
        let until = Instant::now() + within;
        loop {
            let ended = self.ended();
            if ended.is_some() || Instant::now() >= until {
                return ended;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn listen(&self, id: u64) -> Receiver<Value> {
        let (send, receive) = mpsc::sync_channel(64);
        let mut waiting = lock(&self.waiting);
        if waiting.ended.is_none() {
            waiting.calls.insert(id, send);
        }
        receive
    }

    fn forget(&self, id: u64) {
        lock(&self.waiting).calls.remove(&id);
    }
}

fn spawn(id: &str, launch: &Launch, limits: Limits, log: &Log) -> Result<(Arc<Process>, Receiver<Value>), String> {
    let mut command = Command::new(&launch.program);
    command.args(&launch.args).env_clear().envs(launch.env.iter().map(|(k, v)| (k, v))).current_dir(&launch.cwd);
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    // CREATE_NO_WINDOW
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let mut child = command.spawn().map_err(|e| format!("The plugin's process could not start: {e}"))?;
    pty::track(child.id());
    let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    let (input, lines) = mpsc::channel::<String>();
    let process = Arc::new(Process {
        pid: child.id(),
        child: Mutex::new(child),
        input: Mutex::new(Some(input)),
        waiting: Mutex::default(),
        next: AtomicU64::new(1),
    });
    // The start's messages come to number 0, which no call has.
    let started = process.listen(0);

    if let Some(mut stdin) = stdin {
        thread::spawn(move || {
            for line in lines {
                if stdin.write_all(line.as_bytes()).and_then(|()| stdin.flush()).is_err() {
                    break;
                }
            }
        });
    }
    let done = Arc::new(AtomicU64::new(0));
    if let Some(stdout) = stdout {
        let (process, log, id, done) = (process.clone(), log.clone(), id.to_string(), done.clone());
        thread::spawn(move || {
            read_output(&process, &id, limits.message, &log, stdout);
            done.fetch_add(1, Ordering::SeqCst);
        });
    }
    if let Some(stderr) = stderr {
        let (process, log, id, done) = (process.clone(), log.clone(), id.to_string(), done.clone());
        thread::spawn(move || {
            let mut pipe = stderr;
            let mut chunk = [0u8; 4096];
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                let text = String::from_utf8_lossy(&chunk[..n]).into_owned();
                log(&id, "warn", head(text.trim_end()));
                let errors = &mut lock(&process.waiting).errors;
                errors.push_str(&text);
                let mut cut = errors.len().saturating_sub(4000);
                while !errors.is_char_boundary(cut) {
                    cut += 1;
                }
                errors.drain(..cut);
            }
            done.fetch_add(1, Ordering::SeqCst);
        });
    }
    let watched = process.clone();
    thread::spawn(move || {
        let status = loop {
            let mut child = lock(&watched.child);
            match child.try_wait() {
                Ok(None) => {}
                status => {
                    // What it started goes with it (the group outlives its leader).
                    pty::kill_tree(watched.pid);
                    break status.ok().flatten().and_then(|s| s.code());
                }
            }
            drop(child);
            thread::sleep(Duration::from_millis(20));
        };
        pty::untrack(watched.pid);
        // The last lines first; a program that left the group may hold the pipes, so not for ever.
        let exited = Instant::now();
        while done.load(Ordering::SeqCst) < 2 && exited.elapsed() < Duration::from_secs(1) {
            thread::sleep(Duration::from_millis(10));
        }
        *lock(&watched.input) = None;
        let mut waiting = lock(&watched.waiting);
        let code = status.map_or_else(|| "killed".to_string(), |c| c.to_string());
        let why = waiting.why.clone().unwrap_or_else(|| format!("The plugin's process ended ({code})."));
        waiting.ended = Some(why);
        // Dropping the senders wakes every call.
        waiting.calls.clear();
    });
    Ok((process, started))
}

/// Reads the output to its end: messages go to whoever waits for their number.
fn read_output(process: &Process, id: &str, most: usize, log: &Log, pipe: impl Read) {
    let mut pipe = BufReader::new(pipe);
    let mut line = Vec::new();
    loop {
        line.clear();
        match (&mut pipe).take(most as u64 + 1).read_until(b'\n', &mut line) {
            Ok(1..) => {}
            _ => return,
        }
        if line.len() > most && !line.ends_with(b"\n") {
            return process.kill(Some(format!("The plugin sent a message larger than {most} bytes and was stopped.")));
        }
        let text = String::from_utf8_lossy(&line);
        let text = text.trim_end_matches(['\n', '\r']);
        let (said, message) = match text.find('\u{1e}') {
            Some(at) => (&text[..at], Value::parse(&text[at + 1..])),
            None => (text, None),
        };
        if !said.is_empty() {
            log(id, "info", head(said));
        }
        let Some(message) = message else { continue };
        let kind = message.get("t").and_then(Value::as_str).unwrap_or_default();
        if kind == "log" {
            let field = |key| message.get(key).and_then(Value::as_str).unwrap_or_default();
            log(id, field("level"), head(field("message")));
            continue;
        }
        let number = match kind {
            "event" | "result" => message.get("id").and_then(Value::as_f64).filter(|n| *n >= 1.0).map(|n| n as u64),
            "tool" | "category" | "factory" | "ready" | "failed" => Some(0),
            _ => None,
        };
        // Not held while sending: a full channel must not stop a kill.
        let to = number.and_then(|n| lock(&process.waiting).calls.get(&n).cloned());
        if let Some(to) = to {
            let _ = to.send(message);
        }
    }
}

/// The processes of the active plugins.
pub struct PluginProcesses {
    limits: Limits,
    log: Log,
    running: Mutex<HashMap<String, Arc<Process>>>,
}

impl PluginProcesses {
    /// An empty host: no process until a plugin becomes active.
    pub fn new(limits: Limits, log: Log) -> Self {
        Self { limits, log, running: Mutex::default() }
    }

    /// The ids of the plugins whose process is alive.
    pub fn running(&self) -> Vec<String> {
        let mut ids: Vec<String> = lock(&self.running).iter().filter(|(_, p)| p.ended().is_none()).map(|(id, _)| id.clone()).collect();
        ids.sort();
        ids
    }

    /// Starts a plugin's process and waits for it to activate. One that did not leaves no process behind.
    ///
    /// # Errors
    /// It already runs, there are too many, it could not start, it failed, or it took too long.
    pub fn start(&self, id: &str, launch: &Launch) -> Result<Registered, String> {
        let (process, started) = {
            let mut running = lock(&self.running);
            running.retain(|_, p| p.ended().is_none());
            if running.contains_key(id) {
                return Err(format!("The plugin {id} is already running."));
            }
            if running.len() >= self.limits.processes {
                return Err(format!("Too many plugins run at once (at most {}).", self.limits.processes));
            }
            let made = spawn(id, launch, self.limits, &self.log)?;
            running.insert(id.to_string(), made.0.clone());
            made
        };
        let outcome = self.activation(&process, &started);
        process.forget(0);
        if outcome.is_err() {
            process.kill(None);
            process.wait_end(self.limits.stop);
            let mut running = lock(&self.running);
            if running.get(id).is_some_and(|p| Arc::ptr_eq(p, &process)) {
                running.remove(id);
            }
        }
        outcome
    }

    fn activation(&self, process: &Process, started: &Receiver<Value>) -> Result<Registered, String> {
        let until = Instant::now() + self.limits.start;
        let mut parts = Registered::default();
        loop {
            let message = match started.recv_timeout(until.saturating_duration_since(Instant::now())) {
                Ok(message) => message,
                Err(RecvTimeoutError::Timeout) => return Err(format!("The plugin did not start within {} s.", self.limits.start.as_secs_f64().round())),
                Err(RecvTimeoutError::Disconnected) => {
                    let ended = process.wait_end(self.limits.stop).unwrap_or_default();
                    let errors = lock(&process.waiting).errors.clone();
                    let said: Vec<&str> = errors.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
                    let last = said[said.len().saturating_sub(3)..].join(" ");
                    return Err(format!("{ended} {last}").trim().to_string());
                }
            };
            match message.get("t").and_then(Value::as_str) {
                Some("ready") => return Ok(parts),
                Some("failed") => return Err(message.get("error").and_then(Value::as_str).unwrap_or("The plugin failed to start.").to_string()),
                Some("tool") => parts.tools.push(message),
                Some("factory") => parts.factories.push(message),
                Some("category") => parts.categories.extend(message.get("category").cloned()),
                _ => {}
            }
            if parts.tools.len() + parts.categories.len() + parts.factories.len() > self.limits.registered {
                return Err(format!("The plugin registered more than {} things.", self.limits.registered));
            }
        }
    }

    /// One call to a plugin: `message` is the runner's (`tool`, `create` or `method`) without its number. `event` gets
    /// what a stream sends on the way. A raised `cancel` is told to the plugin, which gets [`Limits::stop`] to answer.
    ///
    /// # Errors
    /// The plugin's own error, that it is not running or ended, that it took too long, or `Cancelled`.
    pub fn call(&self, id: &str, message: Vec<(String, Value)>, cancel: &AtomicBool, event: &mut dyn FnMut(&Value)) -> Result<Value, String> {
        let not_running = || format!("The plugin {id} is not running.");
        let process = lock(&self.running).get(id).cloned().ok_or_else(not_running)?;
        if process.ended().is_some() {
            return Err(not_running());
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".to_string());
        }
        let number = process.next.fetch_add(1, Ordering::SeqCst);
        let answers = process.listen(number);
        let about = |t: &str| ("t".to_string(), Value::text(t));
        let id_of = ("id".to_string(), Value::number(number as f64));
        let tell_cancel = || process.send(&Value::Obj(vec![about("cancel"), id_of.clone()]));
        let mut message: Vec<(String, Value)> = message.into_iter().filter(|(k, _)| k != "id").collect();
        message.push(id_of.clone());
        process.send(&Value::Obj(message));
        let mut until = Instant::now() + self.limits.call;
        let mut cancelled = false;
        let answer = loop {
            if !cancelled && cancel.load(Ordering::Relaxed) {
                cancelled = true;
                tell_cancel();
                until = until.min(Instant::now() + self.limits.stop);
            }
            if Instant::now() >= until {
                if !cancelled {
                    tell_cancel();
                }
                break Err(if cancelled { "Cancelled".to_string() } else { format!("The plugin {id} did not answer in time.") });
            }
            match answers.recv_timeout(Duration::from_millis(50)) {
                Ok(m) if m.get("t").and_then(Value::as_str) == Some("event") => event(m.get("data").unwrap_or(&Value::Null)),
                Ok(m) if m.get("ok") == Some(&Value::Bool(true)) => break Ok(m.get("value").cloned().unwrap_or(Value::Null)),
                Ok(m) => break Err(m.get("error").and_then(Value::as_str).unwrap_or("The plugin failed.").to_string()),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break Err(process.wait_end(self.limits.stop).unwrap_or_else(not_running)),
            }
        };
        process.forget(number);
        answer
    }

    /// Asks a plugin to deactivate, then ends its process. Nothing to do for one that does not run.
    pub fn stop(&self, id: &str) {
        let Some(process) = lock(&self.running).remove(id) else { return };
        if process.ended().is_some() {
            return;
        }
        process.send(&Value::Obj(vec![("t".to_string(), Value::text("deactivate")), ("id".to_string(), Value::number(0.0))]));
        if process.wait_end(self.limits.stop).is_none() {
            process.kill(None);
            process.wait_end(self.limits.stop);
        }
    }

    /// Stops every plugin.
    pub fn stop_all(&self) {
        let ids: Vec<String> = lock(&self.running).keys().cloned().collect();
        ids.iter().for_each(|id| self.stop(id));
    }
}

impl Drop for PluginProcesses {
    fn drop(&mut self) {
        self.stop_all();
    }
}
