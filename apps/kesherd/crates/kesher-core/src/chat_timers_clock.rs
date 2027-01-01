//! A real [`TimerClock`] for chat timers: the wall clock, the elapsed clock, and the local calendar of the
//! computer's time zone. The zone is the host's to give (a [`Zone`] from `local_time`); `wake_after` only
//! records the delay and calls the callback given to the constructor, so a host can arm its own timer.
//!
//! `format_local` writes the en-US form ("Thu 09:00 AM"). The TypeScript uses the computer's locale
//! (`toLocaleString([], ...)`), so on a computer with another locale the two differ: a host must settle this first.

use std::time::{SystemTime, UNIX_EPOCH};

use crate::local_time::{self, Zone};

const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/// The computer's clock, over a [`Zone`].
pub struct RealClock<'a> {
    zone: &'a dyn Zone,
    zone_name: String,
    wake: Box<dyn FnMut(Option<f64>)>,
    last_delay: Option<f64>,
    start: std::time::Instant,
}

impl<'a> RealClock<'a> {
    /// @param zone - The computer's time zone (its offsets, in minutes).
    /// @param zone_name - The zone's name, as `time_zone` returns it.
    /// @param wake - Called with the delay `wake_after` recorded, or `None` to cancel.
    pub fn new(zone: &'a dyn Zone, zone_name: impl Into<String>, wake: Box<dyn FnMut(Option<f64>)>) -> Self {
        Self { zone, zone_name: zone_name.into(), wake, last_delay: None, start: std::time::Instant::now() }
    }

    /// The delay of the last `wake_after` call, or `None` when it was cancelled.
    pub fn last_delay(&self) -> Option<f64> {
        self.last_delay
    }
}

impl crate::chat_timers::TimerClock for RealClock<'_> {
    fn now(&self) -> f64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(f64::NAN, |d| d.as_millis() as f64)
    }

    fn elapsed(&self) -> f64 {
        self.start.elapsed().as_secs_f64() * 1000.0
    }

    fn wake_after(&mut self, delay_ms: Option<f64>) {
        self.last_delay = delay_ms;
        (self.wake)(delay_ms);
    }

    fn parse_date(&self, text: &str) -> Option<f64> {
        local_time::parse_date(text, self.zone)
    }

    fn iso_date(&self, due: f64) -> String {
        local_time::iso(due)
    }

    fn format_local(&self, due: f64) -> String {
        let at = (due + self.zone.offset_minutes(due) * 60_000.0) as i64;
        let days = at.div_euclid(86_400_000);
        let time = at.rem_euclid(86_400_000);
        let hour = time / 3_600_000;
        let minute = (time % 3_600_000) / 60_000;
        let half = if hour < 12 { "AM" } else { "PM" };
        let hour = if hour % 12 == 0 { 12 } else { hour % 12 };
        format!("{} {hour:02}:{minute:02} {half}", DAYS[(days + 4).rem_euclid(7) as usize])
    }

    fn time_zone(&self) -> &str {
        &self.zone_name
    }

    fn local_day(&self, after: f64, offset: u8, hour: u8, minute: u8) -> (f64, u8) {
        let base = local_time::local(self.zone, after);
        let at = local_time::from_local(self.zone, base.year, base.month, base.day + i64::from(offset), i64::from(hour), i64::from(minute), 0);
        (at, local_time::local(self.zone, at).weekday as u8)
    }
}
