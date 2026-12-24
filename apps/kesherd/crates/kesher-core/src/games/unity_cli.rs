//! Unity through its own command line (K137): the arguments sent and what is made of the answers, as unity-cli.ts,
//! unity-running.ts and unity-compile.ts do. Not here yet: the saved copies of visual graphs, the queue of changes
//! made with Unity closed and their sync (they need game-sync.ts and the shared graph operations). Library only, no
//! endpoint.

use std::collections::BTreeSet;
use std::fs;
use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;

use crate::json::Value;

/// What running the CLI returned.
#[derive(Debug, Clone, Default)]
pub struct CliRun {
    /// The exit code.
    pub code: i32,
    /// Standard output.
    pub stdout: String,
    /// Standard error (`ENOENT` when the CLI is not installed).
    pub stderr: String,
}

/// Runs `unity` with arguments and a time limit in milliseconds.
pub type Runner<'a> = dyn FnMut(&[String], u64) -> CliRun + 'a;

fn drain(pipe: Option<impl std::io::Read + Send + 'static>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut p) = pipe {
            let _ = p.read_to_end(&mut bytes);
        }
        String::from_utf8_lossy(&bytes).into_owned()
    })
}

/// Runs a program (never through a shell), stopping it when it takes too long.
fn output(command: &mut Command, timeout_ms: u64) -> CliRun {
    let mut child = match command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return CliRun { code: -1, stderr: "ENOENT".to_string(), ..CliRun::default() },
        Err(e) => return CliRun { code: -1, stderr: e.to_string(), ..CliRun::default() },
    };
    let (out, err) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s.code(),
            Ok(None) if started.elapsed() < Duration::from_millis(timeout_ms) => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    CliRun { code: status.unwrap_or(-1), stdout: out.join().unwrap_or_default(), stderr: err.join().unwrap_or_default() }
}

/// The real runner: the installed `unity`.
pub fn run_unity(args: &[String], timeout_ms: u64) -> CliRun {
    let home = std::env::var("HOME").unwrap_or_default();
    let base = std::env::var("PATH").unwrap_or_default();
    let mut command = Command::new("unity");
    command.args(["--no-banner", "--non-interactive"]).args(args).env("UNITY_NO_AGENT_HINTS", "1").env("UNITY_NO_UPDATE_CHECK", "1");
    if !cfg!(windows) {
        command.env("PATH", format!("{home}/.local/bin:{home}/.unity/bin:{base}"));
    }
    output(&mut command, timeout_ms)
}

/// `a ?? b`: a member that is there and not null.
fn member<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.get(key).filter(|x| !matches!(x, Value::Null))
}

/// A text that holds JSON, read; `Err` when it looks like JSON and is not.
fn unwrap(v: &Value) -> Result<Value, ()> {
    match v.as_str() {
        Some(s) if s.trim_start().starts_with(['{', '[']) => Value::parse(s).ok_or(()),
        _ => Ok(v.clone()),
    }
}

/// The value a command returned, from `--result-only` JSON or a batch run's lines.
pub fn read_result(stdout: &str) -> Result<Value, String> {
    let text = stdout.trim();
    if let Some(whole) = Value::parse(text) {
        if whole.get("type").and_then(Value::as_str) != Some("result") {
            if let Ok(v) = unwrap(&whole) {
                return Ok(v);
            }
        }
    }
    let frames: Vec<Value> = text.lines().filter_map(Value::parse).filter(|v| matches!(v, Value::Obj(_) | Value::Arr(_))).collect();
    let result = frames.iter().rev().find(|f| f.get("type").and_then(Value::as_str) == Some("result")).or_else(|| frames.last());
    let result = result.ok_or("Unity's CLI answered nothing readable.")?;
    if result.get("success") == Some(&Value::Bool(false)) {
        let first = match result.get("errors") {
            Some(Value::Arr(e)) => e.first().and_then(|e| e.get("message")).and_then(Value::as_str),
            _ => None,
        };
        return Err(first.unwrap_or("Unity's CLI reported a failure.").to_string());
    }
    let data = member(result, "data").or_else(|| member(result, "result")).unwrap_or(result);
    let inner = if data.as_str().is_some() { data } else { member(data, "result").or_else(|| member(data, "value")).unwrap_or(data) };
    unwrap(inner).map_err(|()| "Unity's CLI answered nothing readable.".to_string())
}

/// An error from the CLI's JSON envelope, in plain words.
pub fn failure(run: &CliRun) -> String {
    if run.stderr == "ENOENT" {
        return "Unity's CLI is not installed. Install it once (Windows PowerShell: irm https://unity.com/install.ps1 | iex), then try again.".to_string();
    }
    if let Some(j) = Value::parse(&run.stdout) {
        let first = match j.get("errors") {
            Some(Value::Arr(e)) => e.first(),
            _ => None,
        };
        let code = first.and_then(|e| e.get("code")).and_then(Value::as_str);
        let message = first.and_then(|e| e.get("message")).and_then(Value::as_str).unwrap_or("");
        if code == Some("REMOTE_COMMAND_FAILED") || message.contains("kesher_") {
            return "This project does not have the KesherAI Bridge package yet: press “Add to a project…”.".to_string();
        }
        if !message.is_empty() {
            return message.to_string();
        }
    }
    let said = if run.stderr.is_empty() { &run.stdout } else { &run.stderr };
    let lines: Vec<&str> = said.trim().lines().collect();
    let tail = lines[lines.len().saturating_sub(3)..].join(" ");
    if tail.is_empty() {
        format!("Unity's CLI stopped (code {}).", run.code)
    } else {
        tail
    }
}

/// Whether a failed command means "the Editor is busy, try again".
pub fn is_reloading(run: &CliRun) -> bool {
    if run.code == 0 {
        return false;
    }
    let text = format!("{}\n{}", run.stdout, run.stderr).to_ascii_lowercase();
    let words = ["editor_not_ready", "\"unavailable\"", "domain reload", "is loading", "is reloading", "is compiling", "reloading scripts", "reloading assemblies", "reloading the domain", "reloading its scripts", "reloading its assemblies", "reloading its domain"];
    run.code == 17 || run.code == 102 || words.iter().any(|w| text.contains(w))
}

/// `2022.3.1f1`: the numbers and the letter, to order versions by.
fn version_key(v: &str) -> Option<(u64, u64, u64, char, u64)> {
    let mut parts = v.splitn(3, '.');
    let (a, b, rest) = (parts.next()?, parts.next()?, parts.next()?);
    let at = rest.find(['a', 'b', 'f', 'p'])?;
    let (c, d) = (&rest[..at], &rest[at + 1..]);
    let number = |s: &str| (!s.is_empty() && s.bytes().all(|x| x.is_ascii_digit())).then(|| s.parse::<u64>().ok()).flatten();
    if a.len() != 4 {
        return None;
    }
    Some((number(a)?, number(b)?, number(c)?, rest[at..].chars().next()?, number(d)?))
}

/// Editor versions anywhere in `unity editors` output, the newest first.
pub fn editor_versions(stdout: &str) -> Vec<String> {
    fn walk(v: &Value, depth: usize, out: &mut BTreeSet<String>) {
        if depth > 6 {
            return;
        }
        match v {
            Value::Str(s) if version_key(s).is_some() => {
                out.insert(s.clone());
            }
            Value::Arr(items) => items.iter().for_each(|x| walk(x, depth + 1, out)),
            Value::Obj(members) => members.iter().filter(|m| m.0 != "errors" && m.0 != "warnings").for_each(|m| walk(&m.1, depth + 1, out)),
            _ => {}
        }
    }
    let mut out = BTreeSet::new();
    match Value::parse(stdout) {
        Some(v) => walk(&v, 0, &mut out),
        None => {
            static VERSION: OnceLock<RegexMatcher> = OnceLock::new();
            let pattern = VERSION.get_or_init(|| {
                RegexMatcher::new(r"(?-u:\b[0-9]{4}\.[0-9]+\.[0-9]+[abfp][0-9]+\b)")
                    .expect("valid editor version pattern")
            });
            let _ = pattern.find_iter(stdout.as_bytes(), |m| {
                out.insert(stdout[m.start()..m.end()].to_string());
                true
            });
        }
    }
    let mut out: Vec<String> = out.into_iter().collect();
    out.sort_by_key(|v| std::cmp::Reverse(version_key(v)));
    out
}

/// The `com.unity.template.*` names in a text.
fn template_names(text: &str) -> Vec<String> {
    const PREFIX: &str = "com.unity.template.";
    text.match_indices(PREFIX)
        .filter_map(|(at, _)| {
            let rest = &text[at + PREFIX.len()..];
            let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || "_.-".contains(c))).unwrap_or(rest.len());
            (end > 0).then(|| format!("{PREFIX}{}", &rest[..end]))
        })
        .collect()
}

/// From a `TEMPLATE_NOT_FOUND` answer's list, the best template for 2D or 3D.
pub fn closest_template(stdout: &str, two_d: bool) -> Option<String> {
    let offered: Vec<String> = match Value::parse(stdout) {
        Some(j) => {
            let list = j.get("data").and_then(|d| member(d, "offered")).or_else(|| match j.get("errors") {
                Some(Value::Arr(e)) => e.first()?.get("data")?.get("offered"),
                _ => None,
            });
            match list {
                Some(Value::Arr(items)) => items
                    .iter()
                    .filter_map(|x| x.as_str().or_else(|| x.get("id").and_then(Value::as_str)))
                    .filter(|x| template_names(x).first().is_some_and(|t| t == x))
                    .map(str::to_string)
                    .collect(),
                _ => Vec::new(),
            }
        }
        None => template_names(stdout),
    };
    let both = |t: &str, a: &str, b: &str| t.find(a).is_some_and(|i| t[i + a.len()..].contains(b));
    let prefs: [&dyn Fn(&str) -> bool; 4] = if two_d {
        [&|t| t.contains("universal-2d"), &|t| both(t, "urp", "2d") || both(t, "2d", "urp"), &|t| t.ends_with(".2d"), &|t| t.contains("2d")]
    } else {
        [&|t| t.contains("urp-blank"), &|t| t.contains("universal") || t.contains("urp"), &|t| t.ends_with(".3d"), &|t| t.contains("3d")]
    };
    prefs.iter().find_map(|p| offered.iter().find(|t| p(t)).cloned())
}

/// The running Unity editors.
#[derive(Debug, Default, PartialEq)]
pub struct Processes {
    /// The projects named by `-projectPath`.
    pub projects: Vec<String>,
    /// An editor runs that named none.
    pub unnamed: bool,
}

impl Processes {
    /// As JSON.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![("projects".into(), Value::Arr(self.projects.iter().cloned().map(Value::Str).collect())), ("unnamed".into(), Value::Bool(self.unnamed))])
    }
}

fn project_argument(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    lower.match_indices("-projectpath").find_map(|(at, flag)| {
        let rest = &line[at + flag.len()..];
        let value = match rest.strip_prefix('=') {
            Some(v) => v,
            None => Some(rest.trim_start()).filter(|v| v.len() < rest.len())?,
        };
        if let Some(quoted) = value.strip_prefix('"') {
            if let Some(end) = quoted.find('"').filter(|&e| e > 0) {
                return Some(quoted[..end].to_string());
            }
        }
        value.split_whitespace().next().filter(|_| !value.starts_with(char::is_whitespace)).map(str::to_string)
    })
}

/// Reads the editors' command lines, one per process.
pub fn parse_processes(lines: &[&str]) -> Processes {
    let mut out = Processes::default();
    for line in lines {
        match project_argument(line) {
            Some(p) => out.projects.push(p),
            None => out.unnamed = true,
        }
    }
    out
}

/// One form of a path for comparing.
fn normal_path(p: &str) -> String {
    let slashed = p.trim().replace('\\', "/");
    let b = slashed.as_bytes();
    let windows = cfg!(windows) || (b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'/') || p.starts_with("\\\\");
    let mut parts: Vec<&str> = Vec::new();
    for part in slashed.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    let lead = if slashed.starts_with('/') { "/" } else { "" };
    let joined = format!("{lead}{}", parts.join("/"));
    if windows {
        joined.to_lowercase()
    } else {
        joined
    }
}

/// Whether two paths are the same folder.
pub fn same_folder(a: &str, b: &str) -> bool {
    let (x, y) = (normal_path(a), normal_path(b));
    let real = |p: &str| fs::canonicalize(p).map_or_else(|_| p.to_string(), |r| r.to_string_lossy().into_owned());
    !x.is_empty() && !y.is_empty() && (x == y || normal_path(&real(a)) == normal_path(&real(b)))
}

/// Whether a project's editor is open: its lock file, and a process that may have it (`None`: the list is unknown).
pub fn editor_open(project: &str, lockfile: bool, processes: Option<&Processes>) -> bool {
    lockfile && processes.is_none_or(|p| p.unnamed || p.projects.iter().any(|x| same_folder(x, project)))
}

/// The running editors, or `None` when the process list could not be read.
pub fn running_unity() -> Option<Processes> {
    let ran = if cfg!(windows) {
        output(Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='Unity.exe'\" | ForEach-Object { $_.CommandLine }"]), 10_000)
    } else {
        output(Command::new("ps").args(["-eo", "args="]), 10_000)
    };
    if ran.code != 0 {
        return None;
    }
    let is_unity = |l: &&str| {
        let lower = l.to_ascii_lowercase();
        let named = l.match_indices("Unity").any(|(i, _)| {
            let before = l[..i].chars().next_back();
            let after = l[i + 5..].chars().next();
            matches!(before, None | Some('/' | '\\')) && after.is_none_or(char::is_whitespace)
        });
        named && !["unity hub", "unityhub", "unityhelper", "unity.licensing"].iter().any(|w| lower.contains(w))
    };
    let lines: Vec<&str> = ran.stdout.lines().map(str::trim).filter(|l| !l.is_empty()).filter(|l| cfg!(windows) || is_unity(l)).collect();
    Some(parse_processes(&lines))
}

/// The package's folder name in `Packages/`.
pub const BRIDGE_PACKAGE: &str = "com.kesherai.bridge";
/// The marker the package writes into `Temp/` after a domain reload.
pub const OK_MARKER: &str = "KesherBridge.ok";
const TAIL_BYTES: u64 = 2 * 1024 * 1024;
const HEAD_BYTES: u64 = 32 * 1024;

/// `(41,17): error CS0246: …` after a `.cs`.
fn is_compile_error(rest: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit());
    let Some((place, after)) = rest.strip_prefix('(').and_then(|r| r.split_once("): error CS")) else { return false };
    let Some((number, message)) = after.split_once(": ") else { return false };
    place.split_once(',').is_some_and(|(l, c)| digits(l) && digits(c))
        && digits(number)
        && !message.contains(['\r', '\u{2028}', '\u{2029}'])
}

/// The path from inside the package, when the line is one of its compile errors.
fn package_error(line: &str) -> Option<&str> {
    let starts = line.match_indices(BRIDGE_PACKAGE).filter(|(at, _)| {
        let before = line[..*at].replace('\\', "/");
        before.ends_with("Packages/") || before.ends_with("Library/PackageCache/")
    });
    for (at, _) in starts {
        let mut rest = &line[at + BRIDGE_PACKAGE.len()..];
        if let Some(versioned) = rest.strip_prefix('@') {
            rest = &versioned[versioned.find(|c: char| c == '\\' || c == '/' || c.is_whitespace()).unwrap_or(versioned.len())..];
        }
        let Some(path) = rest.strip_prefix(['\\', '/']) else { continue };
        let end = path.find(|c: char| c.is_whitespace() || c == '(').unwrap_or(path.len());
        if path[..end].ends_with(".cs") && end > 3 && is_compile_error(&path[end..]) {
            return Some(path);
        }
    }
    None
}

/// The package's compile errors in an Editor log, each once.
pub fn compile_errors(log: &str, max: usize) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    for line in log.lines() {
        if let Some(found) = package_error(line) {
            let found = crate::engines::js::head(found.replace('\\', "/").trim(), 300).to_string();
            if !seen.contains(&found) {
                seen.push(found);
            }
        }
        if seen.len() >= max {
            break;
        }
    }
    seen
}

/// Where Unity writes the Editor's log; `platform` is `win32`, `darwin` or other.
pub fn editor_log_path(platform: &str, local_app_data: Option<&str>, home: &Path) -> PathBuf {
    match platform {
        "win32" => local_app_data.filter(|v| !v.is_empty()).map_or_else(|| home.join("AppData/Local"), PathBuf::from).join("Unity/Editor/Editor.log"),
        "darwin" => home.join("Library/Logs/Unity/Editor.log"),
        _ => home.join(".config/unity3d/Editor.log"),
    }
}

/// Whether the start of an Editor log is a session of this project.
pub fn log_is_for(head: &str, project: &str) -> bool {
    let normal = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    normal(head).contains(&normal(project))
}

fn read_at(file: &mut fs::File, position: u64, length: u64) -> String {
    let mut bytes = Vec::new();
    if file.seek(SeekFrom::Start(position)).is_ok() {
        let _ = file.take(length).read_to_end(&mut bytes);
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Whether the package compiled in a project: `{state, errors, version?}`.
pub fn compile_state(project: &Path, log: &Path) -> Value {
    let state = |state: &'static str, errors: Vec<String>, version: &str| {
        let mut out = vec![("state".to_string(), Value::text(state)), ("errors".to_string(), Value::Arr(errors.into_iter().map(Value::Str).collect()))];
        if !version.is_empty() {
            out.push(("version".to_string(), Value::Str(version.to_string())));
        }
        Value::Obj(out)
    };
    let package = project.join("Packages").join(BRIDGE_PACKAGE).join("package.json");
    let Ok(package_info) = fs::metadata(&package) else { return state("unknown", Vec::new(), "") };
    let version = fs::read_to_string(&package)
        .ok()
        .and_then(|t| Value::parse(t.strip_prefix('\u{feff}').unwrap_or(&t)))
        .and_then(|v| v.get("version").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    let marker = fs::read_to_string(project.join("Temp").join(OK_MARKER)).unwrap_or_default();
    if !marker.trim().is_empty() && marker.trim() == version {
        return state("ok", Vec::new(), &version);
    }
    let unknown = || state("unknown", Vec::new(), &version);
    let Some((info, mut file)) = fs::metadata(log).ok().filter(fs::Metadata::is_file).zip(fs::File::open(log).ok()) else { return unknown() };
    let older = matches!((info.modified(), package_info.modified()), (Ok(l), Ok(p)) if l < p);
    if older || !log_is_for(&read_at(&mut file, 0, HEAD_BYTES), &project.to_string_lossy()) {
        return unknown();
    }
    let errors = compile_errors(&read_at(&mut file, info.len().saturating_sub(TAIL_BYTES), TAIL_BYTES), 8);
    if errors.is_empty() {
        unknown()
    } else {
        state("failed", errors, &version)
    }
}

const RELOAD_WAITS: [u64; 7] = [1000, 2000, 4000, 8000, 15_000, 15_000, 15_000];

fn words(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| a.to_string()).collect()
}

/// Calls to the CLI for one project folder.
pub struct UnityCli<'a> {
    /// Runs the CLI.
    pub run: &'a mut Runner<'a>,
    /// Waits, in milliseconds.
    pub sleep: &'a mut dyn FnMut(u64),
    /// The project the page shows.
    pub project: Option<String>,
}

impl UnityCli<'_> {
    /// Runs the CLI and returns its output as it is; an error only when it is not installed.
    pub fn raw(&mut self, args: &[String], timeout_ms: u64) -> Result<CliRun, String> {
        let r = (self.run)(args, timeout_ms);
        if r.stderr == "ENOENT" {
            return Err(failure(&r));
        }
        Ok(r)
    }

    /// [`UnityCli::raw`]; while the Editor reloads, waits until it is ready and runs once more.
    pub fn raw_ready(&mut self, args: &[String], timeout_ms: u64) -> Result<CliRun, String> {
        let first = self.raw(args, timeout_ms)?;
        let Some(path) = self.project.clone().filter(|_| is_reloading(&first)) else { return Ok(first) };
        let status = words(&["status", "--project-path", &path, "--format", "json"]);
        for wait in RELOAD_WAITS {
            (self.sleep)(wait);
            let st = (self.run)(&status, 15_000);
            let ready = st.stdout.match_indices("\"success\"").any(|(i, m)| st.stdout[i + m.len()..].trim_start().strip_prefix(':').is_some_and(|v| v.trim_start().starts_with("true")));
            if st.code == 0 && ready {
                break;
            }
        }
        self.raw(args, timeout_ms)
    }

    /// The output of a run that must succeed.
    pub fn ready(&mut self, args: &[String], timeout_ms: u64) -> Result<String, String> {
        let r = self.raw_ready(args, timeout_ms)?;
        if r.code != 0 {
            return Err(failure(&r));
        }
        Ok(r.stdout)
    }

    /// Whether an editor has the project open and ready.
    pub fn editor_ready(&mut self, path: &str) -> bool {
        let r = (self.run)(&words(&["status", "--project-path", path, "--format", "json"]), 15_000);
        Value::parse(&r.stdout).is_some_and(|j| j.get("success") == Some(&Value::Bool(true)))
    }

    /// One KesherAI Bridge command: in the open editor, else in a batch editor.
    pub fn request(&mut self, cmd: &str, args: &[(&str, Value)], timeout_ms: u64) -> Result<Value, String> {
        let path = self.project.clone().ok_or("Add a Unity project first.")?;
        let name = format!("kesher_{}", if cmd == "compile" { "check" } else { cmd });
        let flags: Vec<String> = args
            .iter()
            .filter(|(_, v)| v.as_str() != Some(""))
            .flat_map(|(k, v)| [format!("--{k}"), v.as_str().map_or_else(|| v.write(), str::to_string)])
            .collect();
        let warm = self.editor_ready(&path);
        let run = if warm {
            let seconds = timeout_ms.div_ceil(1000).to_string();
            let mut argv = words(&["command", &name]);
            argv.extend(flags);
            argv.extend(words(&["--project-path", &path, "--result-only", "--timeout", &seconds]));
            (self.run)(&argv, timeout_ms + 5000)
        } else {
            let mut argv = words(&["run", &path, "--command", &name, "--format", "ndjson", "--"]);
            argv.extend(flags);
            (self.run)(&argv, timeout_ms.max(600_000))
        };
        if run.code != 0 {
            return Err(failure(&run));
        }
        let value = read_result(&run.stdout)?;
        match value.get("error").and_then(Value::as_str) {
            Some(e) => Err(e.to_string()),
            None => Ok(value),
        }
    }

    /// When something last changed in the open editor; 0 when it cannot say.
    pub fn changed_at(&mut self) -> f64 {
        let Some(path) = self.project.clone() else { return 0.0 };
        let run = (self.run)(&words(&["command", "kesher_changed", "--project-path", &path, "--result-only", "--timeout", "8"]), 12_000);
        if run.code != 0 {
            return 0.0;
        }
        read_result(&run.stdout).ok().and_then(|v| v.get("changedAt").and_then(Value::as_f64)).unwrap_or(0.0)
    }

    /// Opens a project in the Unity editor.
    pub fn open_project(&mut self, folder: &str) -> Result<(), String> {
        let r = (self.run)(&words(&["open", folder, "--format", "json"]), 120_000);
        if r.code != 0 {
            return Err(failure(&r));
        }
        Ok(())
    }

    /// Adds Unity's Pipeline package to a project.
    pub fn install_pipeline(&mut self, folder: &str) -> Result<(), String> {
        let r = (self.run)(&words(&["pipeline", "install", "--project-path", folder, "--format", "json"]), 120_000);
        if r.code != 0 {
            return Err(failure(&r));
        }
        Ok(())
    }

    /// Updates the CLI.
    pub fn self_update(&mut self) -> Result<String, String> {
        let r = (self.run)(&words(&["self-update", "--format", "json"]), 300_000);
        if r.code != 0 {
            return Err(failure(&r));
        }
        Ok("Unity's CLI is up to date.".to_string())
    }

    /// Makes a new project (`unity projects create`), trying the closest template the editor offers; its folder.
    pub fn create_project(&mut self, name: &str, parent: &str, editor: Option<&str>, template: Option<&str>) -> Result<String, String> {
        let two_d = template == Some("2d");
        let full = |t: &&str| t.strip_prefix("com.unity.template.").is_some_and(|r| (2..=80).contains(&r.len()) && r.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c)));
        let wanted = template.filter(full).unwrap_or(if two_d { "com.unity.template.universal-2d" } else { "com.unity.template.urp-blank" });
        let args = |t: &str| {
            let mut a = words(&["projects", "create", name, "--path", parent, "--template", t, "--no-cloud", "--format", "json"]);
            if let Some(e) = editor.filter(|e| !e.is_empty()) {
                a.extend(words(&["--editor-version", e]));
            }
            a
        };
        let mut r = (self.run)(&args(wanted), 20 * 60_000);
        if r.code != 0 {
            if let Some(other) = closest_template(&r.stdout, two_d).filter(|o| o != wanted) {
                r = (self.run)(&args(&other), 20 * 60_000);
            }
        }
        if r.code != 0 {
            return Err(failure(&r));
        }
        let made = Value::parse(&r.stdout).and_then(|j| j.get("data")?.get("path")?.as_str().map(str::to_string));
        Ok(made.unwrap_or_else(|| Path::new(parent).join(name).to_string_lossy().into_owned()))
    }
}
