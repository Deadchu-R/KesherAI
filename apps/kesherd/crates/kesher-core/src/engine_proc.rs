//! The local engine's programs, started, watched and stopped by kesherd (K61, K62, K63, K73; D5). The app's side is
//! packages/core/src/kesherd-engine.ts.
//!
//! A request names one of four tools, never a program: each is the file of that name beside the engine the app's
//! `config.json` names, inside the app's `engines` folder. Every argument is read against a fixed list of flags with
//! checked values; anything else is taken only when the same words are in the user's own engine arguments as
//! `config.json` holds them (`engines.llamaServerArgs`, the model's `engines.modelSettings[..].extra`). So a request
//! cannot add a free-form argument.
//!
//! A program belongs to kesherd until it ends: it is stopped with what it started when asked, when kesherd is told to
//! stop, and when nobody asked about it for [`LEASE`] (the app is gone).

use std::collections::VecDeque;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use crate::guard;
use crate::json::Value;

/// How long a program lives with nobody following it.
const LEASE: Duration = Duration::from_secs(120);
/// The most programs at work at once, and the ended ones kept.
const MAX_RUNNING: usize = 16;
const KEPT: usize = 16;
/// The output kept of one program, in bytes; the oldest goes first.
const MAX_OUTPUT: usize = 4 * 1024 * 1024;
const MAX_ARGS: usize = 200;
const MAX_ARG: usize = 4000;
/// The keys of starts that were given up, so a late one does not run.
const DROPPED: usize = 64;

/// Which program beside the engine.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Tool {
    Server,
    Bench,
    Fit,
    Rpc,
}

impl Tool {
    fn parse(name: &str) -> Option<Tool> {
        Some(match name {
            "server" => Tool::Server,
            "bench" => Tool::Bench,
            "fit" => Tool::Fit,
            "rpc" => Tool::Rpc,
            _ => return None,
        })
    }

    /// The time limits the TypeScript has.
    fn limit(self) -> Option<Duration> {
        match self {
            Tool::Server | Tool::Rpc => None,
            Tool::Bench => Some(Duration::from_secs(15 * 60)),
            Tool::Fit => Some(Duration::from_secs(120)),
        }
    }
}

/// One checked request.
#[derive(Debug, Clone, PartialEq)]
pub struct Job {
    tool: Tool,
    program: PathBuf,
    args: Vec<String>,
    env: Vec<(String, String)>,
    key: String,
}

/// What a flag's value may be.
#[derive(Clone, Copy)]
enum Kind {
    /// No value.
    Switch,
    Number,
    /// One of these words.
    Word(&'static [&'static str]),
    /// Digits, commas, dots and dashes: a list of numbers or a range.
    List,
    /// A tensor pattern of an offload plan: no path separator but the backslash of a pattern's `\.`.
    Pattern,
    /// A label, never a path or a flag.
    Name,
    /// This address only.
    Loopback,
    /// A file kesherd may read.
    File,
    /// The engines folder's `slots`.
    Slots,
    /// The CPU pool's preset file.
    Preset,
}

use Kind::{File, List, Loopback, Name, Number, Pattern, Preset, Slots, Switch, Word};

const KV: &[&str] = &["f16", "q8_0", "q4_0"];
const ON_OFF: &[&str] = &["on", "off", "auto", "1", "0"];

/// The flags KesherAI itself writes (llama_args, gpus, the MoE plan, the pool, the benchmarks).
const FLAGS: &[(&[&str], Kind)] = &[
    (&["-m", "--model", "-md", "--model-draft", "--mmproj"], File),
    (&["--host", "-H"], Loopback),
    (&["--port", "-p", "-c", "--ctx-size", "-np", "--parallel", "-ngl", "--gpu-layers", "--n-gpu-layers", "-t", "--threads", "--threads-batch", "-tb"], Number),
    (&["-b", "--batch-size", "-ub", "--ubatch-size", "-n", "-r", "--prio", "--main-gpu", "-mg", "--models-max", "-lv"], Number),
    (&["--cache-ram", "-cram", "--cache-reuse", "--checkpoint-min-step", "-cms", "--fit-target", "-fitt", "--fit-ctx"], Number),
    (&["--temp", "--temperature", "--top-p", "--top-k", "--min-p", "--repeat-penalty", "--spec-draft-n-max"], Number),
    (&["--n-cpu-moe", "-ncmoe", "--moe-cache-mib"], Number),
    (&["-d", "--tensor-split", "-ts", "--cpu-range"], List),
    (&["--cache-type-k", "--cache-type-v", "-ctk", "-ctv"], Word(KV)),
    (&["-fa", "--flash-attn", "--fit", "--fit-print"], Word(ON_OFF)),
    (&["--split-mode", "-sm"], Word(&["none", "layer", "row"])),
    (&["--spec-type"], Word(&["draft-mtp", "ngram-simple", "ngram-mod", "ngram-cache", "draft-simple"])),
    (&["-o"], Word(&["json"])),
    (&["-ot", "--override-tensor"], Pattern),
    (&["--alias"], Name),
    (&["--slot-save-path"], Slots),
    (&["--models-preset"], Preset),
    (&["--jinja", "--kv-unified", "--no-kv-unified", "-kvu", "--no-mmproj", "--cache-idle-slots", "--embedding", "--embeddings", "--no-models-autoload", "--help", "--no-mmap", "--mlock", "--no-warmup", "-cmoe", "--cpu-moe"], Switch),
];

/// The user's own arguments as `config.json` holds them, as `[flag]` or `[flag, value]`.
fn own_units(config: &Value, model: Option<&str>) -> Vec<Vec<String>> {
    let words = |list: Option<&Value>| -> Vec<String> {
        match list {
            Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => Vec::new(),
        }
    };
    let engines = config.get("engines");
    let file = model.and_then(|m| Path::new(m).file_name()).and_then(|n| n.to_str());
    let own = file.and_then(|f| engines?.get("modelSettings")?.get(f)?.get("extra"));
    let mut units = Vec::new();
    for list in [words(engines.and_then(|e| e.get("llamaServerArgs"))), words(own)] {
        let mut i = 0;
        while i < list.len() {
            let value = list.get(i + 1).filter(|v| !v.starts_with('-') || v[1..].starts_with(|c: char| c.is_ascii_digit()));
            let n = if list[i].starts_with('-') && value.is_some() { 2 } else { 1 };
            units.push(list[i..i + n].to_vec());
            i += n;
        }
    }
    units
}

fn value_fits(kind: Kind, value: &str, app: &Path) -> bool {
    let all = |ok: fn(char) -> bool| !value.is_empty() && value.len() <= 1000 && value.chars().all(ok);
    let same = |want: PathBuf| fs::canonicalize(value).ok().is_some_and(|v| fs::canonicalize(want).ok() == Some(v));
    match kind {
        Switch => false,
        Number => value.parse::<f64>().is_ok_and(f64::is_finite),
        Word(words) => words.contains(&value),
        List => all(|c| c.is_ascii_digit() || ",.-".contains(c)),
        Pattern => all(|c| c.is_ascii_alphanumeric() || "_.\\()[]{}|*+?^$=,-".contains(c)),
        Name => !value.starts_with('-') && value.len() <= 300 && !value.chars().any(|c| c.is_control() || c == '/' || c == '\\'),
        Loopback => value == "127.0.0.1",
        File => guard::readable(Some(app), Path::new(value)),
        Slots => same(app.join("engines").join("slots")),
        Preset => same(app.join("engines").join("cpu-pool").join("models.ini")),
    }
}

/// Whether every argument is one of KesherAI's own or one of the user's saved ones.
fn check_args(tool: Tool, args: &[String], config: &Value, app: &Path) -> bool {
    if args.len() > MAX_ARGS || args.iter().any(|a| a.len() > MAX_ARG || a.contains('\0')) {
        return false;
    }
    // rpc-server has no other use of its two flags: a loopback address and a port.
    if tool == Tool::Rpc {
        return matches!(args, [h, host, p, port] if h == "-H" && host == "127.0.0.1" && p == "-p" && port.parse::<u16>().is_ok());
    }
    let model = args.iter().position(|a| a == "-m").and_then(|i| args.get(i + 1)).map(String::as_str);
    let own = own_units(config, model);
    let mut i = 0;
    while i < args.len() {
        let flag = args[i].as_str();
        let value = args.get(i + 1);
        // `-p` is the prompt tokens of llama-bench, a number either way.
        let kind = FLAGS.iter().find(|(names, _)| names.contains(&flag)).map(|(_, k)| *k);
        match (kind, value) {
            (Some(Switch), _) => i += 1,
            (Some(kind), Some(value)) if value_fits(kind, value, app) => i += 2,
            _ => {
                if value.is_some_and(|v| own.iter().any(|u| u.len() == 2 && u[0] == flag && u[1] == *v)) {
                    i += 2;
                } else if own.iter().any(|u| u.len() == 1 && u[0] == flag) {
                    i += 1;
                } else {
                    return false;
                }
            }
        }
    }
    true
}

/// The environment a request may add: the server's own key and the chosen graphics cards.
fn check_env(env: Option<&Value>) -> Option<Vec<(String, String)>> {
    let Some(env) = env else { return Some(Vec::new()) };
    let Value::Obj(members) = env else { return None };
    members
        .iter()
        .map(|(name, value)| {
            let value = value.as_str().filter(|v| v.len() <= 200)?;
            let ok = match name.as_str() {
                "LLAMA_API_KEY" => value.chars().all(|c| c.is_ascii_alphanumeric()),
                "CUDA_DEVICE_ORDER" => value == "PCI_BUS_ID",
                "CUDA_VISIBLE_DEVICES" => value.chars().all(|c| c.is_ascii_digit() || c == ','),
                _ => false,
            };
            ok.then(|| (name.clone(), value.to_string()))
        })
        .collect()
}

/// The tool beside the engine `config.json` names, only inside the app's `engines`.
fn program(tool: Tool, config: &Value, app: &Path) -> Option<PathBuf> {
    let server = PathBuf::from(config.get("engines")?.get("llamaServerPath")?.as_str()?);
    let name = server.file_name()?.to_str()?;
    name.contains("llama-server").then_some(())?;
    let other = match tool {
        Tool::Server => name.to_string(),
        Tool::Bench => name.replacen("llama-server", "llama-bench", 1),
        Tool::Fit => name.replacen("llama-server", "llama-fit-params", 1),
        Tool::Rpc => name.replacen("llama-server", "rpc-server", 1),
    };
    let path = server.with_file_name(other);
    let engines = fs::canonicalize(app.join("engines")).ok()?;
    fs::canonicalize(&path).ok()?.starts_with(engines).then_some(path)
}

/// Reads `{"tool", "args", "env"?, "key"}`; any other member is refused.
pub fn parse(body: &Value, app: Option<&Path>) -> Result<Job, &'static str> {
    let Value::Obj(members) = body else { return Err("the body is an object") };
    if !members.iter().all(|(k, _)| ["tool", "args", "env", "key"].contains(&k.as_str())) {
        return Err("a start takes tool, args, env and key only");
    }
    let app = app.ok_or("a start needs the app's data folder")?;
    let tool = body.get("tool").and_then(Value::as_str).and_then(Tool::parse).ok_or("no such tool")?;
    let key = body.get("key").and_then(Value::as_str).filter(|k| (8..=64).contains(&k.len())).ok_or("key is 8 to 64 characters")?;
    let args: Vec<String> = match body.get("args") {
        Some(Value::Arr(a)) => a.iter().map(|v| v.as_str().map(str::to_string)).collect::<Option<_>>(),
        _ => None,
    }
    .ok_or("args is a list of texts")?;
    let config = fs::read_to_string(app.join("config.json")).ok().and_then(|t| Value::parse(&t)).ok_or("the app's settings cannot be read")?;
    if !check_args(tool, &args, &config, app) {
        return Err("an argument is not one kesherd may pass");
    }
    let env = check_env(body.get("env")).ok_or("env holds the key and the graphics cards only")?;
    let program = program(tool, &config, app).ok_or("no such program beside the app's engine")?;
    Ok(Job { tool, program, args, env, key: key.to_string() })
}

#[derive(Debug, Default)]
struct Output {
    /// The number of the first chunk kept.
    first: u64,
    /// Whether from stderr, and the text.
    chunks: VecDeque<(bool, String)>,
    bytes: usize,
}

#[derive(Debug)]
struct Proc {
    id: u64,
    pid: u32,
    key: String,
    output: Output,
    /// The exit code (-1 when killed), once ended.
    ended: Option<i32>,
    stop: bool,
    seen: Instant,
}

#[derive(Debug, Default)]
struct Table {
    last: u64,
    procs: Vec<Proc>,
    dropped: VecDeque<String>,
}

/// The programs of the engine.
#[derive(Debug)]
pub struct Engines {
    table: Mutex<Table>,
    changed: Condvar,
    lease: Duration,
}

/// The daemon's programs.
pub static ENGINES: Engines = Engines::new(LEASE);

/// Where a program stands, with the output from a chunk on.
#[derive(Debug, PartialEq)]
pub struct Seen {
    pub ended: Option<i32>,
    pub chunks: Vec<(bool, String)>,
    pub next: u64,
}

/// Why a start did not happen.
#[derive(Debug, PartialEq)]
pub enum Refused {
    Full,
    GivenUp,
    Spawn,
}

impl Engines {
    /// An empty table.
    pub const fn new(lease: Duration) -> Self {
        Engines { table: Mutex::new(Table { last: 0, procs: Vec::new(), dropped: VecDeque::new() }), changed: Condvar::new(), lease }
    }

    fn lock(&self) -> MutexGuard<'_, Table> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts the program; answers its number and process id.
    pub fn start(&'static self, job: &Job) -> Result<(u64, u32), Refused> {
        // Held over the spawn, so a stop by the key cannot come between.
        let mut table = self.lock();
        if table.dropped.contains(&job.key) {
            return Err(Refused::GivenUp);
        }
        if table.procs.iter().filter(|p| p.ended.is_none()).count() >= MAX_RUNNING {
            return Err(Refused::Full);
        }
        let mut command = Command::new(&job.program);
        // rpc-server takes requests from another computer: it gets no more of the environment than the app gave it.
        if job.tool == Tool::Rpc {
            command.env_clear().envs(std::env::var_os("PATH").map(|p| ("PATH", p)));
        }
        command.args(&job.args).env_remove(crate::protocol::TOKEN_ENV).envs(job.env.iter().map(|(k, v)| (k, v)));
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
        let mut child = command.spawn().map_err(|_| Refused::Spawn)?;
        let pid = child.id();
        crate::pty::track(pid);
        table.last += 1;
        let id = table.last;
        table.procs.push(Proc { id, pid, key: job.key.clone(), output: Output::default(), ended: None, stop: false, seen: Instant::now() });
        drop(table);
        let readers = [
            child.stdout.take().map(|s| self.read(id, false, s)),
            child.stderr.take().map(|s| self.read(id, true, s)),
        ];
        let limit = job.tool.limit();
        thread::spawn(move || self.watch(id, child, limit, readers.into_iter().flatten().collect()));
        Ok((id, pid))
    }

    fn read(&'static self, id: u64, err: bool, mut from: impl Read + Send + 'static) -> thread::JoinHandle<()> {
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            let mut left: Vec<u8> = Vec::new();
            while let Ok(n @ 1..) = from.read(&mut buf) {
                left.extend_from_slice(&buf[..n]);
                // A character cut between two reads waits for its rest.
                let whole = match std::str::from_utf8(&left) {
                    Err(e) if e.error_len().is_none() => e.valid_up_to(),
                    _ => left.len(),
                };
                if whole > 0 {
                    let text = String::from_utf8_lossy(&left[..whole]).into_owned();
                    left.drain(..whole);
                    self.push(id, err, text);
                }
            }
        })
    }

    fn push(&self, id: u64, err: bool, text: String) {
        let mut table = self.lock();
        let Some(p) = table.procs.iter_mut().find(|p| p.id == id) else { return };
        p.output.bytes += text.len();
        p.output.chunks.push_back((err, text));
        while p.output.bytes > MAX_OUTPUT && p.output.chunks.len() > 1 {
            if let Some((_, old)) = p.output.chunks.pop_front() {
                p.output.bytes -= old.len();
                p.output.first += 1;
            }
        }
        drop(table);
        self.changed.notify_all();
    }

    /// Waits for the program's end, stopping it when asked, past its time or left alone.
    fn watch(&self, id: u64, mut child: Child, limit: Option<Duration>, readers: Vec<thread::JoinHandle<()>>) {
        let began = Instant::now();
        let code = loop {
            if let Ok(Some(status)) = child.try_wait() {
                // What a dead router left behind would hold its memory.
                #[cfg(unix)]
                crate::pty::kill_tracked(child.id());
                break status.code().unwrap_or(-1);
            }
            let stop = self.lock().procs.iter().find(|p| p.id == id).is_none_or(|p| p.stop || p.seen.elapsed() > self.lease);
            if stop || limit.is_some_and(|l| began.elapsed() > l) {
                crate::pty::kill_tracked(child.id());
                let _ = child.kill();
                let _ = child.wait();
                break -1;
            }
            thread::sleep(Duration::from_millis(50));
        };
        crate::pty::untrack(child.id());
        // The last output, unless something it started still holds the pipes.
        let since = Instant::now();
        while readers.iter().any(|r| !r.is_finished()) && since.elapsed() < Duration::from_secs(2) {
            thread::sleep(Duration::from_millis(10));
        }
        let mut table = self.lock();
        if let Some(p) = table.procs.iter_mut().find(|p| p.id == id) {
            p.ended = Some(code);
        }
        let mut over = table.procs.iter().filter(|p| p.ended.is_some()).count().saturating_sub(KEPT);
        table.procs.retain(|p| {
            let drop = over > 0 && p.ended.is_some();
            over -= usize::from(drop);
            !drop
        });
        drop(table);
        self.changed.notify_all();
    }

    /// The program from chunk `after` on: at once when there is something new, else when there is or `wait` is over.
    pub fn follow(&self, id: u64, after: u64, wait: Duration) -> Option<Seen> {
        let quiet = |t: &mut Table| t.procs.iter().any(|p| p.id == id && p.ended.is_none() && p.output.first + p.output.chunks.len() as u64 <= after);
        if let Some(p) = self.lock().procs.iter_mut().find(|p| p.id == id) {
            p.seen = Instant::now();
        }
        let (mut table, _) = self.changed.wait_timeout_while(self.lock(), wait, quiet).unwrap_or_else(PoisonError::into_inner);
        let p = table.procs.iter_mut().find(|p| p.id == id)?;
        p.seen = Instant::now();
        let skip = usize::try_from(after.saturating_sub(p.output.first)).unwrap_or(usize::MAX);
        Some(Seen { ended: p.ended, chunks: p.output.chunks.iter().skip(skip).cloned().collect(), next: p.output.first + p.output.chunks.len() as u64 })
    }

    /// Asks a program to stop, with what it started. False for an unknown number.
    pub fn stop(&self, id: u64) -> bool {
        let mut table = self.lock();
        let Some(p) = table.procs.iter_mut().find(|p| p.id == id) else { return false };
        p.stop = true;
        true
    }

    /// Gives up a start by its key: a program it started is stopped and waited for, and a start that comes later is
    /// refused. So the app may start it itself. False when it is still running after `wait`.
    pub fn give_up(&self, key: &str, wait: Duration) -> bool {
        let mut table = self.lock();
        table.dropped.push_back(key.to_string());
        if table.dropped.len() > DROPPED {
            table.dropped.pop_front();
        }
        table.procs.iter_mut().filter(|p| p.key == key).for_each(|p| p.stop = true);
        let running = |t: &mut Table| t.procs.iter().any(|p| p.key == key && p.ended.is_none());
        let (mut table, _) = self.changed.wait_timeout_while(table, wait, running).unwrap_or_else(PoisonError::into_inner);
        !running(&mut table)
    }

    /// The process id of a program.
    pub fn pid(&self, id: u64) -> Option<u32> {
        self.lock().procs.iter().find(|p| p.id == id).map(|p| p.pid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn app_folder(name: &str) -> PathBuf {
        let app = std::env::temp_dir().join(format!("kesherd-engine-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&app);
        fs::create_dir_all(app.join("engines/b1")).unwrap();
        fs::create_dir_all(app.join("engines/slots")).unwrap();
        fs::create_dir_all(app.join("models")).unwrap();
        app
    }

    #[test]
    fn only_kesherais_flags_and_the_users_saved_ones() {
        let app = app_folder("args");
        let model = app.join("models/m.gguf");
        fs::write(&model, "GGUF").unwrap();
        fs::write(app.join("outside.gguf"), "GGUF").unwrap();
        let roots = Value::Obj(vec![("roots".into(), Value::Arr(vec![Value::text(app.join("models").to_str().unwrap())]))]);
        fs::write(app.join(guard::ROOTS_FILE), roots.write()).unwrap();
        let config = Value::parse(r#"{"engines":{"llamaServerArgs":["--lora","/my/l.gguf","--no-op"],"modelSettings":{"m.gguf":{"extra":["--seed","-1"]}}}}"#).unwrap();
        let m = model.to_str().unwrap();
        let slots = app.join("engines/slots");
        let ok = |a: &[&str]| check_args(Tool::Server, &words(a), &config, &app);
        assert!(ok(&["-m", m, "--host", "127.0.0.1", "--port", "8080", "--alias", "m", "-c", "8192", "--jinja", "--slot-save-path", slots.to_str().unwrap()]));
        assert!(ok(&["-m", m, "--lora", "/my/l.gguf", "--no-op", "--seed", "-1", "-ot", "blk\\.(1|2)\\.ffn_.*_exps\\.=CPU"]));
        for refused in [
            &["--host", "0.0.0.0"][..],
            &["--lora", "/other.gguf"],
            &["--lora"],
            &["--api-key-file", "/x"],
            &["--rpc", "10.0.0.1:1"],
            &["-m", app.join("outside.gguf").to_str().unwrap()],
            &["--slot-save-path", "/tmp"],
            &["--alias", "../x"],
            &["--models-preset", m],
            &["--seed", "2"],
        ] {
            assert!(!ok(refused), "{refused:?}");
        }
        // Another model's own arguments are not this one's.
        assert!(!ok(&["-m", "/x/other.gguf", "--seed", "-1"]));
        assert!(check_args(Tool::Rpc, &words(&["-H", "127.0.0.1", "-p", "5000"]), &config, &app));
        assert!(!check_args(Tool::Rpc, &words(&["-H", "0.0.0.0", "-p", "5000"]), &config, &app));
        assert_eq!(check_env(Value::parse(r#"{"LD_PRELOAD":"x"}"#).as_ref()), None);
        assert_eq!(check_env(Value::parse(r#"{"CUDA_VISIBLE_DEVICES":"0,1"}"#).as_ref()).map(|e| e.len()), Some(1));
        let _ = fs::remove_dir_all(&app);
    }

    #[cfg(unix)]
    #[test]
    fn a_program_is_followed_stopped_and_left() {
        use std::os::unix::fs::PermissionsExt as _;
        let app = app_folder("run");
        let server = app.join("engines/b1/llama-server");
        fs::write(&server, "#!/bin/sh\necho out\necho err >&2\nsleep 30 &\nwait\n").unwrap();
        fs::set_permissions(&server, fs::Permissions::from_mode(0o755)).unwrap();
        let config = Value::Obj(vec![("engines".into(), Value::Obj(vec![("llamaServerPath".into(), Value::text(server.to_str().unwrap()))]))]);
        fs::write(app.join("config.json"), config.write()).unwrap();
        let body = |key: &str| Value::parse(&format!(r#"{{"tool":"server","args":["--jinja"],"key":"{key}"}}"#)).unwrap();
        assert!(parse(&Value::parse(r#"{"tool":"server","args":[],"key":"12345678","program":"sh"}"#).unwrap(), Some(&app)).is_err());
        assert!(parse(&Value::parse(r#"{"tool":"bench","args":[],"key":"12345678"}"#).unwrap(), Some(&app)).is_err());
        let job = parse(&body("first-key"), Some(&app)).unwrap();
        static TABLE: Engines = Engines::new(Duration::from_secs(60));
        let (id, _) = TABLE.start(&job).unwrap();
        let (mut after, mut text) = (0, Vec::new());
        while text.len() < 2 {
            let seen = TABLE.follow(id, after, Duration::from_secs(10)).unwrap();
            after = seen.next;
            text.extend(seen.chunks);
        }
        text.sort();
        assert_eq!(text, [(false, "out\n".to_string()), (true, "err\n".to_string())]);
        assert!(TABLE.give_up("first-key", Duration::from_secs(10)));
        assert_eq!(TABLE.follow(id, after, Duration::ZERO).unwrap().ended, Some(-1));
        assert_eq!(TABLE.start(&job), Err(Refused::GivenUp));
        assert!(!TABLE.stop(id + 9));
        // Nobody asks: it is stopped.
        static SHORT: Engines = Engines::new(Duration::from_millis(100));
        let (id, _) = SHORT.start(&job).unwrap();
        thread::sleep(Duration::from_millis(800));
        assert_eq!(SHORT.follow(id, 0, Duration::ZERO).unwrap().ended, Some(-1));
        let _ = fs::remove_dir_all(&app);
    }

    /// The MoE measuring run (K73, `moe-bench.ts`): its exact argv passes, a fake llama-bench gets it unchanged, and its
    /// answer comes back as written.
    #[cfg(unix)]
    #[test]
    fn the_moe_measuring_run_gets_its_own_argv_and_answers() {
        use std::os::unix::fs::PermissionsExt as _;
        let app = app_folder("moe");
        let model = app.join("models/m.gguf");
        fs::write(&model, "x").unwrap();
        let server = app.join("engines/b1/llama-server");
        let bench = app.join("engines/b1/llama-bench");
        fs::write(&server, "#!/bin/sh\n").unwrap();
        fs::write(&bench, "#!/bin/sh\nfor a in \"$@\"; do echo \"[$a]\"; done\n").unwrap();
        fs::set_permissions(&bench, fs::Permissions::from_mode(0o755)).unwrap();
        let config = Value::Obj(vec![("engines".into(), Value::Obj(vec![("llamaServerPath".into(), Value::text(server.to_str().unwrap()))]))]);
        fs::write(app.join("config.json"), config.write()).unwrap();
        // The model is read only from a folder the app listed.
        let roots = Value::Obj(vec![("roots".into(), Value::Arr(vec![Value::text(app.join("models").to_str().unwrap())]))]);
        fs::write(app.join(guard::ROOTS_FILE), roots.write()).unwrap();
        let m = model.to_str().unwrap();
        let argv = ["-m", m, "-p", "512", "-n", "64", "-r", "2", "-fa", "1", "-ncmoe", "12", "-ctk", "q8_0", "-ctv", "q8_0", "-o", "json"];
        let list = argv.iter().map(|a| format!("{a:?}")).collect::<Vec<_>>().join(",");
        let job = parse(&Value::parse(&format!(r#"{{"tool":"bench","args":[{list}],"key":"moe-key-1"}}"#)).unwrap(), Some(&app)).unwrap();
        // A flag outside the measuring run's own set is still refused.
        assert!(parse(&Value::parse(r#"{"tool":"bench","args":["--exec","sh"],"key":"moe-key-2"}"#).unwrap(), Some(&app)).is_err());
        static TABLE: Engines = Engines::new(Duration::from_secs(60));
        let (id, _) = TABLE.start(&job).unwrap();
        let (mut after, mut text) = (0, String::new());
        loop {
            let seen = TABLE.follow(id, after, Duration::from_secs(10)).unwrap();
            after = seen.next;
            text.extend(seen.chunks.into_iter().filter(|c| !c.0).map(|c| c.1));
            if seen.ended.is_some() {
                break;
            }
        }
        let want: String = argv.iter().map(|a| format!("[{a}]\n")).collect();
        assert_eq!(text, want);
        let _ = fs::remove_dir_all(&app);
    }
}
