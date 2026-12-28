//! The self-work watchdog (UA3.1), as a library: the same rules as packages/core/src/self-work-watchdog.ts, which stays
//! the one in use: change both together. Nothing calls it yet. `tests/self_work_watchdog.rs` replays a fixture that the
//! TypeScript writes (tools/identity/fixtures/self-work-watchdog.ts).
//!
//! While tasks wait for the local model and self-work is down, the run is restarted with a growing wait, a few times a
//! day; past that, or when the user turned it off, the waiting tasks are handed on. The timer of the TypeScript's class
//! is the caller's.

use kesher_base::js;

/// Minutes to wait before restart number 1, 2 and 3.
pub const BACKOFF_MIN: [u32; 3] = [5, 15, 60];
/// Restarts per day at most.
pub const DAILY_CAP: u32 = 6;
/// A run the user stopped is left alone this long, then its waiting tasks are handed on.
pub const USER_GRACE_MIN: u32 = 10;
/// A restarted run that works this long counts as healthy.
pub const HEALTHY_MIN: u32 = 30;

const MINUTE: f64 = 60_000.0;

/// What the watchdog remembers between looks.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct State {
    /// Restarts since the run was last healthy.
    pub attempts: u32,
    /// When the last restart was tried, ms.
    pub last_at: Option<f64>,
    /// The local date of `today`.
    pub day: Option<String>,
    /// Restarts made that day.
    pub today: u32,
    /// Since when the run has been working without a break.
    pub running_since: Option<f64>,
}

/// Where the self-work run stands.
#[allow(missing_docs)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunStatus {
    Running,
    Waiting,
    Done,
    Blocked,
    Stopped,
    Failed,
}

impl RunStatus {
    /// The TypeScript's word.
    pub fn as_str(self) -> &'static str {
        match self {
            RunStatus::Running => "running",
            RunStatus::Waiting => "waiting",
            RunStatus::Done => "done",
            RunStatus::Blocked => "blocked",
            RunStatus::Stopped => "stopped",
            RunStatus::Failed => "failed",
        }
    }
}

/// The self-work run.
#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    /// Where it stands.
    pub status: RunStatus,
    /// When it ended, ms.
    pub ended_at: Option<f64>,
    /// Why it ended.
    pub note: Option<String>,
}

/// What the watchdog sees.
#[derive(Debug, Clone, PartialEq)]
pub struct Input {
    /// Now, ms.
    pub now: f64,
    /// Tasks handed to the local model that wait for self-work.
    pub local_queued: u32,
    /// The self-work run, if any.
    pub run: Option<Run>,
    /// A game or another heavy job holds the computer.
    pub busy: bool,
    /// The local date, `YYYY-MM-DD`.
    pub date: String,
}

/// What to do now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// Nothing.
    None,
    /// Resume the last run.
    Restart(String),
    /// Hand the waiting tasks on.
    Handoff(String),
}

/// The note a run the user stopped has.
fn stopped_by_user(note: &str) -> bool {
    note.get(..14).is_some_and(|start| start.eq_ignore_ascii_case("Stopped by you"))
}

/// One look: the new state and the action (`watchdogStep`).
pub fn step(s: &State, i: &Input) -> (State, Action) {
    let mut state = s.clone();
    if state.day.as_deref() != Some(&i.date) {
        state.day = Some(i.date.clone());
        state.today = 0;
    }
    if i.run.as_ref().is_some_and(|r| matches!(r.status, RunStatus::Running | RunStatus::Waiting)) {
        let since = *state.running_since.get_or_insert(i.now);
        if i.now - since >= f64::from(HEALTHY_MIN) * MINUTE {
            state.attempts = 0;
        }
        return (state, Action::None);
    }
    state.running_since = None;
    if i.local_queued == 0 {
        state.attempts = 0;
        return (state, Action::None);
    }
    if i.busy {
        return (state, Action::None);
    }
    let ended_at = i.run.as_ref().and_then(|r| r.ended_at).or(state.last_at).unwrap_or(i.now);
    let since = i.now - ended_at.max(state.last_at.unwrap_or(0.0));
    let note = i.run.as_ref().and_then(|r| r.note.as_deref()).unwrap_or("");
    let why = match &i.run {
        None => "no run".to_string(),
        Some(run) if note.is_empty() => run.status.as_str().to_string(),
        Some(run) => format!("{}: {}", run.status.as_str(), js::head(&js::one_space(note), 160)),
    };
    // Turned off by the user: not restarted; the tasks are handed on after a short grace.
    if i.run.as_ref().is_some_and(|r| r.status == RunStatus::Stopped) && stopped_by_user(note) {
        let action = if since >= f64::from(USER_GRACE_MIN) * MINUTE {
            Action::Handoff(format!("self-work was stopped by you and {} task(s) wait for it", i.local_queued))
        } else {
            Action::None
        };
        return (state, action);
    }
    // No run cannot be restarted: wait the first backoff, then hand on.
    let can_resume = i.run.is_some();
    let next = BACKOFF_MIN.get(state.attempts as usize).filter(|_| can_resume && state.today < DAILY_CAP);
    let Some(&wait) = next else {
        let wait = f64::from(BACKOFF_MIN[if can_resume { BACKOFF_MIN.len() - 1 } else { 0 }]) * MINUTE;
        let action = if since < wait {
            Action::None
        } else if can_resume {
            Action::Handoff(format!("self-work stayed down ({why})"))
        } else {
            Action::Handoff(format!("self-work is not running ({why})"))
        };
        return (state, action);
    };
    if since < f64::from(wait) * MINUTE {
        return (state, Action::None);
    }
    state.attempts += 1;
    state.today += 1;
    state.last_at = Some(i.now);
    (state, Action::Restart(why))
}

/// What the watchdog needs from KesherAI.
pub trait Host {
    /// Now, ms.
    fn now(&mut self) -> f64;
    /// The local date of a time, `YYYY-MM-DD`.
    fn local_date(&mut self, now: f64) -> String;
    /// Tasks waiting for the local model.
    fn local_queued(&mut self) -> Result<u32, String>;
    /// The self-work run.
    fn run(&mut self) -> Result<Option<Run>, String>;
    /// Whether the computer is taken.
    fn busy(&mut self) -> Result<bool, String>;
    /// Resumes the last run.
    fn restart(&mut self, why: &str) -> Result<(), String>;
    /// Hands the waiting local tasks on; how many moved.
    fn hand_off(&mut self, why: &str) -> Result<u32, String>;
    /// Tells the user.
    fn notify(&mut self, title: &str, body: &str);
}

/// Looks at self-work now and then (`SelfWorkWatchdog`).
#[derive(Debug, Default)]
pub struct Watchdog {
    state: State,
}

impl Watchdog {
    /// The remembered state.
    pub fn state(&self) -> &State {
        &self.state
    }

    /// One look, applying what [`step`] says.
    ///
    /// # Errors
    /// What the host could not read or hand on.
    pub fn tick(&mut self, host: &mut dyn Host) -> Result<Action, String> {
        let now = host.now();
        let (local_queued, run, busy) = (host.local_queued()?, host.run()?, host.busy()?);
        let date = host.local_date(now);
        let (state, mut action) = step(&self.state, &Input { now, local_queued, run, busy, date });
        self.state = state;
        match &action {
            Action::Restart(why) => match host.restart(why) {
                Ok(()) => host.notify("Self-work restarted", &format!("Self-work restarted: {why}")),
                // Counted as an attempt, tried again after the next wait.
                Err(_) => action = Action::None,
            },
            Action::Handoff(why) => {
                let moved = host.hand_off(why)?;
                self.state.attempts = 0;
                self.state.last_at = None;
                if moved == 0 {
                    action = Action::None;
                }
            }
            Action::None => {}
        }
        Ok(action)
    }
}
