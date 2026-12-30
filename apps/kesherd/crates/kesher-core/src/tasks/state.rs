//! The changes of the task engine's state (WORK_PARTS TR3, K97): what each user action and answer writes into the queue
//! file, as packages/core's inbox-runner.ts (`enqueue`, `release`, `reassign`, `skip`, `unskip`, `markBuilt`, `set*`,
//! `queueAdd`, `queueRemove`, `answerRun`, the day counters), inbox-ids.ts and inbox-closed.ts make them: change both
//! together. `tests/task_state.rs` replays what the TypeScript writes, byte for byte.
//!
//! [`super::queue_file::QueueFile::transact`] runs a change under the file's lock and stamps `updatedAt`. Nothing here
//! starts a program, writes the task board or the inbox branch, or works out an executor, a category or a sensitivity:
//! the caller gives those and does the rest.

use std::collections::HashMap;

use super::api::QueueExecutor;
use super::gate::{self, ApprovalAsk, Decision, Remembered, RunAnswer, RunAsk, RunDecision, CLEARED_NOTE, EXPIRED_CLEARED_NOTE};
use super::outcome::{self, is_failure_status};
use super::queue::Lines;
use super::sensitivity::{self, Task};
use super::slug_table::SLUG_TABLE;
use super::views;
use crate::agent_rules::js_space;
use crate::json::Value;

/// How many tasks the list keeps (`MAX_TASKS`).
pub const MAX_TASKS: usize = 300;
/// How many closed ids the ledger keeps.
pub const MAX_CLOSED_IDS: usize = 5000;
/// How many built ids the ledger keeps.
pub const MAX_BUILT_IDS: usize = 2000;
/// A failed or partial task stays this long.
const KEEP_FAILED_MS: f64 = 30.0 * 86_400_000.0;
/// A closed task this young is dropped only when no older one is left.
const RECENT_MS: f64 = 3.0 * 86_400_000.0;
const DECISIONS_MAX: usize = 60;

const HELD_NOTE: &str = "Held: made from the work list to be estimated; it does not start until you press Release. / מוחזקת: לא תתחיל עד שתלחץ שחרר.";
const HELD_FIRST: &str = "The task is held: release it first. / המשימה מוחזקת: צריך קודם לשחרר אותה.";
const OPUS_WAIT_NOTE: &str = "Waiting for Claude: Claude's own agent takes it (it never runs by itself here).";
const CODEX_NOTE: &str = "Runs by itself with Codex on this PC (your ChatGPT plan; code tasks without sensitive content).";
const GEMINI_CODE_NOTE: &str = "Runs by itself with your free Gemini key (S/M code tasks, no sensitive content).";
const GEMINI_NOTE: &str = "Runs by itself with the free Gemini key.";
const LOCAL_NOTE: &str = "Self-work takes it from the task board.";
const GHOSTCLI_NOTE: &str = "Runs on GhostCLI (its models, no sensitive content).";
const REMOVED_NOTE: &str = "Taken out of the queue; add it again when you want it.";

/// Why a change is refused: the HTTP status and the words the app answers with.
#[derive(Debug, Clone, PartialEq)]
pub struct Refusal {
    /// The status.
    pub code: u16,
    /// The words.
    pub error: String,
}

impl Refusal {
    /// A refusal.
    pub fn new(code: u16, error: &str) -> Refusal {
        Refusal { code, error: error.to_string() }
    }
}

pub(super) type Members = Vec<(String, Value)>;

pub(super) fn at<'a>(members: &'a Members, key: &str) -> Option<&'a Value> {
    members.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

/// Sets a member as an assignment does: in its place, or at the end.
pub(super) fn set(members: &mut Members, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(slot) => slot.1 = value,
        None => members.push((key.to_string(), value)),
    }
}

pub(super) fn unset(members: &mut Members, key: &str) {
    members.retain(|(k, _)| k != key);
}

pub(super) fn text<'a>(members: &'a Members, key: &str) -> &'a str {
    at(members, key).and_then(Value::as_str).unwrap_or_default()
}

pub(super) fn number(members: &Members, key: &str) -> Option<f64> {
    at(members, key).and_then(Value::as_f64)
}

pub(super) fn flag(members: &Members, key: &str) -> bool {
    matches!(at(members, key), Some(Value::Bool(true)))
}

pub(super) fn put_text(members: &mut Members, key: &str, value: &str) {
    set(members, key, Value::text(value));
}

pub(super) fn put_number(members: &mut Members, key: &str, value: f64) {
    set(members, key, Value::number(value));
}

pub(super) fn put_flag(members: &mut Members, key: &str, value: bool) {
    set(members, key, Value::Bool(value));
}

/// An object member of the file, made when it is not an object.
fn object_in<'a>(members: &'a mut Members, key: &str) -> Option<&'a mut Members> {
    if !matches!(at(members, key), Some(Value::Obj(_))) {
        set(members, key, Value::Obj(Vec::new()));
    }
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, Value::Obj(inner))) => Some(inner),
        _ => None,
    }
}

fn strings(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

fn string_list(items: Vec<String>) -> Value {
    Value::Arr(items.into_iter().map(Value::Str).collect())
}

/// The UTC day of a time, `YYYY-MM-DD`.
pub fn day(now: f64) -> String {
    kesher_base::date::iso(now).chars().take(10).collect()
}

fn ended(status: &str) -> bool {
    matches!(status, "done" | "partial" | "failed" | "declined" | "deferred-quota" | "skipped")
}

fn runnable(status: &str) -> bool {
    matches!(status, "waiting" | "failed" | "partial" | "deferred-quota")
}

fn going(status: &str) -> bool {
    matches!(status, "running" | "needs-approval")
}

/// Executors whose new task waits for them (`waiting`); the others' is `queued`.
fn waits(run_by: &str) -> bool {
    matches!(run_by, "antigravity" | "gemini" | "opencode" | "ghostcli" | "gemini-code" | "claude" | "codex")
}

fn claude_note(ask_run: bool) -> &'static str {
    if ask_run {
        "Claude Code runs it on this PC after your Run (uses the same limits as your Claude app)."
    } else {
        "Claude Code runs it on this PC by itself (uses the same limits as your Claude app)."
    }
}

/// The word in a branch name (`slugOf`).
pub fn slug_of(title: &str) -> String {
    let mut out = String::new();
    let dash = |out: &mut String, c: char| {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    };
    for c in title.to_lowercase().chars() {
        let code = u32::from(c);
        let row = SLUG_TABLE.partition_point(|&(start, _, _)| start <= code).checked_sub(1).map(|i| SLUG_TABLE[i]);
        match row {
            Some((start, len, word)) if code - start < len => {
                // A run of more than one holds one character, rising with the code point.
                let step = if len > 1 { code - start } else { 0 };
                for w in word.chars() {
                    dash(&mut out, char::from_u32(u32::from(w) + step).unwrap_or('-'));
                }
            }
            _ => dash(&mut out, c),
        }
    }
    let cut: String = out.trim_matches('-').chars().take(30).collect();
    let cut = cut.trim_end_matches('-');
    if cut.is_empty() { "task".to_string() } else { cut.to_string() }
}

fn valid_branch(name: &str) -> bool {
    let first = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    name.len() <= 100
        && name.starts_with(first)
        && name.chars().all(|c| first(c) || "._/-".contains(c))
        && !["..", "//", "/."].iter().any(|bad| name.contains(bad))
        && !["/", ".", ".lock"].iter().any(|bad| name.ends_with(bad))
}

/// The work branch of a task (`branchFor`).
pub fn branch_for(id: &str, title: &str, run_by: &str) -> Result<String, Refusal> {
    let prefix = match run_by {
        "antigravity" => "agy",
        "opencode" => "ocgo",
        "ghostcli" => "gcli",
        "gemini-code" => "gcode",
        "gemini-chat" => "gem",
        "claude" => "claude",
        "codex" => "codex",
        "local" => "local",
        "gemini" => "gemini",
        _ => "helper",
    };
    let name = format!("{prefix}/{id}-{}", slug_of(title));
    if valid_branch(&name) { Ok(name) } else { Err(Refusal::new(500, "Bad branch name.")) }
}

/// Whether a path or glob of a request is a plain relative one (`validCodePath`).
pub fn valid_code_path(p: &str) -> bool {
    let plain = |c: char| c.is_ascii_alphanumeric() || "_@+.*/-".contains(c);
    (1..=120).contains(&p.len())
        && p.chars().all(plain)
        && !p.starts_with('/')
        && !p.split('/').any(|s| matches!(s, ".." | "." | "") || s.eq_ignore_ascii_case(".git"))
}

/// The note of "already built": one line, at most 200 UTF-16 units (`cleanBuiltNote`).
pub fn clean_built_note(input: &str) -> Option<String> {
    let flat: String = input.chars().map(|c| if c < ' ' || c == '\u{7f}' { ' ' } else { c }).collect();
    let words: Vec<&str> = flat.split(js_space).filter(|w| !w.is_empty()).collect();
    let joined = words.join(" ");
    let mut units = 0;
    let cut: String = joined.chars().take_while(|c| {
        units += c.len_utf16();
        units <= 200
    }).collect();
    Some(cut.trim_matches(js_space).to_string()).filter(|s| !s.is_empty())
}

/// The highest number used on a day (`YYYYMMDD`) among ids shaped `x-<day>-<n>` (`maxIdOfDay`).
pub fn max_id_of_day<'a>(day: &str, ids: impl Iterator<Item = &'a str>) -> u64 {
    ids.filter_map(|id| {
        let mut chars = id.chars();
        if !chars.next()?.is_ascii_lowercase() {
            return None;
        }
        let n = chars.as_str().strip_prefix('-')?.strip_prefix(day)?.strip_prefix('-')?;
        if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        // Past what a number holds exactly, no id is real.
        n.parse::<u64>().ok().filter(|n| *n < 1 << 53)
    })
    .max()
    .unwrap_or(0)
}

/// Stamps why a task did not succeed (`stampFailure`).
fn stamp_failure(t: &mut Members, now: f64) {
    let status = text(t, "status").to_string();
    if status == "done" {
        return unset(t, "failure");
    }
    let started = number(t, "startedAt").unwrap_or(0.0);
    let seen = at(t, "failure").and_then(|f| f.get("at")).and_then(Value::as_f64);
    if !is_failure_status(&status) || seen.is_some_and(|at| at >= started) {
        return;
    }
    let list = |key: &str| match at(t, key) {
        Some(Value::Arr(items)) => items.clone(),
        _ => Vec::new(),
    };
    let word = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::to_string);
    let input = outcome::FailureInput {
        status,
        note: text(t, "note").to_string(),
        steps: list("stepLog").iter().map(|s| outcome::Step { code: word(s, "code"), reason: word(s, "reason") }).collect(),
        checks: list("checks").iter().map(|c| outcome::Check { name: word(c, "name").unwrap_or_default(), ok: matches!(c.get("ok"), Some(Value::Bool(true))) }).collect(),
        files: list("files").len(),
        pushed: flag(t, "pushed"),
        http: None,
    };
    let Some(f) = outcome::classify_failure(&input) else { return };
    let Some((_, he, en)) = views::hint(f.code) else { return };
    let mut members = vec![("side".to_string(), Value::text(f.side)), ("code".to_string(), Value::text(f.code))];
    if let Some(d) = f.detail {
        members.push(("detail".to_string(), Value::Str(d)));
    }
    members.push(("hint".to_string(), Value::Obj(vec![("he".to_string(), Value::text(he)), ("en".to_string(), Value::text(en))])));
    members.push(("at".to_string(), Value::number(now)));
    set(t, "failure", Value::Obj(members));
}

fn sensitivity_task(t: &Members) -> Task {
    let s = |key: &str| text(t, key).to_string();
    let mark = at(t, "sensitivity").and_then(|m| {
        let level = m.get("level").and_then(Value::as_str).filter(|l| matches!(*l, "clean" | "sensitive"))?;
        let Some(Value::Arr(reasons)) = m.get("reasons") else { return None };
        let reasons: Option<Vec<String>> = reasons.iter().map(|r| r.as_str().map(str::to_string)).collect();
        Some(sensitivity::Sensitivity { sensitive: level == "sensitive", reasons: reasons? })
    });
    Task {
        kind: s("kind"),
        risk: s("risk"),
        allowed_paths: strings(at(t, "allowedPaths")),
        title: s("title"),
        goal: s("goal"),
        read_first: s("readFirst"),
        acceptance: s("acceptance"),
        out_of_scope: s("outOfScope"),
        size: s("size"),
        max_files: number(t, "maxFiles"),
        sensitivity: mark,
    }
}

/// A new task, as the caller parsed, routed and marked it.
pub struct NewTask<'a> {
    /// The members of the parsed spec, in order (`InboxTaskSpec`, its `category` set).
    pub spec: &'a Value,
    /// The mark (`{level, reasons}`).
    pub sensitivity: Value,
    /// The executor after routing.
    pub run_by: &'a str,
    /// Made to be estimated: it waits for Release.
    pub held: bool,
    /// The task board's item, when one was made.
    pub board_id: Option<&'a str>,
    /// Settings > Task inbox > Claude Code asks before a run.
    pub ask_run: bool,
    /// Instead of the executor's usual note (OpenCode Go's model, or why Antigravity was passed over).
    pub note: Option<&'a str>,
}

/// What `reassign` needs to know besides the task.
pub struct Reassign<'a> {
    /// The new executor.
    pub to: &'a str,
    /// A done task is run again on purpose.
    pub again: bool,
    /// Whether this KesherAI has Codex.
    pub has_codex: bool,
    /// Settings > Codex takes heavy tasks too.
    pub take_heavy: bool,
    /// Whether the new executor offers the task's picked model.
    pub keeps_model: bool,
    /// Settings > Claude Code asks before a run.
    pub ask_run: bool,
    /// OpenCode Go's note, when it is the new executor.
    pub opencode_note: &'a str,
}

/// What "Add to queue" leaves the caller to do.
#[derive(Debug, Clone, PartialEq)]
pub enum Queued {
    /// The task's executor takes it by itself: start its pump.
    Pump(String),
    /// It joins this line: check it can run, add it, then [`State::queued_at`].
    Line(QueueExecutor),
}

/// What an answered Run ask leaves the caller to do.
#[derive(Debug, Clone, PartialEq)]
pub enum RunFollow {
    /// Nothing more.
    None,
    /// Run this task, approved by the answerer.
    Run(String),
    /// Hand this local task to the board.
    HandToLocal(String),
    /// Ask about the next of this line; this is the title of the task that ended.
    AskNext(String, QueueExecutor),
}

/// One day's counter of the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Day {
    /// Antigravity (`today`).
    Today,
    /// Claude Code.
    Claude,
    /// Codex.
    Codex,
    /// Gemini code.
    GeminiCode,
    /// GhostCLI.
    Ghostcli,
    /// OpenCode Go.
    Opencode,
    /// Gemini chat.
    GeminiChat,
}

impl Day {
    fn key(self) -> &'static str {
        match self {
            Day::Today => "today",
            Day::Claude => "claude",
            Day::Codex => "codex",
            Day::GeminiCode => "geminiCode",
            Day::Ghostcli => "ghostcli",
            Day::Opencode => "opencode",
            Day::GeminiChat => "geminiChat",
        }
    }

    /// What a new day keeps.
    fn keeps(self) -> Option<&'static str> {
        match self {
            Day::Claude | Day::Codex => Some("until"),
            Day::GeminiCode | Day::Ghostcli | Day::Opencode => Some("modelUntil"),
            Day::Today | Day::GeminiChat => None,
        }
    }
}

/// The saved state: the queue file's members.
#[derive(Debug, Clone, PartialEq)]
pub struct State {
    members: Members,
    /// The executors' tasks: the `tasks` array, held apart while the state is edited.
    tasks: Vec<Value>,
    tasks_at: usize,
}

impl State {
    /// The state of the file's members and its `tasks`, which were at place `tasks_at`.
    pub(crate) fn new(mut members: Members, tasks: Vec<Value>, tasks_at: usize) -> State {
        if at(&members, "today").is_none() {
            let empty = vec![("date".to_string(), Value::text("")), ("used".to_string(), Value::number(0.0))];
            members.push(("today".to_string(), Value::Obj(empty)));
        }
        State { members, tasks, tasks_at }
    }

    /// The whole file's value.
    pub(crate) fn into_value(mut self) -> Value {
        let at = self.tasks_at.min(self.members.len());
        self.members.insert(at, ("tasks".to_string(), Value::Arr(self.tasks)));
        Value::Obj(self.members)
    }

    /// What counts as a change of each task (`changeSigOf`).
    pub(crate) fn signatures(&self) -> HashMap<String, String> {
        self.tasks.iter().filter_map(|t| t.get("id").and_then(Value::as_str).map(|id| (id.to_string(), signature(t)))).collect()
    }

    /// Writes `updatedAt` on the tasks that changed since `before`, as every save of the runner does.
    pub(crate) fn stamp(&mut self, before: &HashMap<String, String>, now: f64) {
        for t in &mut self.tasks {
            let sig = signature(t);
            let Value::Obj(members) = t else { continue };
            if before.get(text(members, "id")) != Some(&sig) {
                put_number(members, "updatedAt", now);
            }
        }
    }

    /// The file's other members and the tasks, for the engine's start-up recovery and its new-task list.
    pub(super) fn parts(&mut self) -> (&mut Members, &mut Vec<Value>) {
        (&mut self.members, &mut self.tasks)
    }

    /// The tasks, in the file's order.
    pub fn tasks(&self) -> &[Value] {
        &self.tasks
    }

    fn position(&self, id: &str) -> Option<usize> {
        self.tasks.iter().position(|t| t.get("id").and_then(Value::as_str) == Some(id))
    }

    /// One task, for the scheduler ([`super::schedule`]).
    pub(super) fn task(&self, id: &str) -> Option<&Value> {
        self.position(id).map(|i| &self.tasks[i])
    }

    /// One task's members, to change them.
    pub(super) fn task_mut(&mut self, id: &str) -> Option<&mut Members> {
        self.find(id).ok()
    }

    /// A member of the file (`quota`, `familyUntil`, `limits`).
    pub(super) fn member(&self, key: &str) -> Option<&Value> {
        at(&self.members, key)
    }

    /// Sets a member of the file (`models`).
    pub(super) fn set_member(&mut self, key: &str, value: Value) {
        set(&mut self.members, key, value);
    }

    /// An object member of the file, to change it.
    pub(super) fn member_object(&mut self, key: &str) -> Option<&mut Members> {
        object_in(&mut self.members, key)
    }

    /// One task's members, or "No such task.".
    fn find(&mut self, id: &str) -> Result<&mut Members, Refusal> {
        let at = self.position(id).ok_or_else(|| Refusal::new(404, "No such task."))?;
        match &mut self.tasks[at] {
            Value::Obj(members) => Ok(members),
            _ => Err(Refusal::new(404, "No such task.")),
        }
    }

    // Day counts.

    /// A day's counters, started afresh on a new UTC day.
    fn day_of(&mut self, which: Day, now: f64) -> Option<&mut Members> {
        let date = day(now);
        let current = at(&self.members, which.key());
        if current.and_then(|c| c.get("date")).and_then(Value::as_str) != Some(&date) {
            let kept = which.keeps().and_then(|k| current.and_then(|c| c.get(k)).filter(|v| v.as_f64() != Some(0.0) && **v != Value::Null).map(|v| (k.to_string(), v.clone())));
            let mut fresh = vec![("date".to_string(), Value::Str(date)), ("used".to_string(), Value::number(0.0))];
            fresh.extend(kept);
            set(&mut self.members, which.key(), Value::Obj(fresh));
        }
        object_in(&mut self.members, which.key())
    }

    /// Today's count of runs.
    pub fn used(&mut self, which: Day, now: f64) -> f64 {
        self.day_of(which, now).and_then(|d| number(d, "used")).unwrap_or(0.0)
    }

    /// Adds to a day's `used`, `tokens` or `cacheRead`.
    pub fn count(&mut self, which: Day, field: &str, by: f64, now: f64) {
        if let Some(d) = self.day_of(which, now) {
            let n = number(d, field).unwrap_or(0.0) + by;
            put_number(d, field, n);
        }
    }

    /// Adds to a free service's count for today; a stop that has not ended stays over a new day.
    pub fn count_free(&mut self, service: &str, by: f64, now: f64) {
        let date = day(now);
        let Some(all) = object_in(&mut self.members, "free") else { return };
        let cur = at(all, service);
        let until = cur.and_then(|c| c.get("until")).and_then(Value::as_f64).filter(|u| *u != 0.0);
        if cur.and_then(|c| c.get("date")).and_then(Value::as_str) != Some(&date) {
            let mut fresh = vec![("date".to_string(), Value::Str(date)), ("used".to_string(), Value::number(0.0))];
            fresh.extend(until.filter(|u| *u > now).map(|u| ("until".to_string(), Value::number(u))));
            set(all, service, Value::Obj(fresh));
        }
        if let Some(d) = object_in(all, service) {
            if number(d, "until").is_some_and(|u| u <= now) {
                unset(d, "until");
            }
            let n = number(d, "used").unwrap_or(0.0) + by;
            put_number(d, "used", n);
        }
    }

    /// One message to Antigravity counted against today's cap (`answerMessage`); false when the cap is reached.
    pub fn count_message(&mut self, cap: f64, now: f64) -> bool {
        if self.used(Day::Today, now) >= cap {
            return false;
        }
        self.count(Day::Today, "used", 1.0, now);
        true
    }

    // Ids and the ledgers.

    /// The next new task id, with its counter saved (`nextTaskId`).
    pub fn next_task_id(&mut self, now: f64) -> String {
        let date = day(now).replace('-', "");
        let seq = at(&self.members, "idSeq");
        let base = seq.filter(|s| s.get("day").and_then(Value::as_str) == Some(&date)).and_then(|s| s.get("n")).and_then(Value::as_f64).map_or(0, |n| n as u64);
        let closed = strings(at(&self.members, "closedIds"));
        let known = self.tasks.iter().filter_map(|t| t.get("id").and_then(Value::as_str)).chain(closed.iter().map(String::as_str));
        let n = base.max(max_id_of_day(&date, known)).saturating_add(1);
        let next = vec![("day".to_string(), Value::text(&date)), ("n".to_string(), Value::number(n as f64))];
        set(&mut self.members, "idSeq", Value::Obj(next));
        format!("r-{date}-{n:02}")
    }

    /// Adds ids to the closed ledger: no repeats, newest last (`rememberClosed`).
    pub fn remember_closed<'a>(&mut self, ids: impl IntoIterator<Item = &'a str>) {
        let mut ledger = strings(at(&self.members, "closedIds"));
        let mut seen: std::collections::HashSet<String> = ledger.iter().cloned().collect();
        ledger.extend(ids.into_iter().filter(|id| seen.insert((*id).to_string())).map(str::to_string));
        ledger.drain(..ledger.len().saturating_sub(MAX_CLOSED_IDS));
        set(&mut self.members, "closedIds", string_list(ledger));
    }

    /// Puts a task's id last in the ledger of built tasks.
    pub fn remember_built(&mut self, id: &str) {
        let mut ledger = strings(at(&self.members, "builtIds"));
        ledger.retain(|x| x != id);
        ledger.push(id.to_string());
        ledger.drain(..ledger.len().saturating_sub(MAX_BUILT_IDS));
        set(&mut self.members, "builtIds", string_list(ledger));
    }

    /// Whether a task is already built: the ledger, or a done line of the work list that names it (`alreadyBuilt`).
    pub fn already_built(&self, id: &str, title: &str, work_list: Option<&str>) -> bool {
        if strings(at(&self.members, "builtIds")).iter().any(|x| x == id) {
            return true;
        }
        let title = title.trim_matches(js_space).to_lowercase();
        let long = title.encode_utf16().count() >= 12;
        let id = id.to_lowercase();
        work_list.unwrap_or_default().split('\n').filter(|l| l.contains('✅')).map(str::to_lowercase).any(|l| l.contains(&id) || (long && l.contains(&title)))
    }

    /// `trimTasks`: [`Self::cap_tasks`], but a task whose result is not written stays, over the cap: it never leaves
    /// without a record (a hub task's is the hub's).
    pub fn trim(&mut self, now: f64) {
        self.cap_where(now, |t| t.get("resultWritten") == Some(&Value::Bool(true)) || t.get("from").and_then(Value::as_str) == Some("hub"));
    }

    /// Keeps the list to [`MAX_TASKS`]: the oldest closed tasks leave first, their ids to the ledger (`capTasks`).
    pub fn cap_tasks(&mut self, now: f64) {
        self.cap_where(now, |_| true);
    }

    /// [`Self::cap_tasks`], dropping of the chosen tasks only those `may` lets go.
    fn cap_where(&mut self, now: f64, may: impl Fn(&Value) -> bool) {
        let mut over = self.tasks.len().saturating_sub(MAX_TASKS);
        if over == 0 {
            return;
        }
        let info: Vec<(bool, bool, f64)> = self
            .tasks
            .iter()
            .map(|t| {
                let status = t.get("status").and_then(Value::as_str).unwrap_or_default();
                let when = t.get("endedAt").and_then(Value::as_f64).or_else(|| t.get("addedAt").and_then(Value::as_f64)).unwrap_or(0.0);
                (ended(status) && status != "deferred-quota", matches!(status, "failed" | "partial"), when)
            })
            .collect();
        let mut drop = vec![false; self.tasks.len()];
        for pass in 0..3 {
            for (i, &(closed, unfinished, when)) in info.iter().enumerate() {
                if over == 0 {
                    break;
                }
                let rank = if unfinished { 1 } else if when > now - RECENT_MS { 2 } else { 0 };
                if closed && !(unfinished && when > now - KEEP_FAILED_MS) && rank == pass && !drop[i] {
                    drop[i] = true;
                    over -= 1;
                }
            }
        }
        let mut gone = Vec::new();
        let mut i = 0;
        self.tasks.retain(|t| {
            let out = drop[i] && may(t);
            i += 1;
            if out {
                gone.extend(t.get("id").and_then(Value::as_str).map(str::to_string));
            }
            !out
        });
        if !gone.is_empty() {
            self.remember_closed(gone.iter().map(String::as_str));
        }
    }

    // The tasks.

    /// Adds a task (`enqueue`); one whose id is already there stays as it is. The task's id.
    pub fn add(&mut self, new: NewTask, now: f64) -> Result<String, Refusal> {
        let Value::Obj(spec) = new.spec else { return Err(Refusal::new(400, "A task needs a title and a goal.")) };
        let mut t = spec.clone();
        let id = text(&t, "id").to_string();
        if id.is_empty() {
            return Err(Refusal::new(400, "A task needs an id."));
        }
        let run_by = new.run_by;
        let branch = branch_for(&id, text(&t, "title"), run_by)?;
        if self.position(&id).is_some() {
            return Ok(id);
        }
        let research = text(&t, "kind") == "research";
        set(&mut t, "sensitivity", new.sensitivity);
        put_number(&mut t, "addedAt", now);
        put_text(&mut t, "runBy", run_by);
        put_text(&mut t, "branch", &branch);
        put_text(&mut t, "status", if waits(run_by) { "waiting" } else { "queued" });
        let usual = match run_by {
            "claude" => Some(claude_note(new.ask_run)),
            "codex" => Some(CODEX_NOTE),
            "opus" => Some(OPUS_WAIT_NOTE),
            "local" => Some(LOCAL_NOTE),
            "gemini" => Some(GEMINI_NOTE),
            "gemini-code" => Some(GEMINI_CODE_NOTE),
            "ghostcli" if research => Some("GhostCLI writes this research by itself (no sensitive content)."),
            "ghostcli" => Some(GHOSTCLI_NOTE),
            _ => None,
        };
        if let Some(note) = new.note.or(usual) {
            put_text(&mut t, "note", note);
        }
        if new.held {
            put_flag(&mut t, "held", true);
            put_text(&mut t, "status", "held");
            put_text(&mut t, "note", HELD_NOTE);
        } else if let Some(board) = new.board_id {
            put_text(&mut t, "boardId", board);
        }
        self.tasks.push(Value::Obj(t));
        self.trim(now);
        Ok(id)
    }

    /// Releases a held task to its executor's usual waiting state (`release`).
    pub fn release(&mut self, id: &str, ask_run: bool) -> Result<(), Refusal> {
        let t = self.find(id)?;
        if text(t, "status") != "held" {
            return Err(Refusal::new(409, "The task is not held."));
        }
        unset(t, "held");
        let run_by = text(t, "runBy").to_string();
        put_text(t, "status", if matches!(run_by.as_str(), "local" | "opus") { "queued" } else { "waiting" });
        if run_by == "claude" {
            put_text(t, "note", claude_note(ask_run));
        } else {
            unset(t, "note");
        }
        Ok(())
    }

    /// `high` or `low`; anything else is normal (`setPriority`).
    pub fn set_priority(&mut self, id: &str, priority: &str) -> Result<(), Refusal> {
        let t = self.find(id)?;
        match priority {
            "high" | "low" => put_text(t, "priority", priority),
            _ => unset(t, "priority"),
        }
        Ok(())
    }

    /// Sets a category by hand, or with `category` empty goes back to `guess` (`setCategory`; the caller checked that
    /// it is a category).
    pub fn set_category(&mut self, id: &str, category: &str, guess: &str) -> Result<(), Refusal> {
        let t = self.find(id)?;
        if category.is_empty() {
            unset(t, "categoryManual");
            put_text(t, "category", guess);
        } else {
            put_text(t, "category", category);
            put_flag(t, "categoryManual", true);
        }
        Ok(())
    }

    /// "Only this executor" (`setOnlyThis`).
    pub fn set_only_this(&mut self, id: &str, on: bool) -> Result<(), Refusal> {
        let t = self.find(id)?;
        if on {
            put_flag(t, "onlyThis", true);
        } else {
            unset(t, "onlyThis");
        }
        Ok(())
    }

    /// Changes which files a task may change, only between runs and only inside the settings' `allowed`
    /// (`setAllowedPaths`). `mark` is the task's sensitivity with the new paths.
    pub fn set_allowed_paths(&mut self, id: &str, paths: &[String], allowed: &[String], busy: bool, mark: Value) -> Result<(), Refusal> {
        let t = self.find(id)?;
        let between = matches!(text(t, "status"), "waiting" | "queued" | "failed" | "partial" | "deferred-quota" | "held");
        if busy || !between {
            return Err(Refusal::new(409, "The paths can be changed only between runs."));
        }
        if matches!(text(t, "kind"), "research" | "design") {
            return Err(Refusal::new(400, "The paths of a research or design task are fixed."));
        }
        let mut own: Vec<String> = Vec::new();
        for p in paths.iter().map(|p| p.trim_matches(js_space)).filter(|p| !p.is_empty()) {
            if !own.iter().any(|x| x == p) {
                own.push(p.to_string());
            }
        }
        if own.is_empty() || own.len() > 20 {
            return Err(Refusal::new(400, "Give 1 to 20 paths."));
        }
        let inside = |p: &String| {
            // A run of stars stands for one name, as `p.replace(/\*+/g, "x")` reads it.
            let mut star = false;
            let plain: String = p.chars().filter_map(|c| (!(std::mem::replace(&mut star, c == '*') && c == '*')).then_some(if c == '*' { 'x' } else { c })).collect();
            valid_code_path(p) && crate::automerge_policy::allows(&plain, allowed)
        };
        if !own.iter().all(inside) {
            return Err(Refusal::new(400, "A path is not a plain relative path inside the allowed paths."));
        }
        set(t, "allowedPaths", string_list(own));
        set(t, "sensitivity", mark);
        Ok(())
    }

    /// Picks the task's model (`setModel`): `model` as the caller resolved it, `None` for the default.
    pub fn set_model(&mut self, id: &str, model: Option<&str>) -> Result<(), Refusal> {
        let t = self.find(id)?;
        if going(text(t, "status")) {
            return Err(Refusal::new(409, "The task is running; its model cannot change now."));
        }
        match model.filter(|m| !m.is_empty()) {
            Some(m) => put_text(t, "model", m),
            None => unset(t, "model"),
        }
        Ok(())
    }

    /// Moves a task to another executor (`reassign`, "Who does it"). The caller takes it out of its line and opens its
    /// board item again.
    pub fn reassign(&mut self, id: &str, o: Reassign) -> Result<(), Refusal> {
        let t = self.find(id)?;
        let (to, status) = (o.to, text(t, "status").to_string());
        let no = |error: &str| Err(Refusal::new(409, error));
        if going(&status) {
            return no("Stop it first.");
        }
        if status == "held" {
            return no(HELD_FIRST);
        }
        if matches!(status.as_str(), "done" | "partial") && !o.again {
            return no("It is done.");
        }
        let research = text(t, "kind") == "research";
        let facts = sensitivity_task(t);
        match to {
            "gemini" if !research => return no("Free Gemini does only research tasks."),
            "opencode" if research => return no("OpenCode Go does only code tasks."),
            "ghostcli" => {
                if let Err(why) = sensitivity::safe_for_relay(&facts) {
                    return no(&format!("Not for GhostCLI: {why}"));
                }
            }
            "gemini-code" => {
                if research {
                    return no("Gemini code does only code tasks.");
                }
                let size = sensitivity::task_size(&facts);
                let sized = Task { size, ..facts.clone() };
                if let Err(why) = sensitivity::safe_for_training(&sized, &["S", "M"]) {
                    return no(&format!("Not for Gemini code: {why}"));
                }
            }
            "claude" if research => return no("Claude Code here does only code tasks."),
            "codex" => {
                if !o.has_codex {
                    return no("Codex is not available in this KesherAI.");
                }
                if let Err(why) = sensitivity::codex_may_take(&facts, o.take_heavy) {
                    return no(&format!("Not for Codex: {}", why.why));
                }
            }
            _ => {}
        }
        let branch = text(t, "branch");
        let resumes = !text(t, "headSha").is_empty() && branch.ends_with("-partial") && matches!(to, "opencode" | "ghostcli" | "gemini-code" | "antigravity" | "claude" | "codex");
        let next_branch = if resumes { None } else { Some(branch_for(id, text(t, "title"), to)?) };
        unset(t, "unqueued");
        unset(t, "boardState");
        put_text(t, "runBy", to);
        put_text(t, "executor", to);
        unset(t, "moves");
        if !o.keeps_model {
            unset(t, "model");
        }
        unset(t, "retryAt");
        unset(t, "failure");
        let refused_elsewhere = at(t, "lastFail").and_then(|f| f.get("note")).and_then(Value::as_str).is_some_and(privacy_blocked);
        if matches!(to, "claude" | "opus" | "local") && refused_elsewhere {
            unset(t, "lastFail");
        }
        put_text(t, "status", if waits(to) { "waiting" } else { "queued" });
        if let Some(b) = next_branch {
            put_text(t, "branch", &b);
        }
        unset(t, "endedAt");
        unset(t, "runAsk");
        put_flag(t, "resultWritten", false);
        let note = match to {
            "ghostcli" => GHOSTCLI_NOTE,
            "gemini-code" => GEMINI_CODE_NOTE,
            "codex" => CODEX_NOTE,
            "claude" => claude_note(o.ask_run),
            "opencode" => o.opencode_note,
            "gemini" => GEMINI_NOTE,
            "local" => LOCAL_NOTE,
            "opus" => OPUS_WAIT_NOTE,
            _ => "Antigravity runs it after your Run.",
        };
        put_text(t, "note", note);
        Ok(())
    }

    /// Skips a waiting task (`skip`). The caller takes it out of its line, blocks its board item and writes its result.
    pub fn skip(&mut self, id: &str, note: &str, now: f64) -> Result<(), Refusal> {
        let t = self.find(id)?;
        let status = text(t, "status");
        if going(status) {
            return Err(Refusal::new(409, "Stop it first."));
        }
        if ended(status) && !matches!(status, "deferred-quota" | "failed") {
            return Err(Refusal::new(409, "It has already ended."));
        }
        put_text(t, "status", "skipped");
        put_number(t, "endedAt", now);
        put_text(t, "note", note);
        unset(t, "runAsk");
        put_flag(t, "resultWritten", false);
        Ok(())
    }

    /// Takes a skipped task back (`unskip`).
    pub fn unskip(&mut self, id: &str) -> Result<(), Refusal> {
        let t = self.find(id)?;
        if text(t, "status") != "skipped" {
            return Err(Refusal::new(409, "It is not skipped."));
        }
        let held = flag(t, "held");
        put_text(t, "status", if held { "held" } else { "waiting" });
        unset(t, "endedAt");
        unset(t, "note");
        if held {
            put_text(t, "note", HELD_NOTE);
        }
        put_flag(t, "resultWritten", false);
        Ok(())
    }

    /// Ends a task as already built (`markBuilt`). The caller takes it out of its line, closes its board item and writes
    /// its result.
    pub fn mark_built(&mut self, id: &str, note: Option<&str>, now: f64) -> Result<(), Refusal> {
        let t = self.find(id)?;
        let status = text(t, "status");
        if going(status) {
            return Err(Refusal::new(409, "Stop it first."));
        }
        if matches!(status, "done" | "declined" | "skipped") {
            return Err(Refusal::new(409, "It has already ended."));
        }
        let clean = note.and_then(clean_built_note);
        put_text(t, "status", "done");
        put_number(t, "endedAt", now);
        let mut built = vec![("at".to_string(), Value::number(now))];
        built.extend(clean.as_ref().map(|n| ("note".to_string(), Value::text(n))));
        set(t, "built", Value::Obj(built));
        put_text(t, "note", &clean.map_or("Already built.".to_string(), |n| format!("Already built: {n}")));
        unset(t, "queuedByUser");
        unset(t, "runAsk");
        unset(t, "retryAt");
        put_flag(t, "resultWritten", false);
        Ok(())
    }

    /// The task's result file is on the inbox branch.
    pub fn result_written(&mut self, id: &str) -> Result<(), Refusal> {
        put_flag(self.find(id)?, "resultWritten", true);
        Ok(())
    }

    /// Stamps the failure of every ended task that has none, as the runner does when it loads the file.
    pub fn backfill_failures(&mut self, now: f64) {
        for t in &mut self.tasks {
            let Value::Obj(members) = t else { continue };
            if at(members, "failure").is_some() || !is_failure_status(text(members, "status")) {
                continue;
            }
            let last = at(members, "lastFail").and_then(|f| f.get("at")).and_then(Value::as_f64);
            let when = number(members, "endedAt").or(last).unwrap_or(now);
            stamp_failure(members, when);
        }
    }

    // The lines.

    /// "Add to queue" (`queueAdd`), up to the line itself. `claude_running`: a Claude Code run is going.
    pub fn queue_add(&mut self, id: &str, by: &str, claude_running: bool) -> Result<Queued, Refusal> {
        let i = self.position(id).ok_or_else(|| Refusal::new(404, "No such task."))?;
        if by.is_empty() {
            return Err(Refusal::new(403, "Only your paired phone or this computer can queue a task."));
        }
        let t = self.find(id)?;
        let held = flag(t, "unqueued");
        unset(t, "unqueued");
        let run_by = text(t, "runBy").to_string();
        let status = text(t, "status").to_string();
        if held && run_by == "gemini" {
            unset(t, "note");
            return Ok(Queued::Pump(run_by));
        }
        if matches!(run_by.as_str(), "opencode" | "ghostcli" | "gemini-code" | "codex" | "claude") && runnable(&status) {
            if matches!(status.as_str(), "failed" | "partial") {
                put_text(t, "status", "waiting");
                put_flag(t, "resultWritten", false);
            }
            put_flag(t, "queuedByUser", true);
            if text(t, "status") == "deferred-quota" {
                unset(t, "retryAt");
            }
            if run_by == "claude" {
                unset(t, "runAsk");
            }
            let note = match run_by.as_str() {
                "ghostcli" => "Next for GhostCLI.",
                "gemini-code" => "Next for Gemini code.",
                "codex" => "Next for Codex.",
                "claude" if claude_running => "Queued for Claude Code: it starts by itself when the task now running ends.",
                "claude" => "Next for Claude Code.",
                _ => "Next for OpenCode Go.",
            };
            put_text(t, "note", note);
            let moved = self.tasks.remove(i);
            self.tasks.insert(0, moved);
            return Ok(Queued::Pump(run_by));
        }
        let refused = |error: &str| Err(Refusal::new(409, error));
        match run_by.as_str() {
            "antigravity" => Ok(Queued::Line(QueueExecutor::Antigravity)),
            "local" => Ok(Queued::Line(QueueExecutor::Local)),
            "gemini" => refused("Free-Gemini research runs by itself; no queue is needed."),
            "claude" => refused("This Claude Code task cannot be queued now (it is running or finished)."),
            "opencode" => refused("This OpenCode Go task cannot be queued now (it is running or finished)."),
            _ => refused("Claude runs this task; it has no queue here."),
        }
    }

    /// The note of a task that joined its line at `place` (1 is next).
    pub fn queued_at(&mut self, id: &str, executor: QueueExecutor, place: usize) -> Result<(), Refusal> {
        let t = self.find(id)?;
        unset(t, "runAsk");
        let free = if executor == QueueExecutor::Local { "the local model" } else { "the task now running" };
        put_text(t, "note", &format!("Queued ({place} in line): it starts when {free} is free."));
        Ok(())
    }

    /// Takes a task out of the queue (`queueRemove`). `was_queued`: it was in a line. The caller takes a local task's
    /// open board item from self-work.
    pub fn queue_remove(&mut self, id: &str, was_queued: bool) -> Result<(), Refusal> {
        let t = self.find(id)?;
        let not_started = matches!(text(t, "status"), "waiting" | "queued" | "deferred-quota");
        if not_started {
            put_flag(t, "unqueued", true);
            unset(t, "queuedByUser");
            unset(t, "runAsk");
        }
        if not_started || (was_queued && text(t, "note").starts_with("Queued")) {
            put_text(t, "note", REMOVED_NOTE);
        }
        Ok(())
    }

    /// Empties a line: its tasks wait for Run again (`clearQueue`).
    pub fn clear_line(&mut self, lines: &mut Lines, executor: QueueExecutor, why: &str) {
        for id in lines.clear(executor) {
            if let Ok(t) = self.find(&id) {
                put_flag(t, "unqueued", true);
                if text(t, "note").starts_with("Queued") {
                    put_text(t, "note", why);
                }
            }
        }
    }

    // Asks and their answers.

    /// Saves a fresh Run ask on its task.
    pub fn set_run_ask(&mut self, id: &str, ask: &RunAsk) -> Result<(), Refusal> {
        set(self.find(id)?, "runAsk", ask.to_value());
        Ok(())
    }

    /// Drops the Run asks whose time is over, and the line behind a "Next in line" one (`expireAsks`).
    pub fn expire_asks(&mut self, lines: &mut Lines, now: f64) {
        for i in 0..self.tasks.len() {
            let Some(ask) = self.tasks[i].get("runAsk") else { continue };
            if ask.get("until").and_then(Value::as_f64).is_some_and(|until| until > now) {
                continue;
            }
            let next = ask.get("next").is_some();
            let Value::Obj(t) = &mut self.tasks[i] else { continue };
            unset(t, "runAsk");
            let line = if text(t, "runBy") == "local" { QueueExecutor::Local } else { QueueExecutor::Antigravity };
            if next {
                self.clear_line(lines, line, EXPIRED_CLEARED_NOTE);
            }
        }
    }

    /// The owner's answer to a Run ask (`answerRun`; [`gate::answer_run`] decides). `None`: no such ask is open.
    pub fn answer_run(&mut self, request_id: &str, decision: RunDecision, by: &str, lines: &mut Lines, now: f64) -> Option<RunFollow> {
        self.expire_asks(lines, now);
        let named = |t: &Value| t.get("runAsk").and_then(|a| a.get("requestId")).and_then(Value::as_str) == Some(request_id);
        let i = self.tasks.iter().position(named)?;
        let Value::Obj(t) = &mut self.tasks[i] else { return None };
        let id = text(t, "id").to_string();
        let mut open = at(t, "runAsk").and_then(RunAsk::from_value);
        let answer = gate::answer_run(&mut open, request_id, decision, by, text(t, "runBy"), now.max(0.0) as u64)?;
        unset(t, "runAsk");
        Some(match answer {
            RunAnswer::Start => RunFollow::Run(id),
            RunAnswer::HandToLocal => RunFollow::HandToLocal(id),
            RunAnswer::No { note, unqueued, clear_line, ask_next } => {
                if unqueued {
                    put_flag(t, "unqueued", true);
                }
                put_text(t, "note", note);
                let line = |name: &str| if name == "local" { QueueExecutor::Local } else { QueueExecutor::Antigravity };
                if let Some(name) = clear_line {
                    self.clear_line(lines, line(name), CLEARED_NOTE);
                }
                match ask_next {
                    Some((done, name)) => RunFollow::AskNext(done, line(name)),
                    None => RunFollow::None,
                }
            }
        })
    }

    fn log_decision(t: &mut Members, decision: &Decision) {
        let mut log = match at(t, "decisions") {
            Some(Value::Arr(rows)) => rows.clone(),
            _ => Vec::new(),
        };
        log.push(decision.to_value());
        log.drain(..log.len().saturating_sub(DECISIONS_MAX));
        set(t, "decisions", Value::Arr(log));
    }

    /// A step decided without asking goes to the task's log.
    pub fn decided(&mut self, id: &str, decision: &Decision) -> Result<(), Refusal> {
        Self::log_decision(self.find(id)?, decision);
        Ok(())
    }

    /// A step waits for the owner: its log row, the card (`pending`) and the task's state.
    pub fn step_asked(&mut self, id: &str, ask: &ApprovalAsk, decision: &Decision) -> Result<(), Refusal> {
        let t = self.find(id)?;
        Self::log_decision(t, decision);
        set(t, "pending", ask.to_value());
        put_text(t, "status", "needs-approval");
        Ok(())
    }

    /// An asked step ended: the completed row takes the place of the last one, and the task runs again.
    pub fn step_settled(&mut self, id: &str, decision: &Decision) -> Result<(), Refusal> {
        let t = self.find(id)?;
        if let Some((_, Value::Arr(rows))) = t.iter_mut().find(|(k, _)| k == "decisions") {
            if let Some(last) = rows.last_mut() {
                *last = decision.to_value();
            }
        }
        unset(t, "pending");
        if text(t, "status") == "needs-approval" {
            put_text(t, "status", "running");
        }
        Ok(())
    }

    /// The owner's remembered tiers.
    pub fn step_rules(&self) -> Vec<Remembered> {
        at(&self.members, "stepRules").map(gate::step_rules_of).unwrap_or_default()
    }

    /// Remembers a tier ("always allow" or "blocked").
    pub fn remember_step(&mut self, rule: Remembered) {
        let rules = gate::with_step_rule(&self.step_rules(), rule);
        set(&mut self.members, "stepRules", Value::Arr(rules.iter().map(Remembered::to_value).collect()));
    }

    /// Takes a remembered tier back; false when there was none (`removeStepRule`).
    pub fn remove_step_rule(&mut self, key: &str) -> bool {
        let mut rules = self.step_rules();
        let before = rules.len();
        rules.retain(|r| r.key != key);
        if rules.is_empty() {
            unset(&mut self.members, "stepRules");
        } else {
            set(&mut self.members, "stepRules", Value::Arr(rules.iter().map(Remembered::to_value).collect()));
        }
        before != rules.len()
    }
}

fn signature(t: &Value) -> String {
    let field = |key: &str| match t.get(key) {
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Num(n)) => n.clone(),
        _ => String::new(),
    };
    let or_zero = |key: &str| Some(field(key)).filter(|s| !s.is_empty()).unwrap_or_else(|| "0".to_string());
    format!("{}|{}|{}|{}|{}", field("status"), or_zero("steps"), field("runBy"), field("note"), or_zero("endedAt"))
}

/// Whether a kept failure says the task was held back from a service that reads it (`clearPrivacyBlock`).
fn privacy_blocked(note: &str) -> bool {
    let n = note.to_lowercase();
    let not_sent = n.match_indices("not sent to ").any(|(i, m)| n[i + m.len()..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'));
    not_sent || ["looks sensitive", "privacy scan", "privacy guard", "[rule: relay:", "[rule: scan:"].iter().any(|s| n.contains(s))
}
