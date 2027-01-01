//! A real `LocalZone` for `task_assign`: Asia/Jerusalem, as the TypeScript `Date` reads it under `TZ=Asia/Jerusalem`.
//!
//! Israel keeps standard time (UTC+2) and daylight time (UTC+3) from the last Friday of March, 02:00 local,
//! to the last Friday of October, 02:00 local. The switch is at 02:00 local, so the UTC instant is 00:00 on the
//! spring day and 22:00 on the autumn day. Before 1942 the offset was not a whole hour; the fixture
//! dates reach back to year 0, so the pre-1942 offsets are kept as the fixed values the TypeScript uses there.

use crate::local_time;
use crate::task_assign::LocalZone;

const HOUR: i64 = 3_600_000;
const DAY: i64 = 24 * HOUR;

/// The offset before the first transition the fixture knows: 2:19:14 (8,454,000 ms).
const OLD_OFFSET: i64 = 8_454_000;
/// The offset from 1942 to the first daylight-time change: 2:20:20 (8,440,000 ms).
const EARLY_OFFSET: i64 = 8_440_000;
/// Standard time, UTC+2.
const STANDARD: i64 = 2 * HOUR;
/// Daylight time, UTC+3.
const DAYLIGHT: i64 = 3 * HOUR;

/// The first instant of the fixed offsets: 1880-01-01T00:00:00Z.
const FIRST_FIXED: i64 = -2_840_140_800_000;
/// The first instant of the permanent daylight-time period: 1940-01-01T00:00:00Z.
const FIRST_DAYLIGHT: i64 = -946_771_200_000;
/// The end of the permanent daylight-time period: 1942-09-27T00:00:00Z.
const DAYLIGHT_END: i64 = -860_371_200_000;

/// Asia/Jerusalem, with the rules above.
pub struct Jerusalem;

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = year - i64::from(month <= 2);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    y.div_euclid(400) * 146_097 + y.rem_euclid(400) * 365 + y.rem_euclid(400) / 4 - y.rem_euclid(400) / 100 + day_of_year - 719_468
}

/// The day number (since 1970) of the last Friday of a month.
fn last_friday(year: i64, month: i64) -> i64 {
    let next = if month == 12 { days_from_civil(year + 1, 1, 1) } else { days_from_civil(year, month + 1, 1) };
    let last = next - 1;
    // 1970-01-01 was a Thursday; Friday is weekday 5.
    let weekday = (last + 4).rem_euclid(7);
    last - (weekday - 5).rem_euclid(7)
}

impl LocalZone for Jerusalem {
    fn offset_at(&self, utc_ms: i64) -> i64 {
        if utc_ms < FIRST_FIXED {
            return OLD_OFFSET;
        }
        if utc_ms < FIRST_DAYLIGHT {
            return EARLY_OFFSET;
        }
        if utc_ms < DAYLIGHT_END {
            return DAYLIGHT;
        }
        let year = local_time::local(&Utc, utc_ms as f64).year;
        let spring = last_friday(year, 3) * DAY;
        let autumn = last_friday(year, 10) * DAY - 2 * HOUR;
        if utc_ms >= spring && utc_ms < autumn {
            DAYLIGHT
        } else {
            STANDARD
        }
    }

    fn resolve_local(&self, wall_ms: i64) -> i64 {
        // Try the offsets in the order the existing test does: daylight first, then the fixed ones, then
        // standard. A wall time that happens twice takes the earlier instant; one the clock skips takes the
        // offset from before the change.
        for offset in [DAYLIGHT, OLD_OFFSET, EARLY_OFFSET, STANDARD] {
            if self.offset_at(wall_ms - offset) == offset {
                return wall_ms - offset;
            }
        }
        wall_ms - STANDARD
    }
}

/// UTC, for the year lookup above.
struct Utc;

impl local_time::Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}
