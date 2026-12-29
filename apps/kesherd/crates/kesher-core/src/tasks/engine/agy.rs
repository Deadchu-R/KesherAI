//! The engine's Antigravity runs: the start, the run guard beside [`super::super::agy_run`], Stop, the step asks and
//! the end, as `work`, `permission`, `answer` and `editStep` of packages/core/src/inbox-runner.ts: change them
//! together. The Run ask and the notes of a freed slot are in `engine/asks.rs`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use super::runs::{number, object, Stopper, COMMANDS, LOOK_MS};
use super::{locked, word, TaskEngine};
use crate::json::Value;
use crate::tasks::agy_run::{self, gate_for, Control, Outcome};
use crate::tasks::gate::{ApprovalAsk, StepDecision, APPROVAL_MS};
use crate::tasks::run::{self, finish_run, Said, Step, Tools, Work};
use crate::tasks::schedule::Began;
use crate::tasks::watch::{limits_for, stop_note, Guard, Limits, StopReason};
use crate::tasks::schedule::Settings;

/// The guard of one run, which the run's thread feeds and a watcher looks at.
struct Watched {
    guard: Mutex<Guard>,
    limits: Limits,
    control: Arc<Control>,
}

/// The owner's Stop of one run, also before its conversation exists.
#[derive(Default)]
struct Asked {
    stopped: AtomicBool,
    control: OnceLock<Arc<Control>>,
}

impl Asked {
    fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Some(control) = self.control.get() {
            control.stop();
        }
    }

    fn stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    /// The conversation's control from now on; a Stop that came before it is passed on.
    fn hand_to(&self, control: &Arc<Control>) {
        let _ = self.control.set(Arc::clone(control));
        if self.stopped() {
            control.stop();
        }
    }
}

struct AgyHost<'a> {
    engine: &'a TaskEngine,
    id: String,
    watched: Arc<Watched>,
}

impl agy_run::Host for AgyHost<'_> {
    fn now(&mut self) -> f64 {
        self.engine.host.now()
    }

    fn step(&mut self, tool: &str, what: &str) {
        let args = object(vec![("command", Value::text(what))]);
        let now = self.engine.host.now();
        if let Some(stopped) = locked(&self.watched.guard).step(tool, &args, now) {
            self.engine.log_at_step(&self.id, "stop", "warning", &stop_note(stopped.reason, &self.watched.limits));
            self.watched.control.guard_stop(stopped.reason);
        }
    }

    fn stop_text(&mut self, reason: StopReason) -> String {
        stop_note(reason, &self.watched.limits)
    }

    fn asked(&mut self, task: &Value, ask: &ApprovalAsk) {
        self.engine.host.changed(task);
        let title = self.engine.he_unless_english("🔔 סוכן מחכה לך", "🔔 An agent is waiting for you");
        let asks = self.engine.he_unless_english("מבקש אישור לצעד:", "asks to allow a step:");
        self.engine.host.note(&object(vec![
            ("notify", Value::Str(format!("{title} · {}", self.id))),
            ("body", Value::Str(format!("{} · {asks} {}", word(task, "title"), ask.what))),
            ("path", Value::Str(format!("#/task-inbox/{}", self.id))),
            ("kind", Value::text("run-approval")),
            ("phone", Value::Bool(true)),
            ("category", Value::text("approvals")),
        ]));
    }

    fn changed(&mut self, task: &Value) {
        self.engine.host.changed(task);
    }
}

/// What the shared end of a run asks, for an agent that already ended.
pub(super) struct EndHost<'a> {
    pub(super) engine: &'a TaskEngine,
    pub(super) id: &'a str,
}

impl run::Host for EndHost<'_> {
    fn now(&mut self) -> f64 {
        self.engine.host.now()
    }
    fn prompt(&mut self, _branch: &str) -> String {
        String::new()
    }
    fn work_folder(&mut self) -> Result<Work, String> {
        Err("the run is over".into())
    }
    fn step(&mut self, _step: &Step) {}
    fn stop(&mut self) -> Option<run::Stop> {
        None
    }
    fn failure(&mut self, error: Option<&str>, _stderr: &str, _code: Option<i32>) -> run::Failed {
        run::Failed { why: error.unwrap_or("The agent failed.").to_string(), deferred: false, limited: false }
    }
    fn owner_hold(&mut self, summary: &str, no_changes: bool) -> Option<String> {
        super::runs::owner_hold(summary, no_changes)
    }
    fn already_built(&mut self, summary: &str) -> bool {
        super::runs::says_already_built(summary)
    }
    fn review(&mut self, diff: &str) -> Option<String> {
        self.engine.second_review(self.id, diff)
    }
    fn leftovers(&mut self) -> Option<String> {
        self.engine.leftovers()
    }
    fn started(&mut self) {}
    fn changed(&mut self, task: &Value) {
        self.engine.host.changed(task);
    }
    fn failure_hint(&mut self, code: &str) -> Value {
        super::runs::failure_hint(code)
    }
}

impl TaskEngine {
    /// Starts the Antigravity task the scheduler claimed: its work folder, then the conversation on its own thread.
    pub(super) fn start_agy(&self, id: &str, quiet: bool) -> Result<(), crate::tasks::state::Refusal> {
        let Some(engine) = self.me.upgrade() else { return Ok(()) };
        let Some(running) = self.host.begin_run() else { return self.not_started(id, "an update waits") };
        let task = self.task(id)?;
        self.host.changed(&task);
        // Stop is taken from here on: making the work folder fetches and installs, which takes a while.
        let asked = Arc::new(Asked::default());
        let stopper: Stopper = {
            let asked = Arc::clone(&asked);
            Arc::new(move || asked.stop())
        };
        locked(&self.stops).insert(id.to_string(), Arc::clone(&stopper));
        let work = match self.work_folder(&task, "antigravity", "agy") {
            Ok(work) => work,
            Err(why) => {
                let why = format!("Could not make the work folder: {why}");
                self.over(id, &stopper);
                self.not_started(id, &why)?;
                if asked.stopped() {
                    let now = self.host.now();
                    let scheduler = locked(&self.scheduler);
                    self.change(|st| {
                        scheduler.write_end(st, id, "failed", Some(run::USER_STOP), now);
                        Ok(())
                    })?;
                }
                return Ok(());
            }
        };
        let now = self.host.now();
        {
            let mut scheduler = locked(&self.scheduler);
            self.change(|st| {
                scheduler.began(st, id, &Began { branch: work.branch.clone(), base_sha: work.base_sha.clone(), model_used: None, resume: None }, now);
                Ok(())
            })?;
        }
        let task = self.task(id)?;
        self.host.changed(&task);
        if !quiet && !asked.stopped() {
            self.host.note(&object(vec![
                ("notify", Value::text(self.en_unless_hebrew("✦ Antigravity התחיל", "✦ Antigravity started"))),
                ("body", Value::Str(format!("{id}: {}", word(&task, "title")))),
                ("path", Value::Str(format!("#/task-inbox/{id}"))),
                ("ref", Value::Str(format!("agy-{id}"))),
                ("phone", Value::Bool(true)),
                ("category", Value::text("bigTasks")),
            ]));
        }
        let settings = self.host.settings();
        let commands: Vec<String> = match settings.get("commands") {
            Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => COMMANDS.iter().map(|c| (*c).to_string()).collect(),
        };
        let control = Arc::new(Control::new(gate_for(&task, &work.path, &commands, self.host.approval_ms().unwrap_or(APPROVAL_MS))));
        let limits = limits_for(number(&task, "maxMinutes").unwrap_or(0.0), number(&settings, "maxMinutes"), number(&settings, "stallMinutes"), number(&settings, "maxRequests"));
        let watched = Arc::new(Watched { guard: Mutex::new(Guard::new(limits, &work.path, false, now)), limits, control: Arc::clone(&control) });
        self.log_run(id, "run-start", "info", vec![("requests", 0.0)], "");
        asked.hand_to(&control);
        locked(&self.controls).insert(id.to_string(), Arc::clone(&control));
        let id = id.to_string();
        std::thread::spawn(move || {
            let _running = running;
            if let Err(why) = engine.follow_agy(&id, &work, now, watched, &asked) {
                eprintln!("[tasks] {id}: the run's end was not saved: {why}");
                if let Err(e) = engine.dropped(&id, "Antigravity", &why) {
                    eprintln!("[tasks] {id}: {}", e.error);
                }
            }
            engine.over(&id, &stopper);
        });
        Ok(())
    }

    /// The stall and ceiling rules, while the conversation blocks its thread.
    fn watch(&self, watched: &Watched, work: &Work, id: &str, done: &AtomicBool) {
        let mut looked = self.host.now();
        while !done.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(200));
            let now = self.host.now();
            if now - looked < LOOK_MS {
                continue;
            }
            looked = now;
            // Waiting for the owner's answer is not a stall.
            let hold = self.task(id).is_ok_and(|t| word(&t, "status") == "needs-approval");
            let stopped = locked(&watched.guard).tick(now, hold, &mut || work.fingerprint(self.git.as_ref()));
            if let Some(stopped) = stopped {
                self.log_at_step(id, "stop", "warning", &stop_note(stopped.reason, &watched.limits));
                watched.control.guard_stop(stopped.reason);
            }
        }
    }

    fn follow_agy(&self, id: &str, work: &Work, started_at: f64, watched: Arc<Watched>, asked: &Asked) -> Result<(), String> {
        let settings = self.host.settings();
        let repo = std::path::PathBuf::from(word(&settings, "repo"));
        let has_file = |p: &str| repo.join(p).exists();
        let plan = agy_run::Plan {
            id,
            started_at,
            worktree: &work.path,
            model: word(&settings, "model"),
            base_check: word(&settings, "baseCheck"),
            ask_steps: matches!(settings.get("askSteps"), Some(Value::Bool(true))),
            has_file: &has_file,
        };
        let control = Arc::clone(&watched.control);
        let done = AtomicBool::new(false);
        let outcome = std::thread::scope(|scope| {
            scope.spawn(|| self.watch(&watched, work, id, &done));
            let mut host = AgyHost { engine: self, id: id.to_string(), watched: Arc::clone(&watched) };
            let outcome = agy_run::run(&self.queue, &mut host, &control, self.git.as_ref(), &plan, |cwd, handlers| {
                if asked.stopped() {
                    return Err("stopped before it started".into());
                }
                self.host.agy(cwd, handlers)
            });
            done.store(true, Ordering::SeqCst);
            outcome
        })?;
        locked(&self.controls).remove(id);
        let ended = match outcome {
            Outcome::Ended(ended) => ended,
            Outcome::NotStarted | Outcome::TakenOver => return self.dropped(id, "Antigravity", "the task was taken over").map_err(|e| e.error),
        };
        let task = self.task(id).map_err(|e| e.error)?;
        let programs = self.host.programs();
        let tools = Tools { git: self.git.as_ref(), programs: programs.as_ref() };
        let finish = self.end_plan(&task);
        let mut host = EndHost { engine: self, id };
        let said = Said { ok: ended.ok, why: ended.why, quota: ended.quota, by: "antigravity", limited: false, stuck: false };
        match finish_run(&self.queue, &mut host, &tools, &finish, work, started_at, said)? {
            run::Outcome::Ended(ended) => self.agy_ended(id, &work.repo, &ended).map_err(|e| e.error),
            _ => self.dropped(id, "Antigravity", "the task was taken over").map_err(|e| e.error),
        }
    }

    /// After the end is in the file: the folder, the result file, what failed last, the retry, the freed slot and the next.
    fn agy_ended(&self, id: &str, repo: &str, ended: &run::Ended) -> Result<(), crate::tasks::state::Refusal> {
        self.give_back(id, repo, ended)?;
        let next = self.decide(id, ended)?;
        self.board_end(id)?;
        self.write_result(id)?;
        self.design_after_run(id, ended, next.is_some());
        let was = word(&self.task(id)?, "runBy").to_string();
        let order = self.failover_order();
        let now = self.host.now();
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        let actions = {
            let mut scheduler = locked(&self.scheduler);
            self.change(|st| {
                if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                    super::runs::remember(t, now);
                }
                if next.is_none() {
                    let rooms = self.rooms(&scheduler, st, &settings, &facts, &was);
                    scheduler.retry_later(st, &settings, &facts, id, &rooms, &order);
                }
                scheduler.ended(st, &settings, &facts, id);
                Ok(())
            })?;
            scheduler.take_actions()
        };
        self.follow_end(id, &was, next, actions)
    }

    /// The owner's answer to an asked step; `false` when it no longer waits.
    pub(super) fn answer_step(&self, id: &str, request: &str, decision: StepDecision) -> Result<bool, crate::tasks::state::Refusal> {
        let Some(control) = locked(&self.controls).get(id).cloned() else { return Ok(false) };
        let Some(remembered) = control.answer(request, decision, self.host.now().max(0.0) as u64) else { return Ok(false) };
        if let Some(rule) = remembered {
            self.change(|st| {
                st.remember_step(rule);
                Ok(())
            })?;
        }
        Ok(true)
    }

    /// The owner's own command in place of the asked one; `false` when the step no longer waits or may not be edited.
    pub(super) fn edit_step(&self, id: &str, request: &str, edited: &str) -> Result<bool, crate::tasks::state::Refusal> {
        let Some(control) = locked(&self.controls).get(id).cloned() else { return Ok(false) };
        let rules = self.change(|st| Ok(st.step_rules()))?;
        Ok(control.edit_step(request, edited, &rules, self.host.now().max(0.0) as u64).is_ok())
    }
}
