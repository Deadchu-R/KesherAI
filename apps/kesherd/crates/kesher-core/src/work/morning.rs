//! The host of the lead's morning pass ([`crate::lead_inbox::LeadMorning`], UA-18): the board is the task engine's,
//! `lead-morning.json` is kesherd's, the channel and the notice are the app's. It proposes; only the owner's `approve`
//! acts, through the engine.
//!
//! The switch ticks [`MorningRunner::tick`] every [`EVERY_MS`] while the loop is kesherd's, and moves the three
//! `/api/lead-chat/morning` routes here with it.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::json::Value;
use crate::lead_inbox::{LeadMorning, MorningHost};
use crate::settings_store::write_safe;
use crate::tasks::engine_api::{Call, Engine};

use super::app_calls::{object, AppCalls};
use super::lead_calls::{english, notify, post, setting};
use super::{now_ms, CopyZone};

/// The morning pass's timer.
pub(crate) const EVERY_MS: u64 = 5 * 60_000;

/// What the app gives the pass of a task.
const FIELDS: [&str; 11] = ["id", "title", "goal", "status", "runBy", "kind", "size", "priority", "category", "addedAt", "standing"];

struct Board {
    engine: Arc<dyn Engine>,
    app: Arc<dyn AppCalls>,
}

impl Board {
    fn method(&self, name: &'static str, args: Vec<Value>) -> Result<Value, String> {
        self.engine.call(Call::Method { name, args: object(vec![("args", Value::Arr(args))]) }).map_err(|e| e.error)
    }
}

impl MorningHost for Board {
    fn tasks(&mut self) -> Result<Vec<Value>, String> {
        let Value::Arr(tasks) = self.method("list", Vec::new())? else { return Err("the engine's list is not a list".into()) };
        Ok(tasks.iter().map(|t| object(FIELDS.iter().filter_map(|k| t.get(k).map(|v| (*k, v.clone()))).collect())).collect())
    }

    fn set_priority(&mut self, id: &str, priority: &str) -> Result<(), String> {
        self.method("setPriority", vec![Value::text(id), Value::text(priority)]).map(drop)
    }

    fn skip(&mut self, id: &str, note: &str) -> Result<(), String> {
        self.engine.call(Call::Skip { id: id.to_string(), note: Some(note.to_string()) }).map(drop).map_err(|e| e.error)
    }

    fn for_claude(&mut self, kind: &str, text: &str) {
        if !post(&*self.app, kind, text) {
            let (title, body) = if english(&*self.app) {
                ("Lead chat", "An approved proposal was not passed to Claude: it looks like it holds a key or a token.")
            } else {
                ("שיחת הניהול", "הצעה שאושרה לא הועברה לקלוד: נראה שיש בה מפתח או טוקן.")
            };
            notify(&*self.app, title, body, "#/lead");
        }
    }

    fn notify(&mut self, count: usize) {
        let (title, body) = if english(&*self.app) { (format!("☀ {count} morning proposals"), "Lead chat") } else { (format!("☀ {count} הצעות מהבוקר"), "שיחת ניהול") };
        notify(&*self.app, &title, body, "#/lead");
    }

    fn write(&mut self, file: &Path, text: &str) {
        let _ = write_safe(file, text.as_bytes());
    }
}

/// The morning pass with its file.
pub(crate) struct MorningRunner {
    morning: LeadMorning,
    board: Board,
    file: PathBuf,
    loaded: bool,
}

impl MorningRunner {
    /// Of a data folder. Nothing is read until the first use.
    pub(crate) fn new(data: &Path, engine: Arc<dyn Engine>, app: Arc<dyn AppCalls>) -> MorningRunner {
        MorningRunner { morning: LeadMorning::default(), board: Board { engine, app }, file: data.join("lead-morning.json"), loaded: false }
    }

    fn load(&mut self, now: f64) -> Result<(), String> {
        if !self.loaded {
            let text = match std::fs::read_to_string(&self.file) {
                Ok(text) => Some(text),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(_) => return Err("lead-morning.json could not be read".into()),
            };
            self.morning.load(text.as_deref(), now).map_err(|_| "lead-morning.json could not be read".to_string())?;
            self.loaded = true;
        }
        Ok(())
    }

    fn zone(&self) -> CopyZone {
        CopyZone::of(self.board.app.copy().as_ref())
    }

    /// `taskInbox.leadMorning`, only while the inbox is on.
    fn settings(&self) -> Option<Value> {
        (setting(&*self.board.app, "enabled") == Some(Value::Bool(true))).then(|| setting(&*self.board.app, "leadMorning")).flatten()
    }

    /// Runs the pass when it is due. Nothing while no app is connected (the notice would be lost).
    ///
    /// # Errors
    /// The file or the board cannot be read.
    pub(crate) fn tick(&mut self, now: f64) -> Result<(), String> {
        if !self.board.app.connected() {
            return Ok(());
        }
        self.load(now)?;
        let (settings, zone) = (self.settings(), self.zone());
        self.morning.tick(settings.as_ref(), &zone, now, &self.file, &mut self.board)
    }

    /// "Check now".
    ///
    /// # Errors
    /// As [`MorningRunner::tick`].
    pub(crate) fn run(&mut self, now: f64) -> Result<Vec<Value>, String> {
        self.load(now)?;
        let zone = self.zone();
        self.morning.run(&zone, now, &self.file, &mut self.board)
    }

    /// The route's answer: the proposals waiting and the remembered answers' count.
    ///
    /// # Errors
    /// The file cannot be read.
    pub(crate) fn list(&mut self, now: f64) -> Result<Value, String> {
        self.load(now)?;
        Ok(object(vec![("proposals", Value::Arr(self.morning.list(now))), ("remembered", Value::number(self.morning.memory_size() as f64))]))
    }

    /// The owner's answer (`approve`, `reject` or `later`). The route names who may give it. `false`: no such one.
    ///
    /// # Errors
    /// A bad answer, the file, or the engine's refusal (the proposal then stays).
    pub(crate) fn decide(&mut self, id: &str, decision: &str, now: f64) -> Result<bool, String> {
        if id.len() > 120 || !["approve", "reject", "later"].contains(&decision) {
            return Err("Pick a proposal and approve, reject or later.".into());
        }
        self.load(now)?;
        self.morning.decide(id, decision, now, &self.file, &mut self.board)
    }
}

/// What the morning pass's routes do (`port/lead_morning.rs`).
pub trait MorningDesk: Send + Sync {
    /// The proposals waiting and the remembered answers' count.
    ///
    /// # Errors
    /// (status, message).
    fn view(&self) -> Result<Value, (u16, String)>;
    /// The owner's answer. `false`: no such proposal.
    ///
    /// # Errors
    /// As [`MorningDesk::view`].
    fn answer(&self, id: &str, decision: &str) -> Result<bool, (u16, String)>;
    /// "Check now": the new proposals.
    ///
    /// # Errors
    /// As [`MorningDesk::view`].
    fn check(&self) -> Result<Vec<Value>, (u16, String)>;
}

/// The one runner that writes `lead-morning.json`, shared by its clock and the routes.
pub struct SharedMorning {
    data: PathBuf,
    engine: Arc<dyn Engine>,
    app: Arc<dyn AppCalls>,
    runner: Mutex<Option<MorningRunner>>,
}

impl SharedMorning {
    pub(crate) fn new(data: &Path, engine: Arc<dyn Engine>, app: Arc<dyn AppCalls>) -> Arc<SharedMorning> {
        Arc::new(SharedMorning { data: data.to_path_buf(), engine, app, runner: Mutex::new(None) })
    }

    fn lock(&self) -> MutexGuard<'_, Option<MorningRunner>> {
        self.runner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn with<T>(&self, step: impl FnOnce(&mut MorningRunner) -> Result<T, String>) -> Result<T, String> {
        step(self.lock().get_or_insert_with(|| MorningRunner::new(&self.data, Arc::clone(&self.engine), Arc::clone(&self.app))))
    }

    /// The app may run the pass again: what is kept is dropped, so the file is read afresh the next time.
    pub(crate) fn forget(&self) {
        self.lock().take();
    }

    /// One look of the clock.
    pub(crate) fn tick(&self) {
        if let Err(why) = self.with(|r| r.tick(now_ms())) {
            eprintln!("[work] the lead's morning pass did not run: {why}");
        }
    }
}

impl MorningDesk for SharedMorning {
    fn view(&self) -> Result<Value, (u16, String)> {
        self.with(|r| r.list(now_ms())).map_err(|e| (500, e))
    }

    fn answer(&self, id: &str, decision: &str) -> Result<bool, (u16, String)> {
        self.with(|r| r.decide(id, decision, now_ms())).map_err(|e| (400, e))
    }

    fn check(&self) -> Result<Vec<Value>, (u16, String)> {
        self.with(|r| r.run(now_ms())).map_err(|e| (400, e))
    }
}
