//! The code page's terminal (`routes/terminal.ts`; MC4.2): what a session starts, what the page's messages do, and
//! the agent CLI buttons. A command is only ever one of [`AGENT_CLIS`] or one of the project's environment actions by
//! number, never text from the request. Change it with the TypeScript. `tests/terminals.rs` replays the recording.
//! [`crate::terminal_run`] runs a session. No endpoint yet, and `/v1/pty` ([`crate::pty`]) stays off without `--allow-pty`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::json::Value;
use crate::machine::{Machine, Platform};

/// The commands the page can start by name.
pub const AGENT_CLIS: [(&str, &str); 7] = [
    ("agy", "agy"),
    ("agy-install", "irm https://antigravity.google/cli/install.ps1 | iex"),
    ("agy-update", "agy update"),
    ("claude-local", "claude"),
    ("freebuff", "freebuff"),
    ("freebuff-install", "npm install -g freebuff"),
    ("freebuff-update", "npm install -g freebuff@latest"),
];
/// How long after the shell starts a named command is typed.
pub const COMMAND_DELAY: Duration = Duration::from_millis(400);
/// What a session with no folder is told before it is closed.
pub const NO_FOLDER: &str = "\r\nThis conversation has no folder.\r\n";
/// What a session over pipes is told first.
pub const SIMPLE_TERMINAL: &str = "(Simple terminal: interactive programs may not work.)\r\n";
/// The terminal's first size.
pub const SIZE: (u16, u16) = (100, 30);
/// The largest side a resize gives ([`crate::pty`]'s).
const MAX_SIDE: f64 = 1000.0;

/// The project's environment: its variables and its actions' commands (Dev server, Tests).
#[derive(Debug, Clone, Default)]
pub struct Environment {
    /// Variables added to the shell's.
    pub env: Vec<(String, String)>,
    /// The commands, in the page's order.
    pub actions: Vec<String>,
}

/// One session, decided.
#[derive(Debug, PartialEq)]
pub struct Plan {
    /// The user's shell.
    pub shell: String,
    /// Its arguments in a pseudo-terminal.
    pub args: Vec<String>,
    /// Its arguments over pipes, when there is no pseudo-terminal (the variables below are then not added).
    pub pipe_args: Vec<String>,
    /// The conversation's folder.
    pub cwd: PathBuf,
    /// Variables beyond kesherd's own.
    pub env: Vec<(String, String)>,
    /// The line typed after [`COMMAND_DELAY`].
    pub command: Option<String>,
}

/// The user's shell and its arguments.
fn shell(machine: &Machine<'_>) -> (String, Vec<String>) {
    if machine.windows() {
        let com = machine.var("ComSpec");
        let file = if com.to_lowercase().contains("powershell") { com } else { "powershell.exe".to_string() };
        return (file, vec!["-NoLogo".to_string()]);
    }
    let file = Some(machine.var("SHELL")).filter(|s| !s.is_empty()).unwrap_or_else(|| "bash".to_string());
    (file, vec!["-l".to_string()])
}

/// Where Antigravity CLI's Windows installer puts `agy`.
pub fn agy_path(machine: &Machine<'_>) -> Option<PathBuf> {
    let local = machine.var("LOCALAPPDATA");
    (machine.windows() && !local.is_empty()).then(|| Path::new(&local).join("agy").join("bin").join("agy.exe"))
}

/// The variables of a command that runs on KesherAI's own model, or of `agy` just installed. `path` is the current
/// `PATH` with the name the system gave it.
pub fn agent_env(run: &str, port: u32, path: Option<(&str, &str)>, machine: &Machine<'_>) -> Vec<(String, String)> {
    let pair = |k: &str, v: &str| (k.to_string(), v.to_string());
    if run.starts_with("agy") {
        let Some(folder) = agy_path(machine).and_then(|exe| exe.parent().map(Path::to_path_buf)) else { return Vec::new() };
        let (key, old) = path.unwrap_or(("PATH", ""));
        return vec![pair(key, &format!("{};{old}", folder.display()))];
    }
    if run != "claude-local" {
        return Vec::new();
    }
    vec![
        pair("ANTHROPIC_BASE_URL", &format!("http://127.0.0.1:{port}")),
        pair("ANTHROPIC_AUTH_TOKEN", "kesher-local"),
        pair("ANTHROPIC_API_KEY", ""),
        pair("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
    ]
}

/// The command of `action:<n>` (one or two digits).
fn action<'a>(run: &str, environment: Option<&'a Environment>) -> Option<&'a str> {
    let n = run.strip_prefix("action:")?;
    if !(1..=2).contains(&n.len()) || !n.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    environment?.actions.get(n.parse::<usize>().ok()?).map(String::as_str).filter(|c| !c.is_empty())
}

/// The port of a `Host` header, else the app's usual one.
fn port_of(host: &str) -> u32 {
    host.rsplit_once(':').map(|(_, p)| p).filter(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit())).and_then(|p| p.parse::<u16>().ok()).map_or(7420, u32::from)
}

/// Decides a session: `folder` is the conversation's, `run` the request's `run`, `host` its `Host` header.
///
/// # Errors
/// [`NO_FOLDER`], to send before closing.
pub fn plan(folder: Option<&Path>, run: Option<&str>, environment: Option<&Environment>, host: &str, machine: &Machine<'_>) -> Result<Plan, &'static str> {
    let cwd = folder.filter(|f| f.is_dir()).ok_or(NO_FOLDER)?;
    let run = run.filter(|r| !r.is_empty());
    let action = run.and_then(|r| action(r, environment));
    let named = run.and_then(|r| AGENT_CLIS.iter().find(|c| c.0 == r).map(|c| c.1));
    let command = action.or(named).map(str::to_string);
    let (shell, args) = shell(machine);
    let pipe_args: &[&str] = if machine.windows() { &["-NoLogo", "-NoExit", "-Command", "-"] } else { &["-i"] };
    let mut env = vec![("TERM".to_string(), "xterm-256color".to_string())];
    let mut add = |more: Vec<(String, String)>| {
        for (key, value) in more {
            match env.iter_mut().find(|e| e.0 == key) {
                Some(e) => e.1 = value,
                None => env.push((key, value)),
            }
        }
    };
    add(environment.map(|e| e.env.clone()).unwrap_or_default());
    if let (Some(run), Some(_), None) = (run, &command, action) {
        let path = ["PATH", "Path"].iter().find_map(|k| (machine.env)(k).map(|v| (*k, v)));
        add(agent_env(run, port_of(host), path.as_ref().map(|(k, v)| (*k, v.as_str())), machine));
    }
    Ok(Plan { shell, args, pipe_args: pipe_args.iter().map(|a| a.to_string()).collect(), cwd: cwd.to_path_buf(), env, command })
}

/// A running terminal: a pseudo-terminal or a shell over pipes.
pub trait Terminal {
    /// Sends typed text.
    fn write(&mut self, data: &str);
    /// Changes the size; a shell over pipes has none.
    fn resize(&mut self, cols: u16, rows: u16);
}

/// One message from the page: `{type:"input",data}` or `{type:"resize",cols,rows}`; anything else is ignored.
pub fn client_message(terminal: &mut dyn Terminal, text: &str) {
    let Some(message) = Value::parse(text) else { return };
    let number = |key: &str| match message.get(key) {
        Some(Value::Num(n)) => n.parse::<f64>().ok().filter(|n| *n != 0.0 && !n.is_nan()),
        _ => None,
    };
    match message.get("type").and_then(Value::as_str) {
        Some("input") => {
            if let Some(data) = message.get("data").and_then(Value::as_str) {
                terminal.write(data);
            }
        }
        Some("resize") => {
            if let (Some(cols), Some(rows)) = (number("cols"), number("rows")) {
                terminal.resize(cols.clamp(10.0, MAX_SIDE) as u16, rows.clamp(4.0, MAX_SIDE) as u16);
            }
        }
        _ => {}
    }
}

/// What a shell over pipes is given for typed text: a return is a new line.
pub fn pipe_input(data: &str) -> String {
    data.replace('\r', "\n")
}

/// What the page is told when the shell ends.
pub fn exited(code: i32) -> String {
    format!("\r\n[exited with code {code}]\r\n")
}

/// `GET /api/agent-clis`: `on_path` says whether a name is on the `PATH` ([`crate::port`]'s `agent-clis`).
pub fn agent_clis(on_path: &dyn Fn(&str) -> bool, machine: &Machine<'_>) -> Value {
    let object = |members: Vec<(&str, Value)>| Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
    let windows = machine.platform == Platform::Windows;
    let agy = on_path("agy") || agy_path(machine).is_some_and(|p| (machine.exists)(&p));
    let found = |name: &str| ("installed", Value::Bool(on_path(name)));
    object(vec![
        ("agy", object(vec![("installed", Value::Bool(agy)), ("canInstall", Value::Bool(windows))])),
        ("claude", object(vec![found("claude")])),
        ("freebuff", object(vec![found("freebuff"), ("canInstall", Value::Bool(on_path("npm")))])),
    ])
}
