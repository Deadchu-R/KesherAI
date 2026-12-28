//! JavaScript's local `Date` for the ports that read the computer's clock. The standard library has no time zone, so the
//! host gives one through [`Zone`]; the calendar arithmetic and the reading of ISO dates are here.

use kesher_base::date;

const DAY_MS: f64 = 86_400_000.0;

/// The computer's time zone.
pub trait Zone {
    /// Minutes to add to UTC to get local time at this instant (`-new Date(ms).getTimezoneOffset()`).
    fn offset_minutes(&self, utc_ms: f64) -> f64;
}

/// The local calendar fields of an instant.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Local {
    pub year: i64,
    /// 1 to 12.
    pub month: i64,
    pub day: i64,
    pub hour: i64,
    /// 0 is Sunday.
    pub weekday: u32,
}

/// Days since 1970-01-01; `month` is 1 to 12, `day` may run over.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = year - i64::from(month <= 2);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    y.div_euclid(400) * 146_097 + y.rem_euclid(400) * 365 + y.rem_euclid(400) / 4 - y.rem_euclid(400) / 100 + day_of_year - 719_468
}

/// Year, month and day of a day number.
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

/// `getFullYear()` and the other local getters.
pub fn local(zone: &dyn Zone, ms: f64) -> Local {
    let at = (ms + zone.offset_minutes(ms) * 60_000.0) as i64;
    let days = at.div_euclid(86_400_000);
    let (year, month, day) = civil(days);
    Local { year, month, day, hour: at.rem_euclid(86_400_000) / 3_600_000, weekday: (days + 4).rem_euclid(7) as u32 }
}

/// A local wall-clock time as an instant. As ECMAScript: a time that happens twice is the earlier one, and a time the
/// clock skips is read with the offset from before the change.
fn instant(zone: &dyn Zone, wall: f64) -> f64 {
    let before = zone.offset_minutes(wall - DAY_MS);
    let after = zone.offset_minutes(wall + DAY_MS);
    let fits = |offset: f64| {
        let at = wall - offset * 60_000.0;
        (zone.offset_minutes(at) == offset).then_some(at)
    };
    match (fits(before), fits(after)) {
        (Some(a), Some(b)) => a.min(b),
        (Some(a), None) | (None, Some(a)) => a,
        (None, None) => wall - before * 60_000.0,
    }
}

/// `new Date(year, month - 1, day, hour, minute, second).getTime()`: parts out of range roll over.
pub fn from_local(zone: &dyn Zone, year: i64, month: i64, day: i64, hour: i64, minute: i64, second: i64) -> f64 {
    let year = year + (month - 1).div_euclid(12);
    let month = (month - 1).rem_euclid(12) + 1;
    let days = days_from_civil(year, month, 1) + day - 1;
    instant(zone, (((days * 24 + hour) * 60 + minute) * 60 + second) as f64 * 1000.0)
}

/// `new Date(ms).toISOString()`, years before 1970 included.
pub fn iso(ms: f64) -> String {
    if ms >= 0.0 {
        return date::iso(ms);
    }
    let at = ms as i64;
    let (year, month, day) = civil(at.div_euclid(86_400_000));
    let time = date::iso(at.rem_euclid(86_400_000) as f64);
    let year = if year < 0 { format!("-{:06}", -year) } else { format!("{year:04}") };
    format!("{year}-{month:02}-{day:02}{}", &time[10..])
}

/// `Date.parse` for ISO 8601 text: a day alone is UTC; a time without a zone is local. Every other form gives `None`,
/// also those the JavaScript engine would still guess at.
pub fn parse_date(text: &str, zone: &dyn Zone) -> Option<f64> {
    let b = text.as_bytes();
    let number = |from: usize, len: usize| -> Option<i64> {
        b.get(from..from + len)?.iter().try_fold(0, |n, &c| c.is_ascii_digit().then(|| n * 10 + i64::from(c - b'0')))
    };
    let is = |at: usize, c: u8| b.get(at) == Some(&c);
    let (year, month, day) = (number(0, 4)?, number(5, 2)?, number(8, 2)?);
    if !is(4, b'-') || !is(7, b'-') || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month, 1) + day - 1;
    if b.len() == 10 {
        return Some(days as f64 * DAY_MS);
    }
    if !matches!(b.get(10), Some(b'T' | b't')) || !is(13, b':') {
        return None;
    }
    let (hour, minute) = (number(11, 2)?, number(14, 2)?);
    let (mut at, mut second, mut millis) = (16, 0, 0);
    if is(at, b':') {
        second = number(at + 1, 2)?;
        at += 3;
        if is(at, b'.') {
            at += 1;
            let digits = b[at..].iter().take_while(|c| c.is_ascii_digit()).count();
            if digits == 0 {
                return None;
            }
            millis = number(at, digits.min(3))? * [100, 10, 1][digits.min(3) - 1];
            at += digits;
        }
    }
    let midnight_after = hour == 24 && minute == 0 && second == 0 && millis == 0;
    if (hour > 23 && !midnight_after) || minute > 59 || second > 59 {
        return None;
    }
    let wall = ((((days * 24 + hour) * 60 + minute) * 60 + second) * 1000 + millis) as f64;
    let offset = match b.get(at..)? {
        [] => return Some(instant(zone, wall)),
        [b'Z' | b'z'] => 0,
        [sign @ (b'+' | b'-'), rest @ ..] => {
            let minutes_at = match rest.len() {
                4 => at + 3,
                5 if rest[2] == b':' => at + 4,
                _ => return None,
            };
            let (hours, minutes) = (number(at + 1, 2)?, number(minutes_at, 2)?);
            if hours > 23 || minutes > 59 {
                return None;
            }
            (hours * 60 + minutes) * if *sign == b'+' { 1 } else { -1 }
        }
        _ => return None,
    };
    Some(wall - offset as f64 * 60_000.0)
}
