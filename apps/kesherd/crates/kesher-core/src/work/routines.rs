//! The host of the routines keeper ([`crate::routines_2`], UA-11/12) and what drives it: the clock's tick, the folder
//! watcher and finished downloads. Chats, pipelines, self-work, the inbox's run and settings, the digest, Telegram and
//! the page fetch (with the owner's home-network rules, `home-net.ts`) are the app's and are asked of it, so each keeps
//! the app's own checks. While no app is connected nothing runs, so nothing is stamped as failed.
//!
//! The switch calls [`RoutineRunner::tick`] every few seconds, only while the routines are kesherd's
//! ([`crate::work::owner::Owner::may_run`]), on a thread of their own: an action is waited for.

#![allow(dead_code)]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use kesher_base::js;

use crate::json::Value;
use crate::routines::ROUTINE_CHAT_LIMIT_MS;
use crate::routines_2::{act, ActionResult, Deps, Job, Routines};
use super::{now_ms, CopyZone};
use crate::local_time::Zone;

use super::app_calls::{object, why, AppCalls};
use super::folder_watch::{FolderWatch, SETTLE_MS};

/// A short question.
const SOON: Duration = Duration::from_secs(30);
/// A page fetch (the app gives it 20 s), a start of self-work, a run of an inbox task.
const WORK: Duration = Duration::from_secs(120);
/// A routine's chat: the app's own limit and a little more.
const CHAT: Duration = Duration::from_millis(ROUTINE_CHAT_LIMIT_MS as u64 + 5 * 60_000);
/// A pipeline may make pictures for hours.
const PIPELINE: Duration = Duration::from_secs(6 * 3600);

/// The routines' actions, asked of the app.
pub(crate) struct RoutineHost {
    app: Arc<dyn AppCalls>,
    clock: fn() -> f64,
}

impl RoutineHost {
    pub(crate) fn new(app: Arc<dyn AppCalls>) -> RoutineHost {
        RoutineHost { app, clock: now_ms }
    }

    /// An action the app does: its `{ok, message, link}`.
    fn act(&self, name: &str, args: Value, wait: Duration) -> Result<ActionResult, String> {
        let answer = self.app.ask(name, args, wait).map_err(why)?;
        let text = |key: &str| answer.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        match answer.get("ok") {
            Some(Value::Bool(ok)) => Ok(ActionResult { ok: *ok, message: text("message"), link: text("link") }),
            _ => Err("KesherAI's answer could not be read.".into()),
        }
    }

    /// One flag of the app's state. No answer holds the routine.
    fn state(&self, key: &str, model: Option<&str>) -> bool {
        let args = object(model.map(|m| ("modelId", Value::text(m))).into_iter().collect());
        let answer = self.app.ask("routine.state", args, SOON);
        !matches!(answer.ok().as_ref().and_then(|a| a.get(key)), Some(Value::Bool(false)))
    }
}

impl Deps for RoutineHost {
    fn now_ms(&self) -> f64 {
        (self.clock)()
    }

    fn zone(&self, at: f64) -> i32 {
        CopyZone::of(self.app.copy().as_ref()).offset_minutes(at) as i32
    }

    fn new_id(&mut self) -> String {
        crate::knowledge_index::bases::new_id()
    }

    fn run_pipeline(&mut self, id: &str, inputs: &Value) -> Result<ActionResult, String> {
        self.act("routine.pipeline", object(vec![("id", Value::text(id)), ("inputs", inputs.clone())]), PIPELINE)
    }

    fn run_prompt(&mut self, name: &str, prompt: &str, model_id: Option<&str>, persona_id: Option<&str>, web: bool, folder: Option<&str>) -> Result<ActionResult, String> {
        let mut args = vec![("name", Value::text(name)), ("prompt", Value::text(prompt)), ("web", Value::Bool(web))];
        for (key, value) in [("modelId", model_id), ("personaId", persona_id), ("folder", folder)] {
            if let Some(value) = value {
                args.push((key, Value::text(value)));
            }
        }
        self.act("routine.prompt", object(args), CHAT)
    }

    fn start_self_work(&mut self, options: &Value) -> Option<Result<ActionResult, String>> {
        Some(self.act("routine.selfWork", options.clone(), WORK))
    }

    fn inbox_run(&mut self, task_id: &str) -> Option<Result<ActionResult, String>> {
        Some(self.act("routine.inboxRun", object(vec![("taskId", Value::text(task_id))]), WORK))
    }

    fn inbox_set(&mut self, patch: &Value) -> Option<Result<ActionResult, String>> {
        Some(self.act("routine.inboxSet", patch.clone(), WORK))
    }

    fn digest(&mut self) -> Option<Result<ActionResult, String>> {
        Some(self.act("routine.digest", object(Vec::new()), WORK))
    }

    fn busy(&self) -> bool {
        self.state("busy", None)
    }

    fn draining(&self) -> bool {
        self.state("draining", None)
    }

    fn local_held(&self, model_id: Option<&str>) -> bool {
        self.state("localHeld", model_id)
    }

    /// A long text is not put in a notification unless the settings copy says texts are included.
    fn notify(&mut self, title: &str, body: &str, path: &str) {
        let copy = self.app.copy();
        let full = matches!(copy.as_ref().and_then(|c| c.get("includeText")), Some(Value::Bool(true)));
        let body = if full || js::len(body) <= 80 { body } else { "Done — open KesherAI to read it." };
        let opts = object(vec![("category", Value::text("reminders")), ("path", Value::text(path)), ("tags", Value::Arr(vec![Value::text("alarm_clock")]))]);
        self.app.tell("notify", object(vec![("title", Value::text(title)), ("body", Value::text(body)), ("opts", opts)]));
    }

    fn discard(&mut self, link: &str) {
        self.app.tell("routine.discard", object(vec![("link", Value::text(link))]));
    }

    fn telegram(&mut self, text: &str) {
        self.app.tell("routine.telegram", object(vec![("text", Value::text(text))]));
    }

    fn page_text(&mut self, url: &str) -> Option<Result<String, String>> {
        let answer = match self.app.ask("routine.pageText", object(vec![("url", Value::text(url))]), WORK) {
            // Not an error of the page: look again at the next turn.
            Err(crate::tasks::app_link::Unanswered::Closed | crate::tasks::app_link::Unanswered::Refused) => return None,
            answer => answer.map_err(why),
        };
        Some(answer.and_then(|a| a.as_str().map(String::from).ok_or_else(|| "KesherAI's answer could not be read.".into())))
    }

    fn reads_pages(&self) -> bool {
        true
    }
}

/// When the file was last written and how long it is.
fn stamp(file: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::metadata(file).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

/// The keeper with its watchers.
pub(crate) struct RoutineRunner {
    keeper: Routines<RoutineHost>,
    app: Arc<dyn AppCalls>,
    file: PathBuf,
    seen: Option<(SystemTime, u64)>,
    watches: HashMap<String, FolderWatch>,
    /// A folder routine's last change: it runs when quiet for [`SETTLE_MS`].
    changed_at: HashMap<String, f64>,
}

impl RoutineRunner {
    /// The routines of a data folder, with the defaults the app makes. Nothing is read until the first tick.
    pub(crate) fn new(data: &Path, app: Arc<dyn AppCalls>) -> RoutineRunner {
        Self::with(data, app.clone(), RoutineHost::new(app), true)
    }

    fn with(data: &Path, app: Arc<dyn AppCalls>, host: RoutineHost, defaults: bool) -> RoutineRunner {
        let file = data.join("routines.json");
        RoutineRunner { keeper: Routines::new(file.clone(), host, defaults), app, file, seen: None, watches: HashMap::new(), changed_at: HashMap::new() }
    }

    /// Reads the routines, or reads them again when another writer changed the file.
    fn refresh(&mut self) -> Result<(), String> {
        if self.seen.is_some() && stamp(&self.file) != self.seen {
            self.keeper.reload()?;
        } else {
            self.keeper.start()?;
        }
        self.seen = stamp(&self.file);
        Ok(())
    }

    /// One look: what is due, the folders that changed. Nothing while no app is connected.
    ///
    /// # Errors
    /// `routines.json` cannot be read; it is then left as it is.
    pub(crate) fn tick(&mut self) -> Result<(), String> {
        if !self.app.connected() {
            return Ok(());
        }
        self.refresh()?;
        self.keeper.tick();
        self.watch_folders();
        self.seen = stamp(&self.file);
        Ok(())
    }

    fn watch_folders(&mut self) {
        let now = self.keeper.deps().now_ms();
        let want: HashMap<String, String> = self.keeper.folders().into_iter().collect();
        self.watches.retain(|id, w| want.get(id).is_some_and(|path| path == w.path()));
        self.changed_at.retain(|id, _| want.contains_key(id));
        for (id, path) in want {
            let watch = self.watches.entry(id.clone()).or_insert_with(|| FolderWatch::new(&path));
            for name in watch.changes() {
                if self.keeper.folder_changed(&id, &name) {
                    self.changed_at.insert(id.clone(), now);
                }
            }
        }
        let quiet: Vec<String> = self.changed_at.iter().filter(|(_, at)| now - **at >= SETTLE_MS).map(|(id, _)| id.clone()).collect();
        for id in quiet {
            self.changed_at.remove(&id);
            self.keeper.folder_settled(&id);
        }
    }

    /// A download finished (the app's downloads say so).
    ///
    /// # Errors
    /// As [`RoutineRunner::tick`].
    pub(crate) fn on_download(&mut self, label: &str) -> Result<(), String> {
        if !self.app.connected() {
            return Ok(());
        }
        self.refresh()?;
        self.keeper.on_download(label);
        self.seen = stamp(&self.file);
        Ok(())
    }
}

/// What the routines' routes do (`port/routines.rs`).
pub trait RoutineDesk: Send + Sync {
    /// The routines with their next time and whether each runs now.
    ///
    /// # Errors
    /// (status, message).
    fn list(&self) -> Result<Value, (u16, String)>;
    /// Adds or changes one. The app checked who asks and what folder or command it names.
    ///
    /// # Errors
    /// As [`RoutineDesk::list`].
    fn save(&self, routine: &Value) -> Result<Value, (u16, String)>;
    /// # Errors
    /// As [`RoutineDesk::list`].
    fn remove(&self, id: &str) -> Result<(), (u16, String)>;
    /// Starts one now, or those a finished download wakes (`Err`: the label).
    ///
    /// # Errors
    /// As [`RoutineDesk::list`].
    fn run(&self, what: Result<&str, &str>) -> Result<(), (u16, String)>;
}

/// The one keeper that writes `routines.json`, shared by its clock and the routes. Actions run each on a thread of
/// their own, so the list is read and changed while a routine's chat goes on.
pub struct SharedRoutines {
    data: PathBuf,
    app: Arc<dyn AppCalls>,
    may: fn() -> bool,
    /// The keeper and which one it is: a run started by an earlier one is not written by a later one.
    state: Mutex<(u64, Option<RoutineRunner>)>,
}

impl SharedRoutines {
    pub(crate) fn new(data: &Path, app: Arc<dyn AppCalls>, may: fn() -> bool) -> Arc<SharedRoutines> {
        Arc::new(SharedRoutines { data: data.to_path_buf(), app, may, state: Mutex::new((0, None)) })
    }

    fn state(&self) -> MutexGuard<'_, (u64, Option<RoutineRunner>)> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Does `step` on the keeper (made on first use), then starts what it left to do.
    fn with<T>(self: &Arc<Self>, step: impl FnOnce(&mut RoutineRunner) -> Result<T, String>) -> Result<T, String> {
        let mut state = self.state();
        let generation = state.0;
        let runner = state.1.get_or_insert_with(|| {
            let mut runner = RoutineRunner::new(&self.data, Arc::clone(&self.app));
            runner.keeper.defer();
            runner
        });
        let out = step(runner);
        let jobs = runner.keeper.jobs();
        runner.seen = stamp(&runner.file);
        drop(state);
        for job in jobs {
            let desk = Arc::clone(self);
            std::thread::spawn(move || desk.perform(generation, job));
        }
        out
    }

    fn perform(&self, generation: u64, job: Job) {
        let done = act(&mut RoutineHost::new(Arc::clone(&self.app)), &job);
        let mut state = self.state();
        // Handed back meanwhile: the app is the writer now, so nothing is written here.
        if state.0 != generation || !(self.may)() {
            return;
        }
        if let Some(runner) = state.1.as_mut() {
            if runner.refresh().is_ok() {
                runner.keeper.finish(job, done);
                runner.seen = stamp(&runner.file);
            }
        }
    }

    /// One look of the clock. Handed back: the keeper is dropped, so the file is read afresh the next time.
    pub(crate) fn tick(self: &Arc<Self>) {
        if !(self.may)() {
            let mut state = self.state();
            if state.1.take().is_some() {
                state.0 += 1;
            }
            return;
        }
        if let Err(why) = self.with(RoutineRunner::tick) {
            eprintln!("[work] the routines did not run: {why}");
        }
    }
}

impl RoutineDesk for Arc<SharedRoutines> {
    fn list(&self) -> Result<Value, (u16, String)> {
        self.with(|r| r.refresh().and_then(|()| r.keeper.list())).map(Value::Arr).map_err(|e| (500, e))
    }

    fn save(&self, routine: &Value) -> Result<Value, (u16, String)> {
        self.with(|r| r.refresh().and_then(|()| r.keeper.save(routine))).map_err(|e| (400, e))
    }

    fn remove(&self, id: &str) -> Result<(), (u16, String)> {
        self.with(|r| r.refresh().and_then(|()| r.keeper.remove(id))).map_err(|e| (500, e))
    }

    fn run(&self, what: Result<&str, &str>) -> Result<(), (u16, String)> {
        let step = |r: &mut RoutineRunner| {
            r.refresh()?;
            match what {
                Ok(id) => r.keeper.run_now(id, ""),
                Err(label) => r.keeper.on_download(label),
            }
            Ok(())
        };
        self.with(step).map_err(|e| (500, e))
    }
}

#[cfg(test)]
#[path = "routines_tests.rs"]
mod tests;
