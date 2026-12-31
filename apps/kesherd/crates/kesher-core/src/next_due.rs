//! A single wake-up for the next deadline and periodic wall-clock checks.

const SAFETY_MS: f64 = 10.0 * 60_000.0;
const MAX_TIMEOUT_MS: f64 = i32::MAX as f64;

/// Drives the single timer owned by a scheduler.
pub trait WakeTimer {
    /// Arms a one-shot timer without keeping the process alive.
    fn arm_unreferenced(&mut self, delay_ms: u32);

    /// Cancels the currently armed timer.
    fn cancel(&mut self);
}

/// Tracks an elapsed-time safety deadline across changes to a wall-clock deadline.
pub struct NextDue<T> {
    timer: T,
    safety_at: Option<f64>,
}

impl<T: WakeTimer> NextDue<T> {
    /// Starts with no timer armed.
    pub fn new(timer: T) -> Self {
        Self {
            timer,
            safety_at: None,
        }
    }

    /// Replaces the pending wake-up. All times are in milliseconds.
    /// An infinite deadline requests a safety-only wake-up. An empty deadline stops the timer.
    pub fn plan(&mut self, due: Option<f64>, now: f64, elapsed: f64) {
        let Some(due) = due else {
            self.stop();
            return;
        };
        if self.safety_at.is_some() {
            self.timer.cancel();
        }
        let safety_at = *self.safety_at.get_or_insert(elapsed + SAFETY_MS);
        let until_due = (due - now).ceil();
        let until_safety = (safety_at - elapsed).floor();
        // Math.min propagates NaN, which Node's setTimeout treats as a 1 ms delay.
        let delay = if until_due.is_nan() || until_safety.is_nan() {
            1
        } else {
            until_due.min(until_safety).clamp(1.0, MAX_TIMEOUT_MS) as u32
        };
        self.timer.arm_unreferenced(delay);
    }

    /// Handles the currently armed timer firing, resetting the safety deadline before waking.
    /// The driver consumes the one-shot timer before calling this method.
    pub fn fired(&mut self, wake: impl FnOnce(&mut Self)) {
        if self.safety_at.take().is_some() {
            wake(self);
        }
    }

    /// Cancels the wake-up and resets the safety deadline.
    pub fn stop(&mut self) {
        if self.safety_at.take().is_some() {
            self.timer.cancel();
        }
    }
}
