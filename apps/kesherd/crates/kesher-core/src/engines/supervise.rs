//! Supervision of the local model servers (K21), as packages/core/src/llama-procs.ts has it: change both together.
//! It lists every llama-server, says who owns each, stops orphans of KesherAI's own program, and gives the launcher
//! ([`crate::launcher::supervise`]) a [`Spawner`] that runs a server with everything it starts. `tests/engine_procs.rs`
//! replays what the TypeScript writes. Nothing in the service uses it yet.

use std::collections::{BTreeMap, HashMap};
use std::io::{self, Read};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use crate::agent_rules::js_space;
use crate::json::Value;
use crate::launcher::{CommandSpawner, Running, Spawner};
use crate::protocol::TOKEN_ENV;
use crate::pty::kill_tree;
use crate::tasks::api::{EngineSupervisor, LlamaProc, ProcOwner, ProcView};

/// The most a process list may print, and how long it may take.
const LIST_CAP: u64 = 4 * 1024 * 1024;
const LIST_TIME: Duration = Duration::from_secs(15);

/// `Number(x) || 0` of a member.
fn number(p: &Value, key: &str) -> f64 {
    let n = match p.get(key) {
        Some(Value::Str(s)) => s.trim_matches(js_space).parse().ok(),
        Some(Value::Bool(b)) => Some(f64::from(u8::from(*b))),
        v => v.and_then(Value::as_f64),
    };
    n.filter(|n: &f64| !n.is_nan()).unwrap_or(0.0)
}

fn to_mb(bytes: f64) -> f64 {
    (bytes / (1024.0 * 1024.0) + 0.5).floor()
}

/// The processes in what PowerShell printed (one object or an array).
pub fn parse_win_procs(out: &str) -> Vec<LlamaProc> {
    let Some(json) = Value::parse(out.trim_matches(js_space)) else { return Vec::new() };
    let list = match json {
        Value::Arr(items) => items,
        one => vec![one],
    };
    list.iter()
        .filter_map(|p| {
            let pid = p.get("ProcessId").and_then(Value::as_f64).filter(|n| n.fract() == 0.0 && *n > 0.0)?;
            let private = number(p, "PrivatePageCount");
            Some(LlamaProc {
                pid,
                ppid: number(p, "ParentProcessId"),
                rss_mb: to_mb(number(p, "WorkingSetSize")),
                private_mb: (private > 0.0).then(|| to_mb(private)),
                cmd: p.get("CommandLine").and_then(Value::as_str).map(str::to_string),
            })
        })
        .collect()
}

fn is_llama_server(exe: &str) -> bool {
    let name = exe.rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
    name == "llama-server" || name == "llama-server.exe"
}

/// The llama-servers in what `ps -eo pid=,ppid=,rss=,args=` printed.
pub fn parse_ps_procs(out: &str) -> Vec<LlamaProc> {
    out.split('\n')
        .filter_map(|line| {
            let line = line.strip_suffix('\r').unwrap_or(line);
            if line.contains(['\r', '\u{2028}', '\u{2029}']) {
                return None;
            }
            let mut rest = line.trim_start_matches(js_space);
            let mut numbers = [0.0f64; 3];
            for n in &mut numbers {
                let end = rest.find(|c: char| !c.is_ascii_digit())?;
                *n = rest[..end].parse().ok()?;
                let after = rest[end..].trim_start_matches(js_space);
                if after.len() == rest.len() - end {
                    return None;
                }
                rest = after;
            }
            let cmd = rest.trim_end_matches(js_space);
            let exe = cmd.split(js_space).next().unwrap_or_default();
            is_llama_server(exe).then(|| LlamaProc { pid: numbers[0], ppid: numbers[1], rss_mb: (numbers[2] / 1024.0 + 0.5).floor(), private_mb: None, cmd: Some(cmd.to_string()) })
        })
        .collect()
}

/// The value after a flag in a command line (`--model x`, `-m x`, `--alias=x`); quoted values keep their spaces.
pub fn arg_of(cmd: &str, flags: &[&str]) -> Option<String> {
    let mut tokens = Vec::new();
    let mut rest = cmd.trim_start_matches(js_space);
    while !rest.is_empty() {
        let quoted = rest.strip_prefix('"').and_then(|r| r.find('"')).map(|end| end + 2);
        let end = quoted.unwrap_or_else(|| rest.find(js_space).unwrap_or(rest.len()));
        let token = &rest[..end];
        let token = token.strip_prefix('"').unwrap_or(token);
        tokens.push(token.strip_suffix('"').unwrap_or(token));
        rest = rest[end..].trim_start_matches(js_space);
    }
    for (i, t) in tokens.iter().enumerate() {
        for f in flags {
            if t == f {
                return tokens.get(i + 1).map(|v| v.to_string());
            }
            if let Some(v) = t.strip_prefix(f).and_then(|v| v.strip_prefix('=')) {
                return Some(v.to_string());
            }
        }
    }
    None
}

/// A path in one form for comparing.
fn same_path(p: &str, linux: bool) -> String {
    let t = p.replace('\\', "/");
    let t = t.trim_end_matches('/');
    if linux {
        t.to_string()
    } else {
        t.to_lowercase()
    }
}

/// Whether the command line's program is inside one of KesherAI's engine folders. `linux` paths keep their letter case.
pub fn own_program(dirs: &[String], linux: bool, cmd: Option<&str>) -> bool {
    let Some(cmd) = cmd.filter(|c| !c.is_empty()) else { return false };
    let cmd = cmd.trim_matches(js_space);
    let cmd = same_path(cmd.strip_prefix('"').unwrap_or(cmd), linux);
    dirs.iter().map(|d| d.trim_matches(js_space)).filter(|d| d.encode_utf16().count() > 1).any(|d| cmd.starts_with(&format!("{}/", same_path(d, linux))))
}

/// What [`classify_procs`] needs to know.
pub struct ClassifyContext<'a> {
    /// This server's pid: what it starts is `kesher`.
    pub self_pid: f64,
    /// The pool's own processes by pid, with their role (`router` for the router).
    pub pool_pids: HashMap<u32, String>,
    /// Whether a pid is alive.
    pub alive: &'a dyn Fn(u32) -> bool,
    /// The pool role of a model's file name.
    pub role_of_model: &'a dyn Fn(&str) -> Option<String>,
    /// Whether a command line runs KesherAI's own llama-server ([`own_program`]); only then is it stopped by itself.
    pub ours: &'a dyn Fn(Option<&str>) -> bool,
}

fn pid_of(n: f64) -> Option<u32> {
    (n.fract() == 0.0 && n >= 0.0 && n <= f64::from(u32::MAX)).then_some(n as u32)
}

impl ClassifyContext<'_> {
    fn pooled(&self, pid: f64) -> Option<&String> {
        self.pool_pids.get(&pid_of(pid)?)
    }

    fn owner(&self, by_pid: &BTreeMap<u32, &LlamaProc>, p: &LlamaProc, depth: u8) -> ProcOwner {
        if self.pooled(p.pid).is_some() || self.pooled(p.ppid).is_some() {
            return ProcOwner::Pool;
        }
        if p.ppid == self.self_pid {
            return ProcOwner::Kesher;
        }
        if let Some(parent) = pid_of(p.ppid).and_then(|id| by_pid.get(&id)) {
            if depth < 4 {
                return self.owner(by_pid, parent, depth + 1);
            }
        }
        if p.ppid > 0.0 && pid_of(p.ppid).is_some_and(|id| (self.alive)(id)) {
            return ProcOwner::Other;
        }
        if (self.ours)(p.cmd.as_deref()) {
            ProcOwner::Orphan
        } else {
            ProcOwner::Other
        }
    }
}

/// Sorts the llama-servers by owner, biggest first.
pub fn classify_procs(procs: &[LlamaProc], c: &ClassifyContext<'_>) -> Vec<ProcView> {
    let by_pid: BTreeMap<u32, &LlamaProc> = procs.iter().filter_map(|p| Some((pid_of(p.pid)?, p))).collect();
    let mut views: Vec<ProcView> = procs
        .iter()
        .map(|p| {
            let cmd = p.cmd.as_deref().unwrap_or_default();
            let model = arg_of(cmd, &["--model", "-m"]).filter(|m| !m.is_empty()).map(|m| m.rsplit(['/', '\\']).next().unwrap_or_default().to_string());
            let role = c.pooled(p.pid).cloned().or_else(|| {
                c.pooled(p.ppid)?;
                arg_of(cmd, &["--alias", "-a"]).or_else(|| model.as_deref().filter(|m| !m.is_empty()).and_then(|m| (c.role_of_model)(m)))
            });
            ProcView {
                pid: p.pid,
                rss_mb: p.rss_mb,
                private_mb: p.private_mb,
                owner: c.owner(&by_pid, p, 0),
                role: role.filter(|r| !r.is_empty()),
                model: model.filter(|m| !m.is_empty()),
                who: None,
                why: None,
                since: None,
            }
        })
        .collect();
    views.sort_by(|a, b| b.rss_mb.total_cmp(&a.rss_mb));
    views
}

/// Stops every orphan and answers them. A `kesher`, `pool` or `other` process is never touched.
pub fn reap_orphans(views: &[ProcView], engines: &mut dyn EngineSupervisor) -> Vec<ProcView> {
    let orphans: Vec<ProcView> = views.iter().filter(|v| v.owner == ProcOwner::Orphan).cloned().collect();
    for pid in orphans.iter().filter_map(|v| pid_of(v.pid)) {
        engines.stop(pid);
    }
    orphans
}

/// What a system tool printed; empty when it failed, printed too much or took too long.
fn output_of(program: &str, args: &[&str]) -> String {
    let child = Command::new(program).args(args).env_remove(TOKEN_ENV).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
    let Ok(mut child) = child else { return String::new() };
    let Some(out) = child.stdout.take() else { return String::new() };
    let (send, done) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let read = out.take(LIST_CAP + 1).read_to_end(&mut bytes);
        let _ = send.send(read.map(|_| bytes));
    });
    let started = Instant::now();
    let bytes = done.recv_timeout(LIST_TIME);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if bytes.is_ok() && started.elapsed() < LIST_TIME => thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    match (bytes, status) {
        (Ok(Ok(bytes)), Some(status)) if status.success() && bytes.len() as u64 <= LIST_CAP => String::from_utf8_lossy(&bytes).into_owned(),
        _ => String::new(),
    }
}

#[cfg(windows)]
fn system32(tool: &str) -> String {
    format!("{}\\System32\\{tool}", std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into()))
}

#[cfg(unix)]
pub(crate) fn pid_alive(pid: u32) -> bool {
    extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    let Some(pid) = i32::try_from(pid).ok().filter(|p| *p > 0) else { return false };
    // SAFETY: signal 0 only asks whether the process is there.
    unsafe { kill(pid, 0) == 0 || io::Error::last_os_error().kind() == io::ErrorKind::PermissionDenied }
}

#[cfg(windows)]
pub(crate) fn pid_alive(pid: u32) -> bool {
    // The same range as below. tasklist answers a number out of range with an error and no output, which would read as
    // "cannot be asked".
    if i32::try_from(pid).map_or(true, |p| p <= 0) {
        return false;
    }
    let out = output_of(&system32("tasklist.exe"), &["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]);
    // When it cannot be asked, the process counts as alive, so nothing is stopped by itself.
    out.is_empty() || out.contains(&format!("\"{pid}\""))
}

/// The llama-servers of this computer.
#[derive(Debug, Default)]
pub struct SystemEngines;

impl EngineSupervisor for SystemEngines {
    fn list(&self) -> Vec<LlamaProc> {
        #[cfg(windows)]
        {
            let ps = "Get-CimInstance Win32_Process -Filter \"Name='llama-server.exe'\" | Select-Object ProcessId,ParentProcessId,WorkingSetSize,PrivatePageCount,CommandLine | ConvertTo-Json -Compress";
            parse_win_procs(&output_of(&system32("WindowsPowerShell\\v1.0\\powershell.exe"), &["-NoProfile", "-NonInteractive", "-Command", ps]))
        }
        #[cfg(not(windows))]
        parse_ps_procs(&output_of("ps", &["-eo", "pid=,ppid=,rss=,args="]))
    }

    fn alive(&self, pid: u32) -> bool {
        pid_alive(pid)
    }

    fn stop(&mut self, pid: u32) {
        // Never the system's first processes or this one.
        if pid <= 1 || pid == std::process::id() {
            return;
        }
        #[cfg(windows)]
        output_of(&system32("taskkill.exe"), &["/PID", &pid.to_string(), "/T", "/F"]);
        #[cfg(unix)]
        {
            extern "C" {
                fn kill(pid: i32, signal: i32) -> i32;
            }
            if let Ok(pid) = i32::try_from(pid) {
                // SAFETY: a plain system call; a process that is already gone is an ignored error.
                unsafe { kill(pid, 9) };
            }
        }
    }
}

/// A server and what it started, for the launcher.
struct ServerRun(Child);

impl Running for ServerRun {
    fn try_wait(&mut self) -> io::Result<Option<bool>> {
        let status = self.0.try_wait()?;
        if status.is_some() {
            // What a dead router left behind would hold its memory.
            #[cfg(unix)]
            kill_tree(self.0.id());
        }
        Ok(status.map(|s| s.success()))
    }
    fn kill(&mut self) {
        kill_tree(self.0.id());
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Starts a model server for [`crate::launcher::supervise`], in its own process group, without the service's token.
#[derive(Debug, Clone)]
pub struct ServerSpawner(pub CommandSpawner);

impl Spawner for ServerSpawner {
    fn spawn(&mut self) -> io::Result<Box<dyn Running>> {
        let mut command = Command::new(&self.0.program);
        command.args(&self.0.args).env_remove(TOKEN_ENV).envs(self.0.env.iter().map(|(k, v)| (k, v))).stdin(Stdio::null());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        Ok(Box::new(ServerRun(command.spawn()?)))
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn a_supervised_server_is_stopped_with_what_it_started() {
        let spawner = CommandSpawner { program: "/bin/sh".into(), args: vec!["-c".into(), "sleep 60 & wait".into()], env: vec![] };
        let mut run = ServerSpawner(spawner).spawn().unwrap();
        thread::sleep(Duration::from_millis(200));
        assert_eq!(run.try_wait().unwrap(), None);
        run.kill();
        assert_eq!(run.try_wait().unwrap(), Some(false));
    }

    #[test]
    fn a_process_is_seen_alive_and_stopped() {
        let mut child = Command::new("sleep").arg("60").spawn().unwrap();
        let mut engines = SystemEngines;
        assert!(engines.alive(child.id()) && engines.alive(std::process::id()));
        engines.stop(child.id());
        assert!(!child.wait().unwrap().success());
        assert!(!engines.alive(child.id()));
        assert!(output_of("ps", &["-eo", "pid=,ppid=,rss=,args="]).lines().count() > 0);
    }
}
