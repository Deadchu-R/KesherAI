//! The free cloud helpers' rules (KS-04), as the first half of packages/core/src/free-cloud.ts has them: change them
//! together. Removing keys from texts, reading wait times, what a refusal means, the request counters and the pause
//! after repeated errors. `tests/free_cloud.rs` replays what the TypeScript answers. A library nothing calls yet.
//!
//! One difference: a date a service writes is read only as an HTTP date (`Fri, 04 Dec 2026 04:19:43 GMT`) or as ISO
//! 8601 with its zone. The app's engine also guesses at other forms; here they count as "no time given".

use grep_matcher::Matcher;

use crate::json::Value;
use crate::local_time::{self, Zone};
use kesher_base::js;

const MINUTE: f64 = 60_000.0;
const HOUR: f64 = 60.0 * MINUTE;
const DAY: f64 = 24.0 * HOUR;

/// Every place `source` matches in `text`, replaced by `with`.
fn replace(text: &str, source: &str, any_case: bool, with: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    // The matcher cannot fail on a fixed pattern.
    let _ = js::pattern(source, any_case).find_iter(text.as_bytes(), |m| {
        out.push_str(&text[at..m.start()]);
        out.push_str(with);
        at = m.end();
        true
    });
    out.push_str(&text[at..]);
    out
}

fn matches(text: &str, source: &str, any_case: bool) -> bool {
    js::pattern(source, any_case).is_match(text.as_bytes()).unwrap_or(false)
}

fn first<'a>(text: &'a str, source: &str) -> Option<&'a str> {
    js::pattern(source, true).find(text.as_bytes()).ok().flatten().map(|m| &text[m.start()..m.end()])
}

/// `redact`: the text with `[key]` where one of `keys` or anything shaped like a key or bearer token was.
pub fn redact(text: &str, keys: &[&str]) -> String {
    let mut out = text.to_string();
    for k in keys {
        if js::len(k) >= 6 {
            out = out.replace(k, "[key]");
        }
    }
    let out = replace(&out, "{B}(?:sk|gsk|csk|hf|pk)[-_][A-Za-z0-9_-]{12,}", false, "[key]");
    replace(&out, "Bearer{S}+[A-Za-z0-9._~+/-]{12,}", true, "Bearer [key]")
}

fn digits(b: &[u8], from: usize) -> usize {
    from + b.get(from..).map_or(0, |rest| rest.iter().take_while(|c| c.is_ascii_digit()).count())
}

/// `digits(.digits)?` from `at`: where it ends, or `at` when there is no digit.
fn decimal(b: &[u8], at: usize) -> usize {
    let end = digits(b, at);
    if end > at && b.get(end) == Some(&b'.') && b.get(end + 1).is_some_and(u8::is_ascii_digit) {
        return digits(b, end + 1);
    }
    end
}

/// `Math.round` of a number that is not negative.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// `parseDuration`: `7.66s`, `2m59.56s`, `1h2m`, `120ms` or plain seconds, in milliseconds.
pub fn parse_duration(text: &str) -> Option<f64> {
    let t = js::trim(text);
    let b = t.as_bytes();
    if !b.is_empty() && decimal(b, 0) == b.len() {
        return t.parse::<f64>().ok().map(|n| round(n * 1000.0));
    }
    let (mut ms, mut any, mut at) = (0.0, false, 0);
    while at < b.len() {
        let end = decimal(b, at);
        let unit = b[end..].starts_with(b"ms").then_some((1.0, 2)).or_else(|| match b.get(end) {
            Some(b'h') => Some((HOUR, 1)),
            Some(b'm') => Some((MINUTE, 1)),
            Some(b's') => Some((1000.0, 1)),
            _ => None,
        });
        match (end > at, unit) {
            (true, Some((scale, len))) => {
                ms += t[at..end].parse::<f64>().unwrap_or(0.0) * scale;
                any = true;
                at = end + len;
            }
            _ => at += 1,
        }
    }
    any.then(|| round(ms))
}

/// The computer's zone is not used: only texts that name their zone are handed to the date reader.
struct Utc;
impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/// `Date.parse` for an HTTP date or ISO 8601 with a zone (or a day alone).
fn parse_date(text: &str) -> Option<f64> {
    let zoned = text.len() == 10 || text.ends_with(['Z', 'z']) || text.get(10..).is_some_and(|t| t.contains(['+', '-']));
    if let Some(at) = local_time::parse_date(text, &Utc).filter(|_| zoned) {
        return Some(at);
    }
    let parts: Vec<&str> = text.split(' ').collect();
    let [weekday, day, month, year, time, "GMT"] = parts[..] else { return None };
    let month = MONTHS.iter().position(|m| month.eq_ignore_ascii_case(m))? + 1;
    if !weekday.ends_with(',') || day.len() > 2 || year.len() != 4 || time.len() != 8 {
        return None;
    }
    let day: u32 = day.parse().ok()?;
    local_time::parse_date(&format!("{year}-{month:02}-{day:02}T{time}Z"), &Utc)
}

fn next_utc_midnight(now: f64) -> f64 {
    (now / DAY).floor() * DAY + DAY
}

/// The day number (since 1970) of the `n`th Sunday (from 1) of a month.
fn nth_sunday(year: i64, month: i64, n: i64) -> f64 {
    let first = local_time::from_local(&Utc, year, month, 1, 0, 0, 0) / DAY;
    // 1970-01-01 was a Thursday.
    let weekday = (first as i64 + 4).rem_euclid(7);
    first + ((7 - weekday) % 7 + 7 * (n - 1)) as f64
}

/// America/Los_Angeles as it has been since 2007: daylight time from the second Sunday of March, 02:00, to the first
/// Sunday of November, 02:00.
struct Pacific;
impl Zone for Pacific {
    fn offset_minutes(&self, utc_ms: f64) -> f64 {
        let year = local_time::local(&Utc, utc_ms).year;
        let from = nth_sunday(year, 3, 2) * DAY + 10.0 * HOUR;
        let to = nth_sunday(year, 11, 1) * DAY + 9.0 * HOUR;
        if utc_ms >= from && utc_ms < to {
            -420.0
        } else {
            -480.0
        }
    }
}

/// `nextPtMidnight`: the next 00:00 in Los Angeles. As the TypeScript: on the last day of a month (there) it gives the
/// next 00:00 UTC, because it looks for a day number one past the month's end.
pub fn next_pt_midnight(now: f64) -> f64 {
    let day = local_time::local(&Pacific, now);
    let next = local_time::from_local(&Pacific, day.year, day.month, day.day + 1, 0, 0, 0);
    if local_time::local(&Pacific, next).day == day.day + 1 {
        next
    } else {
        next_utc_midnight(now)
    }
}

/// The rate-limit headers of an answer: lower-case names.
pub type Headers = [(String, String)];

fn header<'a>(headers: &'a Headers, name: &str) -> Option<&'a str> {
    headers.iter().rev().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
}

/// `Number(text)`; `NaN` when it is none.
fn number(text: &str) -> f64 {
    let t = js::trim(text);
    if t.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(rest) = t.strip_prefix(prefix) {
            return u64::from_str_radix(rest, radix).ok().filter(|_| !rest.starts_with('+')).map_or(f64::NAN, |n| n as f64);
        }
    }
    // Rust also reads spellings such as `inf`, which `Number` does not.
    if t.bytes().any(|c| c.is_ascii_alphabetic() && !matches!(c, b'e' | b'E')) {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

const PER_DAY: &str = "per day|daily|{B}RPD{B}|free-models-per-day|requests per day";

/// `retryAfterMs`: how long a refusal says to wait.
pub fn retry_after_ms(headers: &Headers, message: &str, now: f64) -> Option<f64> {
    let mut wait = None;
    if let Some(ra) = header(headers, "retry-after").filter(|v| !v.is_empty()) {
        wait = parse_duration(ra).or_else(|| parse_date(ra).map(|at| (at - now).max(0.0)));
    }
    if wait.is_none() {
        wait = ["x-ratelimit-reset-requests", "x-ratelimit-reset-tokens", "ratelimit-reset"]
            .iter()
            .filter_map(|k| header(headers, k).and_then(parse_duration))
            .reduce(f64::max);
    }
    if wait.is_none() {
        if let Some(n) = header(headers, "x-ratelimit-reset").filter(|v| !v.is_empty()).map(number).filter(|n| n.is_finite()) {
            wait = Some((if n > 1e12 { n } else { n * 1000.0 } - now).max(0.0));
        }
    }
    if wait.is_none() {
        if let Some(said) = first(message, "try again in{S}+[0-9hms.]+") {
            wait = parse_duration(&said["try again in".len()..]);
        }
    }
    if wait.is_none() {
        if let Some(said) = first(message, "try again after{S}+[^\\n]+") {
            let said = js::trim(said["try again after".len()..].trim_end_matches(|c: char| !c.is_ascii_alphanumeric()));
            let said = js::trim(said);
            if !said.is_empty() {
                wait = parse_date(said).map(|at| (at - now).max(0.0)).or_else(|| parse_duration(said));
            }
        }
    }
    if matches(message, PER_DAY, true) {
        wait = Some(wait.unwrap_or(0.0).max(next_pt_midnight(now) - now));
    }
    wait
}

/// `ErrorClass`: what a provider's refusal means for trying again.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ErrorClass {
    /// No retry.
    FailFast(Option<u16>),
    /// A daily limit: parked until then.
    Rpd(f64),
    /// A limit per minute: wait this long.
    RpmTpm(f64),
    /// The service is overloaded: wait this long.
    Overloaded(f64),
    /// The key was refused.
    Auth(u16),
    /// The user stopped it.
    Abort,
    /// Anything else.
    Other,
}

impl ErrorClass {
    /// The object the TypeScript returns.
    pub fn to_value(self) -> Value {
        let (kind, member) = match self {
            ErrorClass::FailFast(status) => ("failFast", status.map(|s| ("status", f64::from(s)))),
            ErrorClass::Rpd(at) => ("rpd", Some(("retryAt", at))),
            ErrorClass::RpmTpm(ms) => ("rpmTpm", Some(("retryAfterMs", ms))),
            ErrorClass::Overloaded(ms) => ("overloaded", Some(("retryAfterMs", ms))),
            ErrorClass::Auth(s) => ("auth", Some(("status", f64::from(s)))),
            ErrorClass::Abort => ("abort", None),
            ErrorClass::Other => ("other", None),
        };
        let mut out = vec![("kind".to_string(), Value::text(kind))];
        out.extend(member.map(|(k, v)| (k.to_string(), Value::number(v))));
        Value::Obj(out)
    }
}

/// `classifyProviderError`. `random` gives a number from 0 to 1 for the wait nothing names.
pub fn classify_provider_error(status: Option<u16>, headers: &Headers, message: &str, now: f64, random: &mut dyn FnMut() -> f64) -> ErrorClass {
    // JavaScript's `!status`: none, or 0.
    let status = status.filter(|&s| s != 0);
    if status.is_none() && matches(message, "Stopped|aborted", true) {
        return ErrorClass::Abort;
    }
    if let Some(s @ (401 | 403)) = status {
        return ErrorClass::Auth(s);
    }
    if matches!(status, Some(400 | 402)) || matches(message, "{B}limit[:{S}]*0{B}", true) || matches(message, "quota{S}*[:=]{S}*0", true) {
        return ErrorClass::FailFast(status);
    }
    let mut wait = || retry_after_ms(headers, message, now).unwrap_or_else(|| (30_000.0 + round(random() * 5_000.0)).min(90_000.0)).max(1000.0);
    match status {
        Some(429) if matches(message, PER_DAY, true) => ErrorClass::Rpd(next_pt_midnight(now)),
        Some(429) => ErrorClass::RpmTpm(wait()),
        Some(503) if matches(message, "model overloaded|RESOURCE_EXHAUSTED", true) => ErrorClass::Overloaded(wait()),
        _ => ErrorClass::Other,
    }
}

/// Why a provider cannot take a request now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// The minute is full.
    Minute,
    /// The day is full.
    Day,
    /// A refusal said to wait.
    Backoff,
}

/// `Blocked`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Blocked {
    /// A request may go.
    Ok,
    /// Not before `until`.
    Until(f64, Why),
}

impl Blocked {
    /// The object the TypeScript returns.
    pub fn to_value(self) -> Value {
        let ok = |b| ("ok".to_string(), Value::Bool(b));
        match self {
            Blocked::Ok => Value::Obj(vec![ok(true)]),
            Blocked::Until(until, why) => {
                let why = match why {
                    Why::Minute => "minute",
                    Why::Day => "day",
                    Why::Backoff => "backoff",
                };
                Value::Obj(vec![ok(false), ("until".into(), Value::number(until)), ("why".into(), Value::text(why))])
            }
        }
    }
}

/// `RateLimiter`: a provider's requests against its free limits, and what a refusal said to wait.
#[derive(Debug, Clone, Default)]
pub struct RateLimiter {
    rpm: u32,
    rpd: u32,
    stamps: Vec<f64>,
    day: String,
    day_used: f64,
    day_tokens: f64,
    blocked_until: f64,
    strikes: i32,
}

const MAX_SAFE: f64 = 9_007_199_254_740_991.0;

fn object(members: &[(&str, f64)]) -> Vec<(String, Value)> {
    members.iter().map(|(k, v)| ((*k).to_string(), Value::number(*v))).collect()
}

impl RateLimiter {
    /// Requests per minute and per day (0: not counted).
    pub fn new(rpm: u32, rpd: u32) -> Self {
        RateLimiter { rpm, rpd, ..Default::default() }
    }

    /// Whether a request may go now.
    pub fn check(&mut self, now: f64) -> Blocked {
        self.roll(now);
        if self.blocked_until > now {
            return Blocked::Until(self.blocked_until, Why::Backoff);
        }
        if self.rpd != 0 && self.day_used >= f64::from(self.rpd) {
            return Blocked::Until(next_utc_midnight(now), Why::Day);
        }
        match self.stamps.first() {
            Some(oldest) if self.rpm != 0 && self.stamps.len() >= self.rpm as usize => Blocked::Until(oldest + MINUTE, Why::Minute),
            _ => Blocked::Ok,
        }
    }

    /// Counts a request that was sent.
    pub fn note(&mut self, now: f64) {
        self.roll(now);
        self.stamps.push(now);
        self.day_used += 1.0;
    }

    /// A request worked: the backoff starts over.
    pub fn success(&mut self) {
        self.strikes = 0;
    }

    /// A 429 came back: until when the provider is blocked.
    pub fn rejected(&mut self, headers: &Headers, message: &str, now: f64) -> f64 {
        let wait = match retry_after_ms(headers, message, now) {
            Some(said) => said.max(1000.0),
            None => (30_000.0 * 2f64.powi(self.strikes)).min(15.0 * MINUTE),
        };
        self.strikes = self.strikes.saturating_add(1);
        self.block_until(now + wait);
        self.blocked_until
    }

    /// Blocks at least until then.
    pub fn block_until(&mut self, at: f64) {
        self.blocked_until = self.blocked_until.max(at);
    }

    /// The requests of the last minute, of the day, and until when a refusal blocks (0: not blocked).
    pub fn usage(&mut self, now: f64) -> (usize, f64, f64) {
        self.roll(now);
        (self.stamps.len(), self.day_used, if self.blocked_until > now { self.blocked_until } else { 0.0 })
    }

    /// Adds the tokens a finished call reported.
    pub fn add_tokens(&mut self, n: f64, now: f64) {
        if !n.is_finite() || n <= 0.0 {
            return;
        }
        self.roll(now);
        self.day_tokens = (self.day_tokens + n.floor()).min(MAX_SAFE);
    }

    /// Today's reported tokens.
    pub fn tokens(&mut self, now: f64) -> f64 {
        self.roll(now);
        self.day_tokens
    }

    /// What to keep across a restart.
    pub fn snapshot(&self) -> Value {
        let mut out = vec![("day".to_string(), Value::text(&*self.day))];
        out.extend(object(&[("dayUsed", self.day_used), ("dayTokens", self.day_tokens), ("blockedUntil", self.blocked_until)]));
        Value::Obj(out)
    }

    /// Reads [`RateLimiter::snapshot`]; `None`, `null` and other falsy values change nothing.
    pub fn restore(&mut self, saved: Option<&Value>, now: f64) {
        let falsy = |s: &Value| matches!(s, Value::Null | Value::Bool(false)) || s.as_str() == Some("") || matches!(s, Value::Num(_)) && s.as_f64() == Some(0.0);
        let Some(s) = saved.filter(|s| !falsy(s)) else { return };
        let number = |k: &str| match s.get(k) {
            Some(v @ Value::Num(_)) => v.as_f64().filter(|n| n.is_finite()),
            _ => None,
        };
        self.day = s.get("day").and_then(Value::as_str).unwrap_or_default().to_string();
        self.day_used = number("dayUsed").map_or(0.0, |n| n.max(0.0));
        self.day_tokens = number("dayTokens").map_or(0.0, |n| n.clamp(0.0, MAX_SAFE));
        self.blocked_until = number("blockedUntil").unwrap_or(0.0);
        self.roll(now);
    }

    fn roll(&mut self, now: f64) {
        let mut today = local_time::iso(now);
        today.truncate(10);
        if today != self.day {
            self.day = today;
            self.day_used = 0.0;
            self.day_tokens = 0.0;
        }
        let gone = self.stamps.iter().take_while(|&&t| t <= now - MINUTE).count();
        self.stamps.drain(..gone);
    }
}

/// `CircuitBreaker`: skips a provider after repeated errors.
#[derive(Debug, Clone)]
pub struct CircuitBreaker {
    threshold: u32,
    open_ms: f64,
    failures: u32,
    open_until: f64,
}

impl Default for CircuitBreaker {
    fn default() -> Self {
        Self::new(3, 10.0 * MINUTE)
    }
}

impl CircuitBreaker {
    /// Errors in a row that open it, and how long it stays open.
    pub fn new(threshold: u32, open_ms: f64) -> Self {
        CircuitBreaker { threshold, open_ms, failures: 0, open_until: 0.0 }
    }

    /// Whether a request may go now.
    pub fn allow(&self, now: f64) -> bool {
        now >= self.open_until
    }

    /// When it closes again (0 when closed).
    pub fn until(&self, now: f64) -> f64 {
        if self.open_until > now {
            self.open_until
        } else {
            0.0
        }
    }

    /// A request worked.
    pub fn success(&mut self) {
        self.failures = 0;
        self.open_until = 0.0;
    }

    /// A request failed; `hard`: the key was refused, so it opens at once for an hour.
    pub fn failure(&mut self, now: f64, hard: bool) {
        self.failures = self.failures.saturating_add(1);
        if hard {
            self.open_until = now + HOUR;
        } else if self.failures >= self.threshold {
            self.open_until = now + self.open_ms;
        }
    }
}
