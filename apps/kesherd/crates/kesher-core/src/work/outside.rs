//! The hosts of the outside agent runs ([`crate::external_agents`], UA-23) and of the agent activity
//! ([`crate::agent_activity`], UA-24). Git only reads, in kesherd, in the task inbox's project; the remembered commit
//! (`external-agents.json`) is kesherd's; the phone, the owner's opt-ins and the send to the hub are the app's.
//!
//! The switch ticks [`AgentsRunner::tick`] every [`PROGRESS_MS`], [`AgentsRunner::watch`] every [`WATCH_EVERY_MS`]
//! (once with `always` at its start) and [`AgentsRunner::pulse`] every [`PULSE_MS`], while the loops are kesherd's.
//! Helper and inbox runs live in the app: whoever keeps them gives their snapshots to [`AgentsRunner::observe`].

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use crate::agent_activity::{AgentActivity, OptIns, FLUSH_MS};
use crate::external_agents::{clean_external_input, ExternalAgents, ExternalHost, PROGRESS_EVERY_MS, WATCH_MS};
use crate::git_panel::git;
use crate::json::Value;
use crate::local_time::Zone;
use crate::settings_store::write_safe;

use super::app_calls::{object, AppCalls};
use super::lead_calls::{english, project, SOON};
use super::CopyZone;

/// The open runs' refresh.
pub(crate) const PROGRESS_MS: u64 = PROGRESS_EVERY_MS as u64;
/// The commit watcher's timer.
pub(crate) const WATCH_EVERY_MS: u64 = WATCH_MS as u64;
/// How often [`AgentsRunner::pulse`] looks.
pub(crate) const PULSE_MS: u64 = FLUSH_MS as u64;
/// How long the opt-ins asked of the app are believed.
const OPT_MS: f64 = 5_000.0;
const GIT_LIMIT: Duration = Duration::from_secs(30);

/// A full commit id: nothing else goes into a `git log` range.
fn sha(text: &str) -> bool {
    text.len() == 40 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

struct Host<'a> {
    app: &'a dyn AppCalls,
    activity: &'a mut AgentActivity,
    file: &'a Path,
    zone: CopyZone,
    opt: OptIns,
    now: f64,
}

impl ExternalHost for Host<'_> {
    fn observe(&mut self, snapshot: Value) {
        self.activity.observe(&snapshot, false, self.opt, self.now);
    }

    fn phone(&mut self, note: Value) {
        self.app.tell("agents.phone", note);
    }

    fn has_git(&self) -> bool {
        project(self.app).is_some()
    }

    fn git(&mut self, args: &[&str]) -> Result<String, String> {
        let repo = project(self.app).ok_or("no project folder")?;
        let answer = git(Path::new(&repo), args, GIT_LIMIT, &[]);
        if answer.ok { Ok(answer.out) } else { Err(answer.out) }
    }

    fn load_base(&mut self) -> Option<String> {
        let raw = Value::parse(&std::fs::read_to_string(self.file).ok()?)?;
        raw.get("base").and_then(Value::as_str).filter(|b| sha(b)).map(str::to_string)
    }

    fn save_base(&mut self, base: &str) {
        let _ = write_safe(self.file, object(vec![("base", Value::text(base))]).write().as_bytes());
    }

    fn zone(&self) -> &dyn Zone {
        &self.zone
    }

    fn english(&self) -> bool {
        english(self.app)
    }
}

/// The outside runs with the activity they and other agents report to.
pub(crate) struct AgentsRunner {
    external: ExternalAgents,
    activity: AgentActivity,
    app: Arc<dyn AppCalls>,
    file: PathBuf,
    opt: OptIns,
    opt_at: Option<f64>,
    flushed_at: f64,
}

impl AgentsRunner {
    /// Of a data folder.
    pub(crate) fn new(data: &Path, app: Arc<dyn AppCalls>) -> AgentsRunner {
        let off = OptIns { enabled: false, file_names: false };
        AgentsRunner { external: ExternalAgents::default(), activity: AgentActivity::default(), app, file: data.join("external-agents.json"), opt: off, opt_at: None, flushed_at: 0.0 }
    }

    /// What the owner allows now; without an answer, nothing.
    fn opt(&mut self, now: f64) -> OptIns {
        if self.opt_at.is_none_or(|at| now - at >= OPT_MS) {
            let answer = self.app.ask("agents.optIns", object(Vec::new()), SOON).ok();
            let on = |key: &str| answer.as_ref().and_then(|a| a.get(key)) == Some(&Value::Bool(true));
            self.opt = OptIns { enabled: on("enabled"), file_names: on("fileNames") };
            self.opt_at = Some(now);
        }
        self.opt
    }

    fn with<T>(&mut self, now: f64, run: impl FnOnce(&mut ExternalAgents, &mut Host) -> T) -> T {
        let opt = self.opt(now);
        let zone = CopyZone::of(self.app.copy().as_ref());
        let mut host = Host { app: &*self.app, activity: &mut self.activity, file: &self.file, zone, opt, now };
        run(&mut self.external, &mut host)
    }

    /// The body of `POST /api/agents/external` (the route checks who sends it): `{id, status, steps}`.
    ///
    /// # Errors
    /// Why the body is refused.
    pub(crate) fn report(&mut self, body: &Value, now: f64) -> Result<Value, String> {
        let input = clean_external_input(body)?;
        let (run, learn) = self.with(now, |external, host| external.report(&input, now, host));
        if learn {
            self.watch(false, now);
        }
        let steps = match run.get("steps") {
            Some(Value::Arr(steps)) => steps.len(),
            _ => 0,
        };
        let copy = |k: &str| run.get(k).cloned().unwrap_or(Value::Null);
        Ok(object(vec![("id", copy("id")), ("status", copy("status")), ("steps", Value::number(steps as f64))]))
    }

    /// The outside runs, newest first.
    pub(crate) fn list(&self) -> Vec<Value> {
        self.external.list()
    }

    /// Closes silent runs and refreshes the open ones.
    pub(crate) fn tick(&mut self, now: f64) {
        if self.external.has_open() {
            self.with(now, |external, host| external.tick(now, host));
        }
    }

    /// One round of the commit watcher; `always` catches up without an open run. Answers the steps added.
    pub(crate) fn watch(&mut self, always: bool, now: f64) -> usize {
        if !always && !self.external.has_open() {
            return 0;
        }
        self.with(now, |external, host| external.watch(always, now, host))
    }

    /// Another agent's run as it is now.
    pub(crate) fn observe(&mut self, snapshot: &Value, can_stop: bool, now: f64) {
        let opt = self.opt(now);
        self.activity.observe(snapshot, can_stop, opt, now);
    }

    /// Sends what is due: the changes, and the heartbeat of quiet runs. Nothing without the owner's opt-in.
    pub(crate) fn pulse(&mut self, now: f64) {
        if !self.app.connected() {
            return;
        }
        let opt = self.opt(now);
        let mut batches = Vec::new();
        if now - self.flushed_at >= self.activity.flush_delay(now) {
            batches = self.activity.flush(opt, now);
            self.flushed_at = now;
        }
        batches.extend(self.activity.beat(opt, now));
        if opt.enabled && !batches.is_empty() {
            self.app.tell("agents.activity", object(vec![("batches", Value::Arr(batches))]));
        }
    }
}
