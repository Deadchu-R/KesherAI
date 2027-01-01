//! R341: what the handlers in `packages/core/src/routes/travel-saved.ts` answer for `GET`, `POST` and
//! `DELETE /api/travel/saved`, as plain functions over the stores of the group. Not mounted: no route, no switch,
//! nothing calls it yet. The tracking of a saved option is shown as `trackingView` does, from the watches' file.

use crate::json::Value;
use crate::travel_saved::{SavedDisk, SavedTravel};
use crate::travel_watches::TravelWatches;

/// One answer: a status and a JSON body.
#[derive(Debug, PartialEq)]
pub struct Answer {
    /// The HTTP status.
    pub status: u16,
    /// The JSON body.
    pub body: Value,
}

fn error(status: u16, text: &str) -> Answer {
    Answer { status, body: Value::Obj(vec![("error".into(), Value::text(text))]) }
}

/// `GET /api/travel/saved`: every saved option, newest first, each with its tracking when it has one.
pub fn get_saved<D: SavedDisk>(saved: &mut SavedTravel<D>, watches: &mut TravelWatches, every_hours: f64) -> Result<Answer, String> {
    let items = saved.all()?;
    let all = watches.all()?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let id = item.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let watch = all.iter().find(|w| w.get("savedId").and_then(Value::as_str) == Some(id.as_str()) && !expired(w)).or_else(|| all.iter().find(|w| w.get("savedId").and_then(Value::as_str) == Some(id.as_str())));
        match (item, watch) {
            (Value::Obj(mut members), Some(w)) => {
                members.push(("tracking".into(), tracking_view(w, every_hours)));
                out.push(Value::Obj(members));
            }
            (item, _) => out.push(item),
        }
    }
    Ok(Answer { status: 200, body: Value::Obj(vec![("saved".into(), Value::Arr(out))]) })
}

/// `POST /api/travel/saved`: saves an option, or refuses it with the store's own sentence.
pub fn post_saved<D: SavedDisk>(saved: &mut SavedTravel<D>, body: &Value) -> Result<Answer, String> {
    match saved.add(body) {
        Ok(item) => Ok(Answer { status: 200, body: Value::Obj(vec![("saved".into(), item)]) }),
        Err(e) => Ok(error(400, &e)),
    }
}

/// `DELETE /api/travel/saved/:id`: removes the option and its tracking with it.
pub fn delete_saved<D: SavedDisk>(saved: &mut SavedTravel<D>, watches: &mut TravelWatches, id: &str) -> Result<Answer, String> {
    if !saved.remove(id)? {
        return Ok(error(404, "This saved option is gone."));
    }
    for w in watches.all()? {
        if w.get("savedId").and_then(Value::as_str) == Some(id) {
            if let Some(wid) = w.get("id").and_then(Value::as_str) {
                watches.remove(wid)?;
            }
        }
    }
    Ok(Answer { status: 200, body: Value::Obj(vec![("ok".into(), Value::Bool(true))]) })
}

fn expired(w: &Value) -> bool {
    w.get("expired") == Some(&Value::Bool(true))
}

fn num(w: &Value, key: &str) -> Option<f64> {
    w.get(key).and_then(Value::as_f64)
}

fn text<'a>(w: &'a Value, key: &str) -> Option<&'a str> {
    w.get(key).and_then(Value::as_str)
}

/// A watch as the Saved tab shows it (`trackingView`).
fn tracking_view(w: &Value, every_hours: f64) -> Value {
    let history: Vec<Value> = w
        .get("history")
        .and_then(|v| match v {
            Value::Arr(items) => Some(items),
            _ => None,
        })
        .map(|h| h.iter().skip(h.len().saturating_sub(30)).map(|p| Value::Obj(vec![("at".into(), p.get("at").cloned().unwrap_or(Value::Null)), ("ils".into(), p.get("ils").cloned().unwrap_or(Value::Null))])).collect())
        .unwrap_or_default();
    let last = w.get("history").and_then(|v| match v {
        Value::Arr(h) => h.last(),
        _ => None,
    });
    let due = if text(w, "schedule").is_some() {
        num(w, "nextAt").or_else(|| num(w, "createdAt")).unwrap_or(0.0)
    } else {
        (num(w, "lastPollAt").or_else(|| num(w, "createdAt")).unwrap_or(0.0)) + every_hours * 3_600_000.0
    };
    let mut out: Vec<(String, Value)> = vec![
        ("id".into(), Value::text(text(w, "id").unwrap_or_default().to_string())),
        ("title".into(), Value::text(text(w, "title").map(str::to_string).unwrap_or_else(|| watch_label(w)))),
        ("when".into(), Value::text(text(w, "schedule").map(str::to_string).unwrap_or_else(|| format!("every {} hours", Value::number(every_hours).write())))),
        ("due".into(), Value::number(due)),
        ("paused".into(), Value::Bool(w.get("paused") == Some(&Value::Bool(true)))),
        ("expired".into(), Value::Bool(expired(w))),
    ];
    if let Some(until) = text(w, "until") {
        if !until.is_empty() {
            out.push(("until".into(), Value::text(until.to_string())));
        }
    }
    if let Some(max) = num(w, "maxIls") {
        out.push(("maxIls".into(), Value::number(max)));
    }
    if let Some(drop) = num(w, "dropPercent") {
        out.push(("dropPercent".into(), Value::number(drop)));
    }
    if let Some(last_run) = num(w, "lastPollAt") {
        out.push(("lastRun".into(), Value::number(last_run)));
    }
    // An empty error is no error (`w.lastError ? … : last ? …`).
    if let Some(err) = text(w, "lastError").filter(|e| !e.is_empty()) {
        out.push(("lastResult".into(), Value::text(err.to_string())));
    } else if let Some(last) = last {
        let mut result = format!("₪{}", grouped(num(last, "ils").unwrap_or(0.0)));
        if let Some(who) = text(last, "who") {
            if !who.is_empty() {
                result.push_str(" · ");
                result.push_str(who);
            }
        }
        out.push(("lastResult".into(), Value::text(result)));
    }
    out.push(("history".into(), Value::Arr(history)));
    let checks: Vec<Value> = w
        .get("checks")
        .and_then(|v| match v {
            Value::Arr(c) => Some(c),
            _ => None,
        })
        .map(|c| c.iter().rev().cloned().collect())
        .unwrap_or_default();
    out.push(("checks".into(), Value::Arr(checks)));
    Value::Obj(out)
}

/// A short name for a watch: "TLV → FCO · 2027-03-12" or "Rome · 2027-03-10 – 2027-03-12".
fn watch_label(w: &Value) -> String {
    let q = w.get("query").cloned().unwrap_or(Value::Null);
    match text(w, "kind") {
        Some("flight") => {
            let mut label = format!("{} → {} · {}", text(&q, "from").unwrap_or_default(), text(&q, "to").unwrap_or_default(), text(&q, "depart").unwrap_or_default());
            if let Some(ret) = text(&q, "return") {
                label.push_str(&format!(" – {ret}"));
            }
            label
        }
        _ => format!("{} · {} – {}", text(&q, "city").unwrap_or_default(), text(&q, "checkin").unwrap_or_default(), text(&q, "checkout").unwrap_or_default()),
    }
}

/// `Number.prototype.toLocaleString("en-US")` for a price: grouped thousands, at most three fraction digits.
fn grouped(n: f64) -> String {
    if !n.is_finite() {
        return "0".to_string();
    }
    let (int, frac) = if n.fract() == 0.0 {
        (n.trunc() as i64, String::new())
    } else {
        let rounded = (n * 1000.0).round() / 1000.0;
        if rounded.fract() == 0.0 {
            (rounded as i64, String::new())
        } else {
            let s = format!("{rounded:.3}");
            let (i, f) = s.split_once('.').unwrap();
            (i.parse().unwrap_or(0), f.trim_end_matches('0').to_string())
        }
    };
    // `unsigned_abs`: a huge negative price in the file saturates to `i64::MIN`, which `abs` cannot hold.
    let digits = int.unsigned_abs().to_string();
    let mut grouped = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(c);
    }
    if int < 0 {
        grouped.insert(0, '-');
    }
    if !frac.is_empty() {
        grouped.push('.');
        grouped.push_str(&frac);
    }
    grouped
}
