//! The engine's Claude Code runs: the start, the run guard and caps, Stop, the usage limit and the end, as
//! `runClaudeTask` of packages/core/src/inbox-runner.ts: change them together. The Run ask, the limits that hold a start
//! and the move to another executor are the scheduler's.

use crate::tasks::failover::{is_claude_model_id, pinned_model, pinned_reason};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::agy::EndHost;
use super::runs::{end_body, end_word, number, object, remember, Stopper, COMMANDS, LOOK_MS};
use super::watchdog::{changed_files, Overseer};
use super::{locked, set, unset, word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::claude_run::{
    claude_args, claude_env, head, merge_claude_limit, pick_claude_model, read_claude_quota, write_claude_settings, ClaudeCapWatch, ClaudeCaps,
    ClaudeEvent, ClaudeRun, ClaudeRunEnd, ClaudeWatcher, Cli, Order,
};
use crate::tasks::prompt::agent_prompt;
use crate::tasks::run::{self, finish_run, Said, Tools, Work, USER_STOP};
use crate::tasks::schedule::{Began, Check, Settings, Window};
use crate::tasks::state::{Day, Refusal};
use crate::tasks::{policy::scan_diff, sensitivity};
use crate::tasks::watch::{limits_for, stop_note, Guard, Limits, Stopped};
use crate::tasks::worktree::finish::resume_ref;

/// A usage limit with no time said ends after this (`OPENCODE_LIMIT_MS`).
const LIMIT_MS: f64 = 5.0 * 3_600_000.0;

/// Claude Code as this PC has it.
#[derive(Debug, Clone)]
pub struct ClaudeTool {
    /// How to start it.
    pub cli: Cli,
    /// The last install and sign-in check.
    pub check: Check,
    /// The environment a run starts from; billing variables and kesherd's own token are taken out.
    pub env: Vec<(String, String)>,
    /// KesherAI's own folder for Claude Code: the settings, the hook and the quota file.
    pub dir: PathBuf,
    /// The `node` that runs the status line and the safety hook.
    pub node: String,
}

impl ClaudeTool {
    /// The 5-hour and weekly windows as last read.
    pub(super) fn windows(&self) -> (Option<Window>, Option<Window>) {
        let quota = read_claude_quota(&self.dir.join("quota.json")).unwrap_or_default();
        let of = |w: Option<crate::tasks::claude_run::Window>| w.map(|w| Window { used: w.used_percentage, resets_at: w.resets_at });
        (of(quota.five_hour), of(quota.seven_day))
    }
}

/// Follows one run: the guard, the caps, Stop, and what the run writes on its task.
struct Watch<'a> {
    engine: &'a TaskEngine,
    id: String,
    started_at: f64,
    effort: String,
    work: Work,
    over: Overseer,
    /// Results seen and hints sent: the run takes a message while the first is not past the second.
    results: u32,
    hints: u32,
    limits: Limits,
    looked: f64,
    caps: ClaudeCapWatch,
    stop: Arc<AtomicBool>,
    /// Claude Code's own reading of the usage windows.
    quota: PathBuf,
    /// Why KesherAI stopped it: the guard's note, or a cap's.
    halted: Option<String>,
    stuck: bool,
}

impl Watch<'_> {
    /// Changes the task while it is still this run's.
    fn write(&self, change: impl FnOnce(&mut Value)) {
        let mut seen = None;
        let written = self.engine.queue.change(&self.id, |t| {
            if word(t, "status") != "running" || word(t, "runBy") != "claude" || number(t, "startedAt") != Some(self.started_at) {
                return false;
            }
            change(t);
            seen = Some(t.clone());
            true
        });
        match (written, seen) {
            (Ok(true), Some(task)) => self.engine.host.changed(&task),
            (Err(e), _) => eprintln!("[tasks] {}: could not save the run's step: {e}", self.id),
            _ => {}
        }
    }

    fn halt(&mut self, stopped: Stopped) {
        if self.halted.is_none() {
            if let Some(line) = &stopped.log {
                self.engine.watch_log(&self.id, line);
            }
        }
        if self.halted.is_none() {
            let why = stop_note(stopped.reason, &self.limits);
            self.engine.log_at_step(&self.id, "stop", "warning", &why);
            self.halted = Some(why);
        }
    }
}

impl ClaudeWatcher for Watch<'_> {
    fn event(&mut self, event: &ClaudeEvent) {
        if let ClaudeEvent::Init(Some(model)) = event {
            let effort = if self.effort.is_empty() { String::new() } else { format!(" · {}", self.effort) };
            let used = format!("Claude Code · {model}{effort}");
            self.write(|t| set(t, "modelUsed", Value::Str(used)));
        }
        // The windows the run reports are kept at once: what starts next is held by them.
        if matches!(event, ClaudeEvent::Limit { .. }) {
            if let Err(e) = merge_claude_limit(&self.quota, event, self.engine.host.now()) {
                eprintln!("[tasks] {}: the usage windows were not saved: {e}", self.id);
            }
        }
        if matches!(event, ClaudeEvent::Result { .. }) {
            self.results += 1;
        }
        if let Some(why) = self.caps.feed(event) {
            if self.halted.is_none() {
                self.engine.log_at_step(&self.id, "stop", "warning", &why);
                self.halted = Some(why);
            }
        }
        if let ClaudeEvent::Step { tool, args, .. } = event {
            let now = self.engine.host.now();
            if let Some(stopped) = self.over.step(tool, args, now) {
                self.halt(stopped);
            }
            self.write(|t| set(t, "steps", Value::number(number(t, "steps").unwrap_or(0.0) + 1.0)));
        }
    }

    fn poll(&mut self) -> Option<Order> {
        if self.stop.load(Ordering::SeqCst) {
            return Some(Order::Stop);
        }
        if self.halted.is_none() {
            let takes = self.results <= self.hints;
            let (hint, stopped) = self.engine.heed(&self.id, &mut self.over, takes);
            if let Some(stopped) = stopped {
                self.stuck = true;
                self.halt(stopped);
            } else if let Some(hint) = hint {
                self.hints += 1;
                return Some(Order::Hint(hint));
            }
        }
        let now = self.engine.host.now();
        if self.halted.is_none() && now - self.looked >= LOOK_MS {
            self.looked = now;
            let (git, work) = (Arc::clone(&self.engine.git), self.work.clone());
            let quiet = self.engine.host.game_running();
            let stopped = self.over.tick(now, quiet, &mut || work.fingerprint(git.as_ref()), &mut || changed_files(git.as_ref(), std::path::Path::new(&work.path)));
            if let Some(stopped) = stopped {
                self.stuck = true;
                self.halt(stopped);
            }
        }
        self.halted.is_some().then_some(Order::Stop)
    }
}

/// What one start decided.
struct Started {
    work: Work,
    at: f64,
    model: String,
    effort: String,
    max_turns: f64,
}

impl TaskEngine {
    /// Whether the run's hint may be asked of a service that may train: a small, low-risk task with a clean prompt.
    fn hint_may_train(&self, settings: &Value, task: &Value, prompt: &str) -> bool {
        let may = !matches!(settings.get("opencode").and_then(|o| o.get("freeTrainingOk")), Some(Value::Bool(false)));
        let facts = crate::tasks::schedule::sensitivity_task(task);
        let sized = sensitivity::Task { size: sensitivity::task_size(&facts), ..facts };
        let me = self.host.me();
        let added: Vec<String> = prompt.split('\n').map(|l| format!("+{l}")).collect();
        may && sensitivity::safe_for_training(&sized, &["S"]).is_ok() && scan_diff(&added.join("\n"), me.0.as_deref(), me.1.as_deref()).is_empty()
    }

    /// Starts the Claude Code task the scheduler claimed: its work folder, then the run on its own thread.
    pub(super) fn start_claude(&self, id: &str) -> Result<(), Refusal> {
        let Some(engine) = self.me.upgrade() else { return Ok(()) };
        let Some(tool) = self.host.claude() else { return self.not_started(id, "Claude Code is not available") };
        let Some(running) = self.host.begin_run() else { return self.not_started(id, "an update waits") };
        let task = self.task(id)?;
        if let Some(pin) = pinned_model(&task).filter(|m| !is_claude_model_id(m)) {
            return self.refuse_pinned(id, &pinned_reason(pin, "Claude Code לא מריץ אותו", "Claude Code does not run it"));
        }
        self.host.changed(&task);
        // Stop is taken from here on: making the work folder fetches and installs, which takes a while.
        let stop = Arc::new(AtomicBool::new(false));
        let stopper: Stopper = {
            let stop = Arc::clone(&stop);
            Arc::new(move || stop.store(true, Ordering::SeqCst))
        };
        locked(&self.stops).insert(id.to_string(), Arc::clone(&stopper));
        let settings = self.host.settings();
        let repo = PathBuf::from(word(&settings, "repo"));
        let resume = resume_ref(self.git.as_ref(), &repo, word(&task, "branch"), word(&task, "headSha"), word(&task, "status") == "partial" && yes(&task, "pushed"));
        let work = match self.work_folder(&task, "claude", "claude") {
            Ok(work) => work,
            Err(why) => {
                self.over(id, &stopper);
                self.not_started(id, &why)?;
                let now = self.host.now();
                let note = if stop.load(Ordering::SeqCst) { USER_STOP.to_string() } else { format!("Could not make the work folder: {}", head(&why, 200)) };
                let scheduler = locked(&self.scheduler);
                return self.change(|st| {
                    scheduler.write_end(st, id, "failed", Some(&note), now);
                    Ok(())
                });
            }
        };
        let claude = settings.get("claude");
        let text = |key: &str| claude.and_then(|c| c.get(key)).and_then(Value::as_str);
        let (model, effort) = pick_claude_model(
            &task,
            text("model").unwrap_or("sonnet"),
            text("effort").unwrap_or("medium"),
            !matches!(claude.and_then(|c| c.get("cheapSmall")), Some(Value::Bool(false))),
        );
        let max_turns = claude.and_then(|c| number(c, "maxTurns")).unwrap_or(80.0);
        let used = ["Claude Code", model.as_str(), effort.as_str()].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(" · ");
        let now = self.host.now();
        let resume = resume.map(|r| r.trim_start_matches("refs/heads/").trim_start_matches("refs/remotes/origin/").to_string());
        {
            let mut scheduler = locked(&self.scheduler);
            self.change(|st| {
                scheduler.began(st, id, &Began { branch: work.branch.clone(), base_sha: work.base_sha.clone(), model_used: Some(used), resume }, now);
                Ok(())
            })?;
        }
        let task = self.task(id)?;
        self.host.changed(&task);
        self.host.note(&object(vec![
            ("notify", Value::text(self.he_unless_english("✳ Claude Code התחיל משימה", "✳ Claude Code started a task"))),
            ("body", Value::text(word(&task, "title"))),
            ("path", Value::Str(format!("#/task-inbox/{id}"))),
            ("phone", Value::Bool(true)),
            ("category", Value::text("bigTasks")),
            ("ref", Value::Str(format!("agy-{id}"))),
        ]));
        let started = Started { work, at: now, model, effort, max_turns };
        let id = id.to_string();
        std::thread::spawn(move || {
            let _running = running;
            if let Err(why) = engine.follow_claude(&id, &tool, &started, stop) {
                eprintln!("[tasks] {id}: the run's end was not saved: {why}");
                if let Err(e) = engine.dropped(&id, "Claude Code", &why) {
                    eprintln!("[tasks] {id}: {}", e.error);
                }
            }
            engine.over(&id, &stopper);
        });
        Ok(())
    }

    fn follow_claude(&self, id: &str, tool: &ClaudeTool, started: &Started, stop: Arc<AtomicBool>) -> Result<(), String> {
        let settings = self.host.settings();
        let task = self.task(id).map_err(|e| e.error)?;
        let repo = PathBuf::from(word(&settings, "repo"));
        let has_file = |p: &str| repo.join(p).exists();
        let prompt = agent_prompt(&task, &started.work.branch, word(&settings, "baseCheck"), &has_file);
        let commands: Vec<String> = match settings.get("commands") {
            Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => COMMANDS.iter().map(|c| (*c).to_string()).collect(),
        };
        let claude = settings.get("claude");
        let cap = |key: &str, default: f64| claude.and_then(|c| number(c, key)).unwrap_or(default);
        let limits = limits_for(number(&task, "maxMinutes").unwrap_or(0.0), number(&settings, "maxMinutes"), number(&settings, "stallMinutes"), number(&settings, "maxRequests"));
        let mut watch = Watch {
            engine: self,
            id: id.to_string(),
            started_at: started.at,
            effort: started.effort.clone(),
            over: Overseer::new(Guard::new(limits, &started.work.path, false, started.at), self.second_for(&task, true, self.hint_may_train(&settings, &task, &prompt)), started.at),
            results: 0,
            hints: 0,
            work: started.work.clone(),
            limits,
            quota: tool.dir.join("quota.json"),
            looked: started.at,
            caps: ClaudeCapWatch::new(ClaudeCaps { max_tokens: cap("maxTokens", 0.0), same_failure_stop: cap("sameFailureStop", 2.0) as u32 }, &commands),
            stop: Arc::clone(&stop),
            halted: None,
            stuck: false,
        };
        self.log_run(id, "run-start", "info", vec![("requests", 0.0)], "");
        let out = if stop.load(Ordering::SeqCst) {
            ClaudeRunEnd { code: Some(-1), stderr: "Stopped before Claude Code started.".into(), ..ClaudeRunEnd::default() }
        } else {
            match write_claude_settings(&tool.dir, &tool.node) {
                Ok(written) => {
                    let token = std::env::var(crate::protocol::TOKEN_ENV).ok();
                    let env = super::runs::without_token(claude_env(&tool.env, false), token);
                    let args = claude_args(&written.settings.to_string_lossy(), &commands, &started.model, &started.effort, started.max_turns);
                    self.host.run_claude(ClaudeRun { cli: &tool.cli, cwd: &started.work.path, args, env, prompt: &prompt }, &mut watch)
                }
                Err(e) => ClaudeRunEnd { code: Some(-1), stderr: e, ..ClaudeRunEnd::default() },
            }
        };
        let (halted, stuck) = (watch.halted.take(), watch.stuck);
        self.claude_ended(id, tool, started, &out, stop.load(Ordering::SeqCst), halted, stuck)
    }

    /// The tally, the usage limit, the shared end of a run and what follows it.
    #[allow(clippy::too_many_arguments)]
    fn claude_ended(&self, id: &str, tool: &ClaudeTool, started: &Started, out: &ClaudeRunEnd, user_stop: bool, halted: Option<String>, stuck: bool) -> Result<(), String> {
        let text = out.result.as_ref().map(|r| r.1.as_str()).unwrap_or_default();
        let ok = out.result.as_ref().is_some_and(|r| r.0);
        let now = self.host.now();
        let limited = !user_stop && halted.is_none() && out.limit.is_some();
        // The reset the program said, else the quota file's full window, else 5 hours (estimated).
        let limit = limited.then(|| {
            let (five, week) = tool.windows();
            let full = [five, week].into_iter().flatten().filter(|w| w.resets_at > now && w.used >= 99.0).map(|w| w.resets_at).fold(None, |a: Option<f64>, b| Some(a.map_or(b, |a| a.max(b))));
            let said = out.limit.flatten();
            (said.or(full).unwrap_or(now + LIMIT_MS), said.is_none() && full.is_none())
        });
        let turns = started.max_turns;
        let why = match () {
            () if limit.is_some() => {
                let (until, estimated) = limit.unwrap_or_default();
                format!("Claude's usage limit was reached; it can run again at {}{}.", crate::tasks::schedule::iso(until), if estimated { " (estimated)" } else { "" })
            }
            () if user_stop => USER_STOP.to_string(),
            () if halted.is_some() => halted.clone().unwrap_or_default(),
            () if out.result.as_ref().and_then(|r| r.2.as_deref()) == Some("error_max_turns") => format!("Stopped at the turn cap ({turns} turns). Split the task into a narrower one, or raise the cap in Settings › Task inbox › Claude Code."),
            () if !ok => {
                let said = [text, out.stderr.as_str()].into_iter().find(|s| !s.is_empty()).map_or_else(|| format!("exit code {}", out.code.map_or_else(|| "null".into(), |c| c.to_string())), str::to_string);
                format!("Claude Code failed: {}", head(&said, 300))
            }
            () => String::new(),
        };
        let trimmed = text.trim();
        let summary: String = trimmed.chars().skip(trimmed.chars().count().saturating_sub(2000)).collect();
        {
            let mut scheduler = locked(&self.scheduler);
            self.change(|st| {
                if out.tokens > 0.0 {
                    st.count(Day::Claude, "tokens", out.tokens, now);
                }
                if let Some(u) = out.usage.filter(|u| u.cache_read > 0.0) {
                    st.count(Day::Claude, "cacheRead", u.cache_read, now);
                }
                if let Some((until, _)) = limit {
                    scheduler.usage_limit(st, "claude", until, now);
                }
                if let Some(t) = st.task_mut(id) {
                    if let Some(u) = out.usage {
                        let fields = [("input", u.input), ("cacheRead", u.cache_read), ("cacheWrite", u.cache_write), ("output", u.output), ("turns", u.turns)];
                        t.retain(|(k, _)| k != "tokenUse");
                        t.push(("tokenUse".into(), object(fields.into_iter().map(|(k, n)| (k, Value::number(n))).collect())));
                    }
                    t.retain(|(k, _)| k != "summary");
                    if !summary.is_empty() {
                        t.push(("summary".into(), Value::text(&summary)));
                    }
                }
                Ok(())
            })
            .map_err(|e| e.error)?;
        }
        if limit.is_some() {
            let said = if text.is_empty() { out.stderr.as_str() } else { text };
            self.log_at_step(id, "quota", "warning", head(said, 160));
        }
        let task = self.task(id).map_err(|e| e.error)?;
        let programs = self.host.programs();
        let tools = Tools { git: self.git.as_ref(), programs: programs.as_ref() };
        let plan = self.end_plan(&task);
        let mut host = EndHost { engine: self, id };
        self.host.changed(&task);
        let said = Said { by: "claude", ok: ok && !user_stop && halted.is_none() && !limited, why, quota: limited, limited, stuck };
        let ended = match finish_run(&self.queue, &mut host, &tools, &plan, &started.work, started.at, said)? {
            run::Outcome::Ended(ended) => ended,
            _ => return self.dropped(id, "Claude Code", "the task was taken over").map_err(|e| e.error),
        };
        self.after_claude(id, &started.work.repo, &ended, user_stop).map_err(|e| e.error)
    }

    /// After the end is in the file: the folder, the result file, the note, the retry and the next.
    fn after_claude(&self, id: &str, repo: &str, ended: &run::Ended, user_stop: bool) -> Result<(), Refusal> {
        self.give_back(id, repo, ended)?;
        let next = self.decide(id, ended)?;
        self.board_end(id)?;
        // A task that stays for its next run has no result yet.
        if word(&self.task(id)?, "status") != "waiting" {
            self.write_result(id)?;
        }
        self.design_after_run(id, ended, next.is_some());
        let task = self.task(id)?;
        let (status, note) = (word(&task, "status").to_string(), word(&task, "note").to_string());
        let icon = match status.as_str() {
            "done" => "✓",
            "deferred-quota" => "⏸",
            "partial" => "◐",
            _ => "✕",
        };
        if next.is_none() {
            self.host.note(&object(vec![
                ("notify", Value::Str(format!("{icon} Claude Code {}", if status == "waiting" { "waiting" } else { end_word(&status, &note) }))),
                ("body", Value::Str(end_body(&task))),
                ("path", Value::Str(format!("#/task-inbox/{id}"))),
                ("ref", Value::Str(format!("agy-{id}"))),
                ("kind", Value::text(if status == "done" { "run-done" } else { "run-failed" })),
                ("phone", Value::Bool(true)),
                ("category", Value::text("bigTasks")),
            ]));
        }
        let was = word(&task, "runBy").to_string();
        let order = self.failover_order();
        let now = self.host.now();
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        let actions = {
            let mut scheduler = locked(&self.scheduler);
            self.change(|st| {
                if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                    remember(t, now);
                    unset(t, "serverDrops");
                }
                if user_stop {
                    scheduler.stopped_by_user(id);
                }
                if next.is_none() {
                    let rooms = self.rooms(&scheduler, st, &settings, &facts, &was);
                    scheduler.retry_later(st, &settings, &facts, id, &rooms, &order);
                }
                scheduler.ended(st, &settings, &facts, id);
                Ok(())
            })?;
            scheduler.take_actions()
        };
        self.follow_end(id, &was, next, actions)
    }
}
