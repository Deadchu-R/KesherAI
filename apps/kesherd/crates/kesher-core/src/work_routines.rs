//! The schedule logic of routines (`packages/core/src/routines.ts`), as pure functions: whether a routine starts an
//! agent, whether a quiet run found nothing, the next run, a once-routine's time, what changed on a page and whether a
//! local model must wait for the autonomous hours. Library only: nothing calls it yet, and the TypeScript stays.
//!
//! The functions that read the computer's local time take the zone as an argument, a [`Zone`]: the offset from UTC in
//! minutes (east is positive) at an instant, so a daylight-saving shift needs no special case. Times are `f64`
//! milliseconds as in JavaScript, so `Infinity` (an event, or already ran) and `NaN` (not a date) mean the same.

use crate::json::Value;
use kesher_base::js;

/// The zone: the offset from UTC in minutes, east positive, at an instant (ms since 1970, UTC).
pub type Zone<'a> = &'a dyn Fn(f64) -> i32;

const DAY_MS: f64 = 86_400_000.0;
const MINUTE_MS: f64 = 60_000.0;
const HOUR_MS: f64 = 3_600_000.0;

/// A routine's schedule (`Schedule` in routines.ts). Text and numbers are as the file holds them.
#[derive(Debug, Clone, PartialEq)]
pub enum Schedule<'a> {
    /// Every day (or on `days`, `getDay()` numbers) at a local `HH:MM`.
    Daily { time: &'a str, days: &'a [f64] },
    /// Every N minutes.
    Every { minutes: f64 },
    /// Once each start, a few minutes after it.
    Startup { delay_minutes: Option<f64> },
    /// When a page changes: its text is checked every N minutes.
    Page { minutes: f64 },
    /// When files change in a folder (an event, not a time).
    Folder,
    /// When a download finishes (an event, not a time).
    Download,
    /// One time: ISO, or local `YYYY-MM-DDTHH:mm`.
    Once { at: &'a str },
}

/// Whether a routine whose action is of this type starts an agent run (a chat, self-work or an inbox task).
pub fn starts_agent(action_type: &str) -> bool {
    matches!(action_type, "prompt" | "self-work" | "inbox-run")
}

/// Whether a quiet run found nothing: "NO", "None", "Nothing new", "N/A", "אין", an empty answer and the like.
pub fn found_nothing(message: &str) -> bool {
    let lead = |c: char| matches!(c, '*' | '_' | '`' | '"' | '\'' | '«' | '»') || js::js_space(c);
    let trail = |c: char| lead(c) || matches!(c, '.' | '!');
    let t = js::trim(message).trim_start_matches(lead).trim_end_matches(trail);
    if t.is_empty() {
        return true;
    }
    // /^nothing\b/i
    if let Some(head) = t.get(..7) {
        if head.eq_ignore_ascii_case("nothing") && !t[7..].chars().next().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_') {
            return true;
        }
    }
    const WORDS: [&str; 12] = ["no", "none", "nope", "na", "n/a", "nothing new", "no news", "no update", "no updates", "nothing to report", "אין", "לא"];
    const HEBREW: [&str; 5] = ["כלום", "אין חדש", "אין חדשות", "אין עדכונים", "אין מה לדווח"];
    WORDS.iter().any(|w| t.eq_ignore_ascii_case(w)) || HEBREW.contains(&t)
}

/// What changed on a page, in lines: added ones first, then removed ones; "" when only spacing changed.
pub fn page_change(before: &str, after: &str) -> String {
    fn lines(t: &str) -> Vec<&str> {
        let mut out: Vec<&str> = Vec::new();
        for l in t.split('\n').map(js::trim).filter(|l| !l.is_empty()) {
            if !out.contains(&l) {
                out.push(l);
            }
        }
        out
    }
    let (was, now) = (lines(before), lines(after));
    let added: Vec<&str> = now.iter().copied().filter(|l| !was.contains(l)).collect();
    let removed: Vec<&str> = was.iter().copied().filter(|l| !now.contains(l)).collect();
    let part = |title: &str, sign: char, xs: &[&str]| {
        if xs.is_empty() {
            return String::new();
        }
        let body: Vec<String> = xs.iter().take(30).map(|l| format!("{sign} {}", js::head(l, 200))).collect();
        format!("{title}:\n{}", body.join("\n"))
    };
    let text = [part("Added", '+', &added), part("Removed", '-', &removed)].iter().filter(|p| !p.is_empty()).cloned().collect::<Vec<_>>().join("\n");
    js::head(&text, 5000).to_string()
}

/// JavaScript's `Math.max` of two numbers (`NaN` wins).
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
}

/// JavaScript's `Math.min` of two numbers (`NaN` wins).
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.min(b) }
}

/// A truthy number: not 0 and not `NaN` (the `last ?` and `startedAt` checks).
fn truthy(x: Option<f64>) -> Option<f64> {
    x.filter(|v| *v != 0.0 && !v.is_nan())
}

/// JavaScript's `Number(text)`.
fn js_number(text: &str) -> f64 {
    let t = js::trim(text);
    if t.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if t.len() > 2 && t[..2].eq_ignore_ascii_case(prefix) {
            return u64::from_str_radix(&t[2..], radix).map_or(f64::NAN, |n| n as f64);
        }
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    // Rust also reads "inf" and "nan"; JavaScript does not.
    if !t.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-')) {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

/// Days since 1970-01-01 of a civil date (Howard Hinnant's algorithm); the month is 1 to 12.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The civil date (year, month 1 to 12, day) of days since 1970-01-01.
#[cfg(test)]
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// The instant of a local wall-clock time (given as ms as if the zone were UTC), as `new Date(y, m, d, h, min)`
/// finds it: a time that happens twice is the first one; a time that never happens is read with the offset before the
/// shift.
fn from_wall(wall: f64, zone: Zone) -> f64 {
    let before = zone(wall - DAY_MS);
    let after = zone(wall + DAY_MS);
    let first = wall - f64::from(before) * MINUTE_MS;
    let second = wall - f64::from(after) * MINUTE_MS;
    let fits = |t: f64, off: i32| zone(t) == off;
    match (fits(first, before), fits(second, after)) {
        (true, true) => first.min(second),
        (true, false) => first,
        (false, true) => second,
        (false, false) => first,
    }
}

/// The wall-clock time of an instant in the zone, as ms as if it were UTC.
fn to_wall(t: f64, zone: Zone) -> f64 {
    t + f64::from(zone(t)) * MINUTE_MS
}

/// The next time a schedule fires after a moment (`nextRun`).
///
/// - `after`: from when (ms). `last`: the last run (ms), for "every N minutes". `started_at`: when KesherAI started.
/// - `zone`: this computer's zone, for the daily time.
///
/// Returns ms: `Infinity` for an event or a run that is over, `NaN` for a time that is not a date.
pub fn next_run(s: &Schedule, after: f64, last: Option<f64>, started_at: Option<f64>, zone: Zone) -> f64 {
    let last = truthy(last);
    match s {
        Schedule::Startup { delay_minutes } => {
            let at = started_at.unwrap_or(after) + js_min(120.0, js_max(0.0, delay_minutes.unwrap_or(3.0))) * MINUTE_MS;
            // Restarts for updates are not new days: not again within 6 hours of the last run.
            if let (Some(l), Some(st)) = (last, truthy(started_at)) {
                if l >= st {
                    return f64::INFINITY;
                }
            }
            match last {
                Some(l) => js_max(js_max(after, at), l + 6.0 * HOUR_MS),
                None => js_max(after, at),
            }
        }
        Schedule::Every { minutes } | Schedule::Page { minutes } => {
            let floor = if matches!(s, Schedule::Page { .. }) { 15.0 } else { 5.0 };
            let step = js_max(floor, *minutes) * MINUTE_MS;
            match last {
                Some(l) => js_max(after, l + step),
                None => after + step,
            }
        }
        Schedule::Folder | Schedule::Download => f64::INFINITY,
        Schedule::Once { at } => {
            let at = parse_at(at, zone);
            if at.is_nan() || last.is_some_and(|l| l >= at) {
                return f64::INFINITY;
            }
            // Missed while closed: a minute after the start, never in the past.
            let from = started_at.unwrap_or(after);
            js_max(js_max(at, after), if at < from { from + MINUTE_MS } else { 0.0 })
        }
        Schedule::Daily { time, days } => {
            let mut parts = time.split(':');
            let h = parts.next().map_or(f64::NAN, js_number);
            let m = parts.next().map_or(0.0, js_number);
            if after.is_finite() && h.is_finite() && m.is_finite() {
                // Date's own arguments: whole numbers, and a day or hour out of range rolls over.
                let (h, m) = (h.trunc(), m.trunc());
                let base = (to_wall(after, zone) / DAY_MS).floor();
                for i in 0..8 {
                    let day = base + f64::from(i);
                    let t = from_wall(day * DAY_MS + h * HOUR_MS + m * MINUTE_MS, zone);
                    // `getDay()` of that instant, by the zone's wall clock.
                    let weekday = ((to_wall(t, zone) / DAY_MS).floor() + 4.0).rem_euclid(7.0);
                    if t > after && (days.is_empty() || days.contains(&weekday)) {
                        return t;
                    }
                }
            }
            after + DAY_MS
        }
    }
}

/// A once-routine's date and time in ms (`parseAt`): ISO with a zone, or `YYYY-MM-DDTHH:mm[:ss[.sss]]` (a space instead
/// of the T is fine) in the zone's local time. A date without a time is not accepted. Returns `NaN` when it is neither.
///
/// Only the ISO forms are read; strings JavaScript's older fallback parser would still accept (a zone name, a space
/// before a `Z`) are `NaN`.
pub fn parse_at(at: &str, zone: Zone) -> f64 {
    let t = js::trim(at);
    let b = t.as_bytes();
    let digits = |from: usize, n: usize| b.get(from..from + n).filter(|s| s.iter().all(u8::is_ascii_digit)).map(|s| s.iter().fold(0i64, |a, d| a * 10 + i64::from(d - b'0')));
    let fixed = |i: usize, c: u8| b.get(i) == Some(&c);
    let head = [digits(0, 4), digits(5, 2), digits(8, 2), digits(11, 2), digits(14, 2)];
    if head.iter().any(Option::is_none) || !fixed(4, b'-') || !fixed(7, b'-') || !(fixed(10, b'T') || fixed(10, b' ')) || !fixed(13, b':') {
        return f64::NAN;
    }
    let [y, mo, d, h, mi] = head.map(Option::unwrap);
    let mut at = 16;
    let (mut sec, mut ms) = (0, 0);
    if fixed(at, b':') {
        let Some(s) = digits(at + 1, 2) else { return f64::NAN };
        sec = s;
        at += 3;
        if fixed(at, b'.') {
            let frac: Vec<u8> = b[at + 1..].iter().copied().take_while(u8::is_ascii_digit).collect();
            if frac.is_empty() {
                return f64::NAN;
            }
            ms = frac.iter().chain(b"00").take(3).fold(0i64, |a, d| a * 10 + i64::from(d - b'0'));
            at += 1 + frac.len();
        }
    }
    let offset = match &b[at..] {
        [] => None,
        [b'Z'] => Some(0),
        [sign @ (b'+' | b'-'), rest @ ..] if rest.len() == 5 && rest[2] == b':' => {
            let n = |i: usize| rest.get(i..i + 2).filter(|s| s.iter().all(u8::is_ascii_digit)).map(|s| i64::from(s[0] - b'0') * 10 + i64::from(s[1] - b'0'));
            match (n(0), n(3)) {
                (Some(oh), Some(om)) if oh <= 23 && om <= 59 => Some(if *sign == b'-' { -(oh * 60 + om) } else { oh * 60 + om }),
                _ => return f64::NAN,
            }
        }
        _ => return f64::NAN,
    };
    let month_days = [31, if y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let end_of_day = h == 24 && mi == 0 && sec == 0 && ms == 0;
    if !(1..=12).contains(&mo) || d < 1 || d > month_days[(mo - 1) as usize] || (h > 23 && !end_of_day) || mi > 59 || sec > 59 {
        return f64::NAN;
    }
    let wall = (days_from_civil(y, mo, d) * 86_400 + h * 3600 + mi * 60 + sec) as f64 * 1000.0 + ms as f64;
    match offset {
        Some(o) => wall - o as f64 * MINUTE_MS,
        None => from_wall(wall, zone),
    }
}

/// An `HH:MM` as minutes since midnight (`minutesOfDay`).
fn minutes_of_day(v: Option<&Value>) -> Option<i64> {
    let b = v?.as_str()?.as_bytes();
    let n = |i: usize| (b[i].is_ascii_digit()).then(|| i64::from(b[i] - b'0'));
    if b.len() != 5 || b[2] != b':' {
        return None;
    }
    let (h, m) = (n(0)? * 10 + n(1)?, n(3)? * 10 + n(4)?);
    (h <= 23 && m <= 59).then_some(h * 60 + m)
}

/// A member of an object; the last one wins, as `JSON.parse` has it.
fn member<'v>(v: &'v Value, key: &str) -> Option<&'v Value> {
    match v {
        Value::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// The days of a row (`cleanDays`): at most seven, each a whole number from 0 to 6.
fn row_days(v: Option<&Value>) -> Option<Vec<i64>> {
    let Some(Value::Arr(items)) = v else { return None };
    let days: Option<Vec<i64>> = items.iter().map(|d| d.as_f64().filter(|n| n.fract() == 0.0 && (0.0..=6.0).contains(n)).map(|n| n as i64)).collect();
    days.filter(|d| d.len() <= 7)
}

/// Whether a weekly schedule (either stored shape) covers a local weekday and minute (`isInSchedule` after
/// `normalizeSchedule`). Not an object, or the master switch off: always inside.
fn in_schedule(schedule: Option<&Value>, clock: Option<(i64, i64)>) -> bool {
    let Some(s @ Value::Obj(_)) = schedule else { return true };
    if member(s, "enabled") != Some(&Value::Bool(true)) {
        return true;
    }
    let all: Vec<i64> = (0..7).collect();
    // (enabled, days, from, to)
    let mut rows: Vec<(bool, Vec<i64>, i64, i64)> = Vec::new();
    match member(s, "rows") {
        Some(Value::Arr(list)) => {
            for r in list.iter().take(20) {
                let (days, from, to) = (row_days(member(r, "days")), minutes_of_day(member(r, "from")), minutes_of_day(member(r, "to")));
                if let (Some(days), Some(from), Some(to)) = (days, from, to) {
                    rows.push((member(r, "enabled") != Some(&Value::Bool(false)), days, from, to));
                }
            }
        }
        // The old shape: one window, every day.
        _ => rows.push((true, all, minutes_of_day(member(s, "from")).unwrap_or(23 * 60), minutes_of_day(member(s, "to")).unwrap_or(8 * 60))),
    }
    // An invalid time: every comparison is false.
    let Some((day, at)) = clock else { return false };
    rows.iter().any(|(on, days, from, to)| {
        let on_day = |d: i64| days.contains(&d);
        *on && if from == to {
            on_day(day)
        } else if from < to {
            on_day(day) && at >= *from && at < *to
        } else {
            (on_day(day) && at >= *from) || (on_day((day + 6) % 7) && at < *to)
        }
    })
}

/// Whether a routine on this model must wait now (`routineLocalHeld`): the model runs on this computer (not cloud) and
/// the autonomous hours are closed. An unknown model never holds.
///
/// - `model_id`: the routine's model (`None`: the default chat model, which never holds).
/// - `resolve_location`: the registry; the provider's `location` of a model, or `None` for a model it does not know.
/// - `hours`: the task inbox's autonomous hours setting, either stored shape.
/// - `now`: the time (ms); `zone`: this computer's zone.
pub fn routine_local_held(model_id: Option<&str>, resolve_location: &dyn Fn(&str) -> Option<Option<String>>, hours: Option<&Value>, now: f64, zone: Zone) -> bool {
    let Some(id) = model_id.filter(|id| !id.is_empty()) else { return false };
    let Some(location) = resolve_location(id) else { return false };
    // A cloud service never waits.
    if location.as_deref() == Some("cloud") {
        return false;
    }
    // An invalid time has no clock: no row covers it.
    let clock = now.is_finite().then(|| {
        let wall = to_wall(now, zone);
        (((wall / DAY_MS).floor() + 4.0).rem_euclid(7.0) as i64, (wall.rem_euclid(DAY_MS) / MINUTE_MS).floor() as i64)
    });
    !in_schedule(hours, clock)
}

#[cfg(test)]
mod tests {
    use super::*;

    const UTC: Zone = &|_| 0;
    /// Israel: +02:00 in winter, +03:00 from the Friday before the last Sunday of March (02:00) to the last Sunday of October (02:00).
    fn israel(t: f64) -> i32 {
        let (y, ..) = civil_from_days((t / DAY_MS).floor() as i64);
        let last_sunday = |m: i64| days_from_civil(y, m, 31) - (days_from_civil(y, m, 31) + 4).rem_euclid(7);
        let (from, to) = ((last_sunday(3) - 2) as f64 * DAY_MS, last_sunday(10) as f64 * DAY_MS - HOUR_MS);
        if t >= from && t < to { 180 } else { 120 }
    }
    const IL: Zone = &israel;
    const NY: Zone = &|_| -300;

    fn ms(y: i64, mo: i64, d: i64, h: i64, mi: i64) -> f64 {
        ((days_from_civil(y, mo, d) * 24 + h) * 60 + mi) as f64 * MINUTE_MS
    }
    /// A local time in a fixed offset zone, like `new Date(y, mo, d, h, mi).getTime()`.
    fn local(y: i64, mo: i64, d: i64, h: i64, mi: i64, zone: Zone) -> f64 {
        from_wall(ms(y, mo, d, h, mi), zone)
    }
    fn json(text: &str) -> Value {
        Value::parse(text).unwrap()
    }
    fn weekday(t: f64, zone: Zone) -> f64 {
        ((to_wall(t, zone) / DAY_MS).floor() + 4.0).rem_euclid(7.0)
    }

    #[test]
    fn which_actions_start_an_agent() {
        for t in ["prompt", "self-work", "inbox-run"] {
            assert!(starts_agent(t), "{t}");
        }
        for t in ["pipeline", "digest", "inbox-set", "", "Prompt"] {
            assert!(!starts_agent(t), "{t}");
        }
    }

    #[test]
    fn next_run_daily_on_chosen_days_and_every_n_minutes() {
        // Monday 2026-11-09 09:00 local.
        let mon9 = local(2026, 11, 9, 9, 0, IL);
        assert_eq!(weekday(mon9, IL), 1.0);
        let d = |time, days: &[f64], after| next_run(&Schedule::Daily { time, days }, after, None, None, IL);
        assert_eq!(d("08:30", &[], mon9), local(2026, 11, 10, 8, 30, IL), "tomorrow");
        assert_eq!(d("10:00", &[], mon9), local(2026, 11, 9, 10, 0, IL), "today");
        let fri = d("08:00", &[5.0], mon9);
        assert_eq!(fri, local(2026, 11, 13, 8, 0, IL));
        assert_eq!(weekday(fri, IL), 5.0);
        assert_eq!(next_run(&Schedule::Every { minutes: 30.0 }, mon9, Some(mon9 - 10.0 * MINUTE_MS), None, IL), mon9 + 20.0 * MINUTE_MS);
        assert_eq!(d("09:00", &[], mon9), local(2026, 11, 10, 9, 0, IL), "not the same instant");
    }

    #[test]
    fn next_run_follows_the_zone() {
        let after = ms(2026, 11, 9, 23, 30); // UTC; already Tuesday 01:30 in Israel, still Monday 18:30 in New York.
        let at = |zone| next_run(&Schedule::Daily { time: "08:00", days: &[] }, after, None, None, zone);
        assert_eq!(at(UTC), ms(2026, 11, 10, 8, 0));
        assert_eq!(at(IL), ms(2026, 11, 10, 6, 0));
        assert_eq!(at(NY), ms(2026, 11, 10, 13, 0));
        let tue = |zone| next_run(&Schedule::Daily { time: "08:00", days: &[2.0] }, after, None, None, zone);
        assert_eq!(tue(IL), ms(2026, 11, 10, 6, 0), "Tuesday in Israel");
        assert_eq!(tue(NY), ms(2026, 11, 10, 13, 0), "Tuesday in New York, the next morning");
    }

    #[test]
    fn next_run_across_daylight_saving() {
        // Israel switched to winter time on 2026-10-25 at 02:00 (the offset went from +3 to +2).
        let after = local(2026, 10, 24, 12, 0, IL);
        assert_eq!(israel(after), 180);
        let next = next_run(&Schedule::Daily { time: "08:00", days: &[] }, after, None, None, IL);
        assert_eq!(next, ms(2026, 10, 25, 6, 0), "08:00 at +2, not +3");
        // 01:30 happens twice that night: the first one.
        assert_eq!(local(2026, 10, 25, 1, 30, IL), ms(2026, 10, 24, 22, 30));
        // 2026-03-27 02:00 never happens (the clock goes to 03:00): read with the offset before the shift.
        assert_eq!(local(2026, 3, 27, 2, 30, IL), ms(2026, 3, 27, 0, 30));
    }

    #[test]
    fn next_run_odd_times() {
        let after = ms(2026, 11, 9, 9, 0);
        let d = |time| next_run(&Schedule::Daily { time, days: &[] }, after, None, None, UTC);
        assert_eq!(d("25:00"), ms(2026, 11, 10, 1, 0), "an hour out of range rolls over, as Date does");
        assert_eq!(d("08"), ms(2026, 11, 10, 8, 0), "no minutes: 0");
        assert_eq!(d(" 9 : 5 "), ms(2026, 11, 9, 9, 5), "spaces around the numbers are fine");
        assert_eq!(d(""), ms(2026, 11, 10, 0, 0), "an empty text is 0");
        assert_eq!(d("abc"), after + DAY_MS, "not a time: a day later");
        assert_eq!(d("8:xx"), after + DAY_MS);
        assert_eq!(d("0x10:00"), ms(2026, 11, 9, 16, 0), "Number() reads hex");
        assert_eq!(d("inf:00"), after + DAY_MS, "Number() does not read inf");
        assert_eq!(d("08:30:99"), ms(2026, 11, 10, 8, 30), "more parts are ignored");
        assert_eq!(d("8.9:00"), ms(2026, 11, 10, 8, 0), "whole hours");
        assert!(next_run(&Schedule::Daily { time: "08:00", days: &[] }, f64::NAN, None, None, UTC).is_nan());
        // No day matches within the eight looked at: a day later.
        assert_eq!(next_run(&Schedule::Daily { time: "08:00", days: &[9.0] }, after, None, None, UTC), after + DAY_MS);
        assert_eq!(next_run(&Schedule::Daily { time: "08:00", days: &[] }, after, Some(0.0), Some(0.0), UTC), ms(2026, 11, 10, 8, 0));
    }

    #[test]
    fn next_run_every_page_and_events() {
        let t = 1_000_000_000_000.0;
        let every = |m, last| next_run(&Schedule::Every { minutes: m }, t, last, None, UTC);
        assert_eq!(every(30.0, None), t + 30.0 * MINUTE_MS);
        assert_eq!(every(1.0, None), t + 5.0 * MINUTE_MS, "at least 5 minutes");
        assert_eq!(every(-3.0, None), t + 5.0 * MINUTE_MS);
        assert_eq!(every(30.0, Some(t - 40.0 * MINUTE_MS)), t, "overdue: now");
        assert_eq!(every(30.0, Some(0.0)), t + 30.0 * MINUTE_MS, "a last of 0 is none");
        assert!(every(f64::NAN, None).is_nan());
        let page = |m, last| next_run(&Schedule::Page { minutes: m }, t, last, None, UTC);
        assert_eq!(page(5.0, None), t + 15.0 * MINUTE_MS, "at least 15 minutes");
        assert_eq!(page(60.0, Some(t)), t + 60.0 * MINUTE_MS);
        assert_eq!(next_run(&Schedule::Folder, t, None, None, UTC), f64::INFINITY);
        assert_eq!(next_run(&Schedule::Download, t, Some(5.0), Some(1.0), UTC), f64::INFINITY);
    }

    #[test]
    fn next_run_startup_once_per_start_and_not_twice_in_six_hours() {
        let start = 1_000_000_000_000.0;
        let run = |delay, after, last| next_run(&Schedule::Startup { delay_minutes: delay }, after, last, Some(start), UTC);
        assert_eq!(run(None, start, None), start + 3.0 * MINUTE_MS, "3 minutes by default");
        assert_eq!(run(Some(500.0), start, None), start + 120.0 * MINUTE_MS, "at most 120");
        assert_eq!(run(Some(-5.0), start, None), start, "at least 0");
        assert_eq!(run(Some(1.0), start + 10.0 * MINUTE_MS, None), start + 10.0 * MINUTE_MS, "never in the past");
        assert_eq!(run(None, start + 60_000.0, Some(start + 1.0)), f64::INFINITY, "already ran since this start");
        let before = start - 2.0 * HOUR_MS;
        assert_eq!(run(None, start, Some(before)), before + 6.0 * HOUR_MS, "a restart is not a new day");
        assert_eq!(run(None, start, Some(start - 7.0 * HOUR_MS)), start + 3.0 * MINUTE_MS);
        assert!(run(Some(f64::NAN), start, None).is_nan());
        assert_eq!(next_run(&Schedule::Startup { delay_minutes: None }, 100.0, None, None, UTC), 100.0 + 3.0 * MINUTE_MS, "no start known: from now");
    }

    #[test]
    fn once_parses_iso_and_local_times_fires_once() {
        assert!(parse_at("2026-11-30", IL).is_nan(), "a date alone is refused");
        assert_eq!(parse_at("2026-11-30 21:00", IL), local(2026, 11, 30, 21, 0, IL), "local time, space allowed");
        assert_eq!(parse_at("2026-11-30T21:00:00Z", IL), ms(2026, 11, 30, 21, 0));
        let at = local(2026, 11, 30, 21, 0, IL);
        let once = Schedule::Once { at: "2026-11-30T21:00" };
        assert_eq!(next_run(&once, at - HOUR_MS, None, Some(at - 2.0 * HOUR_MS), IL), at);
        assert_eq!(next_run(&once, at + 5000.0, Some(at + 1000.0), Some(at - 2.0 * HOUR_MS), IL), f64::INFINITY, "already ran");
        assert_eq!(next_run(&once, at + 2000.0, Some(at - 1.0), None, IL), at + 62_000.0, "a new `at` runs again (no start known: it counts as missed)");
        // Missed while closed: a minute after the start.
        let started = at + 3.0 * HOUR_MS;
        assert_eq!(next_run(&once, started, None, Some(started), IL), started + MINUTE_MS);
        assert_eq!(next_run(&Schedule::Once { at: "junk" }, at, None, None, IL), f64::INFINITY);
    }

    #[test]
    fn parse_at_edge_cases() {
        let z = |s| parse_at(s, UTC);
        assert_eq!(z("2026-11-30T21:00"), ms(2026, 11, 30, 21, 0));
        assert_eq!(z("  2026-11-30T21:00  "), ms(2026, 11, 30, 21, 0), "trimmed");
        assert_eq!(z("2026-11-30T21:00:30"), ms(2026, 11, 30, 21, 0) + 30_000.0);
        assert_eq!(z("2026-11-30T21:00:30.5Z"), ms(2026, 11, 30, 21, 0) + 30_500.0);
        assert_eq!(z("2026-11-30T21:00:30.12345Z"), ms(2026, 11, 30, 21, 0) + 30_123.0);
        assert_eq!(z("2026-11-30T21:00+02:00"), ms(2026, 11, 30, 19, 0));
        assert_eq!(z("2026-11-30T21:00-05:30"), ms(2026, 12, 1, 2, 30));
        assert_eq!(z("2026-11-30T24:00"), ms(2026, 12, 1, 0, 0));
        assert!(z("2026-02-29T10:00").is_nan(), "no 29 February in 2026");
        assert_eq!(z("2028-02-29T10:00"), ms(2028, 2, 29, 10, 0));
        for bad in ["", "x", "2026-13-01T10:00", "2026-00-10T10:00", "2026-11-31T10:00", "2026-11-30T25:00", "2026-11-30T10:60", "2026-11-30T10:00:60", "2026-11-30T24:01", "2026-11-30T10:00junk", "2026-11-30T10:00+0200", "2026-11-30T10:00.5", "2026-11-30T10:00:", "2026-11-30T10:00:30.", "2026-11-30  10:00", "26-11-30T10:00", "2026/11/30 10:00", "2026-11-30t10:00"] {
            assert!(z(bad).is_nan(), "{bad:?}");
        }
    }

    #[test]
    fn found_nothing_is_quiet_for_small_models_and_not_for_a_report() {
        for quiet in ["NOTHING", "NO", "No.", "**None**", "N/A", "Nothing new.", "אין", "אין חדש", "כלום", "", "  ", "\"nope\"!", "_n/a_", "No updates", "nothing: all quiet", "Nothing", "אין מה לדווח.", "«לא»", "***", "Nothingא", "\u{feff}no\u{a0}"] {
            assert!(found_nothing(quiet), "{quiet:?}");
        }
        for real in ["Unity 6.4 shipped MCP support", "No new Unreal release, but Godot 4.6 beta 2 is out", "לא נמצא עדכון ל-Unreal, אבל Unity 6.4 יצא", "nothingness", "nothing_else", "no no", "אין חדש היום", "n/a!? yes"] {
            assert!(!found_nothing(real), "{real:?}");
        }
    }

    #[test]
    fn page_change_lines_added_and_removed() {
        assert_eq!(page_change("Price: 100\nIn stock", "Price: 100\nIn stock"), "");
        assert_eq!(page_change("a\nb", "  a\n\nb  "), "");
        assert_eq!(page_change("Price: 100\nIn stock", "Price: 90\nIn stock"), "Added:\n+ Price: 90\nRemoved:\n- Price: 100");
        assert_eq!(page_change("a", "a\nb\nb"), "Added:\n+ b", "a repeated line counts once");
        assert_eq!(page_change("a\r\nb\r\n", "a\r\nc\r\n"), "Added:\n+ c\nRemoved:\n- b", "carriage returns trimmed");
        assert_eq!(page_change("a\nb", "b\na"), "", "order does not matter");
        assert_eq!(page_change("", "x"), "Added:\n+ x");
        assert_eq!(page_change("x", ""), "Removed:\n- x");
        assert_eq!(page_change("", ""), "");
        let many: Vec<String> = (0..40).map(|i| format!("line {i}")).collect();
        let text = page_change("", &many.join("\n"));
        assert_eq!(text.lines().count(), 31, "30 lines and the title");
        assert!(text.ends_with("+ line 29"));
        let long = "x".repeat(300);
        assert_eq!(page_change("", &long), format!("Added:\n+ {}", "x".repeat(200)));
        let wide = (0..30).map(|i| format!("{i:02}{}", "y".repeat(198))).collect::<Vec<_>>().join("\n");
        assert_eq!(js::len(&page_change("", &wide)), 5000, "cut to 5000 units");
        // A cut never splits an emoji: 199 units and the pair would be 201.
        let emoji = format!("{}😀", "z".repeat(199));
        assert_eq!(page_change("", &emoji), format!("Added:\n+ {}", "z".repeat(199)));
    }

    #[test]
    fn local_held_waits_outside_the_hours_for_a_local_model_only() {
        let registry = |id: &str| -> Option<Option<String>> {
            match id {
                "x" => None,
                "plain" => Some(None),
                _ => Some(Some(if id.starts_with("llamacpp/") { "local" } else { "cloud" }.to_string())),
            }
        };
        let hours = json(r#"{"enabled":true,"from":"23:00","to":"08:00"}"#);
        let day = local(2026, 12, 13, 8, 45, IL);
        let night = local(2026, 12, 13, 2, 46, IL);
        let held = |model, now| routine_local_held(model, &registry, Some(&hours), now, IL);
        assert!(held(Some("llamacpp/Qwen-27B"), day), "13.12 08:45: the 27B must not load");
        assert!(!held(Some("llamacpp/Qwen-27B"), night));
        assert!(!held(Some("gemini/flash"), day));
        assert!(!held(None, day));
        assert!(!held(Some(""), day));
        assert!(!held(Some("x"), day), "unknown model");
        assert!(held(Some("plain"), day), "no location: local");
        // The edges: 23:00 included, 08:00 not.
        assert!(!held(Some("llamacpp/a"), local(2026, 12, 13, 23, 0, IL)));
        assert!(held(Some("llamacpp/a"), local(2026, 12, 13, 22, 59, IL)));
        assert!(held(Some("llamacpp/a"), local(2026, 12, 13, 8, 0, IL)));
        assert!(!held(Some("llamacpp/a"), local(2026, 12, 13, 7, 59, IL)));
        // The same instant is inside in one zone and outside in another.
        let t = ms(2026, 12, 13, 21, 30);
        assert!(!routine_local_held(Some("llamacpp/a"), &registry, Some(&hours), t, IL), "23:30 in Israel");
        assert!(routine_local_held(Some("llamacpp/a"), &registry, Some(&hours), t, UTC), "21:30 in UTC");
        assert!(routine_local_held(Some("llamacpp/a"), &registry, Some(&hours), f64::NAN, IL), "no valid time is never inside");
        assert!(!routine_local_held(Some("gemini/flash"), &registry, Some(&hours), f64::NAN, IL));
        assert!(!routine_local_held(Some("llamacpp/a"), &registry, None, f64::NAN, IL), "no setting: no restriction");
    }

    #[test]
    fn local_held_reads_both_stored_shapes_and_odd_settings() {
        let registry = |_: &str| Some(Some("local".to_string()));
        let held = |h: Option<&Value>, now| routine_local_held(Some("m"), &registry, h, now, UTC);
        let noon = ms(2026, 12, 14, 12, 0); // Monday
        let sunday_noon = ms(2026, 12, 13, 12, 0);
        assert!(!held(None, noon), "nothing stored: no restriction");
        for text in [r#"{"enabled":false}"#, "null", "5", "[]", r#""x""#, r#"{}"#, r#"{"enabled":1,"rows":[]}"#] {
            assert!(!held(Some(&json(text)), noon), "{text}");
        }
        assert!(held(Some(&json(r#"{"enabled":true,"rows":[]}"#)), noon), "on, no rows: never inside");
        assert!(held(Some(&json(r#"{"enabled":true}"#)), noon), "old shape with defaults 23:00 to 08:00");
        assert!(!held(Some(&json(r#"{"enabled":true}"#)), ms(2026, 12, 14, 3, 0)));
        let weekdays = json(r#"{"enabled":true,"rows":[{"id":"a","enabled":true,"days":[1,2,3,4,5],"from":"09:00","to":"17:00"}]}"#);
        assert!(!held(Some(&weekdays), noon));
        assert!(held(Some(&weekdays), sunday_noon));
        assert!(held(Some(&weekdays), ms(2026, 12, 14, 17, 0)), "the end is not included");
        let off_row = json(r#"{"enabled":true,"rows":[{"enabled":false,"days":[0,1,2,3,4,5,6],"from":"00:00","to":"00:00"}]}"#);
        assert!(held(Some(&off_row), noon), "a row that is off");
        let all_day = json(r#"{"enabled":true,"rows":[{"days":[1],"from":"00:00","to":"00:00"}]}"#);
        assert!(!held(Some(&all_day), noon), "from equal to: the whole day; enabled by default");
        assert!(held(Some(&all_day), sunday_noon));
        // A window that crosses midnight belongs to the day it starts on: Sunday 22:00 to Monday 06:00.
        let night = json(r#"{"enabled":true,"rows":[{"days":[0],"from":"22:00","to":"06:00"}]}"#);
        assert!(!held(Some(&night), ms(2026, 12, 13, 23, 0)));
        assert!(!held(Some(&night), ms(2026, 12, 14, 5, 59)));
        assert!(held(Some(&night), ms(2026, 12, 14, 23, 0)), "Monday night is not listed");
        assert!(held(Some(&night), ms(2026, 12, 13, 5, 0)), "Sunday morning is Saturday's night");
        // Rows that are not valid are dropped (a bad day, a bad time, more than seven days).
        let bad = json(r#"{"enabled":true,"rows":[{"days":[7],"from":"00:00","to":"00:00"},{"days":[1.5],"from":"00:00","to":"00:00"},{"days":[1],"from":"24:00","to":"00:00"},{"days":[1],"from":"9:00","to":"10:00"},{"days":[0,1,2,3,4,5,6,0],"from":"00:00","to":"00:00"},{"days":"1","from":"00:00","to":"00:00"},5,null]}"#);
        assert!(held(Some(&bad), noon));
        // The old shape with one bad time: the default for that time.
        let half = json(r#"{"enabled":true,"from":"11:00","to":"nope"}"#);
        assert!(!held(Some(&half), ms(2026, 12, 14, 7, 0)), "11:00 to 08:00 the next day");
        assert!(held(Some(&half), ms(2026, 12, 14, 9, 0)));
        // The last twin key wins, as in JSON.parse.
        assert!(!held(Some(&json(r#"{"enabled":true,"enabled":false}"#)), noon));
        // Only the first twenty rows count.
        let rows: Vec<String> = (0..20).map(|_| r#"{"days":[1],"from":"01:00","to":"02:00"}"#.to_string()).chain([r#"{"days":[1],"from":"00:00","to":"00:00"}"#.to_string()]).collect();
        assert!(held(Some(&json(&format!(r#"{{"enabled":true,"rows":[{}]}}"#, rows.join(",")))), noon));
    }

    #[test]
    fn civil_dates_round_trip() {
        for days in [-800_000, -1, 0, 1, 59, 60, 365, 11_000, 20_000, 2_932_896] {
            let (y, m, d) = civil_from_days(days);
            assert_eq!(days_from_civil(y, m, d), days);
        }
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(days_from_civil(2026, 12, 28), 20_815);
        assert_eq!((days_from_civil(2026, 12, 28) + 4).rem_euclid(7), 1, "a Monday");
    }
}
