//! Pure task inbox timing and ETA calculations.

use std::collections::HashMap;

const MINUTE_MS: f64 = 60_000.0;
const FALLBACK_MS_PER_STEP: f64 = 20_000.0;
const ACCURACY_WINDOW: usize = 30;
const MAX_ACCURACY_RECORDS: usize = 200;

/// The fields used by the inbox ETA calculation. Timestamps are epoch milliseconds.
#[derive(Clone, Copy, Debug)]
pub struct EtaInput<'a> {
    pub id: &'a str,
    pub status: &'a str,
    pub provider: &'a str,
    pub model_used: Option<&'a str>,
    pub model: Option<&'a str>,
    pub kind: &'a str,
    pub category: Option<&'a str>,
    pub started_at: Option<f64>,
    pub ended_at: Option<f64>,
    pub steps: Option<f64>,
    pub queue_pos: Option<f64>,
    pub est_steps: Option<f64>,
}

impl EtaInput<'_> {
    fn effective_model(&self) -> Option<&str> {
        self.model_used
            .or(self.model)
            .filter(|model| !model.is_empty())
    }

    fn is_open(&self) -> bool {
        matches!(self.status, "running" | "waiting" | "queued")
    }
}

/// The history used to estimate a task's own run time.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EstimateBasis {
    Model,
    Provider,
    Kind,
    All,
    Steps,
}

#[derive(Debug, PartialEq)]
pub struct TaskEstimate {
    pub est_minutes: f64,
    pub eta_at: f64,
    pub basis: EstimateBasis,
}

#[derive(Debug, PartialEq)]
pub struct CategoryEstimate<'a> {
    pub category: &'a str,
    pub open: usize,
    pub est_minutes: f64,
    pub eta_at: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AccuracyRecord {
    pub est_ms: f64,
    pub actual_ms: f64,
}

#[derive(Debug, PartialEq)]
pub struct EtaAccuracy {
    pub factor: f64,
    pub runs: usize,
}

#[derive(Debug)]
pub struct EtaResult<'a> {
    pub tasks: HashMap<&'a str, TaskEstimate>,
    pub categories: Vec<CategoryEstimate<'a>>,
    pub run_minutes: HashMap<&'a str, f64>,
    pub accuracy: Option<EtaAccuracy>,
}

/// Estimates from earlier polls and the measured runs used to correct new estimates.
#[derive(Debug, Default)]
pub struct EtaMemory {
    pub made: HashMap<String, f64>,
    /// Oldest record first.
    pub records: Vec<AccuracyRecord>,
}

/// The default number of concurrent tasks for a provider.
pub fn default_lanes(provider: &str) -> usize {
    if provider == "ghostcli" {
        3
    } else {
        1
    }
}

struct RunSample<'a> {
    task: &'a EtaInput<'a>,
    ms: f64,
    steps: Option<f64>,
}

fn nonzero(value: Option<f64>) -> Option<f64> {
    value.filter(|value| *value != 0.0 && !value.is_nan())
}

fn is_real_run(ms: f64, steps: Option<f64>) -> bool {
    ms >= MINUTE_MS && steps.is_none_or(|steps| steps >= 3.0)
}

fn median(values: &mut [f64]) -> f64 {
    values.sort_unstable_by(f64::total_cmp);
    let middle = values.len() / 2;
    if values.len().is_multiple_of(2) {
        (values[middle - 1] + values[middle]) / 2.0
    } else {
        values[middle]
    }
}

fn run_ms(task: &EtaInput<'_>, history: &[RunSample<'_>], factor: f64) -> (f64, EstimateBasis) {
    use EstimateBasis::*;

    let est_steps = nonzero(task.est_steps);
    for (basis, minimum_samples) in [(Model, 1), (Provider, 2), (Kind, 2), (All, 1)] {
        let samples: Vec<_> = history
            .iter()
            .filter(|sample| {
                let same_kind = sample.task.kind == task.kind;
                let same_provider = same_kind && sample.task.provider == task.provider;
                match basis {
                    Model => {
                        same_provider
                            && task.effective_model().is_some()
                            && sample.task.effective_model() == task.effective_model()
                    }
                    Provider => same_provider,
                    Kind => same_kind,
                    All => true,
                    Steps => unreachable!(),
                }
            })
            .collect();
        if samples.len() < minimum_samples {
            continue;
        }

        if let Some(steps) = est_steps {
            let mut per_step: Vec<_> = samples
                .iter()
                .filter_map(|sample| sample.steps.map(|steps| sample.ms / steps))
                .collect();
            if per_step.len() >= 2 {
                let ms = median(&mut per_step) * steps * factor;
                return (ms.max(MINUTE_MS), basis);
            }
        }
        let mut times: Vec<_> = samples.iter().map(|sample| sample.ms).collect();
        return ((median(&mut times) * factor).max(MINUTE_MS), basis);
    }
    (
        (est_steps.unwrap_or(10.0) * FALLBACK_MS_PER_STEP * factor).max(MINUTE_MS),
        Steps,
    )
}

fn accuracy_factor(records: &[AccuracyRecord]) -> f64 {
    let mut ratios: Vec<_> = records
        .iter()
        .rev()
        .filter(|record| record.est_ms > 0.0 && record.actual_ms > 0.0)
        .take(ACCURACY_WINDOW)
        .map(|record| record.actual_ms / record.est_ms)
        .collect();
    if ratios.len() < 3 {
        1.0
    } else {
        median(&mut ratios).clamp(0.5, 2.0)
    }
}

/// Estimate task completion, category effort and individual run times using
/// the standard provider lane counts. Updates the caller's estimate memory.
pub fn eta_of<'a>(inputs: &[EtaInput<'a>], now: f64, memory: &mut EtaMemory) -> EtaResult<'a> {
    eta_of_with_lanes(inputs, now, memory, default_lanes)
}

/// Calculate ETA with a custom lane count for each provider.
pub fn eta_of_with_lanes<'a>(
    inputs: &[EtaInput<'a>],
    now: f64,
    memory: &mut EtaMemory,
    lanes: impl Fn(&str) -> usize,
) -> EtaResult<'a> {
    let mut history = Vec::new();
    for task in inputs
        .iter()
        .filter(|task| matches!(task.status, "done" | "partial"))
    {
        let (Some(start), Some(end)) = (nonzero(task.started_at), nonzero(task.ended_at)) else {
            continue;
        };
        let ms = end - start;
        let steps = nonzero(task.steps);
        if is_real_run(ms, steps) {
            history.push(RunSample { task, ms, steps });
            if let Some(est_ms) = nonzero(memory.made.get(task.id).copied()) {
                memory.records.push(AccuracyRecord {
                    est_ms,
                    actual_ms: ms,
                });
                memory.made.remove(task.id);
            }
        }
    }
    let excess = memory.records.len().saturating_sub(MAX_ACCURACY_RECORDS);
    memory.records.drain(..excess);
    let factor = accuracy_factor(&memory.records);

    let mut provider_indices = HashMap::new();
    let mut by_provider = Vec::<(_, Vec<_>)>::new();
    let mut run_minutes = HashMap::new();
    let mut category_indices = HashMap::new();
    let mut categories: Vec<CategoryEstimate<'_>> = Vec::new();
    let category_by_id: HashMap<_, _> = inputs
        .iter()
        .map(|task| (task.id, task.category.unwrap_or("other")))
        .collect();
    for task in inputs {
        let open = task.is_open();
        if !open && !matches!(task.status, "held" | "deferred-quota" | "waiting-batch") {
            continue;
        }
        let (ms, basis) = run_ms(task, &history, factor);
        let minutes = ms / MINUTE_MS;
        run_minutes.insert(task.id, minutes);
        if !open {
            continue;
        }
        let index = *provider_indices.entry(task.provider).or_insert_with(|| {
            by_provider.push((task.provider, Vec::new()));
            by_provider.len() - 1
        });
        by_provider[index].1.push((task, ms, basis));
        if task.status == "running" && !memory.made.contains_key(task.id) {
            memory
                .made
                .insert(task.id.to_owned(), run_ms(task, &history, 1.0).0);
        }

        let category = category_by_id[task.id];
        let index = *category_indices.entry(category).or_insert_with(|| {
            categories.push(CategoryEstimate {
                category,
                open: 0,
                est_minutes: 0.0,
                eta_at: now,
            });
            categories.len() - 1
        });
        categories[index].open += 1;
        categories[index].est_minutes += minutes;
    }
    for category in &mut categories {
        category.est_minutes = category.est_minutes.round().max(1.0);
        category.eta_at = now + category.est_minutes * MINUTE_MS;
    }

    let mut tasks = HashMap::new();
    for (provider, mut queue) in by_provider {
        let mut free = vec![now; lanes(provider).max(1).min(queue.len())];
        // Stable queue order breaks ties, and running tasks go first in input order.
        queue.sort_by(|(a, ..), (b, ..)| {
            let priority = |task: &EtaInput<'_>| {
                if task.status == "running" {
                    (false, 0.0)
                } else {
                    (true, nonzero(task.queue_pos).unwrap_or(1e9))
                }
            };
            let (waiting_a, pos_a) = priority(a);
            let (waiting_b, pos_b) = priority(b);
            waiting_a.cmp(&waiting_b).then_with(|| pos_a.total_cmp(&pos_b))
        });
        for (task, ms, basis) in queue {
            let first_free = free
                .iter_mut()
                .min_by(|a, b| a.total_cmp(b))
                .expect("at least one lane");
            let eta_at = if task.status == "running" {
                let left = nonzero(task.started_at)
                    .map_or(ms, |started| (ms - (now - started)).max(MINUTE_MS / 2.0));
                now + left
            } else {
                *first_free + ms
            };
            *first_free = eta_at;
            tasks.insert(
                task.id,
                TaskEstimate {
                    est_minutes: ((eta_at - now) / MINUTE_MS).round().max(1.0),
                    eta_at,
                    basis,
                },
            );
        }
    }

    EtaResult {
        tasks,
        categories,
        run_minutes,
        accuracy: (memory.records.len() >= 3).then_some(EtaAccuracy {
            factor,
            runs: memory.records.len().min(ACCURACY_WINDOW),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: f64 = 1_800_000_000_000.0;

    fn task(id: &str) -> EtaInput<'_> {
        EtaInput {
            id,
            status: "queued",
            provider: "helpers",
            model_used: None,
            model: Some("m1"),
            kind: "code",
            category: None,
            started_at: None,
            ended_at: None,
            steps: None,
            queue_pos: None,
            est_steps: None,
        }
    }

    fn finished(id: &str, minutes: f64) -> EtaInput<'_> {
        EtaInput {
            status: "done",
            started_at: Some(NOW - minutes * MINUTE_MS),
            ended_at: Some(NOW),
            ..task(id)
        }
    }

    #[test]
    fn measured_model_history_and_running_task_queue() {
        let running = EtaInput {
            status: "running",
            started_at: Some(NOW - 5.0 * MINUTE_MS),
            ..task("a")
        };
        let waiting = EtaInput {
            queue_pos: Some(1.0),
            ..task("b")
        };
        let other = EtaInput {
            provider: "other",
            model: None,
            kind: "design",
            ..finished("design", 4.0)
        };
        let inputs = [
            finished("one", 10.0),
            finished("two", 20.0),
            other,
            waiting,
            running,
        ];
        let result = eta_of(&inputs, NOW, &mut EtaMemory::default());
        assert_eq!(result.run_minutes["a"], 15.0);
        assert_eq!(result.tasks["a"].basis, EstimateBasis::Model);
        assert_eq!(result.tasks["a"].est_minutes, 10.0);
        assert_eq!(result.tasks["b"].est_minutes, 25.0);
        assert_eq!(result.tasks["b"].eta_at, NOW + 25.0 * MINUTE_MS);
    }

    #[test]
    fn step_fallback_and_category_effort() {
        let ten = EtaInput {
            category: Some("x"),
            est_steps: Some(30.0),
            ..task("ten")
        };
        let five = EtaInput {
            category: Some("x"),
            est_steps: Some(15.0),
            ..task("five")
        };
        let held = EtaInput {
            status: "held",
            est_steps: Some(3.0),
            ..task("held")
        };
        let result = eta_of(&[ten, five, held], 0.0, &mut EtaMemory::default());
        assert_eq!(result.tasks["ten"].basis, EstimateBasis::Steps);
        assert_eq!(result.run_minutes["held"], 1.0);
        assert_eq!(result.tasks.len(), 2);
        assert_eq!(
            result.categories,
            [CategoryEstimate {
                category: "x",
                open: 2,
                est_minutes: 15.0,
                eta_at: 15.0 * MINUTE_MS,
            }]
        );
    }

    #[test]
    fn ghostcli_has_three_lanes() {
        let ghost = |id| EtaInput {
            provider: "ghostcli",
            kind: "task",
            model: None,
            ..task(id)
        };
        let mut inputs = vec![ghost("sample1"), ghost("sample2")];
        for sample in &mut inputs {
            sample.status = "done";
            sample.started_at = Some(NOW - 10.0 * MINUTE_MS);
            sample.ended_at = Some(NOW);
        }
        let ids = ["t1", "t2", "t3", "t4"];
        for (id, pos) in ids.into_iter().zip([1.0, 2.0, 3.0, 4.0]).rev() {
            inputs.push(EtaInput {
                queue_pos: Some(pos),
                ..ghost(id)
            });
        }
        let result = eta_of(&inputs, NOW, &mut EtaMemory::default());
        assert_eq!(
            ids.map(|id| result.tasks[id].est_minutes),
            [10.0, 10.0, 10.0, 20.0]
        );
    }

    #[test]
    fn step_rates_scale_with_task_size_and_empty_runs_are_filtered() {
        let sample = |id, minutes, steps| EtaInput {
            steps: Some(steps),
            model: None,
            ..finished(id, minutes)
        };
        let inputs = [
            sample("a", 10.0, 20.0),
            sample("b", 20.0, 40.0),
            sample("empty", 5.0, 1.0),
            EtaInput {
                model: None,
                est_steps: Some(60.0),
                ..task("big")
            },
        ];
        let result = eta_of(&inputs, NOW, &mut EtaMemory::default());
        assert_eq!(result.run_minutes["big"], 30.0);
        assert_eq!(result.tasks["big"].basis, EstimateBasis::Provider);
        assert!(!is_real_run(5_000.0, None));
        assert!(!is_real_run(5.0 * MINUTE_MS, Some(1.0)));
        assert!(is_real_run(5.0 * MINUTE_MS, Some(12.0)));
    }

    #[test]
    fn estimates_are_recorded_once_and_correct_later_runs() {
        let mut memory = EtaMemory::default();
        let running = EtaInput {
            status: "running",
            started_at: Some(NOW),
            ..task("t1")
        };
        eta_of(&[running], NOW + 1_000.0, &mut memory);
        let done = EtaInput {
            status: "done",
            ended_at: Some(NOW + 600_000.0),
            ..running
        };
        eta_of(&[done], NOW + 700_000.0, &mut memory);
        eta_of(&[done], NOW + 700_000.0, &mut memory);
        assert_eq!(
            memory.records,
            [AccuracyRecord {
                est_ms: 200_000.0,
                actual_ms: 600_000.0,
            }]
        );
        assert_eq!(accuracy_factor(&memory.records), 1.0);

        memory.records = vec![
            AccuracyRecord {
                est_ms: 10.0,
                actual_ms: 15.0,
            };
            3
        ];
        let result = eta_of(&[task("next")], NOW, &mut memory);
        assert_eq!(
            result.accuracy,
            Some(EtaAccuracy {
                factor: 1.5,
                runs: 3,
            })
        );
        assert_eq!(result.run_minutes["next"], 5.0);
    }
}
