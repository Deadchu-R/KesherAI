//! The hosts of the lead session ([`crate::lead_session`], UA-20) and of the night lead watchdog
//! ([`crate::night_lead_watchdog`], UA-19), which share the lead's life signs. The resume note and the night events are
//! kesherd's files; the channel line, the notice and the start of a lead are the app's.
//!
//! The switch ticks [`LeadRunner::tick_session`] every [`SESSION_EVERY_MS`] and [`LeadRunner::tick_night`] every
//! [`NIGHT_EVERY_MS`], only while each is kesherd's, and never while the app's own lead session is loaded.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::json::Value;
use crate::lead_session::{LeadHost, LeadSession};
use crate::night_lead_watchdog::{NightLeadWatchdog, WatchdogHost, DEFAULT_INTERVAL_MS};
use crate::settings_store::write_safe;

use super::app_calls::{object, why, AppCalls};
use super::lead_calls::{english, notify, post, project_has, safe_for_model, setting, SOON};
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

    /// Before a close: writes the resume note when the lead works now.
    pub(crate) fn before_restart(&mut self, reason: &str, now: f64) {
        self.sync_seen();
        let _ = self.session.before_restart(reason, None, now, &mut self.files);
    }

    /// Whether the lead holds an update now: `none`, `active` or `capped`.
    pub(crate) fn hold(&self, now: f64, waiting_since: Option<f64>) -> &'static str {
        self.session.hold(now, waiting_since)
    }

    /// The night events recorded so far.
    pub(crate) fn events(&self) -> &[Value] {
        self.watchdog.list()
    }
}
