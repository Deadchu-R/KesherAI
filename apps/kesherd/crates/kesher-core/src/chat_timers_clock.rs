//! The real [`TimerClock`] for chat timers: the computer's wall clock, elapsed time, and the local calendar.
//!
//! The zone is Asia/Jerusalem (the owner's computer), with its daylight-saving rules computed here instead of a
//! date library: standard time is UTC+2, daylight time UTC+3, from the last Friday of March at 02:00 local to the
//! last Sunday of October at 02:00 local. `wake_after` only records the delay and calls the callback given to the
//! constructor; the host decides what to do with it (the TS `NextDue` plans a `setTimeout` the same way).

use crate::chat_timers::TimerClock;
use crate::local_time::{self, Zone};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/// Asia/Jerusalem: UTC+2 in winter, UTC+3 from the last Friday of March to the last Sunday of October.
struct Jerusalem;

impl Zone for Jerusalem {
    fn offset_minutes(&self, utc_ms: f64) -> f64 {
        let year = local_time::local(&Utc, utc_ms).year;
        let start = transition(year, 3, 5, 2);
        let end = transition(year, 10, 0, 2);
        if utc_ms >= start && utc_ms < end { 180.0 } else { 120.0 }
    }
}

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

/// The instant a local wall time on the last `weekday` of `month` (0 = Sunday) becomes UTC, at `hour` local.
fn transition(year: i64, month: i64, weekday: u32, hour: i64) -> f64 {
    let last = local_time::local(&Utc, local_time::from_local(&Utc, year, month, 31, 0, 0, 0));
    let day = last.day - i64::from((last.weekday + 7 - weekday) % 7);
    local_time::from_local(&Utc, year, month, day, hour, 0, 0) - 120.0 * 60_000.0
}

/// The computer's clock for chat timers. `wake` is called with the delay `wake_after` recorded.
pub struct SystemClock {
    zone: Jerusalem,
    started: Instant,
    wake: Box<dyn FnMut(Option<f64>)>,
}

impl SystemClock {
    /// A clock on Asia/Jerusalem; `wake` receives each delay `wake_after` records.
    pub fn new(wake: impl FnMut(Option<f64>) + 'static) -> Self {
        Self { zone: Jerusalem, started: Instant::now(), wake: Box::new(wake) }
    }
}

impl TimerClock for SystemClock {
    fn now(&self) -> f64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or_else(|e| -e.duration().as_secs_f64() * 1000.0, |d| d.as_secs_f64() * 1000.0)
    }

    fn elapsed(&self) -> f64 {
        self.started.elapsed().as_secs_f64() * 1000.0
    }

    fn wake_after(&mut self, delay_ms: Option<f64>) {
        (self.wake)(delay_ms);
    }

    fn parse_date(&self, text: &str) -> Option<f64> {
        // As the TypeScript: trim, then read a space as the `T` separator.
        let trimmed = text.trim();
        let normalized = match trimmed.find(' ') {
            Some(at) => {
                let mut owned = trimmed.to_owned();
                owned.replace_range(at..at + 1, "T");
                owned
            }
            None => trimmed.to_owned(),
        };
        let at = local_time::parse_date(&normalized, &self.zone)?;
        // A local time that happens twice (fall back) is the later one in `Date.parse`, while
        // `local_time::instant` picks the earlier; a skipped time keeps the offset from before.
        if normalized.len() > 10
            && !normalized.ends_with(['Z', 'z'])
            && !normalized[10..].contains(['+', '-'])
        {
            let wall = at + self.zone.offset_minutes(at) * 60_000.0;
            let fits = |offset: f64| {
                let candidate = wall - offset * 60_000.0;
                (self.zone.offset_minutes(candidate) == offset).then_some(candidate)
            };
            if let (Some(a), Some(b)) = (fits(120.0), fits(180.0)) {
                return Some(a.max(b));
            }
        }
        Some(at)
    }

    fn iso_date(&self, due: f64) -> String {
        local_time::iso(due)
    }

    fn format_local(&self, due: f64) -> String {
        let at = local_time::local(&self.zone, due);
        let minute = ((due + self.zone.offset_minutes(due) * 60_000.0).rem_euclid(3_600_000.0) / 60_000.0) as u32;
        let hour = at.hour;
        let half = if hour < 12 { "AM" } else { "PM" };
        let hour = if hour % 12 == 0 { 12 } else { hour % 12 };
        format!("{} {hour:02}:{:02} {half}", DAYS[at.weekday as usize], minute)
    }

    fn time_zone(&self) -> &str {
        "Asia/Jerusalem"
    }

    fn local_day(&self, after: f64, offset: u8, hour: u8, minute: u8) -> (f64, u8) {
        let base = local_time::local(&self.zone, after);
        let at = local_time::from_local(&self.zone, base.year, base.month, base.day + i64::from(offset), i64::from(hour), i64::from(minute), 0);
        // A local time that happens twice (fall back) is the later one in `new Date`, while
        // `local_time::instant` picks the earlier; a skipped time keeps the offset from before.
        let wall = at + self.zone.offset_minutes(at) * 60_000.0;
        let fits = |offset: f64| {
            let candidate = wall - offset * 60_000.0;
            (self.zone.offset_minutes(candidate) == offset).then_some(candidate)
        };
        let at = match (fits(120.0), fits(180.0)) {
            (Some(a), Some(b)) => a.max(b),
            other => other.0.or(other.1).unwrap_or(at),
        };
        (at, local_time::local(&self.zone, at).weekday as u8)
    }
}
