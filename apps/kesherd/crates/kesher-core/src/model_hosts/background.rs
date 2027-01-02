//! Background commands of hosted chats (`background-commands.ts`): `run_command` with `background: true` starts the
//! command and returns its id; `command_output`, `command_stop` and `commands` look after it; when it ends the chat can
//! be given a new turn ([`take_wake`]). The same limits as the app's. The output is in the app's `background/<id>.log`.
//!
//! The card is the foreground command's: nothing here decides whether a command may start. The commands are this
//! process's: they end with it, and when the chat turns are given back. Less than the app: a foreground command is not
//! moved here at its time limit, and none is stopped for low memory.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};
use crate::agent::command_api::{CommandHost, CommandSpec};
use crate::agent::execute::CallInfo;
use crate::agent::shell_host::ShellHost;
use crate::background_texts::{self as texts, Command, CommandOutput, State, FINISHED_KEPT, OUTPUT_CAP, RUNNING_PER_CHAT, RUNNING_TOTAL};
use crate::json::{Value, Wire};
use crate::port::on_give_back;
use crate::session_host::SessionHost;

use super::tools::{HostedTool, Runners};

#[derive(Clone)]
struct Job {
    data: PathBuf,
    chat: String,
    id: String,
    command: String,
    cwd: String,
    state: State,
    exit: Option<f64>,
    started: f64,
    ended: Option<f64>,
    stop: Arc<AtomicBool>,
    /// It ended by itself and the chat was not told yet.
    wake: bool,
}

impl Job {
    fn text(&self) -> Command<'_> {
        Command { id: &self.id, chat: &self.chat, command: &self.command, state: self.state, exit: self.exit, started_at: self.started, ended_at: self.ended }
    }

    fn of(&self, data: &Path, chat: &str) -> bool {
        self.data == data && self.chat == chat
    }
}

fn jobs() -> MutexGuard<'static, Vec<Job>> {
    static JOBS: OnceLock<Mutex<Vec<Job>>> = OnceLock::new();
    JOBS.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner)
}

fn now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

fn log(data: &Path, id: &str) -> PathBuf {
    data.join("background").join(format!("{id}.log"))
}

/// The logs of a data folder's commands, as the texts read them.
struct Logs<'a>(&'a Path);

impl CommandOutput for Logs<'_> {
    fn read_output(&self, command: &Command<'_>) -> String {
        fs::read(log(self.0, command.id)).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default()
    }
}

/// Appends output; past the cap the older half is dropped.
fn append(file: &Path, written: &mut usize, text: &str) {
    use std::io::Write;
    let Ok(mut out) = fs::OpenOptions::new().append(true).open(file) else { return };
    if out.write_all(text.as_bytes()).is_err() {
        return;
    }
    *written += text.len();
    if *written > OUTPUT_CAP {
        let Ok(all) = fs::read(file) else { return };
        let kept = &all[all.len().saturating_sub(OUTPUT_CAP / 2)..];
        if fs::write(file, kept).is_ok() {
            *written = kept.len();
        }
    }
}

/// Starts a command of a chat in `folder`: its id.
///
/// # Errors
/// A limit is reached, or the output cannot be kept; nothing was started.
pub fn start(data: &Path, chat: &str, folder: &str, command: &str) -> Result<String, String> {
    let mut all = jobs();
    let running = |job: &&Job| job.state == State::Running;
    if all.iter().filter(running).filter(|j| j.of(data, chat)).count() >= RUNNING_PER_CHAT {
        return Err(format!("This chat already has {RUNNING_PER_CHAT} background commands running. Wait for one to end or stop one with command_stop."));
    }
    if all.iter().filter(running).count() >= RUNNING_TOTAL {
        return Err(format!("There are already {RUNNING_TOTAL} background commands running in all chats. Wait for one to end first."));
    }
    let id = SessionHost::random_id();
    let file = log(data, &id);
    fs::create_dir_all(data.join("background")).and_then(|()| fs::write(&file, "")).map_err(|e| format!("Nothing was started: the output cannot be kept ({e})."))?;
    // The first running command of the folder: they are stopped before the turns are given back.
    if !all.iter().any(|j| j.state == State::Running && j.data == data) {
        let leaving = data.to_path_buf();
        on_give_back(data, Box::new(move || stop_all(&leaving)));
    }
    let stop = Arc::new(AtomicBool::new(false));
    all.push(Job { data: data.to_path_buf(), chat: chat.to_string(), id: id.clone(), command: command.to_string(), cwd: folder.to_string(), state: State::Running, exit: None, started: now(), ended: None, stop: stop.clone(), wake: false });
    let spec = CommandSpec { command: command.to_string(), cwd: folder.to_string(), timeout_ms: u64::MAX, env: Vec::new() };
    let started = id.clone();
    std::thread::spawn(move || {
        let mut written = 0;
        // A background command waits as long as it likes: it is not stopped for a question, as the app's is not.
        let mut shell = ShellHost { input_wait: Duration::from_secs(u64::from(u32::MAX)) };
        let done = shell.run(&spec, &stop, &mut |text| append(&file, &mut written, text));
        if done.code.0.is_none() && done.status.starts_with("Could not start") {
            append(&file, &mut written, &done.status);
        }
        if let Some(job) = jobs().iter_mut().find(|j| j.id == started && j.state == State::Running) {
            (job.state, job.exit, job.ended, job.wake) = (State::Exited, done.code.0, Some(now()), true);
        }
    });
    Ok(id)
}

fn end(job: &mut Job, state: State) {
    job.stop.store(true, Ordering::Relaxed);
    (job.state, job.ended, job.wake) = (state, Some(now()), false);
}

/// Stops one running command of a chat; `false` when none of that id runs.
pub fn stop(data: &Path, chat: &str, id: &str) -> bool {
    let mut all = jobs();
    let Some(job) = all.iter_mut().find(|j| j.of(data, chat) && j.id == id && j.state == State::Running) else { return false };
    end(job, State::Stopped);
    true
}

/// Stops every running command of a data folder.
pub fn stop_all(data: &Path) {
    for job in jobs().iter_mut().filter(|j| j.data == data && j.state == State::Running) {
        end(job, State::Ended);
    }
}

/// Whether a command of the chat runs, or ended and the chat was not told yet.
pub fn active(data: &Path, chat: &str) -> (bool, bool) {
    let all = jobs();
    let mine = || all.iter().filter(|j| j.of(data, chat));
    (mine().any(|j| j.state == State::Running), mine().any(|j| j.wake))
}

/// The message that tells the chat of one command that ended; asked once for each.
pub fn take_wake(data: &Path, chat: &str) -> Option<String> {
    let job = {
        let mut all = jobs();
        let job = all.iter_mut().find(|j| j.of(data, chat) && j.wake)?;
        job.wake = false;
        job.clone()
    };
    let text = texts::wake_text(&job.text(), &Logs(data));
    trim(data, chat);
    Some(text)
}

/// Drops the oldest finished commands (and their logs) beyond the app's number.
fn trim(data: &Path, chat: &str) {
    let mut all = jobs();
    let mut done: Vec<(f64, String)> = all.iter().filter(|j| j.of(data, chat) && j.state != State::Running && !j.wake).map(|j| (j.started, j.id.clone())).collect();
    done.sort_by(|a, b| b.0.total_cmp(&a.0));
    for (_, id) in done.into_iter().skip(FINISHED_KEPT) {
        let _ = fs::remove_file(log(data, &id));
        all.retain(|j| j.id != id);
    }
}

/// The chat's commands as the app's `GET /commands` gives them, newest first.
pub fn list(data: &Path, chat: &str) -> Vec<Value> {
    let all = jobs();
    let mut mine: Vec<&Job> = all.iter().filter(|j| j.of(data, chat)).collect();
    mine.sort_by(|a, b| b.started.total_cmp(&a.started));
    mine.into_iter()
        .map(|j| {
            let state = match j.state {
                State::Running => "running",
                State::Exited => "exited",
                State::Stopped => "stopped",
                State::Ended => "ended",
            };
            let file = log(data, &j.id).display().to_string();
            let mut members = vec![("id", Value::text(&j.id)), ("convId", Value::text(&j.chat)), ("command", Value::text(&j.command)), ("cwd", Value::text(&j.cwd)), ("state", Value::text(state)), ("startedAt", Value::number(j.started)), ("file", Value::Str(file))];
            members.extend(j.exit.map(|code| ("exit", Value::number(code))));
            members.extend(j.ended.map(|at| ("endedAt", Value::number(at))));
            Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
        })
        .collect()
}

/// The last lines of a command's output; `None` when the chat has no command of that id.
pub fn output(data: &Path, chat: &str, id: &str, lines: f64) -> Option<String> {
    jobs().iter().find(|j| j.of(data, chat) && j.id == id)?;
    let text = fs::read(log(data, id)).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
    Some(texts::tail_lines(&text, lines, None).join("\n"))
}

const OUTPUT_SPEC: &str = r#"{"type":"object","properties":{"id":{"type":"string","description":"The command's id."},"tail_lines":{"type":"integer","description":"How many last lines (1 to 200, default 30)."},"grep":{"type":"string","description":"Only lines that contain this text (case-insensitive)."}},"required":["id"]}"#;
const STOP_SPEC: &str = r#"{"type":"object","properties":{"id":{"type":"string","description":"The command's id."}},"required":["id"]}"#;
const LIST_SPEC: &str = r#"{"type":"object","properties":{}}"#;
const LOOKS: [(&str, &str, &str); 3] = [
    ("command_output", "Read the end of a background command's output (run_command with background:true) without dumping everything: the last tail_lines lines (default 30, max 200), or only the lines that contain grep.", OUTPUT_SPEC),
    ("command_stop", "Stop a background command and its child processes.", STOP_SPEC),
    ("commands", "List this chat's background commands, running and finished, with their ids.", LIST_SPEC),
];

/// `run_command` of one run with its background form, and the three tools of the background commands.
struct Background {
    /// The foreground command.
    inner: Box<dyn HostedTool>,
    data: PathBuf,
    chat: String,
    folder: String,
}

impl Background {
    fn starts(call: &ToolCall) -> bool {
        call.name == "run_command" && call.arguments.get("background") == Some(&Value::Bool(true))
    }

    fn look(&self, call: &ToolCall) -> Result<String, String> {
        let mine: Vec<Job> = jobs().iter().filter(|j| j.of(&self.data, &self.chat)).cloned().collect();
        let commands: Vec<Command<'_>> = mine.iter().map(Job::text).collect();
        let id = call.arguments.get("id").and_then(Value::as_str).unwrap_or_default();
        match call.name.as_str() {
            "commands" => Ok(texts::list_text(&commands, &self.chat, now())),
            "command_output" => texts::output_text(&commands, &self.chat, &call.arguments, now(), &Logs(&self.data)),
            _ if stop(&self.data, &self.chat, id) => Ok(format!("Stopped {id}.")),
            _ if mine.iter().any(|j| j.id == id) => Ok(format!("{id} is not running.")),
            _ => Err(format!("No background command \"{id}\" in this chat. Use commands to list them.")),
        }
    }
}

fn output_of(text: String) -> Result<ToolOutput, String> {
    ToolOutput::from_value(&Value::Obj(vec![("output".to_string(), Value::Str(text))])).ok_or_else(|| "no output".to_string())
}

impl ToolRunner for Background {
    fn specs(&self) -> Vec<ToolSpec> {
        let mut specs = self.inner.specs();
        specs.extend(LOOKS.iter().map(|(name, description, schema)| ToolSpec { name: (*name).to_string(), description: (*description).to_string(), input_schema: Value::parse(schema).unwrap_or(Value::Null), defer_loading: None }));
        specs
    }

    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        if LOOKS.iter().any(|(name, ..)| *name == call.name) {
            return output_of(self.look(call)?);
        }
        if !Background::starts(call) {
            return self.inner.run(call, stop);
        }
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped.".to_string());
        }
        let command = call.arguments.get("command").and_then(Value::as_str).filter(|c| !c.trim().is_empty()).ok_or("command is required")?;
        let id = start(&self.data, &self.chat, &self.folder, command)?;
        let file = log(&self.data, &id).display().to_string();
        output_of(format!("Started in the background (id {id}). Output file: {file}\nKeep working; the chat gets a new turn when it ends. Read the output with command_output (tail_lines, grep), stop it with command_stop."))
    }
}

impl HostedTool for Background {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        if LOOKS.iter().any(|(name, ..)| *name == call.name) {
            return Some(CallInfo { risk: "read".to_string(), ..CallInfo::default() });
        }
        self.inner.info(call)
    }

    fn receipt(&mut self) -> Option<Vec<(String, Value)>> {
        self.inner.receipt()
    }
}

/// The runners of `make`, with background commands wherever one of them runs commands. `data` is the app data folder.
pub fn with_background(make: Box<Runners>, data: &Path) -> Box<Runners> {
    let data = data.to_path_buf();
    Box::new(move |chat, folder| {
        let runners = make(chat, folder);
        let Some(folder) = folder else { return runners };
        runners
            .into_iter()
            .map(|inner| match inner.specs().iter().any(|s| s.name == "run_command") {
                true => Box::new(Background { inner, data: data.clone(), chat: chat.to_string(), folder: folder.to_string() }) as Box<dyn HostedTool>,
                false => inner,
            })
            .collect()
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn until(what: &dyn Fn() -> bool) {
        let end = std::time::Instant::now() + Duration::from_secs(20);
        while !what() {
            assert!(std::time::Instant::now() < end);
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn a_background_command_ends_wakes_once_and_can_be_stopped() {
        let data = std::env::temp_dir().join(format!("kesher-bg-{}", std::process::id()));
        let folder = std::env::temp_dir().display().to_string();
        let first = start(&data, "c", &folder, "echo made-up-line; exit 3").unwrap();
        until(&|| active(&data, "c") == (false, true));
        assert_eq!(output(&data, "c", &first, 30.0).as_deref(), Some("made-up-line"));
        assert_eq!(output(&data, "other", &first, 30.0), None, "another chat's command");
        let wake = take_wake(&data, "c").unwrap();
        assert!(wake.contains("(exit 3,") && wake.contains("made-up-line"), "{wake}");
        assert_eq!(take_wake(&data, "c"), None);
        let long: Vec<String> = (0..RUNNING_PER_CHAT).map(|_| start(&data, "c", &folder, "sleep 60").unwrap()).collect();
        assert!(start(&data, "c", &folder, "sleep 60").unwrap_err().contains("already has"));
        assert!(!stop(&data, "other", &long[0]));
        assert!(stop(&data, "c", &long[0]) && !stop(&data, "c", &long[0]));
        stop_all(&data);
        assert_eq!(active(&data, "c"), (false, false), "a stopped command wakes nobody");
        let _ = fs::remove_dir_all(&data);
    }
}
