//! The plans of `gate/chat-gate.ts` and `gate/gate-store.ts`: makes a plan for a message, runs it in the background,
//! takes the user's choices for the right chat only, and keeps the scheduled steps for a restart.

use std::collections::HashSet;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use super::lock;
use super::runner::{Links, Pc, PlanChat, Refused, Runner, Snapshot, StepState, When};
use crate::gate_plan::{ask_plan, plan_order, AskJson, GateText, ManifestEntry, PlanStep, MAX_STEPS, MODEL_KINDS};
use crate::json::Value;

/// How long a new plan waits before its first step, so its order can still change.
pub const PLAN_START_DELAY_MS: u64 = 8000;
/// The most plans kept in the file.
pub const STORED_PLANS_MAX: usize = 50;

/// Where scheduled plan steps are kept across restarts.
pub trait PlanStore: Send + Sync {
    /// The saved entries.
    fn load(&self) -> Vec<Value>;
    /// Replaces them.
    fn save(&self, items: Vec<Value>);
}

/// One saved plan, checked.
#[derive(Debug, Clone)]
pub struct Stored {
    /// The plan.
    pub plan_id: String,
    /// Its chat.
    pub chat_id: String,
    /// Its steps.
    pub steps: Vec<PlanStep>,
    /// Where it was.
    pub snapshot: Snapshot,
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn stored_step(t: &Value) -> Option<PlanStep> {
    let Some(Value::Arr(depends)) = t.get("dependsOn") else { return None };
    Some(PlanStep {
        id: text(t, "id")?.to_string(),
        kind: text(t, "kind").filter(|k| MODEL_KINDS.contains(k))?.to_string(),
        model: text(t, "model")?.to_string(),
        input: text(t, "input")?.to_string(),
        depends_on: depends.iter().map(|d| d.as_str().map(str::to_string)).collect::<Option<_>>()?,
        est_sec: t.get("estSec").and_then(Value::as_f64)?,
    })
}

/// `checkStored`, and as strict as a new plan about its steps (at most 8, known kinds, one id each, no circle): a
/// damaged or edited file cannot make the gate run something odd.
pub fn check_stored(x: &Value) -> Option<Stored> {
    let snap = x.get("snapshot")?;
    let Some(Value::Arr(all)) = x.get("plan")?.get("steps") else { return None };
    let steps: Vec<PlanStep> = all.iter().map(stored_step).collect::<Option<_>>()?;
    let once = steps.iter().map(|s| s.id.as_str()).collect::<HashSet<_>>().len() == steps.len();
    let step_id = text(snap, "stepId")?.to_string();
    if steps.is_empty() || steps.len() > MAX_STEPS || !once || plan_order(&steps).is_none() || !steps.iter().any(|s| s.id == step_id) {
        return None;
    }
    let at = match snap.get("at") {
        None => None,
        Some(at) => Some(at.as_f64()?),
    };
    let after_free = snap.get("afterFree") == Some(&Value::Bool(true));
    if at.is_none() && !after_free {
        return None;
    }
    let Some(Value::Obj(states)) = snap.get("states") else { return None };
    let states = states.iter().map(|(id, s)| Some((id.clone(), StepState::named(s.as_str()?)?))).collect::<Option<_>>()?;
    let results = match snap.get("results") {
        Some(Value::Obj(m)) => m.clone(),
        _ => Vec::new(),
    };
    Some(Stored { plan_id: text(x, "planId")?.to_string(), chat_id: text(x, "chatId")?.to_string(), steps, snapshot: Snapshot { states, results, step_id, at, after_free } })
}

/// `planSummary`: the plan in a few lines, as the gate's answer.
pub fn plan_summary(steps: &[PlanStep], he: bool) -> String {
    let order: Vec<&PlanStep> = plan_order(steps).unwrap_or_else(|| steps.iter().collect());
    let total: f64 = order.iter().map(|s| s.est_sec).sum();
    let minutes = Value::number((total / 60.0).ceil()).write();
    let lines: Vec<String> = order
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let (about, unit) = if he { ("כ-", "שנ׳") } else { ("~", "s") };
            format!("{}. {} — {} ({about}{} {unit}): {}", i + 1, s.kind, s.model, Value::number(s.est_sec).write(), kesher_base::js::head(&s.input, 120))
        })
        .collect();
    let n = order.len();
    let (head, tail) = if he {
        (format!("התוכנית ({n} שלבים, כ-{minutes} דק׳), אחד אחרי השני:"), "כל תוצאה תופיע כאן כשהשלב שלה מסתיים. אפשר לשנות את הסדר לפני ההתחלה, לבטל או לדלג על שלב.")
    } else {
        (format!("The plan ({n} steps, about {minutes} min), one after another:"), "Each result shows up here when its step ends. You can change the order before it starts, cancel or skip a step.")
    };
    format!("{head}\n{}\n\n{tail}", lines.join("\n"))
}

fn no_plan() -> GateText {
    GateText { he: "התוכנית הזאת כבר לא רצה".into(), en: "That plan is no longer running".into() }
}

/// The running plans, in the order they started.
#[derive(Default)]
struct Running(Mutex<Vec<(String, Arc<Runner>)>>);

fn save(running: &Running, store: Option<&dyn PlanStore>) {
    let Some(store) = store else { return };
    // One save at a time, so an older list cannot land after a newer one.
    let all = lock(&running.0);
    let items = all.iter().filter_map(|(id, runner)| {
        let snapshot = runner.snapshot()?;
        let steps = runner.steps().iter().map(PlanStep::to_value).collect();
        Some(Value::Obj(vec![
            ("planId".to_string(), Value::text(id)),
            ("chatId".to_string(), Value::Str(runner.chat_id())),
            ("plan".to_string(), Value::Obj(vec![("steps".to_string(), Value::Arr(steps))])),
            ("snapshot".to_string(), snapshot.to_value()),
        ]))
    });
    store.save(items.take(STORED_PLANS_MAX).collect());
}

/// The gate's plans.
pub struct Plans {
    pc: Arc<dyn Pc>,
    store: Option<Arc<dyn PlanStore>>,
    start_delay: Duration,
    running: Arc<Running>,
}

impl Plans {
    /// Plans on this PC; `start_delay` is [`PLAN_START_DELAY_MS`] outside tests.
    pub fn new(pc: Arc<dyn Pc>, store: Option<Arc<dyn PlanStore>>, start_delay: Duration) -> Plans {
        Plans { pc, store, start_delay, running: Arc::default() }
    }

    /// Asks for a plan of the message and keeps it; [`Plans::begin`] starts it once the answer is posted. Its steps.
    pub fn plan(&self, ask: Arc<dyn AskJson>, request: &str, plan_id: &str, chat: Arc<dyn PlanChat>, stopped: Option<&AtomicBool>) -> Result<Vec<PlanStep>, String> {
        let models = chat.manifest();
        let steps = ask_plan(ask, request, &models, stopped, None)?;
        self.add(plan_id, steps.clone(), models, chat, None)?;
        Ok(steps)
    }

    fn add(&self, plan_id: &str, steps: Vec<PlanStep>, models: Vec<ManifestEntry>, chat: Arc<dyn PlanChat>, resume: Option<&Snapshot>) -> Result<(), String> {
        let (running, store): (Weak<Running>, _) = (Arc::downgrade(&self.running), self.store.clone());
        let changed = Box::new(move || {
            if let Some(running) = running.upgrade() {
                save(&running, store.as_deref());
            }
        });
        let runner = Arc::new(Runner::new(plan_id, steps, models, Links { pc: self.pc.clone(), chat, changed }, self.start_delay, resume));
        let mut all = lock(&self.running.0);
        if all.iter().any(|(id, _)| id == plan_id) {
            return Err("A plan with this id is running.".to_string());
        }
        all.push((plan_id.to_string(), runner));
        Ok(())
    }

    /// Runs a kept plan in the background. `false`: no such plan, or it could not start (it is dropped).
    pub fn begin(&self, plan_id: &str) -> bool {
        let Some(runner) = self.any(plan_id).filter(|r| r.claim()) else { return false };
        let (running, store, id) = (self.running.clone(), self.store.clone(), plan_id.to_string());
        let started = std::thread::Builder::new()
            .name("gate-plan".to_string())
            .spawn(move || {
                runner.run();
                lock(&running.0).retain(|(held, _)| *held != id);
                save(&running, store.as_deref());
            })
            .is_ok();
        if !started {
            lock(&self.running.0).retain(|(held, _)| held != plan_id);
        }
        started
    }

    /// Puts back the steps that were scheduled when KesherAI closed; a plan whose chat is gone is dropped.
    pub fn restore(&self, chat_for: &dyn Fn(&str) -> Option<Arc<dyn PlanChat>>) -> usize {
        let saved = self.store.as_ref().map_or_else(Vec::new, |s| s.load());
        let mut restored = 0;
        for plan in saved.iter().filter_map(check_stored).take(STORED_PLANS_MAX) {
            let Some(chat) = chat_for(&plan.chat_id) else { continue };
            let models = chat.manifest();
            let added = self.add(&plan.plan_id, plan.steps, models, chat, Some(&plan.snapshot)).is_ok();
            restored += usize::from(added && self.begin(&plan.plan_id));
        }
        save(&self.running, self.store.as_deref());
        restored
    }

    fn any(&self, plan_id: &str) -> Option<Arc<Runner>> {
        lock(&self.running.0).iter().find(|(id, _)| id == plan_id).map(|(_, r)| r.clone())
    }

    /// A chat's own plan only.
    fn of(&self, chat_id: &str, plan_id: &str) -> Option<Arc<Runner>> {
        self.any(plan_id).filter(|r| r.chat_id() == chat_id)
    }

    fn saved(&self, done: bool) -> bool {
        if done {
            save(&self.running, self.store.as_deref());
        }
        done
    }

    /// Cancels a chat's plan.
    pub fn cancel(&self, chat_id: &str, plan_id: &str) -> bool {
        self.of(chat_id, plan_id).inspect(|r| r.cancel()).is_some()
    }

    /// Skips one step.
    pub fn skip(&self, chat_id: &str, plan_id: &str, step_id: &str) -> bool {
        self.of(chat_id, plan_id).is_some_and(|r| r.skip(step_id))
    }

    /// Changes the order before the plan starts.
    pub fn reorder(&self, chat_id: &str, plan_id: &str, order: &[&str]) -> Result<(), Refused> {
        self.of(chat_id, plan_id).ok_or_else(no_plan)?.reorder(order)
    }

    /// "Smaller model".
    pub fn smaller(&self, chat_id: &str, plan_id: &str) -> Result<String, Refused> {
        self.of(chat_id, plan_id).ok_or_else(no_plan)?.use_smaller()
    }

    /// "Wait until free".
    pub fn wait_free(&self, chat_id: &str, plan_id: &str) -> bool {
        self.of(chat_id, plan_id).is_some_and(|r| r.wait_until_free())
    }

    /// "Schedule", or a new time.
    pub fn schedule(&self, chat_id: &str, plan_id: &str, when: When) -> bool {
        let done = self.of(chat_id, plan_id).is_some_and(|r| r.schedule(when));
        self.saved(done)
    }

    /// Takes a step off the schedule (from the Scheduled list, which does not know the chat).
    pub fn unschedule(&self, plan_id: &str) -> bool {
        let done = self.any(plan_id).is_some_and(|r| r.unschedule());
        self.saved(done)
    }

    /// A new time from the Scheduled list.
    pub fn reschedule(&self, plan_id: &str, when: When) -> bool {
        let done = self.any(plan_id).is_some_and(|r| r.reschedule(when));
        self.saved(done)
    }

    /// Every scheduled step, for the Scheduled list.
    pub fn scheduled(&self) -> Vec<Value> {
        let all = lock(&self.running.0).clone();
        all.iter()
            .filter_map(|(id, runner)| {
                let snap = runner.snapshot()?;
                let step = runner.steps().into_iter().find(|s| s.id == snap.step_id)?;
                let mut out = vec![
                    ("id", Value::text(id)),
                    ("chatId", Value::Str(runner.chat_id())),
                    ("stepId", Value::text(&step.id)),
                    ("title", Value::text(kesher_base::js::head(&step.input, 120))),
                    ("kind", Value::text(&step.kind)),
                ];
                out.extend(snap.at.map(|at| ("due", Value::number(at))));
                out.push(("afterFree", Value::Bool(snap.after_free)));
                Some(Value::Obj(out.into_iter().map(|(k, v)| (k.to_string(), v)).collect()))
            })
            .collect()
    }

    /// A chat's running plans with each step's state.
    pub fn running(&self, chat_id: &str) -> Vec<Value> {
        let all = lock(&self.running.0).clone();
        all.iter()
            .filter(|(_, r)| r.chat_id() == chat_id)
            .map(|(id, r)| Value::Obj(vec![("planId".to_string(), Value::text(id)), ("states".to_string(), r.states())]))
            .collect()
    }
}
