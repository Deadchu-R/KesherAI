//! Antigravity's model quota, read on this computer from its own language server (WORK_PARTS TR14), as
//! packages/core/src/antigravity-quota.ts: change both together. `tests/task_agy_quota.rs` has its tests' cases.
//! Nothing in the service calls it yet.
//!
//! Two ways to find the server and its CSRF token: a `language_server` command line with `--csrf_token`, then the
//! `~/.gemini/<app>/daemon/hub_<port>.json` files newer builds write. The token goes only to a port its own process
//! listens on, on 127.0.0.1.
//!
//! **One difference from the TypeScript: plain HTTP only.** The server's HTTPS certificate is its own and kesherd does
//! not accept it: an HTTPS port is not asked, there is no reading, and the caller keeps the last one. Accepting it
//! would be a separate security decision. Where the other differences show, this one only sends the token less: a
//! port is asked only when the process holds it on an address a call to 127.0.0.1 reaches.
//!
//! What a program or a file says is untrusted: sizes, depth and counts are bounded, and the token is in no message.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, SystemTime};

use crate::agent_rules::js_space;
use crate::json::Value;
use crate::net::loopback::{Limits, Loopback};
use crate::sessions_usage::iso_ms;

const PATH: &str = "/exa.language_server_pb.LanguageServerService/GetUserStatus";
const BODY: &str = r#"{"metadata":{"ideName":"antigravity","extensionName":"antigravity","locale":"en"}}"#;
/// The Antigravity data folders under `~/.gemini` whose `daemon` folder may hold `hub_<port>.json` files.
const DATA_DIRS: [&str; 3] = ["antigravity", "antigravity-cli", "antigravity-ide"];
/// A daemon file bigger than this is not one.
const DAEMON_BYTES: u64 = 4096;
/// How many daemon files are read at most (old starts leave theirs behind).
const DAEMON_FILES: usize = 12;
/// The longest answer read from the language server.
const MAX_BODY: usize = 1024 * 1024;
const POST_TIME: Duration = Duration::from_secs(5);
const RUN_TIME: Duration = Duration::from_secs(15);
const WINDOWS_LIST: &str = "Get-CimInstance Win32_Process -Filter \"Name like '%language_server%' or Name like '%antigravity%' or Name = 'ide.exe' or CommandLine like '%csrf_token%'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }";

/// What the reading needs from the computer. [`ThisComputer`] is the real one; tests give a made-up one.
pub trait Computer {
    /// Runs a program and returns what it printed (empty on any failure).
    fn run(&self, file: &str, args: &[&str]) -> String;
    /// Sends one plain-HTTP POST to 127.0.0.1 and returns the body of a successful answer.
    fn post(&self, port: u16, path: &str, body: &str, headers: &[(&str, &str)]) -> Option<String>;
    /// The daemon files' texts, newest first.
    fn daemon_files(&self) -> Vec<String>;
}

/// The computer kesherd runs on.
#[derive(Debug, Default, Clone, Copy)]
pub struct ThisComputer;

impl Computer for ThisComputer {
    fn run(&self, file: &str, args: &[&str]) -> String {
        let mut command = Command::new(file);
        command.args(args);
        #[cfg(windows)]
        {
            // CREATE_NO_WINDOW
            std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        }
        crate::engines::run::run(&mut command, Some(RUN_TIME), &AtomicBool::new(false), &mut |_| {}).map(|ended| ended.stdout).unwrap_or_default()
    }

    fn post(&self, port: u16, path: &str, body: &str, headers: &[(&str, &str)]) -> Option<String> {
        let server = Loopback::parse(&format!("http://127.0.0.1:{port}")).ok()?;
        let limits = Limits { timeout: POST_TIME, max: MAX_BODY };
        let answer = server.request("POST", path, headers, body.as_bytes(), limits).ok()?;
        (200..300).contains(&answer.status).then(|| String::from_utf8_lossy(&answer.body).into_owned())
    }

    fn daemon_files(&self) -> Vec<String> {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
        home.map(|home| read_daemon_files(&PathBuf::from(home), DAEMON_FILES)).unwrap_or_default()
    }
}

/// The `hub_<port>.json` files under `home`, newest first, at most `max` of them.
pub fn read_daemon_files(home: &Path, max: usize) -> Vec<String> {
    let mut found: Vec<(SystemTime, PathBuf)> = Vec::new();
    for data in DATA_DIRS {
        let Ok(entries) = fs::read_dir(home.join(".gemini").join(data).join("daemon")) else { continue };
        let mut names: Vec<PathBuf> = entries.filter_map(Result::ok).filter(|e| is_daemon_name(&e.file_name().to_string_lossy())).map(|e| e.path()).collect();
        names.sort();
        for path in names {
            let Ok(meta) = fs::metadata(&path) else { continue };
            if meta.is_file() && meta.len() <= DAEMON_BYTES {
                found.push((meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), path));
            }
        }
    }
    found.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    found.iter().take(max).filter_map(|(_, path)| small_text(path)).filter(|text| !text.is_empty()).collect()
}

fn is_daemon_name(name: &str) -> bool {
    name.strip_prefix("hub_").and_then(|n| n.strip_suffix(".json")).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// A file's text, never more than a daemon file may be (it can grow after its size was looked at).
fn small_text(path: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(DAEMON_BYTES).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// One language server as its daemon file names it. Its `Debug` form leaves the token out.
#[derive(Clone, PartialEq)]
pub struct DaemonServer {
    /// Its process id, as the file has it.
    pub pid: f64,
    /// Its CSRF token.
    pub csrf: String,
    /// Its HTTPS port.
    pub https_port: Option<u16>,
    /// Its plain HTTP port.
    pub http_port: Option<u16>,
}

impl std::fmt::Debug for DaemonServer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DaemonServer").field("pid", &self.pid).field("https_port", &self.https_port).field("http_port", &self.http_port).finish_non_exhaustive()
    }
}

/// One daemon file's language server; `None` when the file is not one (no pid, token or port).
pub fn parse_daemon(text: &str) -> Option<DaemonServer> {
    let file = Value::parse(text)?;
    let port = |key| member(&file, key).and_then(Value::as_f64).filter(|p| p.fract() == 0.0 && *p > 0.0 && *p < 65536.0).map(|p| p as u16);
    let pid = member(&file, "pid").and_then(Value::as_f64).filter(|p| *p > 0.0)?;
    let csrf = member(&file, "csrfToken").and_then(Value::as_str).filter(|t| (8..=200).contains(&t.len()) && t.chars().all(token_char))?;
    let (https_port, http_port) = (port("httpsPort"), port("httpPort"));
    (https_port.is_some() || http_port.is_some()).then(|| DaemonServer { pid, csrf: csrf.to_string(), https_port, http_port })
}

/// An object's member; of a repeated name the last one, as `JSON.parse` keeps it.
fn member<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// `[\w-]`.
fn token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// One running language server from the process list. Its `Debug` form leaves the token out.
#[derive(Clone, PartialEq)]
pub struct LangServer {
    /// Its process id.
    pub pid: f64,
    /// The CSRF token on its command line.
    pub csrf: String,
    /// The `--extension_server_port` its command line names. It belongs to another program and is never asked.
    pub port: Option<u16>,
}

impl std::fmt::Debug for LangServer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LangServer").field("pid", &self.pid).field("port", &self.port).finish_non_exhaustive()
    }
}

/// The text's leading characters that `is` takes.
fn leading(text: &str, is: impl Fn(char) -> bool) -> &str {
    &text[..text.find(|c| !is(c)).unwrap_or(text.len())]
}

/// The value after `flag`: `--flag[= ]"?(value)`, at the first place where there is one.
fn flag_value<'a>(command: &'a str, flag: &str, is: impl Fn(char) -> bool + Copy) -> Option<&'a str> {
    command.match_indices(flag).find_map(|(at, _)| {
        let rest = command[at + flag.len()..].strip_prefix(['=', ' '])?;
        let value = leading(rest.strip_prefix('"').unwrap_or(rest), is);
        (!value.is_empty()).then_some(value)
    })
}

/// The Antigravity language servers in a process list of `pid command line` lines.
pub fn parse_servers(lines: &str) -> Vec<LangServer> {
    let digit = |c: char| c.is_ascii_digit();
    lines
        .split('\n')
        .filter_map(|line| {
            let line = line.strip_suffix('\r').unwrap_or(line).trim_start_matches(js_space);
            let pid = leading(line, digit);
            let rest = &line[pid.len()..];
            let command = rest.trim_start_matches(|c| js_space(c) || c == ',');
            if pid.is_empty() || command.len() == rest.len() {
                return None;
            }
            let lower = command.to_ascii_lowercase();
            if !["antigravity", "/agy/", "/agy\\", "\\agy/", "\\agy\\"].iter().any(|mark| lower.contains(mark)) {
                return None;
            }
            let csrf = flag_value(command, "--csrf_token", token_char)?.to_string();
            let port = flag_value(command, "--extension_server_port", digit).and_then(|p| p.parse().ok()).filter(|p| *p > 0);
            Some(LangServer { pid: pid.parse().ok()?, csrf, port })
        })
        .collect()
}

/// One listening socket in `netstat` or `lsof` output.
struct Listener<'a> {
    pid: f64,
    address: &'a str,
    port: u16,
}

/// `netstat -ano`: `TCP <local> <foreign> LISTENING <pid>`.
fn netstat_line(line: &str) -> Option<Listener<'_>> {
    let mut words = line.split(js_space).filter(|w| !w.is_empty());
    let (protocol, local, _, state, pid) = (words.next()?, words.next()?, words.next()?, words.next()?, words.next()?);
    let (address, port) = local.rsplit_once(':')?;
    if !protocol.eq_ignore_ascii_case("TCP") || !state.eq_ignore_ascii_case("LISTENING") || !["127.0.0.1", "0.0.0.0", "[::]", "[::1]"].contains(&address) {
        return None;
    }
    Some(Listener { pid: leading(pid, |c| c.is_ascii_digit()).parse().ok()?, address, port: port.parse().ok()? })
}

/// `lsof -nP -iTCP -sTCP:LISTEN`: `<name> <pid> ... TCP <address>:<port> (LISTEN)`.
fn lsof_line(line: &str) -> Option<Listener<'_>> {
    if line.starts_with(js_space) {
        return None;
    }
    let words: Vec<&str> = line.split(js_space).filter(|w| !w.is_empty()).collect();
    let pid = words.get(1).filter(|p| p.bytes().all(|b| b.is_ascii_digit()))?.parse().ok()?;
    words.get(2..)?.windows(3).rev().find_map(|w| {
        let (address, port) = w[1].rsplit_once(':')?;
        let ours = w[0].ends_with("TCP") && w[2].starts_with("(LISTEN)") && ["127.0.0.1", "*", "[::1]", "localhost"].contains(&address);
        ours.then_some(())?;
        Some(Listener { pid, address, port: port.parse().ok()? })
    })
}

fn listeners(text: &str) -> Vec<Listener<'_>> {
    text.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)).flat_map(|line| [netstat_line(line), lsof_line(line)]).flatten().collect()
}

fn unique<T: Copy + Eq + std::hash::Hash>(items: impl Iterator<Item = T>) -> Vec<T> {
    let mut seen = HashSet::new();
    items.filter(|item| seen.insert(*item)).collect()
}

/// The TCP ports a process listens on, from `netstat -ano` (Windows) or `lsof` (macOS, Linux) output.
pub fn listening_ports(text: &str, pid: f64) -> Vec<u16> {
    unique(listeners(text).iter().filter(|l| l.pid == pid).map(|l| l.port))
}

/// The ports where a call to 127.0.0.1 reaches this process: it holds 127.0.0.1 itself, or every address while no
/// other process holds 127.0.0.1 there. An IPv6-only socket is not one.
fn held_ports(text: &str, pid: f64) -> Vec<u16> {
    let all = listeners(text);
    let exact = |l: &Listener<'_>| matches!(l.address, "127.0.0.1" | "localhost");
    let held = all.iter().filter(|l| l.pid == pid).filter(|l| exact(l) || matches!(l.address, "0.0.0.0" | "*") && !all.iter().any(|other| other.port == l.port && other.pid != pid && exact(other)));
    unique(held.map(|l| l.port))
}

/// One model's quota.
#[derive(Debug, Clone, PartialEq)]
pub struct ModelQuota {
    /// Its label or name, at most 80 UTF-16 units.
    pub name: String,
    /// What is left of it, 0 to 1.
    pub left: f64,
    /// When it resets, in ms.
    pub reset_at: Option<f64>,
}

/// One reading.
#[derive(Debug, Clone, PartialEq)]
pub struct AntigravityQuota {
    /// When it was read, in ms.
    pub at: f64,
    /// At most 40 models.
    pub models: Vec<ModelQuota>,
}

/// An object's members in JavaScript's order (array indexes first, by number), a repeated name once with its last value.
fn ordered(members: &[(String, Value)]) -> Vec<&Value> {
    let mut at: HashMap<&str, usize> = HashMap::new();
    let mut kept: Vec<(Option<u32>, &Value)> = Vec::new();
    for (key, value) in members {
        match at.get(key.as_str()) {
            Some(&i) => kept[i].1 = value,
            None => {
                at.insert(key, kept.len());
                kept.push((key.parse::<u32>().ok().filter(|n| *n < u32::MAX && n.to_string() == *key), value));
            }
        }
    }
    kept.sort_by_key(|(index, _)| (index.is_none(), *index));
    kept.into_iter().map(|(_, value)| value).collect()
}

/// The first `max` UTF-16 units (a character is never cut in half).
fn head(text: &str, max: usize) -> &str {
    let mut units = 0;
    let end = text.char_indices().find(|(_, c)| {
        units += c.len_utf16();
        units > max
    });
    &text[..end.map_or(text.len(), |(i, _)| i)]
}

fn model_of(object: &Value) -> Option<(&str, &Value)> {
    let info = member(object, "quotaInfo").filter(|q| matches!(q, Value::Obj(_) | Value::Arr(_)))?;
    let name = ["label", "modelName", "model"].iter().find_map(|key| member(object, key).and_then(Value::as_str))?;
    (!name.is_empty()).then_some((name, info))
}

fn walk<'a>(value: &'a Value, depth: usize, seen: &mut HashSet<&'a str>, models: &mut Vec<ModelQuota>) {
    if depth > 12 {
        return;
    }
    match value {
        Value::Arr(items) => items.iter().for_each(|item| walk(item, depth + 1, seen, models)),
        Value::Obj(members) => {
            if let Some((name, info)) = model_of(value) {
                if models.len() < 40 && seen.insert(name) {
                    // An exhausted model has no `remainingFraction` in the answer (proto3 drops a zero).
                    let left = member(info, "remainingFraction").and_then(Value::as_f64).map_or(0.0, |f| f.clamp(0.0, 1.0));
                    let reset_at = member(info, "resetTime").and_then(Value::as_str).and_then(|t| iso_ms(t.as_bytes()));
                    models.push(ModelQuota { name: head(name, 80).to_string(), left, reset_at });
                }
            }
            ordered(members).into_iter().for_each(|item| walk(item, depth + 1, seen, models));
        }
        _ => {}
    }
}

/// The models' quota in a `GetUserStatus` answer, wherever it sits: every object with a `quotaInfo` and a label or
/// model name. `None` when there is none. A reset time that is not an ISO stamp with a zone is left out.
pub fn read_quota(answer: &Value, now: f64) -> Option<AntigravityQuota> {
    let mut models = Vec::new();
    walk(answer, 0, &mut HashSet::new(), &mut models);
    (!models.is_empty()).then_some(AntigravityQuota { at: now, models })
}

/// When Antigravity can run again: `None` while any model has quota left, else the earliest reset (if any says).
pub fn quota_back_at(quota: &AntigravityQuota) -> Option<f64> {
    if quota.models.iter().any(|m| m.left > 0.0) {
        return None;
    }
    quota.models.iter().filter_map(|m| m.reset_at).reduce(f64::min)
}

/// The program names in the process list (`[\w.-]+\.exe|language_server[\w.-]*`): never paths or arguments, so the
/// page can say what was there. At most 8.
fn program_names(list: &str) -> Vec<String> {
    let mut names = Vec::new();
    for mut run in list.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))) {
        loop {
            let lower = run.to_ascii_lowercase();
            if let Some(at) = lower.rfind(".exe").filter(|at| *at > 0) {
                names.push(lower[..at + 4].to_string());
                run = &run[at + 4..];
            } else {
                if let Some(at) = lower.find("language_server") {
                    names.push(lower[at..].to_string());
                }
                break;
            }
        }
    }
    let mut seen = HashSet::new();
    names.retain(|name| seen.insert(name.clone()));
    names.truncate(8);
    names
}

/// What the command-line path saw.
fn command_note(list: &str, servers: usize) -> String {
    if servers > 0 {
        return format!("command line: {servers} server(s) with a token");
    }
    let names = program_names(list);
    if list.to_ascii_lowercase().contains("language_server") {
        format!("command line: a language server runs, but without a token there ({})", names.join(", "))
    } else if !names.is_empty() {
        format!("command line: no language server among Antigravity's programs ({})", names.join(", "))
    } else if !list.trim_matches(js_space).is_empty() {
        "command line: Antigravity's language server is not running".to_string()
    } else {
        "command line: the process list came back empty".to_string()
    }
}

/// The first few keys of an answer without quota (`Object.keys`); `None` for `null`.
fn some_keys(answer: &Value) -> Option<String> {
    let numbered = |n: usize| (0..n.min(6)).map(|i| i.to_string()).collect::<Vec<_>>();
    let keys = match answer {
        Value::Null => return None,
        Value::Obj(members) => unique(members.iter().map(|(k, _)| k.as_str())).into_iter().take(6).map(str::to_string).collect(),
        Value::Arr(items) => numbered(items.len()),
        Value::Str(s) => numbered(s.encode_utf16().count()),
        _ => Vec::new(),
    };
    Some(keys.join(", "))
}

/// Asks one port; the reading, or a note of why there is none.
fn ask(computer: &dyn Computer, port: u16, csrf: &str, now: f64) -> Result<AntigravityQuota, String> {
    let headers = [("content-type", "application/json"), ("connect-protocol-version", "1"), ("x-codeium-csrf-token", csrf)];
    let text = computer.post(port, PATH, BODY, &headers).filter(|t| !t.is_empty()).ok_or_else(|| format!("{port} http: no answer"))?;
    let not_json = || format!("{port}: not JSON");
    let answer = Value::parse(&text).ok_or_else(not_json)?;
    match read_quota(&answer, now) {
        Some(quota) => Ok(quota),
        None => Err(some_keys(&answer).map_or_else(not_json, |keys| format!("{port}: answered, but no quota in it (keys: {keys})"))),
    }
}

/// Reads Antigravity's quota now: first the servers with a token on their command line, then the daemon files.
///
/// `windows` picks the tools that list processes and ports, `now` is the time in ms.
///
/// # Errors
/// When there is no reading (the caller keeps its last one): which ways were tried and why each gave none. The token
/// is never in the text.
pub fn read_antigravity_quota(computer: &dyn Computer, windows: bool, now: f64) -> Result<AntigravityQuota, String> {
    const TAIL: &str = "; Antigravity's tasks may still run, only the quota is unknown";
    let list = if windows {
        computer.run("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LIST])
    } else {
        // `-x` without `-a`: this user's own processes only (another account's fake "language_server" is never asked).
        computer.run("ps", &["-x", "-o", "pid=,command="])
    };
    let servers = parse_servers(&list);
    let files: Vec<DaemonServer> = computer.daemon_files().iter().filter_map(|text| parse_daemon(text)).collect();
    let note = command_note(&list, servers.len());
    if servers.is_empty() && files.is_empty() {
        return Err(format!("{note}; daemon files: none in ~/.gemini/antigravity*/daemon{TAIL}"));
    }
    let net = if windows { computer.run("netstat", &["-ano", "-p", "TCP"]) } else { computer.run("lsof", &["-nP", "-iTCP", "-sTCP:LISTEN"]) };
    let mut asked = Vec::new();
    for server in &servers {
        // Only ports the server's own process holds: the request carries its CSRF token.
        let ports = held_ports(&net, server.pid);
        if ports.is_empty() {
            asked.push(format!("process {}: no listening port found", server.pid));
        }
        for port in ports {
            match ask(computer, port, &server.csrf, now) {
                Ok(quota) => return Ok(quota),
                Err(why) => asked.push(why),
            }
        }
    }
    let mut live = 0;
    let mut tried = HashSet::new();
    for file in &files {
        // A file counts only while its process still holds the port it names (old starts leave stale files behind).
        let held = held_ports(&net, file.pid);
        let ports: Vec<(u16, bool)> = [(file.https_port, true), (file.http_port, false)].into_iter().filter_map(|(port, tls)| Some((port.filter(|p| held.contains(p))?, tls))).collect();
        if ports.is_empty() {
            continue;
        }
        live += 1;
        for (port, tls) in ports {
            if !tried.insert(port) {
                continue;
            }
            if tls {
                asked.push(format!("{port} https: not asked (its own certificate is not accepted)"));
                continue;
            }
            match ask(computer, port, &file.csrf, now) {
                Ok(quota) => return Ok(quota),
                Err(why) => asked.push(why),
            }
        }
    }
    let found = if files.is_empty() { "daemon files: none".to_string() } else { format!("daemon files: {} found, {live} of a running server", files.len()) };
    let asked: String = asked.iter().map(|a| format!("; {a}")).collect();
    Err(format!("{}{TAIL}", head(&format!("{note}; {found}{asked}"), 400)))
}
