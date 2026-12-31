//! Flight price caching, exchange rates, and service orchestration.

use kesher_base::{js, json::Value};
use grep_matcher::{Captures, Matcher};

use crate::travel_flights::{
    AnywhereCity, Fare, FlightsError, HttpFetch, MonthQuery, RateLimitedError, Travelpayouts,
    FLIGHTS_TTL_MS,
};
use crate::travel_rank::{
    build_grid, grid_axes, months_of, Chosen, FlightGrid, GridAxesInput, GridCell, GridEntry,
};

pub const FLIGHTS_CACHE_MAX: usize = 100;
pub const ECB_URL: &str = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
pub const ECB_TTL_MS: f64 = 24.0 * 3_600_000.0;
pub const ECB_STALE_MAX_MS: f64 = 7.0 * ECB_TTL_MS;
const SOURCE: &str = "Travelpayouts (Aviasales data: prices people found in the last 48 h; the airline's site has the real price)";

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

fn month_number(part: &str) -> f64 {
    let part = js::trim(part);
    match part {
        "" => return 0.0,
        "Infinity" | "+Infinity" => return f64::INFINITY,
        _ => {}
    }
    if let Some(digits) = part.get(2..).filter(|digits| !digits.is_empty()) {
        let radix = match &part.as_bytes()[..2] {
            b"0x" | b"0X" => Some(16),
            b"0o" | b"0O" => Some(8),
            b"0b" | b"0B" => Some(2),
            _ => None,
        };
        if let Some(radix) = radix {
            return digits.chars().try_fold(0.0, |n, digit| {
                digit.to_digit(radix).map(|d| n * f64::from(radix) + f64::from(d))
            }).unwrap_or(f64::NAN);
        }
    }
    if part.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+')) {
        part.parse().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
}

pub fn next_month(month: &str) -> String {
    let mut parts = month.split('-').map(month_number);
    let year = parts.next().unwrap_or(f64::NAN);
    let month = parts.next().unwrap_or(f64::NAN);
    let text = |n: f64| if n.is_finite() { Value::number(n).write() } else { n.to_string().replace("inf", "Infinity") };
    if month == 12.0 {
        format!("{}-01", text(year + 1.0))
    } else {
        format!("{}-{:0>2}", text(year), text(month + 1.0))
    }
}

/// The checked search query.
#[derive(Clone, Default)]
pub struct FlightPricesQuery {
    pub from: String,
    pub to: String,
    pub month: String,
    pub return_month: Option<String>,
    pub currency2: Option<String>,
    pub hubs: Vec<String>,
    pub depart: Option<String>,
    pub back: Option<String>,
    pub spread_days: Option<f64>,
    pub limits: Option<DateLimits>,
}

/// A grid for whole months or a window around two chosen days.
pub enum GridDates<'a> {
    Months { month: &'a str, return_month: &'a str },
    Around { depart: &'a str, back: &'a str, spread: Option<f64> },
}

pub struct GridQuery<'a> {
    pub from: &'a str,
    pub to: &'a str,
    pub currency2: Option<&'a str>,
    pub limits: Option<&'a DateLimits>,
    pub dates: GridDates<'a>,
}

type TimedCache<T> = Vec<(String, (f64, Vec<T>))>;

fn remember<T>(cache: &mut TimedCache<T>, key: String, at: f64, values: Vec<T>) {
    if cache.len() >= 40 {
        cache.remove(0);
    }
    set(cache, key, (at, values));
}

fn month_query(from: &str, to: &str, month: &str, back: Option<&str>) -> MonthQuery {
    MonthQuery {
        from: from.into(), to: to.into(), month: month.into(),
        return_month: nonempty(back).map(str::to_owned), currency: "USD".into(),
    }
}

fn put(fields: &mut Vec<(String, Value)>, key: &str, value: Value) {
    fields.push((key.into(), value));
}

fn fields(value: Value) -> Vec<(String, Value)> {
    match value {
        Value::Obj(fields) => fields,
        _ => vec![],
    }
}

fn strings(iter: impl IntoIterator<Item = impl AsRef<str>>) -> Value {
    Value::Arr(iter.into_iter().map(|s| Value::text(s.as_ref())).collect())
}

fn grid_value(grid: FlightGrid) -> Value {
    let cells = grid.cells.into_iter().map(|(key, cell)| {
        let mut fields = fields(obj([("price", Value::number(cell.price)), ("source", Value::text(cell.source))]));
        if let Some(n) = cell.transfers { put(&mut fields, "transfers", Value::number(n)); }
        if let Some(s) = cell.airline { put(&mut fields, "airline", Value::text(s)); }
        if let Some(s) = cell.url { put(&mut fields, "url", Value::text(s)); }
        (key, Value::Obj(fields))
    }).collect();
    let mut result = fields(obj([
        ("mode", Value::text(grid.axes.mode.as_str())),
        ("departDates", strings(grid.axes.depart_dates)),
        ("returnDates", strings(grid.axes.return_dates)),
        ("cells", Value::Obj(cells)),
        ("sources", strings(grid.sources)),
    ]));
    if let Some(chosen) = grid.chosen {
        put(&mut result, "chosen", obj([("depart", Value::text(chosen.depart)), ("back", Value::text(chosen.back))]));
    }
    Value::Obj(result)
}

fn second_currency(currency: Option<&str>) -> Option<&str> {
    nonempty(currency).filter(|s| *s != "USD")
}

fn second_value(code: &str, rate: Option<Value>) -> Value {
    rate.map_or(Value::Null, |rate| {
        let mut second = vec![("currency".into(), Value::text(code))];
        second.extend(fields(rate));
        Value::Obj(second)
    })
}

/// The month calendar, exact-day prices, date grid and destination searches.
pub struct FlightPricesService<'a> {
    source: &'a dyn Fn() -> Option<&'a dyn FlightPrices>,
    store: FlightPriceStore<'a>,
    rates: EcbRates<'a>,
    now: &'a dyn Fn() -> f64,
    pair_cache: TimedCache<Fare>,
    anywhere_cache: TimedCache<AnywhereCity>,
}

impl<'a> FlightPricesService<'a> {
    pub fn new(
        source: &'a dyn Fn() -> Option<&'a dyn FlightPrices>,
        store: FlightPriceStore<'a>,
        rates: EcbRates<'a>,
        now: &'a dyn Fn() -> f64,
    ) -> Self {
        Self { source, store, rates, now, pair_cache: vec![], anywhere_cache: vec![] }
    }

    pub fn has_key(&self) -> bool {
        (self.source)().is_some()
    }

    fn pairs(&mut self, source: &dyn FlightPrices, q: &MonthQuery) -> Result<Vec<Fare>, PriceError> {
        let key = format!("{}|{}|{}|{}", q.from, q.to, q.month, q.return_month.as_deref().unwrap_or(""));
        if let Some((_, (_, hit))) = self.pair_cache.iter().find(|(k, (at, _))| *k == key && (self.now)() - at < FLIGHTS_TTL_MS) {
            return Ok(hit.clone());
        }
        let found = source.pairs(q).unwrap_or_else(|| source.month(q))?;
        remember(&mut self.pair_cache, key, (self.now)(), found.clone());
        Ok(found)
    }

    pub fn exact(&mut self, from: &str, to: &str, depart: &str, back: Option<&str>) -> Result<Vec<Fare>, PriceError> {
        let source = (self.source)().ok_or(PriceError::NoKey)?;
        let mut fares = self.pairs(source, &month_query(from, to, depart, back))?;
        fares.retain(|f| f.date == depart && nonempty(back).is_none_or(|d| f.return_date.as_deref() == Some(d)));
        fares.sort_by(|a, b| cmp_number(a.price, b.price));
        Ok(fares)
    }

    pub fn anywhere(&mut self, from: &str, month: Option<&str>, currency2: Option<&str>) -> Result<Value, PriceError> {
        let source = (self.source)().ok_or(PriceError::NoKey)?;
        if !source.supports_anywhere() { return Err(PriceError::Unsupported); }
        let key = format!("{from}|{}", month.unwrap_or(""));
        let hit = self.anywhere_cache.iter().find(|(k, _)| *k == key).map(|(_, hit)| hit.clone());
        let month = nonempty(month);
        let (at, cities, stale) = match hit {
            Some((at, cities)) if (self.now)() - at < FLIGHTS_TTL_MS => (at, cities, false),
            hit => match source.anywhere(from, month, "USD") {
                Ok(cities) => {
                    let at = (self.now)();
                    remember(&mut self.anywhere_cache, key, at, cities.clone());
                    (at, cities, false)
                }
                Err(e) => match hit {
                    Some((at, cities)) if e.wait().is_some() => (at, cities, true),
                    _ => return Err(e),
                },
            },
        };
        let mut result = fields(obj([("anywhere", Value::Bool(true)), ("from", Value::text(from))]));
        if let Some(month) = month { put(&mut result, "month", Value::text(month)); }
        put(&mut result, "currency", Value::text("USD"));
        if let Some(code) = second_currency(currency2) {
            put(&mut result, "second", second_value(code, self.rates.usd_to(code).ok().flatten()));
        }
        put(&mut result, "cities", Value::Arr(cities.iter().map(AnywhereCity::to_value).collect()));
        put(&mut result, "fetchedAt", Value::number(at));
        put(&mut result, "stale", Value::Bool(stale));
        put(&mut result, "source", Value::text(SOURCE));
        Ok(Value::Obj(result))
    }

    fn grid_parts(&mut self, q: &GridQuery<'_>, mut entries: Vec<GridEntry>) -> Result<(FlightGrid, Vec<String>), PriceError> {
        let source = (self.source)().ok_or(PriceError::NoKey)?;
        let today = crate::local_time::iso((self.now)())[..10].to_owned();
        let (input, chosen) = match q.dates {
            GridDates::Around { depart, back, spread } => (
                GridAxesInput::Around { depart: depart.into(), back: back.into(), spread: spread.unwrap_or(3.0), today },
                Some(Chosen { depart: depart.into(), back: back.into() }),
            ),
            GridDates::Months { month, return_month } => (
                GridAxesInput::Month { month: month.into(), return_month: return_month.into(), today }, None,
            ),
        };
        let mut axes = grid_axes(&input).ok_or_else(|| PriceError::Other("Invalid time value".into()))?;
        axes.depart_dates.retain(|d| may_leave(d, q.limits));
        let first = axes.depart_dates.first();
        axes.return_dates.retain(|d| may_return(Some(d), q.limits) && (q.limits.is_none() || first.is_some_and(|f| d > f)));
        let returns = months_of(&axes.return_dates);
        let mut errors = vec![];
        let mut first_error = None;
        let mut some_succeeded = false;
        for depart in months_of(&axes.depart_dates) {
            for back in returns.iter().filter(|back| **back >= depart) {
                match self.pairs(source, &month_query(q.from, q.to, &depart, Some(back))) {
                    Ok(fares) => {
                        some_succeeded = true;
                        entries.extend(fares.into_iter().filter_map(|f| {
                            let back = f.return_date.filter(|d| !d.is_empty())?;
                            let cell = GridCell { price: f.price, source: "travelpayouts".into(), transfers: Some(f.transfers),
                                airline: Some(f.airline), url: f.url.filter(|s| !s.is_empty()) };
                            Some(GridEntry { depart: f.date, back, cell })
                        }));
                    }
                    Err(e) => {
                        let message = e.shown("Travelpayouts: the grid prices failed.");
                        if !errors.contains(&message) { errors.push(message); }
                        first_error.get_or_insert(e);
                    }
                }
            }
        }
        if let Some(e) = first_error.filter(|_| !some_succeeded) { return Err(e); }
        Ok((build_grid(&axes, &entries, chosen), errors))
    }

    pub fn grid(&mut self, q: &GridQuery<'_>, extra: Vec<GridEntry>) -> Result<Value, PriceError> {
        let (grid, errors) = self.grid_parts(q, extra)?;
        let second = second_currency(q.currency2).map(|code| second_value(code, self.rates.usd_to(code).ok().flatten()));
        let mut result = fields(obj([
            ("grid", grid_value(grid)), ("errors", strings(errors)), ("fetchedAt", Value::number((self.now)())),
        ]));
        if let Some(second) = second { put(&mut result, "second", second); }
        Ok(Value::Obj(result))
    }

    pub fn search(&mut self, q: &FlightPricesQuery) -> Result<Value, PriceError> {
        let source = (self.source)().ok_or(PriceError::NoKey)?;
        let back = nonempty(q.return_month.as_deref());
        let next = next_month(&q.month);
        let mut jobs = vec![(month_query(&q.from, &q.to, &q.month, None), format!("{}→{}", q.from, q.to))];
        if let Some(back) = back {
            jobs.push((month_query(&q.from, &q.to, &q.month, Some(back)), format!("{}⇄{}", q.from, q.to)));
            jobs.push((month_query(&q.to, &q.from, back, None), format!("{}→{}", q.to, q.from)));
        }
        for hub in &q.hubs {
            jobs.extend([
                (month_query(&q.from, hub, &q.month, None), format!("{}→{hub}", q.from)),
                (month_query(hub, &q.to, &q.month, None), format!("{hub}→{}", q.to)),
                (month_query(hub, &q.to, &next, None), format!("{hub}→{} ({next})", q.to)),
            ]);
        }
        let mut settled = jobs.into_iter().map(|(job, label)| (self.store.month(source, &job), label)).collect::<Vec<_>>().into_iter();
        let second = second_currency(q.currency2.as_deref())
            .map(|code| self.rates.usd_to(code).map(|rate| second_value(code, rate))).transpose()?;
        let first = settled.next().expect("main month").0?;
        let mut fetched_at = first.fetched_at;
        let mut stale = first.stale;
        let mut errors = vec![];
        let limits = q.limits.as_ref();
        let leaves = |f: &Fare| may_leave(&f.date, limits);
        let returns = |f: &Fare| may_return(Some(&f.date), limits);
        let out: Vec<_> = first.fares.into_iter().filter(leaves).collect();
        let mut take = || {
            let (result, label) = settled.next().expect("scheduled month");
            match result {
                Ok(v) => {
                    fetched_at = if v.fetched_at.is_nan() { f64::NAN } else if fetched_at.is_nan() { fetched_at } else { fetched_at.min(v.fetched_at) };
                    stale |= v.stale;
                    v.fares
                }
                Err(e) => {
                    errors.push(format!("{label}: {}", e.shown("failed")));
                    vec![]
                }
            }
        };
        let (round_trips, home) = if back.is_some() {
            let round = take().into_iter().filter(leaves).filter(|f| may_return(f.return_date.as_deref(), limits)).collect();
            let home = take().into_iter().filter(returns).filter(|f| {
                limits.and_then(|l| nonempty(l.earliest.as_deref())).is_none_or(|d| !date_cmp(&f.date, d).is_lt())
            }).collect();
            (round, home)
        } else {
            (vec![], vec![])
        };
        let hubs: Vec<_> = q.hubs.iter().map(|hub| HubFares {
            hub: hub.to_uppercase(),
            first: take().into_iter().filter(leaves).collect(),
            second: take().into_iter().chain(take()).filter(returns).collect(),
        }).collect();
        let mut grid = None;
        if let Some(back) = back.filter(|_| source.supports_pairs()) {
            let dates = match (nonempty(q.depart.as_deref()), nonempty(q.back.as_deref())) {
                (Some(depart), Some(back)) => GridDates::Around { depart, back, spread: q.spread_days.filter(|n| *n != 0.0 && !n.is_nan()) },
                _ => GridDates::Months { month: &q.month, return_month: back },
            };
            match self.grid_parts(&GridQuery { from: &q.from, to: &q.to, currency2: None, limits, dates }, vec![]) {
                Ok((found, warnings)) => {
                    grid = Some(found);
                    errors.extend(warnings);
                }
                Err(e) => errors.push(e.shown("The date grid failed.")),
            }
        }
        let split = |day| split_options(q, day, &out, &round_trips, &home, &hubs);
        let mut options = split(None);
        if let Some(depart) = nonempty(q.depart.as_deref()) {
            let seen: Vec<_> = options.iter().map(FlightOption::legs).map(|legs| legs.write()).collect();
            options.extend(split(Some(depart)).into_iter().filter(|o| !seen.contains(&o.legs().write())));
            options.sort_by(|a, b| cmp_number(a.total, b.total));
        }
        let out_days = calendar(&out);
        let (asked, mut nearest) = asked_days(q, &options, &out_days, grid.as_ref());
        let target = q.depart.as_deref().or_else(|| limits.and_then(|l| l.earliest.as_deref().or(l.latest.as_deref())));
        if let Some((l, target)) = limits.zip(nonempty(target)).filter(|_| out_days.is_empty() && nearest.is_none()) {
            let mut month = next.as_str();
            if let Some(earliest) = nonempty(l.earliest.as_deref()).map(month_part).filter(|d| date_cmp(month, d).is_lt()) { month = earliest; }
            if let Some(latest) = nonempty(l.latest.as_deref()).map(month_part).filter(|d| date_cmp(d, &q.month).is_lt()) { month = latest; }
            let upper = DateLimits { earliest: None, latest: l.latest.clone(), latest_return: l.latest_return.clone() };
            if may_leave(&format!("{month}-01"), Some(&upper)) {
                match self.store.month(source, &month_query(&q.from, &q.to, month, None)) {
                    Ok(v) => {
                        let allowed: Vec<_> = v.fares.into_iter().filter(leaves).collect();
                        let other = calendar(&allowed);
                        if !other.is_empty() { nearest = Some(closest(day_prices(&other), target, None)); }
                    }
                    Err(e) => errors.push(e.shown(&format!("{month}: failed"))),
                }
            }
        }
        let mut result = fields(obj([("from", Value::text(&q.from)), ("to", Value::text(&q.to)), ("month", Value::text(&q.month))]));
        if let Some(back) = back { put(&mut result, "returnMonth", Value::text(back)); }
        put(&mut result, "currency", Value::text("USD"));
        if let Some(second) = second { put(&mut result, "second", second); }
        let mut days = vec![];
        put(&mut days, "out", calendar_value(&out_days));
        if back.is_some() {
            put(&mut days, "back", calendar_value(&calendar(&home)));
            put(&mut days, "roundTrip", calendar_value(&calendar(&round_trips)));
        }
        put(&mut result, "calendar", Value::Obj(days));
        put(&mut result, "options", Value::Arr(options.iter().map(FlightOption::to_value).collect()));
        if let Some(l) = limits { put(&mut result, "limits", l.to_value()); }
        if let Some(asked) = asked { put(&mut result, "asked", asked); }
        if let Some(nearest) = nearest { put(&mut result, "nearest", Value::Arr(nearest.iter().map(PricedDay::to_value).collect())); }
        put(&mut result, "hubs", strings(&q.hubs));
        if let Some(grid) = grid { put(&mut result, "grid", grid_value(grid)); }
        put(&mut result, "fetchedAt", Value::number(fetched_at));
        put(&mut result, "stale", Value::Bool(stale));
        put(&mut result, "errors", strings(errors));
        put(&mut result, "source", Value::text(SOURCE));
        Ok(Value::Obj(result))
    }
}

impl DateLimits {
    fn to_value(&self) -> Value {
        let mut result = vec![];
        for (key, value) in [("earliest", &self.earliest), ("latest", &self.latest), ("latestReturn", &self.latest_return)] {
            if let Some(s) = value { put(&mut result, key, Value::text(s)); }
        }
        Value::Obj(result)
    }
}

fn month_part(date: &str) -> &str {
    let end = date.char_indices().nth(7).map_or(date.len(), |(i, _)| i);
    &date[..end]
}

struct Utc;

impl crate::local_time::Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 { 0.0 }
}

const DAY_MS: f64 = 86_400_000.0;

fn timestamp(text: &str) -> f64 {
    crate::local_time::parse_date(text, &Utc).unwrap_or(f64::NAN)
}

fn day_diff(a: &str, b: &str) -> f64 {
    (timestamp(&format!("{b}T00:00:00Z")) - timestamp(&format!("{a}T00:00:00Z"))) / DAY_MS
}

fn direct(f: &Fare) -> bool {
    f.transfers == 0.0 && f.return_transfers.unwrap_or(0.0) == 0.0
}

struct CalendarDay<'a> {
    cheapest: &'a Fare,
    direct: Option<f64>,
}

fn calendar(fares: &[Fare]) -> Vec<CalendarDay<'_>> {
    let mut days = std::collections::BTreeMap::new();
    for f in fares {
        let price = direct(f).then_some(f.price);
        let day = days.entry(&f.date).or_insert(CalendarDay { cheapest: f, direct: price });
        if f.price < day.cheapest.price { day.cheapest = f; }
        if let Some(price) = price.filter(|price| day.direct.is_none_or(|current| *price < current)) { day.direct = Some(price); }
    }
    days.into_values().collect()
}

fn calendar_value(days: &[CalendarDay<'_>]) -> Value {
    Value::Arr(days.iter().map(|day| {
        let f = day.cheapest;
        obj([("date", Value::text(&f.date)), ("price", Value::number(f.price)), ("direct", day.direct.map_or(Value::Null, Value::number)),
            ("airline", Value::text(&f.airline)), ("transfers", Value::number(f.transfers))])
    }).collect())
}

fn leg(f: &Fare) -> Value {
    let mut result = fields(obj([("from", Value::text(&f.origin)), ("to", Value::text(&f.destination)), ("date", Value::text(&f.date)), ("departAt", Value::text(&f.depart_at))]));
    if let Some(date) = nonempty(f.return_date.as_deref()) { put(&mut result, "returnDate", Value::text(date)); }
    result.extend(fields(obj([("price", Value::number(f.price)), ("airline", Value::text(&f.airline)),
        ("flightNumber", Value::text(&f.flight_number)), ("transfers", Value::number(f.transfers))])));
    if let Some(n) = f.return_transfers { put(&mut result, "returnTransfers", Value::number(n)); }
    if let Some(url) = nonempty(f.url.as_deref()) { put(&mut result, "url", Value::text(url)); }
    Value::Obj(result)
}

struct HubFares {
    hub: String,
    first: Vec<Fare>,
    second: Vec<Fare>,
}

struct Connection<'a> {
    hub: &'a str,
    hours: f64,
    days: f64,
}

struct FlightOption<'a> {
    kind: &'static str,
    tickets: Vec<&'a Fare>,
    total: f64,
    connection: Option<Connection<'a>>,
}

fn round(n: f64) -> f64 {
    let floor = n.floor();
    if n - floor >= 0.5 { floor + 1.0 } else { floor }
}

impl<'a> FlightOption<'a> {
    fn new(kind: &'static str, tickets: Vec<&'a Fare>, connection: Option<Connection<'a>>) -> Self {
        let total = round(tickets.iter().map(|f| f.price).sum::<f64>() * 100.0) / 100.0;
        Self { kind, tickets, total, connection }
    }

    fn legs(&self) -> Value {
        Value::Arr(self.tickets.iter().map(|f| leg(f)).collect())
    }

    fn to_value(&self) -> Value {
        let mut result = fields(obj([
            ("kind", Value::text(self.kind)), ("total", Value::number(self.total)),
            ("direct", Value::Bool(self.tickets.iter().all(|f| direct(f)))), ("legs", self.legs()),
            ("warnings", strings(self.connection.as_ref().into_iter().flat_map(|_| ["self-transfer", "check-visa", "recheck-bags", "min-connection"]))),
        ]));
        if let Some(c) = &self.connection {
            put(&mut result, "hub", Value::text(c.hub));
            put(&mut result, "gapHours", Value::number(c.hours));
            put(&mut result, "gapDays", Value::number(c.days));
        }
        Value::Obj(result)
    }
}

fn split_options<'a>(q: &FlightPricesQuery, day: Option<&str>, out: &'a [Fare], round_trips: &'a [Fare], home: &'a [Fare], hubs: &'a [HubFares]) -> Vec<FlightOption<'a>> {
    let return_trip = nonempty(q.return_month.as_deref()).is_some();
    let on_day = |f: &&Fare| day.is_none_or(|d| f.date == d);
    let mut returning: Vec<_> = home.iter().map(|f| (timestamp(&f.depart_at), f)).collect();
    returning.sort_by(|a, b| cmp_number(a.0, b.0));
    let mut cheapest = Vec::with_capacity(returning.len());
    for (_, fare) in returning.iter().rev() {
        cheapest.push(cheapest.last().copied().filter(|f: &&Fare| f.price <= fare.price).unwrap_or(fare));
    }
    let home_after = |day: &str| {
        let after = timestamp(&format!("{day}T00:00:00Z")) + DAY_MS;
        let index = returning.partition_point(|(at, _)| *at < after);
        returning.len().checked_sub(index + 1).map(|i| cheapest[i])
    };
    let mut all = vec![];
    if return_trip {
        for f in round_trips.iter().filter(on_day).filter(|f| nonempty(f.return_date.as_deref()).is_some()) {
            all.push(FlightOption::new("round-trip", vec![f], None));
        }
        for f in out.iter().filter(on_day) {
            if let Some(back) = home_after(&f.date).filter(|b| day_diff(&f.date, &b.date) >= 1.0) {
                all.push(FlightOption::new("one-ways", vec![f, back], None));
            }
        }
    } else {
        for f in out.iter().filter(on_day) {
            all.push(FlightOption::new(if direct(f) { "direct" } else { "connection" }, vec![f], None));
        }
    }
    let (from, to) = (q.from.to_uppercase(), q.to.to_uppercase());
    for h in hubs.iter().filter(|h| h.hub != from && h.hub != to) {
        for a in h.first.iter().filter(on_day) {
            let lands = timestamp(&a.depart_at) + a.minutes.unwrap_or(0.0) * 60_000.0;
            for b in &h.second {
                let days = day_diff(&a.date, &b.date);
                if !days.is_nan() && !(0.0..=3.0).contains(&days) { continue; }
                let hours = round((timestamp(&b.depart_at) - lands) / 3_600_000.0 * 10.0) / 10.0;
                if hours.is_nan() || hours < 3.0 { continue; }
                let mut tickets = vec![a, b];
                if return_trip {
                    let Some(back) = home_after(&b.date) else { continue };
                    tickets.push(back);
                }
                all.push(FlightOption::new("self-transfer", tickets, Some(Connection { hub: &h.hub, hours, days })));
            }
        }
    }
    all.sort_by(|a, b| cmp_number(a.total, b.total).then_with(|| a.tickets.len().cmp(&b.tickets.len()))
        .then_with(|| a.tickets[0].depart_at.cmp(&b.tickets[0].depart_at)));
    let extra = all.split_off(all.len().min(20));
    for o in extra {
        if !all.iter().any(|kept| kept.kind == o.kind) { all.push(o); }
    }
    all
}

struct PricedDay {
    date: String,
    back: Option<String>,
    price: f64,
}

impl PricedDay {
    fn to_value(&self) -> Value {
        let mut result = vec![("date".into(), Value::text(&self.date))];
        if let Some(back) = &self.back { put(&mut result, "back", Value::text(back)); }
        put(&mut result, "price", Value::number(self.price));
        Value::Obj(result)
    }
}

fn day_prices(days: &[CalendarDay<'_>]) -> Vec<PricedDay> {
    days.iter().map(|d| PricedDay { date: d.cheapest.date.clone(), back: None, price: d.cheapest.price }).collect()
}

fn closest(mut days: Vec<PricedDay>, target: &str, back: Option<&str>) -> Vec<PricedDay> {
    let distance = |d: &PricedDay| day_diff(target, &d.date).abs()
        + nonempty(back).zip(nonempty(d.back.as_deref())).map_or(0.0, |(a, b)| day_diff(a, b).abs());
    days.sort_by(|a, b| cmp_number(distance(a), distance(b)).then_with(|| cmp_number(a.price, b.price)));
    days.truncate(3);
    days.sort_by(|a, b| a.date.cmp(&b.date));
    days
}

fn asked_days(q: &FlightPricesQuery, options: &[FlightOption<'_>], out: &[CalendarDay<'_>], grid: Option<&FlightGrid>) -> (Option<Value>, Option<Vec<PricedDay>>) {
    let Some(depart) = nonempty(q.depart.as_deref()) else { return (None, None) };
    let back = q.back.as_deref();
    let mut pairs = if nonempty(back).is_some() {
        grid.into_iter().flat_map(|g| &g.cells).filter_map(|(key, cell)| {
            let (date, back) = key.split_once('|')?;
            Some(PricedDay { date: date.into(), back: Some(back.into()), price: cell.price })
        }).chain(options.iter().filter_map(|o| {
            let first = o.tickets[0];
            let last = o.tickets.last().expect("option has tickets");
            let home = first.return_date.as_deref().or((last.origin == q.to).then_some(last.date.as_str()))?;
            Some(PricedDay { date: first.date.clone(), back: Some(home.into()), price: o.total })
        })).collect()
    } else if nonempty(q.return_month.as_deref()).is_some() {
        options.iter().map(|o| PricedDay { date: o.tickets[0].date.clone(), back: None, price: o.total }).collect()
    } else {
        day_prices(out)
    };
    let mut asked = vec![("depart".into(), Value::text(depart))];
    if let Some(back) = nonempty(back) { put(&mut asked, "back", Value::text(back)); }
    let exact = pairs.iter().filter(|p| p.date == depart && p.back.as_deref() == back).min_by(|a, b| cmp_number(a.price, b.price));
    let nearest = if let Some(p) = exact {
        put(&mut asked, "price", Value::number(p.price));
        None
    } else if !pairs.is_empty() {
        Some(closest(std::mem::take(&mut pairs), depart, back))
    } else {
        None
    };
    (Some(Value::Obj(asked)), nearest)
}
