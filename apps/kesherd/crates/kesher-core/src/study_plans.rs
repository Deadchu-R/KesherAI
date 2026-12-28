//! Study plans and the course's own model: `core/study-plans.ts` and `core/study-model.ts`. Library only: nothing
//! calls it. The plans are a text in, a text out (the caller owns the file); the model switch loads through the
//! caller and is moved on by `tick` where the TypeScript uses a timer. Plans are as `JSON.stringify` wrote them.

use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::json::Value;

const DAY_MS: f64 = 86_400_000.0;

fn number(plan: &Value, key: &str) -> f64 {
    plan.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn has_id(plan: &Value, id: &str) -> bool {
    plan.get("id").and_then(Value::as_str) == Some(id)
}

/// Every plan, soonest due first; a missing or damaged file has none.
pub fn list(text: Option<&str>) -> Vec<Value> {
    let mut plans = match text.and_then(Value::parse) {
        Some(Value::Arr(plans)) => plans,
        _ => Vec::new(),
    };
    plans.sort_by(|a, b| number(a, "due").total_cmp(&number(b, "due")));
    plans
}

/// Minutes already planned per day: the open steps of every plan but `except`.
pub fn busy(text: Option<&str>, except: Option<&str>) -> Value {
    let mut days: Vec<(String, f64)> = Vec::new();
    for plan in list(text).iter().filter(|p| !except.is_some_and(|id| has_id(p, id))) {
        let Some(Value::Arr(steps)) = plan.get("steps") else { continue };
        for step in steps.iter().filter(|s| s.get("done") != Some(&Value::Bool(true))) {
            let date = step.get("date").and_then(Value::as_str).unwrap_or("undefined");
            let minutes = number(step, "minutes");
            match days.iter_mut().find(|(d, _)| d == date) {
                Some((_, sum)) => *sum += minutes,
                None => days.push((date.to_string(), minutes)),
            }
        }
    }
    Value::Obj(days.into_iter().map(|(date, sum)| (date, Value::number(sum))).collect())
}

/// The file's new text with `plan` added or replaced. Plans long past their due day leave after two weeks.
pub fn put(text: Option<&str>, plan: &Value, now_ms: f64) -> String {
    let id = plan.get("id").and_then(Value::as_str);
    let mut plans = list(text);
    plans.retain(|p| p.get("id").and_then(Value::as_str) != id && number(p, "due") > now_ms - 14.0 * DAY_MS);
    plans.push(plan.clone());
    Value::Arr(plans).write()
}

/// One plan.
pub fn get(text: Option<&str>, id: &str) -> Option<Value> {
    list(text).into_iter().find(|p| has_id(p, id))
}

/// The file's new text without the plan.
pub fn remove(text: Option<&str>, id: &str) -> String {
    let mut plans = list(text);
    plans.retain(|p| !has_id(p, id));
    Value::Arr(plans).write()
}

/// How long study work may be idle before the earlier model comes back.
pub const BACK_AFTER_MS: f64 = 180_000.0;
/// How often the switch asks whether the loaded model is still in use.
const ASK_EVERY_MS: u64 = 3000;
/// The message of a stopped wait (the route answers it with status 499).
pub const STOPPED: &str = "Stopped while waiting for the course's model.";

/// The engine, as the switch sees it.
pub trait Engine: Sync {
    /// The GGUF loaded now.
    fn loaded(&self) -> Option<String>;
    /// Loads a GGUF (the user's chat model setting stays).
    fn load(&self, path: &str) -> Result<(), String>;
    /// What uses the loaded model: `chat` or `self-work`.
    fn busy(&self) -> Option<&'static str>;
    /// Waits.
    fn wait(&self, ms: u64);
    /// The time in milliseconds.
    fn now_ms(&self) -> f64;
}

#[derive(Debug, Clone)]
struct Waiting {
    want: String,
    now: Option<String>,
    why: &'static str,
    since: f64,
}

#[derive(Default)]
struct State {
    waiting: Option<Waiting>,
    forced: bool,
    back: Option<String>,
    active: usize,
    back_at: Option<f64>,
}

fn base_name(path: &str) -> &str {
    let separator = |c: char| c == '/' || (cfg!(windows) && c == '\\');
    let path = path.trim_end_matches(separator);
    path.rsplit(separator).next().unwrap_or(path)
}

/// `StudyModelSwitch`: loads a course's own model for study work and puts the earlier one back.
pub struct ModelSwitch<E> {
    engine: E,
    back_after_ms: f64,
    state: Mutex<State>,
    /// Held while a model is being switched: one switch at a time.
    loading: Mutex<()>,
}

impl<E: Engine> ModelSwitch<E> {
    pub fn new(engine: E, back_after_ms: f64) -> Self {
        ModelSwitch { engine, back_after_ms, state: Mutex::default(), loading: Mutex::default() }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What a course waits for, if one does, and whether another model was put in.
    pub fn status(&self) -> Value {
        let state = self.state();
        let mut members = Vec::new();
        if let Some(w) = &state.waiting {
            let mut waiting = vec![("want".to_string(), Value::text(w.want.as_str()))];
            if let Some(now) = &w.now {
                waiting.push(("now".to_string(), Value::text(now.as_str())));
            }
            waiting.push(("why".to_string(), Value::text(w.why)));
            waiting.push(("since".to_string(), Value::number(w.since)));
            members.push(("waiting".to_string(), Value::Obj(waiting)));
        }
        members.push(("switched".to_string(), Value::Bool(state.back.is_some())));
        Value::Obj(members)
    }

    /// "Switch now": stop waiting for the chat or self-work.
    pub fn now(&self) {
        self.state().forced = true;
    }

    /// Runs study work on a model file, loading it first when another is loaded.
    pub fn run_on<T>(&self, path: &str, stopped: &dyn Fn() -> bool, run: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        self.state().back_at = None;
        if self.engine.loaded().as_deref() != Some(path) {
            let _one = self.loading.lock().unwrap_or_else(PoisonError::into_inner);
            self.switch_to(path, stopped)?;
        }
        self.state().active += 1;
        let _done = Done(self);
        run()
    }

    fn switch_to(&self, path: &str, stopped: &dyn Fn() -> bool) -> Result<(), String> {
        if self.engine.loaded().as_deref() == Some(path) {
            return Ok(());
        }
        let mut why = self.engine.busy();
        while let Some(used_by) = why {
            {
                let mut state = self.state();
                if state.forced {
                    break;
                }
                let now = self.engine.loaded().filter(|p| !p.is_empty()).map(|p| base_name(&p).to_string());
                let since = state.waiting.as_ref().map_or_else(|| self.engine.now_ms(), |w| w.since);
                state.waiting = Some(Waiting { want: base_name(path).to_string(), now, why: used_by, since });
                if stopped() {
                    state.waiting = None;
                    return Err(STOPPED.to_string());
                }
            }
            self.engine.wait(ASK_EVERY_MS);
            why = self.engine.busy();
        }
        let loaded = self.engine.loaded();
        {
            let mut state = self.state();
            state.waiting = None;
            state.forced = false;
            if state.back.is_none() {
                state.back = loaded;
            }
        }
        self.engine.load(path)
    }

    /// Puts the earlier model back once study work has been idle long enough; call it now and then.
    pub fn tick(&self) {
        let back = {
            let mut state = self.state();
            if !state.back_at.is_some_and(|at| self.engine.now_ms() >= at) {
                return;
            }
            state.back_at = None;
            if state.active > 0 {
                return;
            }
            state.back.take()
        };
        let Some(back) = back.filter(|b| !b.is_empty()) else { return };
        let _one = self.loading.lock().unwrap_or_else(PoisonError::into_inner);
        if self.engine.loaded().as_deref() != Some(back.as_str()) {
            let _ = self.engine.load(&back);
        }
    }
}

/// Counts study work out, also when it fails.
struct Done<'a, E: Engine>(&'a ModelSwitch<E>);

impl<E: Engine> Drop for Done<'_, E> {
    fn drop(&mut self) {
        let mut state = self.0.state();
        state.active -= 1;
        if state.active == 0 && state.back.is_some() {
            state.back_at = Some(self.0.engine.now_ms() + self.0.back_after_ms);
        }
    }
}
