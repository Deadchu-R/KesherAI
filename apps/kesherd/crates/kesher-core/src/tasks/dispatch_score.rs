//! The dispatcher's scorer and today's order (`scoreExecutors`, `summarizeHourBand` of
//! packages/shared/src/dispatch-score.ts and `orderQueue` of dispatch-order.ts). Change them together. Pure: the caller
//! gives the run rows' summary and each executor's room.

use std::collections::HashMap;

use super::failover::{block, no_auto_move_to, order, Settings, Task};
use super::schedule::{executor_name, Rooms};
use crate::json::Value;
use crate::line_order::{id_date, CATEGORIES};

/// `DISPATCH_DEFAULTS`: imagined runs and their success rate.
const PRIOR_RUNS: f64 = 2.0;
const PRIOR_RATE: f64 = 0.5;
/// The fewest runs in the current 3-hour band before its rate counts.
const HOUR_RUNS: f64 = 5.0;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn thousandths(n: f64) -> f64 {
    (n * 1000.0 + 0.5).floor() / 1000.0
}

fn pair(he: String, en: String) -> Value {
    object(vec![("he", Value::Str(he)), ("en", Value::Str(en))])
}

fn class_he(cls: &str) -> &'static str {
    match cls {
        "research" => "מחקר",
        "review" => "סקירה",
        "test" => "בדיקות",
        "docs" => "תיעוד",
        "fix" => "תיקון",
        _ => "קוד",
    }
}

/// `summarizeHourBand`: per executor, the runs of one 3-hour band of the local day.
pub fn hour_band(rows: &[Value], tz_offset_min: f64, now: f64) -> HashMap<String, (f64, f64)> {
    let band = |at: f64| (((at - tz_offset_min * 60_000.0).rem_euclid(86_400_000.0)) / 10_800_000.0).floor();
    let mut out: HashMap<String, (f64, f64)> = HashMap::new();
    for r in rows {
        if text(r, "status") == "deferred-quota" || band(number(r, "at")) != band(now) {
            continue;
        }
        let s = out.entry(text(r, "executor")).or_default();
        s.0 += 1.0;
        if matches!(r.get("ok"), Some(Value::Bool(true))) {
            s.1 += 1.0;
        }
    }
    out
}

/// One executor on one class: runs, successes and its best model with that model's rate and runs.
type Seen = (f64, f64, Option<(String, f64, f64)>);

/// What the scorer is given.
pub struct Scored<'a> {
    pub task: &'a Task,
    /// The task's class (`taskClassOf`).
    pub cls: &'a str,
    /// The run summary (`summarizeRuns`).
    pub stats: &'a [Value],
    pub fallback: &'a Settings,
    /// UCB1's exploration constant.
    pub explore: f64,
    /// [`hour_band`]; empty: not looked at.
    pub hours: &'a HashMap<String, (f64, f64)>,
    /// Each executor's room for this task.
    pub rooms: &'a Rooms,
}

/// `scoreExecutors`: the answer is a `DispatchRanking`.
pub fn score(i: &Scored<'_>) -> Value {
    let t = i.task;
    let room = |ex: &str| i.rooms.of(&t.run_by, ex);
    if t.only_this && t.executor != "auto" {
        let name = executor_name(&t.executor);
        let waiting = room(&t.executor).filter(|r| !r.open).map(|_| i.rooms.reasons.get(&t.executor).cloned().unwrap_or_default());
        let (he, en) = waiting.map_or_else(Default::default, |why| {
            let he = if why.is_empty() { "אין מכסה".to_string() } else { why.clone() };
            let en = if why.is_empty() { "no quota".to_string() } else { why };
            (format!(" (ממתין: {he})"), format!(" (waiting: {en})"))
        });
        let pick = object(vec![
            ("executor", Value::text(&t.executor)),
            ("score", Value::number(1.0)),
            ("rate", Value::number(1.0)),
            ("runs", Value::number(0.0)),
            ("reason", pair(format!("רק {name}: נבחר ביד{he}"), format!("Only {name}: picked by hand{en}"))),
        ]);
        return object(vec![("cls", Value::text(i.cls)), ("picks", Value::Arr(vec![pick])), ("excluded", Value::Arr(Vec::new()))]);
    }
    let excluded_row = |ex: &str, why: &str| object(vec![("executor", Value::text(ex)), ("why", Value::text(why))]);
    let mut excluded: Vec<Value> = ["claude", "opus"].iter().map(|ex| excluded_row(ex, "Claude is never picked automatically")).collect();
    let mut allowed: Vec<&'static str> = Vec::new();
    for ex in order(t, i.fallback) {
        // Antigravity needs the owner's OK for every run: it is never ranked.
        let why = if no_auto_move_to(ex) { Some("Antigravity is only used when chosen, so it is never picked automatically".to_string()) } else { block(t, ex, room(ex)) };
        match why {
            Some(why) => excluded.push(excluded_row(ex, &why)),
            None => allowed.push(ex),
        }
    }
    // Per executor on this class: runs, successes and the best model.
    let mut agg: HashMap<&str, Seen> = HashMap::new();
    for s in i.stats {
        if text(s, "cls") != i.cls {
            continue;
        }
        let Some(ex) = allowed.iter().find(|a| **a == text(s, "executor")) else { continue };
        let (runs, ok, model) = (number(s, "runs"), number(s, "ok"), text(s, "model"));
        let a = agg.entry(ex).or_default();
        a.0 += runs;
        a.1 += ok;
        let rate = if runs > 0.0 { ok / runs } else { 0.0 };
        if !model.is_empty() && runs > 0.0 && a.2.as_ref().is_none_or(|b| rate > b.1 || (rate == b.1 && runs > b.2)) {
            a.2 = Some((model, rate, runs));
        }
    }
    let n = |ex: &str| agg.get(ex).map_or(0.0, |a| a.0) + PRIOR_RUNS;
    let total: f64 = allowed.iter().map(|ex| n(ex)).sum();
    let mut picks: Vec<(f64, usize, Value)> = allowed
        .iter()
        .enumerate()
        .map(|(at, ex)| {
            let (runs, ok, best) = agg.get(ex).map_or((0.0, 0.0, None), |a| (a.0, a.1, a.2.clone()));
            let ni = n(ex);
            let mut rate = (ok + PRIOR_RATE * PRIOR_RUNS) / ni;
            let hour = i.hours.get(*ex).copied().filter(|h| h.0 >= HOUR_RUNS);
            if let Some((h_runs, h_ok)) = hour {
                rate = (rate + h_ok / h_runs) / 2.0;
            }
            let bonus = if total > 1.0 { i.explore * ((2.0 * total.ln()) / ni).sqrt() } else { i.explore };
            let name = executor_name(ex);
            let (mut he, mut en) = if runs > 0.0 {
                (format!("{name}: {ok}/{runs} הצליחו ב{}", class_he(i.cls)), format!("{name}: {ok}/{runs} succeeded on {}", i.cls))
            } else {
                (format!("{name}: עוד לא נוסה ב{}", class_he(i.cls)), format!("{name}: not tried on {} yet", i.cls))
            };
            if let Some((h_runs, h_ok)) = hour {
                he.push_str(&format!(" · {name} חלש בשעות האלה ({h_ok}/{h_runs})"));
                en.push_str(&format!(" · {name} is weak at these hours ({h_ok}/{h_runs})"));
            }
            if let Some(left) = i.rooms.left.get(*ex).filter(|l| !l.is_empty()) {
                he.push_str(&format!(" · נשארו {}", left.replacen(" left", "", 1)));
                en.push_str(&format!(" · {left}"));
            }
            let score = thousandths(rate + bonus);
            let mut row = vec![("executor", Value::text(*ex)), ("score", Value::number(score)), ("rate", Value::number(thousandths(rate))), ("runs", Value::number(runs))];
            if let Some((model, ..)) = best {
                row.push(("model", Value::Str(model)));
            }
            row.push(("reason", pair(he, en)));
            (score, at, object(row))
        })
        .collect();
    picks.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    object(vec![("cls", Value::text(i.cls)), ("picks", Value::Arr(picks.into_iter().map(|p| p.2).collect())), ("excluded", Value::Arr(excluded))])
}

/// One waiting task, as the order needs it (`OrderInput`).
pub struct Waiting {
    pub id: String,
    pub priority: String,
    pub added_at: Option<f64>,
    pub category: String,
    pub score: f64,
    pub open: bool,
    pub left: Option<f64>,
    pub he: String,
    pub en: String,
}

/// The category's names (`TASK_CATEGORY_NAMES`), in the order of [`CATEGORIES`].
const NAMES: [(&str, &str); 20] = [
    ("אוטונומיה", "autonomy"), ("שליטה מרחוק", "remote control"), ("עיצוב מחדש", "redesign"), ("אישורים מהשעון", "watch approvals"), ("בדיקת מה שיצא", "check shipped"),
    ("כמו Claude", "like Claude"), ("כלים בצ'אט", "tools in chat"), ("תצוגת סצנה חיה", "live scene view"), ("מתזמן על המעבד", "CPU dispatcher"), ("מודל בטלפון", "phone model"),
    ("נסיעות", "travel"), ("מחברים", "connectors"), ("טלפון ורכז", "phone & hub"), ("ביצועים", "performance"), ("מנועי משחק", "engines"), ("מודלים", "models"),
    ("עורכים", "editors"), ("לימוד", "study"), ("פלטפורמה", "platform"), ("עתיד", "future"),
];

/// `orderQueue`: by category, then urgency × success × room, then the oldest, then the order given. Each entry is
/// `(id, rank, reason)`.
pub fn order_queue(tasks: &[Waiting], now: f64) -> Vec<(String, f64, Value)> {
    let category = |t: &Waiting| CATEGORIES.iter().position(|c| *c == t.category);
    let age = |t: &Waiting| ((now - t.added_at.or_else(|| id_date(&t.id)).unwrap_or(now)) / 3_600_000.0).max(0.0);
    let value = |t: &Waiting| {
        let weight = match t.priority.as_str() {
            "high" => 3.0,
            "low" => 0.5,
            _ => 1.0,
        };
        let urgency = weight * (1.0 + age(t).min(72.0) / 24.0);
        let room = if t.open { 0.25 + 0.75 * t.left.unwrap_or(1.0).clamp(0.0, 1.0) } else { 0.05 };
        urgency * t.score.clamp(0.05, 2.0) * room
    };
    let mut rows: Vec<(usize, f64, f64, usize)> = tasks.iter().enumerate().map(|(i, t)| (category(t).unwrap_or(CATEGORIES.len()), value(t), age(t), i)).collect();
    rows.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.total_cmp(&a.1)).then(b.2.total_cmp(&a.2)).then(a.3.cmp(&b.3)));
    rows.into_iter()
        .enumerate()
        .map(|(k, (_, _, hours, i))| {
            let t = &tasks[i];
            let days = (hours / 24.0).floor();
            let (mut he, mut en) = (Vec::new(), Vec::new());
            let mut add = |h: String, e: String| {
                he.push(h);
                en.push(e);
            };
            if t.priority == "high" {
                add("דחוף".into(), "urgent".into());
            }
            if t.priority == "low" {
                add("לא דחוף".into(), "low priority".into());
            }
            if days >= 1.0 {
                if days == 1.0 {
                    add("ממתין יום".into(), "waiting 1 day".into());
                } else {
                    add(format!("ממתין {days} ימים"), format!("waiting {days} days"));
                }
            }
            if !t.open {
                add("ממתין למכסה".into(), "waiting for quota".into());
            }
            let (he, en) = if he.is_empty() { ("רגיל".to_string(), "normal".to_string()) } else { (he.join(", "), en.join(", ")) };
            let rank = (k + 1) as f64;
            let (head_he, head_en) = if k == 0 { ("ראשון".to_string(), "First".to_string()) } else { (format!("#{rank}"), format!("#{rank}")) };
            let (cat_he, cat_en) = category(t).map_or_else(Default::default, |c| (format!(" · {} {}", t.category, NAMES[c].0), format!(" · {} {}", t.category, NAMES[c].1)));
            (t.id.clone(), rank, pair(format!("{head_he}{cat_he}: {he}, {}", t.he), format!("{head_en}{cat_en}: {en}, {}", t.en)))
        })
        .collect()
}

/// `lineReason`: why a task has its place in its executor's line.
pub fn line_reason(category: &str, urgent: bool, tapped: bool, place: usize, executor: &str) -> Value {
    let named = CATEGORIES.iter().position(|c| *c == category).map(|c| NAMES[c]);
    let (he, en) = if tapped {
        ("הוכנס לתור ביד".to_string(), "queued by hand".to_string())
    } else if let Some((he, en)) = named {
        (format!("קטגוריה {category} {he}{}", if urgent { ", דחוף" } else { "" }), format!("category {category} {en}{}", if urgent { ", urgent" } else { "" }))
    } else if urgent {
        ("דחוף".to_string(), "urgent".to_string())
    } else {
        ("בלי קטגוריה".to_string(), "no category".to_string())
    };
    let (head_he, head_en) = if place == 1 { ("הבא".to_string(), "Next".to_string()) } else { (format!("#{place}"), format!("#{place}")) };
    pair(format!("{head_he} בתור של {executor}: {he}"), format!("{head_en} in {executor}'s line: {en}"))
}
