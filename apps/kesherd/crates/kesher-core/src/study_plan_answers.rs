//! The answers of the study plan list, step and delete routes (`packages/core/src/routes/study-plans.ts`), not mounted:
//! `GET /api/study/plans`, `POST /api/study/plans/:id/steps/:i` and `DELETE /api/study/plans/:id`. Create, replan and
//! calendar call a model or Google, so they stay in the TypeScript. Library only: nothing calls it yet.
//!
//! The plans file is the caller's: each function takes its text (none: no file) and returns the status, the body as
//! `JSON.stringify` writes it, and the file's new text when the route writes one (none when it does not). The
//! `calendar` flag of the list is the caller's `google.has("calendar")`.

use crate::json::Value;
use crate::study_plans;

/// One answer: the status, the body, and the plans file's new text when the route writes it.
pub struct Answer {
    pub status: u16,
    pub body: String,
    pub file: Option<String>,
}

fn ok(body: Value) -> Answer {
    Answer { status: 200, body: body.write(), file: None }
}

fn error(status: u16, text: &str) -> Answer {
    Answer { status, body: Value::Obj(vec![("error".into(), Value::text(text))]).write(), file: None }
}

/// `GET /api/study/plans`: every plan, soonest due first, and whether Google Calendar is connected.
pub fn list(text: Option<&str>, calendar: bool) -> Answer {
    let plans = study_plans::list(text);
    let body = Value::Obj(vec![
        ("plans".into(), Value::Arr(plans)),
        ("calendar".into(), Value::Bool(calendar)),
    ]);
    ok(body)
}

/// `POST /api/study/plans/:id/steps/:i`: set one step's `done` from the body, then write the plan back.
///
/// The step is `p.steps[Number(i)]`: a non-numeric `i` is `NaN`, and `NaN` is not an index, so no step is found.
/// `done` is `req.body?.done === true`: only the boolean `true` counts. The write goes through `put`, which drops
/// plans long past their due day, so the file's new text is `study_plans::put`'s.
pub fn step(text: Option<&str>, id: &str, i: &str, body: Option<&Value>, now_ms: f64) -> Answer {
    let Some(plan) = study_plans::get(text, id) else {
        return error(404, "No such step.");
    };
    let Some(Value::Arr(steps)) = plan.get("steps") else {
        return error(404, "No such step.");
    };
    let Some(index) = index_of(i) else {
        return error(404, "No such step.");
    };
    // `!step`: a hole, `null`, `false`, `0` and `""` are no step.
    let Some(step) = steps.get(index).filter(|s| truthy(s)) else {
        return error(404, "No such step.");
    };
    let mut step = step.clone();
    if let Value::Obj(members) = &mut step {
        // As an assignment does: an existing `done` keeps its place among the keys.
        let done = Value::Bool(body.is_some_and(|b| b.get("done") == Some(&Value::Bool(true))));
        match members.iter_mut().find(|(key, _)| key == "done") {
            Some((_, value)) => *value = done,
            None => members.push(("done".into(), done)),
        }
    }
    let mut plan = plan;
    if let Value::Obj(members) = &mut plan {
        if let Some((_, Value::Arr(steps))) = members.iter_mut().find(|(key, _)| key == "steps") {
            steps[index] = step;
        }
    }
    let file = study_plans::put(text, &plan, now_ms);
    Answer { status: 200, body: plan.write(), file: Some(file) }
}

/// `DELETE /api/study/plans/:id`: remove the plan, if there is one; always `{ ok: true }`.
pub fn delete(text: Option<&str>, id: &str) -> Answer {
    let file = study_plans::remove(text, id);
    Answer { status: 200, body: Value::Obj(vec![("ok".into(), Value::Bool(true))]).write(), file: Some(file) }
}

/// Whether JavaScript takes the value as true.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(_) => v.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Value::Str(_) => v.as_str() != Some(""),
        _ => true,
    }
}

/// `Number(i)` as an array index: a whole number in range, else none. `Number` reads a decimal string, so `"1.0"` is
/// `1`, `" 1 "` is `1`, `"0x1"` is `1`, `"1e1"` is `10`, and `""` is `0`; a negative, fractional or non-finite value
/// is not an index.
fn index_of(i: &str) -> Option<usize> {
    let n = js_number(i)?;
    if n.is_finite() && n >= 0.0 && n.fract() == 0.0 && n <= usize::MAX as f64 {
        Some(n as usize)
    } else {
        None
    }
}

/// JavaScript's `Number(string)`: blank is `0`, a decimal, hex, octal or binary literal, or `Infinity`.
fn js_number(s: &str) -> Option<f64> {
    let s = s.trim();
    if s.is_empty() {
        return Some(0.0);
    }
    match s {
        "Infinity" | "+Infinity" => return Some(f64::INFINITY),
        "-Infinity" => return Some(f64::NEG_INFINITY),
        _ => {}
    }
    let (sign, rest) = match s.strip_prefix('-') {
        Some(r) => (-1.0, r),
        None => (1.0, s.strip_prefix('+').unwrap_or(s)),
    };
    let digits = |radix: u32, rest: &str| -> Option<f64> {
        if s.starts_with(['+', '-']) || rest.is_empty() || !rest.chars().all(|c| c.is_ascii_alphanumeric()) {
            return None;
        }
        u64::from_str_radix(rest, radix).ok().map(|n| n as f64)
    };
    if let Some(rest) = rest.strip_prefix("0x").or_else(|| rest.strip_prefix("0X")) {
        return digits(16, rest);
    }
    if let Some(rest) = rest.strip_prefix("0o").or_else(|| rest.strip_prefix("0O")) {
        return digits(8, rest);
    }
    if let Some(rest) = rest.strip_prefix("0b").or_else(|| rest.strip_prefix("0B")) {
        return digits(2, rest);
    }
    // A decimal literal: digits with an optional fraction and exponent, or a leading dot with digits.
    let mut chars = rest.chars().peekable();
    let mut seen_digit = false;
    let mut seen_dot = false;
    let mut seen_exp = false;
    while let Some(c) = chars.next() {
        match c {
            '0'..='9' => seen_digit = true,
            '.' if !seen_dot && !seen_exp => seen_dot = true,
            'e' | 'E' if !seen_exp => {
                seen_exp = true;
                if let Some(&next) = chars.peek() {
                    if next != '+' && next != '-' {
                        chars.next();
                    }
                }
            }
            _ => return None,
        }
    }
    if !seen_digit {
        return None;
    }
    rest.parse::<f64>().ok().map(|n| sign * n)
}
