//! Inbox assignment and work-loop decisions.

pub use crate::tasks::schedule::LOOP_TICK_MS;

/// Local hour when the daily summary becomes due.
pub const SUMMARY_HOUR: f64 = 21.0;
/// Maximum length of an executor's line.
pub const LINE_TARGET: usize = 3;

use grep_matcher::Matcher;
use kesher_base::{date, js, json::Value};
use std::{fmt::Write, sync::LazyLock};

/// An inbox task's fields used in assignment.
pub struct AssignTask {
    pub title: String,
    pub goal: String,
    pub status: String,
    pub run_by: Option<String>,
}

/// A work-list item before it enters the inbox or a chat.
pub struct WorkItem {
    pub title: String,
    pub text: String,
}

/// Inbox, Drive, work-list and chat operations for an assignment.
/// `hand_to_chat` claims the task before invoking `open` once.
pub trait AssignDeps {
    fn task(&self, id: &str) -> Result<Option<AssignTask>, String>;
    fn drive_task_id(&self, _id: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn work_item(&self, _id: &str) -> Result<Option<WorkItem>, String> {
        Ok(None)
    }
    fn stop(&self, id: &str) -> Result<bool, String>;
    fn reassign(&self, id: &str, executor: Option<&str>, again: bool) -> Result<(), String>;
    fn add(&self, title: &str, goal: &str, executor: Option<&str>) -> Result<String, String>;
    fn chat(&self) -> Option<&dyn AssignChat> {
        None
    }
    fn hand_to_chat(
        &self,
        id: &str,
        who: &str,
        open: &mut dyn FnMut() -> Result<String, String>,
    ) -> Result<String, String>;
}

/// Opens a code chat for a helper or engine specialist.
pub trait AssignChat {
    fn open(&self, role: &str, title: &str, text: &str) -> Result<String, String>;
}

fn executor(to: &str) -> Option<(&'static str, &'static str)> {
    Some(match to {
        "claude" => ("opus", "Claude (Opus agent)"),
        "antigravity" => ("antigravity", "Antigravity"),
        "local" => ("local", "Local model (self-work)"),
        "gemini" => ("gemini", "Gemini (free, research)"),
        "opencode" => ("opencode", "OpenCode Go (flat plan)"),
        "ghostcli" => ("ghostcli", "GhostCLI (relay, trial)"),
        "gemini-code" => ("gemini-code", "Gemini code (free key)"),
        "claude-code" => ("claude", "Claude Code on the PC"),
        "codex" => ("codex", "Codex on the PC (ChatGPT, trial)"),
        _ => return None,
    })
}

/// JavaScript text can retain one half of a surrogate pair after slicing.
#[derive(Debug)]
pub struct JsText(Vec<u16>);

impl JsText {
    /// The string's UTF-16 code units.
    pub fn units(&self) -> &[u16] {
        &self.0
    }

    /// Write a JSON string, preserving any unmatched surrogate as a JSON escape.
    pub fn write_json(&self) -> String {
        if let Ok(text) = String::from_utf16(&self.0) {
            return Value::text(text).write();
        }
        let mut out = String::from("\"");
        let mut chunk = String::new();
        let flush = |out: &mut String, chunk: &mut String| {
            let quoted = Value::text(std::mem::take(chunk)).write();
            out.push_str(&quoted[1..quoted.len() - 1]);
        };
        for c in char::decode_utf16(self.0.iter().copied()) {
            match c {
                Ok(c) => chunk.push(c),
                Err(e) => {
                    flush(&mut out, &mut chunk);
                    write!(out, "\\u{:04x}", e.unpaired_surrogate()).expect("writing to a string");
                }
            }
        }
        flush(&mut out, &mut chunk);
        out.push('"');
        out
    }

    fn append(&mut self, text: &str) {
        self.0.extend(text.encode_utf16());
    }
}

impl<S: AsRef<str>> From<S> for JsText {
    fn from(text: S) -> Self {
        Self(text.as_ref().encode_utf16().collect())
    }
}

/// The assignment reply, including any required confirmation.
pub struct AssignResult {
    pub ok: bool,
    pub text: JsText,
    pub ask: Option<&'static str>,
}

impl AssignResult {
    /// Serialize using the field order of the TypeScript reply.
    pub fn write_json(&self) -> String {
        let mut out = format!(r#"{{"ok":{},"text":{}"#, self.ok, self.text.write_json());
        if let Some(ask) = self.ask {
            write!(out, r#","ask":{}"#, Value::text(ask).write()).expect("writing to a string");
        }
        out.push('}');
        out
    }
}

fn answer(ok: bool, text: impl Into<JsText>, ask: Option<&'static str>) -> AssignResult {
    AssignResult { ok, text: text.into(), ask }
}

fn assign(d: &impl AssignDeps, task_id: &str, to: &str, confirm: bool) -> Result<AssignResult, String> {
    let role = to.strip_prefix("helper:").filter(|role| !role.is_empty());
    let target = executor(to);
    let exec = target.map(|(id, _)| id);
    let name = || target.map(|(_, name)| name).ok_or_else(|| {
        "Cannot read properties of undefined (reading 'en')".to_owned()
    });
    let no_chat = || answer(false, "This PC cannot open a chat for it (no project for the task inbox).", None);
    if task_id.starts_with("w-") {
        let Some(item) = d.work_item(task_id)? else {
            return Ok(answer(false, "This PC does not have that work-list item.", None));
        };
        if let Some(role) = role {
            let Some(chat) = d.chat() else { return Ok(no_chat()) };
            let title = chat.open(role, &item.title, &item.text)?;
            return Ok(answer(true, format!("Sent to a new chat: {title}."), None));
        }
        if exec == Some("gemini") {
            return Ok(answer(false, "Free Gemini does only research tasks; add this one as research first.", None));
        }
        let id = d.add(&item.title, &item.text, exec)?;
        return Ok(answer(true, format!("Added to the task inbox for {} ({id}).", name()?), None));
    }

    let id = if d.task(task_id)?.is_some() {
        Some(task_id.to_owned())
    } else {
        d.drive_task_id(task_id)?
    };
    let missing = || answer(false, "This PC does not have that task.", None);
    let Some(id) = id.filter(|id| !id.is_empty()) else { return Ok(missing()) };
    let Some(task) = d.task(&id)? else { return Ok(missing()) };
    let running = matches!(task.status.as_str(), "running" | "needs-approval");
    let finished = matches!(task.status.as_str(), "done" | "partial");
    if exec.is_some() && exec == task.run_by.as_deref() && !running && !finished {
        return Ok(answer(true, format!("It is already with {}.", name()?), None));
    }
    if running && !confirm {
        return Ok(answer(false, "It is running now.", Some("running")));
    }
    if finished && !confirm {
        return Ok(answer(false, "It has finished.", Some("finished")));
    }
    if running && !d.stop(&id)? {
        return Ok(answer(false, "It could not be stopped.", None));
    }
    if let Some(role) = role {
        let Some(chat) = d.chat() else { return Ok(no_chat()) };
        let title = d.hand_to_chat(&id, &format!("a {role} agent"), &mut || {
            chat.open(role, &task.title, &task.goal)
        })?;
        return Ok(answer(true, format!("Sent to a new chat: {title}."), None));
    }
    d.reassign(&id, exec, finished || running)?;
    Ok(answer(true, format!("Given to {}.", name()?), None))
}

/// Assign an inbox task, Drive record or work-list item. A takeover requires confirmation.
pub fn assign_task(d: &impl AssignDeps, task_id: &str, to: &str, confirm: bool) -> AssignResult {
    assign(d, task_id, to, confirm).unwrap_or_else(|message| {
        let message = if message.is_empty() { "It did not work." } else { &message };
        answer(false, JsText(message.encode_utf16().take(300).collect()), None)
    })
}

/// Add the loop's focus to the standing research task. Only name files present in the project.
pub fn standing_loop_note(mut has: impl FnMut(&str) -> bool) -> String {
    let first: Vec<_> = ["docs/research/INDEX.md", "docs/WORK_LIST.md"]
        .into_iter()
        .filter(|path| has(path))
        .collect();
    let read = if first.is_empty() { String::new() } else { format!("Read {} first. ", first.join(" and ")) };
    let backlog = if has("docs/research/BACKLOG.md") { " (the format in docs/research/BACKLOG.md)" } else { "" };
    format!("\n\n## Loop focus\nThe work loop offered this because the research backlog is empty. {read}\
        Aim the new topics at, in this order: the co-developer (KesherAI working beside \u{52}\u{6f}\u{65}\u{65} in his tools), \
        one chat for all tools, and the game-engine tools (Unity, Unreal, Godot). \
        Write each new task into the report's \x60## Tasks\x60 section{backlog} so the loop can pick it up.")
}

const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * 60 * MINUTE;
const DATE_LIMIT: f64 = 8_640_000_000_000_000.0;

/// Local-time rules supplied by the host, in milliseconds east of UTC.
/// Resolve a wall-clock timestamp with JavaScript Date's convention: use the earlier
/// instant in an overlap and advance by the gap for a nonexistent local time.
pub trait LocalZone {
    fn offset_at(&self, utc_ms: i64) -> i64;
    fn resolve_local(&self, wall_ms: i64) -> i64;
}

fn wall_time(ms: f64, zone: &impl LocalZone) -> Option<i64> {
    if ms.abs() <= DATE_LIMIT {
        let ms = ms as i64;
        Some(ms + zone.offset_at(ms))
    } else {
        None
    }
}

fn civil_date(wall: i64) -> (i64, String) {
    // Shift negative dates by whole Gregorian cycles for the shared ISO formatter.
    let cycle = 146_097 * DAY;
    let cycles = wall.div_euclid(cycle).min(0);
    let iso = date::iso((wall - cycles * cycle) as f64);
    let (year, rest) = iso.split_once('-').expect("ISO date");
    let year = year.parse::<i64>().expect("ISO year") + 400 * cycles;
    (year, rest[..5].into())
}

const fn days_before_year(year: i64) -> i64 {
    let prev = year - 1;
    365 * prev + prev.div_euclid(4) - prev.div_euclid(100) + prev.div_euclid(400)
}

/// Local calendar date, with the same year formatting as JavaScript.
pub fn local_day(ms: f64, zone: &impl LocalZone) -> String {
    let Some(wall) = wall_time(ms, zone) else { return "NaN-NaN-NaN".into() };
    let (year, month_day) = civil_date(wall);
    format!("{year}-{month_day}")
}

/// The next local midnight, applying the time zone's rules at that midnight.
pub fn next_local_midnight(ms: f64, zone: &impl LocalZone) -> f64 {
    let Some(wall) = wall_time(ms, zone) else { return f64::NAN };
    let days = wall.div_euclid(DAY);
    let epoch = days_before_year(1970);
    let short_years = (days_before_year(0) - epoch)..(days_before_year(100) - epoch);
    let midnight = if short_years.contains(&days) {
        // Date(year, month, day) maps years 0–99 to 1900–1999.
        let (year, month_day) = civil_date(wall);
        let month: usize = month_day[..2].parse().expect("ISO month");
        let day: i64 = month_day[3..].parse().expect("ISO day");
        let month_start = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
        let year = year + 1900;
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        (days_before_year(year) - epoch
            + month_start[month - 1] + i64::from(leap && month > 2) + day) * DAY
    } else {
        (days + 1) * DAY
    };
    let utc = zone.resolve_local(midnight) as f64;
    if utc.abs() <= DATE_LIMIT { utc } else { f64::NAN }
}

/// Local clock time, HH:MM.
pub fn clock(ms: f64, zone: &impl LocalZone) -> String {
    let Some(wall) = wall_time(ms, zone) else { return "NaN:NaN".into() };
    let minutes = wall.rem_euclid(DAY) / MINUTE;
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

/// Inputs determining whether the work loop is allowed to run.
pub struct LoopInput<'a> {
    pub on: bool,
    pub inbox_on: bool,
    pub quota_until: Option<f64>,
    pub family_until: &'a Value,
    pub families: &'a [&'a str],
    pub cap_reached: bool,
    pub now: f64,
}

/// Work loop state and its pause reason.
#[derive(Clone, Copy)]
pub enum LoopState {
    Off,
    Running,
    Paused { until: f64, why: &'static str },
}

impl LoopState {
    /// Serialize in the same field order as the TypeScript result.
    pub fn to_json(self) -> Value {
        let fields = match self {
            Self::Off => vec![("state".into(), Value::text("off"))],
            Self::Running => vec![("state".into(), Value::text("running"))],
            Self::Paused { until, why } => vec![
                ("state".into(), Value::text("paused")),
                ("until".into(), Value::number(until)),
                ("why".into(), Value::text(why)),
            ],
        };
        Value::Obj(fields)
    }
}

/// Run when all applicable pauses are over. On a tie, keep the first reason.
pub fn loop_state(i: &LoopInput<'_>, zone: &impl LocalZone) -> LoopState {
    if !i.on || !i.inbox_on {
        return LoopState::Off;
    }
    let quota = i.quota_until.unwrap_or(0.0);
    let mut reasons = Vec::new();
    if quota > i.now {
        reasons.push((quota, "quota"));
    }
    let ends: Vec<_> = i.families.iter()
        .map(|f| i.family_until.get(f).and_then(Value::as_f64).unwrap_or(0.0))
        .collect();
    if !ends.is_empty() && ends.iter().all(|&until| until > i.now) {
        reasons.push((ends.into_iter().fold(f64::INFINITY, f64::min), "models"));
    }
    if i.cap_reached {
        reasons.push((next_local_midnight(i.now, zone), "cap"));
    }
    reasons.into_iter()
        .reduce(|a, b| if b.0 > a.0 { b } else { a })
        .map_or(LoopState::Running, |(until, why)| LoopState::Paused { until, why })
}

/// Inputs determining whether to offer the standing task.
pub struct StandingDueInput<'a> {
    pub running: bool,
    pub backlog_empty: bool,
    pub idle: bool,
    pub last_day: Option<&'a str>,
    pub now: f64,
}

/// The standing task is offered at most once per local day while idle and running.
pub fn standing_due(i: &StandingDueInput<'_>, zone: &impl LocalZone) -> bool {
    i.running && i.backlog_empty && i.idle && i.last_day != Some(&local_day(i.now, zone))
}

/// The daily summary can be sent from the selected local hour, once per local day.
pub fn summary_due(now: f64, last_day: Option<&str>, hour: Option<f64>, zone: &impl LocalZone) -> bool {
    wall_time(now, zone).is_some_and(|wall| {
        (wall.rem_euclid(DAY) / (60 * MINUTE)) as f64 >= hour.unwrap_or(SUMMARY_HOUR)
            && last_day != Some(&local_day(now, zone))
    })
}

/// UI language explicitly chosen by the user. Automatic mode follows the source text.
#[derive(Clone, Copy, Default)]
pub enum Language {
    #[default]
    Automatic,
    Hebrew,
    English,
}

impl Language {
    fn bi(self, he: &str, en: &str) -> String {
        match self {
            Self::Hebrew => he.into(),
            Self::English => en.into(),
            Self::Automatic => format!("{he} / {en}"),
        }
    }

    fn english_text<'a>(self, he: &'a str, en: &'a str) -> &'a str {
        if matches!(self, Self::Hebrew) { he } else { en }
    }
}

fn cut(s: &str, limit: usize) -> JsText {
    if js::len(s) > limit {
        let mut units: Vec<_> = s.encode_utf16().take(limit - 1).collect();
        while units.last().and_then(|&unit| char::from_u32(u32::from(unit))).is_some_and(js::js_space) {
            units.pop();
        }
        units.push('…' as u16);
        JsText(units)
    } else {
        s.into()
    }
}

fn text<'a>(value: &'a Value, field: &str) -> Option<&'a str> {
    value.get(field).and_then(Value::as_str)
}

fn ended_at(task: &Value) -> f64 {
    task.get("endedAt").and_then(Value::as_f64).unwrap_or(0.0)
}

fn done(task: &Value) -> bool {
    matches!(text(task, "status"), Some("done" | "partial"))
}

fn truthy(value: &Value, field: &str) -> bool {
    value.get(field).is_some_and(kesher_base::json::as_javascript)
}

/// The daily summary's task snapshot, queue, time range and optional savings.
pub struct SummaryInput<'a> {
    pub tasks: &'a [Value],
    pub next: &'a [&'a str],
    pub since: f64,
    pub state: LoopState,
    pub savings: &'a [Value],
}

/// The daily push title and body.
pub struct DailySummary {
    pub title: String,
    pub body: JsText,
}

impl DailySummary {
    /// Serialize using the field order of the TypeScript summary.
    pub fn write_json(&self) -> String {
        format!(r#"{{"title":{},"body":{}}}"#, Value::text(&self.title).write(), self.body.write_json())
    }
}

/// Build the daily push title and body, including savings and the first three queued titles.
pub fn daily_summary(i: &SummaryInput<'_>, lang: Language, zone: &impl LocalZone) -> DailySummary {
    let ended = || i.tasks.iter().filter(|t| ended_at(t) >= i.since);
    let done_count = ended().filter(|t| done(t)).count();
    let failed = ended().filter(|t| text(t, "status") == Some("failed")).count();
    let review = i.tasks.iter().filter(|t| {
        truthy(t, "pushed") && !truthy(t, "merged") && ended_at(t) >= i.since - (6 * DAY) as f64 && done(t)
    }).count();
    let (paused, paused_he) = match i.state {
        LoopState::Paused { until, .. } if until != 0.0 && !until.is_nan() => {
            let at = clock(until, zone);
            (format!(" · paused until {at}"), format!(" · מושהית עד {at}"))
        }
        _ => (String::new(), String::new()),
    };
    let title = if matches!(lang, Language::English) {
        format!("📋 Daily summary: {done_count} done · {failed} failed · {review} branches to review{paused}")
    } else {
        format!("📋 סיכום יומי: {done_count} הושלמו · {failed} נכשלו · {review} ענפים לבדיקה{paused_he}")
    };
    let counts = if matches!(lang, Language::Hebrew) {
        format!("היום: {done_count} הושלמו, {failed} נכשלו, {review} ענפים לבדיקה{paused_he}.")
    } else {
        format!("Today: {done_count} done, {failed} failed, {review} branches to review{paused}.")
    };
    let mut body = JsText::from(counts);
    body.append("\n");
    if i.next.is_empty() {
        body.append(&lang.bi("אין עוד משימות בתור.", "Nothing in line."));
    } else {
        body.append(&lang.bi("הבא בתור", "Next"));
        for (index, title) in i.next.iter().take(3).enumerate() {
            body.append(if index == 0 { ": " } else { " · " });
            body.0.extend(cut(title, 60).0);
        }
    }
    for savings in savings_lines(i.savings, lang) {
        body.append("\n");
        body.0.extend(savings.0);
    }
    DailySummary { title, body }
}

// JavaScript /\s+/g: use its exact whitespace set and replace all matches.
static SPACE_RUN: LazyLock<grep_regex::RegexMatcher> = LazyLock::new(|| {
    js::pattern(r"[\x09-\x0D\x20\x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]+", false)
});

fn reason_line(why: &str) -> JsText {
    let mut out = String::with_capacity(why.len());
    let mut at = 0;
    SPACE_RUN.find_iter(why.as_bytes(), |m| {
        out.push_str(&why[at..m.start()]);
        out.push(' ');
        at = m.end();
        true
    }).expect("matching a fixed whitespace pattern");
    out.push_str(&why[at..]);
    cut(js::trim(&out), 100)
}

/// Count suggestions, total the estimated savings and include the first highest-saving reason.
pub fn savings_lines(list: &[Value], lang: Language) -> Vec<JsText> {
    let Some(first) = list.first() else { return Vec::new() };
    let saved = |s: &Value| s.get("numbers").and_then(|n| n.get("saved")).and_then(Value::as_f64).unwrap_or(0.0).max(0.0);
    let mut top = first;
    let mut total = 0.0;
    for suggestion in list {
        let amount = saved(suggestion);
        total += amount;
        if amount > saved(top) {
            top = suggestion;
        }
    }
    let reason = reason_line(text(top, "why").unwrap_or(""));
    let about = if total == f64::INFINITY {
        " (~Infinity requests)".into()
    } else if total > 0.0 {
        format!(" (~{} requests)", Value::number(total).write())
    } else {
        String::new()
    };
    let noun = if list.len() == 1 { lang.english_text("הצעה", "suggestion") } else { lang.english_text("הצעות", "suggestions") };
    let mut line = JsText::from(format!("💡 {}: {} {noun}{about}", lang.bi("חיסכון", "Savings"), list.len()));
    if !reason.0.is_empty() {
        line.append(": ");
        line.0.extend(reason.0);
    }
    vec![line]
}
