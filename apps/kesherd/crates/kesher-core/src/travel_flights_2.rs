//! Flight price caching, exchange rates, and service orchestration.

use kesher_base::{js, json::Value};
use grep_matcher::{Captures, Matcher};

use crate::travel_flights::{
    AnywhereCity, Fare, FlightsError, HttpFetch, MonthQuery, RateLimitedError, Travelpayouts,
    FLIGHTS_TTL_MS,
};

pub const FLIGHTS_CACHE_MAX: usize = 100;
pub const ECB_URL: &str = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
pub const ECB_TTL_MS: f64 = 24.0 * 3_600_000.0;
pub const ECB_STALE_MAX_MS: f64 = 7.0 * ECB_TTL_MS;

/// A cache file chosen by the caller. Writes replace its contents atomically.
pub trait CacheFile {
    fn read(&self) -> Option<String>;
    fn replace(&self, text: &str, mode: u32);
}

/// Price-source failures distinguish user-facing travel errors from other failures.
#[derive(Debug, Clone, PartialEq)]
pub enum PriceError {
    Travel(FlightsError),
    Other(String),
    NoKey,
    Unsupported,
    InvalidCache,
}

impl PriceError {
    pub fn message(&self) -> String {
        match self {
            Self::Travel(err) => err.message(),
            Self::Other(message) => message.clone(),
            Self::NoKey => "No Travelpayouts token is set.".into(),
            Self::Unsupported => "This price source cannot search anywhere.".into(),
            Self::InvalidCache => "Invalid cache JSON.".into(),
        }
    }

    pub fn code(&self) -> Option<&str> {
        match self {
            Self::Travel(err) => Some(err.code()),
            Self::NoKey => Some("no-key"),
            Self::Unsupported => Some("unsupported"),
            _ => None,
        }
    }

    fn wait(&self) -> Option<f64> {
        match self {
            Self::Travel(FlightsError::RateLimited(err)) => Some(err.retry_after_ms),
            _ => None,
        }
    }

    fn shown(&self, fallback: &str) -> String {
        self.code().map_or_else(|| fallback.into(), |_| self.message())
    }
}

pub trait FlightPrices {
    fn month(&self, query: &MonthQuery) -> Result<Vec<Fare>, PriceError>;

    fn pairs(&self, _query: &MonthQuery) -> Option<Result<Vec<Fare>, PriceError>> {
        None
    }

    fn supports_pairs(&self) -> bool {
        false
    }

    fn supports_anywhere(&self) -> bool {
        false
    }

    fn anywhere(&self, _from: &str, _month: Option<&str>, _currency: &str) -> Result<Vec<AnywhereCity>, PriceError> {
        Err(PriceError::Unsupported)
    }
}

impl FlightPrices for Travelpayouts<'_> {
    fn month(&self, query: &MonthQuery) -> Result<Vec<Fare>, PriceError> {
        Travelpayouts::month(self, query).map_err(PriceError::Travel)
    }

    fn pairs(&self, query: &MonthQuery) -> Option<Result<Vec<Fare>, PriceError>> {
        Some(Travelpayouts::pairs(self, query).map_err(PriceError::Travel))
    }

    fn supports_pairs(&self) -> bool {
        true
    }

    fn supports_anywhere(&self) -> bool {
        true
    }

    fn anywhere(&self, from: &str, month: Option<&str>, currency: &str) -> Result<Vec<AnywhereCity>, PriceError> {
        Travelpayouts::anywhere(self, from, month, currency).map_err(PriceError::Travel)
    }
}

fn obj<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn entries(value: &Value) -> Vec<(String, Value)> {
    match value {
        Value::Obj(fields) => fields.clone(),
        Value::Arr(values) => values.iter().enumerate().map(|(i, value)| (i.to_string(), value.clone())).collect(),
        _ => vec![],
    }
}

fn set<T>(entries: &mut Vec<(String, T)>, name: String, value: T) {
    if let Some((_, old)) = entries.iter_mut().find(|(key, _)| *key == name) {
        *old = value;
    } else {
        entries.push((name, value));
    }
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn fares(values: &[Fare]) -> Value {
    Value::Arr(values.iter().map(Fare::to_value).collect())
}

#[derive(Clone)]
pub struct MonthPrices {
    pub fares: Vec<Fare>,
    pub fetched_at: f64,
    pub stale: bool,
}

impl MonthPrices {
    pub fn to_value(&self) -> Value {
        obj([("fares", fares(&self.fares)), ("fetchedAt", Value::number(self.fetched_at)), ("stale", Value::Bool(self.stale))])
    }
}

pub struct FlightPriceStore<'a> {
    file: Option<&'a dyn CacheFile>,
    now: &'a dyn Fn() -> f64,
    cache: Option<Vec<(String, Value)>>,
    cooldown_until: f64,
}

impl<'a> FlightPriceStore<'a> {
    pub fn new(file: Option<&'a dyn CacheFile>, now: &'a dyn Fn() -> f64) -> Self {
        Self { file, now, cache: None, cooldown_until: 0.0 }
    }

    pub fn key(q: &MonthQuery) -> String {
        format!("{}|{}|{}|{}|{}", q.from, q.to, q.month, q.return_month.as_deref().unwrap_or("-"), q.currency).to_uppercase()
    }

    pub fn cooldown_left(&self) -> f64 {
        (self.cooldown_until - (self.now)()).max(0.0)
    }

    fn load(&mut self) -> Result<(), PriceError> {
        if self.cache.is_none() {
            let stored = self.file.and_then(CacheFile::read);
            let parsed = stored.as_deref().map(|text| Value::parse(text).ok_or(PriceError::InvalidCache)).transpose()?;
            self.cache = Some(parsed.filter(|value| value.get("v").and_then(Value::as_f64) == Some(1.0))
                .and_then(|value| value.get("entries").map(entries)).unwrap_or_default());
        }
        Ok(())
    }

    pub fn month(&mut self, source: &dyn FlightPrices, q: &MonthQuery) -> Result<MonthPrices, PriceError> {
        let key = Self::key(q);
        self.load()?;
        let hit = self.cache.as_ref().unwrap().iter().find(|(name, _)| *name == key).map(|(_, value)| MonthPrices {
            fetched_at: value.get("at").and_then(Value::as_f64).unwrap_or(f64::NAN),
            fares: list(value.get("fares")).iter().map(Fare::from_value).collect(),
            stale: false,
        });
        if let Some(hit) = hit.as_ref().filter(|hit| (self.now)() - hit.fetched_at < FLIGHTS_TTL_MS) {
            return Ok(hit.clone());
        }
        let left = self.cooldown_left();
        if left > 0.0 {
            return hit.map(stale_month).ok_or(PriceError::Travel(FlightsError::RateLimited(RateLimitedError { retry_after_ms: left })));
        }
        match source.month(q) {
            Ok(found) => {
                let at = (self.now)();
                let cache = self.cache.as_mut().unwrap();
                set(cache, key, obj([("at", Value::number(at)), ("fares", fares(&found))]));
                if cache.len() > FLIGHTS_CACHE_MAX {
                    let mut oldest: Vec<_> = cache.iter().map(|(key, value)| (key.clone(), value.get("at").and_then(Value::as_f64).unwrap_or(f64::NAN))).collect();
                    oldest.sort_by(|a, b| cmp_number(a.1, b.1));
                    let remove = &oldest[..cache.len() - FLIGHTS_CACHE_MAX];
                    cache.retain(|(key, _)| !remove.iter().any(|(old, _)| old == key));
                }
                if let Some(file) = self.file {
                    file.replace(&obj([("v", Value::number(1.0)), ("entries", Value::Obj(cache.clone()))]).write(), 0o600);
                }
                Ok(MonthPrices { fares: found, fetched_at: at, stale: false })
            }
            Err(error) => {
                if let Some(wait) = error.wait() {
                    self.cooldown_until = (self.now)() + wait;
                    if let Some(hit) = hit {
                        return Ok(stale_month(hit));
                    }
                }
                Err(error)
            }
        }
    }
}

fn stale_month(mut hit: MonthPrices) -> MonthPrices {
    hit.stale = true;
    hit
}

fn cmp_number(a: f64, b: f64) -> std::cmp::Ordering {
    a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal)
}

pub fn parse_ecb(xml: &str, now: f64) -> Option<Value> {
    let mut rates = vec![("EUR".into(), Value::number(1.0))];
    let rate = js::pattern(r#"currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]"#, false);
    let date = js::pattern(r#"time=['"](\d{4}-\d{2}-\d{2})['"]"#, false);
    let mut found_date = None;
    let mut groups = rate.new_captures().expect("rate captures");
    let _ = rate.captures_iter(xml.as_bytes(), &mut groups, |caps| {
        if let (Some(code), Some(value)) = (caps.get(1), caps.get(2)) {
            let value = xml[value.start()..value.end()].parse::<f64>().unwrap_or(f64::NAN);
            if value > 0.0 {
                set(&mut rates, xml[code.start()..code.end()].into(), Value::number(value));
            }
        }
        true
    });
    let mut groups = date.new_captures().expect("date captures");
    let _ = date.captures_iter(xml.as_bytes(), &mut groups, |caps| {
        found_date = caps.get(1).map(|span| &xml[span.start()..span.end()]);
        false
    });
    (rates.len() > 1).then_some(())?;
    Some(obj([("date", Value::text(found_date?)), ("fetchedAt", Value::number(now)), ("rates", Value::Obj(rates))]))
}

pub struct EcbRates<'a> {
    http: &'a dyn HttpFetch,
    file: Option<&'a dyn CacheFile>,
    now: &'a dyn Fn() -> f64,
    table: Option<Value>,
    loaded: bool,
}

impl<'a> EcbRates<'a> {
    pub fn new(http: &'a dyn HttpFetch, file: Option<&'a dyn CacheFile>, now: &'a dyn Fn() -> f64) -> Self {
        Self { http, file, now, table: None, loaded: false }
    }

    fn current(&mut self) -> Result<Option<(&Value, bool)>, PriceError> {
        if !self.loaded {
            self.loaded = true;
            if let Some(text) = self.file.and_then(CacheFile::read) {
                let table = Value::parse(&text).ok_or(PriceError::InvalidCache)?;
                if table.get("rates").is_some_and(kesher_base::json::as_javascript)
                    && table.get("fetchedAt").and_then(Value::as_f64).is_some()
                    && table.get("date").and_then(Value::as_str).is_some()
                {
                    self.table = Some(table);
                }
            }
        }
        if self.table.as_ref().is_some_and(|table| (self.now)() - fetched_at(table) < ECB_TTL_MS) {
            return Ok(self.table.as_ref().map(|table| (table, false)));
        }
        if let Some(fresh) = self.http.get(ECB_URL, &[("Accept", "application/xml")]).ok()
            .filter(|reply| (200..300).contains(&reply.status))
            .and_then(|reply| parse_ecb(reply.body.as_deref()?, (self.now)()))
        {
            if let Some(file) = self.file {
                file.replace(&fresh.write(), 0o600);
            }
            self.table = Some(fresh);
            return Ok(self.table.as_ref().map(|table| (table, false)));
        }
        Ok(self.table.as_ref().filter(|table| (self.now)() - fetched_at(table) < ECB_STALE_MAX_MS).map(|table| (table, true)))
    }

    pub fn usd_to(&mut self, currency: &str) -> Result<Option<Value>, PriceError> {
        let code = currency.to_uppercase();
        if code == "USD" {
            return Ok(Some(rate_value(1.0, "", false)));
        }
        Ok(self.current()?.and_then(|(table, stale)| {
            let rates = table.get("rates")?;
            let number = |key| rates.get(key).and_then(Value::as_f64).filter(|n| *n != 0.0);
            Some(rate_value(number(&code)? / number("USD")?, table.get("date")?.as_str()?, stale))
        }))
    }
}

fn fetched_at(table: &Value) -> f64 {
    table.get("fetchedAt").and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn rate_value(rate: f64, date: &str, stale: bool) -> Value {
    obj([("rate", Value::number(rate)), ("date", Value::text(date)), ("stale", Value::Bool(stale))])
}

#[derive(Clone, Default)]
pub struct DateLimits {
    pub earliest: Option<String>,
    pub latest: Option<String>,
    pub latest_return: Option<String>,
}

fn nonempty(s: Option<&str>) -> Option<&str> {
    s.filter(|s| !s.is_empty())
}

fn date_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

pub fn may_leave(date: &str, limits: Option<&DateLimits>) -> bool {
    limits.is_none_or(|l| {
        nonempty(l.earliest.as_deref()).is_none_or(|d| !date_cmp(date, d).is_lt())
            && nonempty(l.latest.as_deref()).is_none_or(|d| !date_cmp(date, d).is_gt())
            && nonempty(l.latest_return.as_deref()).is_none_or(|d| !date_cmp(date, d).is_gt())
    })
}

pub fn may_return(date: Option<&str>, limits: Option<&DateLimits>) -> bool {
    limits.and_then(|l| nonempty(l.latest_return.as_deref())).is_none_or(|limit| {
        nonempty(date).is_some_and(|d| !date_cmp(d, limit).is_gt())
    })
}

pub fn next_month(month: &str) -> String {
    let mut parts = month.split('-').map(|part| {
        let part = js::trim(part);
        if part.is_empty() { 0.0 } else { part.parse::<f64>().unwrap_or(f64::NAN) }
    });
    let year = parts.next().unwrap_or(f64::NAN);
    let month = parts.next().unwrap_or(f64::NAN);
    let text = |n: f64| if n.is_finite() { Value::number(n).write() } else { n.to_string().replace("inf", "Infinity") };
    if month == 12.0 {
        format!("{}-01", text(year + 1.0))
    } else {
        format!("{}-{:0>2}", text(year), text(month + 1.0))
    }
}
