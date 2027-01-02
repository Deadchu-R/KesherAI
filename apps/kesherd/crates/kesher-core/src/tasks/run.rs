//! One run of a queued task from its claim to its end (K104), as `TaskInbox.runCodexTask` and `finish` of
//! packages/core/src/inbox-runner.ts: change them together. Whether Codex may start at all (on, signed in with ChatGPT,
//! not paused, under its limits) is decided by the caller before [`run`]. It joins the store ([`QueueFile`]), the program
//! ([`ProcessRunner`]) and the decisions already here; everything not ported is asked of the [`Host`], so there is no
//! second copy of it: the work folder, the run guard and the user's Stop, the report's holds, the reviewer. Codex's
//! arguments, environment and lines are [`super::codex_run`]'s; the checks, the commit message, the partial branch and
//! the push are [`super::worktree::finish`]'s (TR4). What follows an end (result file, board, design tasks, hand-off, retry,
//! notification, the work folder's return) is the caller's, from [`Ended`].
//!
//! Only the Codex executor is here, only for a first or later start of an ordinary task. Nothing in the service calls it: the app runs every task.
//!
//! One writer at a time: each change is made to the task as it is in the file then, under its lock, and only while the
//! task is still this run's (`running` on the same executor with the same start). Otherwise the program is stopped and
//! nothing more is written, committed or pushed.

use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

use super::api::{ProcessRunner, RunEvent, RunSpec};
use super::claude_run::{head, tail};
use super::codex_run::{codex_env, parse_codex_line, CodexEvent};
use super::outcome::{classify_failure, Check as FailureCheck, FailureInput, Step as FailureStep};
use super::policy::scan_diff;
use super::queue_file::QueueFile;
use super::sensitivity::{codex_may_take, Sensitivity, Task};
use super::watch::work_fingerprint;
use super::worktree::finish::{OwnFolder, commit_message, inspect, keep_partial, push, Check, Message, Programs, Rules};
use super::worktree::Git;
use crate::json::Value;
use crate::leak_guard::{read_leaks, Context};

pub use super::codex_run::codex_args;

/// The inbox branch of `push_allowed`: this run's own branch is always a `codex/*` one.
const INBOX_BRANCH: &str = "kesher-inbox";
/// `USER_STOP` of inbox-runner.ts.
pub const USER_STOP: &str = "Stopped by you.";
/// The task states a run may start from (`RUNNABLE`).
const RUNNABLE: [&str; 4] = ["waiting", "failed", "partial", "deferred-quota"];
/// What a start clears from the run before it.
const OF_THE_LAST_RUN: [&str; 11] = ["endedAt", "note", "summary", "headSha", "diff", "modelFallback", "retryAt", "plan", "decisions", "watchLog", "review"];

/// The work folder of a run.
#[derive(Clone)]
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

impl Work {
    /// [`work_fingerprint`] of the folder while it is still this run's own; git is not read in any other.
    pub(crate) fn fingerprint(&self, git: &dyn Git) -> String {
        let (repo, dir) = (Path::new(&self.repo), Path::new(&self.path));
        work_fingerprint(&OwnFolder { git, repo, dir, branch: &self.branch }, dir)
    }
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
    /// The clock, in milliseconds.
    fn now(&mut self) -> f64;
    /// The prompt for work on this branch (`agentPrompt`).
    fn prompt(&mut self, branch: &str) -> String;
    /// Fetches and makes the work folder.
    fn work_folder(&mut self) -> Result<Work, String>;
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
    /// Tokens a finished turn reports.
    fn tokens(&mut self, _tokens: f64) {}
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
    /// Settings > Task inbox > commands.
    pub commands: Vec<String>,
    /// Settings > Task inbox > baseCheck.
    pub base_check: Option<String>,
    /// The scheduler took the task's slot already: it reads `running`.
    pub claimed: bool,
}

/// What a run works with on this computer.
pub struct Tools<'a> {
    /// git.
    pub git: &'a dyn Git,
    /// The check commands.
    pub programs: &'a dyn Programs,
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
    /// The work folder is no longer KesherAI's own: it is left exactly as it is.
    pub foreign: bool,
    /// What is left may go to another agent: the setting is on and no safety rule, hold or Stop ended the run.
    pub hand_on: bool,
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

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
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

/// Who runs a task: what its branch starts with.
fn prefix(by: &str) -> &'static str {
    match by {
        "antigravity" => "agy/",
        "claude" => "claude/",
        "opencode" => "ocgo/",
        // As `branch_for`. `push_allowed` still decides (it refuses `gcode/`, as the app's own `pushRef` does).
        "ghostcli" => "gcli/",
        "gemini-code" => "gcode/",
        _ => "codex/",
    }
}

/// `validBranchName` and the executor's part of `pushAllowed`: the one kind of branch this run pushes.
fn pushable(branch: &str, prefix: &str) -> bool {
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c);
    branch.len() <= 100
        && !branch.contains("..")
        && !branch.ends_with('.')
        && !branch.ends_with(".lock")
        && branch.strip_prefix(prefix).is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit()) && rest.chars().all(plain))
}

struct Run<'a> {
    queue: &'a QueueFile,
    plan: &'a Plan,
    /// The executor.
    by: &'static str,
    started_at: f64,
    /// The task as last written.
    task: Value,
}

impl Run<'_> {
    /// Changes the task while it is still this run's; false when it is not (nothing written). The file that cannot be
    /// written is an error.
    fn write(&mut self, host: &mut dyn Host, now: f64, change: impl FnOnce(&mut Value)) -> Result<bool, String> {
        let (by, started_at, task) = (self.by, self.started_at, &mut self.task);
        let written = self.queue.change(&self.plan.id, |t| {
            if str_of(t, "status") != Some("running") || str_of(t, "runBy") != Some(by) || number(t, "startedAt").unwrap_or(-1.0) != started_at {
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
    /// A usage limit ended it, known before the end.
    limited: bool,
    /// The status the end has whatever the checks say (`deferred-quota`).
    forced: Option<&'static str>,
}

/// How an agent that is not run here ended.
pub struct Said {
    /// It ended its work by itself.
    pub ok: bool,
    /// The task's note, or empty.
    pub why: String,
    /// Its quota ran out.
    pub quota: bool,
    /// The executor: `antigravity` or `claude`.
    pub by: &'static str,
    /// A usage limit ended it (kept in the run list).
    pub limited: bool,
    /// The run guard stopped it for no progress.
    pub stuck: bool,
}

/// The end of a run whose agent the engine ran itself (Antigravity, [`super::agy_run`]): the same checks, commit, push
/// and final state as a Codex run's. The task is in the file as the agent left it, `running` since `started_at`.
///
/// # Errors
/// The queue file could not be read or written.
pub fn finish_run(queue: &QueueFile, host: &mut dyn Host, tools: &Tools<'_>, plan: &Plan, work: &Work, started_at: f64, said: Said) -> Result<Outcome, String> {
    let mut task = None;
    queue.change(&plan.id, |t| {
        task = Some(t.clone());
        true
    })?;
    let Some(task) = task else { return Ok(Outcome::TakenOver) };
    let text = str_of(&task, "summary").unwrap_or("").to_string();
    let run = Run { queue, plan, by: said.by, started_at, task };
    let turns = Turns { completed: said.ok, why: (!said.why.is_empty()).then_some(said.why), forced: said.quota.then_some("deferred-quota"), limited: said.limited, stuck: said.stuck, text, ..Turns::default() };
    finish(run, host, tools, work, turns)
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
            said.extend(parse_codex_line(line.strip_suffix('\r').unwrap_or(line)));
        }
        pending.drain(..cut);
        for what in said {
            match what {
                CodexEvent::Thread(_) => {}
                CodexEvent::Turn { ok: true, tokens, .. } => {
                    turns.completed = true;
                    host.tokens(tokens);
                }
                CodexEvent::Turn { error, .. } => (turns.failed, turns.error) = (true, error),
                CodexEvent::Error(message) => turns.error = Some(message),
                CodexEvent::Text(text) => turns.text = text,
                CodexEvent::Output(text) => {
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
                CodexEvent::Step { id, step } => {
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

fn check_value(c: &Check) -> Value {
    let mut members = vec![("name", Value::text(&c.name))];
    if let Some(command) = &c.command {
        members.push(("command", Value::text(command)));
    }
    members.push(("ok", Value::Bool(c.ok)));
    members.push(("note", Value::text(&c.note)));
    object(members)
}

/// Starts the task and follows it to its end. `runner` must pass on only the environment it is given
/// ([`super::runner::SystemRunner::given_environment_only`]).
pub fn run(queue: &QueueFile, host: &mut dyn Host, tools: &Tools<'_>, runner: &mut dyn ProcessRunner, plan: &Plan) -> Result<Outcome, String> {
    let clean = |prompt: &str| scan_diff(&prompt.split('\n').map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n"), plan.username.as_deref(), plan.home.as_deref()).is_empty();
    if !clean(&host.prompt(&plan.branch)) {
        return Ok(Outcome::NotStarted("the task's text looks sensitive"));
    }
    // The claim (`claim`), with Codex's own rule judged on the task as it is in the file.
    let mut claimed = None;
    let mut refused = "the task changed before its start";
    let now = host.now();
    queue.change(&plan.id, |t| {
        let startable = str_of(t, "runBy") == Some("codex")
            && str_of(t, "status").is_some_and(|s| if plan.claimed { s == "running" } else { RUNNABLE.contains(&s) })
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
    let mut run = Run { queue, plan, by: "codex", started_at: number(&task, "startedAt").unwrap_or(-1.0), task };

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
            env: codex_env(&plan.env, false),
            stdin: Some(prompt),
        };
        match follow(&mut run, host, runner, &spec) {
            Ok(turns) => turns,
            Err(()) => return Ok(Outcome::TakenOver),
        }
    };
    finish(run, host, tools, &work, turns)
}

/// The end of a run: KesherAI's own checks, commit, push of that one branch and the task's final state.
fn finish(mut run: Run, host: &mut dyn Host, tools: &Tools<'_>, work: &Work, turns: Turns) -> Result<Outcome, String> {
    let plan = run.plan;
    let last = std::fs::read_to_string(&plan.last_file).unwrap_or_default();
    let _ = std::fs::remove_file(&plan.last_file);
    let said = if last.trim().is_empty() { &turns.text } else { last.trim() };
    let summary = tail(tail(said, 4000).trim(), 2000).to_string();
    let ok = turns.completed && !turns.failed && turns.why.is_none();
    let (mut why, mut forced, mut limited) = (turns.why.clone().unwrap_or_default(), turns.forced, turns.limited);
    if !ok && turns.why.is_none() {
        let failed = host.failure(turns.error.as_deref(), turns.stderr.trim(), turns.code);
        why = failed.why;
        limited = failed.limited;
        forced = failed.deferred.then_some("deferred-quota");
    }
    let privacy = turns.leak.is_some() && why.starts_with("Privacy guard:");

    let dir = Path::new(&work.path);
    let task = run.task.clone();
    let allowed = texts(&task, "allowedPaths");
    let forbidden = texts(&task, "forbiddenPaths");
    let text_of = |k: &str| str_of(&task, k).unwrap_or("");
    // Codex may train (`mayTrain`), so it must not change security files.
    let by = run.by;
    let third_party = match () {
        () if yes(&task, "byItself") => Some("a run that started without a Run tap"),
        () if by == "codex" || yes(&task, "mayTrain") => Some("a third-party model"),
        () => None,
    };
    let rules = Rules {
        kind: text_of("kind"),
        check: text_of("check"),
        allowed: &allowed,
        forbidden: &forbidden,
        file_cap: plan.file_cap,
        third_party,
        base_check: plan.base_check.as_deref(),
        commands: &plan.commands,
        // As the app: the checks a project has are detected in the repository, not the work folder.
        project: Some(Path::new(&work.repo)),
        username: plan.username.as_deref(),
        home: plan.home.as_deref(),
    };
    // The agent had the folder: it must still be KesherAI's own before anything is staged or committed, also after the
    // checks, which run the project's code.
    let own = OwnFolder { git: tools.git, repo: Path::new(&work.repo), dir, branch: &work.branch };
    let mut foreign = own.check().err();
    let inspected = match &foreign {
        Some(why) => Err(why.clone()),
        None => inspect(&own, tools.programs, dir, &work.base_sha, &rules),
    };
    foreign = foreign.or_else(|| own.check().err());
    // git could not say what changed: nothing is committed or pushed, and the folder is kept.
    let (seen, unread) = match (inspected, &foreign) {
        (Ok(seen), None) => (seen, None),
        (_, Some(why)) => (Default::default(), Some(why.clone())),
        (Err(e), None) => (Default::default(), Some(e)),
    };
    let blocked = seen.blocked || unread.is_some();
    let diff = seen.diff;
    let files = seen.files;
    let out_tail = seen.tail;
    let mut found = seen.checks;
    if let Some(e) = unread {
        found.push(Check { name: "git".into(), command: None, ok: false, note: head(&e, 200).to_string() });
    }
    let file_list = Value::Arr(files.iter().take(200).map(|(p, a, r)| object(vec![("path", Value::text(p)), ("added", Value::number(*a as f64)), ("removed", Value::number(*r as f64))])).collect());
    if let Some(note) = host.leftovers() {
        found.push(Check { name: "leftovers".into(), command: None, ok: true, note });
    }
    let checks: Vec<Value> = found.iter().map(check_value).collect();
    let all_ok = found.iter().all(|c| c.ok);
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
    if let Some(left) = checks.iter().find(|c| str_of(c, "name") == Some("left out")).and_then(|c| str_of(c, "note")) {
        why = if why.is_empty() { left.to_string() } else { format!("{why} {left}") };
    }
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
    // Only a harmless file left out: it waits for review (another agent would not change that, and the note names it).
    let left_only = checks.iter().any(|c| str_of(c, "name") == Some("left out")) && checks.iter().all(|c| yes(c, "ok") || str_of(c, "name") == Some("left out"));
    let hand_on = plan.handoff && !blocked && held.is_none() && !why.starts_with(USER_STOP) && !privacy && !left_only;
    if status == "partial" || (status == "deferred-quota" && !files.is_empty()) || (status == "failed" && !files.is_empty() && hand_on) {
        branch = keep_partial(&own, dir, &branch);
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
        let model = str_of(&task, "modelUsed");
        let message = commit_message(&Message { id: &plan.id, title, from: str_of(&task, "from").unwrap_or(""), run_by: by, model, status }, &found);
        let mut args: Vec<&str> = plan.author.iter().map(String::as_str).collect();
        args.extend(["commit", "--quiet", "--no-verify", "-m", &message]);
        // A continued run that added nothing has nothing to commit: the work is the branch's own commits, pushed as this run's.
        if own.git(dir, &args).ok() || own.git(dir, &["diff", "--cached", "--quiet", "HEAD"]).ok() {
            head_sha = Some(head(tools.git.line(dir, &["rev-parse", "HEAD"]).as_str(), 40).to_string());
            // Stricter than `push_allowed`: this run pushes a `codex/*` branch and nothing else.
            let sent = if pushable(&branch, prefix(by)) { push(tools.git, Path::new(&work.repo), &branch, INBOX_BRANCH) } else { Err(format!("KesherAI may push only {}* branches here; refused: {}", prefix(by), head(&branch, 80))) };
            match sent {
                Ok(()) => pushed = true,
                Err(e) => note = format!("{}{}", if note.is_empty() { String::new() } else { format!("{note} ") }, head(&e, 200)),
            }
        }
    }
    let ended_at = host.now();
    let stuck = turns.stuck && (status == "failed" || status == "partial");
    let user_stop = why.starts_with(USER_STOP);
    // The task as it ends, for the failure's code; the app's words for it are asked before the write.
    let end = |t: &mut Value, failure: &Option<Option<Value>>| {
        if summary.is_empty() {
            unset(t, "summary");
        } else {
            set(t, "summary", Value::text(&summary));
        }
        set(t, "files", file_list.clone());
        set(t, "diff", Value::text(head(&diff, 60_000)));
        set(t, "checks", Value::Arr(checks.clone()));
        // The host may have kept the reviewer's whole answer already; it goes after the diff, as in the app.
        if let Some(kept) = t.get("review").cloned() {
            unset(t, "review");
            set(t, "review", kept);
        } else if let Some(reasons) = &review {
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
        // Only the coding CLIs keep a run list.
        if by == "codex" || by == "claude" {
            let mut runs = list(t, "codingRuns").to_vec();
            runs.push(object(vec![("agent", Value::text(by)), ("at", Value::number(ended_at)), ("ms", Value::number(took)), ("status", Value::text(status)), ("limited", Value::Bool(limited)), ("stopped", Value::Bool(user_stop || blocked || stuck))]));
            set(t, "codingRuns", Value::Arr(runs.split_off(runs.len().saturating_sub(20))));
        }
        match failure {
            Some(Some(failure)) => set(t, "failure", failure.clone()),
            Some(None) => unset(t, "failure"),
            None => {}
        }
        if ["done", "partial", "failed"].contains(&status) {
            let mut chain = list(t, "chain").to_vec();
            chain.push(object(vec![("by", Value::text(by)), ("status", Value::text(status)), ("files", Value::number(files.len() as f64)), ("at", Value::number(ended_at))]));
            set(t, "chain", Value::Arr(chain.split_off(chain.len().saturating_sub(8))));
        }
        unset(t, "handoff");
        unset(t, "pending");
    };
    let mut ended = run.task.clone();
    end(&mut ended, &None);
    let failure = stamp_failure(&ended, status, ended_at, host);
    let kept = run.write(host, ended_at, |t| end(t, &failure))?;
    if !kept {
        return Ok(Outcome::TakenOver);
    }
    Ok(Outcome::Ended(Ended { status: status.to_string(), worktree: work.path.clone(), files: files.len(), pushed, blocked, tail: out_tail, privacy, stuck, foreign: foreign.is_some(), hand_on }))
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
    let mut members = vec![("side", Value::text(f.side)), ("code", Value::text(f.code))];
    if let Some(detail) = f.detail {
        members.push(("detail", Value::Str(detail)));
    }
    members.push(("hint", host.failure_hint(f.code)));
    members.push(("at", Value::number(at)));
    Some(Some(object(members)))
}
