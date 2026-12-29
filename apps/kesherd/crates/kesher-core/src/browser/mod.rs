//! The browser link (`browser-bridge.ts`, `browser-ext-cdp.ts`, `cdp.ts`, `browser-cdp-tools.ts`; MC2.3): the CDP
//! recipes for one tab, the link to the extension and to KesherAI's own pane, and the model's browser tools. The rules
//! are [`crate::browser_safety`] and [`crate::privacy_small`]. Change it with the TypeScript; `tests/browser_link.rs`
//! replays the recording. Library only: nothing is switched over. The connections, the clock and the files are traits.

pub mod bridge;
pub mod page;
pub mod tools;

mod descriptions;
mod js_text;

use std::sync::{Arc, Mutex};

use crate::json::Value;

/// A CDP connection to one page.
pub trait Cdp: Send {
    /// Sends a command and gives its result. It must give up when [`Watch::check`] does.
    fn send(&mut self, method: &str, params: Option<Value>) -> Result<Value, String>;
    /// The events that came since the last call, as (method, params).
    fn events(&mut self) -> Vec<(String, Value)>;
    /// Called before a capture: the page has to be painted.
    fn painted(&mut self) {}
}

/// Time, so that tests do not wait.
pub trait Clock: Send + Sync {
    /// Milliseconds since 1970.
    fn now(&self) -> f64;
    /// Waits.
    fn sleep(&self, ms: u64);
}

#[derive(Debug, Default)]
struct State {
    stopped_at: f64,
    stops: u64,
    paused: bool,
    taken: bool,
}

/// The user's Stop, Pause and take-over. Shared, so they work while a call runs.
#[derive(Debug, Default)]
pub struct Switches(Mutex<State>);

/// What the model reads after a fresh Stop.
pub const STOPPED_MESSAGE: &str = "The user pressed Stop. Do not continue using the browser; tell the user what you were doing and wait for them.";
/// What a call that Stop ended reads.
pub const STOPPED_RUNNING_MESSAGE: &str = "The user pressed Stop in the browser. Do not continue using the browser; tell the user what you were doing.";

impl Switches {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Stop: ends running calls and refuses new ones for 10 seconds.
    pub fn stop(&self, now: f64) {
        let mut s = self.state();
        s.stopped_at = now;
        s.stops += 1;
        s.taken = false;
    }

    /// Pause or resume; `false` when nothing changed.
    pub fn set_paused(&self, on: bool) -> bool {
        std::mem::replace(&mut self.state().paused, on) != on
    }

    /// Take over or give back; `false` when nothing changed.
    pub fn set_taken(&self, on: bool) -> bool {
        std::mem::replace(&mut self.state().taken, on) != on
    }

    /// Whether the user has the pane.
    pub fn taken(&self) -> bool {
        self.state().taken
    }

    /// Whether control is paused.
    pub fn paused(&self) -> bool {
        self.state().paused
    }

    /// Why a new action is refused now.
    pub fn gate(&self, now: f64) -> Result<(), String> {
        let s = self.state();
        if s.stops > 0 && now - s.stopped_at < 10_000.0 {
            return Err(STOPPED_MESSAGE.into());
        }
        if s.paused {
            return Err(crate::browser_safety::PAUSED_MESSAGE.into());
        }
        Ok(())
    }

    /// How many Stops so far.
    pub fn stops(&self) -> u64 {
        self.state().stops
    }
}

/// The chat's own stop of one call.
pub type Abort = Arc<std::sync::atomic::AtomicBool>;

struct Running {
    label: String,
    stops: u64,
    end: f64,
    abort: Option<Abort>,
}

/// The call that runs now: its time limit, the chat's stop and the user's Stop.
pub struct Watch {
    /// The user's switches.
    pub switches: Arc<Switches>,
    clock: Arc<dyn Clock>,
    running: Mutex<Option<Running>>,
}

impl Watch {
    pub(crate) fn new(switches: Arc<Switches>, clock: Arc<dyn Clock>) -> Watch {
        Watch { switches, clock, running: Mutex::new(None) }
    }

    fn running(&self) -> std::sync::MutexGuard<'_, Option<Running>> {
        self.running.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Starts a call of at most `ms`; refused after Stop or while paused.
    pub(crate) fn begin(&self, label: &str, ms: f64, abort: Option<Abort>) -> Result<(), String> {
        let now = self.clock.now();
        self.switches.gate(now)?;
        *self.running() = Some(Running { label: label.into(), stops: self.switches.stops(), end: now + ms, abort });
        Ok(())
    }

    /// Ends it. An answer that came after Stop or the chat's stop is not given to the model.
    pub(crate) fn finish<T>(&self, result: Result<T, String>) -> Result<T, String> {
        let checked = self.check();
        *self.running() = None;
        checked.and(result)
    }

    /// Why the running call has to end now.
    pub fn check(&self) -> Result<(), String> {
        let running = self.running();
        let Some(r) = running.as_ref() else { return Ok(()) };
        if self.switches.stops() != r.stops {
            Err(STOPPED_RUNNING_MESSAGE.into())
        } else if r.abort.as_ref().is_some_and(|a| a.load(std::sync::atomic::Ordering::Relaxed)) {
            Err("Stopped.".into())
        } else if self.clock.now() >= r.end {
            Err(format!("The browser did not answer \"{}\" in time.", r.label))
        } else {
            Ok(())
        }
    }
}

/// An object from its members, in order.
pub(crate) fn obj<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// A string value.
pub(crate) fn text(s: impl Into<String>) -> Value {
    Value::Str(s.into())
}

/// A number value.
pub(crate) fn num(n: f64) -> Value {
    Value::number(n)
}

/// JavaScript's `Math.round`.
pub(crate) fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}
