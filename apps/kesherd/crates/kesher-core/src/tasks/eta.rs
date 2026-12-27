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
/// With fewer runs than this in the group, its own spread is not trusted and [`DEFAULT_HIGH_RATIO`] is used.
pub const MIN_SPREAD_RUNS: usize = 4;
/// With no measured spread, the 90% time is this many times the likely time.
pub const DEFAULT_HIGH_RATIO: f64 = 2.0;
/// A run counts at most this many times the median when the spread is measured.
const SPREAD_CAP: f64 = 5.0;
/// Limits of a correction.
pub const MIN_FACTOR: f64 = 0.2;
/// See [`MIN_FACTOR`].
pub const MAX_FACTOR: f64 = 8.0;
/// Records weigh half as much for every this many newer records in their list.
pub const RECENT_HALF_LIFE: f64 = 10.0;
/// The wider group's factor counts as this many runs of the narrower one.
pub const PRIOR_RUNS: f64 = 4.0;
const MAX_RECORDS: usize = 60;
const MIN_RECORDS: usize = 3;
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
    pub size: Option<String>,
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
    /// Minutes until it is done with 90% certainty.
    pub est_minutes90: f64,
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
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AccuracyRecord {
    pub est_ms: f64,
    pub actual_ms: f64,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub kind: Option<String>,
    pub size: Option<String>,
}

/// The group a correction is asked for; a missing field is not narrowed by.
#[derive(Clone, Copy, Debug, Default)]
pub struct AccuracyGroup<'a> {
    pub provider: Option<&'a str>,
    pub kind: Option<&'a str>,
    pub size: Option<&'a str>,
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

/// The 0..1 quantile of a list (nearest rank, 0 for none).
fn quantile(values: &[f64], q: f64) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut s = values.to_vec();
    s.sort_by(f64::total_cmp);
    let rank = (s.len() as f64 * q).ceil() as usize;
    s[rank.saturating_sub(1).min(s.len() - 1)]
}

/// Whether time per step predicts a group's runs better than their plain median (leave one out, median relative error).
pub fn steps_predict_better(got: &[&RunSample]) -> bool {
    let per_step = |s: &RunSample| s.steps.filter(|n| *n != 0.0).map(|n| s.ms / n);
    let with_steps: Vec<&RunSample> = got.iter().copied().filter(|s| per_step(s).is_some()).collect();
    if with_steps.len() < 2 {
        return false;
    }
    let mut via_steps = Vec::new();
    let mut via_median = Vec::new();
    for s in &with_steps {
        let rest: Vec<f64> = got.iter().filter(|o| !std::ptr::eq(**o, *s)).map(|o| o.ms).collect();
        let others: Vec<f64> = with_steps.iter().filter(|o| !std::ptr::eq(**o, *s)).filter_map(|o| per_step(o)).collect();
        via_steps.push((median(&others) * s.steps.unwrap_or_default() - s.ms).abs() / s.ms);
        via_median.push((median(&rest) - s.ms).abs() / s.ms);
    }
    median(&via_steps) < median(&via_median)
}

/// How long a run of this task takes (ms) and how specific the history it came from was.
pub fn run_ms(t: &EstimateTask, history: &[RunSample], correction: f64) -> (f64, &'static str) {
    let (ms, _, basis) = run_range(t, history, correction);
    (ms, basis)
}

/// Like [`run_ms`], with the 90% time in the middle: the likely time times the group's own spread.
pub fn run_range(t: &EstimateTask, history: &[RunSample], correction: f64) -> (f64, f64, &'static str) {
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
            let all: Vec<f64> = got.iter().map(|s| s.ms).collect();
            let mid = median(&all);
            let ms = match est {
                Some(n) if steps_predict_better(&got) => median(&got.iter().filter_map(|s| s.steps.filter(|n| *n != 0.0).map(|n| s.ms / n)).collect::<Vec<_>>()) * n,
                _ => mid,
            };
            let ratio = if got.len() >= MIN_SPREAD_RUNS && mid > 0.0 {
                quantile(&all.iter().map(|ms| (ms / mid).min(SPREAD_CAP)).collect::<Vec<_>>(), 0.9).max(1.0)
            } else {
                DEFAULT_HIGH_RATIO
            };
            let likely = (ms * correction).max(MIN_MS);
            return (likely, likely * ratio, basis);
        }
    }
    let guess = (t.est_steps.unwrap_or(10.0) * FALLBACK_MS_PER_STEP * correction).max(MIN_MS);
    (guess, guess * DEFAULT_HIGH_RATIO, "steps")
}

/// Estimates every open task: per provider, running tasks first, then the waiting ones in line order, on `lanes` lanes.
pub fn estimate_tasks(open: &[EstimateTask], history: &[RunSample], now: f64, correction: impl Fn(&EstimateTask) -> f64, lanes: impl Fn(&str) -> usize) -> Vec<TaskEstimate> {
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
            let (ms, ms90, basis) = run_range(t, history, correction(t));
            let elapsed = match t.started_at {
                Some(at) if t.running && at != 0.0 => Some(now - at),
                _ => None,
            };
            let left = elapsed.map_or(ms, |gone| (ms - gone).max(MIN_MS / 2.0));
            let left90 = elapsed.map_or(ms90, |gone| ms90 - gone).max(left);
            free.sort_by(f64::total_cmp);
            let start = if t.running { now } else { free[0] };
            let end = start + left;
            free[0] = end;
            let minutes = |until: f64| round((until - now) / 60_000.0).max(1.0);
            out.push(TaskEstimate { id: t.id.clone(), est_minutes: minutes(end), eta_at: end, basis, est_minutes90: minutes(start + left90) });
        }
    }
    out
}

/// The quantile of values where newer ones (later in the list) weigh more.
fn recent_quantile(values: &[f64], q: f64) -> f64 {
    let n = values.len();
    let mut rows: Vec<(f64, f64)> = values.iter().enumerate().map(|(i, v)| (*v, 0.5_f64.powf((n - 1 - i) as f64 / RECENT_HALF_LIFE))).collect();
    rows.sort_by(|a, b| a.0.total_cmp(&b.0));
    let half = rows.iter().fold(0.0, |sum, r| sum + r.1) * q;
    let mut acc = 0.0;
    for (v, w) in &rows {
        acc += w;
        if acc >= half {
            return *v;
        }
    }
    rows.last().map_or(0.0, |r| r.0)
}

/// The factor the next estimates are scaled by, learned per group: each narrower group (provider, kind, size) is pulled
/// toward the wider one. Kept between [`MIN_FACTOR`] and [`MAX_FACTOR`]; 1 with fewer than 3 records overall.
pub fn accuracy_factor(records: &[AccuracyRecord], group: AccuracyGroup<'_>) -> f64 {
    let good: Vec<&AccuracyRecord> = records.iter().filter(|r| r.est_ms > 0.0 && r.actual_ms > 0.0).collect();
    let logs = |list: &[&AccuracyRecord]| -> Vec<f64> { list[list.len().saturating_sub(MAX_RECORDS)..].iter().map(|r| (r.actual_ms / r.est_ms).ln()).collect() };
    let typical = |values: &[f64]| recent_quantile(values, 0.5).exp().clamp(MIN_FACTOR, MAX_FACTOR).ln();
    let all = logs(&good);
    let mut f = if all.len() < MIN_RECORDS { 0.0 } else { typical(&all) };
    type Field = fn(&AccuracyRecord) -> Option<&str>;
    let fields: [(Option<&str>, Field); 3] = [(group.provider, |r| r.provider.as_deref()), (group.kind, |r| r.kind.as_deref()), (group.size, |r| r.size.as_deref())];
    let keys: Vec<(&str, Field)> = fields.into_iter().filter_map(|(want, field)| want.map(|w| (w, field))).collect();
    let mut narrowed = good;
    for (want, field) in keys {
        narrowed.retain(|r| field(r) == Some(want));
        let own = logs(&narrowed);
        if own.is_empty() {
            continue;
        }
        let n = own.len() as f64;
        f = (n * typical(&own) + PRIOR_RUNS * f) / (n + PRIOR_RUNS);
    }
    round(f.exp().clamp(MIN_FACTOR, MAX_FACTOR) * 1e6) / 1e6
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
    pub size: Option<String>,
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

    /// The size, when it is a non-empty string.
    fn size_name(&self) -> Option<String> {
        self.size.clone().filter(|s| !s.is_empty())
    }

    fn task(&self) -> EstimateTask {
        let set = |n: Option<f64>| n.filter(|n| *n != 0.0);
        EstimateTask {
            id: self.id.clone(),
            provider: self.run_by.clone(),
            model: self.model_name(),
            kind: self.kind.clone(),
            size: self.size_name(),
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

/// Sets `id`'s estimate, keeping its place (as a JavaScript `Map`).
fn remember(list: &mut Vec<(String, f64)>, id: &str, ms: f64) {
    match list.iter_mut().find(|(k, _)| k == id) {
        Some(entry) => entry.1 = ms,
        None => list.push((id.to_string(), ms)),
    }
}

/// Drops `id`'s estimate and answers it.
fn forget(list: &mut Vec<(String, f64)>, id: &str) -> Option<f64> {
    let at = list.iter().position(|(k, _)| k == id)?;
    Some(list.remove(at).1)
}

/// Estimates made while a task was open, kept until it ends, and how they compared with the real runs.
#[derive(Default)]
pub struct EtaMemory {
    made: Vec<(String, f64)>,
    /// The same estimates after the correction of that moment (kept for the computer's full log).
    corrected: Vec<(String, f64)>,
    records: Vec<AccuracyRecord>,
    file: Option<PathBuf>,
}

impl EtaMemory {
    /// Reads `path` (missing or unreadable: empty) and writes every change back to it.
    pub fn load(path: PathBuf) -> EtaMemory {
        let mut memory = EtaMemory::default();
        if let Some(json) = fs::read_to_string(&path).ok().and_then(|t| Value::parse(&t)) {
            for (key, into) in [("made", &mut memory.made), ("corrected", &mut memory.corrected)] {
                let Some(Value::Arr(entries)) = json.get(key) else { continue };
                for entry in entries {
                    let Value::Arr(pair) = entry else { continue };
                    if let (Some(id), Some(ms)) = (pair.first().and_then(Value::as_str), pair.get(1).and_then(Value::as_f64)) {
                        remember(into, id, ms);
                    }
                }
            }
            if let Some(Value::Arr(records)) = json.get("records") {
                let number = |r: &Value, key: &str| r.get(key).and_then(Value::as_f64);
                let text = |r: &Value, key: &str| r.get(key).and_then(Value::as_str).map(str::to_string);
                let read: Vec<AccuracyRecord> = records
                    .iter()
                    .filter_map(|r| Some(AccuracyRecord { est_ms: number(r, "estMs")?, actual_ms: number(r, "actualMs")?, provider: text(r, "provider"), model: text(r, "model"), kind: text(r, "kind"), size: text(r, "size") }))
                    .collect();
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

    /// The file's text: `{"made":[[id,ms]],"corrected":[[id,ms]],"records":[…]}`.
    pub fn to_json(&self) -> String {
        let pairs = |list: &[(String, f64)]| Value::Arr(list.iter().map(|(id, ms)| Value::Arr(vec![Value::text(id.clone()), Value::number(*ms)])).collect());
        let records = self
            .records
            .iter()
            .map(|r| {
                let mut members = vec![("estMs".into(), Value::number(r.est_ms)), ("actualMs".into(), Value::number(r.actual_ms))];
                for (key, value) in [("provider", &r.provider), ("model", &r.model), ("kind", &r.kind), ("size", &r.size)] {
                    if let Some(value) = value {
                        members.push((key.into(), Value::text(value.clone())));
                    }
                }
                Value::Obj(members)
            })
            .collect();
        Value::Obj(vec![("made".into(), pairs(&self.made)), ("corrected".into(), pairs(&self.corrected)), ("records".into(), Value::Arr(records))]).write()
    }

    /// The correction learned for one task's group.
    fn factor_for(&self, t: &EstimateTask) -> f64 {
        accuracy_factor(&self.records, AccuracyGroup { provider: Some(&t.provider), kind: Some(&t.kind), size: t.size.as_deref() })
    }

    fn save(&mut self) {
        let Some(file) = self.file.clone() else { return };
        // Estimates of tasks that never ran to an end do not pile up.
        let over = self.made.len().saturating_sub(500);
        for (id, _) in self.made.drain(..over) {
            self.corrected.retain(|(k, _)| *k != id);
        }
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
            let finished = i.status == "done" || i.status == "partial";
            if (!finished && i.status != "failed" && i.status != "skipped") || start == 0.0 || end == 0.0 {
                continue;
            }
            if !finished {
                // Failed and stopped runs stay out of the run history and the correction.
                changed |= forget(&mut self.made, &i.id).is_some();
                forget(&mut self.corrected, &i.id);
                continue;
            }
            let ms = end - start;
            let steps = i.steps.filter(|n| *n != 0.0);
            if !is_real_run(ms, steps) {
                continue;
            }
            history.push(RunSample { provider: i.run_by.clone(), model: i.model_name(), kind: i.kind.clone(), ms, steps });
            let Some(was) = self.made.iter().find(|(id, _)| *id == i.id).map(|m| m.1).filter(|was| *was != 0.0) else { continue };
            forget(&mut self.made, &i.id);
            forget(&mut self.corrected, &i.id);
            self.records.push(AccuracyRecord { est_ms: was, actual_ms: ms, provider: Some(i.run_by.clone()), model: i.model_name(), kind: Some(i.kind.clone()), size: i.size_name() });
            changed = true;
        }
        self.records.drain(..self.records.len().saturating_sub(200));
        let factor = accuracy_factor(&self.records, AccuracyGroup::default());
        let open: Vec<EstimateTask> = inputs.iter().filter(|i| ["running", "waiting", "queued"].contains(&i.status.as_str())).map(EtaInput::task).collect();
        let mut tasks: Vec<TaskEstimate> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        for e in estimate_tasks(&open, &history, now, |t| self.factor_for(t), lanes) {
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
            let raw = run_ms(o, &history, 1.0).0;
            let factor = self.factor_for(o);
            remember(&mut self.made, &o.id, raw);
            remember(&mut self.corrected, &o.id, raw * factor);
            changed = true;
        }
        if changed {
            self.save();
        }
        let categories: HashMap<&str, &str> = inputs.iter().map(|i| (i.id.as_str(), i.category.as_deref().unwrap_or("other"))).collect();
        let own: Vec<(String, f64)> = open.iter().map(|o| (categories[o.id.as_str()].to_string(), run_ms(o, &history, self.factor_for(o)).0 / 60_000.0)).collect();
        let mut run_minutes: Vec<(String, f64)> = Vec::new();
        for i in inputs.iter().filter(|i| ROLLUP_OPEN.contains(&i.status.as_str())) {
            // No start, line place or lane here: only the task's own run time.
            let task = i.task();
            let minutes = run_ms(&task, &history, self.factor_for(&task)).0 / 60_000.0;
            match run_minutes.iter_mut().find(|(id, _)| *id == i.id) {
                Some(entry) => entry.1 = minutes,
                None => run_minutes.push((i.id.clone(), minutes)),
            }
        }
        let accuracy = (self.records.len() >= 3).then(|| (factor, self.records.len().min(30)));
        Eta { tasks, categories: estimate_categories(&own, now, 1.0), run_minutes, accuracy }
    }
}
