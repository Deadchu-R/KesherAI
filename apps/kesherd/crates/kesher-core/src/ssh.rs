//! A project on another computer over SSH (`routes/ssh.ts`; MC4.2): what is ready, the key made once, the connection
//! tried with the key only, SSHFS-Win installed on a click, and its path for a folder there. All but the path for this
//! computer only; no password is ever typed. Change it with the TypeScript. `tests/terminals.rs` replays the recording.
//! Library only, no endpoint: the caller says whether a request is from this computer.

use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::time::Duration;

use crate::json::Value;
use crate::machine::{Machine, Programs};

const SSHFS: [&str; 2] = ["C:\\Program Files\\SSHFS-Win\\bin\\sshfs.exe", "C:\\Program Files (x86)\\SSHFS-Win\\bin\\sshfs.exe"];
const PACKAGES: [&str; 2] = ["WinFsp.WinFsp", "SSHFS-Win.SSHFS-Win"];
const NOT_LOGIN: &str = "Write it as user@host.";
const LOCAL_ONLY: &str = "Only on this computer.";
/// How much of a program's words is looked at.
const KEPT: usize = 2000;

type Reply = (u16, Value);

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn refused(status: u16, error: impl Into<String>) -> Reply {
    (status, object(vec![("error", Value::text(error))]))
}

fn head(text: &str, chars: usize) -> String {
    text.chars().take(chars).collect()
}

fn tail(text: &str) -> &str {
    text.char_indices().rev().nth(KEPT - 1).map_or(text, |(at, _)| &text[at..])
}

fn lines(text: &str) -> Vec<&str> {
    text.trim().split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

/// `user@host` and a port, checked: letters, digits, `_`, dots and dashes, neither part starting with a dot or a dash.
pub fn login(target: &str, port: Option<f64>) -> Option<(String, u16)> {
    let part = |s: &str, max: usize| {
        let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
        s.len() <= max && s.bytes().next().is_some_and(word) && s.bytes().all(|b| word(b) || b == b'.' || b == b'-')
    };
    let (user, host) = kesher_base::js::trim(target).split_once('@')?;
    let port = (port.unwrap_or(22.0) + 0.5).floor();
    (part(user, 64) && part(host, 253) && port > 0.0 && port < 65536.0).then(|| (format!("{user}@{host}"), port as u16))
}

/// SSHFS-Win's path for a folder on another computer (`.kr`: from the root, for an absolute folder).
pub fn sshfs_path(login: &str, port: u16, folder: &str) -> String {
    let folder = kesher_base::js::trim(folder);
    let rest = folder.strip_prefix('~').map_or(folder, |r| r.strip_prefix('/').unwrap_or(r));
    let rest = rest.trim_matches('/').replace('/', "\\");
    let root = if folder.starts_with('/') { "r" } else { "" };
    let at = if port == 22 { String::new() } else { format!("!{port}") };
    let below = if rest.is_empty() { String::new() } else { format!("\\{rest}") };
    format!("\\\\sshfs.k{root}\\{login}{at}{below}")
}

/// The login a request's body names.
fn target(body: &Value) -> Option<(String, u16)> {
    let port = match body.get("port") {
        None | Some(Value::Null) => None,
        Some(Value::Num(n)) => Some(n.parse().ok()?),
        Some(Value::Str(s)) => Some(s.trim().parse().ok()?),
        Some(_) => return None,
    };
    login(body.get("target").and_then(Value::as_str).unwrap_or(""), port)
}

fn key_file(machine: &Machine<'_>) -> PathBuf {
    machine.home.join(".ssh").join("id_rsa")
}

fn public_key(machine: &Machine<'_>) -> Option<String> {
    let mut file = key_file(machine).into_os_string();
    file.push(".pub");
    let mut text = String::new();
    fs::File::open(file).ok()?.take(64 * 1024).read_to_string(&mut text).ok()?;
    Some(kesher_base::js::trim(&text).to_string())
}

fn sshfs(machine: &Machine<'_>) -> bool {
    SSHFS.iter().any(|p| (machine.exists)(p.as_ref()))
}

/// `GET /api/ssh`.
pub fn status(local: bool, machine: &Machine<'_>) -> (u16, Value) {
    if !local {
        return refused(403, LOCAL_ONLY);
    }
    (200, object(vec![
        ("windows", Value::Bool(machine.windows())),
        ("sshfs", Value::Bool(sshfs(machine))),
        ("key", Value::Bool((machine.exists)(&key_file(machine)))),
        ("publicKey", Value::text(public_key(machine).unwrap_or_default())),
    ]))
}

/// `POST /api/ssh/key`: makes the key once; an existing key is never replaced.
pub fn make_key(local: bool, machine: &Machine<'_>, programs: &mut dyn Programs) -> (u16, Value) {
    if !local {
        return refused(403, LOCAL_ONLY);
    }
    let file = key_file(machine);
    if !(machine.exists)(&file) {
        if let Err(e) = fs::create_dir_all(machine.home.join(".ssh")) {
            return refused(500, e.to_string());
        }
        let mut args: Vec<String> = ["-q", "-t", "rsa", "-b", "4096", "-N", "", "-C", "kesherai", "-f"].map(String::from).to_vec();
        args.push(file.to_string_lossy().into_owned());
        let (code, out) = programs.run("ssh-keygen", &args, Duration::from_secs(60));
        if code != 0 {
            return refused(500, format!("ssh-keygen could not make the key: {}", head(kesher_base::js::trim(tail(&out)), 300)));
        }
    }
    match public_key(machine) {
        Some(key) => (200, object(vec![("publicKey", Value::text(key))])),
        None => refused(500, "The public key could not be read."),
    }
}

/// `POST /api/ssh/check`: tries the connection with the key only (BatchMode never asks for a password).
pub fn check(local: bool, body: &Value, programs: &mut dyn Programs) -> (u16, Value) {
    if !local {
        return refused(403, LOCAL_ONLY);
    }
    let Some((login, port)) = target(body) else { return refused(400, NOT_LOGIN) };
    let mut args: Vec<String> = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "StrictHostKeyChecking=accept-new", "-p"].map(String::from).to_vec();
    args.extend([port.to_string(), login, "echo kesher-ok".to_string()]);
    let (_, out) = programs.run("ssh", &args, Duration::from_secs(20));
    let out = tail(&out);
    if out.contains("kesher-ok") {
        return (200, object(vec![("ok", Value::Bool(true))]));
    }
    let lower = out.to_lowercase();
    let says = |words: &[&str]| words.iter().any(|w| lower.contains(w));
    let why = if says(&["permission denied", "publickey"]) {
        "key"
    } else if says(&["could not resolve", "timed out", "refused", "unreachable", "no route"]) {
        "reach"
    } else if says(&["host key verification failed", "remote host identification has changed"]) {
        "hostkey"
    } else {
        "other"
    };
    let all = lines(out);
    let detail = head(&all[all.len().saturating_sub(2)..].join(" "), 300);
    (200, object(vec![("ok", Value::Bool(false)), ("why", Value::text(why)), ("detail", Value::text(detail))]))
}

/// `POST /api/ssh/install`: WinFsp and SSHFS-Win with winget, on Windows (the user clicked Install).
pub fn install(local: bool, machine: &Machine<'_>, programs: &mut dyn Programs) -> (u16, Value) {
    if !local || !machine.windows() {
        return refused(403, "Only on this Windows computer.");
    }
    for id in PACKAGES {
        let args: Vec<String> = ["install", "--id", id, "-e", "--silent", "--accept-source-agreements", "--accept-package-agreements"].map(String::from).to_vec();
        let (code, out) = programs.run("winget", &args, Duration::from_secs(10 * 60));
        let out = tail(&out);
        let lower = out.to_lowercase();
        if code != 0 && !lower.contains("already installed") && !lower.contains("no newer") {
            return refused(500, format!("{id} did not install: {}", head(lines(out).last().copied().unwrap_or(""), 300)));
        }
    }
    (200, object(vec![("sshfs", Value::Bool(sshfs(machine)))]))
}

/// `POST /api/ssh/path`: the project folder path for a folder there (also from another device).
pub fn path(body: &Value) -> (u16, Value) {
    let Some((login, port)) = target(body) else { return refused(400, NOT_LOGIN) };
    let folder = match body.get("folder") {
        None | Some(Value::Null) => "",
        Some(Value::Str(s)) => s,
        Some(_) => return refused(400, "A folder like /home/me/game or ~/game."),
    };
    if folder.contains(['\\', '\0']) || folder.split('/').any(|p| kesher_base::js::trim(p) == "..") {
        return refused(400, "A folder like /home/me/game or ~/game.");
    }
    (200, object(vec![("path", Value::text(sshfs_path(&login, port, folder)))]))
}
