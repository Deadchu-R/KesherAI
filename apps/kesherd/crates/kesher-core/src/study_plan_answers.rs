//! Answers of the study plan list, step and delete routes (`packages/core/src/routes/study-plans.ts`), not mounted.
//! Library only: the caller owns the plans file (its text in, its new text out) and the calendar flag. Create,
//! replan and calendar are not here: they call a model or Google.

use crate::json::Value;
use crate::study_plans;

/// One route answer: its status and its JSON body.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    pub status: u16,
    pub body: Value,
}

fn answer(status: u16, body: Value) -> Answer {
    Answer { status, body }
}

fn error(status: u16, message: &str) -> Answer {
    answer(status, Value::Obj(vec![("error".to_string(), Value::text(message))]))
}

/// `GET /api/study/plans`: every plan, soonest due first, and whether Google Calendar is connected.
pub fn list(text: Option<&str>, calendar: bool) -> Answer {
    answer(
        200,
        Value::Obj(vec![
            ("plans".to_string(), Value::Arr(study_plans::list(text))),
            ("calendar".to_string(), Value::Bool(calendar)),
        ]),
    )
}

/// `POST /api/study/plans/:id/steps/:i`: set a step's `done` from the body (`done === true` only).
/// Returns the answer and, when the step was found, the plans file's new text.
pub fn set_step(text: Option<&str>, id: &str, i: &str, body: Option<&Value>, now_ms: f64) -> (Answer, Option<String>) {
    let mut plans = study_plans::list(text);
    let Some(plan) = plans.iter_mut().find(|p| p.get("id").and_then(Value::as_str) == Some(id)) else {
        return (error(404, "No such step."), text.map(str::to_string));
    };
    let Value::Obj(members) = plan else {
        return (error(404, "No such step."), text.map(str::to_string));
    };
    let Some(Value::Arr(steps)) = members.iter_mut().find(|(key, _)| key == "steps").map(|(_, value)| value) else {
        return (error(404, "No such step."), text.map(str::to_string));
    };
    let Some(index) = step_index(i, steps.len()) else {
        return (error(404, "No such step."), text.map(str::to_string));
    };
    let done = body.and_then(Value::get_done) == Some(true);
    set_done(&mut steps[index], done);
    let new_text = study_plans::put(text, plan, now_ms);
    (answer(200, plan.clone()), Some(new_text))
}

/// `DELETE /api/study/plans/:id`: remove the plan. Returns the answer and the plans file's new text.
pub fn remove(text: Option<&str>, id: &str) -> (Answer, String) {
    (
        answer(200, Value::Obj(vec![("ok".to_string(), Value::Bool(true))])),
        study_plans::remove(text, id),
    )
}

trait Done {
    fn get_done(&self) -> Option<bool>;
}

impl Done for Value {
    fn get_done(&self) -> Option<bool> {
        match self.get("done") {
            Some(Value::Bool(done)) => Some(*done),
            _ => None,
        }
    }
}

fn set_done(step: &mut Value, done: bool) {
    if let Value::Obj(members) = step {
        if let Some(member) = members.iter_mut().find(|(key, _)| key == "done") {
            member.1 = Value::Bool(done);
        } else {
            members.push(("done".to_string(), Value::Bool(done)));
        }
    }
}

/// The step index `i` names, as JavaScript's `steps[Number(i)]` sees it: a whole number in range, else none.
fn step_index(i: &str, len: usize) -> Option<usize> {
    let n = js_number(i)?;
    if n.is_finite() && n >= 0.0 && n < len as f64 && n.fract() == 0.0 {
        Some(n as usize)
    } else {
        None
    }
}

/// JavaScript's `Number(text)`: empty is 0, `0x`/`0o`/`0b` are whole numbers, else a decimal.
fn js_number(text: &str) -> Option<f64> {
    let t = text.trim();
    if t.is_empty() {
        return Some(0.0);
    }
    match t {
        "Infinity" | "+Infinity" => return Some(f64::INFINITY),
        "-Infinity" => return Some(f64::NEG_INFINITY),
        _ => {}
    }
    for (prefix, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(digits) = t.strip_prefix(prefix) {
            return u64::from_str_radix(digits, radix).ok().map(|n| n as f64);
        }
    }
    t.parse::<f64>().ok()
}
