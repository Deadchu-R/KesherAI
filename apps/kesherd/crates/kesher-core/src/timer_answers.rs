//! The answers of the timer and scheduled routes (`packages/core/src/routes/timers.ts`), as plain functions over
//! [`ChatTimers`]. Library only: nothing mounts it, no `Route` entry, no switch. Mounting waits for the access
//! review (docs/RUST_SPLIT.md).
//!
//! Each function takes the parsed body, query and path part, and returns the status and the JSON body the
//! TypeScript handler answers. `title_of` is the chat's title lookup (undefined when the chat is gone).

use kesher_base::json::Value;

use crate::chat_timers::{ChatTimers, TimerChat, TimerClock, TimerStorage};

/// One answer: the HTTP status and the JSON body.
#[derive(Debug, PartialEq)]
pub struct Answer {
    pub status: u16,
    pub body: Value,
}

fn ok(body: Value) -> Answer {
    Answer { status: 200, body }
}

fn error(status: u16, message: &str) -> Answer {
    Answer { status, body: Value::Obj(vec![("error".into(), Value::text(message))]) }
}

/// An empty `conv` query asks for every chat (`req.query.conv || undefined`).
fn asked(conv: Option<&str>) -> Option<&str> {
    conv.filter(|c| !c.is_empty())
}

/// Appends `convTitle` (the chat's title, or "" when it is gone) to a timer or run, as the handlers do.
fn with_title(item: &Value, title_of: &dyn Fn(&str) -> Option<&str>) -> Value {
    let mut item = item.clone();
    let conv_id = item.get("convId").and_then(Value::as_str).unwrap_or("").to_owned();
    let title = title_of(&conv_id).unwrap_or("").to_owned();
    if let Value::Obj(fields) = &mut item {
        fields.push(("convTitle".into(), Value::text(title)));
    }
    item
}

/// `GET /api/timers`: the one-shot timers (scheduled tasks have their own list), soonest first.
pub fn list_timers<H: TimerStorage + TimerClock + TimerChat>(timers: &ChatTimers<H>, conv: Option<&str>, title_of: &dyn Fn(&str) -> Option<&str>) -> Answer {
    let timers = timers
        .list(asked(conv))
        .into_iter()
        .filter(|t| t.get("kind").and_then(Value::as_str) != Some("scheduled"))
        .map(|t| with_title(t, title_of))
        .collect();
    ok(Value::Obj(vec![("timers".into(), Value::Arr(timers))]))
}

/// `GET /api/scheduled`: a chat's scheduled tasks, or all of them, soonest first.
pub fn list_scheduled<H: TimerStorage + TimerClock + TimerChat>(timers: &ChatTimers<H>, conv: Option<&str>, title_of: &dyn Fn(&str) -> Option<&str>) -> Answer {
    let scheduled = timers.scheduled(asked(conv)).into_iter().map(|t| with_title(t, title_of)).collect();
    ok(Value::Obj(vec![("scheduled".into(), Value::Arr(scheduled))]))
}

/// `GET /api/scheduled/runs`: past runs, newest first.
pub fn list_runs<H: TimerStorage + TimerClock + TimerChat>(timers: &ChatTimers<H>, conv: Option<&str>, title_of: &dyn Fn(&str) -> Option<&str>) -> Answer {
    let runs = timers.runs(asked(conv)).into_iter().map(|r| with_title(r, title_of)).collect();
    ok(Value::Obj(vec![("runs".into(), Value::Arr(runs))]))
}

/// `POST /api/scheduled/:id/reschedule` and `POST /api/timers/:id/reschedule`: change when one runs.
/// `gone` is the 404 text of the route (a scheduled task or a timer).
pub fn reschedule<H: TimerStorage + TimerClock + TimerChat>(timers: &mut ChatTimers<H>, id: &str, body: &Value, gone: &str) -> Answer {
    match timers.reschedule(id, body) {
        Ok(Some(t)) => {
            let mut fields = vec![("ok".into(), Value::Bool(true))];
            if let Some(due) = t.get("due") {
                fields.push(("due".into(), due.clone()));
            }
            if let Some(when) = t.get("when") {
                fields.push(("when".into(), when.clone()));
            }
            ok(Value::Obj(fields))
        }
        Ok(None) => error(404, gone),
        Err(message) => error(400, &message),
    }
}

/// `POST /api/scheduled/:id/:action`: `run` fires it now, `pause` and `resume` toggle it.
pub fn scheduled_action<H: TimerStorage + TimerClock + TimerChat>(timers: &mut ChatTimers<H>, id: &str, action: &str) -> Answer {
    match action {
        "run" => {
            if timers.run_now(id) {
                ok(Value::Obj(vec![("ok".into(), Value::Bool(true))]))
            } else {
                error(404, "This scheduled task is gone.")
            }
        }
        "pause" | "resume" => {
            if timers.set_paused(id, action == "pause").is_some() {
                ok(Value::Obj(vec![("ok".into(), Value::Bool(true))]))
            } else {
                error(404, "This scheduled task is gone.")
            }
        }
        _ => error(400, "Unknown action."),
    }
}

/// `DELETE /api/scheduled/:id` and `DELETE /api/timers/:id`: cancel one, `gone` is the 404 text of the route.
pub fn cancel<H: TimerStorage + TimerClock + TimerChat>(timers: &mut ChatTimers<H>, id: &str, gone: &str) -> Answer {
    if timers.cancel(id) {
        ok(Value::Obj(vec![("ok".into(), Value::Bool(true))]))
    } else {
        error(404, gone)
    }
}
