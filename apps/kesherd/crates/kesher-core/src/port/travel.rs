//! Read-only lists of locally saved travel places, options and price watches.

use std::io::ErrorKind;
use std::path::Path;

use crate::api::{Host, Json, Request, Response};
use crate::agent::tools_write::sha256;
use crate::store_files::{as_javascript, read_text};

use super::{Route, MAX_BODY};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/travel/places", handle: places },
    Route { method: "GET", pattern: "/api/travel/saved", handle: saved },
    Route { method: "GET", pattern: "/api/travel/scheduled", handle: scheduled },
    Route { method: "GET", pattern: "/api/travel/watches", handle: watches },
];

fn obj<const N: usize>(fields: [(&str, Json); N]) -> Json {
    Json::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

/// The named store, or an empty array when it has yet to be saved.
fn list(dir: &Path, file: &str, key: Option<&str>, expected: Option<&str>) -> Option<Vec<Json>> {
    match std::fs::symlink_metadata(dir.join(file)) {
        Err(e) if e.kind() == ErrorKind::NotFound && matches!(expected, None | Some("unloaded" | "missing")) => return Some(vec![]),
        Ok(meta) if meta.is_file() && meta.len() <= MAX_BODY as u64 => {}
        _ => return None,
    }
    let (path, _) = super::inside_file(dir, file)?;
    let text = read_text(&path, MAX_BODY as u64)?;
    if expected.is_some_and(|expected| expected != "unloaded" && (expected.len() != 64 || sha256(text.as_bytes()) != expected)) {
        return None;
    }
    let parsed = Json::parse(&text)?;
    if !as_javascript(&parsed) {
        return None;
    }
    let value = match key {
        Some(key) => parsed.get(key)?,
        None => &parsed,
    };
    let Json::Arr(rows) = value else { return None };
    Some(rows.clone())
}

fn newest_first(rows: &mut [Json]) -> Option<()> {
    let timestamp = |row: &Json| row.get("savedAt").and_then(Json::as_f64).unwrap_or(f64::NAN);
    if !rows.iter().all(|row| timestamp(row).is_finite()) {
        return None;
    }
    rows.sort_by(|a, b| timestamp(b).total_cmp(&timestamp(a)));
    Some(())
}

fn places(req: &Request<'_>, host: &dyn Host) -> Response {
    let read = || {
        let mut rows = list(data_dir(req, host)?, "travel-places.json", None, None)?;
        if !rows.iter().all(|row| row.get("id").and_then(Json::as_str).is_some() && row.get("name").and_then(Json::as_str).is_some()) {
            return None;
        }
        newest_first(&mut rows)?;
        Some(obj([("places", Json::Arr(rows)), ("max", Json::number(500.0))]))
    };
    read().map_or_else(Response::declined, |value| Response::ok(&value))
}

fn data_dir<'a>(req: &Request<'_>, host: &'a dyn Host) -> Option<&'a Path> {
    (req.body.is_empty() && req.head.query.is_empty()).then_some(())?;
    host.data_dir().filter(|dir| dir.is_dir())
}

fn hours(req: &Request<'_>) -> Option<u32> {
    let hours = req.head.header("x-kesher-travel-hours")?.parse::<u32>().ok()?;
    (hours > 0 && hours <= 168).then_some(hours)
}

fn watch_rows(dir: &Path, req: &Request<'_>) -> Option<Vec<Json>> {
    let rows = list(dir, "travel-watches.json", Some("watches"), req.head.header("x-kesher-travel-watches"))?;
    for row in &rows {
        string(row, "id")?;
        label(row)?;
        row.get("createdAt")?.as_f64()?;
        row.get("pollsToday")?.as_f64()?;
        if !matches!(row.get("paused"), Some(Json::Bool(_))) || !matches!(row.get("expired"), None | Some(Json::Bool(_))) {
            return None;
        }
        for key in ["schedule", "until", "title", "lastError", "savedId"] {
            if row.get(key).is_some_and(|v| v.as_str().is_none()) {
                return None;
            }
        }
        for key in ["nextAt", "lastPollAt", "maxIls", "dropPercent"] {
            if row.get(key).is_some_and(|v| v.as_f64().is_none()) {
                return None;
            }
        }
        if row.get("checks").is_some_and(|v| !matches!(v, Json::Arr(_))) {
            return None;
        }
        for point in history(row)? {
            point.get("at")?.as_f64()?;
            point.get("ils")?.as_f64()?;
            if point.get("who").is_some_and(|v| v.as_str().is_none()) {
                return None;
            }
        }
    }
    Some(rows)
}

fn string<'a>(row: &'a Json, key: &str) -> Option<&'a str> {
    row.get(key)?.as_str()
}

fn history(row: &Json) -> Option<&[Json]> {
    let Json::Arr(history) = row.get("history")? else { return None };
    Some(history)
}

fn label(row: &Json) -> Option<String> {
    let q = row.get("query")?;
    match string(row, "kind")? {
        "flight" => {
            let back = match q.get("return") {
                None => "",
                Some(v) => v.as_str()?,
            };
            let mut label = format!("{} → {} · {}", string(q, "from")?, string(q, "to")?, string(q, "depart")?);
            if !back.is_empty() {
                label.push_str(" – ");
                label.push_str(back);
            }
            Some(label)
        }
        "stay" => Some(format!("{} · {} – {}", string(q, "city")?, string(q, "checkin")?, string(q, "checkout")?)),
        _ => None,
    }
}

fn expired(row: &Json) -> bool {
    matches!(row.get("expired"), Some(Json::Bool(true)))
}

/// Prices normally carry at most three decimal places, so only grouping is needed for en-US.
fn price_text(price: &Json) -> Option<String> {
    let Json::Num(raw) = price else { return None };
    let (whole, fraction) = raw.split_once('.').unwrap_or((raw, ""));
    if fraction.len() > 3 || !whole.bytes().chain(fraction.bytes()).all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mut text = String::from("₪");
    for (i, ch) in whole.char_indices() {
        if i > 0 && (whole.len() - i).is_multiple_of(3) {
            text.push(',');
        }
        text.push(ch);
    }
    if !fraction.is_empty() {
        text.push('.');
        text.push_str(fraction);
    }
    Some(text)
}

fn tracking(row: &Json, hours: u32) -> Option<Json> {
    let prices = history(row)?;
    let schedule = string(row, "schedule");
    let created = row.get("createdAt")?.as_f64()?;
    let time = |key| row.get(key).and_then(Json::as_f64).unwrap_or(created);
    let due = if schedule.is_some_and(|s| !s.is_empty()) { time("nextAt") } else { time("lastPollAt") + f64::from(hours) * 3_600_000.0 };
    let title = match string(row, "title") {
        Some(title) => Json::text(title),
        None => Json::text(label(row)?),
    };
    let mut fields = vec![
        ("id".into(), row.get("id")?.clone()),
        ("title".into(), title),
        ("when".into(), Json::text(schedule.map_or_else(|| format!("every {hours} hours"), str::to_owned))),
        ("due".into(), Json::number(due)),
        ("paused".into(), row.get("paused")?.clone()),
        ("expired".into(), Json::Bool(expired(row))),
    ];
    if let Some(until) = string(row, "until").filter(|until| !until.is_empty()) {
        fields.push(("until".into(), Json::text(until)));
    }
    for (from, to) in [("maxIls", "maxIls"), ("dropPercent", "dropPercent"), ("lastPollAt", "lastRun")] {
        if let Some(value) = row.get(from) {
            fields.push((to.into(), value.clone()));
        }
    }
    let result = if let Some(error) = string(row, "lastError").filter(|s| !s.is_empty()) {
        Some(error.to_owned())
    } else if let Some(last) = prices.last() {
        let mut result = price_text(last.get("ils")?)?;
        if let Some(who) = string(last, "who").filter(|s| !s.is_empty()) {
            result.push_str(" · ");
            result.push_str(who);
        }
        Some(result)
    } else {
        None
    };
    if let Some(result) = result {
        fields.push(("lastResult".into(), Json::text(result)));
    }
    let points = prices.iter().skip(prices.len().saturating_sub(30))
        .map(|p| Some(obj([("at", p.get("at")?.clone()), ("ils", p.get("ils")?.clone())])))
        .collect::<Option<_>>()?;
    let checks = match row.get("checks") {
        Some(Json::Arr(checks)) => checks.iter().rev().cloned().collect(),
        _ => vec![],
    };
    fields.push(("history".into(), Json::Arr(points)));
    fields.push(("checks".into(), Json::Arr(checks)));
    Some(Json::Obj(fields))
}

fn saved(req: &Request<'_>, host: &dyn Host) -> Response {
    let read = || {
        let dir = data_dir(req, host)?;
        let hours = hours(req)?;
        let mut rows = list(dir, "travel-saved.json", Some("saved"), req.head.header("x-kesher-travel-saved"))?;
        let watches = watch_rows(dir, req)?;
        newest_first(&mut rows)?;
        for row in &mut rows {
            let id = string(row, "id")?;
            if !matches!(row.get("card"), Some(Json::Obj(_))) || row.get("tracking").is_some() {
                return None;
            }
            let mut associated = watches.iter().filter(|w| string(w, "savedId") == Some(id));
            let first = associated.next();
            let active = first.filter(|w| !expired(w)).or_else(|| associated.find(|w| !expired(w)));
            if let Some(watch) = active.or(first) {
                let Json::Obj(fields) = row else { return None };
                fields.push(("tracking".into(), tracking(watch, hours)?));
            }
        }
        Some(obj([("saved", Json::Arr(rows))]))
    };
    read().map_or_else(Response::declined, |value| Response::ok(&value))
}

fn scheduled(req: &Request<'_>, host: &dyn Host) -> Response {
    let read = || {
        let hours = hours(req)?;
        let rows = watch_rows(data_dir(req, host)?, req)?;
        let items = rows.iter().filter(|row| !expired(row)).map(|row| tracking(row, hours)).collect::<Option<_>>()?;
        Some(obj([("items", Json::Arr(items))]))
    };
    read().map_or_else(Response::declined, |value| Response::ok(&value))
}

fn watch_summary(row: &Json) -> Option<Json> {
    let prices = history(row)?;
    let price = |point: Option<&Json>| point.and_then(|p| p.get("ils")).cloned().unwrap_or(Json::Null);
    let last = prices.last();
    let value = |key| row.get(key).cloned().unwrap_or(Json::Null);
    let lowest = prices.iter().filter_map(|p| p.get("ils")?.as_f64()).reduce(f64::min);
    Some(obj([
        ("id", value("id")),
        ("kind", value("kind")),
        ("label", Json::text(label(row)?)),
        ("maxIls", value("maxIls")),
        ("paused", value("paused")),
        ("expired", Json::Bool(expired(row))),
        ("lastIls", price(last)),
        ("firstIls", price(prices.first())),
        ("lowestIls", lowest.map_or(Json::Null, Json::number)),
        ("carrier", Json::text(last.and_then(|p| string(p, "who")).unwrap_or(""))),
        ("lastPollAt", value("lastPollAt")),
        ("pollsToday", value("pollsToday")),
        ("lastError", value("lastError")),
        ("history", Json::Arr(prices.to_vec())),
    ]))
}

fn watches(req: &Request<'_>, host: &dyn Host) -> Response {
    let read = || {
        let rows = watch_rows(data_dir(req, host)?, req)?;
        let watches = rows.iter().map(watch_summary).collect::<Option<_>>()?;
        Some(obj([("watches", Json::Arr(watches))]))
    };
    read().map_or_else(Response::declined, |value| Response::ok(&value))
}
