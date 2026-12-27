//! The headless engine runs of `POST /v1/runs` (K64, K65): a Godot script, and the Unreal editor with no window for
//! graph commands or a play test, as godot-fast.ts and server/build-extras.ts start them: change them together. A
//! request names a project folder (checked by `guard` before) and nothing that is run: kesherd finds the editor
//! itself and builds the whole command line. The user's approval is the app's, asked before it starts a run.
//!
//! The answer is `{"started": false}` when nothing was started, so the app may do the work itself; with `true` it must
//! not run it again.

use std::path::{Path, PathBuf};

use super::engine_find;
use super::godot::Ran;
use super::headless::{self, Spawn};
use super::unreal_install::{editor_exe, read_project, Engine};
use super::unreal_tools::engine_for;
use kesher_core::guard;
use kesher_core::json::Value;

/// The most of a run's output that is answered, in bytes.
const ANSWERED: usize = 1024 * 1024;

/// What to run.
#[derive(Debug, Clone, PartialEq)]
pub enum Job {
    /// A `.gd` script of a Godot project, run or only checked.
    Godot { project: PathBuf, script: String, check_only: bool },
    /// The Unreal editor, no window: graph commands (`play` false) or a play test.
    Unreal { project: PathBuf, play: bool },
}

fn absolute(body: &Value) -> Result<PathBuf, &'static str> {
    let path = PathBuf::from(body.get("project").and_then(Value::as_str).unwrap_or_default());
    let tidy = path.is_absolute() && !path.components().any(|c| c == std::path::Component::ParentDir);
    tidy.then_some(path).ok_or("project is a full path")
}

/// A `res://….gd` path inside the project, links followed.
fn script_inside(project: &Path, script: &str) -> bool {
    let Some(rel) = script.strip_prefix("res://").filter(|r| r.ends_with(".gd")) else { return false };
    let plain = rel.chars().all(|c| c.is_ascii_alphanumeric() || "_./ -".contains(c));
    plain && rel.split('/').all(|p| !matches!(p, "" | "." | "..")) && guard::derived(project, &project.join(rel))
}

/// Reads a `godot-script` or `unreal-headless` request.
pub fn parse(kind: &str, body: &Value) -> Result<Job, &'static str> {
    let project = absolute(body)?;
    if kind == "godot-script" {
        if !guard::derived(&project, &project.join("project.godot")) {
            return Err("that folder has no project.godot");
        }
        let script = body.get("script").and_then(Value::as_str).unwrap_or_default().to_string();
        if !script_inside(&project, &script) {
            return Err("the script is a res://….gd path inside the project");
        }
        let check_only = body.get("checkOnly") == Some(&Value::Bool(true));
        return Ok(Job::Godot { project, script, check_only });
    }
    if !project.to_string_lossy().to_lowercase().ends_with(".uproject") || !project.is_file() {
        return Err("project is a .uproject file");
    }
    let play = match body.get("mode").and_then(Value::as_str) {
        Some("bridge") => false,
        Some("play") => true,
        _ => return Err("mode is bridge or play"),
    };
    Ok(Job::Unreal { project, play })
}

/// A program and everything it is started with.
#[derive(Debug, PartialEq)]
pub struct Command {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub env: Vec<(&'static str, String)>,
    pub limit_ms: u64,
    pub low_priority: bool,
}

fn strings(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| a.to_string()).collect()
}

/// The script's command with the first editor that is not the .NET one, as the app's tool picks it.
pub fn godot_command(editors: &[super::godot::Editor], project: &Path, script: &str, check_only: bool) -> Option<Command> {
    let program = editors.iter().find(|e| !e.csharp)?.path.clone();
    let project = project.to_string_lossy();
    let mut args = strings(&["--headless", "--path", &project]);
    if check_only {
        args.push("--check-only".to_string());
    }
    args.extend(strings(&["-s", script]));
    Some(Command { program, args, env: Vec::new(), limit_ms: 60_000, low_priority: false })
}

/// The Unreal command for the engine the project asks for. The app has written the request file in the project's
/// `Saved/KesherAI` and reads the response there; a folder or file that leads out of the project is not used.
pub fn unreal_command(engines: &[Engine], project: &Path, play: bool, platform: &str) -> Option<Command> {
    let read = read_project(project).ok()?;
    let engine = engine_for(engines, &read.engine)?;
    let program = editor_exe(Path::new(&engine.path), true, platform);
    let name = if play { "play-test" } else { "bridge" };
    let folder = read.dir.join("Saved").join("KesherAI");
    let (request, response) = (folder.join(format!("{name}-request.json")), folder.join(format!("{name}-response.json")));
    // The editor writes the response: it must not be a link to somewhere else.
    if !program.is_file() || !guard::derived(&read.dir, &request) || response.is_symlink() {
        return None;
    }
    let (request, response) = (request.to_string_lossy().into_owned(), response.to_string_lossy().into_owned());
    let file = read.file.to_string_lossy();
    let mut args = vec![file.into_owned()];
    args.extend(strings(if play {
        &["-ExecCmds=Automation RunTests KesherAI.PlayTest.Request; Quit", "-unattended", "-nop4", "-nosplash", "-NullRHI", "-stdout", "-testexit=Automation Test Queue Empty"]
    } else {
        &["-run=KesherBridge", "-unattended", "-nop4", "-nosplash", "-NullRHI", "-stdout"]
    }));
    let env = if play {
        vec![("KESHER_PLAYTEST_REQUEST", request), ("KESHER_PLAYTEST_RESPONSE", response)]
    } else {
        vec![("KESHER_BRIDGE_REQUEST", request), ("KESHER_BRIDGE_RESPONSE", response)]
    };
    Some(Command { program, args, env, limit_ms: 900_000, low_priority: !play })
}

/// The answer of a run, keeping the last `kept` bytes of its output; `None` for one that was not started.
pub(super) fn answer(ran: Option<Ran>, kept: usize) -> Value {
    let member = |k: &str, v: Value| (k.to_string(), v);
    let Some(ran) = ran else { return Value::Obj(vec![member("started", Value::Bool(false))]) };
    let mut from = ran.out.len().saturating_sub(kept);
    while !ran.out.is_char_boundary(from) {
        from += 1;
    }
    Value::Obj(vec![
        member("started", Value::Bool(true)),
        member("code", Value::number(f64::from(ran.code))),
        member("out", Value::text(&ran.out[from..])),
        member("timedOut", Value::Bool(ran.timed_out)),
    ])
}

/// Runs a job to its end. `app` is the app's data folder.
pub fn run(job: &Job, app: &Path, cancelled: &dyn Fn() -> bool) -> Value {
    let command = match job {
        Job::Godot { project, script, check_only } => godot_command(&engine_find::godot(app), project, script, *check_only),
        Job::Unreal { project, play } => unreal_command(&engine_find::unreal_here(), project, *play, engine_find::platform()),
    };
    let ran = command.filter(|_| !cancelled()).map(|c| {
        headless::run(&Spawn { program: &c.program, args: &c.args, env: &c.env, limit_ms: c.limit_ms, low_priority: c.low_priority }, cancelled)
    });
    answer(ran, ANSWERED)
}
