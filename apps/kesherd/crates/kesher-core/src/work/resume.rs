//! The host of the "Continue what was running" card ([`crate::resume_board`], UA-22). The record (`resume.json`) is
//! kesherd's; what runs now, and continuing or dropping it, are the app's: each area is asked by its name
//! (`resume.area`), and the app answers with its own source of that name (`core/kesherd-resume.ts`). No timer: the app
//! calls the routes of [`crate::port`] (`work_cards.rs`), and saves the card before it closes.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use crate::json::Value;
use crate::resume_board::{ResumeBoard, ResumeIo, ResumeSource};
use crate::settings_store::write_safe;

use super::app_calls::{object, why, AppCalls};
use super::lead_calls::SOON;
use super::per_run::{started_at, PerRun};

/// The app's areas (`server/build-resume.ts`, `routes/downloads.ts`), in the card's order.
pub(crate) const AREAS: [&str; 7] = ["chat", "helper", "inbox", "self-work", "engine-sync", "download", "lead"];

/// As the app's own waits: at a close, after the start, and for the card.
const SNAPSHOT: Duration = Duration::from_secs(2);
const FOUND: Duration = Duration::from_secs(10);
const ALIVE: Duration = Duration::from_secs(3);

struct Record(PathBuf);

impl ResumeIo for Record {
    fn read(&mut self) -> Option<String> {
        std::fs::read_to_string(&self.0).ok()
    }

    fn write(&mut self, text: &str) {
        let _ = write_safe(&self.0, text.as_bytes());
    }
}

/// One area of the app.
struct AppArea {
    name: &'static str,
    app: Arc<dyn AppCalls>,
}

impl AppArea {
    fn question(&self, op: &str, mut args: Vec<(&str, Value)>, wait: Duration) -> Result<Value, String> {
        args.insert(0, ("name", Value::text(self.name)));
        args.insert(0, ("op", Value::text(op)));
        self.app.ask("resume.area", object(args), wait).map_err(why)
    }

    fn items(&self, op: &str, args: Vec<(&str, Value)>, wait: Duration) -> Result<Vec<Value>, String> {
        match self.question(op, args, wait)? {
            Value::Arr(all) => Ok(all),
            _ => Err("KesherAI's answer could not be read.".into()),
        }
    }
}

impl ResumeSource for AppArea {
    fn snapshot(&mut self, reason: &str, _: f64) -> Result<Vec<Value>, String> {
        self.items("snapshot", vec![("reason", Value::text(reason))], SNAPSHOT)
    }

    fn found(&mut self, saved: &[Value], _: f64) -> Result<Vec<Value>, String> {
        self.items("found", vec![("saved", Value::Arr(saved.to_vec()))], FOUND)
    }

    /// An item the app does not answer for stays on the card.
    fn alive(&mut self, item: &Value) -> Result<bool, String> {
        Ok(self.question("alive", vec![("item", item.clone())], ALIVE) != Ok(Value::Bool(false)))
    }

    fn resume(&mut self, item: &Value, local: bool) -> Result<(), String> {
        self.question("continue", vec![("item", item.clone()), ("local", Value::Bool(local))], SOON).map(drop)
    }

    fn discard(&mut self, item: &Value) -> Result<(), String> {
        self.question("drop", vec![("item", item.clone())], SOON).map(drop)
    }
}

/// The card with its areas.
pub(crate) struct ResumeRunner {
    board: ResumeBoard<dyn ResumeSource + Send>,
    io: Record,
    app: Arc<dyn AppCalls>,
}

impl ResumeRunner {
    /// Of a data folder.
    pub(crate) fn new(data: &Path, app: Arc<dyn AppCalls>) -> ResumeRunner {
        let mut board: ResumeBoard<dyn ResumeSource + Send> = ResumeBoard::empty();
        for name in AREAS {
            board.add(name, Box::new(AppArea { name, app: app.clone() }));
        }
        ResumeRunner { board, io: Record(data.join("resume.json")), app }
    }

    fn ready(&self) -> Result<(), String> {
        if self.app.connected() { Ok(()) } else { Err("KesherAI is closed.".into()) }
    }

    /// Writes the record before a close (`shutdown`, `update` or `restart`), while the app still answers.
    ///
    /// # Errors
    /// No app.
    pub(crate) fn save(&mut self, reason: &str, now: f64) -> Result<usize, String> {
        self.ready()?;
        Ok(self.board.save(reason, now, &mut self.io))
    }

    /// After the app's start: reads the record and adds what each area's own store kept.
    ///
    /// # Errors
    /// No app.
    pub(crate) fn start(&mut self, now: f64) -> Result<(), String> {
        self.ready()?;
        self.board.start(now, &mut self.io);
        Ok(())
    }

    /// Puts one item on the card while KesherAI runs.
    ///
    /// # Errors
    /// No app.
    pub(crate) fn push(&mut self, item: Value, now: f64) -> Result<(), String> {
        self.ready()?;
        self.board.push(item, now, &mut self.io);
        Ok(())
    }

    /// What the card shows. Without an app nothing is judged gone.
    ///
    /// # Errors
    /// No app.
    pub(crate) fn list(&mut self, now: f64) -> Result<Value, String> {
        self.ready()?;
        Ok(self.board.list(now, &mut self.io))
    }

    /// `continue` or `drop` of one item; `local` is the route's finding that this computer asks. `false`: no such item.
    ///
    /// # Errors
    /// A bad action, no app, or why the area cannot.
    pub(crate) fn act(&mut self, id: &str, action: &str, local: bool, now: f64) -> Result<bool, String> {
        if !["continue", "drop"].contains(&action) {
            return Err("Continue or drop.".into());
        }
        self.ready()?;
        self.board.act(id, action == "continue", local, now, &mut self.io)
    }

    /// Drops every item that waits; the number dropped.
    ///
    /// # Errors
    /// No app.
    pub(crate) fn drop_waiting(&mut self, now: f64) -> Result<usize, String> {
        self.ready()?;
        Ok(self.board.drop_waiting(now, &mut self.io))
    }
}

/// What the card's routes ask of kesherd's card.
pub(crate) trait CardDesk: Send + Sync {
    /// Does one thing with the card of this run of the app.
    fn with(&self, step: &mut dyn FnMut(&mut ResumeRunner));
}

/// The card behind the routes.
pub(crate) struct SharedResume {
    data: PathBuf,
    app: Arc<dyn AppCalls>,
    seated_at: f64,
    held: Mutex<PerRun<ResumeRunner>>,
}

impl SharedResume {
    /// Of a data folder, seated at `now`.
    pub(crate) fn new(data: &Path, app: Arc<dyn AppCalls>, now: f64) -> SharedResume {
        SharedResume { data: data.to_path_buf(), app, seated_at: now, held: Mutex::default() }
    }

    /// The app has the card again: it is read anew at the next hand-over.
    pub(crate) fn forget(&self) {
        // Never waits: a card being asked of the app is forgotten at a later look.
        if let Ok(mut held) = self.held.try_lock() {
            held.forget();
        }
    }
}

impl CardDesk for SharedResume {
    fn with(&self, step: &mut dyn FnMut(&mut ResumeRunner)) {
        let started = started_at(&*self.app, self.seated_at);
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        step(held.of(started, |_| ResumeRunner::new(&self.data, self.app.clone())));
    }
}
