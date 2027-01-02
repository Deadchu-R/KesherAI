//! The hosts of the lead session ([`crate::lead_session`], UA-20) and of the night lead watchdog
//! ([`crate::night_lead_watchdog`], UA-19), which share the lead's life signs. The resume note and the night events are
//! kesherd's files; the channel line, the notice and the start of a lead are the app's.
//!
//! The loop `lead-session` runs [`SharedLead::tick`] every [`SESSION_EVERY_MS`], only while it is kesherd's; the app's
//! own lead session is then not started. The life signs are the app's (`lead.lastSeen`), so the update waiter reads the
//! lead's hold in the app, as before. Before the app closes it asks for the resume note ([`LeadNotes`]).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use crate::json::Value;
use crate::lead_session::{LeadHost, LeadSession};
use crate::night_lead_watchdog::{NightLeadWatchdog, WatchdogHost, DEFAULT_INTERVAL_MS};
use crate::settings_store::write_safe;

use super::app_calls::{object, why, AppCalls};
use super::lead_calls::{english, notify, post, project_has, safe_for_model, setting, SOON};
use super::per_run::{started_at, PerRun};
use super::CopyZone;

/// The lead session's timer.
pub(crate) const SESSION_EVERY_MS: u64 = 60_000;
/// The night watchdog's timer.
pub(crate) const NIGHT_EVERY_MS: u64 = DEFAULT_INTERVAL_MS as u64;

/// One of the two hosts' file, and the app.
struct Files {
    app: Arc<dyn AppCalls>,
    file: PathBuf,
}

impl Files {
    fn read_file(&self) -> Option<String> {
        std::fs::read_to_string(&self.file).ok()
    }

    fn write_file(&self, text: &str) {
        let _ = write_safe(&self.file, text.as_bytes());
    }

    fn title(&self) -> &'static str {
        if english(&*self.app) { "Lead chat" } else { "שיחת הניהול" }
    }

    /// Starts a lead in the app, only with the owner's switch on (the app checks it too).
    fn wake_lead(&self, prompt: &str) -> Result<(), String> {
        if setting(&*self.app, "leadAutoResume") != Some(Value::Bool(true)) {
            return Err("automatic restart of the lead is off (taskInbox.leadAutoResume)".into());
        }
        if !safe_for_model(prompt) {
            return Err("the prompt looks like it holds a key or a token".into());
        }
        self.app.ask("lead.wake", object(vec![("prompt", Value::text(prompt))]), SOON).map(drop).map_err(why)
    }
}

impl LeadHost for Files {
    fn read(&mut self) -> Option<String> {
        self.read_file()
    }

    fn write(&mut self, text: &str) {
        self.write_file(text);
    }

    fn remove(&mut self) {
        let _ = std::fs::remove_file(&self.file);
    }

    fn post(&mut self, text: &str) {
        post(&*self.app, "question", text);
    }

    fn notify(&mut self, text: &str) {
        notify(&*self.app, self.title(), text, "#/lead");
    }

    fn wake(&mut self, prompt: &str) -> Result<(), String> {
        self.wake_lead(prompt)
    }

    fn draining(&mut self) -> bool {
        self.app.ask("draining", object(Vec::new()), SOON).is_ok_and(|v| v == Value::Bool(true))
    }

    fn has_file(&self, path: &str) -> bool {
        project_has(&*self.app, path)
    }

    fn english(&self) -> bool {
        english(&*self.app)
    }
}

/// The watchdog's host: a start of the lead goes through the session, as the app's does.
struct Night<'a> {
    files: Files,
    lead: &'a mut LeadSession,
    session: &'a mut Files,
    now: f64,
}

impl WatchdogHost for Night<'_> {
    fn read(&mut self) -> Option<String> {
        self.files.read_file()
    }

    fn write(&mut self, text: &str) {
        self.files.write_file(text);
    }

    fn last_seen(&mut self) -> Option<f64> {
        self.lead.last()
    }

    fn enabled(&mut self) -> bool {
        setting(&*self.files.app, "leadAutoResume") == Some(Value::Bool(true))
    }

    fn wake(&mut self, prompt: &str) -> Result<(), String> {
        self.lead.restart(prompt, self.now, self.session)
    }

    fn notify(&mut self, text: &str) {
        notify(&*self.files.app, self.files.title(), text, "#/lead");
    }

    fn has_file(&self, path: &str) -> bool {
        project_has(&*self.files.app, path)
    }

    fn english(&self) -> bool {
        english(&*self.files.app)
    }
}

/// The lead session with the night watchdog.
pub(crate) struct LeadRunner {
    session: LeadSession,
    watchdog: NightLeadWatchdog,
    files: Files,
    night_file: PathBuf,
}

impl LeadRunner {
    /// Of a data folder, for a KesherAI that started at `started_at`. Nothing is read until the first look.
    pub(crate) fn new(data: &Path, app: Arc<dyn AppCalls>, started_at: f64) -> LeadRunner {
        let files = Files { app, file: data.join("lead-session.json") };
        LeadRunner { session: LeadSession::new(started_at), watchdog: NightLeadWatchdog::default(), files, night_file: data.join("night-lead-watchdog.json") }
    }

    /// A life sign of the lead.
    pub(crate) fn seen(&mut self, at: f64) {
        if self.session.last().is_none_or(|last| at > last) {
            self.session.seen(at);
        }
    }

    /// Takes over the app's last life sign.
    fn sync_seen(&mut self) {
        if let Some(at) = self.files.app.ask("lead.lastSeen", object(Vec::new()), SOON).ok().and_then(|v| v.as_f64()) {
            self.seen(at);
        }
    }

    /// The drain notice and the resume after a restart. Nothing while no app is connected, so no note is lost.
    ///
    /// # Errors
    /// `lead-session.json` is not JSON; it is left as it is.
    pub(crate) fn tick_session(&mut self, now: f64) -> Result<(), String> {
        if !self.files.app.connected() {
            return Ok(());
        }
        self.sync_seen();
        self.session.tick(now, &mut self.files).map(drop).map_err(|_| "lead-session.json could not be read".into())
    }

    /// One look of the night watchdog.
    ///
    /// # Errors
    /// `night-lead-watchdog.json` is not JSON; it is left as it is.
    pub(crate) fn tick_night(&mut self, now: f64) -> Result<Option<Value>, String> {
        if !self.files.app.connected() {
            return Ok(None);
        }
        self.sync_seen();
        let zone = CopyZone::of(self.files.app.copy().as_ref());
        let files = Files { app: self.files.app.clone(), file: self.night_file.clone() };
        let mut host = Night { files, lead: &mut self.session, session: &mut self.files, now };
        self.watchdog.tick(now, &zone, &mut host).map_err(|_| "night-lead-watchdog.json could not be read".into())
    }

    /// Before a close: writes the resume note when the lead works now. `last` is the app's own last life sign; the
    /// app is closing, so it is not asked again.
    pub(crate) fn before_restart(&mut self, reason: &str, last: Option<f64>, now: f64) {
        // A life sign is never from later than now: a later one would count the lead as working for as long.
        if let Some(at) = last.filter(|at| at.is_finite()) {
            self.seen(at.min(now));
        }
        let _ = self.session.before_restart(reason, None, now, &mut self.files);
    }

}

/// What the app's close asks of kesherd's lead session.
pub(crate) trait LeadNotes: Send + Sync {
    /// Writes the resume note; `last` is the app's own last life sign. Nothing runs for this app after it.
    fn closing(&self, reason: &str, last: Option<f64>, now: f64);
}

/// The lead session behind the loop and the route, made anew for each run of the app.
pub(crate) struct SharedLead {
    data: PathBuf,
    app: Arc<dyn AppCalls>,
    seated_at: f64,
    held: Mutex<PerRun<(LeadRunner, Option<f64>)>>,
}

impl SharedLead {
    /// Of a data folder, seated at `now`.
    pub(crate) fn new(data: &Path, app: Arc<dyn AppCalls>, now: f64) -> SharedLead {
        SharedLead { data: data.to_path_buf(), app, seated_at: now, held: Mutex::default() }
    }

    /// The app has the lead session again.
    pub(crate) fn forget(&self) {
        // Never waits: a lead being started by the app is forgotten at a later look.
        if let Ok(mut held) = self.held.try_lock() {
            held.forget();
        }
    }

    /// One look, every [`SESSION_EVERY_MS`]: the session each time, the night watchdog every [`NIGHT_EVERY_MS`] after
    /// the first look (as the app's `setInterval`).
    pub(crate) fn tick(&self, now: f64) {
        let started = started_at(&*self.app, self.seated_at);
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        if held.closing(started, now) {
            return;
        }
        let (runner, night) = held.of(started, |at| (LeadRunner::new(&self.data, self.app.clone(), at), None));
        if let Err(why) = runner.tick_session(now) {
            eprintln!("[work] the lead session did not run: {why}");
        }
        match *night {
            None => *night = Some(now + NIGHT_EVERY_MS as f64),
            Some(at) if now >= at => {
                *night = Some(now + NIGHT_EVERY_MS as f64);
                if let Err(why) = runner.tick_night(now) {
                    eprintln!("[work] the night lead watchdog did not run: {why}");
                }
            }
            Some(_) => {}
        }
    }
}

impl LeadNotes for SharedLead {
    fn closing(&self, reason: &str, last: Option<f64>, now: f64) {
        let started = started_at(&*self.app, self.seated_at);
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        let (runner, _) = held.of(started, |at| (LeadRunner::new(&self.data, self.app.clone(), at), None));
        runner.before_restart(reason, last, now);
        held.close(started, now);
    }
}
