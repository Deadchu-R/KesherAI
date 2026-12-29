//! Claude cooldown handoff. Ordered JSON preserves the persisted state and action wire format.

use crate::tasks::outcome::{is_quota_error, quota_until};
use grep_matcher::Matcher;
use kesher_base::{js::pattern, json::Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};

const HOUR: f64 = 3_600_000.0;
const GOAL_MARK: &str = "Claude is cooling down until";

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    get(value, key).as_str().unwrap_or_default()
}

fn number(value: &Value, key: &str) -> f64 {
    get(value, key).as_f64().unwrap_or(f64::NAN)
}

fn items(value: &Value) -> &[Value] {
    match value {
        Value::Arr(rows) => rows,
        _ => &[],
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::Num(n) => n.parse::<f64>().is_ok_and(|n| n != 0.0 && !n.is_nan()),
        Value::Str(s) => !s.is_empty(),
        _ => true,
    }
}

fn put(value: &mut Value, key: &str, item: Value) {
    if let Value::Obj(fields) = value {
        if let Some((_, existing)) = fields.iter_mut().find(|(name, _)| name == key) {
            *existing = item;
        } else {
            fields.push((key.into(), item));
        }
    }
}

fn remove(value: &mut Value, key: &str) {
    if let Value::Obj(fields) = value {
        fields.retain(|(name, _)| name != key);
    }
}

fn cut(s: &str, units: usize) -> String {
    // The shared JSON value represents an isolated UTF-16 surrogate as U+FFFD.
    String::from_utf16_lossy(&s.encode_utf16().take(units).collect::<Vec<_>>())
}

fn today(date: &str, used: f64) -> Value {
    object([("date", Value::text(date)), ("used", Value::number(used))])
}

/// The initial state, in its original member order.
pub static EMPTY_HANDOFF: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| {
    object([("phase", Value::text("idle")), ("handed", Value::Arr(vec![])), ("today", today("", 0.0))])
});

fn local_minutes(ms: f64, offset_minutes: i32) -> Option<i64> {
    (ms.abs() <= 8.64e15).then(|| (ms as i64).div_euclid(60_000) + i64::from(offset_minutes))
}

/// Formats the local date using the UTC offset in minutes at the given instant.
pub fn local_date(ms: f64, offset_minutes: i32) -> String {
    let Some(minutes) = local_minutes(ms, offset_minutes) else {
        return "NaN-NaN-NaN".into();
    };
    // Gregorian date from days since the Unix epoch (Howard Hinnant's civil date algorithm).
    let days = minutes.div_euclid(1440) + 719_468;
    let era = days.div_euclid(146_097);
    let day_of_era = days.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = (shifted_month + 2) % 12 + 1;
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!("{year}-{month:02}-{day:02}")
}

/// Formats the local clock using the UTC offset in minutes at the given instant.
pub fn clock(ms: f64, offset_minutes: i32) -> String {
    let Some(minutes) = local_minutes(ms, offset_minutes) else {
        return "NaN:NaN".into();
    };
    let minute = minutes.rem_euclid(1440);
    format!("{:02}:{:02}", minute / 60, minute % 60)
}

/// Whether Claude's cooldown ends after `now`.
pub fn cooling_down(state: &Value, now: f64) -> bool {
    number(get(state, "cooldown"), "until") > now
}

/// Extends an active cooldown or starts a fresh one, keeping tasks still working.
pub fn with_cooldown(state: &Value, signal: &Value, now: f64) -> Value {
    let until = number(signal, "until");
    let mut state = state.clone();
    if !matches!(until.partial_cmp(&now), Some(std::cmp::Ordering::Greater)) {
        return state;
    }
    let active = cooling_down(&state, now);
    let mut cooldown = if active {
        let mut cooldown = get(&state, "cooldown").clone();
        put(&mut cooldown, "until", Value::number(until.max(number(get(&state, "cooldown"), "until"))));
        cooldown
    } else {
        object([
            ("until", Value::number(until)),
            ("since", Value::number(now)),
            ("source", get(signal, "source").clone()),
        ])
    };
    let reason = text(signal, "reason");
    if !reason.is_empty() {
        put(&mut cooldown, "reason", Value::text(cut(reason, 200)));
    }
    put(&mut state, "cooldown", cooldown);
    if !active {
        let working = items(get(&state, "handed")).iter().filter(|task| text(task, "status") == "working").cloned().collect();
        put(&mut state, "handed", Value::Arr(working));
    }
    state
}

fn tasks_action(kind: &str, tasks: Vec<Value>) -> Value {
    object([("type", Value::text(kind)), ("tasks", Value::Arr(tasks))])
}

fn notice(title: &str, body: String) -> Value {
    object([("type", Value::text("notify")), ("title", Value::text(title)), ("body", Value::text(body))])
}

fn give_back(handed: &mut [Value], actions: &mut Vec<Value>) -> usize {
    let mut back = Vec::new();
    for task in handed.iter_mut().filter(|task| text(task, "status") == "working") {
        put(task, "status", Value::text("returned"));
        back.push(task.clone());
    }
    let count = back.len();
    if count > 0 {
        actions.push(tasks_action("giveBack", back));
    }
    count
}

fn plural(count: usize) -> &'static str {
    if count == 1 { "" } else { "s" }
}

/// Inputs to one transition. Candidate and board-status records use the TypeScript wire shape.
pub struct HandoffInput<'a> {
    pub now: f64,
    pub enabled: bool,
    pub cap: f64,
    pub batch: f64,
    pub candidates: &'a [Value],
    pub board_status: &'a Value,
    pub self_work: SelfWork,
}

/// The run observed by the handoff.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SelfWork {
    Idle,
    Ours,
    Other,
}

/// The next persisted state and the effects to perform in order.
pub struct Step {
    pub state: Value,
    pub actions: Vec<Value>,
}

/// Computes one transition. The offset lookup applies at both now and the cooldown end.
pub fn step_handoff(prev: &Value, input: HandoffInput<'_>, offset: impl Fn(f64) -> i32) -> Step {
    let mut state = prev.clone();
    let mut handed = items(get(prev, "handed")).to_vec();
    let mut actions = Vec::new();
    let date = local_date(input.now, offset(input.now));
    if text(get(&state, "today"), "date") != date {
        put(&mut state, "today", today(&date, 0.0));
    }
    for task in handed.iter_mut().filter(|task| text(task, "status") == "working") {
        let status = text(input.board_status, text(task, "boardId"));
        if matches!(status, "done" | "blocked") {
            put(task, "status", Value::text(status));
        }
    }

    if !(input.enabled && cooling_down(&state, input.now)) {
        if number(get(&state, "cooldown"), "until") <= input.now {
            remove(&mut state, "cooldown");
        }
        if text(&state, "phase") == "working" {
            if input.self_work == SelfWork::Ours {
                actions.push(object([("type", Value::text("stop"))]));
            }
            let back = give_back(&mut handed, &mut actions);
            let done = handed.iter().filter(|task| text(task, "status") == "done").count();
            let suffix = if back > 0 { format!("; {back} went back to Claude") } else { String::new() };
            actions.push(notice("Claude is back", format!("The local model finished {done} task{}{suffix}.", plural(done))));
            put(&mut state, "phase", Value::text("idle"));
        }
    } else if !(text(&state, "phase") == "working" && input.self_work == SelfWork::Ours) {
        if text(&state, "phase") == "working" {
            give_back(&mut handed, &mut actions);
            put(&mut state, "phase", Value::text("idle"));
        }
        if input.self_work == SelfWork::Idle && number(&state, "retryAt").partial_cmp(&input.now) != Some(std::cmp::Ordering::Greater) {
            remove(&mut state, "retryAt");
            take_batch(&mut state, &mut handed, &mut actions, &input, offset);
        }
    }
    put(&mut state, "handed", Value::Arr(handed));
    Step { state, actions }
}

fn take_batch(state: &mut Value, handed: &mut Vec<Value>, actions: &mut Vec<Value>, input: &HandoffInput<'_>, offset: impl Fn(f64) -> i32) {
    let used = number(get(state, "today"), "used");
    let count = if used.is_nan() || input.cap.is_nan() || input.batch.is_nan() {
        0
    } else {
        (input.cap - used).max(0.0).min(input.batch.max(1.0)) as usize
    };
    let seen: HashSet<_> = handed.iter().map(|task| text(task, "boardId")).collect();
    let tasks: Vec<_> = input.candidates.iter()
        .filter(|task| !truthy(get(task, "antigravity")) && !seen.contains(text(task, "boardId")))
        .take(count)
        .map(|candidate| {
            let mut task = object([("boardId", get(candidate, "boardId").clone())]);
            if !text(candidate, "inboxId").is_empty() {
                put(&mut task, "inboxId", get(candidate, "inboxId").clone());
            }
            put(&mut task, "title", Value::text(cut(text(candidate, "title"), 200)));
            put(&mut task, "at", Value::number(input.now));
            put(&mut task, "status", Value::text("working"));
            task
        })
        .collect();
    if tasks.is_empty() {
        return;
    }
    handed.extend(tasks.iter().cloned());
    let mut current_day = get(state, "today").clone();
    put(&mut current_day, "used", Value::number(used + tasks.len() as f64));
    put(state, "today", current_day);
    put(state, "phase", Value::text("working"));
    let until = number(get(state, "cooldown"), "until");
    let count = tasks.len();
    let titles = tasks.iter().map(|task| text(task, "title")).collect::<Vec<_>>().join(", ");
    actions.push(tasks_action("hand", tasks.clone()));
    let mut start = tasks_action("start", tasks);
    put(&mut start, "until", Value::number(until));
    actions.push(start);
    actions.push(notice("Running on the local model", format!(
        "{GOAL_MARK} {}, so the local model took {count} task{}: {}", clock(until, offset(until)), plural(count), cut(&titles, 300)
    )));
}

/// Builds the goal passed to self-work.
pub fn handoff_goal(tasks: &[Value], until: f64, offset_minutes: i32) -> String {
    let mut lines = vec![format!(
        "{GOAL_MARK} {}, so these board tasks were handed to you (marked {{for self-work}}). Do them one after another, in this order:",
        clock(until, offset_minutes)
    )];
    lines.extend(tasks.iter().enumerate().map(|(index, task)| format!("{}. [{}] {}", index + 1, text(task, "boardId"), text(task, "title"))));
    lines.push("Claim each before you start it and mark it done (or blocked, with why) on the board. Take no other tasks. When these are done, that is ALL DONE.".into());
    lines.join("\n")
}

/// Whether the model belongs to the Claude path.
pub fn is_claude_model(model_id: Option<&str>) -> bool {
    static CLAUDE: OnceLock<grep_regex::RegexMatcher> = OnceLock::new();
    model_id.is_some_and(|id| CLAUDE.get_or_init(|| pattern(r"^(agent\/claude|anthropic\/|claude[-/])", true))
        .is_match(id.as_bytes()).unwrap_or(false))
}

/// The single optional listener for Claude chat errors.
pub type ClaudeErrorListener = Arc<dyn Fn(Option<&str>, &str) + Send + Sync>;
static ERROR_LISTENER: Mutex<Option<ClaudeErrorListener>> = Mutex::new(None);

/// Replaces or removes the current listener.
pub fn on_claude_error(listener: Option<ClaudeErrorListener>) {
    let old = std::mem::replace(&mut *ERROR_LISTENER.lock().unwrap(), listener);
    drop(old);
}

/// Sends a Claude chat error to the registered listener.
pub fn report_claude_error(model_id: Option<&str>, message: &str) {
    if is_claude_model(model_id) {
        let listener = ERROR_LISTENER.lock().unwrap().clone();
        if let Some(listener) = listener {
            listener(model_id, message);
        }
    }
}

/// Boundary for the clock, timer, atomic state file and self-work services.
/// Records use the same field names as the TypeScript dependency interface.
pub trait HandoffDeps: Send + 'static {
    fn now(&self) -> f64;
    fn offset_minutes(&self, ms: f64) -> i32;
    fn settings(&self) -> Value;
    fn read_state(&mut self) -> Result<String, String>;
    /// Atomically replaces the state file with the supplied JSON.
    fn save_state(&mut self, json: &str) -> Result<(), String>;
    fn board(&mut self) -> Result<Vec<Value>, String>;
    fn inbox(&mut self) -> Result<Vec<Value>, String>;
    fn self_work(&mut self) -> Result<Value, String>;
    fn start_self_work(&mut self, options: &Value) -> Result<(), String>;
    fn stop_self_work(&mut self) -> Result<(), String>;
    fn mark(&mut self, task: &Value, to_local: bool) -> Result<(), String>;
    fn notify(&mut self, title: &str, body: &str) -> Result<(), String>;
    /// Schedules a repeating callback with its first invocation after the interval.
    fn set_interval(&mut self, ms: u64, tick: Box<dyn Fn() + Send + Sync>);
    /// Cancels future invocations without waiting for a running callback.
    fn clear_interval(&mut self);
}

/// Runs one transition at a time, using injected services for all effects.
pub struct CooldownHandoff<D> {
    inner: Arc<Mutex<Runner<D>>>,
}

struct Runner<D> {
    deps: D,
    state: Value,
    loaded: bool,
    timer: bool,
}

impl<D: HandoffDeps> CooldownHandoff<D> {
    /// Creates a runner whose persisted state is read at first use.
    pub fn new(deps: D) -> Self {
        Self { inner: Arc::new(Mutex::new(Runner { deps, state: EMPTY_HANDOFF.clone(), loaded: false, timer: false })) }
    }

    /// Starts the minute timer and takes one step immediately.
    pub fn start(&self) {
        let mut runner = self.inner.lock().unwrap();
        if runner.timer {
            return;
        }
        runner.timer = true;
        let weak = Arc::downgrade(&self.inner);
        runner.deps.set_interval(60_000, Box::new(move || {
            if let Some(inner) = weak.upgrade() {
                let mut runner = inner.lock().unwrap();
                if runner.timer {
                    let _ = runner.tick();
                }
            }
        }));
        let _ = runner.tick();
    }

    /// Stops the minute timer.
    pub fn close(&self) {
        let mut runner = self.inner.lock().unwrap();
        if runner.timer {
            runner.deps.clear_interval();
            runner.timer = false;
        }
    }

    /// Returns the persisted state plus the current cooling flag and settings.
    pub fn view(&self) -> Value {
        let mut runner = self.inner.lock().unwrap();
        runner.load();
        let mut result = runner.state.clone();
        put(&mut result, "cooling", Value::Bool(cooling_down(&runner.state, runner.deps.now())));
        put(&mut result, "settings", runner.deps.settings());
        result
    }

    /// Saves the cooldown signal and takes a step.
    pub fn set(&self, until: f64, source: &str, reason: Option<&str>) -> Result<(), String> {
        {
            let mut runner = self.inner.lock().unwrap();
            runner.load();
            let mut signal = object([("until", Value::number(until)), ("source", Value::text(source))]);
            if let Some(reason) = reason {
                put(&mut signal, "reason", Value::text(reason));
            }
            runner.state = with_cooldown(&runner.state, &signal, runner.deps.now());
            runner.save()?;
        }
        self.tick().map(|_| ())
    }

    /// Ends the cooldown and gives unfinished tasks back.
    pub fn clear(&self) -> Result<(), String> {
        {
            let mut runner = self.inner.lock().unwrap();
            runner.load();
            let mut cooldown = get(&runner.state, "cooldown").clone();
            if truthy(&cooldown) {
                put(&mut cooldown, "until", Value::number(runner.deps.now()));
                put(&mut runner.state, "cooldown", cooldown);
            }
            runner.save()?;
        }
        self.tick().map(|_| ())
    }

    /// Records a Claude usage-limit error and reports whether it counted as one.
    pub fn note_error(&self, model: Option<&str>, message: &str) -> Result<bool, String> {
        if !is_claude_model(model) || !is_quota_error(message) {
            return Ok(false);
        }
        let now = self.inner.lock().unwrap().deps.now();
        self.set(quota_until(message, now).0, "error", Some(message))?;
        Ok(true)
    }

    /// Reads the services, saves the new state and performs its effects in order.
    pub fn tick(&self) -> Result<Vec<Value>, String> {
        self.inner.lock().unwrap().tick()
    }
}

fn pretty(value: &Value, depth: usize) -> String {
    let (open, entries, close) = match value {
        Value::Arr(rows) if !rows.is_empty() => ('[', rows.iter().map(|item| pretty(item, depth + 1)).collect::<Vec<_>>(), ']'),
        Value::Obj(fields) if !fields.is_empty() => ('{', fields.iter().map(|(key, item)| {
            format!("{}: {}", Value::text(key).write(), pretty(item, depth + 1))
        }).collect(), '}'),
        _ => return value.write(),
    };
    let indent = "  ".repeat(depth + 1);
    format!("{open}\n{indent}{}\n{}{close}", entries.join(&format!(",\n{indent}")), "  ".repeat(depth))
}

impl<D: HandoffDeps> Runner<D> {
    fn load(&mut self) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        let Some(saved) = self.deps.read_state().ok().and_then(|raw| Value::parse(&raw)) else {
            return;
        };
        let phase = if text(&saved, "phase") == "working" { "working" } else { "idle" };
        let handed = items(get(&saved, "handed"));
        self.state = object([
            ("phase", Value::text(phase)),
            ("handed", Value::Arr(handed[handed.len().saturating_sub(200)..].to_vec())),
            ("today", saved.get("today").filter(|day| **day != Value::Null).cloned().unwrap_or_else(|| today("", 0.0))),
        ]);
        if number(get(&saved, "cooldown"), "until").is_finite() {
            put(&mut self.state, "cooldown", get(&saved, "cooldown").clone());
        }
        if number(&saved, "retryAt").is_finite() {
            put(&mut self.state, "retryAt", get(&saved, "retryAt").clone());
        }
    }

    fn save(&mut self) -> Result<(), String> {
        self.deps.save_state(&pretty(&self.state, 0))
    }

    fn tick(&mut self) -> Result<Vec<Value>, String> {
        self.load();
        let settings = self.deps.settings();
        let now = self.deps.now();
        let enabled = truthy(get(&settings, "enabled")) && truthy(get(&settings, "repo"));
        if !(enabled && cooling_down(&self.state, now)) && text(&self.state, "phase") == "idle" && !truthy(get(&self.state, "cooldown")) {
            return Ok(vec![]);
        }
        let board = self.deps.board();
        let inbox = self.deps.inbox().unwrap_or_default();
        let run = self.deps.self_work().unwrap_or(Value::Null);
        let board = board?;
        let by_board: HashMap<_, _> = inbox.iter().filter(|t| !text(t, "boardId").is_empty()).map(|t| (text(t, "boardId"), t)).collect();
        let candidates: Vec<_> = board.iter().filter(|task| {
            text(task, "status") == "open" && truthy(get(task, "localOk")) && text(task, "category") != "fable"
        }).map(|task| {
            let mut candidate = object([("boardId", get(task, "id").clone()), ("title", get(task, "title").clone())]);
            if let Some(inbox_task) = by_board.get(text(task, "id")) {
                put(&mut candidate, "inboxId", get(inbox_task, "id").clone());
                if text(inbox_task, "runBy") == "antigravity" {
                    put(&mut candidate, "antigravity", Value::Bool(true));
                }
            }
            candidate
        }).collect();
        let mut board_status = object([]);
        for task in &board {
            put(&mut board_status, text(task, "id"), get(task, "status").clone());
        }
        let self_work = if !truthy(get(&run, "running")) {
            SelfWork::Idle
        } else if text(&run, "goal").starts_with(GOAL_MARK) {
            SelfWork::Ours
        } else {
            SelfWork::Other
        };
        let Step { state, mut actions } = step_handoff(&self.state, HandoffInput {
            now, enabled, cap: number(&settings, "dailyCap"), batch: number(&settings, "batch"),
            candidates: &candidates, board_status: &board_status, self_work,
        }, |ms| self.deps.offset_minutes(ms));
        self.state = state;
        self.save()?;
        self.act(&mut actions, &settings, now)?;
        Ok(actions)
    }

    fn act(&mut self, actions: &mut [Value], settings: &Value, now: f64) -> Result<(), String> {
        for action in actions.iter() {
            let tasks = items(get(action, "tasks"));
            match text(action, "type") {
                "hand" | "giveBack" => {
                    for task in tasks {
                        let _ = self.deps.mark(task, text(action, "type") == "hand");
                    }
                }
                "stop" => { let _ = self.deps.stop_self_work(); }
                "notify" => { let _ = self.deps.notify(text(action, "title"), text(action, "body")); }
                "start" => {
                    let until = number(action, "until");
                    let hours = (((until - now) / HOUR).clamp(0.25, 12.0) * 4.0).round() / 4.0;
                    let options = object([
                        ("repo", get(settings, "repo").clone()),
                        ("goal", Value::text(handoff_goal(tasks, until, self.deps.offset_minutes(until)))),
                        ("hours", Value::number(hours)),
                        ("check", get(settings, "check").clone()),
                    ]);
                    if let Err(error) = self.deps.start_self_work(&options) {
                        self.failed_start(tasks, now, &error)?;
                        // In TypeScript the hand and start actions share these tasks with the state.
                        for action in actions.iter_mut() {
                            if matches!(text(action, "type"), "hand" | "start") {
                                let mut tasks = items(get(action, "tasks")).to_vec();
                                for task in &mut tasks {
                                    put(task, "status", Value::text("returned"));
                                }
                                put(action, "tasks", Value::Arr(tasks));
                            }
                        }
                        break;
                    }
                }
                _ => unreachable!("step produced an unknown handoff action"),
            }
        }
        Ok(())
    }

    fn failed_start(&mut self, tasks: &[Value], now: f64, error: &str) -> Result<(), String> {
        let ids: HashSet<_> = tasks.iter().map(|task| text(task, "boardId")).collect();
        let mut handed = items(get(&self.state, "handed")).to_vec();
        for task in handed.iter_mut().filter(|task| ids.contains(text(task, "boardId"))) {
            put(task, "status", Value::text("returned"));
        }
        put(&mut self.state, "handed", Value::Arr(handed));
        for task in tasks {
            let mut task = task.clone();
            put(&mut task, "status", Value::text("returned"));
            let _ = self.deps.mark(&task, false);
        }
        put(&mut self.state, "phase", Value::text("idle"));
        put(&mut self.state, "retryAt", Value::number(now + HOUR / 2.0));
        self.save()?;
        let _ = self.deps.notify("The local model could not start", &cut(error, 300));
        Ok(())
    }
}
