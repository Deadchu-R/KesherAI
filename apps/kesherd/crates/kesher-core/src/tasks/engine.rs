//! The task engine behind the routes (WORK_PARTS TR10, K104), over the libraries of TR2-TR6, TR13 and TR14: change it
//! together with packages/core/src/inbox-runner.ts.
//!
//! **Built:** the start-up recovery of a file a killed engine left, the look at the inbox branch (new task files become
//! tasks, `replaces`, result files), the user's actions (add, release, priority, category, model, paths, only-this,
//! skip, already built, out of the queue, reassign, the remembered step rules), the result files and the inbox branch's
//! batched commits, the runs of Codex, Claude Code, Antigravity and OpenCode Go with their asks and hand-offs, the
//! timers and the work loop, the move off a spent executor, and the reviews.
//!
//! What is missing is listed in docs/KESHERD.md ("The task engine"). Only a kesherd started with `--task-engine` seats
//! this engine; the app's runner stays the one in use (TR11).

mod agy;
mod app_loops;
mod app_reads;
mod asks;
mod burst;
mod claim;
mod claude;
mod coder;
mod sent;
mod design;
mod design_plan;
mod failover;
mod handoff;
mod host;
mod idle;
mod leftovers;
mod programs;
mod repair;
mod research;
pub(crate) mod review;
mod run_log;
mod runs;
mod chat_code;
mod preview;
mod free;
mod savings;
mod seat;
mod server_cut;
mod relay;
mod space;
mod tenure;
mod stale;
mod tidy;
mod timers;
mod watchdog;
mod work_loop;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

pub use claude::ClaudeTool;
pub use coder::{Board, Coder};
pub use research::{NoReport, Researcher};
pub(crate) use host::chosen;
pub use host::{AppHost, ENGINE_SETTING};
pub use review::Helpers;
pub use runs::{Agents, CodexTool};
pub use seat::{seat_app_engine, take_seat, AppGit, Seat, TICK};
pub use tenure::Tenure;

use super::agy_run::Control;
use super::api::{QueueExecutor, TaskLines};
use super::engine_api::{Call, Engine};
use super::outcome::search_retry_due;
use super::policy::scan_diff;
use super::queue_file::QueueFile;
use super::schedule::{How, Scheduler};
use super::sensitivity::{safe_for_relay, task_sensitivity};
use super::state::{day, max_id_of_day, Day, NewTask, Refusal, State};
use super::task_file::{self, Defaults, Spec};
use super::views::{summarize_failures, FailureRow, Summary, SIDES};
use super::worktree::pool::Pool;
use super::worktree::{cut, valid_branch, Folders, Git};
use crate::json::Value;

/// How often a look sweeps the work folders.
const SWEEP_EVERY_MS: f64 = 3.0 * 3_600_000.0;

/// The note of a task the restart cut off, by whether its executor takes it again by itself.
const CUT_AGAIN: &str = "KesherAI restarted during the run; it starts again by itself and continues from what it had done.";
const CUT_WAITS: &str = "KesherAI restarted during the run; it is back in line — press Run again (it continues from what it had done).";
const LINE_CLEARED: &str = "The queue was cleared when KesherAI restarted; press Run again.";
const MOVING: &str = "Moving to a chat…";
const NOT_HERE: &str = "This part of the task inbox is not in kesherd yet. Switch the task runner back to the app to use it.";

/// What the engine asks of its host: the app's copy of the settings, the clock, the notes it shows and its programs.
pub trait Host: Agents + Send + Sync {
    /// The inbox settings as the app sends them.
    fn settings(&self) -> Value;
    /// The worktrees folder the app names now; `None`: the one the engine started with.
    fn worktrees_root(&self) -> Option<PathBuf> {
        None
    }
    /// How long after a first new task the others join its push (`burstMs`); 0: each is told at once.
    fn burst_ms(&self) -> f64 {
        0.0
    }
    /// Now, ms since 1970.
    fn now(&self) -> f64;
    /// A note for the user.
    fn notify(&self, title: &str, body: &str);
    /// A note with where it leads and how it is sent: `notify` (the title), `body` and the app's note fields.
    fn note(&self, note: &Value) {
        self.notify(word(note, "notify"), word(note, "body"));
    }
    /// A message for the lead chat (`forClaude`).
    fn for_claude(&self, _kind: &str, _text: &str) {}

    /// The app's research writer; none without the app.
    fn researcher(&self) -> Option<Arc<dyn Researcher>> {
        None
    }

    /// A finished research report for the research library, which the app keeps.
    fn save_report(&self, _name: &str, _text: &str) {}
    /// A run wrote its task.
    fn changed(&self, _task: &Value) {}
    /// Run asks that are no longer open (`asksClosed`).
    fn asks_closed(&self, _requests: &[String]) {}
    /// A message ask's answer: `allow`, `deny` or `timeout` (`messageAnswered`).
    fn message_answered(&self, _request: &str, _answer: &str) {}
    /// The interface is in English by the user's choice.
    fn english(&self) -> bool {
        false
    }
    /// The interface is in Hebrew.
    fn hebrew(&self) -> bool {
        false
    }
    /// This computer's name in the shared claim list, the app's own, so either one knows the other's claims; without it
    /// nothing starts while the list is in use.
    fn claim_holder(&self) -> Option<String> {
        None
    }
    /// Self-work is off: nothing is added to the local model's line.
    fn self_work_down(&self) -> bool {
        false
    }
    /// A game runs now: the local model is not asked for.
    /// Whether a game or a heavy program holds this PC now.
    fn pc_busy(&self) -> bool {
        false
    }
    fn game_running(&self) -> bool {
        false
    }
    /// What the page shows of the PC (`InboxBusy`).
    fn busy_view(&self) -> Value {
        let mut reasons = Vec::new();
        if self.pc_busy() {
            reasons.push(Value::text("the computer is busy"));
        }
        Value::Obj(vec![("free".into(), Value::Bool(reasons.is_empty())), ("reasons".into(), Value::Arr(reasons))])
    }
    /// The Gemini code queue changed: the app publishes its outbox again.
    fn chat_code_changed(&self) {}
    /// Opens the chat a task is handed to; its title.
    fn open_chat(&self, _id: &str) -> Result<String, String> {
        Err("No chat can be opened here.".to_string())
    }
    /// The Designs tab's proposals (`{id, screen, state}` each); none when they cannot be read.
    fn design_proposals(&self) -> Vec<Value> {
        Vec::new()
    }
    /// This computer's clock minus UTC, in minutes.
    fn zone(&self) -> f64 {
        0.0
    }
    /// The owner lock a seated engine works under; `None` for an engine nothing shares a queue file with (tests).
    fn tenure(&self) -> Option<Arc<Tenure>> {
        None
    }
    /// The user's name and home folder, which no file of the inbox branch may show.
    fn me(&self) -> (Option<String>, Option<String>) {
        (None, None)
    }
}

/// The engine: the queue file of one data folder and the project its settings name.
pub struct TaskEngine {
    host: Arc<dyn Host>,
    git: Arc<dyn Git + Send + Sync>,
    worktrees_root: Option<PathBuf>,
    queue: QueueFile,
    scheduler: Mutex<Scheduler>,
    /// The messages of the inbox files written and not yet committed; held through a write and a commit.
    commits: Mutex<timers::Batch>,
    /// New tasks not pushed yet.
    burst: Mutex<burst::Burst>,
    /// The data folder.
    data: PathBuf,
    /// The claims this engine took.
    claims: claim::Claims,
    /// The reused work folders.
    pool: Pool,
    /// What the watchdog saw off-task, by task, with the start of the run it saw.
    off_task: Mutex<HashMap<String, (f64, String)>>,
    /// Stop, per running task.
    stops: Mutex<HashMap<String, runs::Stopper>>,
    /// The task the app runs now for each agent (`coder.rs`): agent, task.
    coding: Mutex<Vec<(String, String)>>,
    /// The hold on each running Antigravity conversation, for the answers to its asked steps.
    controls: Mutex<HashMap<String, Arc<Control>>>,
    /// The Run asks the app was told of.
    asks: Mutex<Vec<String>>,
    /// What the lead chat was already told, so each is said once.
    told_lead: Mutex<std::collections::HashSet<String>>,
    /// Runs already noted as far over the usual.
    told_over: Mutex<std::collections::HashSet<String>>,
    /// The open message asks.
    messages: Mutex<Vec<asks::MessageAsk>>,
    /// A failover pass runs (one at a time).
    failing_over: std::sync::atomic::AtomicBool,
    /// The moves already asked about, and when.
    asked_moves: Mutex<HashMap<String, f64>>,
    /// The local day of the last `git gc`.
    gc_day: Mutex<String>,
    /// The local day of the last savings pass.
    savings_day: Mutex<String>,
    /// The repeating timers.
    timers: Mutex<crate::tasks::schedule::Timers>,
    /// Dropped tasks were looked for since the start.
    restored: Mutex<bool>,
    /// Tasks the start put back, to be queued once.
    again: Mutex<Vec<String>>,
    /// When the work folders were last swept, ms.
    swept_at: Mutex<f64>,
    /// When the relay's check was last asked for, ms.
    probed_at: Mutex<f64>,
    /// GhostCLI runs one at a time until then, after "too many at once" (ms).
    ghostcli_serial: Mutex<f64>,
    /// The room on the drives (`space.rs`).
    room: Mutex<space::Room>,
    /// Executors held without a running task, and since when (`orphanStops`).
    orphans: Mutex<HashMap<String, f64>>,
    /// One Gemini chat diff is applied at a time.
    chat_apply: Mutex<()>,
    /// The Claude cost measure and its history.
    cost: Mutex<preview::Cost>,
    /// When each free service's own count of requests was last read, ms.
    usage_at: Mutex<HashMap<String, f64>>,
    /// This engine, for the thread of a run.
    me: Weak<TaskEngine>,
}

fn locked<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn yes(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

fn set(task: &mut Value, key: &str, value: Value) {
    let Value::Obj(members) = task else { return };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(slot) => slot.1 = value,
        None => members.push((key.to_string(), value)),
    }
}

fn unset(task: &mut Value, key: &str) {
    if let Value::Obj(members) = task {
        members.retain(|(k, _)| k != key);
    }
}

fn members_of(task: &Value) -> &[(String, Value)] {
    match task {
        Value::Obj(m) => m,
        _ => &[],
    }
}

fn find<'a>(st: &'a State, id: &str) -> Result<&'a Value, Refusal> {
    st.tasks().iter().find(|t| word(t, "id") == id).ok_or_else(|| Refusal::new(404, "No such task."))
}

/// The task's mark: what its words say, and "private data" when the privacy scan finds some.
fn mark(spec: &[(String, Value)], me: &(Option<String>, Option<String>)) -> Value {
    let s = task_sensitivity(&task_file::view(spec));
    let text = ["title", "goal", "readFirst", "acceptance", "outOfScope"].iter().map(|k| task_file::text(spec, k)).filter(|v| !v.is_empty()).collect::<Vec<_>>().join("\n");
    let added: Vec<String> = text.split('\n').map(|l| format!("+{l}")).collect();
    let (mut sensitive, mut reasons) = (s.sensitive, s.reasons);
    if !scan_diff(&added.join("\n"), me.0.as_deref(), me.1.as_deref()).is_empty() {
        sensitive = true;
        reasons.truncate(5);
        reasons.push("private data".into());
    }
    Value::Obj(vec![("level".into(), Value::text(if sensitive { "sensitive" } else { "clean" })), ("reasons".into(), Value::Arr(reasons.into_iter().map(Value::Str).collect()))])
}

fn category_of(spec: &[(String, Value)]) -> &str {
    let t = |key| task_file::text(spec, key);
    task_file::category_from_title(t("title")).unwrap_or_else(|| {
        let own = t("category");
        if task_file::is_category(own) { own } else { task_file::classify_category(t("title"), t("source"), t("goal")) }
    })
}

/// The executor of a new task, as the app routes it. `gemini`: whether free Gemini research can take a task now.
fn route_for(spec: &[(String, Value)], marked: &Value, gemini: impl FnOnce() -> bool) -> (String, Option<&'static str>) {
    let auto = task_file::text(spec, "executor") == "auto";
    let routed = task_file::route(spec).to_string();
    let relay_ok = || word(marked, "level") == "clean" && safe_for_relay(&task_file::view(spec)).is_ok();
    if auto && word(marked, "level") == "sensitive" && !["claude", "opus", "local"].contains(&routed.as_str()) {
        return ("opus".into(), None);
    }
    if auto && routed == "opencode" {
        return if relay_ok() {
            ("ghostcli".into(), Some("Runs on GhostCLI: nothing is given to Antigravity by itself (assign it to Antigravity to choose it)."))
        } else {
            ("claude".into(), Some("Goes to Claude Code on the PC: nothing is given to Antigravity by itself, and this task is not safe for GhostCLI (sensitive or private)."))
        };
    }
    // A research task goes on GhostCLI only when free Gemini cannot take it now, or it is large.
    if auto && routed == "gemini" && relay_ok() && (crate::tasks::sensitivity::task_size(&task_file::view(spec)) == "L" || !gemini()) {
        return ("ghostcli".into(), None);
    }
    (routed, None)
}

impl TaskEngine {
    /// The folder the work folders are made under.
    pub(super) fn worktrees_now(&self) -> Option<PathBuf> {
        self.host.worktrees_root().or_else(|| self.worktrees_root.clone())
    }

    /// An engine over a data folder's queue file, after what a start does with the file a stopped engine left.
    pub fn start(host: Arc<dyn Host>, git: Arc<dyn Git + Send + Sync>, data: &std::path::Path, worktrees_root: Option<PathBuf>) -> Result<Arc<TaskEngine>, Refusal> {
        let engine = Arc::new_cyclic(|me| TaskEngine {
            host,
            git,
            worktrees_root,
            queue: QueueFile::in_folder(data),
            scheduler: Mutex::new(Scheduler::new()),
            commits: Mutex::default(),
            burst: Mutex::default(),
            timers: Mutex::default(),
            gc_day: Mutex::default(),
            savings_day: Mutex::default(),
            failing_over: Default::default(),
            asked_moves: Mutex::default(),
            data: data.to_path_buf(),
            claims: claim::Claims::default(),
            pool: Pool::default(),
            off_task: Mutex::default(),
            stops: Mutex::default(),
            coding: Mutex::default(),
            controls: Mutex::default(),
            asks: Mutex::default(),
            told_lead: Mutex::default(),
            told_over: Mutex::default(),
            messages: Mutex::default(),
            // The first sweep is due a full period after the start.
            swept_at: Mutex::default(),
            probed_at: Mutex::default(),
            ghostcli_serial: Mutex::default(),
            room: Mutex::default(),
            restored: Mutex::default(),
            again: Mutex::default(),
            orphans: Mutex::default(),
            chat_apply: Mutex::default(),
            cost: Mutex::default(),
            usage_at: Mutex::default(),
            me: me.clone(),
        });
        *locked(&engine.swept_at) = engine.host.now();
        engine.recover()?;
        engine.mark_branch_failures()?;
        engine.fold_duplicate_designs()?;
        Ok(engine)
    }

    fn change<R>(&self, f: impl FnOnce(&mut State) -> Result<R, Refusal>) -> Result<R, Refusal> {
        let (mut open, mut over) = (None, false);
        let out = self.queue.transact(self.host.now(), |st| {
            let out = f(st);
            open = Some(asks::open_asks(st));
            over = self.claim_over(st.tasks());
            out
        });
        if let (true, Some(open)) = (out.is_ok(), open) {
            self.tell_closed(open);
        }
        if out.is_ok() && over {
            self.settle_soon();
        }
        out
    }

    /// The tasks as they are in the file.
    pub fn tasks(&self) -> Result<Vec<Value>, Refusal> {
        self.change(|st| Ok(st.tasks().to_vec()))
    }

    fn task(&self, id: &str) -> Result<Value, Refusal> {
        self.change(|st| find(st, id).cloned())
    }

    /// What `loadOnce` does with the file: the lines and open asks of the old process are gone, a run it left is back
    /// to waiting, and tasks without a category, mark or failure get theirs.
    fn recover(&self) -> Result<(), Refusal> {
        let ask_run = !matches!(self.host.settings().get("claude").and_then(|c| c.get("askRun")), Some(Value::Bool(false)));
        let (me, now) = (self.host.me(), self.host.now());
        self.change(|st| {
            for t in st.parts().1.iter_mut() {
                // An older file's GhostCLI task was an OpenCode Go task with a GhostCLI model.
                if word(t, "runBy") == "opencode" && word(t, "model").starts_with("ghostcli/") {
                    set(t, "runBy", Value::text("ghostcli"));
                    if word(t, "executor") == "opencode" {
                        set(t, "executor", Value::text("ghostcli"));
                    }
                    if word(t, "model") == "ghostcli/*" {
                        unset(t, "model");
                    }
                }
                if word(t, "runBy") == "claude" && !yes(t, "queuedByUser") && ["Next for Claude Code", "Queued for Claude Code", "The queue was cleared when KesherAI restarted"].iter().any(|p| word(t, "note").starts_with(p)) {
                    set(t, "queuedByUser", Value::Bool(true));
                    set(t, "note", Value::text("Next for Claude Code."));
                }
                if yes(t, "queuedByUser") && word(t, "runBy") == "claude" {
                    unset(t, "runAsk");
                }
                let run_by = word(t, "runBy").to_string();
                let waiting = if matches!(run_by.as_str(), "local" | "opus") { "queued" } else { "waiting" };
                // Research that failed only because the search found nothing goes back once (`requeueSearchFailures`).
                if word(t, "status") == "failed" && matches!(run_by.as_str(), "gemini" | "ghostcli") && search_retry_due(word(t, "note"), !word(t, "searchRetry").is_empty()) {
                    let was: String = word(t, "note").chars().take(300).collect();
                    set(t, "status", Value::text("deferred-quota"));
                    set(t, "searchRetry", Value::text("waiting"));
                    set(t, "retryAt", Value::number(now));
                    set(t, "resultWritten", Value::Bool(false));
                    set(t, "note", Value::text(&format!("Back in the queue once: {was} (the web search, not the model).")));
                    unset(t, "endedAt");
                }
                if word(t, "status") == "skipped" && word(t, "note") == MOVING {
                    set(t, "status", Value::text(waiting));
                    unset(t, "endedAt");
                    set(t, "note", Value::text("KesherAI restarted while it was moved to a chat; look for the chat before you run it again."));
                }
                let status = word(t, "status").to_string();
                if matches!(status.as_str(), "running" | "needs-approval") {
                    let status = if run_by == "local" { "queued" } else { "waiting" };
                    set(t, "status", Value::text(status));
                    let branch = word(t, "branch").to_string();
                    if status == "waiting" && t.get("startedAt").and_then(Value::as_f64).is_some_and(|n| n != 0.0) && valid_branch(&branch) && run_by != "gemini-chat" {
                        set(t, "cutOff", Value::text(branch));
                    }
                    let again = matches!(run_by.as_str(), "opencode" | "ghostcli" | "gemini-code" | "codex") || (run_by == "claude" && (yes(t, "queuedByUser") || !ask_run));
                    set(t, "note", Value::text(if again { CUT_AGAIN } else { CUT_WAITS }));
                    unset(t, "pending");
                } else if !yes(t, "queuedByUser") && word(t, "note").starts_with("Queued") && matches!(status.as_str(), "waiting" | "failed" | "partial" | "deferred-quota") {
                    set(t, "note", Value::text(LINE_CLEARED));
                }
                if t.get("runAsk").is_some_and(|a| a.get("next").is_some()) {
                    unset(t, "runAsk");
                }
                if !task_file::is_category(word(t, "category")) {
                    let c = task_file::classify_category(word(t, "title"), word(t, "source"), word(t, "goal"));
                    set(t, "category", Value::text(c));
                }
                // A task that only stands for an unreadable file or a research has no words to mark.
                if t.get("sensitivity").is_none() && !word(t, "goal").is_empty() {
                    let marked = mark(members_of(t), &me);
                    set(t, "sensitivity", marked);
                }
            }
            st.backfill_failures(now);
            Ok(())
        })
    }

    /// The project and the inbox branch, checked.
    fn project(settings: &Value) -> Result<(PathBuf, String), Refusal> {
        let repo = PathBuf::from(word(settings, "repo"));
        if word(settings, "repo").is_empty() || !repo.join(".git").exists() {
            return Err(Refusal::new(400, "Pick the git project for the inbox in Settings > Task inbox."));
        }
        let branch = Some(word(settings, "branch")).filter(|b| !b.is_empty()).unwrap_or("kesher-inbox").to_string();
        if !valid_branch(&branch) || branch.contains('/') || ["main", "master", "release"].contains(&branch.as_str()) {
            return Err(Refusal::new(400, "The inbox branch name is not allowed."));
        }
        Ok((repo, branch))
    }

    fn folders(&self) -> Folders<'_> {
        Folders::new(self.git.as_ref(), self.worktrees_now())
    }

    /// What the app's timers do: a message ask whose time is over ends, and (`spaceTick`) every few hours the finished
    /// work folders go. A folder of a task
    /// that is not done is left alone. The seat calls it (`engine/seat.rs`).
    ///
    /// # Errors
    /// The queue file could not be read.
    pub fn tick(&self) -> Result<(), Refusal> {
        self.expire_messages();
        let now = self.host.now();
        let settings = self.host.settings();
        if !yes(&settings, "enabled") {
            return Ok(());
        }
        let (repo, _) = Self::project(&settings)?;
        {
            let mut last = locked(&self.swept_at);
            if now - *last < SWEEP_EVERY_MS {
                return Ok(());
            }
            *last = now;
        }
        self.sweep_folders(&repo).map(|_| ())
    }

    /// Writes files on the inbox branch; their commit waits for [`TaskEngine::flush_commits`].
    fn write_files(&self, files: &[(String, String)], message: String) -> Result<(), String> {
        let settings = self.host.settings();
        let (repo, branch) = Self::project(&settings).map_err(|e| e.error)?;
        let me = self.host.me();
        let mut pending = locked(&self.commits);
        if self.folders().write_inbox(&repo, &branch, files, me.0.as_deref(), me.1.as_deref())? > 0 {
            pending.wrote(message, self.host.now());
        }
        Ok(())
    }

    /// Commits, pulls and pushes what was written on the inbox branch since the last call, as one commit.
    pub fn flush_commits(&self) -> Result<(), String> {
        let mut pending = locked(&self.commits);
        // As the app's `batchMessage`: a repeated line once, and at most 20 lines.
        let mut unique: Vec<&String> = Vec::new();
        for message in pending.messages.iter() {
            if !unique.contains(&message) {
                unique.push(message);
            }
        }
        let message = match unique.as_slice() {
            [] => return Ok(()),
            [one] => (*one).clone(),
            many => {
                let mut lines: Vec<String> = many.iter().take(20).map(|m| format!("- {}", m.strip_prefix("inbox: ").unwrap_or(m))).collect();
                if many.len() > 20 {
                    lines.push(format!("- and {} more", many.len() - 20));
                }
                format!("inbox: {} updates\n\n{}", many.len(), lines.join("\n"))
            }
        };
        let settings = self.host.settings();
        let (repo, branch) = Self::project(&settings).map_err(|e| e.error)?;
        if let Err(why) = self.folders().commit_inbox(&repo, &branch, &message) {
            // Kept for the next batch.
            pending.failed();
            drop(pending);
            if let Err(e) = self.last_error(&format!("Could not commit to the inbox branch: {}", cut(&why, 160))) {
                eprintln!("[tasks] {}", e.error);
            }
            return Err(why);
        }
        pending.messages.clear();
        Ok(())
    }

    /// Writes a task's result file (a task of the hub has none).
    fn write_result(&self, id: &str) -> Result<(), Refusal> {
        let settings = self.host.settings();
        if !yes(&settings, "enabled") || word(&settings, "repo").is_empty() || !task_file::valid_task_id(id) {
            return Ok(());
        }
        let t = self.task(id)?;
        let file = (format!("results/{id}.md"), task_file::result_file_text(&t));
        match self.write_files(&[file], format!("inbox: result {id} ({})", word(&t, "status"))) {
            Ok(()) => self.change(|st| st.result_written(id)),
            Err(why) => {
                self.last_error(&format!("Could not write the result to the inbox branch: {}", cut(&why, 160)))?;
                Ok(())
            }
        }
    }

    fn last_error(&self, why: &str) -> Result<(), Refusal> {
        self.change(|st| {
            let members = st.parts().0;
            members.retain(|(k, _)| k != "lastError");
            if !why.is_empty() {
                members.push(("lastError".into(), Value::text(why)));
            }
            Ok(())
        })
    }

    /// Adds a checked task (`enqueue`) and says so; the task as it is in the file.
    fn enqueue(&self, spec: Spec, held: bool, quiet: bool) -> Result<Value, Refusal> {
        let marked = mark(&spec, &self.host.me());
        let limited = self.gemini_limited()?;
        let (run_by, note) = route_for(&spec, &marked, || !limited && self.host.researcher().is_some_and(|r| r.ready()));
        let category = category_of(&spec).to_string();
        let id = task_file::text(&spec, "id").to_string();
        // The file's member order: the mark, then a category the words did not give.
        let mut ordered = spec.clone();
        if !ordered.iter().any(|(k, _)| k == "category") {
            ordered.push(("sensitivity".into(), Value::Null));
        }
        match ordered.iter_mut().find(|(k, _)| k == "category") {
            Some(slot) => slot.1 = Value::text(&category),
            None => ordered.push(("category".into(), Value::text(&category))),
        }
        let ask_run = !matches!(self.host.settings().get("claude").and_then(|c| c.get("askRun")), Some(Value::Bool(false)));
        let now = self.host.now();
        let coder_note = (run_by == "opencode").then(|| self.coder_note(&Value::Obj(spec.clone())));
        let note = coder_note.as_deref().or(note);
        let had = self.change(|st| {
            let had = st.tasks().iter().any(|t| word(t, "id") == id);
            st.add(NewTask { spec: &Value::Obj(ordered), sensitivity: marked, run_by: &run_by, held, board_id: None, ask_run, note }, now)?;
            Ok(had)
        })?;
        if !had && !held {
            self.add_to_board(&id, false)?;
        }
        if !had && !held && !quiet {
            self.announce(&id, &run_by, ask_run, task_file::text(&spec, "title"))?;
        }
        let task = self.task(&id)?;
        self.host.changed(&task);
        Ok(task)
    }

    /// The ask or the notice of a task that just became runnable (`tellNew`).
    fn announce(&self, id: &str, run_by: &str, ask_run: bool, title: &str) -> Result<(), Refusal> {
        // An Antigravity task that waits for a Run is told with its card (`makeAsk`).
        let asked = run_by == "antigravity" && self.host.has_agy() && self.scheduled(|scheduler, st, s, f| Ok(scheduler.make_ask(st, s, f, id, None, true)))?;
        // A Claude Code task with "Run tap per task" on asks at once, with the card the scheduler tells.
        let claude = run_by == "claude" && ask_run && self.host.claude().is_some() && self.scheduled(|scheduler, st, s, f| Ok(scheduler.make_ask(st, s, f, id, None, false)))?;
        if asked {
            self.tell_later(id, title, true)?;
        } else if !claude {
            self.tell_later(id, title, false)?;
        }
        Ok(())
    }

    /// A held task becomes a waiting one: its board item, the note or ask, and its file on the inbox branch.
    fn release(&self, id: &str) -> Result<Value, Refusal> {
        let settings = self.host.settings();
        let ask_run = !matches!(settings.get("claude").and_then(|c| c.get("askRun")), Some(Value::Bool(false)));
        let task = self.edit(id, |st| st.release(id, ask_run))?;
        self.add_to_board(id, true)?;
        self.announce(id, word(&task, "runBy"), ask_run, word(&task, "title"))?;
        self.mirror(id, task_file::task_file_text(members_of(&task)), &settings)?;
        self.task(id)
    }

    /// The task's file on the inbox branch: a mirror, the task is saved already.
    fn mirror(&self, id: &str, text: String, settings: &Value) -> Result<(), Refusal> {
        if !yes(settings, "enabled") || word(settings, "repo").is_empty() {
            return Ok(());
        }
        if let Err(why) = self.write_files(&[(format!("tasks/{id}.md"), text)], format!("inbox: task {id}")) {
            self.last_error(&format!("Could not write the task to the inbox branch: {}", cut(&why, 160)))?;
        }
        Ok(())
    }

    fn tell_new(&self, id: &str, title: &str) {
        let head = if self.host.hebrew() { "📥 משימה חדשה בתיבה" } else { "📥 A new task in the inbox" };
        self.host.notify(head, &format!("{id}: {title}"));
    }

    /// Looks at the inbox branch: new task files become tasks, replaced ones are skipped, missing results are written.
    pub fn sync(&self) -> Result<(), Refusal> {
        let settings = self.host.settings();
        if !yes(&settings, "enabled") {
            return Ok(());
        }
        let (repo, br) = Self::project(&settings)?;
        let remote = format!("refs/remotes/origin/{br}");
        let fetched = self.git.git(&repo, &["fetch", "--no-auto-maintenance", "--quiet", "--no-tags", "origin", &format!("+refs/heads/{br}:{remote}")]);
        // The lead's "running now" list comes along; a missing branch is no error.
        self.git.git(&repo, &["fetch", "--quiet", "--no-tags", "--no-auto-maintenance", "origin", "+refs/heads/claude-status:refs/remotes/origin/claude-status"]);
        let now = self.host.now();
        self.change(|st| {
            // A new day starts its counter.
            st.used(Day::Today, now);
            let members = st.parts().0;
            match members.iter_mut().find(|(k, _)| k == "lastFetch") {
                Some(slot) => slot.1 = Value::number(now),
                None => members.push(("lastFetch".into(), Value::number(now))),
            }
            Ok(())
        })?;
        if fetched.ok() {
            self.last_error("")?;
            self.settle_claims();
            self.take_new(&repo, &remote, &settings)?;
        } else {
            let out = fetched.text();
            let lower = out.to_lowercase();
            let none = lower.contains("couldn't find remote ref") || lower.contains("not found");
            self.last_error(&if none { String::new() } else { format!("git fetch: {}", cut(&out, 200)) })?;
        }
        self.queue_again();
        self.close_replaced()?;
        self.follow_board()?;
        self.sync_standing()?;
        // As the app: the loop's work comes along with every look, and its failure does not stop the look.
        if let Err(e) = self.loop_work() {
            eprintln!("[tasks] the work loop did not finish: {}", e.error);
        }
        if let Err(e) = self.design_from_main() {
            eprintln!("[tasks] the design tasks of main were not opened: {}", e.error);
        }
        let unwritten: Vec<String> = self
            .tasks()?
            .iter()
            .filter(|t| matches!(word(t, "status"), "done" | "partial" | "failed" | "declined" | "deferred-quota" | "skipped") && !yes(t, "resultWritten") && word(t, "from") != "hub")
            .map(|t| word(t, "id").to_string())
            .collect();
        for id in unwritten {
            self.write_result(&id)?;
        }
        self.quota_failover()?;
        self.wake()
    }

    /// The ids of the `.md` files of one folder of the branch.
    fn listed(&self, repo: &std::path::Path, remote: &str, folder: &str) -> Option<Vec<String>> {
        let out = self.git.out(repo, &["ls-tree", "--name-only", remote, &format!("{folder}/")]).ok()?;
        let id = |l: &str| l.trim().strip_prefix(folder)?.strip_prefix('/')?.strip_suffix(".md").filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')).map(str::to_string);
        Some(out.lines().filter_map(id).collect())
    }

    /// Reads the task files not seen before (at most 200 a look, none older than 14 days by its id). Nothing is checked
    /// out from the branch.
    fn take_new(&self, repo: &std::path::Path, remote: &str, settings: &Value) -> Result<(), Refusal> {
        let all = self.listed(repo, remote, "tasks").unwrap_or_default();
        // A failed listing of the results adds nothing: a closed task must not come back.
        let Some(resulted) = self.listed(repo, remote, "results") else { return Ok(()) };
        self.repair_readded(repo, remote, &resulted)?;
        if let Err(e) = self.restore_dropped(repo, remote, &all, &resulted) {
            eprintln!("[tasks] the dropped tasks were not restored: {}", e.error);
        }
        let now = self.host.now();
        let fresh = fresh_ids(&all, now);
        let names = self.change(|st| {
            let closed: Vec<String> = st.tasks().iter().filter(|t| matches!(word(t, "status"), "done" | "declined" | "skipped")).map(|t| word(t, "id").to_string()).collect();
            st.remember_closed(closed.iter().map(String::as_str));
            let known: Vec<String> = st.tasks().iter().map(|t| word(t, "id").to_string()).collect();
            let members = st.parts().0;
            let today = day(now).replace('-', "");
            let saved = members.iter().find(|(k, _)| k == "idSeq").map(|(_, v)| v);
            let base = saved.filter(|s| word(s, "day") == today).and_then(|s| s.get("n")).and_then(Value::as_f64).unwrap_or(0.0);
            let n = base.max(max_id_of_day(&today, all.iter().chain(&resulted).map(String::as_str)) as f64);
            let seq = Value::Obj(vec![("day".into(), Value::text(&today)), ("n".into(), Value::number(n))]);
            match members.iter_mut().find(|(k, _)| k == "idSeq") {
                Some(slot) => slot.1 = seq,
                None => members.push(("idSeq".into(), seq)),
            }
            let ledger: Vec<String> = match members.iter().find(|(k, _)| k == "closedIds") {
                Some((_, Value::Arr(a))) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                _ => Vec::new(),
            };
            Ok(all.iter().filter(|id| !known.contains(id) && !resulted.contains(id) && !ledger.contains(id) && fresh(id)).take(200).cloned().collect::<Vec<_>>())
        })?;
        let defaults = Defaults::from_settings(settings);
        for id in names.iter().filter(|id| task_file::valid_task_id(id)) {
            let Ok(file) = self.git.out(repo, &["show", &format!("{remote}:tasks/{id}.md")]) else { continue };
            match task_file::parse_task_file(&file, id, &defaults) {
                Ok(spec) => {
                    self.enqueue(spec, false, false)?;
                }
                Err(why) => self.declined(id, &why)?,
            }
        }
        Ok(())
    }

    /// A task file that could not be read: shown as declined, with why.
    fn declined(&self, id: &str, why: &str) -> Result<(), Refusal> {
        self.change(|st| {
            if st.tasks().iter().any(|t| word(t, "id") == id) {
                return Ok(());
            }
            let text = |k: &str, v: &str| (k.to_string(), Value::text(v));
            let mut t = vec![text("id", id), text("title", id), text("executor", "auto"), text("risk", "high"), text("from", "claude"), text("base", "")];
            t.extend(["allowedPaths", "forbiddenPaths"].map(|k| (k.to_string(), Value::Arr(Vec::new()))));
            t.extend([text("check", ""), ("maxMinutes".into(), Value::number(0.0)), ("maxFiles".into(), Value::number(0.0)), text("goal", ""), text("status", "declined")]);
            t.extend([text("runBy", "opus"), text("branch", ""), text("note", why), ("resultWritten".into(), Value::Bool(false))]);
            st.parts().1.push(Value::Obj(t));
            Ok(())
        })
    }

    /// Skips the tasks a newer one `replaces`, when they have not started.
    fn close_replaced(&self) -> Result<(), Refusal> {
        let tasks = self.tasks()?;
        for newer in &tasks {
            let Some(Value::Arr(olds)) = newer.get("replaces") else { continue };
            for old in olds.iter().filter_map(Value::as_str) {
                let open = tasks.iter().any(|t| word(t, "id") == old && old != word(newer, "id") && matches!(word(t, "status"), "waiting" | "queued" | "deferred-quota"));
                if open {
                    self.skip(old, &format!("Replaced by {}.", word(newer, "id")))?;
                }
            }
        }
        Ok(())
    }

    fn skip(&self, id: &str, note: &str) -> Result<Value, Refusal> {
        let now = self.host.now();
        let mut scheduler = locked(&self.scheduler);
        self.change(|st| {
            st.skip(id, note, now)?;
            scheduler.lines.remove(id);
            Ok(())
        })?;
        drop(scheduler);
        self.block_board_item(id, "Skipped in the task inbox.")?;
        self.write_result(id)?;
        self.task(id)
    }

    /// Closes the task's item on the board with why, when it has one.
    fn block_board_item(&self, id: &str, why: &str) -> Result<(), Refusal> {
        let Some(board) = self.host.board() else { return Ok(()) };
        let task = self.task(id)?;
        let item = word(&task, "boardId");
        if !item.is_empty() {
            let op = [("op", "block"), ("id", item), ("result", why)].map(|(k, v)| (k.to_string(), Value::text(v)));
            if let Err(no) = board.change("roee", Value::Arr(vec![Value::Obj(op.into())])) {
                eprintln!("[tasks] {id}: the board item was not updated: {no}");
            }
        }
        Ok(())
    }

    fn mark_built(&self, id: &str, note: Option<&str>) -> Result<Value, Refusal> {
        let now = self.host.now();
        let mut scheduler = locked(&self.scheduler);
        self.change(|st| {
            st.mark_built(id, note, now)?;
            scheduler.lines.remove(id);
            Ok(())
        })?;
        drop(scheduler);
        self.write_result(id)?;
        self.task(id)
    }

    /// "+ Task": the same checks as a file from git. A design task of a screen that has one is joined to it.
    fn add(&self, input: &Value) -> Result<Value, Refusal> {
        let get = |key: &str| word(input, key);
        let list = |key: &str| match input.get(key) {
            Some(Value::Arr(a)) => a.iter().map(|v| v.as_str().unwrap_or_default().to_string()).collect::<Vec<_>>(),
            _ => Vec::new(),
        };
        let short = |s: &str, max: usize| s.trim().chars().take(max).collect::<String>();
        let (title, goal) = (short(get("title"), 200), short(get("goal"), 6000));
        if title.is_empty() || goal.is_empty() {
            return Err(Refusal::new(400, "A task needs a title and a goal."));
        }
        let settings = self.host.settings();
        let defaults = Defaults::from_settings(&settings);
        let now = self.host.now();
        let kind = get("kind");
        let research = kind == "research" || (kind.is_empty() && task_file::is_research(get("title"), get("goal")));
        let extra = list("extraPaths");
        let design = !research && (kind == "design" || (kind.is_empty() && task_file::is_design_task(&title, &goal, &extra)));
        // One open design task per screen.
        let same = if design { self.open_design_for(&title, &goal, None)? } else { None };
        match same {
            Some(design::Same::Task(mut task)) => {
                set(&mut task, "existing", Value::Bool(true));
                return Ok(task);
            }
            Some(design::Same::Proposal(p)) => return Err(Refusal::new(409, &format!("A design proposal for this screen waits for review ({p}, Designs tab), so no new design task was made."))),
            None => {}
        }
        let id = self.change(|st| Ok(st.next_task_id(now)))?;
        let wanted = Some(get("executor")).map(|e| if e == "claude-code" { "claude" } else { e }).unwrap_or_default();
        let executor = ["auto", "antigravity", "local", "opus", "opencode", "ghostcli", "gemini-code", "claude", "codex", "gemini"].iter().find(|e| **e == wanted).copied().unwrap_or("auto");
        let risk = Some(get("risk")).filter(|r| ["low", "medium", "high"].contains(r)).unwrap_or("medium");
        let strings = |v: &[String]| Value::Arr(v.iter().map(Value::text).collect());
        // Paths of its own narrow the task; each must be inside the settings' paths. Extra ones add an integration.
        let mut own = list("paths");
        own.truncate(20);
        if own.iter().any(|p| !task_file::own_path_fits(p, &defaults.allowed)) {
            return Err(Refusal::new(400, "A path of the task is not a plain relative path inside the allowed paths."));
        }
        let allowed = if design {
            vec![format!("{}**", task_file::DESIGN_TASK_PATH)]
        } else if !own.is_empty() {
            own
        } else {
            defaults.allowed.iter().cloned().chain(extra.into_iter().filter(|p| task_file::is_integration_glob(p)).take(2)).collect()
        };
        let mut spec: Spec = Vec::new();
        let mut put = |key: &str, value: Value| spec.push((key.to_string(), value));
        put("id", Value::text(&id));
        put("title", Value::text(&title));
        put("executor", Value::text(executor));
        put("risk", Value::text(risk));
        put("from", Value::text("roee"));
        put("base", Value::text("origin/main"));
        put("allowedPaths", strings(&allowed));
        put("forbiddenPaths", strings(&defaults.forbidden));
        put("check", Value::text(short(get("check"), 300)));
        put("maxMinutes", Value::number(defaults.max_minutes));
        let files = input.get("maxFiles").and_then(Value::as_f64).filter(|n| n.is_finite() && *n != 0.0).unwrap_or(15.0);
        put("maxFiles", Value::number((files + 0.5).floor().clamp(1.0, 60.0)));
        put("goal", Value::text(&goal));
        let source = Some(get("source")).filter(|s| (1..=200).contains(&s.len()) && !s.contains("..") && s.chars().all(|c| c.is_ascii_alphanumeric() || "_./-".contains(c))).unwrap_or_default();
        let category = Some(get("category")).filter(|c| task_file::is_category(c)).unwrap_or_else(|| task_file::classify_category(&title, get("source"), &goal));
        put("category", Value::text(category));
        if ["S", "M", "L"].contains(&get("size")) {
            put("size", Value::text(get("size")));
        }
        match get("priority").trim().to_ascii_lowercase().as_str() {
            "high" | "urgent" => put("priority", Value::text("high")),
            "low" => put("priority", Value::text("low")),
            _ => {}
        }
        if research || design {
            put("kind", Value::text(if research { "research" } else { "design" }));
        }
        let acceptance = short(get("acceptance"), 3000);
        if !acceptance.is_empty() {
            put("acceptance", Value::text(acceptance));
        }
        if !source.is_empty() {
            put("source", Value::text(source));
        }
        let file = task_file::task_file_text(&spec);
        let parsed = task_file::parse_task_file(&file, &id, &defaults).map_err(|e| Refusal::new(400, &e))?;
        let copy = task_file::task_file_text(&parsed);
        let held = yes(input, "held");
        let task = self.enqueue(parsed, held, yes(input, "quiet"))?;
        // A held task has no file there until it is released.
        if !held {
            self.mirror(&id, copy, &settings)?;
        }
        Ok(task)
    }

    /// `setAllowedPaths`: what a task may change, between runs, inside the settings' paths.
    fn set_allowed_paths(&self, id: &str, paths: &Value) -> Result<Value, Refusal> {
        let own: Vec<String> = match paths {
            Value::Arr(a) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => Vec::new(),
        };
        let settings = self.host.settings();
        let allowed = Defaults::from_settings(&settings).allowed;
        let busy = locked(&self.coding).iter().any(|(_, t)| t == id);
        let mut edited = self.task(id)?;
        set(&mut edited, "allowedPaths", Value::Arr(own.iter().map(|p| Value::text(p.trim())).filter(|p| p.as_str() != Some("")).collect()));
        let marked = mark(members_of(&edited), &self.host.me());
        let task = self.edit(id, |st| st.set_allowed_paths(id, &own, &allowed, busy, marked))?;
        if word(&task, "from") != "hub" {
            self.mirror(id, task_file::task_file_text(members_of(&task)), &settings)?;
        }
        self.task(id)
    }

    /// "Check now" of Claude Code or Codex: looked for again, then its card (`installed: false` when it is not on this PC, as the app answers).
    fn check_again(&self, which: &str) -> Result<Value, Refusal> {
        self.host.recheck();
        let missing = || Value::Obj(vec![("installed".into(), Value::Bool(false)), ("used".into(), Value::number(0.0))]);
        Ok(self.lane_states()?.into_iter().find(|(k, _)| k == which).map_or_else(missing, |(_, card)| card))
    }

    /// Why tasks fail over the last days (`summarizeFailures`).
    fn failures(&self, days: f64) -> Result<Value, Refusal> {
        let rows: Vec<FailureRow> = self
            .tasks()?
            .iter()
            .filter_map(|t| {
                let f = t.get("failure")?;
                Some(FailureRow { id: word(t, "id").into(), title: word(t, "title").into(), run_by: word(t, "runBy").into(), side: word(f, "side").into(), code: word(f, "code").into(), detail: f.get("detail").and_then(Value::as_str).map(str::to_string), at: f.get("at").and_then(Value::as_f64)? })
            })
            .collect();
        Ok(failures_value(days, &summarize_failures(&rows, days, self.host.now())))
    }

    /// `recheckSensitivity`: every task's mark worked out again, saved where its level or reasons changed.
    fn recheck_sensitivity(&self) -> Result<Value, Refusal> {
        let me = self.host.me();
        let (changed, sensitive, all) = self.change(|st| {
            let (mut changed, mut sensitive) = (0, 0);
            for t in st.parts().1.iter_mut() {
                let now = mark(members_of(t), &me);
                if t.get("sensitivity").map(Value::write) != Some(now.write()) {
                    set(t, "sensitivity", now);
                    changed += 1;
                }
                sensitive += usize::from(t.get("sensitivity").is_some_and(|s| word(s, "level") == "sensitive"));
            }
            Ok((changed, sensitive, st.tasks().len()))
        })?;
        let n = |x: usize| Value::number(x as f64);
        Ok(Value::Obj(vec![("changed".into(), n(changed)), ("sensitive".into(), n(sensitive)), ("clean".into(), n(all - sensitive))]))
    }

    /// The inbox state (`InboxState`); the reports of the relays and of Codex, the Batch API and the agents' free-usage
    /// counts are not built.
    fn view(&self, here: bool) -> Result<Value, Refusal> {
        let tasks = self.tasks()?;
        self.record_claude_quota()?;
        let lanes = self.lane_states()?;
        let scheduler = locked(&self.scheduler);
        let line = |ex| Value::Arr(scheduler.lines.line(ex).into_iter().map(Value::Str).collect());
        let mut view = vec![
            ("tasks".into(), Value::Arr(Vec::new())),
            ("lines".into(), Value::Obj(vec![("antigravity".into(), line(QueueExecutor::Antigravity)), ("local".into(), line(QueueExecutor::Local))])),
        ];
        view.extend(lanes);
        drop(scheduler);
        view[0].1 = Value::Arr(self.with_places(app_reads::page_tasks(tasks))?);
        view.extend(self.page_members(here)?);
        Ok(Value::Obj(view))
    }

    fn method(&self, name: &str, args: &Value) -> Result<Value, Refusal> {
        let arg = |n: usize| match args {
            Value::Arr(a) => a.get(n).and_then(Value::as_str).unwrap_or_default().to_string(),
            _ => String::new(),
        };
        match name {
            "askMessage" if self.asks_to_run() => {
                let (info, request) = match args {
                    Value::Arr(a) => (a.first().cloned().unwrap_or(Value::Null), arg(1)),
                    _ => (Value::Null, String::new()),
                };
                self.ask_message(&info, &request)
            }
            "cancelMessage" => {
                self.end_message(&arg(0), "deny");
                Ok(Value::Null)
            }
            "queueAdd" if self.asks_to_run() => {
                let (id, by) = (arg(0), arg(1));
                self.scheduled(|scheduler, st, settings, facts| scheduler.queue_add(st, settings, facts, &id, &by).map_or(Ok(()), Err))?;
                self.task(&id)
            }
            // Run for an answer that came from a device (`approvedBy`).
            "run" if self.asks_to_run() => {
                let by = match args {
                    Value::Arr(a) => a.get(1).map(|h| word(h, "approvedBy").to_string()).unwrap_or_default(),
                    _ => String::new(),
                };
                self.run_task(&arg(0), How::By { who: by, by_itself: false })
            }
            "setPriority" => {
                let (id, priority) = (arg(0), arg(1));
                self.edit(&id, |st| st.set_priority(&id, &priority))
            }
            "list" => self.tasks().map(Value::Arr),
            // One step of a run the app does (`coder.run`): the card's count and its last 12 steps.
            "coderStep" => {
                let (id, steps, note) = match args {
                    Value::Arr(a) => (arg(0), a.get(1).and_then(Value::as_f64), a.get(2).filter(|n| matches!(n, Value::Obj(_))).cloned()),
                    _ => (String::new(), None, None),
                };
                self.coder_step(&id, steps.unwrap_or(0.0), note)
            }
            "coderLog" => {
                self.watch_log(&arg(0), &arg(1));
                Ok(Value::Null)
            }
            "recheckSensitivity" => self.recheck_sensitivity(),
            "workList" => Ok(self.work_list().map_or(Value::Null, Value::Str)),
            "docFiles" => Ok(self.doc_files(&match args {
                Value::Arr(a) => match a.first() {
                    Some(Value::Arr(names)) => names.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                    _ => Vec::new(),
                },
                _ => Vec::new(),
            })),
            "busyNow" => Ok(Value::Bool(self.busy_now())),
            "localQueuedCount" => self.local_queued_count().map(|n| Value::number(n as f64)),
            "releaseLocalQueue" => self.release_local_queue(&arg(0)).map(|n| Value::number(n as f64)),
            "releaseStuckBusy" => self.release_stuck_busy().map(|l| Value::Arr(l.into_iter().map(Value::Str).collect())),
            "claudeIdle" => self.claude_idle().map(Value::Bool),
            "startOnClaude" => self.start_on_claude(&arg(0)).map(|()| Value::Null),
            "ciFix" => self.ci_fix(&arg(0), &arg(1)),
            "restoreTask" => match args {
                Value::Arr(a) if !a.is_empty() => self.restore_task(&a[0]).map(|()| Value::Null),
                _ => Err(Refusal::new(400, "restoreTask takes the task.")),
            },
            "executorOpen" => self.executor_open(&arg(0), &arg(1)).map(Value::Bool),
            "chatCodeQueue" => {
                let done = match args {
                    Value::Arr(a) => match a.first().and_then(|o| o.get("done")) {
                        Some(Value::Arr(d)) => d.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                        _ => Vec::new(),
                    },
                    _ => Vec::new(),
                };
                self.chat_code_queue(&done)
            }
            "chatCodeLeases" => self.chat_code_leases(match args {
                Value::Arr(a) => match a.first() {
                    Some(Value::Arr(events)) => events,
                    _ => &[],
                },
                _ => &[],
            }),
            "chatCodeSubmit" => self.chat_code_submit(first_arg(args)),
            "chatCodeView" => self.chat_code_view(),
            "chatCodeCheck" => Ok(self.chat_code_check(&first_arg(args))),
            "chatCodeAdd" => self.chat_code_add(&first_arg(args)),
            "chatCodeRelease" => self.chat_code_release(&arg(0)),
            "chatCodeReoffer" => self.chat_code_reoffer(&arg(0)),
            "dispatchPreview" => self.dispatch_preview(&arg(0)),
            "recordClaudeQuota" => self.record_claude_quota().map(|()| Value::Null),
            "savingsPass" => self.savings_pass().map(|l| Value::Arr(l.into_iter().map(Value::Str).collect())),
            "flushCommits" => self.flush_commits().map(|()| Value::Null).map_err(|e| Refusal::new(500, &e)),
            "stopAll" => {
                self.stop_all();
                Ok(Value::Null)
            }
            _ => self.read_method(name, args).unwrap_or_else(|| Err(Refusal::new(501, NOT_HERE))),
        }
    }

    /// Whether this PC has an agent whose tasks start with a Run.
    fn asks_to_run(&self) -> bool {
        self.host.has_agy() || self.host.claude().is_some()
    }

    /// One change of a task, then the task.
    fn edit(&self, id: &str, change: impl FnOnce(&mut State) -> Result<(), Refusal>) -> Result<Value, Refusal> {
        self.change(|st| {
            find(st, id)?;
            change(st)
        })?;
        self.task(id)
    }
}

/// The first argument of a call by name.
fn first_arg(args: &Value) -> Value {
    match args {
        Value::Arr(a) => a.first().cloned().unwrap_or(Value::Null),
        _ => Value::Null,
    }
}

/// `freshTaskId`: whether an id is not older than 14 days before the newest dated one. One dated more than two days
/// ahead of the clock does not count, unless all are.
/// A [`Summary`] as the app's `FailureSummary`.
fn failures_value(days: f64, s: &Summary) -> Value {
    let n = |x: usize| Value::number(x as f64);
    let sides = |by: &[usize; 5]| Value::Obj(SIDES.iter().zip(by).map(|(k, v)| (k.to_string(), n(*v))).collect());
    let obj = |m: Vec<(&str, Value)>| Value::Obj(m.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
    let codes: Vec<Value> = s
        .by_code
        .iter()
        .map(|c| {
            let (id, title, executor, detail) = &c.example;
            let mut example = vec![("id", Value::text(id)), ("title", Value::text(title)), ("executor", Value::text(executor))];
            example.extend(detail.as_ref().map(|d| ("detail", Value::text(d))));
            obj(vec![("code", Value::text(&c.code)), ("side", Value::text(&c.side)), ("count", n(c.count)), ("example", obj(example))])
        })
        .collect();
    let executors = s.by_executor.iter().map(|e| obj(vec![("executor", Value::text(&e.executor)), ("total", n(e.total)), ("bySide", sides(&e.by_side)), ("topCode", Value::text(&e.top_code))])).collect();
    obj(vec![("days", Value::number(days)), ("total", n(s.total)), ("bySide", sides(&s.by_side)), ("top", Value::Arr(codes.iter().take(5).cloned().collect())), ("byCode", Value::Arr(codes)), ("byExecutor", Value::Arr(executors))])
}

fn fresh_ids(ids: &[String], now: f64) -> impl Fn(&str) -> bool {
    fn day_of(id: &str) -> Option<&str> {
        id.split('-').skip(1).zip(id.split('-').skip(2).map(Some).chain([None])).find_map(|(d, after)| (after.is_some() && d.len() == 8 && d.bytes().all(|b| b.is_ascii_digit())).then_some(d))
    }
    let mut days: Vec<&str> = ids.iter().filter_map(|id| day_of(id)).collect();
    days.sort_unstable();
    let ahead = day(now + 2.0 * 86_400_000.0).replace('-', "");
    let newest = days.iter().rfind(|d| **d <= ahead.as_str()).or(days.last());
    // The oldest day still taken: 14 days before the newest, by counting the calendar back from around the clock.
    let oldest = newest.map(|newest| {
        let at = (-800..800).map(|k| now + f64::from(k) * 86_400_000.0).find(|t| day(*t).replace('-', "") == *newest);
        at.map_or_else(|| (*newest).to_string(), |t| day(t - 14.0 * 86_400_000.0).replace('-', ""))
    });
    move |id| match (&oldest, day_of(id)) {
        (Some(oldest), Some(d)) => d >= oldest.as_str(),
        _ => true,
    }
}

impl Engine for TaskEngine {
    fn call(&self, call: Call) -> Result<Value, Refusal> {
        match call {
            Call::State { here, .. } | Call::Settings { here, .. } => self.view(here),
            Call::Task { id } => self.task(&id),
            Call::Sync { .. } => self.sync().map(|()| Value::Null),
            Call::Add { input } => self.add(&input),
            Call::Release { id } => self.release(&id),
            Call::Skip { id, note } => self.skip(&id, note.as_deref().unwrap_or("Skipped by you.")),
            Call::MarkBuilt { id, note } => self.mark_built(&id, note.as_deref()),
            Call::QueueRemove { id } => {
                let mut scheduler = locked(&self.scheduler);
                self.edit(&id, |st| scheduler.queue_remove(st, &id))
            }
            Call::SetModel { id, model } => self.edit(&id, |st| st.set_model(&id, Some(model.as_str()).filter(|m| !m.is_empty()))),
            Call::SetCategory { id, category } => {
                if !category.is_empty() && !task_file::is_category(&category) {
                    return Err(Refusal::new(400, "That is not a category."));
                }
                let t = self.task(&id)?;
                let guess = task_file::classify_category(word(&t, "title"), word(&t, "source"), word(&t, "goal"));
                self.edit(&id, |st| st.set_category(&id, &category, guess))
            }
            Call::SetOnlyThis { id, on } => self.edit(&id, |st| st.set_only_this(&id, on)),
            Call::StepRules => self.change(|st| Ok(Value::Arr(st.step_rules().iter().map(|r| r.to_value()).collect()))),
            Call::RemoveStepRule { key } => self.change(|st| Ok(Value::Bool(st.remove_step_rule(&key)))),
            // A method's arguments come as the app sends them: `{"args": [..]}` (docs, "The app side (TR9)").
            Call::Method { name, args } => self.method(name, args.get("args").unwrap_or(&Value::Null)),
            Call::Stop { id } => Ok(Value::Bool(self.stop(&id))),
            Call::Cleanup { dry_run } => self.cleanup_call(dry_run),
            Call::Review { id, open_pr } => self.review_pane(&id, open_pr),
            Call::Decide { id, decision, by, note, pr } => self.review_decide(&id, decision, &by, &note, pr),
            Call::Reassign { id, to, again } => self.reassign(&id, to, again),
            Call::Run { id, here } if self.asks_to_run() => self.run_task(&id, How::Here(here)),
            Call::RunApproved { id, by } if self.asks_to_run() => self.run_task(&id, How::By { who: by, by_itself: false }),
            Call::AskRun { id } if self.asks_to_run() => self.ask_again(&id),
            Call::AnswerStep { id, request, decision } => self.answer_step(&id, &request, decision).map(Value::Bool),
            Call::EditStep { id, request, edited } => self.edit_step(&id, &request, edited.as_str().unwrap_or_default()).map(Value::Bool),
            Call::AnswerRun { request, decision, by } if self.asks_to_run() => self.answer_run(&request, decision, &by),
            Call::AnswerMessage { request, allow, by } => self.answer_message(&request, allow, &by).map(Value::Bool),
            Call::AnswerRun { .. } => Ok(Value::Null),
            Call::QueueAdd { id, by } => {
                self.scheduled(|scheduler, st, settings, facts| scheduler.queue_add(st, settings, facts, &id, &by).map_or(Ok(()), Err))?;
                self.task(&id)
            }
            Call::SetAllowedPaths { id, paths } => self.set_allowed_paths(&id, &paths),
            Call::CheckClaude => self.check_again("claude"),
            Call::CheckCodex => self.check_again("codex"),
            Call::Failures { days } => self.failures(days),
            _ => Err(Refusal::new(501, NOT_HERE)),
        }
    }
}

