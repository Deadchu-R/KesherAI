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
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use kesher_base::js;

use crate::json::Value;
use crate::routines::ROUTINE_CHAT_LIMIT_MS;
use crate::routines_2::{ActionResult, Deps, Routines};
use crate::work::{now_ms, CopyZone};
use crate::local_time::Zone;

use super::ua_app::{object, why, AppCalls};
use super::ua_watch::{FolderWatch, SETTLE_MS};

/// A short question.
const SOON: Duration = Duration::from_secs(30);
/// A page fetch (the app gives it 20 s), a start of self-work, a run of an inbox task.
const WORK: Duration = Duration::from_secs(120);
/// A routine's chat: the app's own limit and a little more.
const CHAT: Duration = Duration::from_millis(ROUTINE_CHAT_LIMIT_MS as u64 + 5 * 60_000);
/// A pipeline may make pictures for hours.
const PIPELINE: Duration = Duration::from_secs(6 * 3600);

/// The routines' actions, asked of the app.
pub(super) struct RoutineHost {
    app: Arc<dyn AppCalls>,
    clock: fn() -> f64,
}

impl RoutineHost {
    pub(super) fn new(app: Arc<dyn AppCalls>) -> RoutineHost {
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
pub(super) struct RoutineRunner {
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
    pub(super) fn new(data: &Path, app: Arc<dyn AppCalls>) -> RoutineRunner {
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
    pub(super) fn tick(&mut self) -> Result<(), String> {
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
    pub(super) fn on_download(&mut self, label: &str) -> Result<(), String> {
        if !self.app.connected() {
            return Ok(());
        }
        self.refresh()?;
        self.keeper.on_download(label);
        self.seen = stamp(&self.file);
        Ok(())
    }
}

/// No routes.
pub(super) static ROUTES: &[super::Route] = &[];

#[cfg(test)]
#[path = "../ua_routines_tests.rs"]
mod tests;
