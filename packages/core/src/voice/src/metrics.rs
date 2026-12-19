//! Per-chunk timing and underrun counters: the numbers the acceptance is checked against.
//!
//! Acceptance (research topic 6): every 10 ms tick captures a mic frame, subtracts the TTS render
//! reference, and runs the VAD in under 0.5 ms per chunk, with zero buffer underruns. The engine
//! records each tick here; [`Metrics::meets_acceptance`] is the one place that rule is written.

/// The VAD budget per 10 ms chunk, in nanoseconds (0.5 ms).
pub const VAD_BUDGET_NS: u64 = 500_000;

/// The whole tick's budget: it must finish well inside its own 10 ms period.
pub const TICK_BUDGET_NS: u64 = 10_000_000;

/// Counters for one engine run. Plain integers, no allocation, updated from the engine thread.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Metrics {
    /// Ticks run.
    pub ticks: u64,
    /// Ticks where no mic frame was waiting (the capture side fell behind): fed silence.
    pub capture_underruns: u64,
    /// Ticks where the speaker ring was full and the render frame was dropped.
    pub render_overruns: u64,
    /// Ticks where the TTS had a stream open but no frame ready (a gap in the agent's voice).
    pub tts_underruns: u64,
    /// The slowest VAD call, in nanoseconds.
    pub vad_ns_max: u64,
    /// All VAD time, in nanoseconds (divide by `ticks` for the mean).
    pub vad_ns_total: u64,
    /// The slowest echo-cancellation call, in nanoseconds.
    pub echo_ns_max: u64,
    /// The slowest whole tick, in nanoseconds.
    pub tick_ns_max: u64,
}

impl Metrics {
    /// Record one tick's stage timings.
    pub fn record_tick(&mut self, echo_ns: u64, vad_ns: u64, tick_ns: u64) {
        self.ticks += 1;
        self.vad_ns_total += vad_ns;
        self.vad_ns_max = self.vad_ns_max.max(vad_ns);
        self.echo_ns_max = self.echo_ns_max.max(echo_ns);
        self.tick_ns_max = self.tick_ns_max.max(tick_ns);
    }

    /// The mean VAD time per chunk, in nanoseconds.
    pub fn vad_ns_mean(&self) -> u64 {
        if self.ticks == 0 { 0 } else { self.vad_ns_total / self.ticks }
    }

    /// Any underrun at all: the mic side or the agent's voice ran dry.
    pub fn underruns(&self) -> u64 {
        self.capture_underruns + self.tts_underruns
    }

    /// The acceptance rule: zero underruns, the VAD under 0.5 ms per chunk, every tick under 10 ms.
    pub fn meets_acceptance(&self) -> bool {
        self.ticks > 0
            && self.underruns() == 0
            && self.vad_ns_max < VAD_BUDGET_NS
            && self.tick_ns_max < TICK_BUDGET_NS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_max_and_mean() {
        let mut m = Metrics::default();
        m.record_tick(10, 100, 1_000);
        m.record_tick(20, 300, 2_000);
        assert_eq!(m.ticks, 2);
        assert_eq!(m.vad_ns_max, 300);
        assert_eq!(m.vad_ns_mean(), 200);
        assert_eq!(m.echo_ns_max, 20);
        assert!(m.meets_acceptance());
    }

    #[test]
    fn an_underrun_or_a_slow_vad_fails() {
        let mut m = Metrics::default();
        m.record_tick(0, 100, 1_000);
        m.capture_underruns = 1;
        assert!(!m.meets_acceptance());
        let mut slow = Metrics::default();
        slow.record_tick(0, VAD_BUDGET_NS, 1_000);
        assert!(!slow.meets_acceptance(), "0.5 ms is already over budget");
        assert!(!Metrics::default().meets_acceptance(), "no ticks proves nothing");
    }
}
