//! The engine's runs: what the scheduler says to start is run, and what follows its end happens, as `startCodex`,
//! `runCodexTask` and the end of `finish` of packages/core/src/inbox-runner.ts: change them together.
//! [`super::super::run`] is the run itself; this file gives it the work folder, the guard, Stop and the words.
//!
//! Codex, and what every run shares. Antigravity is `engine/agy.rs`, Claude Code `engine/claude.rs`, hand-offs
//! `engine/handoff.rs`, the move of waiting tasks off a spent executor `engine/failover.rs`.

use crate::tasks::failover::{pinned_model, pinned_reason};
use std::any::Any;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use grep_regex::RegexMatcher;

use super::{locked, set, unset, word, yes, TaskEngine};
use crate::tasks::acp::Handlers;
use crate::tasks::agy_run::Chat;
use crate::agent_rules::pattern;
use super::server_cut::Cut;
use super::watchdog::{changed_files, Overseer};
use crate::json::Value;
use crate::leak_guard::Context;
use crate::protocol::TOKEN_ENV;
use crate::tasks::api::ProcessRunner;
use super::claude::ClaudeTool;
use super::coder::{Board, Coder};
use crate::tasks::claude_run::{run_claude, ClaudeRun, ClaudeRunEnd, ClaudeWatcher};
use crate::tasks::claude_run::{captures, head, matches};
use crate::tasks::codex_run::codex_verdict;
use crate::tasks::handoff::server_drop_note;
use crate::tasks::prompt::{agent_prompt, file_cap};
use crate::tasks::run::{self, Ended, Failed, Outcome, Plan, Step, Stop, Tools, Work, USER_STOP};
use crate::tasks::schedule::{Action, Check, Facts, Settings, CODEX_HELD_MS};
use crate::tasks::state::{branch_for, Day, Refusal};
use crate::tasks::views::hint;
use crate::tasks::watch::{limits_for, stop_note, Guard, StopReason, Stopped};
use crate::tasks::worktree::Folders;
use crate::tasks::worktree::finish::{give_folder_back, install_deps, resume_ref, salvage_cut, Holds, Programs, Rules, SystemPrograms};
use crate::tasks::worktree::{valid_branch, AUTHOR};
use crate::tasks::runner::SystemRunner;

/// `INBOX_DEFAULTS.commands`: the check commands that run without being added.
pub(super) const COMMANDS: [&str; 12] = ["pnpm -s typecheck", "pnpm -s lint", "node --test", "node --conditions=source --import tsx --test", "node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test", "node tools/check-temp-leaks.mjs", "git status", "git diff", "git log", "git show", "rg", "ls"];
/// Codex's model and effort when the settings name none (`CODEX_DEFAULTS`).
const MODEL: &str = "gpt-6.2-sol";
const EFFORT: &str = "medium";
/// How long one task at a time goes on after Codex refused for too many at once (`BUSY_SERIAL_MS`).
const SERIAL_MS: f64 = 60.0 * 60_000.0;
/// The guard looks at the work folder this often.
pub(super) const LOOK_MS: f64 = 15_000.0;

/// Ends a run from another thread (the owner's Stop).
pub(super) type Stopper = Arc<dyn Fn() + Send + Sync>;

/// Codex as this PC has it.
#[derive(Debug, Clone, Default)]
pub struct CodexTool {
    /// The program.
    pub program: String,
    /// What goes before Codex's own arguments.
    pub pre: Vec<String>,
    /// The last install and sign-in check.
    pub check: Check,
    /// The environment a run starts from; API keys and kesherd's own token are taken out.
    pub env: Vec<(String, String)>,
    /// This computer's clock minus UTC, in minutes.
    pub zone: f64,
}

/// What a run starts programs with.
pub trait Agents {
    /// Codex, when this PC has support for it.
    fn codex(&self) -> Option<CodexTool> {
        None
    }
    /// Claude Code, when this PC has support for it.
    fn claude(&self) -> Option<ClaudeTool> {
        None
    }
    /// One Claude Code run, to its end. It must pass on only the environment it is given.
    fn run_claude(&self, run: ClaudeRun<'_>, watcher: &mut dyn ClaudeWatcher) -> ClaudeRunEnd {
        run_claude(&mut SystemRunner::given_environment_only(), run, watcher)
    }
    /// The task board, when the app is there to keep it.
    fn board(&self) -> Option<Arc<dyn Board>> {
        None
    }
    /// The app's small models, which review a finished diff.
    fn helpers(&self) -> Option<Arc<dyn super::Helpers>> {
        None
    }
    /// The app's coding connection, which runs OpenCode Go tasks.
    fn coder(&self) -> Option<Arc<dyn Coder>> {
        None
    }
    /// Forgets what was found of the programs and their sign-ins, so the next ask looks again ("Check now").
    fn recheck(&self) {}
    /// Whether this PC has Antigravity.
    fn has_agy(&self) -> bool {
        false
    }
    /// Starts `agy acp` in the work folder.
    ///
    /// # Errors
    /// Why it did not start.
    fn agy(&self, _cwd: &str, _handlers: &mut dyn Handlers) -> Result<Box<dyn Chat>, String> {
        Err("Antigravity is not available in this KesherAI.".into())
    }
    /// The system's temporary folder, looked at for what agents left; `None`: not looked at.
    fn temp_dir(&self) -> Option<std::path::PathBuf> {
        None
    }
    /// The free bytes of the drive holding a folder; `None` when unknown.
    fn free_bytes(&self, _folder: &std::path::Path) -> Option<u64> {
        None
    }
    /// Antigravity may start clean tasks without a Run.
    fn agy_by_itself(&self) -> bool {
        false
    }
    /// How long an ask waits, ms; `None`: the app's default.
    fn approval_ms(&self) -> Option<u64> {
        None
    }
    /// Starts an agent's program. It must pass on only the environment it is given.
    fn runner(&self) -> Box<dyn ProcessRunner + Send> {
        Box::new(SystemRunner::given_environment_only())
    }
    /// Runs the checks of a finished run.
    fn programs(&self) -> Arc<dyn Programs + Send + Sync> {
        Arc::new(SystemPrograms)
    }
    /// Counts a run for as long as the answer lives; `None` while kesherd drains
    /// (`Detached::begin_run`), and then nothing starts.
    fn begin_run(&self) -> Option<Box<dyn Any + Send>> {
        Some(Box::new(()))
    }
}

macro_rules! rx {
    ($source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        CELL.get_or_init(|| pattern($source, true))
    }};
}

/// The words the app shows for a failure code.
pub(super) fn failure_hint(code: &str) -> Value {
    hint(code).map_or(Value::Null, |(_, he, en)| object(vec![("he", Value::text(he)), ("en", Value::text(en))]))
}

/// `saysAlreadyBuilt`.
pub(super) fn says_already_built(text: &str) -> bool {
    matches(rx!(r"already (?:built|in main|exists?|done|implemented|there|in place)|nothing to change|no changes? (?:are |is )?(?:needed|required)|כבר קיים|כבר בנוי|כבר מומש|אין מה לשנות"), text)
}

/// `ownerHold`: why the run cannot go on without the owner.
pub(super) fn owner_hold(report: &str, no_changes: bool) -> Option<String> {
    let line = rx!(r"^[\s*_`>-]*NEEDS-OWNER:[\s*_`]*(.+)$");
    let mut need = report.lines().find_map(|l| captures(line, l).and_then(|c| c.get(1).cloned().flatten()));
    if need.is_none() && no_changes && matches(rx!(r"{B}(conflicts? with|forbidden by|not allowed by|against) (the |these )?(run )?rules{B}|{B}run rules (forbid|prohibit|do not allow|don't allow)"), report) {
        need = report.split(['.', '!', '?', '\n']).find(|l| matches(rx!(r"{B}(install|network|internet|download)"), l)).map(str::to_string);
    }
    let need = need?;
    // `onlyOwnChecks`: a check KesherAI runs itself after the run is no reason to wait for the owner.
    let mut rest = String::new();
    for (i, part) in need.split('`').enumerate() {
        let own = i % 2 == 1 && matches(own_check(), part) && !matches(rx!(r"{B}(?:install|add|cargo|build){B}"), part);
        rest.push_str(if own { " pnpm " } else { part });
    }
    let real = rx!(r"{B}(?:install|download|internet|sign.?in|log.?in|account|key|licen[cs]e|approv\w*|allow|permission|confirm|decide|choose|merge|enable|provide|mount|register|build|render\w*|boards?|browser|chromium|benchmark|measure\w*|gpu|gguf|model|device|phone|real|live|hardware|unity|unreal|cargo|clippy|rust|fix|change|codex|git|branch|commit|worktree containing|based on|delete|remove|release|publish|push|password|token|secret){B}");
    if matches(own_check(), &rest) && !matches(real, &rest) {
        return None;
    }
    Some(format!("Held for you / ממתינה לך: this needs an install or the network, which a task run may not do. Do that step yourself or in a chat on the PC, then run it again. Needed: {}", head(need.trim(), 240)))
}

fn own_check() -> &'static RegexMatcher {
    rx!(r"{B}(?:pnpm|typecheck|type-check|lint|eslint|tsc|test:changed|checks?|test suite|full suite|node --test){B}")
}

/// The environment of an agent's run: nothing that carries kesherd's own token.
pub(super) fn without_token(mut env: Vec<(String, String)>, token: Option<String>) -> Vec<(String, String)> {
    env.retain(|(name, value)| !name.eq_ignore_ascii_case(TOKEN_ENV) && !token.as_deref().is_some_and(|t| !t.is_empty() && value.contains(t)));
    env
}

pub(super) fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

/// The end of a run as a note's words (`endWord`).
pub(super) fn end_word(status: &str, note: &str) -> &'static str {
    let limit = matches(rx!("limit|quota|429|rate|too many"), note);
    match status {
        "done" => "סיים משימה",
        "partial" => "סיים חלקית",
        "deferred-quota" if limit => "הגיע למגבלה",
        "deferred-quota" => "נדחתה",
        _ => "נכשל",
    }
}

/// `endBody`.
pub(super) fn end_body(t: &Value) -> String {
    let (status, note) = (word(t, "status"), word(t, "note"));
    let mut top = word(t, "title").to_string();
    if yes(t, "pushed") {
        top = format!("{top} · {}", word(t, "branch"));
    }
    if (status == "done" && !note.starts_with("Done with a warning")) || note.is_empty() {
        return top;
    }
    let why = note.split_whitespace().collect::<Vec<_>>().join(" ");
    let why = if why.chars().count() > 160 { format!("{}…", why.chars().take(159).collect::<String>()) } else { why };
    format!("{top}\n{why}")
}

pub(super) fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// What Codex's words meant, kept for after the run's end is written.
#[derive(Default)]
struct Verdict {
    limit: Option<f64>,
    held: bool,
    server: bool,
    auth: bool,
    /// Tokens the run's turns reported.
    tokens: f64,
}

/// The run's view of the engine.
struct RunHost<'a> {
    engine: &'a TaskEngine,
    id: String,
    title: String,
    work: Option<Result<Work, String>>,
    stop: Arc<AtomicBool>,
    over: Overseer,
    stopped: Option<String>,
    looked: f64,
    zone: f64,
    verdict: Verdict,
    /// Tokens its turns reported.
    tokens: f64,
    /// The work folder, as it was made.
    seen: Option<Work>,
}

impl RunHost<'_> {
    fn halt(&mut self, stopped: Stopped) {
        if self.stopped.is_none() {
            let why = stop_note(stopped.reason, &self.limits());
            self.engine.log_at_step(&self.id, "stop", "warning", &why);
            self.stopped = Some(why);
        }
        if let (Some(line), StopReason::Danger) = (stopped.log, stopped.reason) {
            let now = self.engine.host.now();
            let entry = object(vec![("at", Value::number(now)), ("text", Value::Str(line))]);
            // A log line that cannot be saved does not keep the run going.
            let _ = self.engine.queue.change(&self.id, |t| {
                let mut log = match t.get("watchLog") {
                    Some(Value::Arr(a)) => a.clone(),
                    _ => Vec::new(),
                };
                log.push(entry);
                set(t, "watchLog", Value::Arr(log.split_off(log.len().saturating_sub(30))));
                true
            });
        }
    }

    fn limits(&self) -> crate::tasks::watch::Limits {
        let settings = self.engine.host.settings();
        let task = self.engine.task(&self.id).unwrap_or(Value::Null);
        limits_for(number(&task, "maxMinutes").unwrap_or(0.0), number(&settings, "maxMinutes"), number(&settings, "stallMinutes"), number(&settings, "maxRequests"))
    }
}

impl run::Host for RunHost<'_> {
    fn now(&mut self) -> f64 {
        self.engine.host.now()
    }

    fn prompt(&mut self, branch: &str) -> String {
        let settings = self.engine.host.settings();
        let task = self.engine.task(&self.id).unwrap_or(Value::Null);
        let repo = std::path::PathBuf::from(word(&settings, "repo"));
        agent_prompt(&task, branch, word(&settings, "baseCheck"), &|p| repo.join(p).exists())
    }

    fn work_folder(&mut self) -> Result<Work, String> {
        self.work.take().unwrap_or_else(|| Err("no work folder".into()))
    }

    fn step(&mut self, step: &Step) {
        let now = self.engine.host.now();
        if let Some(stopped) = self.over.step(&step.tool, &step.args, now) {
            self.halt(stopped);
        }
    }

    fn stop(&mut self) -> Option<Stop> {
        if self.stop.load(Ordering::SeqCst) {
            return Some(Stop { why: USER_STOP.into(), stuck: false });
        }
        // Codex takes no message while it runs: there is no hint, only the watchdog's look.
        if self.stopped.is_none() {
            if let (_, Some(stopped)) = self.engine.heed(&self.id, &mut self.over, false) {
                self.halt(stopped);
            }
        }
        let now = self.engine.host.now();
        if self.stopped.is_none() && now - self.looked >= LOOK_MS {
            self.looked = now;
            let (git, seen) = (Arc::clone(&self.engine.git), self.seen.clone());
            let quiet = self.engine.host.game_running();
            let stopped = self.over.tick(
                now,
                quiet,
                &mut || seen.as_ref().map(|w| w.fingerprint(git.as_ref())).unwrap_or_default(),
                &mut || seen.as_ref().map(|w| changed_files(git.as_ref(), std::path::Path::new(&w.path))).unwrap_or_default(),
            );
            if let Some(stopped) = stopped {
                self.halt(stopped);
            }
        }
        self.stopped.clone().map(|why| Stop { why, stuck: false })
    }

    fn tokens(&mut self, tokens: f64) {
        self.tokens += tokens;
    }

    fn failure(&mut self, error: Option<&str>, stderr: &str, code: Option<i32>) -> Failed {
        let now = self.engine.host.now();
        let verdict = codex_verdict(error, stderr, now, self.zone);
        let said = error.filter(|e| !e.is_empty()).map(str::to_string).or_else(|| (!stderr.is_empty()).then(|| stderr.to_string())).unwrap_or_else(|| format!("exit code {}", code.map_or_else(|| "none".into(), |c| c.to_string())));
        let said = head(&said, 300).to_string();
        if verdict.limit.is_some() {
            self.engine.log_at_step(&self.id, "quota", "warning", head(&said, 160));
        }
        let limit = verdict.limit.flatten();
        let held = limit.is_none() && (verdict.busy || verdict.limit.is_some());
        self.verdict = Verdict { limit, held, server: limit.is_none() && !held && verdict.server, auth: verdict.auth, tokens: 0.0 };
        let v = &self.verdict;
        let why = if let Some(until) = v.limit {
            format!("Codex's usage limit was reached; it can run again at {} (Codex's own answer).", kesher_base::date::iso(until))
        } else if v.held {
            format!("Codex refused for now ({}); not a used-up plan, so Codex stays on and this task tries again in {} minutes.", head(&said, 160), CODEX_HELD_MS / 60_000.0)
        } else if v.auth {
            format!("Codex's sign-in failed ({}); sign in again: run codex login and sign in with ChatGPT.", head(&said, 160))
        } else if v.server {
            format!("Codex's server did not complete the request ({}); the work so far is kept.", head(&said, 160))
        } else {
            format!("Codex failed: {said}")
        };
        Failed { why, deferred: v.limit.is_some() || v.held || v.server, limited: v.limit.is_some() }
    }

    fn owner_hold(&mut self, summary: &str, no_changes: bool) -> Option<String> {
        owner_hold(summary, no_changes)
    }

    fn already_built(&mut self, summary: &str) -> bool {
        says_already_built(summary)
    }

    fn review(&mut self, diff: &str) -> Option<String> {
        self.engine.second_review(&self.id, diff)
    }

    fn leftovers(&mut self) -> Option<String> {
        self.engine.leftovers()
    }

    fn started(&mut self) {
        self.engine.host.note(&object(vec![
            ("notify", Value::text(self.engine.he_unless_english("◎ Codex התחיל משימה", "◎ Codex started a task"))),
            ("body", Value::text(&self.title)),
            ("path", Value::Str(format!("#/task-inbox/{}", self.id))),
            ("phone", Value::Bool(true)),
            ("category", Value::text("bigTasks")),
            ("ref", Value::Str(format!("agy-{}", self.id))),
        ]));
    }

    fn changed(&mut self, task: &Value) {
        // A started run counts in today's tally, a failed one too.
        if word(task, "status") == "running" && number(task, "steps") == Some(0.0) && task.get("modelUsed").is_some() && task.get("endedAt").is_none() {
            let now = self.engine.host.now();
            let mut scheduler = locked(&self.engine.scheduler);
            if let Err(e) = self.engine.change(|st| {
                scheduler.counted(st, &self.id, now);
                Ok(())
            }) {
                eprintln!("[tasks] {}: the run was not counted: {}", self.id, e.error);
            }
        }
        self.engine.host.changed(task);
    }

    fn failure_hint(&mut self, code: &str) -> Value {
        failure_hint(code)
    }
}

impl TaskEngine {
    pub(super) fn facts(&self) -> Facts {
        let me = self.host.me();
        let (drive_gone, low_space) = self.room();
        Facts {
            now: self.host.now(),
            drive_gone,
            low_space,
            draining: self.host.begin_run().is_none(),
            codex: self.host.codex().map(|tool| Some(tool.check)),
            claude: self.host.claude().map(|tool| Some(tool.check)),
            claude_quota: self.host.claude().map_or((None, None), |tool| tool.windows()),
            utc_offset_min: self.host.zone() as i32,
            agy_by_itself: self.host.has_agy() && self.host.agy_by_itself(),
            approval_ms: self.host.approval_ms(),
            username: me.0,
            home: me.1,
            ..Facts::default()
        }
    }

    /// [`Self::wake`] on a thread of its own: a plan asks the app, and the caller's answer does not wait for it.
    pub(super) fn wake_soon(&self) {
        let Some(engine) = self.me.upgrade() else { return };
        std::thread::spawn(move || {
            if let Err(e) = engine.wake() {
                eprintln!("[tasks] the waiting tasks were not started: {}", e.error);
            }
        });
    }

    /// Wakes the pumps of the agents this PC has, and starts what they say.
    pub(super) fn wake(&self) -> Result<(), Refusal> {
        let agy = self.host.has_agy();
        self.make_room()?;
        self.pump_coder()?;
        let claude = self.host.claude().is_some();
        if !agy && !claude && self.host.codex().is_none() {
            return Ok(());
        }
        self.scheduled(|scheduler, st, s, f| {
            scheduler.pump_codex(st, s, f);
            if claude {
                scheduler.pump_claude(st, s, f);
            }
            if agy {
                scheduler.pump(st, s, f, None, false, false);
                scheduler.pump_antigravity(st, s, f);
            }
            Ok(())
        })
    }

    /// A claimed task that could not start: its slot is free and it is as it was.
    pub(super) fn not_started(&self, id: &str, why: &str) -> Result<(), Refusal> {
        let mut scheduler = locked(&self.scheduler);
        self.change(|st| {
            scheduler.not_started(st, id, why);
            Ok(())
        })
    }

    /// Ends a task whose set model cannot run it: its claim is given back and it fails with the reason.
    pub(super) fn refuse_pinned(&self, id: &str, note: &str) -> Result<(), Refusal> {
        self.not_started(id, note)?;
        self.coder_failed(id, note).map_err(|e| Refusal::new(500, &e))
    }

    /// The end of a run's work folder.
    pub(super) fn give_back(&self, id: &str, repo: &str, ended: &Ended) -> Result<(), Refusal> {
        if ended.worktree.is_empty() {
            return Ok(());
        }
        if ended.foreign {
            self.pool.keep(std::path::Path::new(&ended.worktree));
            return Ok(());
        }
        let task = self.task(id)?;
        let holds = Holds { blocked: ended.blocked, pushed: ended.pushed, files: ended.files, base: word(&task, "baseSha") };
        give_folder_back(&self.folders(), &self.pool, std::path::Path::new(repo), std::path::Path::new(&ended.worktree), &holds);
        Ok(())
    }

    /// The run is over once what follows it is done. A new run of the task has its own Stop.
    pub(super) fn over(&self, id: &str, stopper: &Stopper) {
        let mut stops = locked(&self.stops);
        if stops.get(id).is_some_and(|s| Arc::ptr_eq(s, stopper)) {
            stops.remove(id);
        }
    }

    /// What the shared end of a run reads of a task and the settings.
    pub(super) fn end_plan(&self, task: &Value) -> Plan {
        let settings = self.host.settings();
        let me = self.host.me();
        let list = |key: &str| match settings.get(key) {
            Some(Value::Arr(a)) => Some(a.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>()),
            _ => None,
        };
        Plan {
            id: word(task, "id").to_string(),
            decided_started_at: number(task, "startedAt"),
            branch: word(task, "branch").to_string(),
            program: String::new(),
            pre: Vec::new(),
            model: String::new(),
            effort: String::new(),
            last_file: String::new(),
            env: Vec::new(),
            take_heavy: matches!(settings.get("codex").and_then(|c| c.get("takeHeavy")), Some(Value::Bool(true))),
            file_cap: file_cap(task) as usize,
            handoff: !matches!(settings.get("handoff"), Some(Value::Bool(false))),
            username: me.0,
            home: me.1,
            never_send: list("neverSend").unwrap_or_default(),
            author: AUTHOR.iter().map(|a| (*a).to_string()).collect(),
            commands: list("commands").unwrap_or_else(|| COMMANDS.iter().map(|c| (*c).to_string()).collect()),
            base_check: settings.get("baseCheck").and_then(Value::as_str).map(str::to_string),
            claimed: true,
        }
    }

    /// The work folder of a run, under the worktrees root (`taskWorktree`, `resumeRef`).
    pub(super) fn work_folder(&self, task: &Value, lane: &str, short: &str) -> Result<Work, String> {
        let settings = self.host.settings();
        let (repo, _) = Self::project(&settings).map_err(|e| e.error)?;
        let folders = self.folders();
        let id = word(task, "id");
        let task = &self.salvaged(&folders, &repo, task).map_err(|e| e.error)?;
        let fetched = folders.fetch(&repo, &["--quiet", "--no-tags", "origin"]);
        if !fetched.ok() {
            eprintln!("[tasks] {id}: the fetch before the run failed: {}", head(&fetched.text(), 200));
        }
        let task_base = folders.task_base_ref(&repo, word(task, "base"));
        let old = word(task, "branch");
        let resume = resume_ref(self.git.as_ref(), &repo, old, word(task, "headSha"), word(task, "status") == "partial" && yes(task, "pushed"));
        let base = resume.unwrap_or_else(|| task_base.clone());
        let plain = old.strip_suffix("-partial").unwrap_or(old);
        let last = plain.rsplit_once("-r").and_then(|(_, n)| n.parse::<u32>().ok()).unwrap_or(1);
        // Named for who runs it now (`branchFor`): a task that moved goes on under the new agent's prefix.
        let stem = branch_for(id, word(task, "title"), word(task, "runBy")).map_err(|e| e.error)?;
        let attempt = if number(task, "startedAt").is_some() { last + 1 } else { 1 };
        let branch = if attempt > 1 { format!("{stem}-r{attempt}") } else { stem };
        if !valid_branch(&branch) || !branch.strip_prefix(short).is_some_and(|b| b.starts_with('/')) {
            return Err("Bad branch name.".into());
        }
        // A new run: what the watchdog said of the last one is over.
        locked(&self.off_task).remove(id);
        self.retire_earlier_tries(&folders, &repo, id, &base).map_err(|e| e.error)?;
        let made = match self.pool.take(&folders, &repo, lane, id, &branch, &base) {
            Some(made) => made,
            None => folders.create(&repo, head(&format!("{short}-{id}-{attempt}"), 60), &branch, &base)?,
        };
        let base_sha = folders.run_base_commit(&repo, &base, &task_base).unwrap_or_else(|_| made.base.clone());
        install_deps(self.host.programs().as_ref(), &made.path);
        let text = |p: &std::path::Path| p.to_str().map(str::to_string).ok_or_else(|| "the folder's path is not text".to_string());
        Ok(Work { path: text(&made.path)?, repo: text(&repo)?, branch: made.branch, base_sha })
    }

    /// `salvageCut`, before the next run of a task a restart cut off: what that run had done is committed on the
    /// branch's `-partial`, the task goes on from there and its next prompt says so. Answers the task as it is then.
    fn salvaged(&self, folders: &Folders<'_>, repo: &Path, task: &Value) -> Result<Value, Refusal> {
        let (id, cut, from) = (word(task, "id").to_string(), word(task, "cutOff").to_string(), word(task, "runBy").to_string());
        if cut.is_empty() {
            return Ok(task.clone());
        }
        let list = |key: &str| match task.get(key) {
            Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>(),
            _ => Vec::new(),
        };
        let (allowed, forbidden, me) = (list("allowedPaths"), list("forbiddenPaths"), self.host.me());
        // Only the paths and the secret scan are read from these.
        let rules = Rules { kind: "", check: "", allowed: &allowed, forbidden: &forbidden, file_cap: 0, third_party: None, base_check: None, commands: &[], project: None, username: me.0.as_deref(), home: me.1.as_deref() };
        let saved = salvage_cut(folders, repo, &id, &cut, word(task, "base"), &rules);
        if let Some((partial, _, commits)) = &saved {
            self.log_run(&id, "handoff", "info", vec![("commits", *commits as f64)], &format!("restart: {commits} commit(s) of the cut-off run kept on {partial}"));
        }
        let now = self.host.now();
        self.change(|st| {
            if let Some(t) = st.task_mut(&id) {
                t.retain(|(k, _)| k != "cutOff");
                if let Some((partial, head, _)) = &saved {
                    let note = "KesherAI restarted (an update or a restart) during the earlier run of this task. That run's changes so far are already committed in this branch: look at them first (git log, git diff against the base), keep what is right, and finish only what is left. Do not start over.";
                    let handoff = object(vec![("from", Value::text(&from)), ("to", Value::text(&from)), ("at", Value::number(now)), ("branch", Value::text(partial)), ("note", Value::text(note))]);
                    for (key, value) in [("branch", Value::text(partial)), ("headSha", Value::text(head)), ("handoff", handoff)] {
                        match t.iter_mut().find(|(k, _)| k == key) {
                            Some(slot) => slot.1 = value,
                            None => t.push((key.to_string(), value)),
                        }
                    }
                }
            }
            Ok(())
        })?;
        self.task(&id)
    }

    /// One Codex run on its own thread.
    pub(super) fn start_codex(&self, id: &str) -> Result<(), Refusal> {
        let Some(engine) = self.me.upgrade() else { return Ok(()) };
        let Some(tool) = self.host.codex() else { return self.not_started(id, "Codex is not available") };
        let Some(running) = self.host.begin_run() else { return self.not_started(id, "an update waits") };
        let task = self.task(id)?;
        let settings = self.host.settings();
        let codex = |key: &str, default: &str| settings.get("codex").and_then(|c| c.get(key)).and_then(Value::as_str).unwrap_or(default).to_string();
        // The task's own choice (`<model>@<effort>`) over the settings.
        let picked = word(&task, "model");
        let (model, effort) = picked.rsplit_once('@').filter(|(_, e)| ["low", "medium", "high"].contains(e)).map_or((picked, None), |(m, e)| (m, Some(e)));
        // `isCodexModel`: a set model Codex cannot run is never replaced by the settings' one.
        if pinned_model(&task).is_some() && !matches(rx!(r"^(?i-u:[a-z][a-z0-9_.:-]{1,60})$"), model) {
            return self.refuse_pinned(id, &pinned_reason(picked, "Codex לא מריץ אותו", "Codex does not run it"));
        }
        let model = if model.is_empty() || model.contains('/') { codex("model", MODEL) } else { model.to_string() };
        let effort = effort.map_or_else(|| codex("effort", EFFORT), str::to_string);
        // Stop is taken from here on: making the work folder fetches and installs, which takes a while.
        let stop = Arc::new(AtomicBool::new(false));
        let stopper: Stopper = {
            let stop = Arc::clone(&stop);
            Arc::new(move || stop.store(true, Ordering::SeqCst))
        };
        locked(&self.stops).insert(id.to_string(), Arc::clone(&stopper));
        let work = self.work_folder(&task, "codex", "codex");
        let seen = work.as_ref().ok().cloned();
        let folder = seen.as_ref().map(|w| w.path.clone()).unwrap_or_default();
        let repo = work.as_ref().map(|w| w.repo.clone()).unwrap_or_default();
        let now = self.host.now();
        let plan = Plan {
            program: tool.program.clone(),
            pre: tool.pre.clone(),
            model,
            effort,
            last_file: self.data.join(format!("codex-last-{id}-{now}.txt")).to_string_lossy().into_owned(),
            env: without_token(tool.env.clone(), std::env::var(TOKEN_ENV).ok()),
            ..self.end_plan(&task)
        };
        let limits = limits_for(number(&task, "maxMinutes").unwrap_or(0.0), number(&settings, "maxMinutes"), number(&settings, "stallMinutes"), number(&settings, "maxRequests"));
        let title = word(&task, "title").to_string();
        let zone = tool.zone;
        let second = self.second_for(&task, false, false);
        self.log_run(&plan.id, "run-start", "info", vec![("requests", 0.0)], "");
        std::thread::spawn(move || {
            let _running = running;
            let host = RunHost { engine: &engine, id: plan.id.clone(), title, work: Some(work), stop, over: Overseer::new(Guard::new(limits, &folder, false, now), second, now), stopped: None, looked: now, zone, verdict: Verdict::default(), tokens: 0.0, seen };
            engine.follow_codex(host, &plan, &repo);
            engine.over(&plan.id, &stopper);
        });
        Ok(())
    }

    /// Runs the task to its end and does what follows.
    fn follow_codex(&self, mut host: RunHost<'_>, plan: &Plan, repo: &str) {
        let id = plan.id.clone();
        let programs = self.host.programs();
        let mut runner = self.host.runner();
        let tools = Tools { git: self.git.as_ref(), programs: programs.as_ref() };
        let started = self.host.now();
        let outcome = run::run(&self.queue, &mut host, &tools, runner.as_mut(), plan);
        let verdict = Verdict { tokens: host.tokens, ..host.verdict };
        let done = match outcome {
            Ok(Outcome::Ended(ended)) => self.codex_ended(&id, plan, repo, started, &ended, &verdict),
            Ok(Outcome::NotStarted(why)) => self.dropped(&id, "Codex", why),
            Ok(Outcome::TakenOver) => self.dropped(&id, "Codex", "the task was taken over"),
            Err(why) => self.dropped(&id, "Codex", &why),
        };
        if let Err(e) = done {
            eprintln!("[tasks] {id}: the end of the run was not saved: {}", e.error);
        }
    }

    /// A run that wrote no end: its slot is free, and a task still `running` says why.
    pub(super) fn dropped(&self, id: &str, agent: &str, why: &str) -> Result<(), Refusal> {
        let now = self.host.now();
        let mut scheduler = locked(&self.scheduler);
        self.change(|st| {
            if st.tasks().iter().any(|t| word(t, "id") == id && word(t, "status") == "running") {
                scheduler.write_end(st, id, "failed", Some(&format!("{agent} could not run: {}", head(why, 200))), now);
            }
            scheduler.not_started(st, id, why);
            Ok(())
        })
    }

    /// After the end is in the file: the folder, the result file, the note, the trial report, the retry and the next.
    fn codex_ended(&self, id: &str, plan: &Plan, repo: &str, started: f64, ended: &Ended, verdict: &Verdict) -> Result<(), Refusal> {
        self.give_back(id, repo, ended)?;
        let next = self.decide(id, ended)?;
        self.board_end(id)?;
        self.write_result(id)?;
        self.design_after_run(id, ended, next.is_some());
        let task = self.task(id)?;
        let (status, note) = (word(&task, "status").to_string(), word(&task, "note").to_string());
        let icon = match status.as_str() {
            "done" => "✓",
            "deferred-quota" => "⏸",
            "partial" => "◐",
            _ => "✕",
        };
        let big = word(&task, "size") == "L" || number(&task, "maxFiles").is_some_and(|n| n > 15.0) || word(&task, "risk") == "high";
        // A task that was handed on says so on its own page.
        if next.is_none() {
            self.host.note(&object(vec![
            ("notify", Value::Str(format!("{icon} {id} {}", end_word(&status, &note)))),
            ("body", Value::Str(end_body(&task))),
            ("path", Value::Str(format!("#/task-inbox/{id}"))),
            ("ref", Value::Str(format!("agy-{id}"))),
            ("kind", Value::text(if status == "done" { "run-done" } else { "run-failed" })),
            ("phone", Value::Bool(big)),
            ("category", Value::text(if big { "bigTasks" } else { "smallTasks" })),
            ]));
        }
        let was = word(&task, "runBy").to_string();
        let order = self.failover_order();
        let now = self.host.now();
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        let user_stop = note.starts_with(USER_STOP);
        let why = match () {
            () if user_stop => Some("stop"),
            () if ended.privacy => Some("privacy"),
            () if verdict.auth => Some("auth"),
            () if verdict.held => Some("busy"),
            () if verdict.server => Some("server"),
            () => None,
        };
        let handoff = verdict.server.then(|| self.cut_note(&task, now));
        let actions = {
            let mut scheduler = locked(&self.scheduler);
            self.change(|st| {
                if verdict.tokens > 0.0 {
                    st.count(Day::Codex, "tokens", verdict.tokens, now);
                }
                if let Some(until) = verdict.limit {
                    scheduler.usage_limit(st, "codex", until, now);
                }
                if verdict.held {
                    scheduler.codex_one_at_a_time(now + SERIAL_MS);
                }
                let members = st.parts().1;
                if let Some(t) = members.iter_mut().find(|t| word(t, "id") == id) {
                    remember(t, now);
                    match () {
                        () if verdict.limit.is_some() && word(t, "status") == "deferred-quota" => set(t, "retryAt", Value::number(verdict.limit.unwrap_or(now))),
                        () if verdict.held && word(t, "status") == "deferred-quota" => set(t, "retryAt", Value::number(now + CODEX_HELD_MS)),
                        () => {}
                    }
                    match &handoff {
                        Some(handoff) => set(t, "handoff", handoff.clone()),
                        None => unset(t, "serverDrops"),
                    }
                }
                if user_stop {
                    scheduler.stopped_by_user(id);
                }
                if verdict.server {
                    self.server_cut(&mut scheduler, st, id, &Cut { settings: &settings, facts: &facts, order: &order });
                } else if next.is_none() {
                    let rooms = self.rooms(&scheduler, st, &settings, &facts, &was);
                    scheduler.retry_later(st, &settings, &facts, id, &rooms, &order);
                }
                // As the app logs it: with the status the retry or the hand-off left.
                let left = match () {
                    () if next.is_some() => "handed-off".to_string(),
                    () if verdict.server => status.clone(),
                    () => st.task(id).and_then(|t| t.get("status")).and_then(Value::as_str).map_or_else(|| status.clone(), str::to_string),
                };
                let logged = if verdict.limit.is_some() { "rate-limited" } else if left == "deferred-quota" { "failed" } else { &left };
                let mut row = vec![("at", Value::number(now)), ("id", Value::text(id)), ("model", Value::text(if plan.model.is_empty() { "codex" } else { &plan.model })), ("status", Value::text(logged)), ("ms", Value::number((now - started).max(0.0)))];
                if let Some(why) = why {
                    row.push(("why", Value::text(why)));
                }
                let top = st.parts().0;
                let mut log = match top.iter().find(|(k, _)| k == "codexLog") {
                    Some((_, Value::Arr(a))) => a.clone(),
                    _ => Vec::new(),
                };
                log.push(object(row));
                let log = Value::Arr(log.split_off(log.len().saturating_sub(200)));
                match top.iter_mut().find(|(k, _)| k == "codexLog") {
                    Some(slot) => slot.1 = log,
                    None => top.push(("codexLog".into(), log)),
                }
                st.used(Day::Codex, now);
                scheduler.ended(st, &settings, &facts, id);
                Ok(())
            })?;
            scheduler.take_actions()
        };
        self.follow_end(id, &was, next, actions)
    }

    /// The end of every run's follow-up: what the scheduler left, then the hand-off or the move's line, then the next.
    pub(super) fn follow_end(&self, id: &str, was: &str, next: Option<&str>, actions: Vec<Action>) -> Result<(), Refusal> {
        self.act(actions)?;
        match next {
            Some(to) => self.hand_on(id, to),
            None => {
                self.tell_failed_on_most(id)?;
                self.tell_move(id, was);
                self.pump_coder()
            }
        }
    }

    /// A task that failed on three executors and that nothing will run again is told to the lead chat, once
    /// (`sendFailedOnMost`).
    pub(super) fn tell_failed_on_most(&self, id: &str) -> Result<(), Refusal> {
        let settings = self.host.settings();
        if !settings.get("leadAlerts").is_some_and(|l| yes(l, "on")) {
            return Ok(());
        }
        let task = self.task(id)?;
        let on: Vec<&str> = match task.get("failedOn") {
            Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        };
        if word(&task, "status") != "failed" || number(&task, "retryAt").is_some_and(|at| at != 0.0) || on.len() < 3 {
            return Ok(());
        }
        if !locked(&self.told_lead).insert(format!("most:{id}")) {
            return Ok(());
        }
        let failure = task.get("failure");
        let why = match failure.map(|f| (word(f, "code"), word(f, "detail"))) {
            Some((code, "")) if !code.is_empty() => code.to_string(),
            Some((code, detail)) if !code.is_empty() => format!("{code} - {detail}"),
            _ => "failed".to_string(),
        };
        let text = format!(
            "Task {id} \"{}\" failed on {} executors ({}) and nothing will run it again. Last: {}",
            head(word(&task, "title"), 80),
            on.len(),
            on.join(", "),
            head(&why, 140)
        );
        self.host.for_claude("failed-on-most-providers", &text);
        Ok(())
    }

    /// What the next run is told after the provider's server cut this one (`serverDropped`).
    fn cut_note(&self, task: &Value, now: f64) -> Value {
        let branch = word(task, "branch");
        let kept = if yes(task, "pushed") && branch.ends_with("-partial") { branch } else { "" };
        let (username, home) = self.host.me();
        let guard = Context { username, home, never_send: Vec::new(), windows: None };
        let drops = number(task, "serverDrops").unwrap_or(0.0) as u32 + 1;
        // A note that holds what may not be sent is left out; the run then starts from the task alone.
        let note = server_drop_note(drops, kept, word(task, "summary"), word(task, "acceptance"), &guard).unwrap_or_default();
        let who = word(task, "runBy");
        let mut members = vec![("from", Value::text(who)), ("to", Value::text(who)), ("at", Value::number(now))];
        if !kept.is_empty() {
            members.push(("branch", Value::text(kept)));
        }
        members.push(("note", Value::Str(note)));
        object(members)
    }

    /// Stop: the running agent is ended and the task says so.
    pub(super) fn stop(&self, id: &str) -> bool {
        let Some(stop) = locked(&self.stops).get(id).cloned() else { return false };
        locked(&self.scheduler).stopped_by_user(id);
        stop();
        true
    }

    /// The note on temporary items left behind.
    pub(super) fn leftovers(&self) -> Option<String> {
        super::leftovers::leftovers_note(&self.host.temp_dir()?, std::time::SystemTime::now())
    }

    /// Stops every run.
    pub(super) fn stop_all(&self) {
        let ids: Vec<String> = locked(&self.stops).keys().cloned().collect();
        for id in ids {
            self.stop(&id);
        }
    }

    /// How many runs are going.
    pub fn running(&self) -> usize {
        locked(&self.stops).len()
    }
}

/// `rememberFail`: what failed last, and the executors that failed this task.
pub(super) fn remember(t: &mut Value, now: f64) {
    let status = word(t, "status").to_string();
    if status == "done" {
        unset(t, "lastFail");
        unset(t, "failedOn");
        return;
    }
    let note = head(word(t, "note"), 400).to_string();
    let note = if note.is_empty() { status.clone() } else { note };
    set(t, "lastFail", object(vec![("at", Value::number(now)), ("status", Value::text(&status)), ("note", Value::Str(note))]));
    let who = word(t, "runBy").to_string();
    let by_user = t.get("failure").is_some_and(|f| word(f, "side") == "user");
    if ["failed", "partial", "deferred-quota", "declined", "skipped"].contains(&status.as_str()) && !by_user {
        let mut on = match t.get("failedOn") {
            Some(Value::Arr(a)) => a.clone(),
            _ => Vec::new(),
        };
        if !on.iter().any(|v| v.as_str() == Some(&who)) {
            on.push(Value::Str(who));
            set(t, "failedOn", Value::Arr(on.split_off(on.len().saturating_sub(10))));
        }
    }
}
