//! What starts when (WORK_PARTS TR2, K98, K104): the run slots, the lines, the day caps, the night window, the quota
//! pauses, the retries and the timers, as packages/core's inbox-runner.ts (`run`, `queueAdd`, `pump*`, `slotFreed`,
//! `makeAsk`, `askNext`, `cannotRun`, `claudeBlocked`, `codexBlocked`, `failoverPass`, `moveForQuota`, `retryLater`,
//! `serverDropped`), claude-pull.ts, quota-release.ts and agy-start.ts have them: change both together.
//! `tests/task_schedule.rs` replays the TR0 recordings. The stage-one executors only (Antigravity, Claude Code, Codex,
//! and the local model's line); stage two's pumps stay in the app.
//!
//! Nothing here starts a program, makes a work folder or sends a notice: a call changes the queue ([`State`], inside
//! [`super::queue_file::QueueFile::transact`]) and leaves [`Action`]s for the engine. The clock and everything the PC
//! says come in [`Facts`]. [`Scheduler`] is memory only: after a restart it is empty, so nothing starts without a tap
//! or the start-without-a-tap rule.

use std::collections::{BTreeSet, HashMap, HashSet};

use super::api::{FreedInput, FreedNote, QueueExecutor, QueueInput, QueueStep, TaskLines};
use super::failover;
use super::gate::{self, RunAsk, RunDecision, UnattendedChecks};
use super::outcome;
use super::queue::{freed_slot_note, queue_step, Lines, QUEUE_EXECUTORS};
use super::sensitivity;
use super::state::{self, at, number, put_flag, put_number, put_text, set, text, unset, Day, Members, Queued, Refusal, RunFollow, State};
use crate::json::Value;
use crate::line_order::{line_order, LineTask, CATEGORIES};

/// A run that ended sooner than this and did not succeed makes the next remote start wait.
pub const AGY_SHORT_RUN_MS: f64 = 3.0 * 60_000.0;
/// Claude Code takes another queue's task only after it waited this long.
pub const CLAUDE_PULL_AFTER_MS: f64 = 10.0 * 60_000.0;
/// A Codex task held back for a moment tries again after this.
pub const CODEX_HELD_MS: f64 = 10.0 * 60_000.0;
/// The waits after a server cut, in minutes.
pub const TRANSIENT_BACKOFF_MIN: [f64; 3] = [2.0, 5.0, 15.0];
/// Server cuts in a row before the task moves to another executor.
pub const SERVER_DROPS_BEFORE_MOVE: f64 = 3.0;
/// How often a failed task goes back by itself.
pub const AUTO_RETRIES: f64 = 2.0;
/// How often the lines are looked at while one has a task.
pub const LINE_TICK_MS: f64 = 15_000.0;
/// The work loop's look.
pub const LOOP_TICK_MS: f64 = 5.0 * 60_000.0;
/// The free-space look (it runs also while the inbox is off).
pub const SPACE_TICK_MS: f64 = 5.0 * 60_000.0;

/// Run refused: another task is running.
pub const BUSY_RUN_TEXT: &str = "משימה רצה, אין להריץ עד שתסתיים";
const HELD_FIRST: &str = "The task is held: release it first. / המשימה מוחזקת: צריך קודם לשחרר אותה.";
pub(super) const DRIVE_NOTE: &str = "Waiting: the project's drive is not connected. / ממתין: הכונן של הפרויקט לא מחובר.";
const DRAIN_NOTE: &str = "An update waits: new tasks start after it. / העדכון ממתין: משימות חדשות יתחילו אחריו.";
/// The note of a task that waits for the night window.
pub const WINDOW_NOTE: &str = "Waiting for the night window. / ממתין לחלון הלילה.";
const OPUS_WAIT_NOTE: &str = "Waiting for Claude: Claude's own agent takes it (it never runs by itself here).";
const NO_SEARCH_START: &str = "Web search returned nothing";

pub(crate) fn executor_name(run_by: &str) -> &str {
    match run_by {
        "antigravity" => "Antigravity",
        "local" => "Local model",
        "opus" => "Claude Opus",
        "gemini" => "Gemini",
        "opencode" => "OpenCode Go",
        "ghostcli" => "GhostCLI",
        "gemini-code" => "Gemini code",
        "gemini-chat" => "Gemini chat",
        "claude" => "Claude Code",
        "codex" => "Codex",
        other => other,
    }
}

pub(super) fn iso(ms: f64) -> String {
    kesher_base::date::iso(ms)
}

pub(crate) fn hhmm_utc(ms: f64) -> String {
    format!("{} UTC", iso(ms).get(11..16).unwrap_or_default())
}

fn runnable(status: &str) -> bool {
    matches!(status, "waiting" | "failed" | "partial" | "deferred-quota")
}

fn object_member<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    v.and_then(|v| v.get(key))
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn yes(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

fn strings(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The settings and what the PC says.

/// The stored value of a daily threshold that was turned off (shared daily-limit.ts). Far above any day's count, so the
/// `used >= cap` checks need nothing of their own.
pub const NO_DAILY_LIMIT: f64 = 1_000_000_000.0;

/// Codex's daily cap as saved: "no limit" is kept, any other number is held in range.
fn daily_cap(v: f64) -> f64 {
    if v == NO_DAILY_LIMIT {
        v
    } else {
        v.round().clamp(0.0, 2000.0)
    }
}

/// The app's inbox settings, as far as the scheduler reads them.
#[derive(Debug, Clone)]
pub struct Settings {
    /// The inbox is on.
    pub enabled: bool,
    /// The inbox is paused.
    pub paused: bool,
    /// A project is set.
    pub repo: bool,
    /// The work loop is on.
    pub loop_on: bool,
    /// Minutes between fetches.
    pub fetch_minutes: f64,
    /// Antigravity's tasks a day.
    pub daily_cap: f64,
    /// "Ask before the next task", Antigravity.
    pub ask_antigravity: bool,
    /// "Ask before the next task", the local model.
    pub ask_local: bool,
    /// Seconds after a quick failure; 0 is off.
    pub restart_gap_sec: f64,
    /// The night window's setting, as stored.
    pub autonomous_hours: Option<Value>,
    /// The quota failover is on.
    pub failover: bool,
    /// The failover asks the owner first.
    pub failover_ask_first: bool,
    /// Claude Code.
    pub claude: ClaudeSettings,
    /// Codex.
    pub codex: CodexSettings,
}

/// Claude Code's settings.
#[derive(Debug, Clone)]
pub struct ClaudeSettings {
    /// On.
    pub enabled: bool,
    /// Each task waits for a Run.
    pub ask_run: bool,
    /// It takes other queues' unstarted tasks.
    pub pull_unstarted: bool,
    /// Stops at this percent of the 5-hour window.
    pub five_hour_max: f64,
    /// Stops at this percent of the week.
    pub week_max: f64,
}

/// Codex's settings.
#[derive(Debug, Clone)]
pub struct CodexSettings {
    /// On.
    pub enabled: bool,
    /// Tasks a day.
    pub daily_cap: f64,
    /// Tasks at once.
    pub parallel: usize,
    /// It takes large tasks.
    pub take_heavy: bool,
    /// It takes other queues' tasks when it has none.
    pub pull: bool,
}

impl Settings {
    /// The settings as the app sends them; an unset one has the app's default. `repo` is the project's path.
    pub fn from_value(v: &Value) -> Settings {
        let on = |v: Option<&Value>, default: bool| match v {
            Some(Value::Bool(b)) => *b,
            _ => default,
        };
        let n = |v: Option<&Value>, default: f64| v.and_then(Value::as_f64).unwrap_or(default);
        let ask = v.get("askBeforeNext");
        let failover = v.get("failover");
        let c = v.get("claude");
        let x = v.get("codex");
        Settings {
            enabled: on(v.get("enabled"), false),
            paused: on(v.get("paused"), false),
            repo: !word(v, "repo").is_empty(),
            loop_on: on(v.get("loop"), true),
            fetch_minutes: n(v.get("fetchMinutes"), 5.0),
            daily_cap: n(v.get("dailyCap"), 10.0),
            ask_antigravity: on(object_member(ask, "antigravity"), true),
            ask_local: on(object_member(ask, "local"), false),
            restart_gap_sec: n(v.get("agyRestartGapSec"), 90.0),
            autonomous_hours: v.get("autonomousHours").cloned(),
            failover: on(object_member(failover, "enabled"), true),
            failover_ask_first: on(object_member(failover, "askFirst"), true),
            claude: ClaudeSettings {
                enabled: on(object_member(c, "enabled"), true),
                ask_run: on(object_member(c, "askRun"), true),
                pull_unstarted: on(object_member(c, "pullUnstarted"), true),
                five_hour_max: n(object_member(c, "fiveHourMax"), 80.0),
                week_max: n(object_member(c, "weekMax"), 85.0),
            },
            codex: CodexSettings {
                enabled: on(object_member(x, "enabled"), false),
                daily_cap: daily_cap(n(object_member(x, "dailyCap"), 500.0)),
                parallel: n(object_member(x, "parallel"), 3.0).round().clamp(1.0, 8.0) as usize,
                take_heavy: on(object_member(x, "takeHeavy"), false),
                pull: on(object_member(x, "pull"), true),
            },
        }
    }
}

/// An install and sign-in check of a command-line agent.
#[derive(Debug, Clone, Default)]
pub struct Check {
    /// The program is there.
    pub installed: bool,
    /// Signed in, when the check could tell.
    pub logged_in: Option<bool>,
    /// The kind of account (`api-key`, `none`, `unknown`, `subscription`, ...).
    pub account: String,
}

/// One usage window of Claude's quota file.
#[derive(Debug, Clone, Copy)]
pub struct Window {
    /// Percent used.
    pub used: f64,
    /// When it resets, ms.
    pub resets_at: f64,
}

/// What the PC says now. The default is a free PC whose agents are not there.
#[derive(Debug, Clone, Default)]
pub struct Facts {
    /// The time, ms since 1970.
    pub now: f64,
    /// The PC's clock minus UTC, in minutes.
    pub utc_offset_min: i32,
    /// Antigravity may start clean tasks without a tap.
    pub agy_by_itself: bool,
    /// `agy` programs running now, chats included.
    pub agy_running: usize,
    /// An update waits.
    pub draining: bool,
    /// The heavy job that holds the PC.
    pub heavy: Option<String>,
    /// The project's drive is not connected.
    pub drive_gone: bool,
    /// Why nothing starts for lack of room.
    pub low_space: Option<String>,
    /// Self-work is down.
    pub self_work_down: bool,
    /// Claude Code's check; `None`: this PC has no support for it.
    pub claude: Option<Option<Check>>,
    /// Claude's 5-hour and weekly windows.
    pub claude_quota: (Option<Window>, Option<Window>),
    /// Codex's check; `None`: this PC has no support for it.
    pub codex: Option<Option<Check>>,
    /// How long a Run ask waits, ms; `None`: [`gate::APPROVAL_MS`].
    pub approval_ms: Option<u64>,
    /// The dispatcher's rank of each task, when it is on.
    pub ranks: HashMap<String, f64>,
    /// The user's name and home folder, which the privacy scan looks for.
    pub username: Option<String>,
    /// See `username`.
    pub home: Option<String>,
}

// ---------------------------------------------------------------------------------------------------------------------
// The night window (packages/shared's autonomous-hours.ts and schedule.ts).

fn minutes_of_day(s: &str) -> Option<u32> {
    let b = s.as_bytes();
    if b.len() != 5 || b[2] != b':' || ![0, 1, 3, 4].iter().all(|&i| b[i].is_ascii_digit()) {
        return None;
    }
    let (h, m) = (s[0..2].parse::<u32>().ok()?, s[3..5].parse::<u32>().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

/// Whether the schedule (either stored shape) covers this moment of the PC's clock; off or absent: always.
pub fn in_window(schedule: Option<&Value>, now: f64, utc_offset_min: i32) -> bool {
    let Some(s @ Value::Obj(_)) = schedule else { return true };
    if !yes(s, "enabled") {
        return true;
    }
    let local = (now / 60_000.0).floor() as i64 + i64::from(utc_offset_min);
    // 1.1.1970 was a Thursday (4, Sunday is 0).
    let today = (local.div_euclid(1440) + 4).rem_euclid(7) as u32;
    let minute = local.rem_euclid(1440) as u32;
    let covers = |from: u32, to: u32, days: &dyn Fn(u32) -> bool| {
        if from == to {
            days(today)
        } else if from < to {
            days(today) && minute >= from && minute < to
        } else {
            (days(today) && minute >= from) || (days((today + 6) % 7) && minute < to)
        }
    };
    let Some(Value::Arr(rows)) = s.get("rows") else {
        let time = |key: &str, default: u32| minutes_of_day(word(s, key)).unwrap_or(default);
        return covers(time("from", 23 * 60), time("to", 8 * 60), &|_| true);
    };
    rows.iter().take(20).any(|r| {
        let Some(Value::Arr(days)) = r.get("days") else { return false };
        let days: Vec<f64> = days.iter().filter_map(Value::as_f64).collect();
        let (Some(from), Some(to)) = (minutes_of_day(word(r, "from")), minutes_of_day(word(r, "to"))) else { return false };
        !matches!(r.get("enabled"), Some(Value::Bool(false))) && covers(from, to, &|d| days.contains(&f64::from(d)))
    })
}

// ---------------------------------------------------------------------------------------------------------------------
// What the engine is left to do.

/// How a run was approved.
#[derive(Debug, Clone, PartialEq)]
pub enum How {
    /// A press of Run; `true` only from this computer itself.
    Here(bool),
    /// An answer to an ask, the line's start or the automatic one.
    By {
        /// The device that answered, `queue` or `auto`.
        who: String,
        /// Started with no tap.
        by_itself: bool,
    },
}

/// A thing for the engine to do, in the order given.
#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    /// Start this task's agent. It holds its slot and reads `running`; call [`Scheduler::began`] once its work folder
    /// is there, or [`Scheduler::not_started`], and [`Scheduler::ended`] when its run is over.
    Start {
        /// The task.
        id: String,
        /// Its executor.
        run_by: String,
        /// Sent no "started" notice (the line's own start).
        quiet: bool,
    },
    /// A fresh Run ask was saved on the task: show it (with no notice of its own when `quiet`).
    Ask {
        /// The task.
        id: String,
        /// The freed-slot note tells it.
        quiet: bool,
    },
    /// Hand this local task to the board; then [`Scheduler::handed_to_local`].
    HandToLocal {
        /// The task.
        id: String,
    },
    /// The one note of a freed Antigravity slot.
    Freed {
        /// Its words.
        note: FreedNote,
        /// The task that ended.
        ended: String,
        /// The task whose ask the note carries.
        ask: Option<String>,
    },
    /// The task changed executor: move its board item and, for `to` in stage two, wake the app's pump.
    Moved {
        /// The task.
        id: String,
        /// Where it was.
        from: String,
        /// Where it is.
        to: String,
    },
    /// Stop this running task (the night window closed); it goes back to waiting with [`WINDOW_NOTE`].
    Stop {
        /// The task.
        id: String,
    },
    /// A hand-picked task waits on an executor with no quota: ask the owner to move it.
    AskMove {
        /// The task.
        id: String,
        /// Where it is.
        from: String,
        /// Where there is room.
        to: String,
    },
    /// Codex has a free lane and a task it may not take yet: run the quota failover.
    Failover,
}

/// What each executor can do now, with the words the notes use.
#[derive(Debug, Clone, Default)]
pub struct Rooms {
    /// The failover's view of each.
    pub rooms: HashMap<String, failover::Room>,
    /// Why one cannot take a task.
    pub reasons: HashMap<String, String>,
    /// What one has left, in words (`3 of 10 left today`).
    pub left: HashMap<String, String>,
    /// One as a task that is already on it sees it (open unless its quota is out); empty: as for any task.
    pub own: HashMap<String, failover::Room>,
}

impl Rooms {
    /// What `executor` is for a task that is now on `run_by`.
    pub fn of(&self, run_by: &str, executor: &str) -> Option<&failover::Room> {
        let own = if executor == run_by { self.own.get(executor) } else { None };
        own.or_else(|| self.rooms.get(executor))
    }

    fn why(&self, from: &str, to: &str) -> String {
        let reason = self.reasons.get(from).map_or("has no quota", String::as_str);
        let has = self.left.get(to).filter(|l| !l.is_empty()).map_or_else(|| "has quota".to_string(), |l| format!("has {l}"));
        format!("{} {reason}, {} {has}", executor_name(from), executor_name(to))
    }
}

/// Where a task moves for quota, and what its note says.
#[derive(Debug, Clone, Copy)]
pub struct Move<'a> {
    /// The new executor.
    pub to: &'a str,
    /// When the old one is back, ms.
    pub back: Option<f64>,
    /// Why, when a plain quota move does not say it.
    pub why: Option<&'a str>,
    /// A stale-Run move: the hours it waited (no quota is involved).
    pub stale: Option<f64>,
}

/// How the last Antigravity run ended.
#[derive(Debug, Clone)]
pub struct RunEnd {
    /// When it began, ms.
    pub started_at: f64,
    /// When it ended, ms.
    pub ended_at: f64,
    /// The task's status then.
    pub status: String,
}

/// How long, in ms, a start that is not a press on the PC still waits after that run.
pub fn restart_wait(last: Option<&RunEnd>, now: f64, gap_sec: f64) -> f64 {
    match last {
        Some(l) if gap_sec > 0.0 && l.status != "done" && l.ended_at - l.started_at < AGY_SHORT_RUN_MS => (l.ended_at + gap_sec * 1000.0 - now).max(0.0),
        _ => 0.0,
    }
}

/// What a run has once its work folder is made.
#[derive(Debug, Clone, Default)]
pub struct Began {
    /// The branch it works on.
    pub branch: String,
    /// The commit it starts from.
    pub base_sha: String,
    /// The model shown on the row (Claude Code and Codex).
    pub model_used: Option<String>,
    /// The branch of a partial attempt it continues from.
    pub resume: Option<String>,
}

#[derive(Debug, Clone)]
struct Slot {
    id: String,
    quiet: bool,
    started_at: f64,
    /// The status and note before the claim.
    before: (String, Option<String>),
}

// ---------------------------------------------------------------------------------------------------------------------
// The task as the privacy rules see it.

pub(crate) fn sensitivity_task(t: &Value) -> sensitivity::Task {
    let owned = |key: &str| word(t, key).to_string();
    sensitivity::Task {
        kind: owned("kind"),
        risk: owned("risk"),
        allowed_paths: strings(t.get("allowedPaths")),
        title: owned("title"),
        goal: owned("goal"),
        read_first: owned("readFirst"),
        acceptance: owned("acceptance"),
        out_of_scope: owned("outOfScope"),
        size: owned("size"),
        max_files: num(t, "maxFiles"),
        sensitivity: t.get("sensitivity").and_then(|s| {
            let level = word(s, "level");
            let listed = matches!(s.get("reasons"), Some(Value::Arr(_)));
            (matches!(level, "sensitive" | "clean") && listed).then(|| sensitivity::Sensitivity { sensitive: level == "sensitive", reasons: strings(s.get("reasons")) })
        }),
    }
}

/// The privacy checks on a task (`failoverTask`): the scan reads the task's own texts, which its prompt is made of.
pub fn checks_of(t: &Value, facts: &Facts) -> UnattendedChecks {
    let task = sensitivity_task(t);
    let safe = sensitivity::safe_for_relay(&task);
    let sent = ["title", "goal", "readFirst", "acceptance", "outOfScope", "check"].map(|k| word(t, k)).join("\n");
    let clean = gate::text_is_clean(&sent, facts.username.as_deref(), facts.home.as_deref());
    let why = safe.as_ref().err().map(String::as_str).unwrap_or_default();
    let marked = task.sensitivity.as_ref().map_or_else(|| sensitivity::touches_security(&task), |s| s.sensitive);
    let sensitive = task.risk == "high" || why.contains("security") || why.contains("sensitive") || marked;
    UnattendedChecks { sensitive, relay_ok: safe.is_ok() && clean, train_ok: clean && !sensitive }
}

fn started_since_move(t: &Value) -> bool {
    let moved_at = t.get("movedFrom").and_then(|m| num(m, "at")).unwrap_or(0.0);
    num(t, "startedAt").is_some_and(|s| s >= moved_at)
}

fn left_executors(t: &Value) -> Vec<String> {
    let Some(m) = t.get("movedFrom") else { return Vec::new() };
    let mut left = vec![word(m, "from").to_string()];
    left.extend(strings(m.get("via")));
    left
}

/// The task as the failover sees it.
pub fn failover_task(t: &Value, facts: &Facts) -> failover::Task {
    let checks = checks_of(t, facts);
    failover::Task {
        kind: t.get("kind").and_then(Value::as_str).map(str::to_string),
        size: sensitivity::task_size(&sensitivity_task(t)),
        risk: word(t, "risk").to_string(),
        status: word(t, "status").to_string(),
        executor: word(t, "executor").to_string(),
        run_by: word(t, "runBy").to_string(),
        relay_ok: checks.relay_ok,
        train_ok: checks.train_ok,
        sensitive: checks.sensitive,
        only_this: yes(t, "onlyThis") || failover::pinned_model(t).is_some(),
        moves: if started_since_move(t) { 0 } else { num(t, "moves").unwrap_or(0.0) as u32 },
        left: left_executors(t),
    }
}

/// The category's rank and whether it is only a guess (none saved, none in the title).
fn category(t: &Value) -> (Option<String>, bool) {
    let own = Some(word(t, "category")).filter(|c| CATEGORIES.contains(c));
    let titled = crate::port::category_from_title(word(t, "title"));
    let manual = own.filter(|_| yes(t, "categoryManual"));
    (manual.or(titled).or(own).map(str::to_string), own.is_none() && titled.is_none())
}

fn category_rank(category: Option<&str>) -> usize {
    category.and_then(|c| CATEGORIES.iter().position(|x| *x == c)).unwrap_or(CATEGORIES.len())
}

/// `categoryRank(categoryOf(t))`: like [`category_rank_of`], with the keyword guess when nothing names a category.
pub fn dispatch_rank(t: &Value) -> usize {
    let guess = || super::task_file::classify_category(word(t, "title"), word(t, "source"), word(t, "goal")).to_string();
    category_rank(Some(&category(t).0.unwrap_or_else(guess)))
}

/// A task's category rank: the most important first.
pub(crate) fn category_rank_of(t: &Value) -> usize {
    category_rank(category(t).0.as_deref())
}

const UNSTARTED: [&str; 3] = ["waiting", "queued", "deferred-quota"];
const CLAUDE_PULL_FROM: [&str; 5] = ["antigravity", "opencode", "ghostcli", "gemini-code", "opus"];

fn ghostcli_failed(t: &Value) -> bool {
    if word(t, "runBy") == "ghostcli" && word(t, "status") == "failed" {
        return true;
    }
    let Some(m) = t.get("movedFrom") else { return false };
    word(m, "from") == "ghostcli" && UNSTARTED.contains(&word(t, "status")) && num(t, "startedAt").is_some_and(|s| s <= num(m, "at").unwrap_or(0.0))
}

/// Whether Claude Code may take this task from another queue (`claudeMayPull`), slots aside.
fn claude_may_pull(t: &Value, now: f64) -> bool {
    let status = word(t, "status");
    if matches!(status, "running" | "needs-approval") || !matches!(word(t, "kind"), "" | "code") || yes(t, "onlyThis") || failover::pinned_model(t).is_some() || !CLAUDE_PULL_FROM.contains(&word(t, "runBy")) {
        return false;
    }
    if ghostcli_failed(t) {
        return true;
    }
    let moved = t.get("movedFrom").and_then(|m| num(m, "at")).unwrap_or(0.0);
    let since = num(t, "addedAt").unwrap_or(0.0).max(moved).max(num(t, "endedAt").unwrap_or(0.0));
    UNSTARTED.contains(&status) && now - since >= CLAUDE_PULL_AFTER_MS
}

fn codex_may_pull(t: &Value, take_heavy: bool, now: f64) -> bool {
    let run_by = word(t, "runBy");
    if !sensitivity::CODEX_PULL_FROM.contains(&run_by) || !word(t, "model").is_empty() {
        return false;
    }
    let status = word(t, "status");
    let ready = status == "waiting" || (status == "queued" && run_by == "local") || (status == "deferred-quota" && num(t, "retryAt").unwrap_or(0.0) <= now);
    if !ready || word(t, "kind") == "research" || word(t, "risk") == "high" || (yes(t, "onlyThis") && word(t, "executor") != "codex") {
        return false;
    }
    if t.get("movedFrom").is_some_and(|m| word(m, "from") == "codex" || strings(m.get("via")).iter().any(|v| v == "codex")) {
        return false;
    }
    let task = sensitivity_task(t);
    !task.sensitivity.as_ref().is_some_and(|s| s.sensitive) && sensitivity::codex_may_take(&task, take_heavy).is_ok()
}

fn line_of(executor: QueueExecutor) -> usize {
    match executor {
        QueueExecutor::Antigravity => 0,
        QueueExecutor::Local => 1,
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The scheduler.

/// The engine's memory: the lines, who holds each slot and the waits. One per engine.
#[derive(Debug, Default)]
pub struct Scheduler {
    /// The Antigravity and local lines.
    pub lines: Lines,
    active: Option<Slot>,
    claude_run: Option<Slot>,
    codex_runs: HashMap<String, Slot>,
    /// Codex runs not yet in today's count.
    codex_uncounted: BTreeSet<String>,
    codex_serial_until: f64,
    /// Per line: the title of the task that ended, so the next one is "the next task".
    pending_done: [Option<String>; 2],
    /// One automatic start per task since the engine started.
    tried: HashSet<String>,
    /// Tasks the user started by hand: the night window does not hold them.
    by_hand: HashSet<String>,
    /// Stops by the user: not retried.
    user_stops: HashSet<String>,
    last_agy_end: Option<RunEnd>,
    actions: Vec<Action>,
    /// Tasks as they were between two changes of one press, which the app saves and shows.
    shown: Vec<Value>,
    /// The usage log's lines of what moved.
    noted: Vec<Noted>,
}

/// A usage log line's event, level, numbers and words.
pub type Line = (&'static str, &'static str, Vec<(&'static str, f64)>, String);

/// A line of the usage log about a task the scheduler moved, written once the queue file is.
#[derive(Debug, Clone, PartialEq)]
pub struct Noted {
    /// The task.
    pub id: String,
    /// The line's event, level, numbers and words; none for a move the app logs nothing about.
    pub line: Option<Line>,
    /// An executor took it from another's line before it started: its board item is that of an outside agent again.
    pub pulled: bool,
}

type Blocked = Option<Refusal>;

impl Scheduler {
    /// An empty scheduler, as after a restart.
    pub fn new() -> Scheduler {
        Scheduler::default()
    }

    /// Takes what there is to do.
    pub fn take_actions(&mut self) -> Vec<Action> {
        std::mem::take(&mut self.actions)
    }

    /// A task to be told to the app once the queue file is written.
    pub(crate) fn show(&mut self, task: Value) {
        self.shown.push(task);
    }

    /// The tasks to show as they were before a later change of the same press.
    pub fn take_shown(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.shown)
    }

    /// A line for the usage log, written once the queue file is.
    pub(crate) fn queue_log(&mut self, noted: Noted) {
        self.noted.push(noted);
    }

    /// The log's lines since the last call.
    pub fn take_noted(&mut self) -> Vec<Noted> {
        std::mem::take(&mut self.noted)
    }

    /// Whether this task holds a run slot.
    pub fn holds(&self, id: &str) -> bool {
        self.active.as_ref().is_some_and(|s| s.id == id) || self.claude_run.as_ref().is_some_and(|s| s.id == id) || self.codex_runs.contains_key(id)
    }

    /// The task's place in its line (1 is next).
    pub fn place(&self, id: &str) -> Option<usize> {
        self.lines.place(id)
    }

    // What holds a start back.

    fn window_closed(&self, run_by: &str, s: &Settings, f: &Facts) -> bool {
        // Only work computed on this PC waits for the night.
        run_by == "local" && !in_window(s.autonomous_hours.as_ref(), f.now, f.utc_offset_min)
    }

    fn inbox_off(s: &Settings) -> Blocked {
        if !s.enabled {
            return Some(Refusal::new(409, "The inbox is off (Settings > Task inbox)."));
        }
        s.paused.then(|| Refusal::new(409, "The inbox is paused."))
    }

    /// Why a task cannot run now (`cannotRun`). `ignore_active`: for a press that will wait in the line; `via_queue`:
    /// it comes from a line.
    pub fn cannot_run(&self, st: &mut State, id: &str, s: &Settings, f: &Facts, ignore_active: bool, via_queue: bool) -> Option<Refusal> {
        if let Some(no) = Self::inbox_off(s) {
            return Some(no);
        }
        let Some(t) = st.task(id) else { return Some(Refusal::new(404, "No such task.")) };
        let (run_by, status) = (word(t, "runBy").to_string(), word(t, "status").to_string());
        let not_now = || Some(Refusal::new(409, "This task cannot be run now."));
        if via_queue && run_by == "local" {
            return if runnable(&status) { None } else { not_now() };
        }
        if run_by == "claude" {
            return if runnable(&status) { self.claude_blocked(st, s, f, false) } else { not_now() };
        }
        if run_by != "antigravity" {
            let why = match run_by.as_str() {
                "local" => "Self-work runs this task from the board.".to_string(),
                "gemini" => "This research runs by itself with the free Gemini key.".to_string(),
                "opencode" | "ghostcli" | "gemini-code" | "codex" => format!("{} starts this task by itself, in its own line; use \"Add to queue\" to move it up.", executor_name(&run_by)),
                _ => "Claude runs this task.".to_string(),
            };
            return Some(Refusal::new(409, &why));
        }
        if self.active.is_some() && !ignore_active {
            return Some(Refusal::new(409, BUSY_RUN_TEXT));
        }
        if !runnable(&status) {
            return not_now();
        }
        if let Some(until) = st.member("quota").and_then(|q| num(q, "until")).filter(|u| *u > f.now) {
            return Some(Refusal::new(429, &format!("Antigravity's quota ran out; it can run again at {}.", iso(until))));
        }
        (st.used(Day::Today, f.now) >= s.daily_cap).then(|| Refusal::new(429, &format!("Today's limit of {} Antigravity tasks is reached (Settings > Task inbox).", s.daily_cap)))
    }

    /// Why Claude Code cannot start a task now (`claudeBlocked`).
    pub fn claude_blocked(&self, st: &mut State, s: &Settings, f: &Facts, ignore_run: bool) -> Option<Refusal> {
        let no = |code: u16, why: &str| Some(Refusal::new(code, why));
        let Some(check) = &f.claude else { return no(409, "Claude Code is not available in this KesherAI.") };
        if let Some(off) = Self::inbox_off(s) {
            return Some(off);
        }
        if !s.claude.enabled {
            return no(409, "Claude Code is off (Settings › Task inbox › Claude Code).");
        }
        if let Some(c) = check {
            if !c.installed {
                return no(409, "Claude Code is not installed on this PC (Settings › Connections › Claude Code).");
            }
            if c.account == "api-key" {
                return no(409, "Claude Code is signed in with an API key. KesherAI runs it only with your Claude subscription: run claude, then /login with your Claude account.");
            }
            if c.logged_in == Some(false) {
                return no(409, "Claude Code is not signed in: run claude once and sign in with your Claude account.");
            }
        }
        if let Some(until) = self.day_until(st, Day::Claude, f.now) {
            return no(429, &format!("Claude's usage limit was reached; it can run again at {}.", iso(until)));
        }
        let over = |w: Option<Window>, max: f64| w.filter(|w| w.resets_at > f.now && w.used >= max);
        let (five, week) = f.claude_quota;
        let full = over(week, s.claude.week_max).map(|w| (w, "weekly", s.claude.week_max)).or_else(|| over(five, s.claude.five_hour_max).map(|w| (w, "5-hour", s.claude.five_hour_max)));
        if let Some((w, name, max)) = full {
            return no(429, &format!("Claude's {name} usage is at {}% (KesherAI stops at {max}%): no new task until {}.", w.used.round(), iso(w.resets_at)));
        }
        (self.claude_run.is_some() && !ignore_run).then(|| Refusal::new(409, "Claude Code is running another task; one at a time."))
    }

    /// A day counter's `until`, when it is ahead.
    fn day_until(&self, st: &mut State, which: Day, now: f64) -> Option<f64> {
        // Starting the day keeps `until`.
        st.used(which, now);
        let key = if which == Day::Claude { "claude" } else { "codex" };
        st.member(key).and_then(|d| num(d, "until")).filter(|u| *u > now)
    }

    /// When a `429` of [`Scheduler::claude_blocked`] ends (`until` of `claudeBlocked`).
    pub fn claude_block_end(&self, st: &mut State, s: &Settings, f: &Facts) -> Option<f64> {
        if let Some(until) = self.day_until(st, Day::Claude, f.now) {
            return Some(until);
        }
        let over = |w: Option<Window>, max: f64| w.filter(|w| w.resets_at > f.now && w.used >= max);
        let (five, week) = f.claude_quota;
        over(week, s.claude.week_max).or_else(|| over(five, s.claude.five_hour_max)).map(|w| w.resets_at)
    }

    /// When a `429` of [`Scheduler::codex_blocked`] ends: the remembered limit, else the next UTC day of the daily cap.
    pub fn codex_block_end(&self, st: &mut State, f: &Facts) -> f64 {
        let remembered = st.member("limits").and_then(|l| l.get("codex")).and_then(|l| num(l, "until")).filter(|u| *u > f.now);
        let midnight = (f.now / 86_400_000.0).floor() * 86_400_000.0 + 86_400_000.0;
        self.day_until(st, Day::Codex, f.now).into_iter().chain(remembered).reduce(f64::max).unwrap_or(midnight)
    }

    fn codex_lanes(&self, s: &Settings, now: f64) -> usize {
        if self.codex_serial_until > now {
            1
        } else {
            s.codex.parallel
        }
    }

    /// Why Codex cannot start a task now (`codexBlocked`).
    pub fn codex_blocked(&self, st: &mut State, s: &Settings, f: &Facts) -> Option<Refusal> {
        let no = |code: u16, why: &str| Some(Refusal::new(code, why));
        let Some(check) = &f.codex else { return no(409, "Codex is not available in this KesherAI.") };
        if let Some(off) = Self::inbox_off(s) {
            return Some(off);
        }
        if !s.codex.enabled {
            return no(409, "Codex is off (Settings › Task inbox › Codex).");
        }
        if let Some(c) = check {
            if !c.installed {
                return no(409, "Codex is not installed on this PC (npm i -g @openai/codex).");
            }
            if c.logged_in == Some(false) || c.account == "none" {
                return no(409, "Codex is not signed in: run codex login and sign in with ChatGPT.");
            }
            if c.account == "api-key" {
                return no(409, "Codex is signed in with an API key; sign in with ChatGPT (codex logout, then codex login).");
            }
            if c.account == "unknown" {
                return no(409, "Codex's sign-in method is not clear (codex login status); sign in with ChatGPT.");
            }
        }
        let remembered = st.member("limits").and_then(|l| l.get("codex")).and_then(|l| num(l, "until")).filter(|u| *u > f.now);
        if let Some(until) = self.day_until(st, Day::Codex, f.now).into_iter().chain(remembered).reduce(f64::max) {
            return no(429, &format!("Codex's usage limit was reached; it can run again at {}.", iso(until)));
        }
        if st.used(Day::Codex, f.now) + self.codex_uncounted.len() as f64 >= s.codex.daily_cap {
            return no(429, &format!("Today's limit of {} Codex tasks is reached (Settings › Task inbox › Codex).", s.codex.daily_cap));
        }
        let running = self.codex_runs.len();
        (running >= self.codex_lanes(s, f.now)).then(|| Refusal::new(409, &format!("Codex is already running {running} task(s), the most for now (Settings › Task inbox › Codex).")))
    }

    fn may_start_unattended(&self, t: &Value, f: &Facts) -> bool {
        f.agy_by_itself && !yes(t, "unqueued") && (t.get("startedAt").is_none() || yes(t, "retryByItself")) && !self.tried.contains(word(t, "id")) && gate::may_run_unattended(t, checks_of(t, f))
    }

    /// Whether this task starts without a Run tap (`startsByItself`).
    pub fn starts_by_itself(&self, st: &State, id: &str, f: &Facts) -> bool {
        st.task(id).is_some_and(|t| self.may_start_unattended(t, f))
    }

    /// Puts a note on a task; a task that has it is not touched.
    fn note(st: &mut State, id: &str, note: &str) {
        if let Some(t) = st.task_mut(id) {
            if text(t, "note") != note {
                put_text(t, "note", note);
            }
        }
    }

    /// No room, or the project's drive is away: the task keeps waiting with a note.
    fn space_hold(st: &mut State, id: &str, f: &Facts) -> Option<String> {
        let note = if f.drive_gone { DRIVE_NOTE.to_string() } else { f.low_space.clone()? };
        Self::note(st, id, &note);
        Some(note)
    }

    /// Whether an automatic start waits: no room, an update, or the night window (`drainNote`).
    fn drain_note(&self, st: &mut State, id: &str, s: &Settings, f: &Facts) -> bool {
        if Self::space_hold(st, id, f).is_some() {
            return true;
        }
        let run_by = st.task(id).map(|t| word(t, "runBy").to_string()).unwrap_or_default();
        let shut = !f.draining && !self.by_hand.contains(id) && self.window_closed(&run_by, s, f);
        if !f.draining && !shut {
            return false;
        }
        Self::note(st, id, if f.draining { DRAIN_NOTE } else { WINDOW_NOTE });
        true
    }

    // The order.

    fn line_task(t: &Value, f: &Facts) -> LineTask {
        let (category, guessed) = category(t);
        LineTask {
            id: word(t, "id").to_string(),
            category,
            guessed,
            tapped: yes(t, "queuedByUser"),
            urgent: word(t, "priority") == "high",
            rank: f.ranks.get(word(t, "id")).copied(),
            added_at: num(t, "addedAt").filter(|a| *a != 0.0),
        }
    }

    /// The next task to start among those `pred` accepts, in line order (`pickNext`).
    pub(crate) fn pick_next(st: &State, f: &Facts, pred: impl Fn(&Value) -> bool) -> Option<String> {
        let can: Vec<LineTask> = st.tasks().iter().filter(|t| !yes(t, "unqueued") && pred(t)).map(|t| Self::line_task(t, f)).collect();
        line_order(&can).first().map(|&i| can[i].id.clone())
    }

    /// The head of a line: the dispatcher's first ranked one, else the oldest queued.
    fn head(&self, ex: QueueExecutor, f: &Facts) -> Option<String> {
        let line = self.lines.line(ex);
        let ranked = line.iter().filter_map(|id| f.ranks.get(id).map(|r| (r, id))).min_by(|a, b| a.0.total_cmp(b.0)).map(|(_, id)| id.clone());
        ranked.or_else(|| line.first().cloned())
    }

    // Starting.

    /// Takes the task's slot: it reads `running` from now on.
    fn claim(&self, st: &mut State, id: &str, quiet: bool, now: f64) -> Option<Slot> {
        let t = st.task_mut(id)?;
        let before = (text(t, "status").to_string(), at(t, "note").and_then(Value::as_str).map(str::to_string));
        unset(t, "runAsk");
        put_text(t, "status", "running");
        put_text(t, "note", "Starting…");
        Some(Slot { id: id.to_string(), quiet, started_at: now, before })
    }

    /// Run a task (`run`): from the user's press, an answered ask, the line or the automatic start. `Some`: refused. It
    /// is an answer, not an error, so that what the press already changed (a task no longer "taken out of the queue",
    /// a note) is saved, as the app does: return it from the transaction as `Ok`.
    pub fn run(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str, how: &How) -> Option<Refusal> {
        self.try_run(st, s, f, id, how).err()
    }

    fn try_run(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str, how: &How) -> Result<(), Refusal> {
        let t = st.task(id).ok_or_else(|| Refusal::new(404, "No such task."))?;
        let (status, run_by) = (word(t, "status").to_string(), word(t, "runBy").to_string());
        let approved = match how {
            How::Here(here) => *here,
            How::By { who, .. } => !who.is_empty(),
        };
        if !approved {
            return Err(Refusal::new(403, "On the phone, Run answers the PC's ask: tap Run on its card."));
        }
        if status == "held" {
            return Err(Refusal::new(409, HELD_FIRST));
        }
        if status != "running" && f.drive_gone {
            return Err(Refusal::new(507, DRIVE_NOTE));
        }
        let by_itself = matches!(how, How::By { by_itself: true, .. });
        let from_line = matches!(how, How::By { who, .. } if who == "queue");
        if !by_itself && !from_line {
            self.by_hand.insert(id.to_string());
            if let Some(t) = st.task_mut(id) {
                unset(t, "unqueued");
            }
        }
        if run_by == "antigravity" && status != "running" {
            if let Some(note) = Self::space_hold(st, id, f) {
                return Err(Refusal::new(507, &note));
            }
        }
        if run_by == "claude" {
            return self.start_claude(st, s, f, id);
        }
        if self.active.as_ref().is_some_and(|a| a.id == id) && status == "running" {
            return Ok(());
        }
        // Run never queues by itself: a double tap must not start two.
        if self.active.as_ref().is_some_and(|a| a.id != id) && self.lines.place(id).is_none() {
            return Err(Refusal::new(409, BUSY_RUN_TEXT));
        }
        if let Some(no) = self.cannot_run(st, id, s, f, false, false) {
            return Err(no);
        }
        if let How::By { who, .. } = how {
            let wait = restart_wait(self.last_agy_end.as_ref(), f.now, s.restart_gap_sec);
            if who != "queue" && wait > 0.0 {
                let sec = (wait / 1000.0).ceil();
                return Err(Refusal::new(429, &format!("הריצה הקודמת נכשלה מהר; אפשר להריץ שוב בעוד {sec} שניות. / The last run failed quickly; run again in {sec} s.")));
            }
        }
        // Another task's "Next in line" ask is void: it must not start a second run.
        let others: Vec<String> = st.tasks().iter().filter(|t| word(t, "id") != id && word(t, "runBy") == "antigravity" && t.get("runAsk").is_some_and(|a| a.get("next").is_some())).map(|t| word(t, "id").to_string()).collect();
        for other in others {
            if let Some(t) = st.task_mut(&other) {
                unset(t, "runAsk");
            }
        }
        self.active = self.claim(st, id, from_line, f.now);
        if let Some(t) = st.task_mut(id) {
            if by_itself {
                put_flag(t, "byItself", true);
            } else {
                unset(t, "byItself");
            }
        }
        self.actions.push(Action::Start { id: id.to_string(), run_by, quiet: from_line });
        Ok(())
    }

    fn start_claude(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str) -> Result<(), Refusal> {
        let status = st.task(id).map(|t| word(t, "status").to_string()).unwrap_or_default();
        if status == "running" && self.claude_run.as_ref().is_some_and(|c| c.id == id) {
            return Ok(());
        }
        if let Some(note) = Self::space_hold(st, id, f) {
            return Err(Refusal::new(507, &note));
        }
        let no = if runnable(&status) { self.claude_blocked(st, s, f, false) } else { Some(Refusal::new(409, "This task cannot be run now.")) };
        if let Some(no) = no {
            return Err(no);
        }
        self.claude_run = self.claim(st, id, false, f.now);
        self.actions.push(Action::Start { id: id.to_string(), run_by: "claude".into(), quiet: false });
        Ok(())
    }

    /// The run has its work folder: the old attempt's fields go and it counts in today's tally (`begin`,
    /// `runClaudeTask`, `runCodexTask`).
    pub fn began(&mut self, st: &mut State, id: &str, began: &Began, now: f64) {
        let Some(t) = st.task_mut(id) else { return };
        let run_by = text(t, "runBy").to_string();
        put_text(t, "status", "running");
        put_text(t, "branch", &began.branch);
        put_text(t, "baseSha", &began.base_sha);
        put_number(t, "startedAt", now);
        // The members in the app's order: Antigravity keeps a plan and its decisions.
        if run_by == "antigravity" {
            set(t, "plan", Value::Arr(Vec::new()));
        }
        put_number(t, "steps", 0.0);
        if run_by == "antigravity" {
            set(t, "decisions", Value::Arr(Vec::new()));
        }
        for key in ["checks", "files"] {
            set(t, key, Value::Arr(Vec::new()));
        }
        put_flag(t, "pushed", false);
        put_flag(t, "resultWritten", false);
        for key in ["endedAt", "note", "summary", "headSha", "diff", "watchLog", "review", "retryByItself"] {
            unset(t, key);
        }
        if run_by != "antigravity" {
            for key in ["modelFallback", "retryAt", "plan", "decisions"] {
                unset(t, key);
            }
        }
        if let Some(model) = &began.model_used {
            put_text(t, "modelUsed", model);
        }
        if run_by == "claude" {
            unset(t, "mayTrain");
        }
        if run_by == "codex" {
            put_flag(t, "mayTrain", true);
        }
        if let Some(resume) = &began.resume {
            put_text(t, "note", &format!("Continuing from the partial branch {resume}."));
        }
        let day = match run_by.as_str() {
            "claude" => Day::Claude,
            "codex" => Day::Codex,
            _ => Day::Today,
        };
        st.count(day, "used", 1.0, now);
        self.codex_uncounted.remove(id);
    }

    /// A started run the engine wrote itself counts in today's tally, once.
    pub fn counted(&mut self, st: &mut State, id: &str, now: f64) {
        if self.codex_uncounted.remove(id) {
            st.count(Day::Codex, "used", 1.0, now);
        }
    }

    /// The run could not start (its work folder was not made): the slot is free and the task as it was
    /// (`run`'s catch). One from the line says why.
    pub fn not_started(&mut self, st: &mut State, id: &str, why: &str) {
        let slot = if self.active.as_ref().is_some_and(|a| a.id == id) {
            self.active.take()
        } else if self.claude_run.as_ref().is_some_and(|a| a.id == id) {
            self.claude_run.take()
        } else {
            self.codex_uncounted.remove(id);
            self.codex_runs.remove(id)
        };
        let (Some(slot), Some(t)) = (slot, st.task_mut(id)) else { return };
        put_text(t, "status", &slot.before.0);
        match &slot.before.1 {
            Some(note) => put_text(t, "note", note),
            None => unset(t, "note"),
        }
        if slot.quiet {
            put_text(t, "note", &format!("Not started from the queue: {why}").chars().take(300).collect::<String>());
        }
    }

    /// Writes how a run ended (`None`: no note). Then [`Scheduler::usage_limit`] or [`Scheduler::server_dropped`]
    /// when one holds, [`Scheduler::retry_later`], and [`Scheduler::ended`]. A Codex task put off by its limit goes
    /// again at the reset.
    pub fn write_end(&self, st: &mut State, id: &str, status: &str, note: Option<&str>, now: f64) {
        let codex_until = st.member("codex").and_then(|c| num(c, "until")).filter(|u| *u > now);
        let Some(t) = st.task_mut(id) else { return };
        put_text(t, "status", status);
        match note {
            Some(note) => put_text(t, "note", note),
            None => unset(t, "note"),
        }
        put_number(t, "endedAt", now);
        if status == "deferred-quota" && text(t, "runBy") == "codex" {
            if let Some(until) = codex_until {
                put_number(t, "retryAt", until);
            }
        }
    }

    /// A run is over and its end is written: the slot is free and what follows happens.
    pub fn ended(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str) {
        let title = st.task(id).map(|t| word(t, "title").to_string()).unwrap_or_default();
        let status = st.task(id).map(|t| word(t, "status").to_string()).unwrap_or_default();
        if self.active.as_ref().is_some_and(|a| a.id == id) {
            let Some(slot) = self.active.take() else { return };
            self.last_agy_end = Some(RunEnd { started_at: slot.started_at, ended_at: f.now, status: status.clone() });
            self.slot_freed(st, s, f, id, &title, status == "done");
        } else if self.claude_run.as_ref().is_some_and(|a| a.id == id) {
            self.claude_run = None;
            self.pump_claude(st, s, f);
        } else if self.codex_runs.remove(id).is_some() {
            self.codex_uncounted.remove(id);
            self.pump_codex(st, s, f);
        }
    }

    /// The user's Stop: the run that ends is not retried.
    pub fn stopped_by_user(&mut self, id: &str) {
        self.user_stops.insert(id.to_string());
    }

    /// Whether Claude Code's one slot is taken.
    pub fn claude_running(&self) -> bool {
        self.claude_run.is_some()
    }

    /// The executors that hold a task now: who, and the task.
    pub fn slots(&self) -> Vec<(&'static str, String)> {
        let one = |by, slot: &Option<Slot>| slot.as_ref().map(|s| (by, s.id.clone()));
        let codex = self.codex_runs.keys().map(|id| ("codex", id.clone()));
        one("antigravity", &self.active).into_iter().chain(one("claude", &self.claude_run)).chain(codex).collect()
    }

    /// Frees what is held for a task whose run is lost; the task is not touched.
    pub fn drop_slot(&mut self, id: &str) {
        self.active = self.active.take().filter(|s| s.id != id);
        self.claude_run = self.claude_run.take().filter(|s| s.id != id);
        self.codex_uncounted.remove(id);
        self.codex_runs.remove(id);
    }

    // The lines.

    /// Saves a fresh Run ask on the task (`makeAsk`); false when it starts by itself or cannot run now.
    pub fn make_ask(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str, next: Option<(String, u64)>, quiet: bool) -> bool {
        if self.starts_by_itself(st, id, f) || self.cannot_run(st, id, s, f, false, next.is_some()).is_some() {
            return false;
        }
        let used = st.used(Day::Today, f.now);
        let Some(ask) = RunAsk::new(f.now.max(0.0) as u64, f.approval_ms.unwrap_or(gate::APPROVAL_MS), s.daily_cap.max(0.0) as u64, used as u64, next) else { return false };
        if st.set_run_ask(id, &ask).is_err() {
            return false;
        }
        self.actions.push(Action::Ask { id: id.to_string(), quiet });
        true
    }

    /// "Ask me again" (`askRun`): the task waits for that tap from now on.
    pub fn ask_run(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str) -> Result<(), Refusal> {
        if let Some(no) = self.cannot_run(st, id, s, f, false, false) {
            return Err(no);
        }
        self.tried.insert(id.to_string());
        if let Some(t) = st.task_mut(id) {
            unset(t, "retryByItself");
        }
        self.make_ask(st, s, f, id, None, false);
        Ok(())
    }

    /// Asks "Next in line — Start?" about the head of a line; its title.
    fn ask_next(&mut self, st: &mut State, s: &Settings, f: &Facts, done: &str, ex: QueueExecutor, quiet: bool) -> Option<String> {
        while !self.lines.line(ex).is_empty() && (ex == QueueExecutor::Local || self.active.is_none()) {
            let id = self.head(ex, f)?;
            self.lines.remove(&id);
            let Some(title) = st.task(&id).map(|t| word(t, "title").to_string()) else { continue };
            if let Some(no) = self.cannot_run(st, &id, s, f, false, true) {
                Self::note(st, &id, &format!("Not asked from the queue: {}", no.error));
                continue;
            }
            let more = self.lines.line(ex).len() as u64;
            self.make_ask(st, s, f, &id, Some((done.to_string(), more)), quiet);
            return Some(title);
        }
        None
    }

    /// The owner's answer to a Run ask (`answerRun`). `Ok(None)`: no such ask is open; else the task.
    pub fn answer_run(&mut self, st: &mut State, s: &Settings, f: &Facts, request_id: &str, decision: RunDecision, by: &str) -> Result<Option<String>, Refusal> {
        st.expire_asks(&mut self.lines, f.now);
        let Some(id) = st.tasks().iter().find(|t| t.get("runAsk").is_some_and(|a| word(a, "requestId") == request_id)).map(|t| word(t, "id").to_string()) else { return Ok(None) };
        match st.answer_run(request_id, decision, by, &mut self.lines, f.now) {
            None => return Ok(None),
            Some(RunFollow::None) => {}
            Some(RunFollow::Run(id)) => self.try_run(st, s, f, &id, &How::By { who: by.to_string(), by_itself: false })?,
            Some(RunFollow::HandToLocal(id)) => {
                if f.drive_gone {
                    return Err(Refusal::new(507, DRIVE_NOTE));
                }
                self.actions.push(Action::HandToLocal { id });
            }
            Some(RunFollow::AskNext(done, ex)) => {
                self.ask_next(st, s, f, &done, ex, false);
            }
        }
        Ok(Some(id))
    }

    /// "Add to queue" (`queueAdd`). `Some`: refused, as for [`Scheduler::run`].
    pub fn queue_add(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str, by: &str) -> Option<Refusal> {
        self.try_queue_add(st, s, f, id, by).err()
    }

    fn try_queue_add(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str, by: &str) -> Result<(), Refusal> {
        let claude_running = self.claude_run.is_some();
        match st.queue_add(id, by, claude_running)? {
            Queued::Pump(run_by) => {
                if run_by != "gemini" {
                    self.by_hand.insert(id.to_string());
                }
                match run_by.as_str() {
                    "claude" => {
                        // Queued first, then started: both are shown.
                        self.shown.extend(st.task(id).cloned());
                        self.pump_claude(st, s, f);
                    }
                    "codex" => self.pump_codex(st, s, f),
                    // Stage two's pumps are the app's.
                    _ => {}
                }
            }
            Queued::Line(ex) => {
                if let Some(no) = self.cannot_run(st, id, s, f, true, true) {
                    return Err(no);
                }
                let place = self.lines.add(ex, id);
                st.queued_at(id, ex, place)?;
                self.pump(st, s, f, Some(ex), false, true);
            }
        }
        Ok(())
    }

    /// Takes a task out of the queue (`queueRemove`).
    pub fn queue_remove(&mut self, st: &mut State, id: &str) -> Result<(), Refusal> {
        let was_queued = self.lines.remove(id);
        st.queue_remove(id, was_queued)
    }

    fn slot_free(&self, st: &State, ex: QueueExecutor, f: &Facts) -> bool {
        match ex {
            QueueExecutor::Antigravity => self.active.is_none(),
            // Self-work down: its board items wait for nobody.
            QueueExecutor::Local => f.self_work_down || !st.tasks().iter().any(|t| word(t, "runBy") == "local" && word(t, "status") == "queued" && matches!(word(t, "boardState"), "open" | "claimed")),
        }
    }

    /// Moves the lines forward (`pump`): what it started and what it asked about, by title. `tapped`: the user's own
    /// "Add to queue".
    pub fn pump(&mut self, st: &mut State, s: &Settings, f: &Facts, only: Option<QueueExecutor>, quiet: bool, tapped: bool) -> (Option<String>, Option<String>) {
        let (mut started, mut asked) = (None, None);
        let lines: Vec<QueueExecutor> = only.map_or_else(|| QUEUE_EXECUTORS.to_vec(), |e| vec![e]);
        for ex in lines {
            // An update, or (the local line) the hours: nothing new starts by itself.
            let shut = ex == QueueExecutor::Local && self.window_closed("local", s, f);
            if !tapped && (f.draining || shut) {
                if let Some(head) = self.head(ex, f) {
                    self.drain_note(st, &head, s, f);
                }
                continue;
            }
            while let Some(id) = self.head(ex, f) {
                let Some(t) = st.task(&id).filter(|t| runnable(word(t, "status"))) else {
                    self.lines.remove(&id);
                    continue;
                };
                let title = word(t, "title").to_string();
                let agy = ex == QueueExecutor::Antigravity;
                let by_itself = agy && !tapped && self.may_start_unattended(t, f);
                let must_ask = agy && !tapped && !by_itself;
                let setting = if agy { s.ask_antigravity } else { s.ask_local };
                let step = queue_step(&QueueInput {
                    queued: self.lines.line(ex).len() as f64,
                    slot_free: self.slot_free(st, ex, f),
                    heavy: f.heavy.clone(),
                    ask: !by_itself && (must_ask || setting),
                    after_end: must_ask || self.pending_done[line_of(ex)].is_some(),
                });
                if step == QueueStep::Idle {
                    break;
                }
                if let QueueStep::Wait(job) = &step {
                    Self::note(st, &id, &format!("Queued: waiting for {job} to finish (a heavy job runs)."));
                    break;
                }
                let done = self.pending_done[line_of(ex)].take();
                if step == QueueStep::Ask {
                    // One Antigravity ask at a time.
                    if agy && st.tasks().iter().any(|t| word(t, "runBy") == "antigravity" && t.get("runAsk").is_some()) {
                        self.pending_done[line_of(ex)] = done;
                        break;
                    }
                    let found = self.ask_next(st, s, f, done.as_deref().unwrap_or_default(), ex, quiet);
                    asked = found.or(asked);
                    break;
                }
                if agy && Self::space_hold(st, &id, f).is_some() {
                    break;
                }
                if !agy {
                    // It leaves the line only when the hand-off is written.
                    if !f.drive_gone {
                        self.actions.push(Action::HandToLocal { id: id.clone() });
                        started = Some(title);
                    }
                    break;
                }
                self.lines.remove(&id);
                if let Err(no) = self.try_run(st, s, f, &id, &How::By { who: "queue".into(), by_itself: false }) {
                    Self::note(st, &id, &format!("Not started from the queue: {}", no.error).chars().take(300).collect::<String>());
                    continue;
                }
                started = Some(title);
                break;
            }
        }
        (started, asked)
    }

    /// A local task ended on the board: the next one of its line is asked about or started by the next pump.
    pub fn local_ended(&mut self, title: &str) {
        if !self.lines.line(QueueExecutor::Local).is_empty() {
            self.pending_done[line_of(QueueExecutor::Local)] = Some(title.to_string());
        }
    }

    /// The board item of a local task is written: it leaves its line.
    pub fn handed_to_local(&mut self, id: &str) {
        self.lines.remove(id);
    }

    /// An Antigravity task ended: the line moves on and one note tells it (`slotFreed`).
    fn slot_freed(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str, title: &str, ok: bool) {
        if !self.lines.line(QueueExecutor::Antigravity).is_empty() {
            self.pending_done[0] = Some(title.to_string());
        }
        let (started, asked) = self.pump(st, s, f, Some(QueueExecutor::Antigravity), true, false);
        let followed = started.is_some() || asked.is_some();
        let mut waiting = None;
        if !followed {
            self.pump_antigravity(st, s, f);
            let next = Self::pick_next(st, f, |t| {
                word(t, "runBy") == "antigravity" && word(t, "status") == "waiting" && !yes(t, "standing") && word(t, "id") != id && !self.may_start_unattended(t, f)
            });
            if let Some(next) = next.filter(|n| self.cannot_run(st, n, s, f, false, false).is_none()) {
                self.make_ask(st, s, f, &next, Some((title.to_string(), 0)), true);
                waiting = st.task(&next).map(|t| (next.clone(), word(t, "title").to_string()));
            }
        }
        let note = freed_slot_note(&FreedInput { ended: super::api::EndedTask { title: title.to_string(), ok }, started, asked: asked.clone(), waiting: waiting.as_ref().map(|w| w.1.clone()) });
        let target = match &asked {
            Some(asked) => st.tasks().iter().find(|t| word(t, "title") == asked && t.get("runAsk").is_some_and(|a| a.get("next").is_some())).map(|t| word(t, "id").to_string()),
            None => waiting.map(|w| w.0),
        };
        let ask = target.filter(|t| st.task(t).is_some_and(|t| word(t, "status") == "waiting" && t.get("runAsk").is_some()));
        self.actions.push(Action::Freed { note, ended: id.to_string(), ask });
    }

    // The pumps.

    /// Whether Antigravity has no quota or no room left today.
    pub fn antigravity_out(&self, st: &mut State, s: &Settings, now: f64) -> bool {
        let ahead = |v: Option<&Value>| v.and_then(Value::as_f64).is_some_and(|u| u > now);
        let families = ["opus", "sonnet", "flash"].iter().all(|k| ahead(st.member("familyUntil").and_then(|f| f.get(k))));
        families || ahead(st.member("quota").and_then(|q| q.get("until"))) || st.used(Day::Today, now) >= s.daily_cap
    }

    /// Starts the next Antigravity task that needs no tap (`pumpAntigravity`).
    pub fn pump_antigravity(&mut self, st: &mut State, s: &Settings, f: &Facts) {
        if !f.agy_by_itself || !s.enabled || s.paused || !s.repo || f.draining {
            return;
        }
        if self.active.is_some() || f.agy_running > 0 || !self.lines.line(QueueExecutor::Antigravity).is_empty() || self.antigravity_out(st, s, f.now) {
            return;
        }
        if restart_wait(self.last_agy_end.as_ref(), f.now, s.restart_gap_sec) > 0.0 {
            return;
        }
        let next = Self::pick_next(st, f, |t| word(t, "status") == "waiting" && word(t, "runBy") == "antigravity" && self.may_start_unattended(t, f));
        let Some(id) = next.filter(|id| self.cannot_run(st, id, s, f, false, false).is_none()) else { return };
        self.tried.insert(id.clone());
        if let Err(no) = self.try_run(st, s, f, &id, &How::By { who: "auto".into(), by_itself: true }) {
            if no.code == 409 {
                self.tried.remove(&id);
            } else {
                Self::note(st, &id, &format!("Did not start by itself: {}", no.error).chars().take(300).collect::<String>());
                self.make_ask(st, s, f, &id, None, false);
            }
        }
    }

    /// Moves a task to Claude Code or Claude's own agent (`moveToClaude`).
    pub fn move_to_claude(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str, why: &str, to: &str) {
        self.lines.remove(id);
        // A set model is never dropped by a move: the task stops and says why.
        if let Some(pin) = st.task(id).and_then(failover::pinned_model).filter(|m| !(to == "claude" && failover::is_claude_model_id(m))).map(str::to_string) {
            let note = failover::pinned_reason(&pin, "רק Claude רשאי לקחת את המשימה עכשיו", &format!("only Claude may take it now ({why})"));
            self.write_end(st, id, "failed", Some(&note), f.now);
            return;
        }
        let claude_note = if s.claude.ask_run {
            "Claude Code runs it on this PC after your Run (uses the same limits as your Claude app)."
        } else {
            "Claude Code runs it on this PC by itself (uses the same limits as your Claude app)."
        };
        let Some(t) = st.task_mut(id) else { return };
        let from = text(t, "runBy").to_string();
        for key in ["boardState", "retryAt", "autoRetried", "retryByItself", "runAsk", "endedAt", "quotaAskAt", "searchRetry", "failure"] {
            unset(t, key);
        }
        put_text(t, "runBy", to);
        put_text(t, "executor", to);
        if to != "claude" {
            unset(t, "model");
        }
        put_text(t, "status", "waiting");
        rebranch(t, id, to, false);
        set(t, "movedFrom", Value::Obj(vec![("from".into(), Value::text(&from)), ("at".into(), Value::number(f.now))]));
        put_flag(t, "resultWritten", false);
        let name = if to == "opus" { "Claude's own agent" } else { executor_name(to) };
        put_text(t, "note", &format!("Moved to {name}: {why}. {}", if to == "claude" { claude_note } else { OPUS_WAIT_NOTE }));
        watch(t, f.now, &format!("Moved from {} to {name}: {}", executor_name(&from), why.chars().take(200).collect::<String>()));
        // The label the app's callers give the move.
        let tag = if why.starts_with("Claude Code's quota guard") { "quota-guard" } else if why.starts_with("too large for ") { "too-large" } else { "privacy" };
        self.noted.push(Noted { id: id.to_string(), line: Some(("handoff", "info", Vec::new(), format!("{tag}: moved from {from} to {to}"))), pulled: false });
        self.actions.push(Action::Moved { id: id.to_string(), from, to: to.to_string() });
        if to == "claude" && s.claude.ask_run {
            self.make_ask(st, s, f, id, None, false);
        } else if to == "claude" {
            self.pump_claude(st, s, f);
        }
    }

    /// Claude Code's quota guard holds it: its unstarted tasks go to Claude's own agent (`handHeldToClaude`).
    fn hand_held_to_claude(&mut self, st: &mut State, s: &Settings, f: &Facts) -> bool {
        let held: Vec<String> = st
            .tasks()
            .iter()
            .filter(|t| word(t, "runBy") == "claude" && matches!(word(t, "status"), "waiting" | "deferred-quota") && failover::pinned_model(t).is_none() && !self.holds(word(t, "id")))
            .map(|t| word(t, "id").to_string())
            .collect();
        if held.is_empty() {
            return false;
        }
        let Some(no) = self.claude_blocked(st, s, f, true) else { return false };
        let mut moved = false;
        for id in held {
            let Some(t) = st.task(&id) else { continue };
            let kind = t.get("kind").and_then(Value::as_str);
            if outcome::claude_handoff_target(kind, word(t, "runBy"), yes(t, "onlyThis"), Some(u32::from(no.code))) != Some("opus") {
                continue;
            }
            self.move_to_claude(st, s, f, &id, &format!("Claude Code's quota guard holds it ({})", no.error), "opus");
            moved = true;
        }
        moved
    }

    /// Takes the next unstarted task from another queue to Claude Code (`pullForClaude`).
    fn pull_for_claude(&mut self, st: &mut State, s: &Settings, f: &Facts) -> Option<String> {
        if !s.claude.pull_unstarted || self.claude_run.is_some() {
            return None;
        }
        let mut own_best = usize::MAX;
        for t in st.tasks().iter().filter(|t| word(t, "runBy") == "claude") {
            match word(t, "status") {
                "running" | "needs-approval" => return None,
                "waiting" | "deferred-quota" => own_best = own_best.min(category_rank(category(t).0.as_deref())),
                _ => {}
            }
        }
        if self.claude_blocked(st, s, f, false).is_some() {
            return None;
        }
        let best = st
            .tasks()
            .iter()
            .filter(|t| !yes(t, "unqueued") && !self.holds(word(t, "id")) && claude_may_pull(t, f.now))
            .min_by_key(|t| {
                let (category, guessed) = category(t);
                let added = num(t, "addedAt").map_or(u64::MAX, |a| a as u64);
                (category_rank(category.as_deref()), guessed, !ghostcli_failed(t), !checks_of(t, f).sensitive, added)
            })?;
        let (id, rank, failed) = (word(best, "id").to_string(), category_rank(category(best).0.as_deref()), ghostcli_failed(best));
        if own_best != usize::MAX && rank >= own_best {
            return None;
        }
        self.lines.remove(&id);
        let claude_note = if s.claude.ask_run {
            "Claude Code runs it on this PC after your Run (uses the same limits as your Claude app)."
        } else {
            "Claude Code runs it on this PC by itself (uses the same limits as your Claude app)."
        };
        let t = st.task_mut(&id)?;
        let from = text(t, "runBy").to_string();
        for key in ["boardState", "retryAt", "autoRetried", "retryByItself", "runAsk", "endedAt", "quotaAskAt", "searchRetry", "model"] {
            unset(t, key);
        }
        put_text(t, "runBy", "claude");
        put_text(t, "executor", "claude");
        put_text(t, "status", "waiting");
        rebranch(t, &id, "claude", false);
        moved_from(t, &from, f.now, Some("claude-pull"), 5);
        put_flag(t, "resultWritten", false);
        let line = if failed { "Claude Code took it after its GhostCLI run failed".to_string() } else { format!("Claude Code took it from {} before it started", executor_name(&from)) };
        watch(t, f.now, &line);
        put_text(t, "note", &format!("{line}. {claude_note}"));
        let failed = if failed { " (GhostCLI failed)" } else { "" };
        self.noted.push(Noted { id: id.clone(), line: Some(("handoff", "info", Vec::new(), format!("claude-pull: moved from {from} to claude{failed}"))), pulled: true });
        self.actions.push(Action::Moved { id: id.clone(), from, to: "claude".into() });
        Some(id)
    }

    /// Releases quota stops whose time has passed, so they take their place in the line (`releaseStaleQuota`).
    fn release_stale_quota(st: &mut State, run_by: &str, now: f64) {
        let due: Vec<String> = st.tasks().iter().filter(|t| word(t, "runBy") == run_by && word(t, "status") == "deferred-quota" && num(t, "retryAt").unwrap_or(0.0) <= now).map(|t| word(t, "id").to_string()).collect();
        for id in due {
            if let Some(t) = st.task_mut(&id) {
                put_text(t, "status", "waiting");
                unset(t, "retryAt");
                unset(t, "quotaAskAt");
            }
        }
    }

    /// Claude Code's one slot (`pumpClaudeOnce`).
    pub fn pump_claude(&mut self, st: &mut State, s: &Settings, f: &Facts) {
        if f.claude.is_none() || !s.enabled || s.paused || !s.repo || self.claude_run.is_some() || self.hand_held_to_claude(st, s, f) {
            return;
        }
        let waits = |t: &Value| word(t, "runBy") == "claude" && matches!(word(t, "status"), "waiting" | "deferred-quota");
        // A task the user queued is its own start, even with "Run tap per task" on.
        let queued = if s.claude.ask_run { Self::pick_next(st, f, |t| waits(t) && yes(t, "queuedByUser")) } else { None };
        if s.claude.ask_run && queued.is_none() {
            if let Some(pulled) = self.pull_for_claude(st, s, f) {
                self.make_ask(st, s, f, &pulled, None, false);
            }
            return;
        }
        if self.claude_blocked(st, s, f, false).is_none() {
            Self::release_stale_quota(st, "claude", f.now);
        }
        let queued = queued.filter(|id| st.task(id).is_some_and(|t| matches!(word(t, "status"), "waiting" | "deferred-quota")));
        let next = queued.or_else(|| if s.claude.ask_run { None } else { self.pull_for_claude(st, s, f).or_else(|| Self::pick_next(st, f, waits)) });
        let Some(id) = next else { return };
        if self.drain_note(st, &id, s, f) {
            return;
        }
        if let Some(no) = self.claude_blocked(st, s, f, false) {
            Self::note(st, &id, &no.error);
            return;
        }
        // A refusal here leaves its note; the next look tries again.
        let _ = self.start_claude(st, s, f, &id);
    }

    /// Fills Codex's lanes (`fillCodexLanes`).
    pub fn pump_codex(&mut self, st: &mut State, s: &Settings, f: &Facts) {
        loop {
            if f.codex.is_none() || !s.enabled || s.paused || !s.repo || self.codex_runs.len() >= self.codex_lanes(s, f.now) {
                return;
            }
            let mut next = Self::pick_next(st, f, |t| {
                let status = word(t, "status");
                word(t, "runBy") == "codex" && !self.codex_runs.contains_key(word(t, "id")) && (status == "waiting" || (status == "deferred-quota" && num(t, "retryAt").unwrap_or(0.0) <= f.now))
            });
            if next.is_none() && s.codex.pull {
                if self.codex_blocked(st, s, f).is_some() {
                    return;
                }
                next = self.pull_to_codex(st, s, f);
            }
            let Some(id) = next else { return };
            if self.drain_note(st, &id, s, f) {
                return;
            }
            if let Some(no) = self.codex_blocked(st, s, f) {
                // Every lane taken is no reason to write on the task.
                if no.code == 409 && !self.codex_runs.is_empty() {
                    return;
                }
                Self::note(st, &id, &no.error);
                if no.code == 429 {
                    self.actions.push(Action::Failover);
                }
                return;
            }
            let Some(slot) = self.claim(st, &id, false, f.now) else { return };
            self.codex_uncounted.insert(id.clone());
            self.codex_runs.insert(id.clone(), slot);
            self.actions.push(Action::Start { id, run_by: "codex".into(), quiet: false });
        }
    }

    /// Takes a task Codex may have from another queue (`pullToCodex`).
    fn pull_to_codex(&mut self, st: &mut State, s: &Settings, f: &Facts) -> Option<String> {
        let id = Self::pick_next(st, f, |t| {
            let checks = checks_of(t, f);
            word(t, "status") != "running" && !self.holds(word(t, "id")) && codex_may_pull(t, s.codex.take_heavy, f.now) && checks.relay_ok && !checks.sensitive
        })?;
        self.lines.remove(&id);
        let t = st.task_mut(&id)?;
        let from = text(t, "runBy").to_string();
        for key in ["boardState", "model", "retryAt"] {
            unset(t, key);
        }
        put_text(t, "runBy", "codex");
        rebranch(t, &id, "codex", true);
        put_text(t, "status", "waiting");
        put_text(t, "note", &format!("Codex had nothing of its own: it took this task from {} (code, no sensitive content).", executor_name(&from)));
        self.noted.push(Noted { id: id.clone(), line: None, pulled: true });
        self.actions.push(Action::Moved { id: id.clone(), from, to: "codex".into() });
        Some(id)
    }

    /// Wakes the pumps, as after a fetch or a loop look (`wakePumps`).
    pub fn wake(&mut self, st: &mut State, s: &Settings, f: &Facts) {
        self.pump_claude(st, s, f);
        self.pump_codex(st, s, f);
        self.pump(st, s, f, None, false, false);
        self.pump_antigravity(st, s, f);
    }

    /// The night window closed: what to stop, of the tasks running on this PC's own model (`closeWindow`).
    pub fn close_window(&mut self, st: &State, s: &Settings, f: &Facts) {
        for t in st.tasks() {
            let id = word(t, "id");
            if word(t, "status") == "running" && !self.by_hand.contains(id) && self.window_closed(word(t, "runBy"), s, f) {
                self.actions.push(Action::Stop { id: id.to_string() });
            }
        }
    }

    // Quota pauses.

    /// Antigravity said its quota is out, as an error or (`said`) in its answer's text: what waits, and until when.
    /// True when it did, so the run ends `deferred-quota`.
    pub fn agy_quota(&mut self, st: &mut State, task: &str, error: &str, answer: &str, model: &str, now: f64) -> bool {
        let said = answer.split('\n').find(|line| {
            let low = line.to_ascii_lowercase();
            line.starts_with('⚠') && (low.contains("quota") || low.contains("limit"))
        });
        let from_error = (!error.is_empty() && outcome::is_quota_error(error)).then_some(error);
        let Some(message) = from_error.or(said) else { return false };
        let (until, estimated) = outcome::quota_until(message, now);
        if said.is_some() && error.is_empty() {
            // Only that model group is out: Claude and GPT share one quota, Gemini another.
            let low = model.to_ascii_lowercase();
            let fams: &[&str] = if low.contains("flash") || low.contains("gemini") { &["flash"] } else { &["opus", "sonnet"] };
            for fam in fams {
                if let Some(m) = st.member_object("familyUntil") {
                    put_number(m, fam, until);
                }
                if let Some(m) = st.member_object("familySure") {
                    put_flag(m, fam, !estimated);
                }
            }
        } else if let Some(q) = st.member_object("quota") {
            put_number(q, "until", until);
            put_flag(q, "estimated", estimated);
            put_text(q, "taskId", task);
        }
        true
    }

    /// Claude Code or Codex (`executor`) reported a usage limit that ends at `until`.
    pub fn usage_limit(&mut self, st: &mut State, executor: &str, until: f64, now: f64) {
        let which = if executor == "claude" { Day::Claude } else { Day::Codex };
        st.used(which, now);
        if let Some(d) = st.member_object(executor) {
            put_number(d, "until", until);
        }
        if executor == "codex" {
            if let Some(limits) = st.member_object("limits") {
                if at(limits, "codex").and_then(|c| num(c, "until")).is_none_or(|old| old <= until) {
                    let entry = vec![("kind".into(), Value::text("session")), ("until".into(), Value::number(until)), ("at".into(), Value::number(now)), ("estimated".into(), Value::Bool(false))];
                    set(limits, "codex", Value::Obj(entry));
                }
            }
        }
    }

    /// Codex runs one task at a time until then (a "too many requests" answer).
    pub fn codex_one_at_a_time(&mut self, until: f64) {
        self.codex_serial_until = until;
    }

    /// Moves a task off an executor with no quota (`moveForQuota`).
    pub fn move_for_quota(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str, order: Move<'_>) {
        let Move { to, back, why, stale } = order;
        self.lines.remove(id);
        let limited = st.task(id).filter(|_| stale.is_none()).map(|t| word(t, "runBy").to_string()).and_then(|from| {
            let hit = st.member("limits").and_then(|l| l.get(&from))?;
            num(hit, "until").filter(|u| *u > f.now)?;
            Some(word(hit, "kind").to_string())
        });
        let Some(t) = st.task_mut(id) else { return };
        let from = text(t, "runBy").to_string();
        let moved_at = at(t, "movedFrom").and_then(|m| num(m, "at")).unwrap_or(0.0);
        let started = number(t, "startedAt").is_some_and(|x| x >= moved_at);
        let moves = if started { 0.0 } else { number(t, "moves").unwrap_or(0.0) } + 1.0;
        put_number(t, "moves", moves);
        unset(t, "boardState");
        put_text(t, "runBy", to);
        for key in ["retryAt", "autoRetried", "retryByItself", "runAsk", "endedAt", "quotaAskAt", "searchRetry"] {
            unset(t, key);
        }
        put_text(t, "status", if to == "local" { "queued" } else { "waiting" });
        rebranch(t, id, to, to == "gemini" || to == "local");
        moved_from(t, &from, f.now, None, 6);
        if let Some((_, Value::Obj(m))) = t.iter_mut().find(|(k, _)| k == "movedFrom") {
            if let Some(kind) = &limited {
                m.insert(2, ("limit".into(), Value::text(kind)));
            }
            if let Some(back) = back {
                m.insert(2 + usize::from(limited.is_some()), ("back".into(), Value::number(back)));
            }
            if let Some(hours) = stale {
                m.push(("reason".into(), Value::text("stale-run")));
                m.push(("waitedHours".into(), Value::number(hours)));
            }
        }
        put_flag(t, "resultWritten", false);
        let hhmm = hhmm_utc;
        let (from_name, to_name) = (executor_name(&from), executor_name(to));
        let stale_line = stale.map(|hours| failover::stale_move_line(hours, to_name));
        if let Some(line) = &stale_line {
            watch(t, f.now, line);
        }
        let line = if let Some(line) = &stale_line {
            format!("M{}.", line.get(1..).unwrap_or_default())
        } else if let Some(kind) = &limited {
            let hit = if kind == "session" { "hit its session limit" } else { "hit its limit" };
            format!("{from_name} {hit}, switched to {to_name}{}.", back.map(|b| format!(" (back at {})", hhmm(b))).unwrap_or_default())
        } else if let Some(why) = why {
            format!("Moved to {to_name}: {why}.")
        } else {
            format!("Moved from {from_name}: quota{}.", back.map(|b| format!(", back at {}", hhmm(b))).unwrap_or_default())
        };
        let next = match to {
            "antigravity" => "Antigravity runs it after your Run.".to_string(),
            "local" => "Self-work takes it from the task board.".to_string(),
            _ => format!("{to_name} runs it by itself."),
        };
        put_text(t, "note", &format!("{line} {next}"));
        let numbers = back.map(|b| vec![("backInMinutes", ((b - f.now) / 60_000.0).round().max(0.0))]).unwrap_or_default();
        self.noted.push(Noted { id: id.to_string(), line: Some(("quota", "info", numbers, format!("moved from {from} to {to}"))), pulled: false });
        self.actions.push(Action::Moved { id: id.to_string(), from, to: to.to_string() });
        if to == "antigravity" {
            self.make_ask(st, s, f, id, None, false);
        }
    }

    /// Moves what waits for an executor with no quota (`antigravityToGhostcli` and `failoverPass`). `rooms` says what
    /// each executor can do now; `order` is the failover's settings.
    pub fn quota_failover(&mut self, st: &mut State, s: &Settings, f: &Facts, rooms: &Rooms, order: &failover::Settings) {
        if !s.enabled || s.paused || !s.failover {
            return;
        }
        let waits = |t: &Value| matches!(word(t, "status"), "waiting" | "queued" | "deferred-quota") && !yes(t, "unqueued");
        if f.agy_by_itself && self.antigravity_out(st, s, f.now) {
            let may: Vec<String> = st
                .tasks()
                .iter()
                .filter(|t| word(t, "runBy") == "antigravity" && waits(t) && !yes(t, "onlyThis") && failover::pinned_model(t).is_none() && !self.holds(word(t, "id")))
                .filter(|t| gate::may_run_unattended(t, checks_of(t, f)) && failover::block(&failover_task(t, f), "ghostcli", rooms.of(word(t, "runBy"), "ghostcli")).is_none())
                .map(|t| word(t, "id").to_string())
                .collect();
            for id in may {
                self.move_for_quota(st, s, f, &id, Move { to: "ghostcli", back: None, why: Some("Antigravity is out of quota"), stale: None });
            }
        }
        // "Ask first": the lead chat asks the owner and nothing moves by itself (the app's).
        if s.failover_ask_first {
            return;
        }
        let ids: Vec<String> = st.tasks().iter().filter(|t| waits(t) && !self.holds(word(t, "id"))).map(|t| word(t, "id").to_string()).collect();
        for id in ids {
            let Some(t) = st.task(&id) else { continue };
            let task = failover_task(t, f);
            let asked_at = num(t, "quotaAskAt");
            let run_by = task.run_by.clone();
            match failover::pick_failover(&task, |e| rooms.of(&run_by, e), order) {
                failover::Decision::Move(to, back) => {
                    let why = rooms.why(&run_by, to);
                    self.move_for_quota(st, s, f, &id, Move { to, back, why: Some(&why), stale: None });
                }
                failover::Decision::Stay(why) if why == failover::NO_AUTO_ANTIGRAVITY => Self::note(st, &id, why),
                failover::Decision::Ask(to, back) if asked_at.is_none_or(|a| f.now - a > 6.0 * 3_600_000.0) => {
                    let back = back.map(|b| format!(" (back at {})", hhmm_utc(b))).unwrap_or_default();
                    self.actions.push(Action::AskMove { id: id.clone(), from: run_by.clone(), to: to.to_string() });
                    if let Some(t) = st.task_mut(&id) {
                        put_number(t, "quotaAskAt", f.now);
                        put_text(t, "note", &format!("{} is out of quota{back}; {} has quota: move it with \"Who does it\" (you picked this executor by hand).", executor_name(&run_by), executor_name(to)));
                    }
                }
                _ => {}
            }
        }
    }

    // Retries.

    /// A failed task goes back to the queue, at most twice (`retryLater`). The first retry goes to another executor
    /// that may take it. Call when the run's end is written, before [`Scheduler::ended`]; a full drive is the engine's
    /// own case.
    pub fn retry_later(&mut self, st: &mut State, s: &Settings, f: &Facts, id: &str, rooms: &Rooms, order: &failover::Settings) {
        if self.user_stops.remove(id) {
            return;
        }
        let Some(t) = st.task(id) else { return };
        let note = word(t, "note").to_string();
        let tries = num(t, "autoRetries").unwrap_or(0.0);
        let run_by = word(t, "runBy").to_string();
        if run_by == "gemini-chat" || word(t, "status") != "failed" || tries >= AUTO_RETRIES || !outcome::retryable(&note) || note.contains(NO_SEARCH_START) {
            return;
        }
        if tries == 0.0 && s.failover {
            let task = failover_task(t, f);
            let summary = word(t, "summary");
            if !task.sensitive && !key_refused(&format!("{note} {summary}")) {
                let mut open = rooms.rooms.clone();
                open.insert(run_by.clone(), failover::Room { open: false, relay: true, ..Default::default() });
                let mut waiting = task.clone();
                waiting.status = "waiting".into();
                if let failover::Decision::Move(to, _) = failover::pick_failover(&waiting, |e| open.get(e), order) {
                    if to != "antigravity" {
                        let reason: String = if note.is_empty() { "failed".into() } else { note.chars().take(160).collect() };
                        if let Some(t) = st.task_mut(id) {
                            put_number(t, "autoRetries", AUTO_RETRIES);
                        }
                        let why = format!("{} failed ({reason}); one retry here", executor_name(&run_by));
                        self.move_for_quota(st, s, f, id, Move { to, back: None, why: Some(&why), stale: None });
                        return;
                    }
                }
            }
        }
        let Some(t) = st.task_mut(id) else { return };
        let tries = tries + 1.0;
        put_number(t, "autoRetries", tries);
        put_text(t, "note", &format!("Failed: {} — back in the queue (try {} of {}).", note.chars().take(200).collect::<String>(), tries + 1.0, AUTO_RETRIES + 1.0));
        put_text(t, "status", if matches!(run_by.as_str(), "local" | "opus") { "queued" } else { "waiting" });
        unset(t, "endedAt");
        put_flag(t, "resultWritten", false);
        match run_by.as_str() {
            "codex" => self.pump_codex(st, s, f),
            "antigravity" => {
                // The retry starts as the first attempt did (owner, 28.12): the mark is spent when its run begins.
                if let Some(t) = st.task_mut(id) {
                    put_flag(t, "retryByItself", true);
                }
                self.tried.remove(id);
                self.make_ask(st, s, f, id, None, false);
            }
            _ => {}
        }
    }

    /// A server cut the run (`serverDropped`): it waits 2, 5 then 15 minutes and goes again. From the third cut
    /// `move_off` may give it to another executor (true when it did). The hand-off note is the engine's.
    pub fn server_dropped(&mut self, st: &mut State, id: &str, lane: &str, now: f64, move_off: impl FnOnce(&mut State) -> bool) {
        let Some(t) = st.task_mut(id) else { return };
        let tries = number(t, "serverDrops").unwrap_or(0.0) + 1.0;
        put_number(t, "serverDrops", tries);
        if tries >= SERVER_DROPS_BEFORE_MOVE && move_off(st) {
            if let Some(t) = st.task_mut(id) {
                unset(t, "serverDrops");
            }
            return;
        }
        let Some(t) = st.task_mut(id) else { return };
        if let Some(mins) = TRANSIENT_BACKOFF_MIN.get(tries as usize - 1) {
            put_text(t, "status", "deferred-quota");
            put_number(t, "retryAt", now + mins * 60_000.0);
            put_text(t, "note", &format!("שרת {lane} לא זמין — ננסה שוב בעוד {mins} דק' / {lane} server unavailable, retrying in {mins} min"));
            unset(t, "endedAt");
            return;
        }
        put_text(t, "status", "failed");
        put_text(t, "note", &format!("שרת {lane} חתך את המשימה {tries} פעמים ברצף — נעצרה לבדיקה / {lane}'s server cut this task {tries} times in a row: stopped for review."));
        unset(t, "retryAt");
        unset(t, "serverDrops");
    }
}

/// A refused key waits for the key; it is not the task's failure.
fn key_refused(said: &str) -> bool {
    let low = said.to_ascii_lowercase();
    let word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    let code = low.match_indices("401").any(|(i, _)| !word(low[..i].chars().next_back()) && !word(low[i + 3..].chars().next()));
    code || ["missing authorization", "refused the key", "unauthorized", "unauthorised"].iter().any(|w| low.contains(w))
}

/// The task's branch for its new executor; a pushed partial branch is kept (the next run continues from it).
fn rebranch(t: &mut Members, id: &str, run_by: &str, always: bool) {
    let partial = !text(t, "headSha").is_empty() && text(t, "branch").ends_with("-partial");
    if always || !partial {
        if let Ok(branch) = state::branch_for(id, text(t, "title"), run_by) {
            put_text(t, "branch", &branch);
        }
    }
}

/// Records where the task came from, with the executors it left before (the newest `keep`). Claude's pull (`reason`)
/// keeps a repeated one, a quota move does not.
fn moved_from(t: &mut Members, from: &str, now: f64, reason: Option<&str>, keep: usize) {
    let mut via = Vec::new();
    if let Some(m) = at(t, "movedFrom") {
        via = strings(m.get("via"));
        via.push(word(m, "from").to_string());
    }
    let mut seen = HashSet::new();
    via.retain(|x| (reason.is_some() || seen.insert(x.clone())) && x != from);
    via.drain(..via.len().saturating_sub(keep));
    let mut moved = vec![("from".to_string(), Value::text(from)), ("at".to_string(), Value::number(now))];
    moved.extend(reason.map(|r| ("reason".to_string(), Value::text(r))));
    if !via.is_empty() {
        moved.push(("via".into(), Value::Arr(via.into_iter().map(Value::Str).collect())));
    }
    set(t, "movedFrom", Value::Obj(moved));
}

/// A line in the task's history (the newest 30).
fn watch(t: &mut Members, now: f64, line: &str) {
    let mut log = match at(t, "watchLog") {
        Some(Value::Arr(rows)) => rows.clone(),
        _ => Vec::new(),
    };
    log.push(Value::Obj(vec![("at".into(), Value::number(now)), ("text".into(), Value::text(line))]));
    log.drain(..log.len().saturating_sub(30));
    set(t, "watchLog", Value::Arr(log));
}

// ---------------------------------------------------------------------------------------------------------------------
// The timers.

/// A look that is due.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tick {
    /// The lines, every 15 s while one has a task: follow the board, then [`Scheduler::pump`].
    Lines,
    /// A fetch of the inbox branch, then [`Scheduler::wake`].
    Sync,
    /// The work loop: [`Scheduler::close_window`], its own work, the failover, then [`Scheduler::wake`].
    Loop,
    /// The free-space look.
    Space,
}

/// The repeating timers (`start`, `ensureQueueTimer`).
#[derive(Debug, Default)]
pub struct Timers {
    next: [Option<f64>; 4],
}

impl Timers {
    /// The looks due now. A timer counts from when it was switched on; one that was off a while fires one look.
    pub fn due(&mut self, s: &Settings, lines_empty: bool, now: f64) -> Vec<Tick> {
        let on = s.repo && s.enabled && !s.paused;
        let every = [
            (Tick::Lines, (!lines_empty).then_some(LINE_TICK_MS)),
            (Tick::Sync, on.then_some(s.fetch_minutes.max(1.0) * 60_000.0)),
            (Tick::Loop, (on && s.loop_on).then_some(LOOP_TICK_MS)),
            (Tick::Space, s.repo.then_some(SPACE_TICK_MS)),
        ];
        let mut due = Vec::new();
        for (slot, (tick, period)) in self.next.iter_mut().zip(every) {
            match (period, *slot) {
                (None, _) => *slot = None,
                (Some(p), None) => *slot = Some(now + p),
                (Some(p), Some(at)) if at <= now => {
                    due.push(tick);
                    *slot = Some(now + p);
                }
                _ => {}
            }
        }
        due
    }

    /// When the next look is due.
    pub fn next_due(&self) -> Option<f64> {
        self.next.iter().flatten().copied().reduce(f64::min)
    }
}
