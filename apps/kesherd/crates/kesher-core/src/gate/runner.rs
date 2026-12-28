//! `gate/plan-runner.ts`: runs one checked plan, a step at a time: the PC, the graphics memory, the model, the step,
//! and a media model unloaded right after. A failed step is tried once more. A busy PC pauses the plan with the choices
//! (a smaller model, wait, a time). The user's choices come from other threads while [`Runner::run`] works.
//!
//! Stricter than the app in one place: a step skipped while it waits for room does not run.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use kesher_base::js;

use super::lock;
use crate::gate_plan::{check_order, pick_smaller, plan_order, preflight, GateText, ManifestEntry, PlanStep, MEDIA_KINDS};
use crate::json::Value;

/// How often a paused plan checks the PC again.
pub const BUSY_RECHECK_MS: u64 = 15_000;

/// Why the PC cannot take a heavy step; `soft` for a game or heavy app (a smaller model that fits may still go).
#[derive(Debug, Clone)]
pub struct Busy {
    /// The reason.
    pub text: GateText,
    /// A game or heavy app.
    pub soft: bool,
}

/// The PC every plan shares. A `stop` set means the call is no longer wanted.
pub trait Pc: Send + Sync {
    /// Runs `job` as the one heavy job.
    fn heavy(&self, label: GateText, job: &mut dyn FnMut() -> Result<Value, String>) -> Result<Value, String>;
    /// Why a heavy step cannot start now.
    fn busy(&self) -> Option<Busy>;
    /// Free graphics memory (MB); `None` when unknown.
    fn free_vram_mb(&self) -> Option<f64>;
    /// What KesherAI's own models hold and may give back (MB).
    fn own_vram_mb(&self) -> f64;
    /// Unloads KesherAI's own models.
    fn free_own(&self);
    /// Unloads the media engines.
    fn unload_media(&self);
    /// Unloads the main chat model.
    fn unload_main(&self);
    /// Milliseconds since 1970.
    fn now_ms(&self) -> f64;
}

/// The chat a plan belongs to.
pub trait PlanChat: Send + Sync {
    /// The chat's id.
    fn chat_id(&self) -> String;
    /// The models its plan may use.
    fn manifest(&self) -> Vec<ManifestEntry>;
    /// Loads a chat or code file as the main model.
    fn load(&self, entry: &ManifestEntry, stop: &AtomicBool) -> Result<(), String>;
    /// Runs one step with the results of the steps it uses (`{stepId: result}`).
    fn run_step(&self, step: &PlanStep, inputs: &Value, stop: &AtomicBool) -> Result<Value, String>;
    /// A plan change for the chat.
    fn emit(&self, plan_id: &str, update: Value, text: GateText);
}

/// One step's state.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum StepState {
    /// Not started.
    Pending,
    /// Running.
    Running,
    /// Done.
    Done,
    /// Failed twice.
    Failed,
    /// Left out.
    Skipped,
}

const STATES: [(StepState, &str); 5] = [(StepState::Pending, "pending"), (StepState::Running, "running"), (StepState::Done, "done"), (StepState::Failed, "failed"), (StepState::Skipped, "skipped")];

impl StepState {
    fn name(self) -> &'static str {
        STATES.iter().find(|(s, _)| *s == self).map_or("pending", |(_, n)| n)
    }

    /// A state by its name in the file.
    pub fn named(name: &str) -> Option<StepState> {
        STATES.iter().find(|(_, n)| *n == name).map(|(s, _)| *s)
    }
}

/// A user's answer that was refused, in both languages.
pub type Refused = GateText;

/// When a scheduled step starts.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum When {
    /// Milliseconds since 1970.
    At(f64),
    /// When the game or heavy app closes.
    Free,
}

/// The choice in force for the step that waits.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    Hold,
    Wait,
    Scheduled,
}

#[derive(Debug, Clone)]
struct Mode {
    step: String,
    kind: Kind,
    at: Option<f64>,
    after_free: bool,
    since: f64,
}

impl Mode {
    fn new(step: &str, kind: Kind, since: f64) -> Mode {
        Mode { step: step.to_string(), kind, at: None, after_free: false, since }
    }
}

struct Waiting {
    step: String,
    smaller: Result<String, GateText>,
}

/// What a plan keeps while a step waits for its time, to go on after a restart.
#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    /// The steps' states, by id, in the plan's first order.
    pub states: Vec<(String, StepState)>,
    /// The finished results, in the order they came.
    pub results: Vec<(String, Value)>,
    /// The waiting step.
    pub step_id: String,
    /// When it starts.
    pub at: Option<f64>,
    /// Starts when the PC is free.
    pub after_free: bool,
}

impl Snapshot {
    /// As the plans' file holds it.
    pub fn to_value(&self) -> Value {
        let states = self.states.iter().map(|(id, s)| (id.clone(), Value::text(s.name()))).collect();
        let mut out = vec![
            ("states".to_string(), Value::Obj(states)),
            ("results".to_string(), Value::Obj(self.results.clone())),
            ("stepId".to_string(), Value::text(&self.step_id)),
        ];
        out.extend(self.at.map(|at| ("at".to_string(), Value::number(at))));
        out.extend(self.after_free.then(|| ("afterFree".to_string(), Value::Bool(true))));
        Value::Obj(out)
    }
}

struct Inner {
    steps: Vec<PlanStep>,
    models: Vec<ManifestEntry>,
    states: Vec<(String, StepState)>,
    results: Vec<(String, Value)>,
    step_stop: HashMap<String, Arc<AtomicBool>>,
    begun: bool,
    order_rev: u64,
    smaller_for: HashSet<String>,
    mode: Option<Mode>,
    waiting: Option<Waiting>,
    /// A choice was made: the current pause ends.
    woken: bool,
    freed_main: Option<String>,
    resumed: bool,
}

impl Inner {
    fn state(&self, id: &str) -> Option<StepState> {
        self.states.iter().find(|(s, _)| s == id).map(|(_, state)| *state)
    }

    fn set_state(&mut self, id: &str, state: StepState) {
        if let Some(held) = self.states.iter_mut().find(|(s, _)| s == id) {
            held.1 = state;
        }
    }

    fn model(&self, name: &str) -> Option<&ManifestEntry> {
        self.models.iter().find(|m| m.name == name)
    }

    fn set_loaded(&mut self, name: &str, loaded: bool) {
        if let Some(m) = self.models.iter_mut().find(|m| m.name == name) {
            m.loaded = Some(loaded);
        }
    }

    fn inputs(&self, step: &PlanStep) -> Value {
        Value::Obj(step.depends_on.iter().filter_map(|d| self.results.iter().find(|(id, _)| id == d).cloned()).collect())
    }
}

/// How a step, or the wait for its room, ended.
enum Ended {
    Ok,
    Next,
    Stopped,
    Cancelled,
    Requeue,
    NewModel,
}

fn line(he: String, en: String) -> GateText {
    GateText { he, en }
}

/// MB as `9.5 GB` (`toFixed(1)`: a tie goes up).
fn gb(mb: f64) -> String {
    format!("{:.1} GB", (mb.max(0.0) / 1024.0 * 10.0 + 0.5).floor() / 10.0)
}

fn update(phase: &str, members: Vec<(&str, Value)>) -> Value {
    Value::Obj(std::iter::once(("phase", Value::text(phase))).chain(members).map(|(k, v)| (k.to_string(), v)).collect())
}

fn number(n: f64) -> String {
    Value::number(n).write()
}

fn not_waiting() -> GateText {
    line("אין שלב שממתין עכשיו".into(), "No step is waiting now".into())
}

/// What a runner works through.
pub struct Links {
    /// The PC.
    pub pc: Arc<dyn Pc>,
    /// The plan's chat.
    pub chat: Arc<dyn PlanChat>,
    /// Told after each change of the card: what waits for a time may have changed.
    pub changed: Box<dyn Fn() + Send + Sync>,
}

/// Runs one plan.
pub struct Runner {
    plan_id: String,
    pc: Arc<dyn Pc>,
    chat: Arc<dyn PlanChat>,
    start_delay: Duration,
    inner: Mutex<Inner>,
    wake: Condvar,
    cancelled: AtomicBool,
    claimed: AtomicBool,
    /// Told after each change of the card: what waits for a time may have changed.
    changed: Box<dyn Fn() + Send + Sync>,
}

impl Runner {
    /// A runner of a checked plan. `resume` goes on from a saved, scheduled step.
    pub fn new(plan_id: &str, steps: Vec<PlanStep>, models: Vec<ManifestEntry>, links: Links, start_delay: Duration, resume: Option<&Snapshot>) -> Runner {
        let Links { pc, chat, changed } = links;
        let mut inner = Inner {
            states: steps.iter().map(|s| (s.id.clone(), StepState::Pending)).collect(),
            steps,
            models,
            results: Vec::new(),
            step_stop: HashMap::new(),
            begun: false,
            order_rev: 0,
            smaller_for: HashSet::new(),
            mode: None,
            waiting: None,
            woken: false,
            freed_main: None,
            resumed: false,
        };
        if let Some(saved) = resume {
            for (id, state) in &mut inner.states {
                // A step that was running when the app closed runs again.
                let was = saved.states.iter().find(|(s, _)| s == id).map(|(_, state)| *state);
                *state = was.filter(|s| matches!(s, StepState::Done | StepState::Failed | StepState::Skipped)).unwrap_or(StepState::Pending);
            }
            inner.results.clone_from(&saved.results);
            inner.begun = inner.states.iter().any(|(_, s)| *s != StepState::Pending);
            inner.mode = Some(Mode { at: saved.at, after_free: saved.after_free, ..Mode::new(&saved.step_id, Kind::Scheduled, pc.now_ms()) });
            inner.resumed = true;
        }
        Runner { plan_id: plan_id.to_string(), pc, chat, start_delay, inner: Mutex::new(inner), wake: Condvar::new(), cancelled: AtomicBool::new(false), claimed: AtomicBool::new(false), changed }
    }

    /// Whether the caller is the one to run it: only the first call says yes.
    pub fn claim(&self) -> bool {
        !self.claimed.swap(true, SeqCst)
    }

    /// The chat it belongs to.
    pub fn chat_id(&self) -> String {
        self.chat.chat_id()
    }

    /// The steps in their order now.
    pub fn steps(&self) -> Vec<PlanStep> {
        lock(&self.inner).steps.clone()
    }

    /// Each step's state, `{id: state}`.
    pub fn states(&self) -> Value {
        Value::Obj(lock(&self.inner).states.iter().map(|(id, s)| (id.clone(), Value::text(s.name()))).collect())
    }

    /// What to keep for a restart: only while a step waits for a time.
    pub fn snapshot(&self) -> Option<Snapshot> {
        let inner = lock(&self.inner);
        let m = inner.mode.as_ref().filter(|m| m.kind == Kind::Scheduled && (m.at.is_some() || m.after_free))?;
        Some(Snapshot { states: inner.states.clone(), results: inner.results.clone(), step_id: m.step.clone(), at: m.at, after_free: m.after_free })
    }

    fn emit(&self, update: Value, text: GateText) {
        self.chat.emit(&self.plan_id, update, text);
        (self.changed)();
    }

    fn done_waiting(&self, mut inner: std::sync::MutexGuard<'_, Inner>) {
        inner.woken = true;
        drop(inner);
        self.wake.notify_all();
    }

    /// Cancels the whole plan; finished results are kept.
    pub fn cancel(&self) {
        let inner = lock(&self.inner);
        self.cancelled.store(true, SeqCst);
        inner.step_stop.values().for_each(|s| s.store(true, SeqCst));
        self.done_waiting(inner);
    }

    /// Skips a waiting or running step; whether it still could be.
    pub fn skip(&self, step_id: &str) -> bool {
        let mut inner = lock(&self.inner);
        if !matches!(inner.state(step_id), Some(StepState::Pending | StepState::Running)) {
            return false;
        }
        inner.set_state(step_id, StepState::Skipped);
        if let Some(stop) = inner.step_stop.get(step_id) {
            stop.store(true, SeqCst);
        }
        true
    }

    /// Changes the steps' order before the first one gets its room.
    pub fn reorder(&self, order: &[&str]) -> Result<(), Refused> {
        let mut inner = lock(&self.inner);
        if inner.begun || self.cancelled.load(SeqCst) {
            return Err(line("התוכנית כבר התחילה; אי אפשר לשנות את הסדר".into(), "The plan has already started; the order can no longer change".into()));
        }
        let steps: Vec<PlanStep> = check_order(&inner.steps, order)?.into_iter().cloned().collect();
        inner.steps.clone_from(&steps);
        inner.order_rev += 1;
        drop(inner);
        let kinds: Vec<&str> = steps.iter().map(|s| s.kind.as_str()).collect();
        let ids = steps.iter().map(|s| Value::text(&s.id)).collect();
        self.emit(update("reordered", vec![("order", Value::Arr(ids))]), line(format!("הסדר עודכן: {}", kinds.join(" ← ")), format!("New order: {}", kinds.join(" → "))));
        self.done_waiting(lock(&self.inner));
        Ok(())
    }

    /// "Smaller model" for the waiting step; the model's name.
    pub fn use_smaller(&self) -> Result<String, Refused> {
        let mut inner = lock(&self.inner);
        let waiting = inner.waiting.as_ref().ok_or_else(not_waiting)?;
        let step_id = waiting.step.clone();
        let to = waiting.smaller.clone()?;
        let at = inner.steps.iter().position(|s| s.id == step_id).ok_or_else(not_waiting)?;
        let from_load = inner.model(&inner.steps[at].model).map(|m| m.load_sec).ok_or_else(not_waiting)?;
        let to_load = inner.model(&to).map(|m| m.load_sec).ok_or_else(not_waiting)?;
        let step = &mut inner.steps[at];
        step.model.clone_from(&to);
        step.est_sec = (step.est_sec - from_load + to_load).max(1.0);
        let (kind, est) = (step.kind.clone(), step.est_sec);
        inner.smaller_for.insert(step_id.clone());
        // Picking it means "go with it".
        if let Some(mode) = inner.mode.take() {
            inner.mode = Some(Mode::new(&mode.step, Kind::Wait, mode.since));
        }
        drop(inner);
        let members = vec![("stepId", Value::text(&step_id)), ("model", Value::text(&to)), ("estSec", Value::number(est))];
        self.emit(update("model", members), line(format!("השלב {kind} יעבור עם {to} הקטן יותר"), format!("The {kind} step will use the smaller {to}")));
        self.done_waiting(lock(&self.inner));
        Ok(to)
    }

    /// Puts a new choice on the waiting step, when the one in force passes `from`.
    fn choose(&self, from: impl Fn(Option<&Waiting>, Kind) -> bool, kind: Kind, when: Option<When>) -> bool {
        let mut inner = lock(&self.inner);
        let Some(mode) = inner.mode.as_ref().filter(|m| from(inner.waiting.as_ref(), m.kind)) else { return false };
        let mut next = Mode::new(&mode.step, kind, mode.since);
        match when {
            Some(When::At(at)) => next.at = Some(at),
            Some(When::Free) => next.after_free = true,
            None => {}
        }
        inner.mode = Some(next);
        self.done_waiting(inner);
        true
    }

    /// "Wait until free".
    pub fn wait_until_free(&self) -> bool {
        self.choose(|w, _| w.is_some(), Kind::Wait, None)
    }

    /// "Schedule" the waiting step.
    pub fn schedule(&self, when: When) -> bool {
        self.choose(|w, _| w.is_some(), Kind::Scheduled, Some(when))
    }

    /// Changes the time of a step that is scheduled.
    pub fn reschedule(&self, when: When) -> bool {
        self.choose(|w, kind| w.is_some() && kind == Kind::Scheduled, Kind::Scheduled, Some(when))
    }

    /// Takes a step off the schedule: it waits for a choice again.
    pub fn unschedule(&self) -> bool {
        self.choose(|_, kind| kind == Kind::Scheduled, Kind::Hold, None)
    }

    /// Waits, ending early on cancel or a choice.
    fn nap(&self, how_long: Duration) {
        let inner = lock(&self.inner);
        let idle = |i: &mut Inner| !i.woken && !self.cancelled.load(SeqCst);
        let (mut inner, _) = self.wake.wait_timeout_while(inner, how_long, idle).unwrap_or_else(std::sync::PoisonError::into_inner);
        inner.woken = false;
    }

    /// Runs the plan to its end: `done`, `stopped` or `cancelled`.
    pub fn run(&self) -> &'static str {
        let (total, resumed) = {
            let inner = lock(&self.inner);
            (inner.steps.len(), inner.resumed)
        };
        if !resumed {
            let steps = self.steps();
            let kinds: Vec<String> = plan_order(&steps).unwrap_or_default().iter().map(|s| s.kind.clone()).collect();
            let values = Value::Arr(steps.iter().map(PlanStep::to_value).collect());
            self.emit(update("start", vec![("steps", values)]), line(format!("תוכנית ב-{total} שלבים: {}", kinds.join(" ← ")), format!("A plan in {total} steps: {}", kinds.join(" → "))));
            if !self.start_delay.is_zero() {
                // A choice made before the start does not end this pause.
                lock(&self.inner).woken = false;
                self.nap(self.start_delay);
            }
        }
        // The next step is picked again each time: the order may change while the first step waits for room.
        let mut visited: HashSet<String> = {
            let inner = lock(&self.inner);
            inner.states.iter().filter(|(_, s)| resumed && *s != StepState::Pending).map(|(id, _)| id.clone()).collect()
        };
        let status = loop {
            if self.cancelled.load(SeqCst) {
                break "cancelled";
            }
            let next = plan_order(&lock(&self.inner).steps).and_then(|all| all.into_iter().find(|s| !visited.contains(&s.id)).cloned());
            let Some(step) = next else { break "done" };
            visited.insert(step.id.clone());
            let (state, blocked) = {
                let inner = lock(&self.inner);
                (inner.state(&step.id), step.depends_on.iter().any(|d| inner.state(d) != Some(StepState::Done)))
            };
            if state == Some(StepState::Skipped) {
                self.skipped_by_user(&step);
                continue;
            }
            if blocked {
                lock(&self.inner).set_state(&step.id, StepState::Skipped);
                let members = vec![("stepId", Value::text(&step.id)), ("why", Value::text("dependency"))];
                let kind = &step.kind;
                self.emit(update("skipped", members), line(format!("דילגתי על {kind}: שלב שהוא צריך לא הסתיים"), format!("Skipped {kind}: a step it needs did not finish")));
                continue;
            }
            match self.run_step(&step.id, visited.len(), total) {
                Ended::Requeue => {
                    visited.remove(&step.id);
                }
                Ended::Cancelled => break "cancelled",
                Ended::Stopped => break "stopped",
                Ended::Ok | Ended::Next | Ended::NewModel => {}
            }
        };
        lock(&self.inner).waiting = None;
        self.reload_main();
        let results = lock(&self.inner).results.clone();
        let n = results.len();
        let text = match status {
            "done" => line(format!("התוכנית הסתיימה ({n}/{total} שלבים)"), format!("The plan is done ({n}/{total} steps)")),
            "cancelled" => line(format!("התוכנית בוטלה; {n} שלבים שהסתיימו נשמרו"), format!("The plan was cancelled; {n} finished steps are kept")),
            _ => line(format!("התוכנית נעצרה; {n} שלבים שהסתיימו נשמרו"), format!("The plan stopped; {n} finished steps are kept")),
        };
        self.emit(update("done", vec![("status", Value::text(status)), ("results", Value::Obj(results))]), text);
        status
    }

    fn skipped_by_user(&self, step: &PlanStep) {
        let members = vec![("stepId", Value::text(&step.id)), ("why", Value::text("user"))];
        self.emit(update("skipped", members), line(format!("דילגתי על {}", step.kind), format!("Skipped {}", step.kind)));
    }

    fn step_now(&self, id: &str) -> Option<PlanStep> {
        lock(&self.inner).steps.iter().find(|s| s.id == id).cloned()
    }

    fn unload(&self, entry: &ManifestEntry) {
        if MEDIA_KINDS.contains(&entry.kind.as_str()) {
            self.pc.unload_media();
        } else {
            self.pc.unload_main();
        }
        lock(&self.inner).set_loaded(&entry.name, false);
    }

    /// One step with its checks and its one retry.
    fn run_step(&self, id: &str, n: usize, total: usize) -> Ended {
        let (step, entry) = loop {
            let Some(step) = self.step_now(id) else { return Ended::Next };
            let entry = lock(&self.inner).model(&step.model).cloned();
            let Some(entry) = entry else {
                lock(&self.inner).set_state(id, StepState::Failed);
                let members = vec![("stepId", Value::text(id)), ("error", Value::Str(format!("Unknown model {}", step.model))), ("willRetry", Value::Bool(false))];
                self.emit(update("failed", members), line(format!("אין מודל {}", step.model), format!("No model {}", step.model)));
                return Ended::Stopped;
            };
            match self.wait_for_room(&step, &entry) {
                Ended::NewModel => {}
                Ended::Ok => break (step, entry),
                Ended::Next => {
                    self.skipped_by_user(&step);
                    return Ended::Next;
                }
                other => return other,
            }
        };
        // A chat or code step loads its own model as the chat's: nothing to load back after the plan.
        if entry.path.is_some() && !MEDIA_KINDS.contains(&entry.kind.as_str()) {
            lock(&self.inner).freed_main = None;
        }
        let kind = step.kind.clone();
        for attempt in 0..2 {
            let stop = Arc::new(AtomicBool::new(false));
            {
                let mut inner = lock(&self.inner);
                if self.cancelled.load(SeqCst) {
                    return Ended::Cancelled;
                }
                if inner.state(id) == Some(StepState::Skipped) {
                    drop(inner);
                    self.skipped_by_user(&step);
                    return Ended::Next;
                }
                inner.step_stop.insert(id.to_string(), stop.clone());
                inner.set_state(id, StepState::Running);
            }
            let label = line(format!("שלב בתוכנית: {kind} ({})", entry.name), format!("Plan step: {kind} ({})", entry.name));
            let got = self.pc.heavy(label, &mut || self.job(&step, &entry.name, n, total, &stop));
            lock(&self.inner).step_stop.remove(id);
            let got = got.and_then(|result| if stop.load(SeqCst) { Err("aborted".to_string()) } else { Ok(result) });
            match got {
                Ok(result) => {
                    {
                        let mut inner = lock(&self.inner);
                        inner.results.push((id.to_string(), result.clone()));
                        inner.set_state(id, StepState::Done);
                    }
                    let members = vec![("stepId", Value::text(id)), ("result", result)];
                    self.emit(update("stepDone", members), line(format!("שלב {n}/{total} הסתיים: {kind}"), format!("Step {n}/{total} done: {kind}")));
                    return Ended::Ok;
                }
                Err(why) => {
                    if self.cancelled.load(SeqCst) {
                        return Ended::Cancelled;
                    }
                    if lock(&self.inner).state(id) == Some(StepState::Skipped) {
                        self.skipped_by_user(&step);
                        return Ended::Next;
                    }
                    let error = js::head(&why, 300);
                    let retry = attempt == 0;
                    let text = if retry {
                        line(format!("שלב {kind} נכשל; מפנה זיכרון ומנסה שוב"), format!("Step {kind} failed; freeing memory and trying again"))
                    } else {
                        line(format!("שלב {kind} נכשל שוב: {error}"), format!("Step {kind} failed again: {error}"))
                    };
                    self.emit(update("failed", vec![("stepId", Value::text(id)), ("error", Value::text(error)), ("willRetry", Value::Bool(retry))]), text);
                    // Free the memory before the retry, and after the last failure.
                    self.unload(&entry);
                }
            }
        }
        lock(&self.inner).set_state(id, StepState::Failed);
        Ended::Stopped
    }

    /// The heavy job of one step: load, run, and unload a media model.
    fn job(&self, step: &PlanStep, model: &str, n: usize, total: usize, stop: &AtomicBool) -> Result<Value, String> {
        if stop.load(SeqCst) {
            return Err("aborted".to_string());
        }
        let entry = lock(&self.inner).model(model).cloned().ok_or("Unknown model")?;
        if entry.loaded != Some(true) {
            let load = number(entry.load_sec);
            let members = vec![("stepId", Value::text(&step.id)), ("model", Value::text(&entry.name)), ("loadSec", Value::number(entry.load_sec))];
            self.emit(update("loading", members), line(format!("טוען את {} (כ-{load} שנ׳)", entry.name), format!("Loading {} (~{load} s)", entry.name)));
            // A media model is loaded by its tool.
            if entry.path.is_some() {
                self.chat.load(&entry, stop)?;
            }
            lock(&self.inner).set_loaded(&entry.name, true);
        }
        let members = vec![("stepId", Value::text(&step.id)), ("step", Value::number(n as f64)), ("total", Value::number(total as f64))];
        self.emit(update("running", members), line(format!("שלב {n}/{total}: {}", step.kind), format!("Step {n}/{total}: {}", step.kind)));
        let inputs = lock(&self.inner).inputs(step);
        let result = self.chat.run_step(step, &inputs, stop);
        // A media model goes right after its step; the chat model keeps its idle time.
        if MEDIA_KINDS.contains(&entry.kind.as_str()) {
            self.unload(&entry);
        }
        result
    }

    /// Waits until the PC can take the step and its model fits. `Next`: the step was skipped while it waited.
    fn wait_for_room(&self, step: &PlanStep, entry: &ManifestEntry) -> Ended {
        let rev = {
            let mut inner = lock(&self.inner);
            if inner.mode.as_ref().is_some_and(|m| m.step != step.id) {
                inner.mode = None;
            }
            inner.order_rev
        };
        let mut said = String::new();
        loop {
            let smaller = {
                let mut inner = lock(&self.inner);
                inner.woken = false;
                inner.smaller_for.contains(&step.id)
            };
            // A smaller model the user picked may run beside a game, as long as it fits the free memory.
            let mut reason = self.pc.busy().filter(|b| !(b.soft && smaller));
            let loaded = lock(&self.inner).model(&entry.name).and_then(|m| m.loaded) == Some(true);
            let (mut free, mut own, mut unload_first) = (None, 0.0, false);
            if reason.is_none() && !loaded {
                free = self.pc.free_vram_mb();
                own = self.pc.own_vram_mb();
                let pf = preflight(entry.vram_mb, free, own);
                unload_first = pf.ok && pf.unload_first;
                if !pf.ok {
                    let (name, need, have) = (&entry.name, gb(pf.need_mb), gb(pf.free_after_mb));
                    let text = line(format!("אין מספיק זיכרון גרפי ל-{name}: צריך {need}, פנוי {have}"), format!("Not enough graphics memory for {name}: needs {need}, {have} free"));
                    reason = Some(Busy { text, soft: false });
                }
            }
            if reason.is_some() && free.is_none() {
                free = self.pc.free_vram_mb();
                own = self.pc.own_vram_mb();
            }
            let now = self.pc.now_ms();
            let mut inner = lock(&self.inner);
            // What the user did while the PC was read.
            if self.cancelled.load(SeqCst) {
                return Ended::Cancelled;
            }
            if inner.order_rev != rev {
                return Ended::Requeue;
            }
            if inner.steps.iter().any(|s| s.id == step.id && s.model != step.model) {
                return Ended::NewModel;
            }
            if inner.state(&step.id) == Some(StepState::Skipped) {
                inner.waiting = None;
                inner.mode = None;
                return Ended::Next;
            }
            // A scheduled time that came: start as soon as the PC is free.
            if let Some(m) = inner.mode.as_ref().filter(|m| m.kind == Kind::Scheduled && m.at.is_some_and(|at| now >= at)) {
                inner.mode = Some(Mode::new(&m.step, Kind::Wait, m.since));
            }
            let holding = inner.mode.as_ref().is_some_and(|m| m.kind == Kind::Hold || (m.kind == Kind::Scheduled && m.at.is_some()));
            if reason.is_none() && !holding {
                if unload_first {
                    drop(inner);
                    self.free_own_for();
                    inner = lock(&self.inner);
                }
                inner.waiting = None;
                inner.mode = None;
                inner.begun = true;
                return Ended::Ok;
            }
            // In a chat nothing starts by itself on a busy PC until the user picks.
            let mode = inner.mode.get_or_insert_with(|| Mode::new(&step.id, Kind::Hold, now)).clone();
            let shown = reason.as_ref().map(|b| b.text.clone()).unwrap_or_else(|| {
                if mode.kind == Kind::Scheduled {
                    line("מתוזמן".into(), "Scheduled".into())
                } else {
                    line("המחשב פנוי עכשיו".into(), "The PC is free now".into())
                }
            });
            let pick = pick_smaller(entry, &inner.models, free, own).map(|m| m.name.clone());
            let kind = match mode.kind {
                Kind::Hold => "hold",
                Kind::Wait => "wait",
                Kind::Scheduled => "scheduled",
            };
            let mut choices = vec![("mode".to_string(), Value::text(kind))];
            choices.push(match &pick {
                Ok(name) => ("smaller".to_string(), Value::text(name)),
                Err(why) => ("smallerWhy".to_string(), why.to_value()),
            });
            choices.extend(mode.at.map(|at| ("at".to_string(), Value::number(at))));
            choices.extend(mode.after_free.then(|| ("afterFree".to_string(), Value::Bool(true))));
            choices.extend(reason.is_none().then(|| ("free".to_string(), Value::Bool(true))));
            choices.push(("since".to_string(), Value::number(mode.since)));
            let choices = Value::Obj(choices);
            inner.waiting = Some(Waiting { step: step.id.clone(), smaller: pick });
            drop(inner);
            let key = format!("{}{}", shown.en, choices.write());
            if key != said {
                said = key;
                let mut why = vec![("he".to_string(), Value::text(&shown.he)), ("en".to_string(), Value::text(&shown.en))];
                why.extend(reason.as_ref().filter(|b| b.soft).map(|_| ("soft".to_string(), Value::Bool(true))));
                let members = vec![("stepId", Value::text(&step.id)), ("reason", Value::Obj(why)), ("choices", choices)];
                self.emit(update("paused", members), line(format!("ממתין: {}", shown.he), format!("Waiting: {}", shown.en)));
            }
            self.nap(Duration::from_millis(BUSY_RECHECK_MS));
        }
    }

    /// Unloads KesherAI's own models, remembering the chat model to load it back after the plan.
    fn free_own_for(&self) {
        let main = lock(&self.inner).models.iter().find(|m| m.path.is_some() && m.loaded == Some(true) && !MEDIA_KINDS.contains(&m.kind.as_str())).map(|m| m.name.clone());
        self.pc.free_own();
        let mut inner = lock(&self.inner);
        inner.models.iter_mut().filter(|m| m.path.is_some()).for_each(|m| m.loaded = Some(false));
        inner.freed_main = inner.freed_main.take().or(main);
    }

    /// Loads back the chat model unloaded for a step, when no chat model is loaded now.
    fn reload_main(&self) {
        let main = {
            let mut inner = lock(&self.inner);
            let Some(name) = inner.freed_main.take() else { return };
            if inner.models.iter().any(|m| m.path.is_some() && m.loaded == Some(true)) {
                return;
            }
            match inner.model(&name) {
                Some(m) => m.clone(),
                None => return,
            }
        };
        let (name, load) = (main.name.clone(), number(main.load_sec));
        let say = |state: &str, more: Option<f64>, text: GateText| {
            let mut members = vec![("model", Value::text(&name)), ("state", Value::text(state))];
            members.extend(more.map(|s| ("loadSec", Value::number(s))));
            self.emit(update("reload", members), text);
        };
        say("loading", Some(main.load_sec), line(format!("טוען שוב את {name} (כ-{load} שנ׳)"), format!("Loading {name} again (~{load} s)")));
        let label = line(format!("טעינה חוזרת של {name}"), format!("Load {name} again"));
        let loaded = self.pc.heavy(label, &mut || self.chat.load(&main, &AtomicBool::new(false)).map(|()| Value::Null));
        if loaded.is_ok() {
            lock(&self.inner).set_loaded(&main.name, true);
            say("ready", None, line(format!("{name} נטען שוב"), format!("{name} is loaded again")));
        } else {
            say("failed", None, line(format!("לא הצלחתי לטעון שוב את {name}; הוא ייטען בהודעה הבאה"), format!("Could not load {name} again; it loads with the next message")));
        }
    }
}
