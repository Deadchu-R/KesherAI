//! Prices in shekels from the Bank of Israel's daily exchange rates (`packages/core/src/travel/ils.ts`). The table is
//! kept for 24 hours (in memory and in a small file); when the bank cannot be reached an older table is still used,
//! marked stale. A library nothing calls yet: the network and the file sit behind [`RateSource`] and [`RateFile`].
//!
//! Differences from the TypeScript: it is synchronous (so there is no shared in-flight request), and a saved table's
//! rates that are not numbers are left out.

use kesher_base::date::iso;
use kesher_base::js::{head, trim};
use kesher_base::json::Value;

/// The bank's public endpoint.
pub const BOI_URL: &str = "https://boi.org.il/PublicApi/GetExchangeRates?asJson=true";
/// How long a table is fresh (ms).
pub const RATES_TTL_MS: f64 = 24.0 * 3_600_000.0;
/// The `Accept` header of the request.
pub const BOI_ACCEPT: &str = "application/json";
/// The request's time limit (ms).
pub const BOI_TIMEOUT_MS: u64 = 15_000;

/// Shekels per one unit of each currency, as of a date.
#[derive(Debug, Clone, PartialEq)]
pub struct RateTable {
    /// Day of the bank's table ("2026-11-28").
    pub date: String,
    /// When it was fetched (ms).
    pub fetched_at: f64,
    /// Currency code and rate, in the order they were first read.
    pub rates: Vec<(String, f64)>,
}

impl RateTable {
    /// The rate of one currency.
    pub fn rate(&self, key: &str) -> Option<f64> {
        self.rates.iter().find(|(k, _)| k == key).map(|(_, v)| *v)
    }

    /// The table as `JSON.stringify` writes it (`date`, `fetchedAt`, `rates`).
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("date".into(), Value::text(self.date.clone())),
            ("fetchedAt".into(), Value::number(self.fetched_at)),
            ("rates".into(), Value::Obj(self.rates.iter().map(|(k, v)| (k.clone(), Value::number(*v))).collect())),
        ])
    }

    /// A table read back from the saved file; `None` when it has no `rates` or no numeric `fetchedAt`.
    fn from_value(v: &Value) -> Option<RateTable> {
        let rates = v.get("rates")?;
        let truthy = match rates {
            Value::Null | Value::Bool(false) => false,
            Value::Num(n) => n.parse::<f64>().is_ok_and(|x| x != 0.0 && !x.is_nan()),
            Value::Str(s) => !s.is_empty(),
            _ => true,
        };
        let fetched_at = match v.get("fetchedAt")? {
            n @ Value::Num(_) => n.as_f64()?,
            _ => return None,
        };
        if !truthy {
            return None;
        }
        let mut list: Vec<(String, f64)> = Vec::new();
        if let Value::Obj(members) = rates {
            for (k, x) in members {
                if let Some(n) = x.as_f64() {
                    set(&mut list, k, n);
                }
            }
        }
        Some(RateTable { date: v.get("date").and_then(Value::as_str).unwrap_or("").to_string(), fetched_at, rates: list })
    }
}

fn set(list: &mut Vec<(String, f64)>, key: &str, value: f64) {
    match list.iter_mut().find(|(k, _)| k == key) {
        Some(slot) => slot.1 = value,
        None => list.push((key.to_string(), value)),
    }
}

/// `String(v)` as the TypeScript's `str` helper: a string or a number as text, else "".
fn str_of(v: Option<&Value>) -> String {
    match v {
        Some(Value::Str(s)) => s.clone(),
        Some(n @ Value::Num(_)) => match n.as_f64() {
            Some(x) => match Value::number(x) {
                Value::Num(t) => t,
                _ => if x.is_nan() { "NaN".into() } else if x > 0.0 { "Infinity".into() } else { "-Infinity".into() },
            },
            None => String::new(),
        },
        _ => String::new(),
    }
}

/// JavaScript's `Number(string)`.
fn number_of_text(s: &str) -> f64 {
    let t = trim(s);
    if t.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(rest) = t.strip_prefix(prefix) {
            return if rest.is_empty() || !rest.chars().all(|c| c.is_digit(radix)) {
                f64::NAN
            } else {
                rest.chars().fold(0.0, |acc, c| acc * f64::from(radix) + f64::from(c.to_digit(radix).unwrap_or(0)))
            };
        }
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if !t.chars().all(|c| c.is_ascii_digit() || matches!(c, '+' | '-' | '.' | 'e' | 'E')) {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

/// JavaScript's `Number(value)` for a parsed JSON value.
fn number_of(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(n @ Value::Num(_)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::Str(s)) => number_of_text(s),
        Some(Value::Arr(items)) => match items.as_slice() {
            [] => 0.0,
            [one] => number_of(Some(one)),
            _ => f64::NAN,
        },
        Some(Value::Obj(_)) => f64::NAN,
    }
}

/// `/^\d{4}-\d{2}-\d{2}$/`.
fn is_day(d: &str) -> bool {
    d.len() == 10 && d.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() })
}

/// Reads the bank's JSON (`{exchangeRates:[{key:"USD", currentExchangeRate:3.58, unit:1, lastUpdate:"…"}]}`).
///
/// `now` is the time in ms. Returns the table, or `None` when it holds no rate.
pub fn parse_boi(json: &Value, now: f64) -> Option<RateTable> {
    let mut rates: Vec<(String, f64)> = Vec::new();
    let mut date = String::new();
    if let Some(Value::Arr(items)) = json.get("exchangeRates") {
        for o in items {
            let key = str_of(o.get("key")).to_uppercase();
            let v = number_of(o.get("currentExchangeRate"));
            let unit = number_of(o.get("unit"));
            let unit = if unit == 0.0 || unit.is_nan() { 1.0 } else { unit };
            // `/^[A-Z]{3}$/.test(key) || !(v > 0)`
            if !(key.len() == 3 && key.bytes().all(|b| b.is_ascii_uppercase())) || v.is_nan() || v <= 0.0 {
                continue;
            }
            set(&mut rates, &key, v / unit);
            let d = str_of(o.get("lastUpdate"));
            let d = head(&d, 10);
            if is_day(d) && d > date.as_str() {
                date = d.to_string();
            }
        }
    }
    if rates.is_empty() {
        return None;
    }
    if date.is_empty() {
        date = iso(now)[..10].to_string();
    }
    Some(RateTable { date, fetched_at: now, rates })
}

/// Where the rates come from (`fetch` in the app, a fake in tests).
pub trait RateSource {
    /// The parsed JSON of a GET, or `None` when the answer is not ok, cannot be read or the request fails.
    fn get_json(&self, url: &str, accept: &str, timeout_ms: u64) -> Option<Value>;
}

/// Where the table is kept between runs.
pub trait RateFile {
    /// The saved text, or `None` when there is none.
    fn read(&self) -> Option<String>;
    /// Saves the text; a failure is ignored.
    fn write(&self, text: &str);
}

/// A table with whether it is stale.
#[derive(Debug, Clone, PartialEq)]
pub struct Current {
    /// The table.
    pub table: RateTable,
    /// True when the bank could not be reached and this is an older table.
    pub stale: bool,
}

/// An amount in shekels.
#[derive(Debug, Clone, PartialEq)]
pub struct Ils {
    /// The shekels, rounded.
    pub ils: f64,
    /// The rate's day ("" for shekels).
    pub date: String,
    /// Whether the rate is stale.
    pub stale: bool,
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// Converts prices to shekels, with the 24 h cache.
pub struct IlsRates {
    source: Box<dyn RateSource>,
    file: Option<Box<dyn RateFile>>,
    now: Box<dyn Fn() -> f64>,
    table: Option<RateTable>,
    loaded: bool,
}

impl IlsRates {
    /// `source` gets the bank's table, `file` keeps it between runs (none: memory only), `now` is the clock in ms.
    pub fn new(source: Box<dyn RateSource>, file: Option<Box<dyn RateFile>>, now: Box<dyn Fn() -> f64>) -> IlsRates {
        IlsRates { source, file, now, table: None, loaded: false }
    }

    /// The cached table while it is under 24 h old, else a fresh one from the bank (an older one, stale, when the bank
    /// cannot be reached; `None` when there is none at all).
    pub fn current(&mut self) -> Option<Current> {
        if !self.loaded {
            self.loaded = true;
            if let Some(file) = &self.file {
                self.table = file.read().and_then(|t| Value::parse(&t)).and_then(|v| RateTable::from_value(&v));
            }
        }
        if let Some(t) = &self.table {
            if (self.now)() - t.fetched_at < RATES_TTL_MS {
                return Some(Current { table: t.clone(), stale: false });
            }
        }
        if let Some(fresh) = self.fetch_table() {
            return Some(Current { table: fresh, stale: false });
        }
        self.table.clone().map(|table| Current { table, stale: true })
    }

    fn fetch_table(&mut self) -> Option<RateTable> {
        let json = self.source.get_json(BOI_URL, BOI_ACCEPT, BOI_TIMEOUT_MS)?;
        let t = parse_boi(&json, (self.now)())?;
        self.table = Some(t.clone());
        if let Some(file) = &self.file {
            file.write(&t.to_value().write());
        }
        Some(t)
    }

    /// An amount in shekels: `currency` is an ISO code ("EUR"); "ILS" and "NIS" are returned as they are. `None` when
    /// no rate is known.
    pub fn to_ils(&mut self, amount: f64, currency: &str) -> Option<Ils> {
        let c = currency.to_uppercase();
        if c == "ILS" || c == "NIS" {
            return Some(Ils { ils: round(amount), date: String::new(), stale: false });
        }
        let t = self.current()?;
        let rate = t.table.rate(&c).filter(|r| *r != 0.0 && !r.is_nan())?;
        Some(Ils { ils: round(amount * rate), date: t.table.date, stale: t.stale })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_as_javascript_reads_them() {
        assert_eq!(number_of_text(" 3.5 "), 3.5);
        assert_eq!(number_of_text(""), 0.0);
        assert_eq!(number_of_text("0x10"), 16.0);
        assert!(number_of_text("inf").is_nan());
        assert!(number_of_text("שלום").is_nan());
        assert_eq!(number_of_text("-Infinity"), f64::NEG_INFINITY);
    }

    #[test]
    fn rounding_is_javascripts() {
        assert_eq!((round(2.5), round(-2.5), round(0.49999999999999994)), (3.0, -2.0, 0.0));
    }
}
