//! The run lines of the usage log (`log`, the `run-start` of `startGuard` and the `run-end` of `finishRun` of
//! packages/core/src/inbox-runner.ts): change them together. The savings pass reads them. Best effort: a log stops
//! nothing.

use super::runs::{number, object};
use super::{word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::claude_run::{collapse, head};
use crate::tasks::run;
use crate::tasks::state::Refusal;

/// The entry of one task, without its time.
fn entry(task: &Value, event: &str, level: &str, numbers: Vec<(&str, f64)>, why: &str) -> Value {
    let mut out = vec![("level", Value::text(level)), ("executor", Value::text(word(task, "runBy")))];
    let model = word(task, "modelUsed");
    if !model.is_empty() {
        out.push(("model", Value::text(model)));
    }
    let size = match task {
        Value::Obj(members) => crate::tasks::sensitivity::task_size(&crate::tasks::task_file::view(members)),
        _ => String::new(),
    };
    out.push(("task", Value::text(word(task, "id"))));
    out.push(("size", Value::Str(size)));
    out.push(("event", Value::text(event)));
    out.push(("numbers", object(numbers.into_iter().map(|(k, n)| (k, Value::number(n))).collect())));
    if !why.is_empty() {
        out.push(("why", Value::text(head(&collapse(why), 300))));
    }
    object(out)
}

/// The run that ended cost nothing: `decide` sees the mark `mark_free` put on its chain entry.
fn free(task: &Value) -> bool {
    let last = match task.get("chain") {
        Some(Value::Arr(a)) => a.last(),
        _ => None,
    };
    matches!(word(task, "status"), "done" | "partial" | "failed") && last.is_some_and(|l| word(l, "by") == word(task, "runBy") && yes(l, "free"))
}

impl TaskEngine {
    /// One line about a task, as the task is now.
    pub(super) fn log_run(&self, id: &str, event: &str, level: &str, numbers: Vec<(&str, f64)>, why: &str) {
        match self.task(id) {
            Ok(task) => self.usage_append(entry(&task, event, level, numbers, why), self.host.now()),
            Err(e) => eprintln!("[tasks] {id}: the usage log was not written: {}", e.error),
        }
    }

    /// The end of a run: what follows is decided (`hand_over`) and the run's line written, with the task as it ended.
    pub(super) fn decide(&self, id: &str, ended: &run::Ended) -> Result<Option<&'static str>, Refusal> {
        let task = self.task(id)?;
        let next = self.hand_over(id, ended)?;
        let now = self.host.now();
        let status = word(&task, "status");
        let at = number(&task, "endedAt").unwrap_or(now);
        let minutes = ((at - number(&task, "startedAt").unwrap_or(at)) / 60_000.0 * 10.0).round() / 10.0;
        let level = match status {
            _ if next.is_some() => "warning",
            "failed" => "error",
            "done" => "info",
            _ => "warning",
        };
        let said = if next.is_some() { format!("handed-off ({status})") } else { status.to_string() };
        let note = word(&task, "note");
        let why = if note.is_empty() { said } else { format!("{said}: {note}") };
        let numbers = vec![
            ("requests", number(&task, "steps").unwrap_or(0.0)),
            ("minutes", minutes),
            ("files", ended.files as f64),
            ("ok", f64::from(u8::from(status == "done"))),
            ("paid", f64::from(u8::from(!free(&task)))),
        ];
        self.usage_append(entry(&task, "run-end", level, numbers, &why), now);
        Ok(next)
    }
}
