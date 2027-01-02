//! State that belongs to one run of the app, held in a kesherd that may outlive it: the lead session and the resume
//! card start anew when the app starts again, and read their files again.

use crate::json::Value;

use super::app_calls::AppCalls;

/// How long nothing runs after the app said it closes, unless the next app (with another start) arrives first.
const CLOSING_MS: f64 = 10.0 * 60_000.0;

/// When this run of the app started (`startedAt` of its settings copy); `fallback` without one.
pub(crate) fn started_at(app: &dyn AppCalls, fallback: f64) -> f64 {
    app.copy().and_then(|c| c.get("startedAt").and_then(Value::as_f64)).unwrap_or(fallback)
}

/// A value made for one run of the app.
pub(crate) struct PerRun<T> {
    held: Option<(f64, T)>,
    /// The run that said it closes, and until when that counts.
    closed: Option<(f64, f64)>,
}

impl<T> Default for PerRun<T> {
    fn default() -> Self {
        PerRun { held: None, closed: None }
    }
}

impl<T> PerRun<T> {
    /// The value of the run that started at `started`.
    pub(crate) fn of(&mut self, started: f64, make: impl FnOnce(f64) -> T) -> &mut T {
        if self.held.as_ref().is_some_and(|(at, _)| *at != started) {
            self.held = None;
        }
        &mut self.held.get_or_insert_with(|| (started, make(started))).1
    }

    /// Drops it: the files are read again at the next use.
    pub(crate) fn forget(&mut self) {
        self.held = None;
    }

    /// The run that started at `started` closes.
    pub(crate) fn close(&mut self, started: f64, now: f64) {
        self.held = None;
        self.closed = Some((started, now + CLOSING_MS));
    }

    /// Whether that run is closing.
    pub(crate) fn closing(&self, started: f64, now: f64) -> bool {
        self.closed.is_some_and(|(at, until)| at == started && now < until)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_start_of_the_app_makes_a_new_value_and_a_closing_run_is_left() {
        let mut held: PerRun<Vec<f64>> = PerRun::default();
        held.of(1.0, |at| vec![at]).push(9.0);
        assert_eq!(held.of(1.0, |_| Vec::new()), &[1.0, 9.0]);
        assert_eq!(held.of(2.0, |at| vec![at]), &[2.0]);
        held.close(2.0, 100.0);
        assert!(held.closing(2.0, 101.0));
        assert!(!held.closing(3.0, 101.0) && !held.closing(2.0, 100.0 + CLOSING_MS));
    }
}
