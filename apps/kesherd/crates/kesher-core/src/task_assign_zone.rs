//! A real `LocalZone` for task assignment: Asia/Jerusalem, from `local_time`'s `Zone`.
//!
//! The TypeScript side reads the computer's clock (`new Date(ms)` under `TZ=Asia/Jerusalem`); the Rust side
//! has no time zone of its own, so this module supplies the one the task-assign functions need. It is
//! library only: nothing in the app or kesherd calls it yet.

use crate::local_time::{self, Zone};
use crate::task_assign::LocalZone;

/// Asia/Jerusalem: UTC+2 in winter, UTC+3 in summer, with the transitions the TypeScript side sees.
///
/// The offset is read from `local_time`'s `Zone` (the same calendar arithmetic the other ports use), so
/// `offset_at` and `resolve_local` agree with `local_time::local` and `local_time::from_local` by construction.
pub struct Jerusalem;

impl Zone for Jerusalem {
    fn offset_minutes(&self, utc_ms: f64) -> f64 {
        // Before 1880-01-01 local time was the local mean time, +2:20:54; until 1918-01-01 local it was
        // +2:20:40. After that, UTC+2 in winter and UTC+3 in summer: DST starts on the last Friday of March
        // at 02:00 local (00:00 UTC that day) and ends on the last Sunday of October at 02:00 local (23:00
        // UTC the day before). The year is read in UTC; a transition is never near a year boundary, so this is safe.
        if utc_ms < -2_840_149_254_000.0 {
            return 8_454.0 / 60.0;
        }
        if utc_ms < -1_641_003_640_000.0 {
            return 8_440.0 / 60.0;
        }
        let year = local_time::local(&Utc, utc_ms).year;
        let spring = last_friday(year, 3) * DAY_MS;
        let fall = last_sunday(year, 10) * DAY_MS - HOUR_MS;
        if utc_ms >= spring as f64 && utc_ms < fall as f64 {
            180.0
        } else {
            120.0
        }
    }
}

impl LocalZone for Jerusalem {
    fn offset_at(&self, utc_ms: i64) -> i64 {
        (self.offset_minutes(utc_ms as f64) * 60_000.0) as i64
    }

    fn resolve_local(&self, wall_ms: i64) -> i64 {
        // `local_time::from_local` with the wall time's parts: it takes the earlier instant in an overlap and
        // reads a skipped time with the offset from before the change, as JavaScript does.
        let days = wall_ms.div_euclid(DAY_MS);
        let rem = wall_ms.rem_euclid(DAY_MS);
        let (year, month, day) = civil(days);
        let hour = rem / HOUR_MS;
        let minute = (rem % HOUR_MS) / MINUTE_MS;
        let second = (rem % MINUTE_MS) / 1000;
        local_time::from_local(self, year, month, day, hour, minute, second) as i64
    }
}

/// UTC, for reading the year of an instant.
struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _utc_ms: f64) -> f64 {
        0.0
    }
}

const DAY_MS: i64 = 86_400_000;
const HOUR_MS: i64 = 3_600_000;
const MINUTE_MS: i64 = 60_000;

/// Days since 1970-01-01 of the last Friday of a month (1-based month).
fn last_friday(year: i64, month: i64) -> i64 {
    let days = days_from_civil(year, month, 1);
    let month_len = days_from_civil(year, month + 1, 1) - days;
    let last = days + month_len - 1;
    let weekday = (last + 4).rem_euclid(7); // 0 is Sunday, 5 is Friday
    last - (weekday + 2).rem_euclid(7)
}

/// Days since 1970-01-01 of the last Sunday of a month (1-based month).
fn last_sunday(year: i64, month: i64) -> i64 {
    let days = days_from_civil(year, month, 1);
    let month_len = days_from_civil(year, month + 1, 1) - days;
    let last = days + month_len - 1;
    let weekday = (last + 4).rem_euclid(7); // 0 is Sunday
    last - weekday
}

/// Days since 1970-01-01 of a civil date (Howard Hinnant's algorithm, as in `local_time`).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = year - i64::from(month <= 2);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    y.div_euclid(400) * 146_097 + y.rem_euclid(400) * 365 + y.rem_euclid(400) / 4 - y.rem_euclid(400) / 100 + day_of_year - 719_468
}

/// Year, month and day of a day number (Howard Hinnant's algorithm, as in `local_time`).
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, doy - (153 * mp + 2) / 5 + 1)
}
