//! One run of a queued task from its claim to its end (K104), as `TaskInbox.runCodexTask` and `finish` of
//! packages/core/src/inbox-runner.ts: change them together. Whether Codex may start at all (on, signed in with ChatGPT,
//! not paused, under its limits) is decided by the caller before [`run`]. It joins the store ([`QueueFile`]), the program
//! ([`ProcessRunner`]) and the decisions already here; everything not ported is asked of the [`Host`], so there is no
//! second copy of it: the work folder, git, the check commands and which of them may run, the run guard and the user's
//! Stop, the report's holds, the reviewer. What follows an end (result file, board, design tasks, hand-off, retry,
//! notification, the work folder's return) is the caller's, from [`Ended`].
//!
//! Only the Codex executor is here, only for a first or later start of an ordinary task in a repository with no rebuilt
//! files and no changed-files lint. Nothing in the service calls it: the app runs every task.
//!
//! One writer at a time: each change is made to the task as it is in the file then, under its lock, and only while the
//! task is still this run's (`running` on the same executor with the same start). Otherwise the program is stopped and
//! nothing more is written, committed or pushed.

use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

use super::api::{ProcessRunner, RunEvent, RunSpec};
use super::outcome::{classify_failure, is_scratch_file, Check as FailureCheck, FailureInput, Step as FailureStep};
use super::policy::{changes_version, check_paths, is_research_report, redact_report, scan_diff};
use super::queue_file::QueueFile;
use super::sensitivity::{codex_may_take, is_security_file, Sensitivity, Task};
use crate::json::Value;
use crate::leak_guard::{read_leaks, Context};

/// `USER_STOP` of inbox-runner.ts.
pub const USER_STOP: &str = "Stopped by you.";
/// The task states a run may start from (`RUNNABLE`).
const RUNNABLE: [&str; 4] = ["waiting", "failed", "partial", "deferred-quota"];
/// What a start clears from the run before it.
const OF_THE_LAST_RUN: [&str; 11] = ["endedAt", "note", "summary", "headSha", "diff", "modelFallback", "retryAt", "plan", "decisions", "watchLog", "review"];

/// The work folder of a run.
pub struct Work {
    /// The folder.
    pub path: String,
    /// The repository the branch is pushed from.
    pub repo: String,
    /// Its branch.
    pub branch: String,
    /// The commit the diff is taken against.
    pub base_sha: String,
}

/// Why a run is stopped before its program ends.
pub struct Stop {
    /// The task's note.
    pub why: String,
    /// It made no progress (`stuck-stop.ts`): the caller counts it and may put the task back in the queue.
    pub stuck: bool,
}

/// How a program that failed by itself is to be taken (`limited`, a short refusal, a server cut, sign-in, or a plain
/// failure: the executor's own reading of its words).
pub struct Failed {
    /// The task's note.
    pub why: String,
    /// The task waits and goes again instead of failing.
    pub deferred: bool,
    /// The plan's usage limit was reached.
    pub limited: bool,
}

/// The check commands for the changed files, as the app's `checkParts` splits them.
#[derive(Default)]
pub struct Checks {
    /// Allowed commands, each an argument list.
    pub run: Vec<Vec<String>>,
    /// Commands not on the allowed list: reported, never run.
    pub refused: Vec<String>,
    /// Sentences that describe a check.
    pub prose: Vec<String>,
}

/// One step of the program.
#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    /// `shell`, `edit`, `mcp:<server>.<tool>` or `web_search`.
    pub tool: String,
    /// Its arguments.
    pub args: Value,
}

/// What the run asks of the app.
pub trait Host {
    /// The repository rebuilds committed files or lints changed ones before its checks (`generateCommand`,
    /// `lintCommand`): not done here, so such a task is not started.
    fn repo_checks(&mut self) -> bool;
    /// The clock, in milliseconds.
    fn now(&mut self) -> f64;
    /// The prompt for work on this branch (`agentPrompt`).
    fn prompt(&mut self, branch: &str) -> String;
    /// Fetches and makes the work folder.
    fn work_folder(&mut self) -> Result<Work, String>;
    /// Git in a folder (the work folder, or the repository for the push): the exit code and output.
    fn git(&mut self, cwd: &str, args: &[&str]) -> (i32, String);
    /// Runs one check command in the work folder.
    fn check(&mut self, cwd: &str, argv: &[String]) -> (i32, String);
    /// Which commands to check these changed files with.
    fn checks_for(&mut self, files: &[String]) -> Checks;
    /// A step, for the run guard (which may answer it through [`Host::stop`]).
    fn step(&mut self, step: &Step);
    /// Asked while the program runs: the run guard or the user's Stop.
    fn stop(&mut self) -> Option<Stop>;
    /// What a program that failed by itself means: its error, what it printed as errors, its exit code.
    fn failure(&mut self, error: Option<&str>, stderr: &str, code: Option<i32>) -> Failed;
    /// `ownerHold`: the report says the task needs the owner.
    fn owner_hold(&mut self, summary: &str, no_changes: bool) -> Option<String>;
    /// `saysAlreadyBuilt`.
    fn already_built(&mut self, summary: &str) -> bool;
    /// The second model's reasons to reject a finished diff.
    fn review(&mut self, diff: &str) -> Option<String>;
    /// The note on temporary items left behind.
    fn leftovers(&mut self) -> Option<String>;
    /// The program started.
    fn started(&mut self);
    /// The task as the run has just written it.
    fn changed(&mut self, task: &Value);
    /// The words the app shows for a failure code (`FAILURE_HINTS`).
    fn failure_hint(&mut self, code: &str) -> Value;
}

/// What to run, as the app decided it.
pub struct Plan {
    /// The task.
    pub id: String,
    /// Its `startedAt` when the start was decided.
    pub decided_started_at: Option<f64>,
    /// The branch the work folder is asked for.
    pub branch: String,
    /// The `codex` program.
    pub program: String,
    /// What goes before Codex's own arguments.
    pub pre: Vec<String>,
    /// The model, or empty for Codex's own.
    pub model: String,
    /// `low`, `medium`, `high`, or empty.
    pub effort: String,
    /// The file Codex writes its last message to: a new one for this run, outside the work folder; removed once read.
    pub last_file: String,
    /// The program's environment; API keys are taken out again here.
    pub env: Vec<(String, String)>,
    /// Whether Codex may take heavy tasks.
    pub take_heavy: bool,
    /// The task's file cap (`fileCap`).
    pub file_cap: usize,
    /// Whether unfinished work may be handed to another executor.
    pub handoff: bool,
    /// This computer's user name and home folder, for the privacy scan.
    pub username: Option<String>,
    /// The home folder.
    pub home: Option<String>,
    /// The user's "never send" list.
    pub never_send: Vec<String>,
    /// git's `-c` arguments of the commit's author.
    pub author: Vec<String>,
}

/// How a run ended.
#[derive(Debug, Default)]
pub struct Ended {
    /// The task's status.
    pub status: String,
    /// The work folder.
    pub worktree: String,
    /// Changed files.
    pub files: usize,
    /// A branch was pushed.
    pub pushed: bool,
    /// Nothing may be committed: the folder holds the only copy.
    pub blocked: bool,
    /// The end of the checks' output, for the result file.
    pub tail: String,
    /// A file the program read holds a secret: the task goes to Claude.
    pub privacy: bool,
    /// The run was stopped for no progress.
    pub stuck: bool,
}

/// What became of a start.
#[derive(Debug)]
pub enum Outcome {
    /// Nothing was started or written.
    NotStarted(&'static str),
    /// The task stopped being this run's: the program was stopped and nothing more written.
    TakenOver,
    /// It ran to an end that is in the queue file.
    Ended(Ended),
}

/// `codexArgs`: never ask, write only in the work folder, the prompt on stdin.
pub fn codex_args(cwd: &str, last_file: &str, model: &str, effort: &str) -> Vec<String> {
    let mut args: Vec<String> = ["-a", "never", "exec", "--json", "-C", cwd, "--sandbox", "workspace-write", "--skip-git-repo-check"].map(String::from).to_vec();
    if !effort.is_empty() {
        args.extend(["-c".to_string(), format!("model_reasoning_effort={effort}")]);
    }
    args.extend(["-o".to_string(), last_file.to_string()]);
    if !model.trim().is_empty() {
        args.extend(["-m".to_string(), model.trim().to_string()]);
    }
    args.push("-".to_string());
    args
}

/// Whether `codexEnv` takes this variable out.
fn is_api_variable(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    n.ends_with("_API_KEY") || n == "OPENAI_BASE_URL" || ["OPENAI_ORG", "OPENAI_PROJECT", "AZURE_OPENAI"].iter().any(|p| n.starts_with(p))
}

/// What one line of `codex exec --json` says (`parseCodexLine`, what a run uses of it).
#[derive(Debug, PartialEq)]
enum Said {
    Turn(bool, Option<String>),
    Error(String),
    Text(String),
    Output(String),
    Step(Option<String>, Step),
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// An error's words, wherever Codex put them.
fn message_of(v: Option<&Value>) -> Option<String> {
    let v = v?;
    v.as_str().or_else(|| str_of(v, "message")).filter(|m| !m.is_empty()).map(str::to_string)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn parse_line(line: &str) -> Vec<Said> {
    let Some(j) = Value::parse(line) else { return Vec::new() };
    let Some(kind) = str_of(&j, "type") else { return Vec::new() };
    let or = |m: Option<String>, d: &str| m.unwrap_or_else(|| d.to_string());
    match kind {
        "turn.completed" => return vec![Said::Turn(true, None)],
        "turn.failed" => return vec![Said::Turn(false, Some(or(message_of(j.get("error")), "The turn failed.")))],
        "error" => return vec![Said::Error(or(message_of(j.get("message").or_else(|| j.get("error"))), "Codex reported an error."))],
        "item.started" | "item.updated" | "item.completed" => {}
        _ => return Vec::new(),
    }
    let Some(item) = j.get("item") else { return Vec::new() };
    let Some(item_kind) = str_of(item, "type") else { return Vec::new() };
    let mut snake = String::new();
    for c in item_kind.chars() {
        if c.is_ascii_uppercase() && !snake.is_empty() {
            snake.push('_');
        }
        snake.push(c.to_ascii_lowercase());
    }
    let id = str_of(item, "id").map(str::to_string);
    let done = kind == "item.completed";
    let part = |key: &str| item.get(key).cloned().unwrap_or(Value::Null);
    let step = |tool: String, args: Value| vec![Said::Step(id.clone(), Step { tool, args })];
    if snake == "command_execution" {
        let command = match item.get("command") {
            Some(Value::Arr(words)) => Some(words.iter().map(|w| w.as_str().map_or_else(|| w.write(), str::to_string)).collect::<Vec<_>>().join(" ")),
            other => other.and_then(Value::as_str).map(str::to_string),
        };
        let mut out = Vec::new();
        if let Some(command) = command.filter(|c| !c.trim().is_empty()) {
            out = step("shell".into(), object(vec![("command", Value::text(command))]));
        }
        let printed = item.get("aggregated_output").or_else(|| item.get("output")).and_then(Value::as_str);
        if let Some(printed) = printed.filter(|p| done && !p.trim().is_empty()) {
            out.push(Said::Output(printed.to_string()));
        }
        return out;
    }
    if !done {
        return Vec::new();
    }
    match snake.as_str() {
        "file_change" => step("edit".into(), object(vec![("changes", part("changes"))])),
        "mcp_tool_call" => step(format!("mcp:{}.{}", str_of(item, "server").unwrap_or(""), str_of(item, "tool").unwrap_or("")), part("arguments")),
        "web_search" => step("web_search".into(), object(vec![("query", part("query"))])),
        "agent_message" | "assistant_message" => str_of(item, "text").filter(|t| !t.trim().is_empty()).map(|t| Said::Text(t.to_string())).into_iter().collect(),
        "error" => vec![Said::Error(or(message_of(item.get("message")), "Codex reported an error."))],
        _ => Vec::new(),
    }
}

/// The first `n` UTF-16 units of a text, as JavaScript's `slice(0, n)` (a split character is left out).
fn head(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

/// The last `n` UTF-16 units, as `slice(-n)`.
fn tail(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices().rev() {
        units += c.len_utf16();
        if units > n {
            return &s[i + c.len_utf8()..];
        }
    }
    s
}

fn set(task: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = task {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(member) => member.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
}

fn unset(task: &mut Value, key: &str) {
    if let Value::Obj(members) = task {
        members.retain(|(k, _)| k != key);
    }
}

fn list<'a>(task: &'a Value, key: &str) -> &'a [Value] {
    match task.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn texts(task: &Value, key: &str) -> Vec<String> {
    list(task, key).iter().filter_map(Value::as_str).map(str::to_string).collect()
}

fn number(task: &Value, key: &str) -> Option<f64> {
    task.get(key).and_then(Value::as_f64)
}

fn yes(task: &Value, key: &str) -> bool {
    matches!(task.get(key), Some(Value::Bool(true)))
}

/// What `changeSigOf` compares to stamp `updatedAt`.
fn signature(t: &Value) -> [Option<Value>; 5] {
    ["status", "steps", "runBy", "note", "endedAt"].map(|k| t.get(k).cloned())
}

/// What the sensitivity rules read of a task.
fn sensitivity_view(t: &Value) -> Task {
    let text = |k: &str| str_of(t, k).unwrap_or("").to_string();
    let mark = t.get("sensitivity").and_then(|m| match m.get("sensitive") {
        Some(Value::Bool(sensitive)) => Some(Sensitivity { sensitive: *sensitive, reasons: texts(m, "reasons") }),
        _ => None,
    });
    Task {
        kind: text("kind"),
        risk: text("risk"),
        allowed_paths: texts(t, "allowedPaths"),
        title: text("title"),
        goal: text("goal"),
        read_first: text("readFirst"),
        acceptance: text("acceptance"),
        out_of_scope: text("outOfScope"),
        size: text("size"),
        max_files: number(t, "maxFiles"),
        sensitivity: mark,
    }
}

/// `validBranchName` and the `codex/*` part of `pushAllowed`: the one kind of branch this run pushes.
fn pushable(branch: &str) -> bool {
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c);
    branch.len() <= 100
        && !branch.contains("..")
        && !branch.ends_with('.')
        && !branch.ends_with(".lock")
        && branch.strip_prefix("codex/").is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit()) && rest.chars().all(plain))
}

struct Run<'a> {
    queue: &'a QueueFile,
    plan: &'a Plan,
    started_at: f64,
    /// The task as last written.
    task: Value,
}

impl Run<'_> {
    /// Changes the task while it is still this run's; false when it is not (nothing written). The file that cannot be
    /// written is an error.
    fn write(&mut self, host: &mut dyn Host, now: f64, change: impl FnOnce(&mut Value)) -> Result<bool, String> {
        let (started_at, task) = (self.started_at, &mut self.task);
        let written = self.queue.change(&self.plan.id, |t| {
            if str_of(t, "status") != Some("running") || str_of(t, "runBy") != Some("codex") || number(t, "startedAt").unwrap_or(-1.0) != started_at {
                return false;
            }
            let before = signature(t);
            change(t);
            if signature(t) != before {
                set(t, "updatedAt", Value::number(now));
            }
            *task = t.clone();
            true
        })?;
        if written {
            host.changed(&self.task);
        }
        Ok(written)
    }
}

/// What the program did.
#[derive(Default)]
struct Turns {
    completed: bool,
    failed: bool,
    error: Option<String>,
    text: String,
    stderr: String,
    code: Option<i32>,
    why: Option<String>,
    leak: Option<String>,
    stuck: bool,
}

/// Runs the program to its end, counting its steps into the task.
fn follow(run: &mut Run, host: &mut dyn Host, runner: &mut dyn ProcessRunner, spec: &RunSpec) -> Result<Turns, ()> {
    let mut turns = Turns::default();
    let handle = match runner.start(spec) {
        Ok(handle) => handle,
        Err(e) => {
            turns.stderr = e;
            turns.code = Some(-1);
            return Ok(turns);
        }
    };
    host.started();
    let guard = Context { username: run.plan.username.clone(), home: run.plan.home.clone(), never_send: run.plan.never_send.clone(), windows: None };
    let (mut seen, mut pending, mut stopping) = (BTreeSet::new(), String::new(), false);
    loop {
        let events = runner.poll(handle);
        let idle = events.is_empty();
        let (mut ended, mut said) = (false, Vec::new());
        for event in events {
            match event {
                RunEvent::Stdout(text) => pending.push_str(&text),
                RunEvent::Stderr(text) => {
                    turns.stderr.push_str(&text);
                    turns.stderr = tail(&turns.stderr, 4000).to_string();
                }
                RunEvent::Exit(code) => {
                    turns.code = code;
                    ended = true;
                }
            }
        }
        // Whole lines; at the end what is left is one too.
        let cut = if ended { pending.len() } else { pending.rfind('\n').map_or(0, |i| i + 1) };
        for line in pending[..cut].split('\n') {
            said.extend(parse_line(line.strip_suffix('\r').unwrap_or(line)));
        }
        pending.drain(..cut);
        for what in said {
            match what {
                Said::Turn(true, _) => turns.completed = true,
                Said::Turn(false, error) => (turns.failed, turns.error) = (true, error),
                Said::Error(message) => turns.error = Some(message),
                Said::Text(text) => turns.text = text,
                Said::Output(text) => {
                    // What a command printed is what the model read: a secret in it stops the run.
                    if turns.leak.is_none() {
                        turns.leak = read_leaks(&text, &guard);
                        if let Some(leak) = &turns.leak {
                            turns.why.get_or_insert_with(|| format!("Privacy guard: a file Codex read holds {leak}; it goes to Claude."));
                            let now = host.now();
                            let entry = object(vec![("at", Value::number(now)), ("text", Value::text(format!("Privacy: a file Codex read holds {leak}; the run is stopped.")))]);
                            let kept = run.write(host, now, |t| {
                                let mut log = list(t, "watchLog").to_vec();
                                log.push(entry);
                                set(t, "watchLog", Value::Arr(log.split_off(log.len().saturating_sub(30))));
                            });
                            if matches!(kept, Ok(false)) {
                                runner.stop(handle);
                                return Err(());
                            }
                        }
                    }
                }
                Said::Step(id, step) => {
                    if id.is_some_and(|id| !seen.insert(id)) {
                        continue;
                    }
                    host.step(&step);
                    let now = host.now();
                    // A save that fails is made up by the next one, as in the app; a task taken over ends the run.
                    let kept = run.write(host, now, |t| set(t, "steps", Value::number(number(t, "steps").unwrap_or(0.0) + 1.0)));
                    if matches!(kept, Ok(false)) {
                        runner.stop(handle);
                        return Err(());
                    }
                }
            }
        }
        if ended {
            return Ok(turns);
        }
        if let Some(stop) = host.stop() {
            if turns.why.is_none() {
                (turns.why, turns.stuck) = (Some(stop.why), stop.stuck);
            }
        }
        if turns.why.is_some() && !stopping {
            stopping = true;
            runner.stop(handle);
        }
        if idle {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

fn check(name: &str, command: Option<&str>, ok: bool, note: String) -> Value {
    let mut members = vec![("name", Value::text(name))];
    if let Some(command) = command {
        members.push(("command", Value::text(command)));
    }
    members.push(("ok", Value::Bool(ok)));
    members.push(("note", Value::Str(note)));
    object(members)
}

fn first(items: &[String], n: usize) -> String {
    items.iter().take(n).cloned().collect::<Vec<_>>().join(", ")
}

/// Starts the task and follows it to its end. `runner` must pass on only the environment it is given
/// ([`super::runner::SystemRunner::given_environment_only`]).
pub fn run(queue: &QueueFile, host: &mut dyn Host, runner: &mut dyn ProcessRunner, plan: &Plan) -> Result<Outcome, String> {
    let clean = |prompt: &str| scan_diff(&prompt.split('\n').map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n"), plan.username.as_deref(), plan.home.as_deref()).is_empty();
    if host.repo_checks() {
        return Ok(Outcome::NotStarted("the repository has checks only the app runs"));
    }
    if !clean(&host.prompt(&plan.branch)) {
        return Ok(Outcome::NotStarted("the task's text looks sensitive"));
    }
    // The claim (`claim`), with Codex's own rule judged on the task as it is in the file.
    let mut claimed = None;
    let mut refused = "the task changed before its start";
    let now = host.now();
    queue.change(&plan.id, |t| {
        let startable = str_of(t, "runBy") == Some("codex")
            && str_of(t, "status").is_some_and(|s| RUNNABLE.contains(&s))
            && number(t, "startedAt") == plan.decided_started_at
            && !yes(t, "unqueued")
            && t.get("cutOff").is_none();
        if !startable {
            return false;
        }
        if codex_may_take(&sensitivity_view(t), plan.take_heavy).is_err() {
            refused = "Codex may not take this task";
            return false;
        }
        let before = signature(t);
        set(t, "status", Value::text("running"));
        set(t, "note", Value::text("Starting…"));
        if signature(t) != before {
            set(t, "updatedAt", Value::number(now));
        }
        claimed = Some(t.clone());
        true
    })?;
    let Some(task) = claimed else { return Ok(Outcome::NotStarted(refused)) };
    host.changed(&task);
    let mut run = Run { queue, plan, started_at: number(&task, "startedAt").unwrap_or(-1.0), task };

    let work = match host.work_folder() {
        Ok(work) => work,
        Err(e) => {
            let now = host.now();
            let kept = run.write(host, now, |t| {
                set(t, "status", Value::text("failed"));
                set(t, "endedAt", Value::number(now));
                set(t, "note", Value::Str(format!("Could not make the work folder: {}", head(&e, 200))));
            })?;
            return Ok(if kept { Outcome::Ended(Ended { status: "failed".into(), ..Ended::default() }) } else { Outcome::TakenOver });
        }
    };
    let prompt = host.prompt(&work.branch);
    let attempt_at = host.now();
    let model_used = format!("Codex{} · {}", if plan.model.is_empty() { String::new() } else { format!(" · {}", plan.model) }, plan.effort);
    let kept = run.write(host, attempt_at, |t| {
        set(t, "baseSha", Value::text(&work.base_sha));
        set(t, "status", Value::text("running"));
        set(t, "branch", Value::text(&work.branch));
        set(t, "startedAt", Value::number(attempt_at));
        set(t, "steps", Value::number(0.0));
        for key in ["checks", "files"] {
            set(t, key, Value::Arr(Vec::new()));
        }
        for key in ["pushed", "resultWritten"] {
            set(t, key, Value::Bool(false));
        }
        set(t, "modelUsed", Value::Str(model_used));
        set(t, "mayTrain", Value::Bool(true));
        for key in OF_THE_LAST_RUN {
            unset(t, key);
        }
    })?;
    if !kept {
        return Ok(Outcome::TakenOver);
    }
    run.started_at = attempt_at;

    let turns = if !clean(&prompt) {
        Turns { stderr: "the prompt for this branch looks sensitive, so it was not sent".into(), code: Some(-1), ..Turns::default() }
    } else if let Some(stop) = host.stop() {
        Turns { why: Some(stop.why), stuck: stop.stuck, ..Turns::default() }
    } else {
        let spec = RunSpec {
            program: plan.program.clone(),
            args: plan.pre.iter().cloned().chain(codex_args(&work.path, &plan.last_file, &plan.model, &plan.effort)).collect(),
            cwd: work.path.clone(),
            env: plan.env.iter().filter(|(k, _)| !is_api_variable(k)).cloned().collect(),
            stdin: Some(prompt),
        };
        match follow(&mut run, host, runner, &spec) {
            Ok(turns) => turns,
            Err(()) => return Ok(Outcome::TakenOver),
        }
    };
    finish(run, host, &work, turns)
}

/// The end of a run: KesherAI's own checks, commit, push of that one branch and the task's final state.
fn finish(mut run: Run, host: &mut dyn Host, work: &Work, turns: Turns) -> Result<Outcome, String> {
    let plan = run.plan;
    let last = std::fs::read_to_string(&plan.last_file).unwrap_or_default();
    let _ = std::fs::remove_file(&plan.last_file);
    let said = if last.trim().is_empty() { &turns.text } else { last.trim() };
    let summary = tail(tail(said, 4000).trim(), 2000).to_string();
    let ok = turns.completed && !turns.failed && turns.why.is_none();
    let (mut why, mut forced, mut limited) = (turns.why.clone().unwrap_or_default(), None, false);
    if !ok && turns.why.is_none() {
        let failed = host.failure(turns.error.as_deref(), turns.stderr.trim(), turns.code);
        why = failed.why;
        limited = failed.limited;
        forced = failed.deferred.then_some("deferred-quota");
    }
    let privacy = turns.leak.is_some() && why.starts_with("Privacy guard:");

    let dir = work.path.as_str();
    let base = work.base_sha.as_str();
    let task = run.task.clone();
    let allowed = texts(&task, "allowedPaths");
    let forbidden = texts(&task, "forbiddenPaths");
    let lines = |out: String| out.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l).to_string()).filter(|l| !l.is_empty()).collect::<Vec<_>>();
    let mut checks = Vec::new();
    host.git(dir, &["add", "-A"]);
    // A research report is redacted, not blocked, for this computer's paths and user name.
    let mut redacted = Vec::new();
    for rel in lines(host.git(dir, &["diff", "--cached", "--name-only", base]).1) {
        let rel = rel.trim().to_string();
        if !is_research_report(&rel) {
            continue;
        }
        let file = Path::new(dir).join(&rel);
        // A link is left as it is: writing through it would leave the work folder.
        if !std::fs::symlink_metadata(&file).is_ok_and(|m| m.is_file()) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&file) else { continue };
        let (clean, count) = redact_report(&text, plan.username.as_deref(), plan.home.as_deref());
        if count > 0 {
            std::fs::write(&file, clean).map_err(|e| e.to_string())?;
            redacted.push(rel);
        }
    }
    if !redacted.is_empty() {
        host.git(dir, &["add", "-A"]);
        checks.push(check("report redaction", None, true, format!("personal paths and the user name replaced with ~ and <user> in {}", first(&redacted, 5))));
    }
    // Scratch output outside the allowed paths is dropped.
    let own_cap = number(&task, "maxFiles").map_or(usize::MAX, |n| n as usize);
    let scratch: Vec<String> = lines(host.git(dir, &["diff", "--cached", "--name-only", "--diff-filter=A", base]).1)
        .into_iter()
        .filter(|f| is_scratch_file(f) && !check_paths(std::slice::from_ref(f), &allowed, &forbidden, own_cap).0.is_empty())
        .collect();
    if !scratch.is_empty() {
        let mut args = vec!["rm", "--cached", "-q", "-f", "--"];
        args.extend(scratch.iter().map(String::as_str));
        host.git(dir, &args);
        for f in &scratch {
            let _ = std::fs::remove_file(Path::new(dir).join(f));
        }
        checks.push(check("scratch files", None, true, format!("left out of the commit: {}", first(&scratch, 5))));
    }
    let numstat = lines(host.git(dir, &["diff", "--cached", "--numstat", base]).1);
    let files: Vec<(String, f64, f64)> = numstat
        .iter()
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            let mut parts = l.split('\t');
            let (a, r) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
            (parts.collect::<Vec<_>>().join("\t"), a.parse().unwrap_or(0.0), r.parse().unwrap_or(0.0))
        })
        .collect();
    let paths: Vec<String> = files.iter().map(|f| f.0.clone()).collect();
    let file_list = Value::Arr(files.iter().take(200).map(|(p, a, r)| object(vec![("path", Value::text(p)), ("added", Value::number(*a)), ("removed", Value::number(*r))])).collect());
    let diff = host.git(dir, &["diff", "--cached", base]).1;
    let (outside, too_many) = check_paths(&paths, &allowed, &forbidden, plan.file_cap);
    checks.push(check(
        "paths",
        None,
        outside.is_empty() && !too_many,
        if !outside.is_empty() {
            format!("outside the allowed paths: {}", first(&outside, 5))
        } else if too_many {
            format!("{} files, more than {}", files.len(), plan.file_cap)
        } else {
            format!("{} files inside the allowed paths", files.len())
        },
    ));
    let found = scan_diff(&diff, plan.username.as_deref(), plan.home.as_deref());
    let found_list: Vec<String> = found.iter().map(|f| format!("{} in {}", f.kind, f.file)).collect();
    checks.push(check("secrets and privacy", None, found.is_empty(), if found.is_empty() { "nothing found".into() } else { first(&found_list, 5) }));
    // Codex may train (`mayTrain`), so it must not change security files: checked on the real files.
    let touched: Vec<String> = paths.iter().filter(|p| is_security_file(p)).cloned().collect();
    if !touched.is_empty() {
        let who = if yes(&task, "byItself") { "a run that started without a Run tap" } else { "a third-party model" };
        checks.push(check("security files", None, false, format!("{who} changed security files: {}", first(&touched, 5))));
    }
    let version = changes_version(&diff);
    if version {
        checks.push(check("version fields", None, false, "a package.json version changed (releases are the lead's)".into()));
    }
    let blocked = !outside.is_empty() || too_many || !found.is_empty() || version || !touched.is_empty();
    let mut out_tail = String::new();
    if !files.is_empty() && !blocked {
        let commands = host.checks_for(&paths);
        for refused in &commands.refused {
            checks.push(check("check", Some(refused), false, "not on the allowed command list, so KesherAI did not run it".into()));
        }
        for prose in &commands.prose {
            checks.push(check("check (described)", Some(prose), true, "a description, not a command: left to the agent's report and the review".into()));
        }
        for argv in commands.run.iter().take(6) {
            let (code, out) = host.check(dir, argv);
            let mut last: Vec<&str> = out.trim().split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).rev().take(3).collect();
            last.reverse();
            let last = head(&last.join(" "), 200).to_string();
            out_tail.push_str(&format!("$ {}\n{}\n", argv.join(" "), tail(&out, 1500)));
            let note = if !last.is_empty() { last } else if code == 0 { "ok".into() } else { format!("exit {code}") };
            checks.push(check(&argv.iter().take(3).cloned().collect::<Vec<_>>().join(" "), Some(&argv.join(" ")), code == 0, note));
        }
    }
    if let Some(note) = host.leftovers() {
        checks.push(check("leftovers", None, true, note));
    }
    let all_ok = checks.iter().all(|c| yes(c, "ok"));
    let user_stop = why.starts_with(USER_STOP);
    let held = if forced.is_some() || user_stop { None } else { host.owner_hold(&summary, files.is_empty()) };
    let mut status = if blocked {
        "failed"
    } else if let Some(held) = &held {
        why = held.clone();
        if files.is_empty() { "failed" } else { "partial" }
    } else if files.is_empty() && forced.is_none() && why.is_empty() && host.already_built(&summary) {
        why = "Already built: the agent found the work in place and changed nothing.".into();
        "done"
    } else if files.is_empty() {
        forced.unwrap_or("failed")
    } else {
        forced.unwrap_or(if ok && all_ok { "done" } else { "partial" })
    };
    let mut review = None;
    if !files.is_empty() && !blocked && (status == "done" || status == "partial") {
        if let Some(reasons) = host.review(&diff) {
            if status == "done" {
                status = "partial";
            }
            review = Some(reasons.clone());
            why = format!("{}Reviewer: {}.", if why.is_empty() { String::new() } else { format!("{why} ") }, if reasons.is_empty() { "the change does not fit the task" } else { &reasons });
        }
    }
    // Nothing is committed or pushed for a task that is no longer this run's.
    let now = host.now();
    if !run.write(host, now, |_| {})? {
        return Ok(Outcome::TakenOver);
    }
    let mut branch = work.branch.clone();
    let hand_on = plan.handoff && !blocked && held.is_none() && !why.starts_with(USER_STOP) && !privacy;
    if status == "partial" || (status == "deferred-quota" && !files.is_empty()) || (status == "failed" && !files.is_empty() && hand_on) {
        let partial = format!("{branch}-partial");
        if pushable(&partial) && host.git(dir, &["branch", "-m", &partial]).0 == 0 {
            branch = partial;
        }
    }
    let mut note = if blocked {
        let bad: Vec<String> = checks.iter().filter(|c| !yes(c, "ok")).map(|c| str_of(c, "note").unwrap_or("").to_string()).collect();
        format!("{}Not committed or pushed: {}. The work stays on this PC only ({branch}).", if why.is_empty() { String::new() } else { format!("{why} ") }, bad.join("; "))
    } else if !why.is_empty() {
        why.clone()
    } else if files.is_empty() {
        "The agent changed no files.".into()
    } else {
        String::new()
    };
    let (mut head_sha, mut pushed) = (None, false);
    if !files.is_empty() && !blocked {
        let title = str_of(&task, "title").unwrap_or("");
        let prefix = if status == "partial" { "partial: " } else { "" };
        let subject = head(&format!("{prefix}Inbox {}: {title}", plan.id), 120).to_string();
        let results = checks.iter().map(|c| format!("{} {}", str_of(c, "name").unwrap_or(""), if yes(c, "ok") { "ok" } else { "failed" })).collect::<Vec<_>>().join(", ");
        let model = str_of(&task, "modelUsed").map(|m| format!(" ({m})")).unwrap_or_default();
        let mut message = vec![subject, String::new(), format!("From the task inbox ({}), run by Codex{model}; checked by KesherAI: {results}.", str_of(&task, "from").unwrap_or(""))];
        if status != "done" {
            message.push(format!("Status: {status}."));
        }
        message.push(String::new());
        for line in ["Desktop-he", "Phone-he"] {
            message.push(head(&format!("{line}: משימה מתיבת המשימות: {title}"), 200).to_string());
        }
        let message = message.join("\n");
        let mut args: Vec<&str> = plan.author.iter().map(String::as_str).collect();
        args.extend(["commit", "--quiet", "--no-verify", "-m", &message]);
        if host.git(dir, &args).0 == 0 {
            head_sha = Some(head(host.git(dir, &["rev-parse", "HEAD"]).1.trim(), 40).to_string());
            let refused = if pushable(&branch) {
                let spec = format!("refs/heads/{branch}:refs/heads/{branch}");
                let (code, out) = host.git(&work.repo, &["push", "--no-verify", "origin", &spec]);
                (code != 0).then(|| format!("git push failed: {}", head(&out, 300)))
            } else {
                Some(format!("KesherAI may push only agy/*, ocgo/*, gcli/*, claude/*, codex/* and gem/* branches and kesher-inbox; refused: {}", head(&branch, 80)))
            };
            match refused {
                None => pushed = true,
                Some(e) => note = format!("{}{}", if note.is_empty() { String::new() } else { format!("{note} ") }, head(&e, 200)),
            }
        }
    }
    let ended_at = host.now();
    let stuck = turns.stuck && (status == "failed" || status == "partial");
    let user_stop = why.starts_with(USER_STOP);
    // The task as it ends, for the failure's code; the app's words for it are asked before the write.
    let end = |t: &mut Value| {
        set(t, "files", file_list.clone());
        set(t, "diff", Value::text(head(&diff, 60_000)));
        set(t, "checks", Value::Arr(checks.clone()));
        if summary.is_empty() {
            unset(t, "summary");
        } else {
            set(t, "summary", Value::text(&summary));
        }
        if let Some(reasons) = &review {
            set(t, "review", object(vec![("verdict", Value::text("reject")), ("reasons", Value::Arr(vec![Value::text(reasons)]))]));
        }
        set(t, "branch", Value::text(&branch));
        if note.is_empty() {
            unset(t, "note");
        } else {
            set(t, "note", Value::text(&note));
        }
        if let Some(sha) = &head_sha {
            set(t, "headSha", Value::text(sha));
        }
        set(t, "pushed", Value::Bool(pushed));
        set(t, "status", Value::text(status));
        set(t, "endedAt", Value::number(ended_at));
        let took = (ended_at - number(t, "startedAt").unwrap_or(ended_at)).max(0.0);
        let mut runs = list(t, "codingRuns").to_vec();
        runs.push(object(vec![("agent", Value::text("codex")), ("at", Value::number(ended_at)), ("ms", Value::number(took)), ("status", Value::text(status)), ("limited", Value::Bool(limited)), ("stopped", Value::Bool(user_stop || blocked || stuck))]));
        set(t, "codingRuns", Value::Arr(runs.split_off(runs.len().saturating_sub(20))));
        if ["done", "partial", "failed"].contains(&status) {
            let mut chain = list(t, "chain").to_vec();
            chain.push(object(vec![("by", Value::text("codex")), ("status", Value::text(status)), ("files", Value::number(files.len() as f64)), ("at", Value::number(ended_at))]));
            set(t, "chain", Value::Arr(chain.split_off(chain.len().saturating_sub(8))));
        }
        unset(t, "handoff");
        unset(t, "pending");
    };
    let mut ended = run.task.clone();
    end(&mut ended);
    let failure = stamp_failure(&ended, status, ended_at, host);
    let kept = run.write(host, ended_at, |t| {
        end(t);
        match failure {
            Some(Some(failure)) => set(t, "failure", failure),
            Some(None) => unset(t, "failure"),
            None => {}
        }
    })?;
    if !kept {
        return Ok(Outcome::TakenOver);
    }
    Ok(Outcome::Ended(Ended { status: status.to_string(), worktree: work.path.clone(), files: files.len(), pushed, blocked, tail: out_tail, privacy, stuck }))
}

/// `stampFailure`: the task's new `failure` (`Some(None)`: taken off), or `None` to leave it as it is.
fn stamp_failure(t: &Value, status: &str, at: f64, host: &mut dyn Host) -> Option<Option<Value>> {
    if status == "done" {
        return Some(None);
    }
    let stamped = t.get("failure").and_then(|f| f.get("at")).and_then(Value::as_f64);
    if stamped.is_some_and(|f| f >= number(t, "startedAt").unwrap_or(0.0)) {
        return None;
    }
    let text = |v: &Value, k: &str| str_of(v, k).unwrap_or("").to_string();
    let input = FailureInput {
        status: status.to_string(),
        note: text(t, "note"),
        steps: list(t, "stepLog").iter().map(|s| FailureStep { code: s.get("fail").and_then(|f| str_of(f, "code")).map(str::to_string), reason: str_of(s, "reason").map(str::to_string) }).collect(),
        checks: list(t, "checks").iter().map(|c| FailureCheck { name: text(c, "name"), ok: yes(c, "ok") }).collect(),
        files: list(t, "files").len(),
        pushed: yes(t, "pushed"),
        http: None,
    };
    let f = classify_failure(&input)?;
    let mut members = vec![("code", Value::text(f.code)), ("side", Value::text(f.side))];
    if let Some(detail) = f.detail {
        members.push(("detail", Value::Str(detail)));
    }
    members.push(("hint", host.failure_hint(f.code)));
    members.push(("at", Value::number(at)));
    Some(Some(object(members)))
}
