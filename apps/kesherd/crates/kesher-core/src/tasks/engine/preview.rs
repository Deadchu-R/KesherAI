//! What a task's page shows beside the task: the dispatcher's preview and order, its place in its executor's line, and
//! the measured cost of a Claude Code agent-hour. As `dispatchPreview`, `refreshOrder`, `withPlace` and
//! `recordClaudeQuota` of packages/core/src/inbox-runner.ts go: change them together.

use std::collections::HashMap;

use super::runs::{number, object};
use super::{locked, members_of, set, word, yes, TaskEngine};
use crate::dispatch_runs::{parse_run_row, summarize_runs, task_class_of};
use crate::json::Value;
use crate::line_order::{line_order, LineTask};
use crate::provider_small::QuotaCostRecorder;
use crate::tasks::api::{QueueExecutor, TaskLines};
use crate::tasks::claude_run::read_claude_quota;
use crate::tasks::dispatch_score::{hour_band, line_reason, order_queue, score, Scored, Waiting};
use crate::tasks::engine_api::Refusal;
use crate::tasks::schedule::{executor_name, failover_task, Facts, Rooms, Settings};
use crate::tasks::state::State;
use crate::tasks::task_file;

/// The most rows of the run store (`RUNS_CAP`).
const RUNS_CAP: usize = 2000;
/// `DISPATCH_CONFIG_DEFAULTS.exploration`.
const EXPLORE: f64 = 0.3;

/// The Claude cost measure: its history file and the last answer.
#[derive(Default)]
pub(super) struct Cost {
    recorder: Option<QuotaCostRecorder>,
    pub(super) measure: Option<Value>,
}

/// `categoryOf` and `categoryIsGuessed`.
fn category(t: &Value) -> (String, bool) {
    let own = Some(word(t, "category")).filter(|c| task_file::is_category(c));
    let titled = task_file::category_from_title(word(t, "title"));
    let manual = own.filter(|_| yes(t, "categoryManual"));
    let named = manual.or(titled).or(own).map(str::to_string);
    let category = named.unwrap_or_else(|| task_file::classify_category(word(t, "title"), word(t, "source"), word(t, "goal")).to_string());
    (category, own.is_none() && titled.is_none())
}

fn waits(t: &Value) -> bool {
    matches!(word(t, "status"), "waiting" | "queued" | "deferred-quota")
}

impl TaskEngine {
    /// The run rows of the store, as the scorer sums them.
    fn run_rows(&self) -> Vec<Value> {
        let text = std::fs::read_to_string(self.data.join("dispatch-runs.jsonl")).unwrap_or_default();
        let mut rows: Vec<Value> = text.lines().filter_map(parse_run_row).collect();
        rows.drain(..rows.len().saturating_sub(RUNS_CAP));
        rows
    }

    /// `dispatchConfigOf`: whether the dispatcher orders the line, and its exploration constant.
    fn dispatch_config(&self) -> (bool, f64) {
        let settings = self.host.settings();
        let dispatch = settings.get("dispatch");
        let on = !matches!(dispatch.and_then(|d| d.get("on")), Some(Value::Bool(false)));
        (on, dispatch.and_then(|d| number(d, "exploration")).map_or(EXPLORE, |x| x.clamp(0.0, 1.0)))
    }

    /// One task's ranking over the executors.
    fn ranking(&self, st: &mut State, facts: &Facts, task: &Value, stats: &[Value], hours: &HashMap<String, (f64, f64)>, seen_rooms: &mut HashMap<String, Rooms>) -> (Value, Option<(bool, Option<f64>)>) {
        let settings = Settings::from_value(&self.host.settings());
        let order = self.failover_order();
        let run_by = word(task, "runBy");
        // The rooms depend on who has the task now; the app is asked once for each.
        let rooms = seen_rooms.entry(run_by.to_string()).or_insert_with(|| {
            let scheduler = locked(&self.scheduler);
            self.rooms(&scheduler, st, &settings, facts, run_by)
        });
        let seen = failover_task(task, facts);
        let (_, explore) = self.dispatch_config();
        let answer = score(&Scored { task: &seen, cls: task_class_of(task), stats, fallback: &order, explore, hours, rooms });
        let room = rooms.of(run_by, run_by).map(|r| (r.open, r.left));
        (answer, room)
    }

    /// `dispatchPreview`.
    pub(super) fn dispatch_preview(&self, id: &str) -> Result<Value, Refusal> {
        let task = self.task(id)?;
        let facts = self.facts();
        let stats = summarize_runs(&self.run_rows());
        let mut state = self.snapshot()?;
        Ok(self.ranking(&mut state, &facts, &task, &stats, &HashMap::new(), &mut HashMap::new()).0)
    }

    /// A copy of the queue file's state, to work on outside its lock.
    fn snapshot(&self) -> Result<State, Refusal> {
        self.change(|st| Ok(st.clone()))
    }

    /// The tasks of `state()` with their category, their place in their line and why.
    pub(super) fn with_places(&self, tasks: Vec<Value>) -> Result<Vec<Value>, Refusal> {
        let (on, _) = self.dispatch_config();
        let facts = self.facts();
        let mut state = self.snapshot()?;
        let running: Vec<String> = locked(&self.scheduler).slots().into_iter().map(|(_, id)| id).collect();
        let waiting: Vec<Value> = state.tasks().iter().filter(|t| waits(t) && !running.iter().any(|r| r == word(t, "id"))).cloned().collect();
        // The dispatcher's order over all waiting tasks, with its own reason.
        let mut ranked: HashMap<String, (f64, Value)> = HashMap::new();
        if on {
            let rows = self.run_rows();
            let stats = summarize_runs(&rows);
            // The app counts the hours in this computer's zone.
            let hours = hour_band(&rows, f64::from(-facts.utc_offset_min), facts.now);
            let mut rooms = HashMap::new();
            let inputs: Vec<Waiting> = waiting
                .iter()
                .map(|t| {
                    let (answer, room) = self.ranking(&mut state, &facts, t, &stats, &hours, &mut rooms);
                    let run_by = word(t, "runBy");
                    let picks = match answer.get("picks") {
                        Some(Value::Arr(a)) => a.clone(),
                        _ => Vec::new(),
                    };
                    let pick = picks.iter().find(|p| word(p, "executor") == run_by);
                    let reason = |key: &str, by_hand: &str| pick.and_then(|p| p.get("reason")).map_or_else(|| format!("{}: {by_hand}", executor_name(run_by)), |r| word(r, key).to_string());
                    let (open, left) = room.unwrap_or((true, None));
                    Waiting {
                        id: word(t, "id").into(),
                        priority: word(t, "priority").into(),
                        added_at: number(t, "addedAt"),
                        category: category(t).0,
                        score: pick.and_then(|p| number(p, "score")).unwrap_or(0.5),
                        open,
                        left,
                        he: reason("he", "נבחר ביד"),
                        en: reason("en", "picked by hand"),
                    }
                })
                .collect();
            ranked = order_queue(&inputs, facts.now).into_iter().map(|(id, rank, reason)| (id, (rank, reason))).collect();
        }
        let keys: Vec<LineTask> = waiting
            .iter()
            .map(|t| {
                let (category, guessed) = category(t);
                let id = word(t, "id").to_string();
                let rank = ranked.get(&id).map(|r| r.0);
                LineTask { id, category: Some(category), guessed, tapped: yes(t, "queuedByUser"), urgent: word(t, "priority") == "high", rank, added_at: number(t, "addedAt").filter(|a| *a != 0.0) }
            })
            .collect();
        let line = line_order(&keys);
        let mut places: HashMap<&str, usize> = HashMap::new();
        let mut order: HashMap<String, Value> = HashMap::new();
        for (at, &i) in line.iter().enumerate() {
            let run_by = word(&waiting[i], "runBy");
            let place = places.entry(run_by).or_default();
            *place += 1;
            let key = &keys[i];
            let (rank, reason) = match ranked.get(&key.id) {
                Some((_, reason)) => ((at + 1) as f64, reason.clone()),
                None => ((at + 1) as f64, line_reason(key.category.as_deref().unwrap_or_default(), key.urgent, key.tapped, *place, executor_name(run_by))),
            };
            order.insert(key.id.clone(), object(vec![("rank", Value::number(rank)), ("reason", reason)]));
        }
        let lines: Vec<Vec<String>> = {
            let scheduler = locked(&self.scheduler);
            [QueueExecutor::Antigravity, QueueExecutor::Local].iter().map(|ex| scheduler.lines.line(*ex)).collect()
        };
        // Within one line, the position the line order gives.
        let position = |id: &str| {
            let ids = lines.iter().find(|l| l.iter().any(|x| x == id))?;
            line.iter().map(|&i| keys[i].id.as_str()).filter(|x| ids.iter().any(|y| y == x)).position(|x| x == id).map(|p| p + 1)
        };
        Ok(tasks
            .into_iter()
            .map(|t| {
                let id = word(&t, "id").to_string();
                let mut t = Value::Obj(members_of(&t).to_vec());
                let shown = category(&t).0;
                set(&mut t, "category", Value::Str(shown));
                if let Some(p) = position(&id) {
                    set(&mut t, "queued", Value::number(p as f64));
                }
                if let Some(o) = order.remove(&id) {
                    set(&mut t, "order", o);
                }
                t
            })
            .collect())
    }

    /// `recordClaudeQuota`: the quota reading and the Claude runs seen now go into the history the cost per agent-hour
    /// is measured from.
    pub(super) fn record_claude_quota(&self) -> Result<(), Refusal> {
        let Some(tool) = self.host.claude() else { return Ok(()) };
        let window = |w: crate::tasks::claude_run::Window| object(vec![("usedPercentage", Value::number(w.used_percentage)), ("resetsAt", Value::number(w.resets_at))]);
        let quota = read_claude_quota(&tool.dir.join("quota.json")).map(|q| {
            let mut m = vec![("at", Value::number(q.at))];
            m.extend(q.five_hour.map(|w| ("fiveHour", window(w))));
            m.extend(q.seven_day.map(|w| ("sevenDay", window(w))));
            object(m)
        });
        let tasks = self.tasks()?;
        let now = self.host.now();
        let mut cost = locked(&self.cost);
        let recorder = cost.recorder.get_or_insert_with(|| QuotaCostRecorder::new(tool.dir.join("quota-history.json")));
        let measure = recorder.record(quota.as_ref(), &tasks, now);
        cost.measure = Some(measure);
        Ok(())
    }
}
