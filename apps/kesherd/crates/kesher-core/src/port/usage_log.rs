//! `POST /api/usage-log`: the entries and daily totals of `GET /api/usage-log` (`UsageLog.read` and `UsageLog.totals`
//! of packages/core/src/usage-log.ts, the fallback), over `usage-log/usage-<day>.jsonl` of the data folder. The body is
//! the query the app already parsed (`usageQueryOf`). Read-only; change both sides together. A kept line goes back as
//! it stands, and the totals come unsorted: the app orders them (`localeCompare`). A line that is JSON but not an entry
//! as the app writes it, and anything that cannot be read, leave the request to the app.

use std::collections::{HashMap, VecDeque};

use crate::api::{Host, Json, Request, Response};
use crate::games::unreal_bridge::iso;
use crate::json::Value;
use crate::store_files::{list_folder, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/usage-log", handle: |req, host| read(req, host).unwrap_or_else(Response::declined) }];

/// The most bytes of the log read for one request.
const MAX_BYTES: usize = 256 * 1024 * 1024;
/// The entries the totals are made of, and the most a query may ask for.
const MAX_ENTRIES: f64 = 5000.0;
const DEFAULT_LIMIT: f64 = 500.0;
/// The year 10000, from which `toISOString` writes a day otherwise.
const MAX_AT: f64 = 253_402_300_800_000.0;

/// What one entry adds to its day's totals.
struct Counted {
    day: String,
    executor: String,
    run: bool,
    numbers: [f64; 3],
    level: Option<String>,
}

fn day_of(at: f64) -> Option<String> {
    (0.0..MAX_AT).contains(&at).then(|| iso(at)[..10].to_string())
}

/// The day of `usage-YYYY-MM-DD.jsonl`; `None` for any other name.
fn day_named(name: &str) -> Option<&str> {
    let day = name.strip_prefix("usage-")?.strip_suffix(".jsonl")?;
    (day.len() == 10 && day.bytes().zip(b"0000-00-00").all(|(b, p)| if *p == b'0' { b.is_ascii_digit() } else { b == *p })).then_some(day)
}

fn counted(entry: &Value, at: f64) -> Option<Counted> {
    let run = entry.get("event").and_then(Value::as_str) == Some("run-end");
    let mut numbers = [0.0; 3];
    if run {
        for (sum, key) in numbers.iter_mut().zip(["requests", "tokens", "minutes"]) {
            match entry.get("numbers").and_then(|n| n.get(key)) {
                None | Some(Value::Null) => {}
                // JavaScript would join a text to the sum.
                Some(n @ Value::Num(_)) => *sum = n.as_f64()?,
                Some(_) => return None,
            }
        }
    }
    let executor = entry.get("executor")?.as_str()?;
    if executor.contains('\u{fffd}') {
        return None;
    }
    Some(Counted { day: day_of(at)?, executor: executor.to_string(), run, numbers, level: entry.get("level").and_then(Value::as_str).map(str::to_string) })
}

/// Keeps the newest `max` items.
fn keep<T>(list: &mut VecDeque<T>, item: T, max: usize) {
    list.push_back(item);
    if list.len() > max {
        list.pop_front();
    }
}

fn totals(entries: VecDeque<Counted>) -> Vec<Json> {
    struct Day {
        day: String,
        executor: String,
        sums: [f64; 7],
    }
    let mut days: Vec<Day> = Vec::new();
    let mut at: HashMap<(String, String), usize> = HashMap::new();
    for e in entries {
        let i = *at.entry((e.day.clone(), e.executor.clone())).or_insert_with(|| {
            days.push(Day { day: e.day, executor: e.executor, sums: [0.0; 7] });
            days.len() - 1
        });
        let [runs, requests, tokens, minutes, warnings, errors, suggestions] = &mut days[i].sums;
        if e.run {
            *runs += 1.0;
            *requests += e.numbers[0];
            *tokens += e.numbers[1];
            *minutes += e.numbers[2];
        }
        match e.level.as_deref() {
            Some("warning") => *warnings += 1.0,
            Some("error") => *errors += 1.0,
            Some("suggestion") => *suggestions += 1.0,
            _ => {}
        }
    }
    days.into_iter()
        .map(|d| {
            let mut members = vec![("day".into(), Json::text(d.day)), ("executor".into(), Json::text(d.executor))];
            let names = ["runs", "requests", "tokens", "minutes", "warnings", "errors", "suggestions"];
            members.extend(names.into_iter().zip(d.sums).map(|(name, sum)| (name.into(), Json::number(sum))));
            Json::Obj(members)
        })
        .collect()
}

fn read(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let body = req.json()?;
    // A text of the query with half a character in it matches otherwise here.
    let text = |key: &str| match body.get(key) {
        None => Some(None),
        Some(v) => v.as_str().filter(|s| !s.contains('\u{fffd}')).map(Some),
    };
    let number = |key: &str| match body.get(key) {
        None => Some(None),
        Some(v) => v.as_f64().map(Some),
    };
    let (level, executor, task) = (text("level")?, text("executor")?, text("task")?);
    let grep = text("grep")?.filter(|g| !g.is_empty()).map(str::to_lowercase);
    let since = number("since")?.unwrap_or(0.0);
    let first = day_of(since)?;
    let limit = number("limit")?.unwrap_or(DEFAULT_LIMIT).clamp(1.0, MAX_ENTRIES) as usize;

    let dir = host.data_dir()?.join("usage-log");
    let mut entries: VecDeque<String> = VecDeque::new();
    let mut all: VecDeque<Counted> = VecDeque::new();
    let mut bytes = 0;
    for (name, _) in list_folder(&dir)? {
        if day_named(&name).is_none_or(|day| day < first.as_str()) {
            continue;
        }
        let file = read_text(&dir.join(&name), (MAX_BYTES - bytes) as u64)?;
        bytes += file.len();
        for line in file.split('\n') {
            // A line cut short, or not JSON at all: passed over, as the app does.
            let Some(e) = Value::parse(line) else { continue };
            let at = e.get("at")?.as_f64()?;
            if at < since {
                continue;
            }
            keep(&mut all, counted(&e, at)?, MAX_ENTRIES as usize);
            let is = |key: &str, want: Option<&str>| want.is_none_or(|w| w.is_empty() || e.get(key).and_then(Value::as_str) == Some(w));
            if !is("level", level) || !is("executor", executor) || !is("task", task) {
                continue;
            }
            if grep.as_ref().is_some_and(|g| !line.to_lowercase().contains(g.as_str())) {
                continue;
            }
            keep(&mut entries, line.trim().to_string(), limit);
        }
    }
    let mut answer = Response::ok(&Json::Obj(vec![("totals".into(), Json::Arr(totals(all)))]));
    let lines = Vec::from(entries).join(",");
    answer.body = format!("{{\"entries\":[{lines}],{}", answer.body.strip_prefix('{')?);
    Some(answer)
}
