//! Recurring scheduled tasks of a chat: `core/chat-schedule.ts` (the `when` grammar, the next run, the confirm card and
//! the three agent tools). Library only: nothing calls it. The time zone and the weekend are the host's to give.
//!
//! Stricter than the TypeScript in one place: a one-time `when` is read only in ISO 8601 form; the other forms that
//! `Date.parse` guesses at get the help text.

use std::sync::OnceLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;

use crate::json::Value;
use crate::local_time::{self, Zone};
use kesher_base::js;

/// At most this many scheduled tasks per chat.
pub const SCHEDULED_PER_CHAT: usize = 10;
/// At most this many in all.
pub const SCHEDULED_TOTAL: usize = 30;
/// The shortest repeat: one hour.
pub const SCHEDULE_MIN_HOURS: f64 = 1.0;
/// A repeat of "every N hours" is at most this (a week).
pub const SCHEDULE_MAX_HOURS: f64 = 168.0;

const DAYS: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const HELP: &str = "Give \"when\" as \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\" (1 hour or more) or one time like \"2026-12-01T09:00\" (this computer's time).";

/// The tools' risk and specs, in order: `schedule_task`, `list_scheduled`, `cancel_scheduled`.
pub const TOOL_SPECS: &str = r##"[{"risk":"read","spec":{"name":"schedule_task","description":"Use this whenever the user asks for something that REPEATS: \"every morning at 9 remind me…\", \"each day\", \"every Monday\", \"כל בוקר\", \"כל יום\", \"תזכיר לי כל…\" (a reminder that repeats is a scheduled task; set_timer fires only once). Run a prompt again and again on a schedule, like Claude's scheduled tasks (e.g. \"every morning summarise the news\", \"every Monday check the build\"). Each time it is due, `prompt` arrives in this chat as a message \"[KesherAI] Scheduled: <name>\" and you answer it (or in a fresh chat with new_chat). `when` is one of: \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\" (1 hour or more), or one time \"2026-12-01T09:00\"; this computer's time. If the computer was off, it runs once when KesherAI starts, marked late. Up to 10 per chat. Write `prompt` so it makes sense on its own; the user sees and can pause or delete scheduled tasks. The user first sees a card with the name, schedule and instructions and saves, edits or cancels it: if they cancel or ask for a change, do not save it another way; if they ask for a change, call schedule_task again with it. After scheduling, confirm it in one sentence (what and when).","inputSchema":{"type":"object","properties":{"name":{"type":"string","description":"A short name, e.g. \"Morning news\"."},"prompt":{"type":"string","description":"What to do each time, written as an instruction that stands on its own."},"when":{"type":"string","description":"e.g. \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\", \"2026-12-01T09:00\"."},"new_chat":{"type":"boolean","description":"Run each time in a fresh chat instead of this one (default false)."}},"required":["name","prompt","when"]}}},{"risk":"read","spec":{"name":"list_scheduled","description":"List this chat's scheduled tasks (id, name, when, next run, paused).","inputSchema":{"type":"object","properties":{}}}},{"risk":"read","spec":{"name":"cancel_scheduled","description":"Delete one of this chat's scheduled tasks by its id (from list_scheduled).","inputSchema":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}}}]"##;

/// A parsed `when`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Schedule {
    Daily { h: i64, m: i64 },
    Weekdays { h: i64, m: i64 },
    Weekly { d: u32, h: i64, m: i64 },
    Every { hours: f64 },
    Once { at: f64 },
}

/// `String(value)`; a missing or `null` value is the empty text.
pub fn js_string(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(items)) => items.iter().map(|v| js_string(Some(v))).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".to_string(),
        Some(other) => other.write(),
    }
}

fn groups(matcher: &RegexMatcher, s: &str) -> Option<Vec<String>> {
    let mut found = matcher.new_captures().ok()?;
    if !matcher.captures(s.as_bytes(), &mut found).ok()? {
        return None;
    }
    Some((0..found.len()).map(|i| found.get(i).map_or_else(String::new, |m| s[m].to_string())).collect())
}

/// The hour and minute of `HH:MM` / `H:MM`, when it is a time of day.
fn clock(s: &str) -> Option<(i64, i64)> {
    let (h, m) = s.split_once(':')?;
    let (h, m) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some((h, m))
}

/// `parseSchedule`: the schedule, or the error message for the model.
pub fn parse_schedule(text: Option<&Value>, now: f64, zone: &dyn Zone) -> Result<Schedule, String> {
    static DAILY: OnceLock<RegexMatcher> = OnceLock::new();
    static WEEKLY: OnceLock<RegexMatcher> = OnceLock::new();
    static EVERY: OnceLock<RegexMatcher> = OnceLock::new();
    static DATE: OnceLock<RegexMatcher> = OnceLock::new();
    let s = js::one_space(js::trim(&js_string(text)).to_lowercase().as_str());
    let not_a_time = |t: &str| format!("\"{t}\" is not a time of day (00:00 to 23:59).");
    if let Some(x) = groups(DAILY.get_or_init(|| js::pattern(r"^(daily|weekdays) ([0-9]{1,2}:[0-9]{2})$", false)), &s) {
        let (h, m) = clock(&x[2]).ok_or_else(|| not_a_time(&x[2]))?;
        return Ok(if x[1] == "daily" { Schedule::Daily { h, m } } else { Schedule::Weekdays { h, m } });
    }
    if let Some(x) = groups(WEEKLY.get_or_init(|| js::pattern(r"^weekly ([a-z]+) ([0-9]{1,2}:[0-9]{2})$", false)), &s) {
        let day = DAYS.iter().position(|n| x[1].starts_with(n));
        let Some(d) = day.filter(|_| x[1].len() >= 3) else { return Err(format!("\"{}\" is not a day of the week (mon, tue, ...).", x[1])) };
        let (h, m) = clock(&x[2]).ok_or_else(|| not_a_time(&x[2]))?;
        return Ok(Schedule::Weekly { d: d as u32, h, m });
    }
    if let Some(x) = groups(EVERY.get_or_init(|| js::pattern(r"^every ([0-9]+) ?(?:hours?|hrs?|h)$", false)), &s) {
        let hours: f64 = x[1].parse().unwrap_or(f64::INFINITY);
        if hours < SCHEDULE_MIN_HOURS {
            return Err("A scheduled task repeats at most once an hour. For something sooner use set_timer or check_back_later.".to_string());
        }
        if hours > SCHEDULE_MAX_HOURS {
            return Err(format!("\"every N hours\" is at most {SCHEDULE_MAX_HOURS} (a week); use \"weekly\" for longer."));
        }
        return Ok(Schedule::Every { hours });
    }
    if js::found(DATE.get_or_init(|| js::pattern(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}", false)), &s) {
        let Some(at) = local_time::parse_date(&s.replacen(' ', "T", 1), zone) else { return Err(HELP.to_string()) };
        if at < now + 30_000.0 {
            return Err("That time has passed. Give a time at least 30 seconds ahead.".to_string());
        }
        return Ok(Schedule::Once { at });
    }
    Err(HELP.to_string())
}

/// `scheduleText`: the schedule written the same way every time.
pub fn schedule_text(sc: &Schedule) -> String {
    match *sc {
        Schedule::Daily { h, m } => format!("daily {h:02}:{m:02}"),
        Schedule::Weekdays { h, m } => format!("weekdays {h:02}:{m:02}"),
        Schedule::Weekly { d, h, m } => format!("weekly {} {h:02}:{m:02}", DAYS[d as usize % 7]),
        Schedule::Every { hours } => format!("every {hours} hours"),
        Schedule::Once { at } => local_time::iso(at),
    }
}

/// `weekendDays`: Friday and Saturday where the week runs Sunday to Thursday, else Saturday and Sunday.
pub fn weekend_days(time_zone: &str) -> [u32; 2] {
    static FRIDAY: OnceLock<RegexMatcher> = OnceLock::new();
    let friday = FRIDAY.get_or_init(|| js::pattern(r"^Asia/(Jerusalem|Tel_Aviv|Gaza|Hebron|Riyadh|Kuwait|Qatar|Bahrain|Baghdad|Amman|Damascus|Aden|Muscat|Dubai)$", false));
    if js::found(friday, time_zone) || time_zone == "Israel" {
        [5, 6]
    } else {
        [0, 6]
    }
}

/// `nextRun`: the first run after `after`, built from the calendar date so the wall time survives a clock change.
pub fn next_run(sc: &Schedule, after: f64, weekend: &[u32], zone: &dyn Zone) -> f64 {
    let (h, m, only) = match *sc {
        Schedule::Once { at } => return at,
        Schedule::Every { hours } => return after + hours * 3_600_000.0,
        Schedule::Daily { h, m } | Schedule::Weekdays { h, m } => (h, m, None),
        Schedule::Weekly { d, h, m } => (h, m, Some(d)),
    };
    let base = local_time::local(zone, after);
    for i in 0..9 {
        let at = local_time::from_local(zone, base.year, base.month, base.day + i, h, m, 0);
        let weekday = local_time::local(zone, at).weekday;
        if matches!(sc, Schedule::Weekdays { .. }) && weekend.contains(&weekday) {
            continue;
        }
        if only.is_some_and(|d| d != weekday) {
            continue;
        }
        if at > after {
            return at;
        }
    }
    after + 86_400_000.0
}

/// `isScheduled`.
pub fn is_scheduled(timer: &Value) -> bool {
    timer.get("kind").and_then(Value::as_str) == Some("scheduled") && timer.get("name").and_then(Value::as_str).is_some() && timer.get("when").and_then(Value::as_str).is_some()
}

/// `schedulePreview`: the confirm card's text, or the error message for the model.
pub fn schedule_preview(input: &Value, now: f64, weekend: &[u32], zone: &dyn Zone) -> Result<String, String> {
    let sc = parse_schedule(input.get("when"), now, zone)?;
    let text = |key: &str, max: usize| js::head(js::trim(&js_string(input.get(key))), max).to_string();
    let name = text("name", 80);
    if name.is_empty() {
        return Err("Give the task a short name.".to_string());
    }
    let prompt = text("prompt", 2000);
    if prompt.is_empty() {
        return Err("Say what to do each time (prompt).".to_string());
    }
    let new_chat = input.get("new_chat") == Some(&Value::Bool(true));
    Ok(format!(
        "schedule\nname: {}\nwhen: {}\nnext: {}\nnewChat: {new_chat}\n---\n{prompt}",
        js::one_space(&name),
        schedule_text(&sc),
        Value::number(next_run(&sc, now, weekend, zone)).write()
    ))
}

/// What `schedule_task`'s gate answers: nothing is saved before the user agrees, in every mode, and never "always".
#[derive(Debug, Clone, PartialEq)]
pub enum Gate {
    Deny(String),
    /// Ask with a confirm card; "always allow" is not offered.
    Ask(&'static str),
}

impl Gate {
    /// The object the TypeScript returns.
    pub fn to_value(&self) -> Value {
        match self {
            Gate::Deny(reason) => Value::Obj(vec![("action".into(), Value::text("deny")), ("reason".into(), Value::text(reason.as_str()))]),
            Gate::Ask(reason) => Value::Obj(vec![("action".into(), Value::text("ask")), ("reason".into(), Value::text(*reason)), ("noAlways".into(), Value::Bool(true))]),
        }
    }
}

/// `schedule_task`'s gate.
pub fn schedule_gate(input: &Value, plan: bool, now: f64, weekend: &[u32], zone: &dyn Zone) -> Gate {
    if plan {
        return Gate::Deny("Plan mode is on: nothing is scheduled. Put the schedule in the plan instead.".to_string());
    }
    match schedule_preview(input, now, weekend, zone) {
        Err(error) => Gate::Deny(error),
        Ok(_) => Gate::Ask("Save this scheduled task?"),
    }
}

/// One scheduled task, as far as the tools show it.
#[derive(Debug, Clone, Default)]
pub struct Task {
    pub id: String,
    pub name: String,
    pub when: String,
    pub due: f64,
    pub paused: bool,
}

/// What `schedule_task` asks to save.
#[derive(Debug, Clone)]
pub struct NewTask {
    pub name: String,
    pub prompt: String,
    pub when: String,
    pub new_chat: bool,
}

/// The timers the tools work on.
pub trait Scheduler {
    /// Saves a task; the error says why it was not.
    fn schedule(&mut self, chat: &str, task: NewTask) -> Result<Task, String>;
    /// The chat's scheduled tasks.
    fn scheduled(&self, chat: &str) -> Vec<Task>;
    /// Deletes a task.
    fn cancel(&mut self, id: &str);
}

/// Runs one of the three tools for one chat. `when_short` is the host's short, localized date and time.
pub fn run_tool(tool: &str, input: &Value, chat: &str, timers: &mut dyn Scheduler, when_short: &dyn Fn(f64) -> String) -> Result<String, String> {
    match tool {
        "schedule_task" => {
            let task = NewTask { name: js_string(input.get("name")), prompt: js_string(input.get("prompt")), when: js_string(input.get("when")), new_chat: input.get("new_chat") == Some(&Value::Bool(true)) };
            let t = timers.schedule(chat, task)?;
            Ok(format!("Scheduled \"{}\" ({}); next run {}. The user can pause or delete it in this chat's Scheduled list and in Settings.", t.name, t.when, when_short(t.due)))
        }
        "list_scheduled" => {
            let mine = timers.scheduled(chat);
            if mine.is_empty() {
                return Ok("No scheduled tasks in this chat.".to_string());
            }
            let line = |t: &Task| {
                let next = if t.paused { "-".to_string() } else { when_short(t.due) };
                format!("{}: {} ({}{}) next {next}", t.id, t.name, t.when, if t.paused { ", paused" } else { "" })
            };
            Ok(mine.iter().map(line).collect::<Vec<_>>().join("\n"))
        }
        "cancel_scheduled" => {
            let id = js_string(input.get("id"));
            // A chat deletes only its own tasks.
            if !timers.scheduled(chat).iter().any(|t| t.id == id) {
                return Err("This chat has no scheduled task with that id (see list_scheduled).".to_string());
            }
            timers.cancel(&id);
            Ok("Scheduled task deleted.".to_string())
        }
        other => Err(format!("Unknown tool {other}")),
    }
}
