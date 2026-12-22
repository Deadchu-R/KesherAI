//! The monotonic time source the engine measures with.
//!
//! The engine never reads wall-clock time: it times each stage of a tick (echo, VAD, the whole
//! tick) against this clock. Tests use [`ManualClock`] so the barge-in timings are exact.

use std::cell::Cell;
use std::time::Instant;

/// A monotonic nanosecond counter.
pub trait Clock {
    /// Nanoseconds since an arbitrary fixed start; never goes backwards.
    fn now_ns(&self) -> u64;
}

/// The real clock: `std::time::Instant`, which is monotonic on every platform we ship.
pub struct MonotonicClock {
    start: Instant,
}

impl MonotonicClock {
    /// A clock that starts counting now.
    pub fn new() -> MonotonicClock {
        MonotonicClock { start: Instant::now() }
    }
}

impl Default for MonotonicClock {
    fn default() -> Self {
        MonotonicClock::new()
    }
}

impl Clock for MonotonicClock {
    fn now_ns(&self) -> u64 {
        self.start.elapsed().as_nanos() as u64
    }
}

/// A clock that only moves when told to, for tests.
#[derive(Default)]
pub struct ManualClock {
    now: Cell<u64>,
}

impl ManualClock {
    /// Move the clock forward by `ns`.
    pub fn advance(&self, ns: u64) {
        self.now.set(self.now.get() + ns);
    }
}

impl Clock for ManualClock {
    fn now_ns(&self) -> u64 {
        self.now.get()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn monotonic_never_goes_back() {
        let c = MonotonicClock::new();
        let a = c.now_ns();
        let b = c.now_ns();
        assert!(b >= a);
    }

    #[test]
    fn manual_moves_only_when_told() {
        let c = ManualClock::default();
        assert_eq!(c.now_ns(), 0);
        c.advance(10_000_000);
        assert_eq!(c.now_ns(), 10_000_000);
    }
}
