//! The real host of the night self-check ([`crate::night_self_check`]): the seated task engine, asked through
//! [`Engine`], and the app's settings copy. What the engine does not do yet (it answers 501) stays an error here, so
//! nothing is started or moved on a guess; restoring and unsticking are then "this computer cannot".

use std::sync::Arc;

use super::{now_ms, object, AppPort};
use crate::json::Value;
use crate::night_self_check::Host;
use crate::tasks::engine_api::{Call, Engine, Refusal};
use crate::tasks::sensitivity::task_sensitivity;
use crate::tasks::task_file;

/// Where a task may be moved.
const EXECUTORS: [&str; 7] = ["claude", "opencode", "gemini-code", "codex", "gemini", "local", "ghostcli"];

/// The inbox engine as the self-check's host.
pub struct NightHost {
    engine: Arc<dyn Engine>,
    app: Arc<dyn AppPort>,
}

impl NightHost {
    /// Both are interfaces, so a test gives fakes.
    pub fn new(engine: Arc<dyn Engine>, app: Arc<dyn AppPort>) -> NightHost {
        NightHost { engine, app }
    }

    /// One method of the engine by its TypeScript name.
    fn method(&self, name: &'static str, args: Vec<Value>) -> Result<Value, Refusal> {
        self.engine.call(Call::Method { name, args: object(vec![("args", Value::Arr(args))]) })
    }

    fn by_id(&self, name: &'static str, id: &str) -> Result<Value, String> {
        self.method(name, vec![Value::text(id)]).map_err(|e| e.error)
    }

    fn reassign(&self, id: &str, to: &str) -> Result<(), String> {
        let to = EXECUTORS.iter().find(|x| **x == to).ok_or_else(|| format!("no such executor: {to}"))?;
        self.engine.call(Call::Reassign { id: id.to_string(), to, again: false }).map(drop).map_err(|e| e.error)
    }
}

/// `None` when the engine does not do this yet.
fn unless_missing<T>(answer: Result<Value, Refusal>, read: impl FnOnce(Value) -> T) -> Option<Result<T, String>> {
    match answer {
        Err(e) if e.code == 501 => None,
        other => Some(other.map(read).map_err(|e| e.error)),
    }
}

impl Host for NightHost {
    fn now_ms(&self) -> f64 {
        now_ms()
    }

    /// `taskInbox.nightSelfCheck !== false`; without a settings copy it is off.
    fn enabled(&self) -> bool {
        self.app.copy().is_some_and(|c| c.get("settings").is_some_and(|s| !matches!(s.get("nightSelfCheck"), Some(Value::Bool(false)))))
    }

    fn tasks(&mut self) -> Result<Vec<Value>, String> {
        match self.method("list", Vec::new()).map_err(|e| e.error)? {
            Value::Arr(tasks) => Ok(tasks),
            _ => Err("the engine's list is not a list".to_string()),
        }
    }

    fn work_list(&mut self) -> Option<String> {
        self.method("workList", Vec::new()).ok()?.as_str().map(str::to_string)
    }

    fn claude_idle(&mut self) -> Result<bool, String> {
        Ok(self.method("claudeIdle", Vec::new()).map_err(|e| e.error)? == Value::Bool(true))
    }

    fn start_on_claude(&mut self, id: &str, _why: &str) -> Result<(), String> {
        self.by_id("startOnClaude", id).map(drop)
    }

    fn move_to(&mut self, id: &str, to: &str, _why: &str) -> Result<(), String> {
        self.reassign(id, to)
    }

    fn provider_open(&mut self, id: &str, to: &str) -> bool {
        // While the engine cannot start a task on Claude Code, it is not a place to move one to.
        if to == "claude" && matches!(self.method("claudeIdle", Vec::new()), Err(e) if e.code == 501) {
            return false;
        }
        self.method("executorOpen", vec![Value::text(id), Value::text(to)]).is_ok_and(|v| v == Value::Bool(true))
    }

    fn rerun(&mut self, id: &str) -> Result<(), String> {
        let tasks = self.tasks()?;
        let by = tasks.iter().find(|t| t.get("id").and_then(Value::as_str) == Some(id)).and_then(|t| t.get("runBy")).and_then(Value::as_str);
        let by = by.filter(|b| !b.is_empty() && *b != "gemini-chat").unwrap_or("claude");
        self.reassign(id, by)
    }

    fn restore(&mut self, task: &Value) -> Option<Result<(), String>> {
        unless_missing(self.method("restoreTask", vec![task.clone()]), drop)
    }

    fn release_busy(&mut self) -> Option<Result<Vec<String>, String>> {
        unless_missing(self.method("releaseStuckBusy", Vec::new()), |v| match v {
            Value::Arr(lines) => lines.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => Vec::new(),
        })
    }

    /// The stored label (it has the privacy scan of the words too), else the shared rules.
    fn sensitive(&mut self, task: &Value) -> bool {
        let Value::Obj(members) = task else { return true };
        let label = task.get("sensitivity").and_then(|s| s.get("level")).and_then(Value::as_str);
        label == Some("sensitive") || task_sensitivity(&task_file::view(members)).sensitive
    }

    fn research(&mut self, _task: &Value) -> Option<bool> {
        None
    }
}
