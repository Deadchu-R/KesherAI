//! The real host of the self-work watchdog ([`crate::self_work_watchdog`]). The waiting local tasks and whether the PC
//! is taken are the task engine's; the self-work run is still the app's, read and resumed by host calls
//! (`selfWork.run`, `selfWork.restart`).

use std::sync::Arc;
use std::time::Duration;

use super::shared::notify;
use super::{now_ms, object, AppPort, CopyZone};
use crate::json::Value;
use crate::local_time::local;
use crate::self_work_watchdog::{Host, Run, RunStatus};
use crate::tasks::engine_api::{Call, Engine};

const RESTART: Duration = Duration::from_secs(120);

/// The engine and the app as the watchdog's host.
pub struct WatchdogHost {
    engine: Arc<dyn Engine>,
    app: Arc<dyn AppPort>,
}

impl WatchdogHost {
    /// Both are interfaces, so a test gives fakes.
    pub fn new(engine: Arc<dyn Engine>, app: Arc<dyn AppPort>) -> WatchdogHost {
        WatchdogHost { engine, app }
    }

    fn count(&self, name: &'static str, args: Vec<Value>) -> Result<u32, String> {
        let answer = self.engine.call(Call::Method { name, args: object(vec![("args", Value::Arr(args))]) }).map_err(|e| e.error)?;
        answer.as_f64().filter(|n| *n >= 0.0).map(|n| n as u32).ok_or_else(|| format!("{name} did not answer a number"))
    }
}

/// The app's `{status, endedAt?, note?}`; an unknown status is an error, never a guess.
fn run_of(value: &Value) -> Result<Option<Run>, String> {
    if matches!(value, Value::Null) {
        return Ok(None);
    }
    let status = match value.get("status").and_then(Value::as_str) {
        Some("running") => RunStatus::Running,
        Some("waiting") => RunStatus::Waiting,
        Some("done") => RunStatus::Done,
        Some("blocked") => RunStatus::Blocked,
        Some("stopped") => RunStatus::Stopped,
        Some("failed") => RunStatus::Failed,
        _ => return Err("the self-work run has no known status".to_string()),
    };
    Ok(Some(Run {
        status,
        ended_at: value.get("endedAt").and_then(Value::as_f64),
        note: value.get("note").and_then(Value::as_str).map(str::to_string),
    }))
}

impl Host for WatchdogHost {
    fn now(&mut self) -> f64 {
        now_ms()
    }

    fn local_date(&mut self, now: f64) -> String {
        let at = local(&CopyZone::of(self.app.copy().as_ref()), now);
        format!("{:04}-{:02}-{:02}", at.year, at.month, at.day)
    }

    fn local_queued(&mut self) -> Result<u32, String> {
        self.count("localQueuedCount", Vec::new())
    }

    fn run(&mut self) -> Result<Option<Run>, String> {
        run_of(&self.app.ask("selfWork.run", object(Vec::new())).map_err(|e| format!("the app did not answer: {e:?}"))?)
    }

    /// The engine's `busyNow`; anything but a plain `false` counts as busy.
    fn busy(&mut self) -> Result<bool, String> {
        let answer = self.engine.call(Call::Method { name: "busyNow", args: object(vec![("args", Value::Arr(Vec::new()))]) }).map_err(|e| e.error)?;
        Ok(answer != Value::Bool(false))
    }

    fn restart(&mut self, why: &str) -> Result<(), String> {
        // A new run makes its copy of the project first.
        self.app.ask_within("selfWork.restart", object(vec![("why", Value::text(why))]), RESTART).map(drop).map_err(|e| format!("not restarted: {e:?}"))
    }

    fn hand_off(&mut self, why: &str) -> Result<u32, String> {
        self.count("releaseLocalQueue", vec![Value::text(why)])
    }

    fn notify(&mut self, title: &str, body: &str) {
        notify(self.app.as_ref(), title, body, vec![("path", Value::text("#/self-work")), ("tags", Value::Arr(vec![Value::text("robot")]))]);
    }
}
