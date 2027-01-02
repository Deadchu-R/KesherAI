//! One llama-server process: started on a free loopback port with a key of its own, waited for on `/health`, stopped
//! with everything it started (`startOnce` and `stop` of packages/core/src/llamacpp.ts).
//!
//! It opens the model file it is given and hands the program the arguments it is
//! given; the caller holds both to their rules (docs/security/md53-models-owner.md, "Waiting for a security review").

use std::io::Read;
use std::net::TcpListener;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::thread;
use std::time::{Duration, Instant};

use crate::engines::app_key::{AppKey, NO_KEY};
use crate::engines::engine_args::{self, Files};
use crate::engines::llama_status::{self, ServerLog};
use crate::protocol::TOKEN_ENV;
use crate::pty::{self, kill_tree};

/// What one server is started with.
#[derive(Debug, Clone)]
pub struct ServerStart {
    /// The llama-server program.
    pub program: String,
    pub model: String,
    /// The arguments after the model, address and alias.
    pub args: Vec<String>,
    /// Where a file named by `args` may come from ([`engine_args::check`]).
    pub files: Files,
    /// The port asked for; `None` takes a free one.
    pub port: Option<u16>,
    /// How long it may take to answer `/health`.
    pub timeout: Duration,
}

/// A started server.
pub trait ServerProcess: Send {
    /// The exit code once it has ended (`Some(None)`: it was killed).
    fn exited(&mut self) -> Option<Option<i32>>;
    fn kill(&mut self);
}

/// Starts the server program; tests give one of their own.
pub trait Launch: Send + Sync {
    /// `argv` is every argument; `key` goes to the program as `LLAMA_API_KEY`, never on its command line.
    fn launch(&self, program: &str, argv: &[String], key: &str, log: Arc<Mutex<ServerLog>>) -> Result<Box<dyn ServerProcess>, String>;
}

/// The real program, never through a shell, without the service's token.
#[derive(Debug, Default)]
pub struct SystemLaunch;

/// A child on the list of what is killed when kesherd is told to stop ([`pty::track`]); off it once reaped.
struct Running(Child);

impl Running {
    fn spawn(command: &mut Command) -> Result<Running, String> {
        let child = command.spawn().map_err(|e| e.to_string())?;
        pty::track(child.id());
        Ok(Running(child))
    }
}

impl ServerProcess for Running {
    fn exited(&mut self) -> Option<Option<i32>> {
        let code = self.0.try_wait().ok().flatten().map(|s| s.code());
        if code.is_some() {
            pty::untrack(self.0.id());
        }
        code
    }

    fn kill(&mut self) {
        // After it was reaped its number may be another program's.
        if self.exited().is_none() {
            kill_tree(self.0.id());
            let _ = self.0.kill();
            let _ = self.0.wait();
            pty::untrack(self.0.id());
        }
    }
}

impl Launch for SystemLaunch {
    fn launch(&self, program: &str, argv: &[String], key: &str, log: Arc<Mutex<ServerLog>>) -> Result<Box<dyn ServerProcess>, String> {
        let mut command = Command::new(program);
        command.args(argv).env_remove(TOKEN_ENV).env("LLAMA_API_KEY", key).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let mut running = Running::spawn(&mut command)?;
        let child = &mut running.0;
        let pipes: [(bool, Option<Box<dyn Read + Send>>); 2] =
            [(false, child.stdout.take().map(|p| Box::new(p) as _)), (true, child.stderr.take().map(|p| Box::new(p) as _))];
        for (errors, pipe) in pipes {
            let Some(mut pipe) = pipe else { continue };
            let log = log.clone();
            thread::spawn(move || {
                let mut chunk = [0u8; 4096];
                while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                    lock(&log).push(errors, &String::from_utf8_lossy(&chunk[..n]));
                }
            });
        }
        Ok(Box::new(running))
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A key nothing else on the computer can guess.
fn new_key() -> Result<String, String> {
    let mut bytes = [0u8; 24];
    aws_lc_rs::rand::fill(&mut bytes).map_err(|_| "No random key for the engine.".to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

pub(crate) fn free_port() -> Result<u16, String> {
    let socket = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    socket.local_addr().map(|a| a.port()).map_err(|e| e.to_string())
}

/// How often a server asks whether its app key still counts.
const KEY_LOOK: Duration = Duration::from_millis(if cfg!(test) { 10 } else { 5_000 });
/// How many looks in a row may find no key before the server is stopped. The app renews every few seconds, so after the
/// computer slept it hands the key over again within this.
const KEY_MISSES: u32 = 3;

#[derive(Default)]
struct Held {
    /// Which start this is; its watch ends with it.
    run: u64,
    process: Option<Box<dyn ServerProcess>>,
    model: String,
    args: Vec<String>,
    program: String,
    port: u16,
    key: String,
    props_slot: Option<u64>,
}

/// What a server is doing now.
#[derive(Debug, Clone, Default)]
pub struct ServerView {
    /// A process is held and has not exited.
    pub running: bool,
    pub has_process: bool,
    /// Empty without a model.
    pub model: String,
    pub log: Vec<String>,
    pub slot_tokens: Option<u64>,
    pub prompt_tps: Option<f64>,
}

/// One engine: at most one server at a time, and one load at a time.
pub struct LlamaServer {
    launch: Arc<dyn Launch>,
    loading: Mutex<()>,
    held: Arc<Mutex<Held>>,
    runs: AtomicU64,
    log: Arc<Mutex<ServerLog>>,
    /// The app's key; `None` makes one for each start.
    app_key: Option<Arc<AppKey>>,
    /// How many stops were asked: a load under way gives up when it grows.
    stops: AtomicU64,
}

/// The program by its whole file name: a script of the same stem is another program.
fn is_llama_server(program: &str) -> bool {
    let name = std::path::Path::new(program).file_name().and_then(|n| n.to_str()).unwrap_or_default();
    if cfg!(windows) {
        name.eq_ignore_ascii_case("llama-server.exe") || name.eq_ignore_ascii_case("llama-server")
    } else {
        name == "llama-server"
    }
}

/// Kills the process `held` had, and says so in the log.
fn finish(held: Held, log: &Mutex<ServerLog>, reason: &str) {
    let Some(mut process) = held.process else { return };
    if process.exited().is_none() {
        process.kill();
        let why = if reason.is_empty() { "killed" } else { reason };
        lock(log).lines.push(llama_status::ended_line(None, Some("SIGKILL"), Some(why)));
    }
}

/// Stops the server of start `run` when the app's key it was given no longer counts: at once for another key, after
/// [`KEY_MISSES`] looks for none.
fn watch_key(held: Weak<Mutex<Held>>, app_key: Arc<AppKey>, log: Arc<Mutex<ServerLog>>, run: u64, given: String) {
    thread::spawn(move || {
        let mut missed = 0;
        loop {
            thread::sleep(KEY_LOOK);
            let Some(held) = held.upgrade() else { return };
            let mut held = lock(&held);
            if held.run != run || held.process.is_none() {
                return;
            }
            missed = match app_key.get() {
                Some(now) if now == given => 0,
                Some(_) => KEY_MISSES,
                None => missed + 1,
            };
            if missed >= KEY_MISSES {
                finish(std::mem::take(&mut *held), &log, "KesherAI's key no longer counts");
                return;
            }
        }
    });
}

impl LlamaServer {
    pub fn new(launch: Arc<dyn Launch>) -> Self {
        LlamaServer { launch, loading: Mutex::new(()), held: Arc::default(), runs: AtomicU64::new(0), log: Arc::default(), app_key: None, stops: AtomicU64::new(0) }
    }

    /// Asks the app's key of the engine's callers, loads nothing without one, and stops its server once that key
    /// no longer counts.
    pub fn with_app_key(mut self, key: Arc<AppKey>) -> Self {
        self.app_key = Some(key);
        self
    }

    /// Starts `start.model` and waits until the server answers. The same model with the same arguments is kept.
    pub fn load(&self, start: &ServerStart) -> Result<(), String> {
        let asked = self.stops.load(Ordering::SeqCst);
        let _one = lock(&self.loading);
        let stopped = || self.stops.load(Ordering::SeqCst) != asked;
        if stopped() {
            return Err("Stopped while the engine was starting.".into());
        }
        // Before anything is stopped: a start that may not be made changes nothing.
        if !is_llama_server(&start.program) {
            return Err("The engine's program is llama-server only.".into());
        }
        engine_args::check(&start.args, &start.files)?;
        let given = match &self.app_key {
            Some(key) => Some(key.get().ok_or(NO_KEY)?),
            None => None,
        };
        {
            let mut held = lock(&self.held);
            let same = held.model == start.model && held.args == start.args && held.program == start.program && given.as_ref().is_none_or(|k| *k == held.key);
            if same && held.process.as_mut().is_some_and(|p| p.exited().is_none()) {
                return Ok(());
            }
        }
        self.end("");
        {
            let mut log = lock(&self.log);
            let why: Vec<String> = log.lines.iter().filter(|l| l.starts_with("KesherAI: loading ")).cloned().collect();
            *log = ServerLog::default();
            log.lines.extend(why.into_iter().next_back());
        }
        let port = match start.port {
            Some(port) => port,
            None => free_port()?,
        };
        let key = match given {
            Some(key) => key,
            None => new_key()?,
        };
        let name = start.model.rsplit(['/', '\\']).next().unwrap_or(&start.model);
        let alias = if name.to_lowercase().ends_with(".gguf") { &name[..name.len() - 5] } else { name };
        let mut argv: Vec<String> = ["-m", &start.model, "--host", "127.0.0.1", "--port", &port.to_string(), "--alias", alias].iter().map(|s| s.to_string()).collect();
        argv.extend(start.args.iter().cloned());
        let process = self.launch.launch(&start.program, &argv, &key, self.log.clone())?;
        let run = self.runs.fetch_add(1, Ordering::SeqCst) + 1;
        {
            let mut held = lock(&self.held);
            *held = Held {
                run,
                process: Some(process),
                model: start.model.clone(),
                args: start.args.clone(),
                program: start.program.clone(),
                port,
                key: key.clone(),
                props_slot: None,
            };
        }
        if let Some(app_key) = &self.app_key {
            watch_key(Arc::downgrade(&self.held), app_key.clone(), self.log.clone(), run, key.clone());
        }
        let deadline = Instant::now() + start.timeout;
        loop {
            if stopped() {
                self.end("stopped");
                return Err("Stopped while the engine was starting.".into());
            }
            // Taken from under the load: a stop, or the watch of the app's key.
            if lock(&self.held).process.is_none() {
                return Err(if stopped() { "Stopped while the engine was starting.".into() } else { NO_KEY.into() });
            }
            let ended = lock(&self.held).process.as_mut().and_then(|p| p.exited());
            if let Some(code) = ended {
                // The last pieces of its output.
                thread::sleep(Duration::from_millis(50));
                *lock(&self.held) = Held::default();
                return Err(lock(&self.log).stopped_error(code.unwrap_or(-1)));
            }
            if llama_status::healthy(port) {
                if !lock(&self.log).has_slot_line() {
                    let slot = llama_status::slot_from_props(port, &key);
                    lock(&self.held).props_slot = slot;
                }
                return Ok(());
            }
            if Instant::now() >= deadline {
                let error = lock(&self.log).not_ready_error(start.timeout.as_millis() as u64);
                self.end("not ready in time");
                return Err(error);
            }
            thread::sleep(Duration::from_millis(100));
        }
    }

    /// How many stops were asked so far.
    pub fn stops(&self) -> u64 {
        self.stops.load(Ordering::SeqCst)
    }

    /// Whether the last lines of the log blame a speed feature.
    pub fn speed_refused(&self) -> bool {
        lock(&self.log).speed_refused()
    }

    /// Whether the log names `--jinja`.
    pub fn jinja_refused(&self) -> bool {
        lock(&self.log).lines.iter().any(|l| l.to_ascii_lowercase().contains("jinja"))
    }

    /// Stops the server, also one that is still loading.
    pub fn stop(&self, reason: &str) {
        self.stops.fetch_add(1, Ordering::SeqCst);
        self.end(reason);
    }

    fn end(&self, reason: &str) {
        let held = std::mem::take(&mut *lock(&self.held));
        finish(held, &self.log, reason);
    }

    /// The address (with `/v1`) and key of the running server; empty without one.
    pub fn endpoint(&self) -> (String, String) {
        let mut held = lock(&self.held);
        // A server that ended left its port free: its address and key are no longer the engine's.
        if held.process.as_mut().is_none_or(|p| p.exited().is_some()) {
            return (String::new(), String::new());
        }
        (format!("http://127.0.0.1:{}/v1", held.port), held.key.clone())
    }

    /// Writes a line of KesherAI's own in the log.
    pub fn note(&self, text: &str) {
        lock(&self.log).note(text);
    }

    pub fn view(&self) -> ServerView {
        let (has_process, running, model, props_slot) = {
            let mut held = lock(&self.held);
            let running = held.process.as_mut().is_some_and(|p| p.exited().is_none());
            (held.process.is_some(), running, held.model.clone(), held.props_slot)
        };
        let log = lock(&self.log);
        ServerView { running, has_process, model, log: log.lines.clone(), slot_tokens: props_slot.or(log.slot_tokens), prompt_tps: log.prompt_tps }
    }
}

impl Drop for LlamaServer {
    /// No server outlives its engine.
    fn drop(&mut self) {
        self.end("kesherd is closing");
    }
}

#[cfg(test)]
#[path = "llama_server_fake.rs"]
pub(crate) mod fake;

#[cfg(all(test, unix))]
mod stop_list_tests {
    use super::*;

    #[test]
    fn a_server_is_killed_with_kesherd_until_it_is_reaped() {
        let mut command = Command::new("sleep");
        command.arg("30");
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let mut running = Running::spawn(&mut command).unwrap();
        let pid = running.0.id();
        assert!(pty::is_tracked(pid));
        running.kill();
        assert!(!pty::is_tracked(pid));
    }
}

#[cfg(test)]
#[path = "llama_server_tests.rs"]
mod tests;
