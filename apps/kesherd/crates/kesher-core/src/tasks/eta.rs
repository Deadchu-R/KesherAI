//! Task time estimates (K11): packages/shared's `time-estimates.ts` and packages/core's `task-eta.ts`. Pure but for
//! [`EtaMemory::load`], which keeps the estimates in a file as the app does.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;

use crate::json::Value;

/// A run shorter than this, or with fewer steps than [`REAL_RUN_STEPS`], did no real work.
pub const REAL_RUN_MS: f64 = 60_000.0;
/// See [`REAL_RUN_MS`].
pub const REAL_RUN_STEPS: f64 = 3.0;
/// What is guessed when nothing was measured yet (ms per estimated step).
pub const FALLBACK_MS_PER_STEP: f64 = 20_000.0;
const MIN_MS: f64 = 60_000.0;
/// Task statuses whose work still has to be done.
const ROLLUP_OPEN: [&str; 6] = ["running", "waiting", "queued", "held", "deferred-quota", "waiting-batch"];

/// One finished run, as measured.
#[derive(Clone, Debug)]
pub struct RunSample {
    pub provider: String,
    pub model: Option<String>,
    pub kind: String,
    pub ms: f64,
    pub steps: Option<f64>,
}

/// A task as the estimate needs it.
#[derive(Clone, Debug, Default)]
pub struct EstimateTask {
    pub id: String,
    pub provider: String,
    pub model: Option<String>,
    pub kind: String,
    pub started_at: Option<f64>,
    pub running: bool,
    pub queue_pos: Option<f64>,
    pub est_steps: Option<f64>,
}

/// One task's estimate.
#[derive(Clone, Debug, PartialEq)]
pub struct TaskEstimate {
    pub id: String,
    pub est_minutes: f64,
    pub eta_at: f64,
    /// `model`, `provider`, `kind`, `all` or `steps`.
    pub basis: &'static str,
}

/// A category's remaining time.
#[derive(Clone, Debug, PartialEq)]
pub struct CategoryEstimate {
    pub category: String,
    pub open: usize,
    pub est_minutes: f64,
    pub eta_at: f64,
}

/// An estimate against what happened.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AccuracyRecord {
    pub est_ms: f64,
    pub actual_ms: f64,
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    let low = x.floor();
    if x - low >= 0.5 { low + 1.0 } else { low }
}

/// The middle value of a list (0 for none).
pub fn median(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut s = values.to_vec();
    s.sort_by(f64::total_cmp);
    let m = s.len() / 2;
    if s.len() % 2 == 1 { s[m] } else { (s[m - 1] + s[m]) / 2.0 }
}

/// Whether a finished run says anything about how long work takes.
pub fn is_real_run(ms: f64, steps: Option<f64>) -> bool {
    ms >= REAL_RUN_MS && steps.is_none_or(|s| s >= REAL_RUN_STEPS)
}

/// How long a run of this task takes (ms) and how specific the history it came from was.
pub fn run_ms(t: &EstimateTask, history: &[RunSample], correction: f64) -> (f64, &'static str) {
    let model = t.model.as_deref().filter(|m| !m.is_empty());
    type Pick<'a> = Box<dyn Fn(&RunSample) -> bool + 'a>;
    let tiers: [(&'static str, Pick<'_>); 4] = [
        ("model", Box::new(move |s| s.provider == t.provider && model.is_some() && s.model.as_deref() == model && s.kind == t.kind)),
        ("provider", Box::new(|s| s.provider == t.provider && s.kind == t.kind)),
        ("kind", Box::new(|s| s.kind == t.kind)),
        ("all", Box::new(|_| true)),
    ];
    let est = t.est_steps.filter(|n| *n != 0.0);
    for (basis, pick) in &tiers {
        let got: Vec<&RunSample> = history.iter().filter(|s| pick(s) && s.ms > 0.0).collect();
        if got.len() >= if *basis == "all" { 1 } else { 2 } || (got.len() == 1 && *basis == "model") {
            let per_step: Vec<f64> = match est {
                Some(_) => got.iter().filter_map(|s| s.steps.filter(|n| *n != 0.0).map(|n| s.ms / n)).collect(),
                None => Vec::new(),
            };
            let ms = match est {
                Some(n) if per_step.len() >= 2 => median(&per_step) * n,
                _ => median(&got.iter().map(|s| s.ms).collect::<Vec<_>>()),
            };
            return ((ms * correction).max(MIN_MS), basis);
        }
    }
    ((t.est_steps.unwrap_or(10.0) * FALLBACK_MS_PER_STEP * correction).max(MIN_MS), "steps")
}

/// Estimates every open task: per provider, running tasks first, then the waiting ones in line order, on `lanes` lanes.
pub fn estimate_tasks(open: &[EstimateTask], history: &[RunSample], now: f64, correction: f64, lanes: impl Fn(&str) -> usize) -> Vec<TaskEstimate> {
    let mut groups: Vec<(&str, Vec<&EstimateTask>)> = Vec::new();
    for t in open {
        match groups.iter_mut().find(|(p, _)| *p == t.provider) {
            Some((_, list)) => list.push(t),
            None => groups.push((&t.provider, vec![t])),
        }
    }
    let mut out = Vec::new();
    for (provider, list) in groups {
        let mut free = vec![now; lanes(provider).max(1)];
        let mut waiting: Vec<&EstimateTask> = list.iter().copied().filter(|t| !t.running).collect();
        waiting.sort_by(|a, b| a.queue_pos.unwrap_or(1e9).total_cmp(&b.queue_pos.unwrap_or(1e9)));
        for t in list.iter().copied().filter(|t| t.running).chain(waiting) {
            let (ms, basis) = run_ms(t, history, correction);
            let left = match t.started_at {
                Some(at) if t.running && at != 0.0 => (ms - (now - at)).max(MIN_MS / 2.0),
                _ => ms,
            };
            free.sort_by(f64::total_cmp);
            let start = if t.running { now } else { free[0] };
            let end = start + left;
            free[0] = end;
            out.push(TaskEstimate { id: t.id.clone(), est_minutes: round((end - now) / 60_000.0).max(1.0), eta_at: end, basis });
        }
    }
    out
}

/// The median of actual / estimated over the last 30 records, kept between 0.5 and 2; 1 with fewer than 3.
pub fn accuracy_factor(records: &[AccuracyRecord]) -> f64 {
    let ratios: Vec<f64> = records.iter().filter(|r| r.est_ms > 0.0 && r.actual_ms > 0.0).map(|r| r.actual_ms / r.est_ms).collect();
    let last = &ratios[ratios.len().saturating_sub(30)..];
    if last.len() < 3 { 1.0 } else { median(last).clamp(0.5, 2.0) }
}

/// Remaining time per category, in the order each category first appears.
pub fn estimate_categories(own: &[(String, f64)], now: f64, parallel: f64) -> Vec<CategoryEstimate> {
    let mut by: Vec<(&str, usize, f64)> = Vec::new();
    for (category, minutes) in own {
        match by.iter_mut().find(|c| c.0 == category) {
            Some(c) => {
                c.1 += 1;
                c.2 += minutes;
            }
            None => by.push((category, 1, *minutes)),
        }
    }
    by.into_iter()
        .map(|(category, open, min)| {
            let est_minutes = round(min / parallel.max(1.0)).max(1.0);
            CategoryEstimate { category: category.to_string(), open, est_minutes, eta_at: now + est_minutes * 60_000.0 }
        })
        .collect()
}

/// What the estimate reads of a task.
#[derive(Clone, Debug, Default)]
pub struct EtaInput {
    pub id: String,
    pub status: String,
    pub run_by: String,
    pub model_used: Option<String>,
    pub model: Option<String>,
    pub started_at: Option<f64>,
    pub ended_at: Option<f64>,
    pub steps: Option<f64>,
    pub category: Option<String>,
    pub kind: String,
    pub queue_pos: Option<f64>,
    pub est_steps: Option<f64>,
}

impl EtaInput {
    /// `modelUsed ?? model`, when either is a non-empty string.
    fn model_name(&self) -> Option<String> {
        let full = |m: &Option<String>| m.as_ref().is_some_and(|m| !m.is_empty());
        if full(&self.model_used) || full(&self.model) { self.model_used.clone().or_else(|| self.model.clone()) } else { None }
    }

    fn task(&self) -> EstimateTask {
        let set = |n: Option<f64>| n.filter(|n| *n != 0.0);
        EstimateTask {
            id: self.id.clone(),
            provider: self.run_by.clone(),
            model: self.model_name(),
            kind: self.kind.clone(),
            started_at: set(self.started_at),
            running: self.status == "running",
            queue_pos: set(self.queue_pos),
            est_steps: set(self.est_steps),
        }
    }
}

/// What [`EtaMemory::estimate`] answers.
#[derive(Clone, Debug)]
pub struct Eta {
    /// One per open task id, in the order first estimated.
    pub tasks: Vec<TaskEstimate>,
    pub categories: Vec<CategoryEstimate>,
    /// Run minutes of every task still to do, by id.
    pub run_minutes: Vec<(String, f64)>,
    /// The factor and how many runs it comes from, with 3 records or more.
    pub accuracy: Option<(f64, usize)>,
}

/// How many tasks a provider runs at once: GhostCLI and Codex three, the others one.
pub fn default_lanes(provider: &str) -> usize {
    if provider == "ghostcli" || provider == "codex" { 3 } else { 1 }
}

/// Estimates made while a task was open, kept until it ends, and how they compared with the real runs.
#[derive(Default)]
pub struct EtaMemory {
    made: Vec<(String, f64)>,
    records: Vec<AccuracyRecord>,
    file: Option<PathBuf>,
}

impl EtaMemory {
    /// Reads `path` (missing or unreadable: empty) and writes every change back to it.
    pub fn load(path: PathBuf) -> EtaMemory {
        let mut memory = EtaMemory::default();
        if let Some(json) = fs::read_to_string(&path).ok().and_then(|t| Value::parse(&t)) {
            if let Some(Value::Arr(made)) = json.get("made") {
                for entry in made {
                    let Value::Arr(pair) = entry else { continue };
                    if let (Some(id), Some(ms)) = (pair.first().and_then(Value::as_str), pair.get(1).and_then(Value::as_f64)) {
                        memory.remember(id, ms);
                    }
                }
            }
            if let Some(Value::Arr(records)) = json.get("records") {
                let number = |r: &Value, key: &str| r.get(key).and_then(Value::as_f64);
                let read: Vec<AccuracyRecord> = records.iter().filter_map(|r| Some(AccuracyRecord { est_ms: number(r, "estMs")?, actual_ms: number(r, "actualMs")? })).collect();
                memory.records.extend_from_slice(&read[read.len().saturating_sub(200)..]);
            }
        }
        memory.file = Some(path);
        memory
    }

    /// The records kept so far, newest last.
    pub fn accuracy(&self) -> &[AccuracyRecord] {
        &self.records
    }

    fn remember(&mut self, id: &str, ms: f64) {
        match self.made.iter_mut().find(|(k, _)| k == id) {
            Some(entry) => entry.1 = ms,
            None => self.made.push((id.to_string(), ms)),
        }
    }

    /// The file's text: `{"made":[[id,ms]],"records":[…]}`.
    pub fn to_json(&self) -> String {
        let made = self.made.iter().map(|(id, ms)| Value::Arr(vec![Value::text(id.clone()), Value::number(*ms)])).collect();
        let records = self
            .records
            .iter()
            .map(|r| Value::Obj(vec![("estMs".into(), Value::number(r.est_ms)), ("actualMs".into(), Value::number(r.actual_ms))]))
            .collect();
        Value::Obj(vec![("made".into(), Value::Arr(made)), ("records".into(), Value::Arr(records))]).write()
    }

    fn save(&mut self) {
        let Some(file) = self.file.clone() else { return };
        // Estimates of tasks that never ran to an end do not pile up.
        self.made.drain(..self.made.len().saturating_sub(500));
        let mut tmp = file.clone().into_os_string();
        tmp.push(".tmp");
        // Not saved now: the next change tries again.
        if let Some(parent) = file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::write(&tmp, self.to_json()).is_ok() {
            let _ = fs::rename(&tmp, &file);
        }
    }

    /// The estimates for every open task and category; records estimate against actual for tasks that ended.
    pub fn estimate(&mut self, inputs: &[EtaInput], now: f64, lanes: impl Fn(&str) -> usize) -> Eta {
        let mut history = Vec::new();
        let mut changed = false;
        for i in inputs {
            let (Some(start), Some(end)) = (i.started_at, i.ended_at) else { continue };
            if (i.status != "done" && i.status != "partial") || start == 0.0 || end == 0.0 {
                continue;
            }
            let ms = end - start;
            let steps = i.steps.filter(|n| *n != 0.0);
            if !is_real_run(ms, steps) {
                continue;
            }
            history.push(RunSample { provider: i.run_by.clone(), model: i.model_name(), kind: i.kind.clone(), ms, steps });
            let Some(at) = self.made.iter().position(|(id, was)| *id == i.id && *was != 0.0) else { continue };
            let (_, was) = self.made.remove(at);
            self.records.push(AccuracyRecord { est_ms: was, actual_ms: ms });
            changed = true;
        }
        self.records.drain(..self.records.len().saturating_sub(200));
        let factor = accuracy_factor(&self.records);
        let open: Vec<EstimateTask> = inputs.iter().filter(|i| ["running", "waiting", "queued"].contains(&i.status.as_str())).map(EtaInput::task).collect();
        let mut tasks: Vec<TaskEstimate> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        for e in estimate_tasks(&open, &history, now, factor, lanes) {
            match at.get(&e.id) {
                Some(&n) => tasks[n] = e,
                None => {
                    at.insert(e.id.clone(), tasks.len());
                    tasks.push(e);
                }
            }
        }
        let known: HashSet<String> = self.made.iter().map(|(id, _)| id.clone()).collect();
        for o in open.iter().filter(|o| o.running && !known.contains(&o.id)) {
            self.remember(&o.id, run_ms(o, &history, 1.0).0);
            changed = true;
        }
        if changed {
            self.save();
        }
        let categories: HashMap<&str, &str> = inputs.iter().map(|i| (i.id.as_str(), i.category.as_deref().unwrap_or("other"))).collect();
        let own: Vec<(String, f64)> = open.iter().map(|o| (categories[o.id.as_str()].to_string(), run_ms(o, &history, factor).0 / 60_000.0)).collect();
        let mut run_minutes: Vec<(String, f64)> = Vec::new();
        for i in inputs.iter().filter(|i| ROLLUP_OPEN.contains(&i.status.as_str())) {
            // No start, line place or lane here: only the task's own run time.
            let minutes = run_ms(&i.task(), &history, factor).0 / 60_000.0;
            match run_minutes.iter_mut().find(|(id, _)| *id == i.id) {
                Some(entry) => entry.1 = minutes,
                None => run_minutes.push((i.id.clone(), minutes)),
            }
        }
        let accuracy = (self.records.len() >= 3).then(|| (factor, self.records.len().min(30)));
        Eta { tasks, categories: estimate_categories(&own, now, 1.0), run_minutes, accuracy }
    }
}
