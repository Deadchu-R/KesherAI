//! Pure research queue refill rules.

/// Thresholds for checking and filling the research queue.
pub struct RefillLimits {
    pub low: f64,
    pub fill: f64,
    pub daily_cap: f64,
    pub every_ms: f64,
    pub done_days: f64,
}

pub const REFILL: RefillLimits =
    RefillLimits { low: 4.0, fill: 6.0, daily_cap: 8.0, every_ms: 3_600_000.0, done_days: 30.0 };
pub const NEXT_REF: &str = "research-next";
pub const LOOK_AHEAD: usize = 3;
