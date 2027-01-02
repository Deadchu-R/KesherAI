//! OpenCode Go tasks, which the app runs in a code chat (`coder.run`), and the task board, as far as `doOpencode`,
//! `runOpencodeInner` and `addToBoard` of packages/core/src/inbox-runner.ts go: change them together. The free services
//! and the choice of model are in `free.rs`. One task at a time. GhostCLI and Gemini code run the same way, one task each, after the app's check (`sent.rs`).
//!
//! The app is only ever given a work folder that is the engine's own worktree under a worktrees folder.

use super::watchdog::OVER_BASELINE;
use crate::tasks::failover::{pinned_model, pinned_reason};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::claim::Claimed;
use super::watchdog::changed_files;
use super::free::{model_name, Held};
use super::agy::EndHost;
use super::sent::{End, Sent};
use super::runs::{end_body, end_word, number, object, remember, Stopper};
use super::{locked, set, unset, word, yes, TaskEngine};
use crate::json::Value;
use crate::privacy_rules::training_risk;
use crate::tasks::claude_run::head;
use crate::tasks::prompt::agent_prompt;
use crate::tasks::run::{self, finish_run, Said, Tools, Work, USER_STOP};
use crate::tasks::schedule::{Settings, DRIVE_NOTE};
use crate::tasks::state::{Day, Refusal};
use crate::tasks::worktree::finish::{resume_ref, OwnFolder};

/// The shared task board, which the app keeps.
pub trait Board: Send + Sync {
    /// One change by `by`; the answer names what was added (`added: [{id}]`).
    ///
    /// # Errors
    /// The app did not take it.
    fn change(&self, by: &str, ops: Value) -> Result<Value, String>;
    /// The board as it is (`tasks`, each with `id`, `status` and `result`).
    ///
    /// # Errors
    /// The board cannot be read.
    fn read(&self) -> Result<Value, String> {
        Err("The task board cannot be read here.".into())
    }
}

/// The app's coding connection (`coder.ready`, `coder.run`).
pub trait Coder: Send + Sync {
    /// Whether it can take a task now.
    fn ready(&self) -> bool;
    /// One run to its end: `{worktree, title, prompt, model, paths, run}`. `stop` is set when the owner stops it.
    ///
    /// # Errors
    /// Why the run failed, as the service said it.
    fn run(&self, ask: &Value, stop: &AtomicBool) -> Result<String, String>;
    /// What may be sent for another agent's task, and on which models (`agent.plan`).
    ///
    /// # Errors
    /// The app cannot say; then nothing is sent.
    fn plan(&self, _ask: &Value) -> Result<Value, String> {
        Err("this KesherAI cannot check what may be sent".into())
    }
    /// The relay's arithmetic and check (`relay.note`, `relay.probe`), which the app does.
    ///
    /// # Errors
    /// The app cannot say.
    fn relay(&self, _call: &'static str, _ask: &Value) -> Result<Value, String> {
        Err("this KesherAI cannot check the relay".into())
    }
    /// Whether the app has a key of this connection that was not refused.
    fn has_key(&self, _connection: &str) -> bool {
        false
    }
    /// One connection's own models (`coder.free`); none when it cannot say.
    fn models_of(&self, _connection: &str) -> Vec<String> {
        Vec::new()
    }
    /// One connection's own count of today's requests and its limit (`coder.free`); `None` when it cannot say.
    fn usage_of(&self, _connection: &str) -> Option<(f64, f64)> {
        None
    }
    /// The models the connection lists now; none when it cannot say.
    fn models(&self) -> Vec<String> {
        Vec::new()
    }
}

const SMALL: &str = "opencode-go/mimo-v2.6-flash";
const STRONG: &str = "opencode-go/mimo-v2.6-pro";
const DAILY_CAP: f64 = 15.0;
/// A plan model's limit with no time said ends after this (`OPENCODE_LIMIT_MS`).
const LIMIT_MS: f64 = 5.0 * 3_600_000.0;

/// An agent the app runs in a code chat: its name in the file, its counters and its words.
pub(super) struct Lane {
    pub by: &'static str,
    pub name: &'static str,
    /// Its member in the state file and in the settings.
    pub key: &'static str,
    pub day: Day,
    icon: &'static str,
    short: &'static str,
    started: [&'static str; 2],
    /// The note while the app or its connection is not there.
    pub waiting: &'static str,
}

impl Lane {
    pub(super) fn shown<'a>(&self, model: &'a str) -> &'a str {
        model.split_once('/').map_or(model, |(_, m)| m)
    }
}

pub(super) const OPENCODE: Lane = Lane { by: "opencode", name: "OpenCode Go", key: "opencode", day: Day::Opencode, icon: "◈", short: "ocgo", started: ["◈ OpenCode Go התחיל משימה", "◈ OpenCode Go started a task"], waiting: "Waiting for the OpenCode Go connection: add it with your key (Settings > Connections)." };
pub(super) const GHOSTCLI: Lane = Lane { by: "ghostcli", name: "GhostCLI", key: "ghostcli", day: Day::Ghostcli, icon: "👻", short: "gcli", started: ["👻 GhostCLI התחיל משימה", "👻 GhostCLI started a task"], waiting: "Waiting for the GhostCLI connection: add it with your key (Settings > Connections)." };
pub(super) const GEMINI_CODE: Lane = Lane { by: "gemini-code", name: "Gemini code", key: "geminiCode", day: Day::GeminiCode, icon: "✧", short: "ocgo", started: ["✧ Gemini code התחיל משימה", "✧ Gemini code started a task"], waiting: "Waiting for the Gemini connection: add your free key (Settings > Connections)." };

/// A model as it is shown.
fn shown(model: &str) -> &str {
    model.strip_prefix("opencode-go/").unwrap_or(model)
}

/// `opencodeModelFor`: the task's own model of the plan, else by size.
pub(super) fn model_for(settings: &Value, own: &str, size: &str) -> String {
    if own.starts_with("opencode-go/") {
        return own.to_string();
    }
    let (key, default) = if size == "S" { ("small", SMALL) } else { ("strong", STRONG) };
    settings.get("opencode").and_then(|o| o.get(key)).and_then(Value::as_str).filter(|m| !m.is_empty()).unwrap_or(default).to_string()
}

fn size_of(task: &Value) -> String {
    let Value::Obj(members) = task else { return String::new() };
    crate::tasks::sensitivity::task_size(&crate::tasks::task_file::view(members))
}

/// Sets a member before `updatedAt`, where the app's object has it.
pub(super) fn put_before_stamp(members: &mut Vec<(String, Value)>, key: &str, value: Value) {
    members.retain(|(k, _)| k != key);
    let at = members.iter().position(|(k, _)| k == "updatedAt").unwrap_or(members.len());
    members.insert(at, (key.to_string(), value));
}

/// `boardSizeFor`.
fn board_size(task: &Value) -> &'static str {
    if word(task, "runBy") != "local" {
        return "big";
    }
    let copies = matches!(task.get("allowedPaths"), Some(Value::Arr(a)) if a.iter().any(|p| p.as_str().is_some_and(|p| p.starts_with("integrations/"))));
    let goal: String = word(task, "goal").chars().take(400).collect();
    let text = format!("{}\n{goal}", word(task, "title")).to_lowercase();
    let converts = ["המר", "העבר"].iter().any(|w| text.contains(w))
        || text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).any(|w| ["convert", "conversion", "port", "porting", "migrate"].contains(&w));
    if converts || copies || number(task, "maxFiles").is_some_and(|n| n > 15.0) { "big" } else { "small" }
}

impl TaskEngine {
    /// The note of a new task that OpenCode Go runs.
    pub(super) fn coder_note(&self, spec: &Value) -> String {
        let settings = self.host.settings();
        format!("Runs by itself on OpenCode Go · {}.", shown(&model_for(&settings, word(spec, "model"), &size_of(spec))))
    }

    /// The board's item for a new or released task (`addToBoard`). A board that does not take it leaves the task
    /// without one. A released task was saved before, so its item's id goes last, as the app writes it.
    pub(super) fn add_to_board(&self, id: &str, released: bool) -> Result<(), Refusal> {
        let Some(board) = self.host.board() else { return Ok(()) };
        let task = self.task(id)?;
        let settings = self.host.settings();
        let run_by = word(&task, "runBy");
        let executor = match run_by {
            "antigravity" => " (waits for Run on the PC)".to_string(),
            "gemini" => " (automatic, free Gemini)".to_string(),
            "gemini-code" => " (automatic, free Gemini key)".to_string(),
            "opencode" => format!(" (automatic, OpenCode Go · {})", shown(&model_for(&settings, word(&task, "model"), &size_of(&task)))),
            "claude" if matches!(settings.get("claude").and_then(|c| c.get("askRun")), Some(Value::Bool(false))) => " (Claude Code on the PC, automatic)".to_string(),
            "claude" => " (Claude Code on the PC, waits for Run)".to_string(),
            "codex" => " (Codex on the PC, automatic, ChatGPT plan)".to_string(),
            _ => String::new(),
        };
        let mut details = vec![format!("From the task inbox (tasks/{id}.md on {}).", word(&settings, "branch")), format!("Executor: {run_by}{executor}.")];
        if run_by != "gemini" {
            details.push(format!("Branch: {}", word(&task, "branch")));
        }
        let add = object(vec![
            ("op", Value::text("add")),
            ("title", Value::Str(format!("[Inbox {id}] {}", word(&task, "title")))),
            ("details", Value::Str(details.join("\n"))),
            ("size", Value::text(board_size(&task))),
        ]);
        let added = match board.change("claude", Value::Arr(vec![add])) {
            Ok(answer) => match answer.get("added") {
                Some(Value::Arr(a)) => a.last().map(|t| word(t, "id").to_string()).filter(|i| !i.is_empty()),
                _ => None,
            },
            Err(why) => {
                eprintln!("[tasks] {id}: the board did not take the task: {why}");
                None
            }
        };
        let Some(item) = added else { return Ok(()) };
        self.change(|st| {
            if let Some(t) = st.task_mut(id) {
                if released {
                    t.retain(|(k, _)| k != "boardId");
                    t.push(("boardId".to_string(), Value::text(&item)));
                } else {
                    put_before_stamp(t, "boardId", Value::text(&item));
                }
            }
            Ok(())
        })?;
        if run_by == "local" {
            let op = object(vec![("op", Value::text("edit")), ("id", Value::text(&item)), ("forKesher", Value::Bool(true))]);
            if let Err(why) = board.change("roee", Value::Arr(vec![op])) {
                eprintln!("[tasks] {id}: the board item was not marked for this PC: {why}");
            }
        }
        Ok(())
    }

    /// What a run's end does to the task's board item.
    pub(super) fn board_end(&self, id: &str) -> Result<(), Refusal> {
        let Some(board) = self.host.board() else { return Ok(()) };
        let task = self.task(id)?;
        let item = word(&task, "boardId");
        if item.is_empty() {
            return Ok(());
        }
        let status = word(&task, "status");
        let mut line = status.to_string();
        if yes(&task, "pushed") {
            line.push_str(&format!(": branch {} ({})", word(&task, "branch"), head(word(&task, "headSha"), 7)));
        }
        if !word(&task, "note").is_empty() {
            line.push_str(&format!(" — {}", word(&task, "note")));
        }
        let line = Value::text(head(&line, 1000));
        let op = match status {
            "done" => vec![("op", Value::text("done")), ("id", Value::text(item)), ("result", line)],
            "deferred-quota" | "waiting" => vec![("op", Value::text("note")), ("text", line), ("task", Value::text(item))],
            _ => vec![("op", Value::text("block")), ("id", Value::text(item)), ("result", line)],
        };
        if let Err(why) = board.change("kesher", Value::Arr(vec![object(op)])) {
            eprintln!("[tasks] {id}: the board item was not updated: {why}");
        }
        Ok(())
    }

    /// Why no OpenCode Go task starts now (`opencodeBlocked`).
    pub(super) fn coder_blocked(&self, coder: &dyn Coder) -> Result<Option<String>, Refusal> {
        let settings = self.host.settings();
        let opencode = settings.get("opencode");
        if matches!(opencode.and_then(|o| o.get("enabled")), Some(Value::Bool(false))) {
            return Ok(Some("OpenCode Go is off (Settings > Task inbox).".into()));
        }
        if !coder.ready() {
            return Ok(Some("Waiting for the OpenCode Go connection: add it with your key (Settings > Connections).".into()));
        }
        let cap = opencode.and_then(|o| number(o, "dailyCap")).unwrap_or(DAILY_CAP);
        let now = self.host.now();
        // A limit cools one model; the line waits only once every model of the plan is cooling down.
        if let Some(until) = self.change(|st| Ok(super::free::all_cooling_until(st, &settings, now)))? {
            return Ok(Some(format!("OpenCode Go limit reached until {}.", crate::tasks::schedule::iso(until))));
        }
        let used = self.change(|st| Ok(st.used(Day::Opencode, now)))?;
        Ok((used >= cap && self.free_model()?.is_none() && !self.free_service_ready(coder)).then(|| format!("Today's limit of {cap} OpenCode Go tasks is reached (Settings > Task inbox).")))
    }

    /// How many runs of this agent go at once (`ghostcliLanes`): GhostCLI's setting, else one.
    pub(super) fn lane_limit(&self, by: &str) -> usize {
        if by != GHOSTCLI.by || *locked(&self.ghostcli_serial) > self.host.now() {
            return 1;
        }
        let set = self.host.settings().get("ghostcli").and_then(|g| number(g, "parallel")).unwrap_or(3.0);
        set.round().clamp(1.0, 12.0) as usize
    }

    /// Starts the first waiting task of each agent the app runs.
    pub(super) fn pump_coder(&self) -> Result<(), Refusal> {
        self.pump_sent(&GHOSTCLI)?;
        self.pump_sent(&GEMINI_CODE)?;
        self.pump_research()?;
        self.pump_opencode()
    }

    /// Starts the first waiting OpenCode Go task, when none runs.
    fn pump_opencode(&self) -> Result<(), Refusal> {
        let Some(coder) = self.host.coder() else { return Ok(()) };
        let settings = self.host.settings();
        if !yes(&settings, "enabled") || yes(&settings, "paused") || word(&settings, "repo").is_empty() {
            return Ok(());
        }
        let now = self.host.now();
        let waits = |t: &Value| {
            word(t, "runBy") == "opencode" && !yes(t, "unqueued") && (word(t, "status") == "waiting" || (word(t, "status") == "deferred-quota" && number(t, "retryAt").unwrap_or(0.0) <= now))
        };
        let Some(id) = self.tasks()?.iter().find(|t| waits(t)).map(|t| word(t, "id").to_string()) else { return Ok(()) };
        if self.heavy_to_ghostcli(&id)? {
            self.pump_sent(&GHOSTCLI)?;
            return self.pump_opencode();
        }
        if let Some(no) = self.coder_blocked(coder.as_ref())? {
            return self.say_waiting(&id, &no);
        }
        self.start_lane(&id, &OPENCODE, None, coder)
    }

    /// Claims the task for its agent's one slot and follows its run on a thread of its own.
    pub(super) fn start_lane(&self, id: &str, lane: &'static Lane, sent: Option<Sent>, coder: Arc<dyn Coder>) -> Result<(), Refusal> {
        let id = id.to_string();
        let Some(engine) = self.me.upgrade() else { return Ok(()) };
        let Some(running) = self.host.begin_run() else { return Ok(()) };
        // No run while the project's drive is away or a drive is short of room.
        self.make_room()?;
        let (gone, low) = self.room();
        if let Some(why) = gone.then(|| DRIVE_NOTE.to_string()).or(low) {
            return self.say_waiting(&id, &why);
        }
        // The slot is taken under the lock, before anything slow.
        let stop = Arc::new(AtomicBool::new(false));
        let stopper: Stopper = {
            let stop = Arc::clone(&stop);
            Arc::new(move || stop.store(true, Ordering::SeqCst))
        };
        {
            let limit = self.lane_limit(lane.by);
            let mut coding = locked(&self.coding);
            if coding.iter().filter(|(l, _)| l == lane.by).count() >= limit || coding.iter().any(|(_, t)| *t == id) {
                return Ok(());
            }
            coding.push((lane.by.to_string(), id.clone()));
        }
        // The shared claim list first (docs/INBOX.md).
        let free = || locked(&self.coding).retain(|(_, t)| *t != id);
        let _starting = match self.claim_start(&id) {
            Ok(Claimed::Go(starting)) => starting,
            refused => {
                free();
                return match refused? {
                    Claimed::Taken(note) => self.taken(&id, &note),
                    _ => Ok(()),
                };
            }
        };
        // Claimed before the work folder, so nothing else moves or starts it meanwhile.
        let claimed = self.change(|st| {
            let Some(t) = st.task_mut(&id) else { return Ok(false) };
            let member = |t: &[(String, Value)], key: &str| t.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_str()).unwrap_or_default().to_string();
            if member(t, "runBy") != lane.by || !["waiting", "deferred-quota"].contains(&member(t, "status").as_str()) {
                return Ok(false);
            }
            for (key, value) in [("status", "running"), ("note", "Starting…")] {
                match t.iter_mut().find(|(k, _)| k == key) {
                    Some(slot) => slot.1 = Value::text(value),
                    None => put_before_stamp(t, key, Value::text(value)),
                }
            }
            Ok(true)
        });
        if !matches!(claimed, Ok(true)) {
            free();
            return claimed.map(drop);
        }
        locked(&self.stops).insert(id.clone(), Arc::clone(&stopper));
        std::thread::spawn(move || {
            let _running = running;
            let followed = engine.follow_coder(&id, lane, sent.as_ref(), coder.as_ref(), &stop);
            let ended = followed.is_ok();
            if let Err(why) = followed {
                eprintln!("[tasks] {id}: the run's end was not saved: {why}");
                if let Err(e) = engine.dropped(&id, lane.name, &why) {
                    eprintln!("[tasks] {id}: {}", e.error);
                }
            }
            engine.over(&id, &stopper);
            locked(&engine.coding).retain(|(_, t)| *t != id);
            // The next in line, only after an end that was saved: else the same task could be taken again and again.
            if let (true, Err(e)) = (ended, engine.pump_coder()) {
                eprintln!("[tasks] the next {} task did not start: {}", lane.name, e.error);
            }
        });
        Ok(())
    }

    /// The work folder the app may be given: the engine's own worktree of the run's branch, under a worktrees folder.
    fn handed_folder(&self, work: &Work) -> Result<(), String> {
        let (repo, dir) = (PathBuf::from(&work.repo), PathBuf::from(&work.path));
        OwnFolder { git: self.git.as_ref(), repo: &repo, dir: &dir, branch: &work.branch }.check_handed(&self.folders())
    }

    fn follow_coder(&self, id: &str, lane: &Lane, sent: Option<&Sent>, coder: &dyn Coder, stop: &AtomicBool) -> Result<(), String> {
        let task = self.task(id).map_err(|e| e.error)?;
        let settings = self.host.settings();
        let now = self.host.now();
        let pin = pinned_model(&task).map(str::to_string);
        let cap = settings.get("opencode").and_then(|o| number(o, "dailyCap")).unwrap_or(DAILY_CAP);
        let repo = PathBuf::from(word(&settings, "repo"));
        let has_file = |p: &str| repo.join(p).exists();
        // As the app: the note says where it goes on from, and the prompt names the branch the task had before this run.
        let had = word(&task, "branch").to_string();
        let resumes = resume_ref(self.git.as_ref(), Path::new(word(&settings, "repo")), &had, word(&task, "headSha"), word(&task, "status") == "partial" && yes(&task, "pushed")).is_some();
        let prompt = agent_prompt(&task, &had, word(&settings, "baseCheck"), &has_file);
        let choice = match sent {
            Some(_) => None,
            None => match self.choose_model(coder, &task, &prompt, cap).map_err(|e| e.error)? {
                Ok(choice) => Some(choice),
                Err(Held::Fail(note)) => return self.coder_failed(id, &note),
                Err(Held::Wait { retry_at, note }) => return self.coder_held(id, retry_at, &note),
            },
        };
        let model = match &choice {
            Some(choice) => choice.model.clone(),
            None => sent.and_then(|s| s.models.first()).map(|m| m.0.clone()).unwrap_or_default(),
        };
        let work = match self.work_folder(&task, lane.by, lane.short) {
            Ok(work) => work,
            Err(why) => {
                let note = format!("Could not make the work folder: {}", head(&why, 200));
                return self.coder_failed(id, &note);
            }
        };
        let used = match &choice {
            Some(_) => format!("{} · {}", lane.name, model_name(&model)),
            None => format!("{} · {}", lane.name, lane.shown(&model)),
        };
        self.change(|st| {
            // A started task counts toward GhostCLI's and Gemini code's own day, however it ends.
            if sent.is_some() {
                st.count(lane.day, "used", 1.0, now);
            }
            if let Some(t) = st.task_mut(id) {
                t.retain(|(k, _)| !["endedAt", "note", "summary", "headSha", "diff", "modelFallback", "mayTrain", "retryAt", "plan", "decisions", "watchLog", "review"].contains(&k.as_str()));
                for (key, value) in [
                    ("baseSha", Value::text(&work.base_sha)),
                    ("status", Value::text("running")),
                    ("branch", Value::text(&work.branch)),
                    ("startedAt", Value::number(now)),
                    ("steps", Value::number(0.0)),
                    ("checks", Value::Arr(Vec::new())),
                    ("files", Value::Arr(Vec::new())),
                    ("pushed", Value::Bool(false)),
                    ("resultWritten", Value::Bool(false)),
                    ("modelUsed", Value::text(&used)),
                ] {
                    match t.iter_mut().find(|(k, _)| k == key) {
                        Some(slot) => slot.1 = value,
                        None => t.push((key.to_string(), value)),
                    }
                }
                if resumes {
                    t.push(("note".to_string(), Value::Str(format!("Continuing from the partial branch {had}."))));
                }
            }
            Ok(())
        })
        .map_err(|e| e.error)?;
        self.log_run(id, "run-start", "info", vec![("requests", 0.0)], "");
        let task = self.task(id).map_err(|e| e.error)?;
        self.host.changed(&task);
        self.host.note(&object(vec![
            ("notify", Value::text(self.he_unless_english(lane.started[0], lane.started[1]))),
            ("body", Value::Str(format!("{} · {}", word(&task, "title"), lane.shown(&model)))),
            ("path", Value::Str(format!("#/task-inbox/{id}"))),
            ("category", Value::text("smallTasks")),
            ("ref", Value::Str(format!("agy-{id}"))),
        ]));
        let list = |key: &str| task.get(key).cloned().unwrap_or(Value::Arr(Vec::new()));
        let changed = || !changed_files(self.git.as_ref(), Path::new(&work.path)).is_empty() || !self.git.git(Path::new(&work.path), &["diff", "--name-only", &work.base_sha]).stdout.trim().is_empty();
        let (mut ran_on, mut exhausted) = (model.clone(), false);
        let mut ended_how = None;
        let said = if let Err(why) = self.handed_folder(&work) {
            Err(why)
        } else if stop.load(Ordering::SeqCst) {
            Err("stopped before it started".to_string())
        } else {
            let title: String = format!("{} {} · {}", lane.icon, lane.name, word(&task, "title")).chars().take(120).collect();
            let mut members = vec![
                ("worktree", Value::text(&work.path)),
                ("title", Value::Str(title)),
                ("prompt", Value::text(&prompt)),
                ("model", Value::text(&model)),
                ("paths", object(vec![("allowed", list("allowedPaths")), ("forbidden", list("forbiddenPaths"))])),
                ("run", object(vec![("executor", Value::text(lane.by)), ("taskId", Value::text(id)), ("branch", Value::text(&work.branch))])),
            ];
            match sent {
                Some(sent) => {
                    // The app checks the text once more against the task before it sends it.
                    members.push(("agent", Value::text(lane.by)));
                    members.push(("task", self.task(id).map_err(|e| e.error)?));
                    members.extend(sent.thinking.as_deref().map(|t| ("thinking", Value::text(t))));
                    let (end, last) = self.run_sent(coder, id, object(members), lane, sent, stop)?;
                    ran_on = last;
                    let said = match &end {
                        End::Done(text) => Ok(text.clone()),
                        End::Failed(e) => Err(e.clone()),
                        End::Limit(e, until) => Err(format!("{} limit reached until {} ({}).", lane.name, crate::tasks::schedule::iso(*until), head(e, 120))),
                        End::Server(e) => Err(format!("{}'s server did not complete the request ({e}); the work so far is kept.", lane.name)),
                        End::Busy => Err(format!("{}: too many requests at once.", lane.name)),
                        End::NoKey => Err(format!("{} got no API key.", lane.name)),
                    };
                    ended_how = Some(end);
                    said
                }
                None => match &choice {
                    Some(choice) => {
                        if training_risk(&model).is_some() {
                            self.change(|st| {
                                if let Some(t) = st.task_mut(id) {
                                    put_before_stamp(t, "mayTrain", Value::Bool(true));
                                }
                                Ok(())
                            })
                            .map_err(|e| e.error)?;
                        }
                        let (said, last, none_left) = self.run_models(coder, id, object(members), choice, &changed, stop).map_err(|e| e.error)?;
                        (ran_on, exhausted) = (last, none_left);
                        said
                    }
                    None => Err("no model was chosen".into()),
                },
            }
        };
        // Only the plan's counted models use the day (a task that ended on the free one cost nothing).
        if sent.is_none() && !super::idle::is_free(&ran_on) {
            self.change(|st| {
                st.count(Day::Opencode, "used", 1.0, now);
                Ok(())
            })
            .map_err(|e| e.error)?;
        }
        let stopped = stop.load(Ordering::SeqCst);
        // A limit, a server that did not answer and "too many at once" all put the task off, with its work kept.
        let waits = matches!(ended_how, Some(End::Limit(..) | End::Server(_) | End::Busy | End::NoKey));
        let quota = !stopped && (waits || (sent.is_none() && said.as_ref().err().is_some_and(|e| exhausted || super::idle::is_limit(e))));
        if let (true, Some(e)) = (quota, said.as_ref().err()) {
            self.log_at_step(id, "quota", "warning", head(e, 160));
        }
        let (ok, why, summary) = match said {
            _ if stopped => (false, USER_STOP.to_string(), String::new()),
            Ok(text) => (true, String::new(), text),
            Err(e) if quota && sent.is_none() => (false, format!("OpenCode Go's limit was reached; it goes again by itself later. {}", head(&e, 200)), String::new()),
            Err(e) => (false, head(&e, 300).to_string(), String::new()),
        };
        let why = match &pin {
            Some(pin) if !why.is_empty() && !stopped && !why.contains(pin.as_str()) => format!("{why} {}", pinned_reason(pin, "מחכים לו או מפסיקים", "it waits for it or stops")),
            _ => why,
        };
        let trimmed = summary.trim();
        let summary: String = trimmed.chars().skip(trimmed.chars().count().saturating_sub(2000)).collect();
        self.change(|st| {
            if let Some(t) = st.task_mut(id) {
                t.retain(|(k, _)| k != "summary");
                if !summary.is_empty() {
                    t.push(("summary".into(), Value::text(&summary)));
                }
            }
            Ok(())
        })
        .map_err(|e| e.error)?;
        let task = self.task(id).map_err(|e| e.error)?;
        let programs = self.host.programs();
        let tools = Tools { git: self.git.as_ref(), programs: programs.as_ref() };
        let plan = self.end_plan(&task);
        let mut host = EndHost { engine: self, id };
        let said = Said { by: lane.by, ok, why, quota, limited: quota, stuck: false };
        let ended = match finish_run(&self.queue, &mut host, &tools, &plan, &work, now, said)? {
            run::Outcome::Ended(ended) => ended,
            _ => return self.dropped(id, lane.name, "the task was taken over").map_err(|e| e.error),
        };
        if sent.is_none() && super::idle::is_free(&ran_on) {
            self.mark_free(id).map_err(|e| e.error)?;
        }
        self.after_coder(id, lane, &work.repo, &ended).map_err(|e| e.error)?;
        if lane.by == GHOSTCLI.by && sent.is_some() {
            self.note_relay_run(id, &ran_on, ended_how.as_ref().filter(|_| !stopped), now).map_err(|e| e.error)?;
        }
        match ended_how {
            Some(end) if !stopped => self.after_sent(id, lane, &end, now),
            _ => Ok(()),
        }
    }

    /// A step of a run that goes on now; a late one of an ended run changes nothing.
    pub(super) fn coder_step(&self, id: &str, steps: f64, note: Option<Value>) -> Result<Value, Refusal> {
        if !locked(&self.coding).iter().any(|(_, t)| t == id) {
            return Ok(Value::Bool(false));
        }
        self.change(|st| {
            let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id && word(t, "status") == "running") else { return Ok(()) };
            set(t, "steps", Value::number(steps.max(0.0)));
            if let Some(note) = note {
                let mut log = match t.get("stepLog") {
                    Some(Value::Arr(a)) => a.clone(),
                    _ => Vec::new(),
                };
                log.push(note);
                let from = log.len().saturating_sub(12);
                set(t, "stepLog", Value::Arr(log.split_off(from)));
            }
            Ok(())
        })?;
        let task = self.task(id)?;
        self.flag_over_usual(&task);
        self.host.changed(&task);
        Ok(Value::Bool(true))
    }

    /// Notes once on the task that its run takes far more requests than usual for this executor and size.
    fn flag_over_usual(&self, task: &Value) {
        let steps = number(task, "steps").unwrap_or(0.0);
        // The usage log is read every fifth step only.
        if steps % 5.0 != 0.0 {
            return;
        }
        let size = match task {
            Value::Obj(members) => crate::tasks::sensitivity::task_size(&crate::tasks::task_file::view(members)),
            _ => return,
        };
        let Some(usual) = self.usual_requests(word(task, "runBy"), &size).filter(|u| *u > 0.0 && steps > u * OVER_BASELINE) else { return };
        let id = word(task, "id");
        if locked(&self.told_over).insert(format!("{id}:{}", number(task, "startedAt").unwrap_or(0.0))) {
            self.watch_log(id, &format!("Over the usual: {steps} requests, over {OVER_BASELINE}x the usual {usual} for this size"));
        }
    }

    /// A run that starts later: the task says until when and why.
    fn coder_held(&self, id: &str, retry_at: f64, note: &str) -> Result<(), String> {
        self.change(|st| {
            if let Some(t) = st.task_mut(id) {
                for (key, value) in [("status", Value::text("deferred-quota")), ("retryAt", Value::number(retry_at)), ("note", Value::text(note))] {
                    match t.iter_mut().find(|(k, _)| k == key) {
                        Some(slot) => slot.1 = value,
                        None => put_before_stamp(t, key, value),
                    }
                }
            }
            Ok(())
        })
        .map_err(|e| e.error)
    }

    /// A run that could not be started: the task says why.
    pub(super) fn coder_failed(&self, id: &str, note: &str) -> Result<(), String> {
        let now = self.host.now();
        let scheduler = locked(&self.scheduler);
        self.change(|st| {
            scheduler.write_end(st, id, "failed", Some(note), now);
            Ok(())
        })
        .map_err(|e| e.error)
    }

    fn after_coder(&self, id: &str, lane: &Lane, repo: &str, ended: &run::Ended) -> Result<(), Refusal> {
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
        let big = size_of(&task) == "L";
        if next.is_none() {
            self.host.note(&object(vec![
                ("notify", Value::Str(format!("{icon} {} {}", lane.name, end_word(&status, &note)))),
                ("body", Value::Str(end_body(&task))),
                ("path", Value::Str(format!("#/task-inbox/{id}"))),
                ("ref", Value::Str(format!("agy-{id}"))),
                ("kind", Value::text(if status == "done" { "run-done" } else { "run-failed" })),
                ("phone", Value::Bool(big)),
                ("category", Value::text(if big { "bigTasks" } else { "smallTasks" })),
            ]));
        }
        let now = self.host.now();
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        let was = word(&task, "runBy").to_string();
        let order = self.failover_order();
        let actions = {
            let mut scheduler = locked(&self.scheduler);
            self.change(|st| {
                if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                    remember(t, now);
                    unset(t, "serverDrops");
                    if status == "deferred-quota" {
                        set(t, "retryAt", Value::number(now + LIMIT_MS));
                    }
                }
                if next.is_none() {
                    let rooms = self.rooms(&scheduler, st, &settings, &facts, &was);
                    scheduler.retry_later(st, &settings, &facts, id, &rooms, &order);
                }
                Ok(())
            })?;
            scheduler.take_actions()
        };
        // The next OpenCode Go task starts when this run's thread is over (`pump_coder`).
        self.act(actions)?;
        match next {
            Some(to) => self.hand_on(id, to),
            None => {
                self.tell_failed_on_most(id)?;
                self.tell_move(id, &was);
                Ok(())
            }
        }
    }
}
