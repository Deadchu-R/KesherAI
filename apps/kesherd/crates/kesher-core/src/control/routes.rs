//! `/api/control/tasks…` (`routes/control-tasks.ts`): only this computer or a paired device may start, read or answer a
//! task. Not wired into the server.

use super::task::{Tasks, View};
use crate::control_task_rules::parse_request;
use crate::json::Value;

/// One request as the server saw it.
pub struct Asked<'a> {
    /// `GET` or `POST`.
    pub method: &'a str,
    /// The path.
    pub path: &'a str,
    /// `pc` for this computer, the paired device's id, or none for anyone else.
    pub verified_by: Option<&'a str>,
    /// The body.
    pub body: &'a Value,
}

/// The status and body; a task to start running is named by `run`.
pub struct Reply {
    /// The status code.
    pub status: u16,
    /// The body.
    pub body: Value,
    /// The new task: the server calls [`Tasks::run`] with it on a thread of its own.
    pub run: Option<String>,
}

fn reply(status: u16, body: Value) -> Reply {
    Reply { status, body, run: None }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, why: &str) -> Reply {
    reply(status, object(vec![("error", Value::text(why))]))
}

/// A task as `GET` gives it.
pub fn view_value(v: &View) -> Value {
    let text = |s: &str| Value::text(s);
    let steps = v.steps.iter().map(|s| {
        let mut m = vec![("n", Value::number(f64::from(s.n))), ("action", text(&s.action)), ("note", text(&s.note)), ("ok", Value::Bool(s.ok))];
        if let Some(shot) = &s.shot {
            m.push(("shotThumb", text(shot)));
        }
        object(m)
    });
    let mut m = vec![
        ("id", text(&v.id)),
        ("goal", text(&v.request.goal)),
        ("apps", Value::Arr(v.request.apps.iter().map(|a| text(a)).collect())),
        ("model", text(v.request.model.as_str())),
        ("status", text(v.status.as_str())),
        ("step", Value::number(f64::from(v.step))),
        ("maxSteps", Value::number(f64::from(v.request.max_steps))),
        ("steps", Value::Arr(steps.collect())),
        ("summary", text(&v.summary)),
        ("startedAt", Value::number(v.started_at)),
        ("by", text(&v.by)),
    ];
    if let Some(p) = v.planner {
        m.push(("planner", text(p.as_str())));
    }
    if let Some(shot) = &v.last_shot {
        m.push(("lastShot", text(shot)));
    }
    if let Some(q) = &v.question {
        m.push(("question", text(q)));
    }
    if let Some(at) = v.ended_at {
        m.push(("endedAt", Value::number(at)));
    }
    if let Some(o) = &v.overlay {
        let mut overlay = vec![("caption", text(&o.caption))];
        if let Some((id, shown)) = &o.bubble {
            overlay.push(("bubble", object(vec![("id", text(id)), ("text", text(shown)), ("pending", Value::Bool(true))])));
        }
        if let Some(phase) = o.phase {
            overlay.push(("phase", text(phase)));
        }
        m.push(("overlay", object(overlay)));
    }
    object(m)
}

/// Answers one of the task routes, or none when the path is not one. `budget` is the owner's step budget.
pub fn handle(tasks: &Tasks, asked: &Asked<'_>, budget: f64) -> Option<Reply> {
    let rest = asked.path.strip_prefix("/api/control/tasks")?;
    let (id, action) = match rest.strip_prefix('/') {
        None if rest.is_empty() => (None, ""),
        None => return None,
        Some(rest) => {
            let (id, action) = rest.split_once('/').unwrap_or((rest, ""));
            (Some(id).filter(|id| !id.is_empty()), action)
        }
    };
    // Stop is never refused to a request that passed the server's sign-in check: a phone must be able to stop.
    if let ("POST", Some(id), "stop") = (asked.method, id, action) {
        return Some(if tasks.stop(id) { reply(200, object(vec![("ok", Value::Bool(true))])) } else { error(409, "That task is not running.") });
    }
    let known = matches!((asked.method, id, action), ("GET" | "POST", None, "") | ("GET", Some(_), "") | ("POST", Some(_), "answer"));
    if !known {
        return None;
    }
    let Some(by) = asked.verified_by.filter(|by| !by.is_empty()) else { return Some(error(403, "Only this computer or a paired device can run computer tasks.")) };
    Some(match (asked.method, id) {
        ("GET", None) => reply(200, object(vec![("current", tasks.current().map_or(Value::Null, |v| view_value(&v)))])),
        ("GET", Some(id)) => tasks.get(id).map_or_else(|| error(404, "No such computer task (only the last 20 are kept, until KesherAI restarts)."), |v| reply(200, view_value(&v))),
        (_, None) => match parse_request(asked.body, budget) {
            Err(why) => error(400, &why),
            Ok(request) => match tasks.start(request, by) {
                Ok(id) => Reply { status: 200, body: object(vec![("id", Value::text(id.as_str()))]), run: Some(id) },
                Err((code, why)) => error(code, &why),
            },
        },
        (_, Some(id)) => {
            let text = kesher_base::js::trim(asked.body.get("text").and_then(Value::as_str).unwrap_or(""));
            let bubble = asked.body.get("bubbleId");
            if text.is_empty() {
                error(400, "Send { text }.")
            } else if bubble.is_some_and(|b| b.as_str().is_none()) {
                error(400, "Invalid confirmation bubble.")
            } else if tasks.answer(id, text, bubble.and_then(Value::as_str)) {
                reply(200, object(vec![("ok", Value::Bool(true))]))
            } else {
                error(409, "That task is not waiting for this answer.")
            }
        }
    })
}
