//! Decisions for waiting chat timers and scheduled runs.

use grep_matcher::{Captures, Matcher};
use kesher_base::js::{head, one_space, pattern, trim};
use kesher_base::json::Value;
use std::collections::HashMap;

pub const SCHEDULED_RUNS_KEPT: usize = 100;
pub const CHECKBACKS_PER_CHAT: usize = 5;
pub const CHECKBACK_MAX_MINUTES: f64 = 720.0;
pub const CHECKBACKS_PER_DAY: usize = 48;
pub const TIMERS_PER_CHAT: usize = 10;
pub const TIMER_MAX_MS: f64 = 30.0 * 86_400_000.0;

/// Parses a relative delay or a date using the host's local date parser.
pub fn parse_when(
    delay: Option<&str>,
    at: Option<&str>,
    now: f64,
    parse_date: impl FnOnce(&str) -> Option<f64>,
) -> Result<f64, &'static str> {
    if let Some(delay) = delay.filter(|s| !trim(s).is_empty()) {
        let captures = captures(r"^\s*(?:in\s+)?(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)\s*$", true, delay).ok_or(
            r#"Give "in" as a number and a unit, e.g. "45m", "2 hours", "1d"."#,
        )?;
        let number: f64 = captures[0].parse().expect("matched decimal");
        let unit = match captures[1].as_bytes()[0].to_ascii_lowercase() {
            b's' => 1000.0,
            b'm' => 60_000.0,
            b'h' => 3_600_000.0,
            _ => 86_400_000.0,
        };
        return check(now + number * unit, now);
    }
    if let Some(at) = at.map(trim).filter(|s| !s.is_empty()) {
        let due = parse_date(&at.replacen(' ', "T", 1))
            .filter(|n| !n.is_nan())
            .ok_or(r#"Give "at" as a date and time, e.g. "2026-11-15T09:00" (this computer's time)."#)?;
        return check(due, now);
    }
    Err(r#"Give "in" (e.g. "45m") or "at" (e.g. "2026-11-15T09:00")."#)
}

fn check(due: f64, now: f64) -> Result<f64, &'static str> {
    if due < now + 30_000.0 {
        return Err("The time must be at least 30 seconds from now.");
    }
    if due > now + TIMER_MAX_MS {
        return Err("A timer can be at most 30 days ahead.");
    }
    Ok(due)
}

fn captures<'a>(source: &str, any_case: bool, text: &'a str) -> Option<Vec<&'a str>> {
    let source = source.replace(r"\d", "[0-9]").replace(
        r"\s",
        r"[\x09-\x0D\x20\x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]",
    );
    // JavaScript's non-Unicode /i does not fold non-ASCII letters into ASCII.
    if any_case && text.contains(['ſ', 'K']) {
        return None;
    }
    let re = pattern(&source, any_case);
    let mut caps = re.new_captures().ok()?;
    if !re.captures(text.as_bytes(), &mut caps).ok()? {
        return None;
    }
    (1..caps.len())
        .map(|i| caps.get(i).and_then(|m| text.get(m.start()..m.end())))
        .collect()
}

/// The two persistence slots. Hosts resolve them relative to the timers folder.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimerFile {
    Timers,
    ScheduledRuns,
}

pub trait TimerStorage {
    fn read(&mut self, file: TimerFile) -> Option<Value>;
    /// Atomically replaces the slot. The host selects the local or Kesherd writer on each call.
    fn write(&mut self, file: TimerFile, records: &[Value]);
}

/// Wall time, elapsed time, and platform-local calendar and formatting operations.
pub trait TimerClock {
    fn now(&self) -> f64;
    fn elapsed(&self) -> f64;
    fn wake_after(&mut self, delay_ms: Option<f64>);
    fn parse_date(&self, text: &str) -> Option<f64>;
    fn iso_date(&self, due: f64) -> String;
    fn format_local(&self, due: f64) -> String;
    fn time_zone(&self) -> &str;
    /// Returns the timestamp and weekday after setting local calendar fields, as JS Date does.
    fn local_day(&self, after: f64, offset: u8, hour: u8, minute: u8) -> (f64, u8);
}

pub trait TimerChat {
    /// Supplies the UUID prefix used for both timers and runs.
    fn new_id(&mut self) -> String;
    fn exists(&mut self, conv_id: &str) -> Result<bool, String>;
    fn send(&mut self, conv_id: &str, message: &str) -> Result<(), String>;
    fn create(&mut self, _conv_id: &str, _title: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn on_check_back(&mut self, _conv_id: &str) {}
    fn on_scheduled(&mut self, conv_id: &str) {
        self.on_check_back(conv_id);
    }
}

const DAY: f64 = 86_400_000.0;
const HOUR: f64 = 3_600_000.0;
const LATE: &str = " (late: KesherAI was closed when it was due)";
const DAYS: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const SCHEDULED_PER_CHAT: usize = 10;
const SCHEDULED_TOTAL: usize = 30;

enum Schedule {
    Daily { weekdays: bool, hour: u8, minute: u8 },
    Weekly { day: usize, hour: u8, minute: u8 },
    Every(f64),
    Once(f64),
}

impl Schedule {
    fn parse(text: &Value, now: f64, clock: &impl TimerClock) -> Result<Self, String> {
        let s = one_space(&trim(&string(text)).to_lowercase());
        if let Some(x) = captures(r"^(daily|weekdays) (\d{1,2}:\d{2})$", false, &s) {
            let (hour, minute) = time_of_day(x[1])?;
            return Ok(Self::Daily { weekdays: x[0] == "weekdays", hour, minute });
        }
        if let Some(x) = captures(r"^weekly ([a-z]+) (\d{1,2}:\d{2})$", false, &s) {
            let day = DAYS.iter().position(|n| x[0].starts_with(n)).ok_or_else(|| {
                format!(r#""{}" is not a day of the week (mon, tue, ...)."#, x[0])
            })?;
            let (hour, minute) = time_of_day(x[1])?;
            return Ok(Self::Weekly { day, hour, minute });
        }
        if let Some(x) = captures(r"^every (\d+) ?(?:hours?|hrs?|h)$", false, &s) {
            let hours: f64 = x[0].parse().expect("matched digits");
            if hours < 1.0 {
                return Err("A scheduled task repeats at most once an hour. For something sooner use set_timer or check_back_later.".into());
            }
            if hours > 168.0 {
                return Err(r#""every N hours" is at most 168 (a week); use "weekly" for longer."#.into());
            }
            return Ok(Self::Every(hours));
        }
        let at = captures(r"^\d{4}-\d{2}-\d{2}", false, &s)
            .and_then(|_| clock.parse_date(&s.replacen(' ', "T", 1)))
            .filter(|n| !n.is_nan());
        if let Some(at) = at {
            if at < now + 30_000.0 {
                return Err("That time has passed. Give a time at least 30 seconds ahead.".into());
            }
            return Ok(Self::Once(at));
        }
        Err(r#"Give "when" as "daily 08:30", "weekdays 09:00", "weekly mon 18:00", "every 6 hours" (1 hour or more) or one time like "2026-12-01T09:00" (this computer's time)."#.into())
    }

    fn text(&self, clock: &impl TimerClock) -> String {
        match *self {
            Self::Daily { weekdays, hour, minute } => {
                let rule = if weekdays { "weekdays" } else { "daily" };
                format!("{rule} {hour:02}:{minute:02}")
            }
            Self::Weekly { day, hour, minute } => format!("weekly {} {hour:02}:{minute:02}", DAYS[day]),
            Self::Every(hours) => format!("every {hours} hours"),
            Self::Once(at) => clock.iso_date(at),
        }
    }

    fn next(&self, after: f64, clock: &impl TimerClock) -> f64 {
        let (hour, minute) = match *self {
            Self::Once(at) => return at,
            Self::Every(hours) => return after + hours * HOUR,
            Self::Daily { hour, minute, .. } | Self::Weekly { hour, minute, .. } => (hour, minute),
        };
        let zone = clock.time_zone();
        let weekend_start = if zone == "Israel" || captures(
            r"^Asia/(Jerusalem|Tel_Aviv|Gaza|Hebron|Riyadh|Kuwait|Qatar|Bahrain|Baghdad|Amman|Damascus|Aden|Muscat|Dubai)$", false, zone,
        ).is_some() { 5 } else { 0 };
        for offset in 0..9 {
            let (at, weekday) = clock.local_day(after, offset, hour, minute);
            let matches_day = match *self {
                Self::Daily { weekdays: true, .. } => weekday != weekend_start && weekday != 6,
                Self::Weekly { day, .. } => usize::from(weekday) == day,
                _ => true,
            };
            if matches_day && at > after {
                return at;
            }
        }
        after + DAY
    }
}

fn time_of_day(s: &str) -> Result<(u8, u8), String> {
    if let Some(x) = captures(r"^(\d{1,2}):(\d{2})$", false, s) {
        let hour = x[0].parse().expect("matched hour");
        let minute = x[1].parse().expect("matched minute");
        if hour < 24 && minute < 60 {
            return Ok((hour, minute));
        }
    }
    Err(format!(r#""{s}" is not a time of day (00:00 to 23:59)."#))
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).as_str().unwrap_or("")
}

fn number(value: &Value, key: &str) -> f64 {
    field(value, key).as_f64().unwrap_or(f64::NAN)
}

fn flag(value: &Value, key: &str) -> bool {
    match field(value, key) {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(_) => number(value, key) != 0.0 && !number(value, key).is_nan(),
        Value::Str(s) => !s.is_empty(),
        _ => true,
    }
}

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

fn set(value: &mut Value, key: &str, new: Value) {
    if let Value::Obj(fields) = value {
        if let Some((_, previous)) = fields.iter_mut().find(|(k, _)| k == key) {
            *previous = new;
        } else {
            fields.push((key.into(), new));
        }
    }
}

fn string(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Str(s) => s.clone(),
        Value::Obj(_) => "[object Object]".into(),
        Value::Arr(items) => items.iter().map(string).collect::<Vec<_>>().join(","),
        Value::Num(_) => value.as_f64().map_or_else(|| value.write(), |n| Value::number(n).write()),
        Value::Bool(b) => b.to_string(),
    }
}

fn is_scheduled(value: &Value) -> bool {
    text(value, "kind") == "scheduled"
        && field(value, "name").as_str().is_some()
        && field(value, "when").as_str().is_some()
}

/// Waiting timers and run history. The host serializes calls and delivers planned wakes to `wake`.
pub struct ChatTimers<H> {
    pub host: H,
    timers: Vec<Value>,
    runs: Vec<Value>,
    checkbacks: HashMap<String, Vec<f64>>,
    loaded: bool,
    active: bool,
    safety_at: Option<f64>,
}

impl<H: TimerStorage + TimerClock + TimerChat> ChatTimers<H> {
    pub fn new(host: H) -> Self {
        Self {
            host, timers: Vec::new(), runs: Vec::new(), checkbacks: HashMap::new(),
            loaded: false, active: false, safety_at: None,
        }
    }

    pub fn start(&mut self) {
        self.active = true;
        if let Some(Value::Arr(runs)) = self.host.read(TimerFile::ScheduledRuns) {
            self.runs = runs.into_iter().filter(|r| {
                field(r, "id").as_str().is_some() && field(r, "at").as_f64().is_some()
            }).chain(std::mem::take(&mut self.runs)).collect();
            self.trim_runs();
        }
        if !self.loaded {
            if let Some(Value::Arr(timers)) = self.host.read(TimerFile::Timers) {
                self.timers = timers.into_iter().filter(|t| {
                    field(t, "convId").as_str().is_some() && field(t, "due").as_f64().is_some()
                }).collect();
            }
            self.loaded = true;
        }
        self.plan_wake();
    }

    pub fn stop(&mut self) {
        self.active = false;
        self.clear_wake();
    }

    fn clear_wake(&mut self) {
        self.safety_at = None;
        self.host.wake_after(None);
    }

    fn plan_wake(&mut self) {
        if !self.active {
            return;
        }
        if self.timers.is_empty() {
            self.clear_wake();
            return;
        }
        let due = self.timers.iter().filter(|t| !flag(t, "paused"))
            .map(|t| number(t, "due")).filter(|n| n.is_finite()).fold(f64::INFINITY, f64::min);
        let elapsed = self.host.elapsed();
        let safety = *self.safety_at.get_or_insert(elapsed + 10.0 * 60_000.0);
        let delay = (due - self.host.now()).ceil().min((safety - elapsed).floor())
            .clamp(1.0, f64::from(i32::MAX));
        self.host.wake_after(Some(delay));
    }

    pub fn wake(&mut self) {
        self.safety_at = None;
        self.tick();
    }

    pub fn list(&self, conv_id: Option<&str>) -> Vec<&Value> {
        let mut list: Vec<_> = self.timers.iter().filter(|t| in_chat(t, conv_id)).collect();
        list.sort_by(|a, b| number(a, "due").partial_cmp(&number(b, "due")).unwrap_or(std::cmp::Ordering::Equal));
        list
    }

    pub fn scheduled(&self, conv_id: Option<&str>) -> Vec<&Value> {
        self.list(conv_id).into_iter().filter(|t| is_scheduled(t)).collect()
    }

    pub fn runs(&self, conv_id: Option<&str>) -> Vec<&Value> {
        self.runs.iter().rev().filter(|r| in_chat(r, conv_id)).collect()
    }

    pub fn add(&mut self, conv_id: &str, prompt: &str, due: f64, checkback: bool) -> Result<Value, String> {
        let prompt = trim(prompt);
        if prompt.is_empty() {
            return Err(if checkback { "Say what to check when you come back (note)." }
                else { "Say what the chat should do when the timer fires (prompt)." }.into());
        }
        let count = self.list(Some(conv_id)).into_iter().filter(|t| {
            let kind = text(t, "kind");
            if checkback { kind == "checkback" } else { kind != "scheduled" }
        }).count();
        if checkback && count >= CHECKBACKS_PER_CHAT {
            return Err(format!("This chat already has {CHECKBACKS_PER_CHAT} check-backs waiting. Cancel one first."));
        }
        if !checkback && count >= TIMERS_PER_CHAT {
            return Err(format!("This chat already has {TIMERS_PER_CHAT} timers waiting. Cancel one first."));
        }
        if checkback {
            let day = self.host.now() - DAY;
            let recent = self.checkbacks.entry(conv_id.into()).or_default();
            recent.retain(|&at| at > day);
            if recent.len() >= CHECKBACKS_PER_DAY {
                return Err(format!("This chat already set {CHECKBACKS_PER_DAY} check-backs today. Stop waiting: tell the user where things stand."));
            }
            recent.push(self.host.now());
        }
        let id = self.host.new_id();
        let mut timer = timer_record(id, conv_id, prompt, due, self.host.now());
        if checkback {
            set(&mut timer, "kind", Value::text("checkback"));
        }
        self.timers.push(timer.clone());
        self.save();
        Ok(timer)
    }

    pub fn cancel(&mut self, id: &str) -> bool {
        let len = self.timers.len();
        self.timers.retain(|t| field(t, "id").as_str() != Some(id));
        let removed = self.timers.len() != len;
        if removed {
            self.save();
        }
        removed
    }

    pub fn forget(&mut self, conv_id: &str) {
        let len = self.timers.len();
        self.timers.retain(|t| field(t, "convId").as_str() != Some(conv_id));
        if self.timers.len() != len {
            self.save();
        }
    }

    pub fn finish_run(&mut self, conv_id: &str, excerpt: &str, error: Option<&str>) {
        if let Some(run) = self.runs.iter_mut().rev().find(|r| {
            field(r, "convId").as_str() == Some(conv_id) && text(r, "status") == "running"
        }) {
            let error = error.filter(|s| !s.is_empty());
            set(run, "status", Value::text(if error.is_some() { "failed" } else { "ok" }));
            set(run, "excerpt", Value::text(head(error.unwrap_or(excerpt), 200)));
            self.save_runs();
        }
    }

    pub fn schedule(&mut self, conv_id: &str, name: &str, prompt: &str, when: &Value, new_chat: bool) -> Result<Value, String> {
        let name = head(trim(name), 80);
        let prompt = trim(prompt);
        if name.is_empty() {
            return Err("Give the task a short name.".into());
        }
        if prompt.is_empty() {
            return Err("Say what to do each time (prompt).".into());
        }
        let now = self.host.now();
        let schedule = Schedule::parse(when, now, &self.host)?;
        if self.scheduled(Some(conv_id)).len() >= SCHEDULED_PER_CHAT {
            return Err(format!("This chat already has {SCHEDULED_PER_CHAT} scheduled tasks. Delete one first."));
        }
        if self.scheduled(None).len() >= SCHEDULED_TOTAL {
            return Err(format!("There are already {SCHEDULED_TOTAL} scheduled tasks in all. Delete one first."));
        }
        let id = self.host.new_id();
        let mut t = timer_record(id, conv_id, prompt, schedule.next(now, &self.host), now);
        set(&mut t, "kind", Value::text("scheduled"));
        set(&mut t, "name", Value::text(name));
        set(&mut t, "when", Value::text(schedule.text(&self.host)));
        if new_chat {
            set(&mut t, "newChat", Value::Bool(true));
        }
        self.timers.push(t.clone());
        self.save();
        Ok(t)
    }

    pub fn set_paused(&mut self, id: &str, paused: bool) -> Option<Value> {
        let index = self.index(id)?;
        let t = &mut self.timers[index];
        if !is_scheduled(t) {
            return None;
        }
        if paused {
            set(t, "paused", Value::Bool(true));
        } else {
            if let Value::Obj(fields) = t {
                fields.retain(|(k, _)| k != "paused");
            }
            let repeat = Schedule::parse(field(t, "when"), 0.0, &self.host).ok()
                .filter(|schedule| !matches!(schedule, Schedule::Once(_)));
            if let Some(schedule) = repeat {
                set(t, "due", Value::number(schedule.next(self.host.now(), &self.host)));
            }
        }
        let updated = t.clone();
        self.save();
        Some(updated)
    }

    pub fn reschedule(&mut self, id: &str, change: &Value) -> Result<Option<Value>, String> {
        let Some(index) = self.index(id) else { return Ok(None) };
        let t = &mut self.timers[index];
        let now = self.host.now();
        let at = field(change, "at").as_str();
        let due = if is_scheduled(t) {
            let when = field(change, "when").as_str().filter(|s| !trim(s).is_empty());
            if change.get("at").is_some() && change.get("when").is_none()
                && !matches!(Schedule::parse(field(t, "when"), 0.0, &self.host), Ok(Schedule::Once(_)))
            {
                return Err(r#"This task repeats: give its new schedule as "when" (e.g. "daily 08:30")."#.into());
            }
            let schedule = Schedule::parse(&Value::text(when.or(at).unwrap_or("")), now, &self.host)?;
            set(t, "when", Value::text(schedule.text(&self.host)));
            schedule.next(now, &self.host)
        } else {
            parse_when(None, at, now, |s| self.host.parse_date(s))?
        };
        set(t, "due", Value::number(due));
        let updated = t.clone();
        self.save();
        Ok(Some(updated))
    }

    pub fn run_now(&mut self, id: &str) -> bool {
        let Some(index) = self.index(id) else { return false };
        let mut t = self.timers[index].clone();
        if !is_scheduled(&t) {
            return false;
        }
        self.fire(&mut t, false);
        self.timers[index] = t;
        self.save();
        true
    }

    pub fn tick(&mut self) {
        let now = self.host.now();
        if !self.timers.iter().any(|t| number(t, "due") <= now && !flag(t, "paused")) {
            self.plan_wake();
            return;
        }
        let mut pending = Vec::new();
        for mut t in std::mem::take(&mut self.timers) {
            let due = number(&t, "due");
            let mut keep = text(&t, "kind") == "scheduled" || due > now;
            let ready = due <= now && !flag(&t, "paused");
            if ready && is_scheduled(&t) {
                match Schedule::parse(field(&t, "when"), 0.0, &self.host) {
                    Ok(schedule) if !matches!(schedule, Schedule::Once(_)) => {
                        set(&mut t, "due", Value::number(schedule.next(now, &self.host)));
                    }
                    _ => keep = false,
                }
            }
            if ready {
                pending.push((t.clone(), keep.then_some(self.timers.len()), now - due > 5.0 * 60_000.0));
            }
            if keep {
                self.timers.push(t);
            }
        }
        self.save();
        let mut removed = Vec::new();
        for (mut t, index, late) in pending {
            let conv_id = text(&t, "convId");
            match self.host.exists(conv_id) {
                Ok(false) => {
                    removed.extend(index);
                    continue;
                }
                Err(_) => continue,
                Ok(true) => {}
            }
            let note = if late { LATE } else { "" };
            let prompt = text(&t, "prompt");
            if is_scheduled(&t) {
                self.fire(&mut t, late);
                if let Some(index) = index {
                    self.timers[index] = t;
                }
            } else if text(&t, "kind") == "checkback" {
                self.host.on_check_back(conv_id);
                let _ = self.host.send(conv_id, &format!("[KesherAI] Check-back{note}: {prompt}"));
            } else {
                let _ = self.host.send(conv_id, &format!("⏰ Timer{note}: {prompt}"));
            }
        }
        for index in removed.into_iter().rev() {
            self.timers.remove(index);
        }
        self.save();
    }

    fn fire(&mut self, task: &mut Value, late: bool) {
        let at = Value::number(self.host.now());
        set(task, "lastRun", at.clone());
        let conv_id = text(task, "convId");
        let name = text(task, "name");
        let mut run = object([
            ("id", Value::text(self.host.new_id())), ("taskId", field(task, "id").clone()),
            ("name", Value::text(name)), ("convId", Value::text(conv_id)), ("at", at),
        ]);
        if late {
            set(&mut run, "late", Value::Bool(true));
        }
        set(&mut run, "status", Value::text("running"));
        let result = (|| {
            let target = if flag(task, "newChat") {
                self.host.create(conv_id, name)?.unwrap_or_default()
            } else {
                conv_id.into()
            };
            if target.is_empty() {
                return Err("no chat".into());
            }
            set(&mut run, "convId", Value::text(&target));
            self.host.on_scheduled(&target);
            let note = if late { LATE } else { "" };
            self.host.send(&target, &format!("[KesherAI] Scheduled: {name}{note}\n\n{}", text(task, "prompt")))
        })();
        let last_result = match result {
            Ok(()) if late => "late".into(),
            Ok(()) => "ok".into(),
            Err(error) => {
                let failure = format!("failed: {error}");
                let failure = head(&failure, 120).to_owned();
                set(&mut run, "status", Value::text("failed"));
                set(&mut run, "excerpt", Value::text(&failure));
                failure
            }
        };
        set(task, "lastResult", Value::text(last_result));
        self.runs.push(run);
        self.trim_runs();
        self.save_runs();
    }

    fn index(&self, id: &str) -> Option<usize> {
        self.timers.iter().position(|t| field(t, "id").as_str() == Some(id))
    }

    fn trim_runs(&mut self) {
        self.runs.drain(..self.runs.len().saturating_sub(SCHEDULED_RUNS_KEPT));
    }

    fn save_runs(&mut self) {
        self.host.write(TimerFile::ScheduledRuns, &self.runs);
    }

    fn save(&mut self) {
        self.plan_wake();
        self.host.write(TimerFile::Timers, &self.timers);
    }
}

fn in_chat(record: &Value, conv_id: Option<&str>) -> bool {
    conv_id.is_none_or(|id| id.is_empty() || field(record, "convId").as_str() == Some(id))
}

fn timer_record(id: String, conv_id: &str, prompt: &str, due: f64, now: f64) -> Value {
    object([
        ("id", Value::text(id)), ("convId", Value::text(conv_id)),
        ("prompt", Value::text(head(prompt, 2000))), ("due", Value::number(due)),
        ("setAt", Value::number(now)),
    ])
}

/// Shared across turns and timer instances in one process, keyed by chat.
#[derive(Default)]
pub struct NotificationHistory(HashMap<String, Vec<f64>>);

#[derive(Clone, Copy)]
pub struct TimerTool {
    pub name: &'static str,
    pub description: &'static str,
    properties: &'static [(&'static str, &'static str, &'static str)],
    required: &'static [&'static str],
}

/// Descriptions and schemas for the tools that can be bound to a chat.
pub fn timer_tools() -> [TimerTool; 3] {
    [
        TimerTool {
            name: "set_timer",
            description: r#"Bring this chat back later: at the time, `prompt` is sent to this chat as a message and you answer it then (e.g. check a download, a build or a page again, or remind the user). Use it when the user asks to be reminded or to check something ONCE, later. For anything that repeats ("every morning", "each day", "כל יום", "כל בוקר") use schedule_task instead. Give `in` ("45m", "2 hours", "1d") or `at` ("2026-11-15T09:00", this computer's time). The user sees waiting timers in the chat and can cancel them."#,
            properties: &[
                ("in", "string", r#"How long from now, e.g. "45m", "2 hours", "1d"."#),
                ("at", "string", r#"A date and time, e.g. "2026-11-15T09:00"."#),
                ("prompt", "string", "What to do when it fires, written as an instruction to yourself."),
            ],
            required: &["prompt"],
        },
        TimerTool {
            name: "check_back_later",
            description: r#"Come back to this chat later, like "I'll check back in 20 minutes": after `minutes` you get a new turn that starts with your `note`. Use it while you wait for a build, an install, a download or another long job, instead of checking again and again in a loop, and keep working on other things meanwhile. The user sees the waiting check-back in the chat and can cancel it; the turn follows the chat's mode and approvals. Up to 5 waiting per chat."#,
            properties: &[
                ("minutes", "number", "1 to 720: how long from now."),
                ("note", "string", "What to check when you come back, written to yourself (what you waited for and what to do next)."),
            ],
            required: &["minutes", "note"],
        },
        TimerTool {
            name: "notify_user",
            description: "Send the user a notification (on this computer and their phone) that opens this chat. Only for something they asked to hear about or clearly need to know now (a long task finished, a timer found a change). At most one a minute.",
            properties: &[
                ("message", "string", "One or two short sentences."),
                ("title", "string", "A few words."),
            ],
            required: &["message"],
        },
    ]
}

impl TimerTool {
    pub fn wire_spec(&self) -> Value {
        let properties = self.properties.iter().map(|&(name, ty, description)| {
            (name.into(), object([("type", Value::text(ty)), ("description", Value::text(description))]))
        }).collect();
        object([
            ("risk", Value::text("read")),
            ("spec", object([
                ("name", Value::text(self.name)), ("description", Value::text(self.description)),
                ("inputSchema", object([
                    ("type", Value::text("object")), ("properties", Value::Obj(properties)),
                    ("required", Value::Arr(self.required.iter().map(|&s| Value::text(s)).collect())),
                ])),
            ])),
        ])
    }

    pub fn run<H: TimerStorage + TimerClock + TimerChat>(
        &self,
        timers: &mut ChatTimers<H>,
        conv_id: &str,
        input: &Value,
        history: &mut NotificationHistory,
        notify: impl FnOnce(&str, &str) -> Result<(), String>,
    ) -> Result<Value, String> {
        let now = timers.host.now();
        let output = match self.name {
            "set_timer" => {
                let due = parse_when(field(input, "in").as_str(), field(input, "at").as_str(), now,
                    |s| timers.host.parse_date(s))?;
                timers.add(conv_id, &string(field(input, "prompt")), due, false)?;
                format!("Timer set {}. The user can see and cancel it in this chat.", when_text(due, &timers.host))
            }
            "check_back_later" => {
                let minutes = js_round(to_number(field(input, "minutes")));
                if !(1.0..=CHECKBACK_MAX_MINUTES).contains(&minutes) {
                    return Err(format!("minutes must be a whole number from 1 to {CHECKBACK_MAX_MINUTES}."));
                }
                let due = now + minutes * 60_000.0;
                timers.add(conv_id, &string(field(input, "note")), due, true)?;
                format!("You will check back {}. The user can see and cancel it in this chat. Carry on with other work meanwhile.", when_text(due, &timers.host))
            }
            "notify_user" => {
                let sent = history.0.entry(conv_id.into()).or_default();
                let expired = sent.iter().take_while(|&&at| now - at > DAY).count();
                sent.drain(..expired);
                if sent.last().is_some_and(|last| now - last < 60_000.0) {
                    return Err("A notification was sent less than a minute ago; wait before sending another.".into());
                }
                if sent.len() >= 20 {
                    return Err("20 notifications were sent from this chat today; no more today.".into());
                }
                let message = string(field(input, "message"));
                let message = head(trim(&message), 400);
                if message.is_empty() {
                    return Err("Give the message.".into());
                }
                sent.push(now);
                let title = string(field(input, "title"));
                let title = head(trim(&title), 80);
                notify(if title.is_empty() { "KesherAI" } else { title }, message)?;
                "Notification sent.".into()
            }
            _ => unreachable!("fixed tool name"),
        };
        Ok(object([("output", Value::text(output))]))
    }
}

fn js_round(n: f64) -> f64 {
    let floor = n.floor();
    if n - floor >= 0.5 { floor + 1.0 } else { floor }
}

pub(crate) fn to_number(value: &Value) -> f64 {
    if let Value::Bool(b) = value {
        return if *b { 1.0 } else { 0.0 };
    }
    let text = string(value);
    let text = trim(&text);
    if text.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(digits) = text.to_ascii_lowercase().strip_prefix(prefix) {
            if digits.is_empty() {
                return f64::NAN;
            }
            return digits.chars().try_fold(0.0, |acc, c| {
                c.to_digit(radix).map(|digit| acc * f64::from(radix) + f64::from(digit))
            }).unwrap_or(f64::NAN);
        }
    }
    text.parse().unwrap_or(f64::NAN)
}

fn when_text(due: f64, clock: &impl TimerClock) -> String {
    let min = js_round((due - clock.now()) / 60_000.0);
    let at = clock.format_local(due);
    if min < 120.0 { format!("in {} minutes ({at})", min.max(1.0)) } else { format!("at {at}") }
}
