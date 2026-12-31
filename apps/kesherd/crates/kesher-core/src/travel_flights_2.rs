//! Month price caching, ECB conversion and flight-price service.

use crate::travel_flights::{
    AnywhereCity, FLIGHTS_TIMEOUT_MS, FLIGHTS_TTL_MS, Fare, FlightsError, MonthQuery,
    RateLimitedError,
};
use crate::local_time::{self, Zone};
use crate::travel_rank::{build_grid, grid_axes, months_of, Chosen, FlightGrid, GridAxesInput, GridCell, GridEntry};
use grep_matcher::{Captures, Matcher};
use kesher_base::{js, json::Value};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

pub const FLIGHTS_CACHE_MAX: usize = 100;
pub const ECB_URL: &str = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
pub const ECB_TTL_MS: f64 = 24.0 * 3_600_000.0;
pub const ECB_STALE_MAX_MS: f64 = 7.0 * ECB_TTL_MS;

#[derive(Debug, Default, Clone)]
pub struct DateLimits {
    pub earliest: Option<String>,
    pub latest: Option<String>,
    pub latest_return: Option<String>,
}

fn present(value: Option<&str>) -> Option<&str> {
    value.filter(|s| !s.is_empty())
}

pub fn may_leave(date: &str, limits: Option<&DateLimits>) -> bool {
    limits.is_none_or(|l| {
        present(l.earliest.as_deref()).is_none_or(|d| date >= d)
            && present(l.latest.as_deref()).is_none_or(|d| date <= d)
            && present(l.latest_return.as_deref()).is_none_or(|d| date <= d)
    })
}

pub fn may_return(date: Option<&str>, limits: Option<&DateLimits>) -> bool {
    present(limits.and_then(|l| l.latest_return.as_deref()))
        .is_none_or(|limit| present(date).is_some_and(|d| d <= limit))
}

pub fn next_month(month: &str) -> String {
    let mut parts = month.split('-').map(str::trim).map(|s| {
        if s.is_empty() {
            0.0
        } else {
            s.parse::<f64>().unwrap_or(f64::NAN)
        }
    });
    let year = parts.next().unwrap_or(f64::NAN);
    let month = parts.next().unwrap_or(f64::NAN);
    if month == 12.0 {
        format!("{}-01", year + 1.0)
    } else {
        format!("{year}-{:0>2}", (month + 1.0).to_string())
    }
}

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn put(obj: &mut Value, key: &str, value: Value) {
    let Value::Obj(fields) = obj else { unreachable!("object") };
    set(fields, key, value);
}

fn set<T>(fields: &mut Vec<(String, T)>, key: &str, value: T) {
    if let Some((_, old)) = fields.iter_mut().find(|(k, _)| k == key) {
        *old = value;
    } else {
        fields.push((key.into(), value));
    }
}

fn string(value: &Value, key: &str) -> Option<String> {
    value.get(key)?.as_str().map(str::to_owned)
}

fn strings(values: &[String]) -> Value {
    Value::Arr(values.iter().map(Value::text).collect())
}

fn compare(a: f64, b: f64) -> Ordering {
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}

/// Errors propagated by the store and service, including JSON parse errors and
/// non-TravelError failures from a source.
#[derive(Debug, Clone, PartialEq)]
pub enum PriceError {
    Source(FlightsError),
    Travel(&'static str, &'static str),
    Other(String),
}

impl PriceError {
    pub fn code(&self) -> Option<&'static str> {
        match self {
            Self::Source(err) => Some(err.code()),
            Self::Travel(code, _) => Some(code),
            Self::Other(_) => None,
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::Source(err) => err.message(),
            Self::Travel(_, message) => (*message).into(),
            Self::Other(message) => message.clone(),
        }
    }

    fn safe_message(&self, fallback: &str) -> String {
        self.code().map_or_else(|| fallback.into(), |_| self.message())
    }
}

impl From<FlightsError> for PriceError {
    fn from(error: FlightsError) -> Self {
        Self::Source(error)
    }
}

/// A fakeable price source. Optional capabilities mirror the TypeScript source.
pub trait FlightPrices: Sync {
    fn month(&self, q: &MonthQuery) -> Result<Vec<Fare>, PriceError>;

    fn pairs(&self, _q: &MonthQuery) -> Option<Result<Vec<Fare>, PriceError>> {
        None
    }

    fn has_pairs(&self) -> bool {
        false
    }

    fn anywhere(
        &self,
        _from: &str,
        _month: Option<&str>,
        _currency: &str,
    ) -> Option<Result<Vec<AnywhereCity>, PriceError>> {
        None
    }

    fn has_anywhere(&self) -> bool {
        false
    }
}

/// The cache file selected by the caller. Writes are atomic with the specified mode.
pub trait CacheFile: Sync {
    fn read(&self) -> Option<String>;
    fn write(&self, json: &str, mode: u32);
}

#[derive(Debug, Clone)]
pub struct MonthPrices {
    pub fares: Vec<Fare>,
    pub fetched_at: f64,
    pub stale: bool,
}

impl MonthPrices {
    pub fn to_value(&self) -> Value {
        object([
            ("fares", Value::Arr(self.fares.iter().map(Fare::to_value).collect())),
            ("fetchedAt", Value::number(self.fetched_at)),
            ("stale", Value::Bool(self.stale)),
        ])
    }
}

#[derive(Clone)]
struct MonthEntry {
    at: f64,
    fares: Vec<Fare>,
}

impl MonthEntry {
    fn prices(&self, stale: bool) -> MonthPrices {
        MonthPrices { fares: self.fares.clone(), fetched_at: self.at, stale }
    }
}

type MonthFlight = Arc<OnceLock<Result<MonthPrices, PriceError>>>;

#[derive(Default)]
struct StoreState {
    entries: Option<Vec<(String, MonthEntry)>>,
    cooldown_until: f64,
    inflight: HashMap<String, MonthFlight>,
}

/// Hourly cache by route, month pair and currency, with a source-wide 429 cooldown.
pub struct FlightPriceStore<'a> {
    file: Option<&'a dyn CacheFile>,
    now: &'a (dyn Fn() -> f64 + Sync),
    state: Mutex<StoreState>,
}

impl<'a> FlightPriceStore<'a> {
    pub fn new(file: Option<&'a dyn CacheFile>, now: &'a (dyn Fn() -> f64 + Sync)) -> Self {
        Self { file, now, state: Mutex::default() }
    }

    pub fn key(q: &MonthQuery) -> String {
        format!(
            "{}|{}|{}|{}|{}",
            q.from,
            q.to,
            q.month,
            q.return_month.as_deref().unwrap_or("-"),
            q.currency
        )
        .to_uppercase()
    }

    pub fn cooldown_left(&self) -> f64 {
        (self.state.lock().unwrap().cooldown_until - (self.now)()).max(0.0)
    }

    fn load(&self) -> Result<Vec<(String, MonthEntry)>, PriceError> {
        let Some(raw) = self.file.and_then(CacheFile::read) else { return Ok(Vec::new()) };
        let json = Value::parse(&raw).ok_or_else(|| PriceError::Other("Invalid flight cache JSON".into()))?;
        let mut entries = Vec::new();
        if let (Some(1.0), Some(Value::Obj(fields))) =
            (json.get("v").and_then(Value::as_f64), json.get("entries"))
        {
            for (key, value) in fields {
                if let (Some(at), Some(Value::Arr(fares))) =
                    (value.get("at").and_then(Value::as_f64), value.get("fares"))
                {
                    entries.push((key.clone(), MonthEntry {
                        at, fares: fares.iter().map(Fare::from_value).collect(),
                    }));
                }
            }
        }
        Ok(entries)
    }

    fn save(&self, entries: &mut Vec<(String, MonthEntry)>) {
        if entries.len() > FLIGHTS_CACHE_MAX {
            let mut indices: Vec<_> = (0..entries.len()).collect();
            indices.sort_by(|&a, &b| compare(entries[a].1.at, entries[b].1.at));
            let mut remove = indices[..entries.len() - FLIGHTS_CACHE_MAX].to_vec();
            remove.sort_unstable();
            for index in remove.into_iter().rev() {
                entries.remove(index);
            }
        }
        if let Some(file) = self.file {
            let fields = entries.iter().map(|(key, entry)| {
                (key.clone(), object([
                    ("at", Value::number(entry.at)),
                    ("fares", Value::Arr(entry.fares.iter().map(Fare::to_value).collect())),
                ]))
            }).collect();
            file.write(&object([("v", Value::number(1.0)), ("entries", Value::Obj(fields))]).write(), 0o600);
        }
    }

    pub fn month(&self, source: &dyn FlightPrices, q: &MonthQuery) -> Result<MonthPrices, PriceError> {
        let key = Self::key(q);
        let (hit, flight) = {
            let mut state = self.state.lock().unwrap();
            if state.entries.is_none() {
                state.entries = Some(self.load()?);
            }
            let hit = state.entries.as_ref().unwrap().iter().find(|(k, _)| *k == key).map(|(_, entry)| entry.clone());
            if let Some(entry) = hit.as_ref().filter(|entry| (self.now)() - entry.at < FLIGHTS_TTL_MS) {
                return Ok(entry.prices(false));
            }
            let left = state.cooldown_until - (self.now)();
            if left > 0.0 {
                return hit.map(|entry| entry.prices(true))
                    .ok_or_else(|| FlightsError::RateLimited(RateLimitedError { retry_after_ms: left }).into());
            }
            let flight = state.inflight.entry(key.clone()).or_default().clone();
            (hit, flight)
        };
        let result = flight.get_or_init(|| {
            let fetched = source.month(q);
            let mut state = self.state.lock().unwrap();
            match fetched {
                Ok(fares) => {
                    let entry = MonthEntry { at: (self.now)(), fares };
                    let entries = state.entries.as_mut().unwrap();
                    set(entries, &key, entry.clone());
                    self.save(entries);
                    Ok(entry.prices(false))
                }
                Err(err) => {
                    if let PriceError::Source(FlightsError::RateLimited(limit)) = &err {
                        state.cooldown_until = (self.now)() + limit.retry_after_ms;
                        if let Some(entry) = hit {
                            return Ok(entry.prices(true));
                        }
                    }
                    Err(err)
                }
            }
        }).clone();
        let mut state = self.state.lock().unwrap();
        if state.inflight.get(&key).is_some_and(|other| Arc::ptr_eq(other, &flight)) {
            state.inflight.remove(&key);
        }
        result
    }
}

/// An insertion-ordered ECB reference table.
#[derive(Debug, Clone)]
pub struct EcbTable {
    pub date: String,
    pub fetched_at: f64,
    pub rates: Value,
}

impl EcbTable {
    pub fn to_value(&self) -> Value {
        object([
            ("date", Value::text(&self.date)),
            ("fetchedAt", Value::number(self.fetched_at)),
            ("rates", self.rates.clone()),
        ])
    }
}

pub fn parse_ecb(xml: &str, now: f64) -> Option<EcbTable> {
    let rate = js::pattern(r#"currency=['"]([A-Z]{3})['"]{S}+rate=['"]([0-9.]+)['"]"#, false);
    let mut captures = rate.new_captures().ok()?;
    let mut rates = vec![("EUR".into(), Value::number(1.0))];
    rate.captures_iter(xml.as_bytes(), &mut captures, |groups| {
        let key = groups.get(1).unwrap();
        let number = groups.get(2).unwrap();
        if let Some(value) = xml[number.start()..number.end()].parse::<f64>().ok().filter(|v| *v > 0.0) {
            set(&mut rates, &xml[key.start()..key.end()], Value::number(value));
        }
        true
    }).ok()?;
    let date = js::pattern(r#"time=['"]([0-9]{4}-[0-9]{2}-[0-9]{2})['"]"#, false);
    let mut captures = date.new_captures().ok()?;
    if rates.len() <= 1 || !date.captures(xml.as_bytes(), &mut captures).ok()? {
        return None;
    }
    let at = captures.get(1)?;
    Some(EcbTable { date: xml[at.start()..at.end()].into(), fetched_at: now, rates: Value::Obj(rates) })
}

/// Fetches the XML. The adapter treats network, body and non-2xx failures as missing.
pub trait EcbHttp: Sync {
    fn get_xml(&self, url: &str, headers: &[(&str, &str)], timeout_ms: f64) -> Option<String>;
}

#[derive(Debug, Clone)]
pub struct Rate {
    pub rate: f64,
    pub date: String,
    pub stale: bool,
}

impl Rate {
    pub fn to_value(&self) -> Value {
        object([
            ("rate", Value::number(self.rate)),
            ("date", Value::text(&self.date)),
            ("stale", Value::Bool(self.stale)),
        ])
    }
}

type EcbFlight = Arc<OnceLock<Option<EcbTable>>>;

#[derive(Default)]
struct RatesState {
    loaded: bool,
    table: Option<EcbTable>,
    inflight: Option<EcbFlight>,
}

/// The cached ECB rates, with a stale fallback when a refresh fails.
pub struct EcbRates<'a> {
    http: &'a dyn EcbHttp,
    file: Option<&'a dyn CacheFile>,
    now: &'a (dyn Fn() -> f64 + Sync),
    state: Mutex<RatesState>,
}

impl<'a> EcbRates<'a> {
    pub fn new(
        http: &'a dyn EcbHttp,
        file: Option<&'a dyn CacheFile>,
        now: &'a (dyn Fn() -> f64 + Sync),
    ) -> Self {
        Self { http, file, now, state: Mutex::default() }
    }

    fn load(raw: &str) -> Result<Option<EcbTable>, PriceError> {
        let json = Value::parse(raw).ok_or_else(|| PriceError::Other("Invalid ECB cache JSON".into()))?;
        Ok(match (
            string(&json, "date"),
            json.get("fetchedAt").and_then(Value::as_f64),
            json.get("rates"),
        ) {
            (Some(date), Some(fetched_at), Some(rates))
                if !matches!(rates, Value::Null | Value::Bool(false)) =>
            {
                Some(EcbTable { date, fetched_at, rates: rates.clone() })
            }
            _ => None,
        })
    }

    fn current(&self) -> Result<Option<(EcbTable, bool)>, PriceError> {
        let flight = {
            let mut state = self.state.lock().unwrap();
            if !state.loaded {
                state.loaded = true;
                if let Some(raw) = self.file.and_then(CacheFile::read) {
                    state.table = Self::load(&raw)?;
                }
            }
            if let Some(table) = state.table.as_ref().filter(|t| (self.now)() - t.fetched_at < ECB_TTL_MS) {
                return Ok(Some((table.clone(), false)));
            }
            state.inflight.get_or_insert_with(Arc::default).clone()
        };
        let fresh = flight.get_or_init(|| {
            let xml = self.http.get_xml(ECB_URL, &[("Accept", "application/xml")], FLIGHTS_TIMEOUT_MS)?;
            let table = parse_ecb(&xml, (self.now)())?;
            self.state.lock().unwrap().table = Some(table.clone());
            if let Some(file) = self.file {
                file.write(&table.to_value().write(), 0o600);
            }
            Some(table)
        });
        let mut state = self.state.lock().unwrap();
        if state.inflight.as_ref().is_some_and(|other| Arc::ptr_eq(other, &flight)) {
            state.inflight = None;
        }
        Ok(fresh.clone().map(|table| (table, false)).or_else(|| {
            state.table.as_ref().filter(|t| (self.now)() - t.fetched_at < ECB_STALE_MAX_MS)
                .cloned().map(|table| (table, true))
        }))
    }

    pub fn usd_to(&self, currency: &str) -> Result<Option<Rate>, PriceError> {
        let currency = currency.to_uppercase();
        if currency == "USD" {
            return Ok(Some(Rate { rate: 1.0, date: String::new(), stale: false }));
        }
        Ok(self.current()?.and_then(|(table, stale)| {
            let get = |key| table.rates.get(key)?.as_f64().filter(|value| *value != 0.0 && !value.is_nan());
            Some(Rate { rate: get(&currency)? / get("USD")?, date: table.date, stale })
        }))
    }
}

const SOURCE: &str = "Travelpayouts (Aviasales data: prices people found in the last 48 h; the airline's site has the real price)";
const NO_KEY: PriceError = PriceError::Travel("no-key", "No Travelpayouts token is set.");
const UNSUPPORTED: PriceError = PriceError::Travel("unsupported", "This price source cannot search anywhere.");
const DAY_MS: f64 = 86_400_000.0;

fn month_query(from: &str, to: &str, month: &str, back: Option<&str>) -> MonthQuery {
    MonthQuery {
        from: from.into(), to: to.into(), month: month.into(),
        return_month: present(back).map(str::to_owned), currency: "USD".into(),
    }
}

fn pool<T: Send>(jobs: usize, run: impl Fn(usize) -> T + Sync) -> Vec<T> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let results: Vec<_> = (0..jobs).map(|_| OnceLock::new()).collect();
    std::thread::scope(|scope| {
        for _ in 0..jobs.min(3) {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some(slot) = results.get(i) else { break };
                slot.get_or_init(|| run(i));
            });
        }
    });
    results.into_iter().map(|slot| slot.into_inner().unwrap()).collect()
}

fn second(result: &mut Value, currency: &str, rate: Option<Rate>) {
    let value = rate.map_or(Value::Null, |rate| object([
        ("currency", Value::text(currency)),
        ("rate", Value::number(rate.rate)),
        ("date", Value::text(rate.date)),
        ("stale", Value::Bool(rate.stale)),
    ]));
    put(result, "second", value);
}

fn second_currency(currency: Option<&str>) -> Option<&str> {
    present(currency).filter(|&code| code != "USD")
}

fn grid_value(grid: &FlightGrid) -> Value {
    let cells = grid.cells.iter().map(|(key, cell)| {
        let mut value = object([("price", Value::number(cell.price)), ("source", Value::text(&cell.source))]);
        if let Some(transfers) = cell.transfers {
            put(&mut value, "transfers", Value::number(transfers));
        }
        if let Some(airline) = &cell.airline {
            put(&mut value, "airline", Value::text(airline));
        }
        if let Some(url) = &cell.url {
            put(&mut value, "url", Value::text(url));
        }
        (key.clone(), value)
    }).collect();
    let mut result = object([
        ("mode", Value::text(grid.axes.mode.as_str())),
        ("departDates", strings(&grid.axes.depart_dates)),
        ("returnDates", strings(&grid.axes.return_dates)),
        ("cells", Value::Obj(cells)),
        ("sources", strings(&grid.sources)),
    ]);
    if let Some(chosen) = &grid.chosen {
        put(&mut result, "chosen", object([
            ("depart", Value::text(&chosen.depart)), ("back", Value::text(&chosen.back)),
        ]));
    }
    result
}

fn distinct(items: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    items.into_iter().filter(|item| seen.insert(item.clone())).collect()
}

struct Cached<T> {
    at: f64,
    value: T,
}

impl<T> Cached<T> {
    fn fresh(&self, now: f64) -> bool {
        now - self.at < FLIGHTS_TTL_MS
    }
}

fn remember<T>(cache: &mut Vec<(String, Cached<T>)>, key: &str, at: f64, value: T) {
    if cache.len() >= 40 {
        cache.remove(0);
    }
    set(cache, key, Cached { at, value });
}

pub struct AnywhereQuery<'a> {
    pub from: &'a str,
    pub month: Option<&'a str>,
    pub currency2: Option<&'a str>,
}

pub struct ExactQuery<'a> {
    pub from: &'a str,
    pub to: &'a str,
    pub depart: &'a str,
    pub back: Option<&'a str>,
}

pub enum GridDates<'a> {
    Around { depart: &'a str, back: &'a str, spread: Option<f64> },
    Month { month: &'a str, return_month: &'a str },
}

pub struct GridQuery<'a> {
    pub from: &'a str,
    pub to: &'a str,
    pub currency2: Option<&'a str>,
    pub limits: Option<&'a DateLimits>,
    pub dates: GridDates<'a>,
}

#[derive(Default)]
pub struct FlightPricesQuery<'a> {
    pub from: &'a str,
    pub to: &'a str,
    pub month: &'a str,
    pub return_month: Option<&'a str>,
    pub currency2: Option<&'a str>,
    pub hubs: &'a [String],
    pub depart: Option<&'a str>,
    pub back: Option<&'a str>,
    pub spread_days: Option<f64>,
    /// Kept as JSON so the result echoes members in the caller's order.
    pub limits: Option<&'a Value>,
}

impl DateLimits {
    pub fn from_value(value: &Value) -> Self {
        Self {
            earliest: string(value, "earliest"),
            latest: string(value, "latest"),
            latest_return: string(value, "latestReturn"),
        }
    }
}

struct GridResult {
    grid: FlightGrid,
    errors: Vec<String>,
}

type PairCache = Mutex<Vec<(String, Cached<Vec<Fare>>)>>;

/// Search orchestration. The clock covers the source caches and grid's UTC day,
/// while the zone is used for departure times with no explicit UTC offset.
pub struct FlightPricesService<'a> {
    source: &'a dyn Fn() -> Option<&'a dyn FlightPrices>,
    store: &'a FlightPriceStore<'a>,
    rates: &'a EcbRates<'a>,
    now: &'a (dyn Fn() -> f64 + Sync),
    zone: &'a dyn Zone,
    pair_cache: PairCache,
    anywhere_cache: Vec<(String, Cached<Vec<AnywhereCity>>)>,
}

impl<'a> FlightPricesService<'a> {
    pub fn new(
        source: &'a dyn Fn() -> Option<&'a dyn FlightPrices>,
        store: &'a FlightPriceStore<'a>,
        rates: &'a EcbRates<'a>,
        now: &'a (dyn Fn() -> f64 + Sync),
        zone: &'a dyn Zone,
    ) -> Self {
        Self { source, store, rates, now, zone, pair_cache: Mutex::default(), anywhere_cache: Vec::new() }
    }

    pub fn has_key(&self) -> bool {
        (self.source)().is_some()
    }

    pub fn anywhere(&mut self, q: &AnywhereQuery<'_>) -> Result<Value, PriceError> {
        let src = (self.source)().ok_or(NO_KEY)?;
        if !src.has_anywhere() {
            return Err(UNSUPPORTED);
        }
        let key = format!("{}|{}", q.from, q.month.unwrap_or_default());
        let mut hit = self.anywhere_cache.iter().find(|(k, _)| *k == key).map(|(_, hit)| hit);
        let mut stale = false;
        if !hit.is_some_and(|entry| entry.fresh((self.now)())) {
            match src.anywhere(q.from, present(q.month), "USD").ok_or(UNSUPPORTED)? {
                Ok(cities) => {
                    remember(&mut self.anywhere_cache, &key, (self.now)(), cities);
                    hit = self.anywhere_cache.iter().find(|(k, _)| *k == key).map(|(_, hit)| hit);
                }
                Err(PriceError::Source(FlightsError::RateLimited(_))) if hit.is_some() => stale = true,
                Err(err) => return Err(err),
            }
        }
        let hit = hit.unwrap();
        let mut result = object([("anywhere", Value::Bool(true)), ("from", Value::text(q.from))]);
        if let Some(month) = present(q.month) {
            put(&mut result, "month", Value::text(month));
        }
        put(&mut result, "currency", Value::text("USD"));
        if let Some(currency) = second_currency(q.currency2) {
            second(&mut result, currency, self.rates.usd_to(currency).ok().flatten());
        }
        put(&mut result, "cities", Value::Arr(hit.value.iter().map(AnywhereCity::to_value).collect()));
        put(&mut result, "fetchedAt", Value::number(hit.at));
        put(&mut result, "stale", Value::Bool(stale));
        put(&mut result, "source", Value::text(SOURCE));
        Ok(result)
    }

    pub fn exact(&self, q: &ExactQuery<'_>) -> Result<Vec<Fare>, PriceError> {
        let src = (self.source)().ok_or(NO_KEY)?;
        let mut fares = self.pairs(src, &month_query(q.from, q.to, q.depart, q.back))?;
        fares.retain(|f| f.date == q.depart && present(q.back).is_none_or(|back| f.return_date.as_deref() == Some(back)));
        fares.sort_by(|a, b| compare(a.price, b.price));
        Ok(fares)
    }

    fn pairs(&self, source: &dyn FlightPrices, q: &MonthQuery) -> Result<Vec<Fare>, PriceError> {
        Self::fetch_pairs(&self.pair_cache, self.now, source, q)
    }

    fn fetch_pairs(
        cache: &PairCache,
        now: &dyn Fn() -> f64,
        source: &dyn FlightPrices,
        q: &MonthQuery,
    ) -> Result<Vec<Fare>, PriceError> {
        let key = format!("{}|{}|{}|{}", q.from, q.to, q.month, q.return_month.as_deref().unwrap_or_default());
        if let Some((_, hit)) = cache.lock().unwrap().iter().find(|(k, hit)| *k == key && hit.fresh(now())) {
            return Ok(hit.value.clone());
        }
        let fares = source.pairs(q).unwrap_or_else(|| source.month(q))?;
        remember(&mut cache.lock().unwrap(), &key, now(), fares.clone());
        Ok(fares)
    }

    pub fn grid(&self, q: &GridQuery<'_>, extra: &[GridEntry]) -> Result<Value, PriceError> {
        let result = self.make_grid(q, extra)?;
        let rate = second_currency(q.currency2).map(|c| (c, self.rates.usd_to(c).ok().flatten()));
        let mut value = object([
            ("grid", grid_value(&result.grid)),
            ("errors", strings(&result.errors)),
            ("fetchedAt", Value::number((self.now)())),
        ]);
        if let Some((currency, rate)) = rate {
            second(&mut value, currency, rate);
        }
        Ok(value)
    }

    fn make_grid(&self, q: &GridQuery<'_>, extra: &[GridEntry]) -> Result<GridResult, PriceError> {
        let src = (self.source)().ok_or(NO_KEY)?;
        let today = local_time::iso((self.now)())[..10].to_owned();
        let (input, chosen) = match q.dates {
            GridDates::Around { depart, back, spread } => (
                GridAxesInput::Around { depart: depart.into(), back: back.into(), spread: spread.unwrap_or(3.0), today },
                Some(Chosen { depart: depart.into(), back: back.into() }),
            ),
            GridDates::Month { month, return_month } => (
                GridAxesInput::Month { month: month.into(), return_month: return_month.into(), today },
                None,
            ),
        };
        let mut axes = grid_axes(&input).ok_or_else(|| PriceError::Other("Invalid time value".into()))?;
        axes.depart_dates.retain(|d| may_leave(d, q.limits));
        let first = axes.depart_dates.first();
        axes.return_dates.retain(|d| may_return(Some(d), q.limits) && (q.limits.is_none() || first.is_some_and(|f| d > f)));
        let returns = months_of(&axes.return_dates);
        let mut jobs = Vec::new();
        for depart in months_of(&axes.depart_dates) {
            for back in returns.iter().filter(|back| **back >= depart) {
                jobs.push(month_query(q.from, q.to, &depart, Some(back)));
            }
        }
        let cache = &self.pair_cache;
        let now = self.now;
        let settled = pool(jobs.len(), |i| Self::fetch_pairs(cache, now, src, &jobs[i]));
        if let Some(Err(first)) = settled.first().filter(|_| settled.iter().all(Result::is_err)) {
            return Err(first.clone());
        }
        let mut entries = extra.to_vec();
        let mut errors = Vec::new();
        for result in settled {
            match result {
                Err(err) => errors.push(err.safe_message("Travelpayouts: the grid prices failed.")),
                Ok(fares) => entries.extend(fares.into_iter().filter_map(|f| Some(GridEntry {
                    depart: f.date,
                    back: f.return_date.filter(|d| !d.is_empty())?,
                    cell: GridCell {
                        price: f.price, source: "travelpayouts".into(), transfers: Some(f.transfers),
                        airline: Some(f.airline), url: f.url.filter(|url| !url.is_empty()),
                    },
                }))),
            }
        }
        Ok(GridResult { grid: build_grid(&axes, &entries, chosen), errors: distinct(errors) })
    }

    pub fn search(&self, q: &FlightPricesQuery<'_>) -> Result<Value, PriceError> {
        let src = (self.source)().ok_or(NO_KEY)?;
        let back = present(q.return_month);
        let currency = second_currency(q.currency2);
        let next = next_month(q.month);
        let mut jobs = vec![(month_query(q.from, q.to, q.month, None), format!("{}→{}", q.from, q.to))];
        if let Some(back) = back {
            jobs.push((month_query(q.from, q.to, q.month, Some(back)), format!("{}⇄{}", q.from, q.to)));
            jobs.push((month_query(q.to, q.from, back, None), format!("{}→{}", q.to, q.from)));
        }
        for hub in q.hubs {
            jobs.push((month_query(q.from, hub, q.month, None), format!("{}→{hub}", q.from)));
            jobs.push((month_query(hub, q.to, q.month, None), format!("{hub}→{}", q.to)));
            jobs.push((month_query(hub, q.to, &next, None), format!("{hub}→{} ({next})", q.to)));
        }
        let rates = self.rates;
        let store = self.store;
        let (settled, rate) = std::thread::scope(|scope| {
            let conversion = scope.spawn(|| currency.map(|c| rates.usd_to(c)).transpose());
            let settled = pool(jobs.len(), |i| store.month(src, &jobs[i].0));
            (settled, conversion.join().unwrap())
        });
        let rate = rate?.flatten();
        if let Err(err) = &settled[0] {
            return Err(err.clone());
        }
        let mut errors = Vec::new();
        let mut fetched_at = f64::INFINITY;
        let mut stale = false;
        let mut fares = settled.into_iter().zip(jobs).map(|(prices, (_, label))| {
            match prices {
                Ok(prices) => {
                    fetched_at = fetched_at.min(prices.fetched_at);
                    stale |= prices.stale;
                    prices.fares
                }
                Err(err) => {
                    errors.push(format!("{label}: {}", err.safe_message("failed")));
                    Vec::new()
                }
            }
        });
        let limits = q.limits.map(DateLimits::from_value);
        let l = limits.as_ref();
        let leaving = |fare: &Fare| may_leave(&fare.date, l);
        let mut out = fares.next().unwrap();
        out.retain(leaving);
        let mut round = Vec::new();
        let mut home = Vec::new();
        if back.is_some() {
            round = fares.next().unwrap();
            round.retain(|f| leaving(f) && may_return(f.return_date.as_deref(), l));
            home = fares.next().unwrap();
            home.retain(|f| {
                may_return(Some(&f.date), l)
                    && present(l.and_then(|l| l.earliest.as_deref())).is_none_or(|d| f.date.as_str() >= d)
            });
        }
        let hubs: Vec<_> = q.hubs.iter().map(|hub| {
            let mut first = fares.next().unwrap();
            first.retain(leaving);
            let mut second = fares.next().unwrap();
            second.extend(fares.next().unwrap());
            second.retain(|f| may_return(Some(&f.date), l));
            HubFares { hub, first, second }
        }).collect();
        let mut grid = None;
        if let Some(back) = back.filter(|_| src.has_pairs()) {
            let dates = match (present(q.depart), present(q.back)) {
                (Some(depart), Some(back)) => GridDates::Around {
                    depart, back, spread: q.spread_days.filter(|s| *s != 0.0 && !s.is_nan()),
                },
                _ => GridDates::Month { month: q.month, return_month: back },
            };
            match self.make_grid(&GridQuery {
                from: q.from, to: q.to, currency2: None, limits: l, dates,
            }, &[]) {
                Ok(result) => {
                    errors.extend(result.errors);
                    grid = Some(result.grid);
                }
                Err(err) => errors.push(err.safe_message("The date grid failed.")),
            }
        }
        let split = Split { q, out: &out, round: &round, home: &home, hubs: &hubs, zone: self.zone };
        let mut options = split.options(None);
        if let Some(date) = present(q.depart) {
            let seen: std::collections::HashSet<_> = options.iter().map(|o| o.legs_value().write()).collect();
            options.extend(split.options(Some(date)).into_iter().filter(|o| !seen.contains(&o.legs_value().write())));
            options.sort_by(|a, b| compare(a.total, b.total));
        }
        let out_days = calendar(&out);
        let mut asked = None;
        let mut nearest = None;
        if let Some(depart) = present(q.depart) {
            let mut value = object([("depart", Value::text(depart))]);
            if let Some(back) = present(q.back) {
                put(&mut value, "back", Value::text(back));
            }
            let days = priced_days(q, grid.as_ref(), &options, &out_days);
            let exact = days.iter().filter(|d| d.date == depart && d.back.as_deref() == q.back)
                .min_by(|a, b| compare(a.price, b.price));
            if let Some(day) = exact {
                put(&mut value, "price", Value::number(day.price));
            } else if !days.is_empty() {
                nearest = Some(closest(days, depart, present(q.back), self.zone));
            }
            asked = Some(value);
        }
        let target = q.depart.or_else(|| l.and_then(|l| l.earliest.as_deref().or(l.latest.as_deref())));
        let fallback = present(target).filter(|_| out_days.is_empty() && nearest.is_none());
        if let (Some(l), Some(target)) = (l, fallback) {
            let mut month = next;
            if let Some(earliest) = present(l.earliest.as_deref()) {
                month = month.max(js::head(earliest, 7).to_owned());
            }
            if let Some(latest) = present(l.latest.as_deref()).map(|s| js::head(s, 7)).filter(|m| *m < q.month) {
                month = latest.into();
            }
            let upper = DateLimits { earliest: None, latest: l.latest.clone(), latest_return: l.latest_return.clone() };
            if may_leave(&format!("{month}-01"), Some(&upper)) {
                match store.month(src, &month_query(q.from, q.to, &month, None)) {
                    Ok(mut prices) => {
                        prices.fares.retain(leaving);
                        let other = calendar(&prices.fares);
                        if !other.is_empty() {
                            nearest = Some(closest(other.iter().map(CalendarDay::priced).collect(), target, None, self.zone));
                        }
                    }
                    Err(err) => errors.push(err.safe_message(&format!("{month}: failed"))),
                }
            }
        }
        let mut value = object([
            ("from", Value::text(q.from)), ("to", Value::text(q.to)), ("month", Value::text(q.month)),
        ]);
        if let Some(back) = back {
            put(&mut value, "returnMonth", Value::text(back));
        }
        put(&mut value, "currency", Value::text("USD"));
        if let Some(currency) = currency {
            second(&mut value, currency, rate);
        }
        let days_value = |days: &[CalendarDay<'_>]| Value::Arr(days.iter().map(CalendarDay::to_value).collect());
        let mut calendar_value = object([("out", days_value(&out_days))]);
        if back.is_some() {
            put(&mut calendar_value, "back", days_value(&calendar(&home)));
            put(&mut calendar_value, "roundTrip", days_value(&calendar(&round)));
        }
        put(&mut value, "calendar", calendar_value);
        put(&mut value, "options", Value::Arr(options.iter().map(OptionFare::to_value).collect()));
        if let Some(limits) = q.limits {
            put(&mut value, "limits", limits.clone());
        }
        if let Some(asked) = asked {
            put(&mut value, "asked", asked);
        }
        if let Some(nearest) = nearest {
            put(&mut value, "nearest", Value::Arr(nearest.iter().map(PricedDay::to_value).collect()));
        }
        put(&mut value, "hubs", strings(q.hubs));
        if let Some(grid) = grid {
            put(&mut value, "grid", grid_value(&grid));
        }
        put(&mut value, "fetchedAt", Value::number(fetched_at));
        put(&mut value, "stale", Value::Bool(stale));
        put(&mut value, "errors", strings(&errors));
        put(&mut value, "source", Value::text(SOURCE));
        Ok(value)
    }
}

fn direct(f: &Fare) -> bool {
    f.transfers == 0.0 && f.return_transfers.unwrap_or(0.0) == 0.0
}

struct CalendarDay<'a> {
    cheapest: &'a Fare,
    direct: Option<f64>,
}

impl CalendarDay<'_> {
    fn to_value(&self) -> Value {
        let f = self.cheapest;
        object([
            ("date", Value::text(&f.date)),
            ("price", Value::number(f.price)),
            ("direct", self.direct.map_or(Value::Null, Value::number)),
            ("airline", Value::text(&f.airline)),
            ("transfers", Value::number(f.transfers)),
        ])
    }

    fn priced(&self) -> PricedDay {
        PricedDay { date: self.cheapest.date.clone(), back: None, price: self.cheapest.price }
    }
}

fn calendar(fares: &[Fare]) -> Vec<CalendarDay<'_>> {
    let mut days = std::collections::BTreeMap::new();
    for f in fares {
        let direct = direct(f).then_some(f.price);
        let day = days.entry(&f.date).or_insert(CalendarDay { cheapest: f, direct });
        if f.price < day.cheapest.price {
            day.cheapest = f;
        }
        if direct.is_some_and(|price| day.direct.is_none_or(|best| price < best)) {
            day.direct = direct;
        }
    }
    days.into_values().collect()
}

fn leg(f: &Fare) -> Value {
    let mut value = object([
        ("from", Value::text(&f.origin)), ("to", Value::text(&f.destination)),
        ("date", Value::text(&f.date)), ("departAt", Value::text(&f.depart_at)),
    ]);
    if let Some(date) = present(f.return_date.as_deref()) {
        put(&mut value, "returnDate", Value::text(date));
    }
    put(&mut value, "price", Value::number(f.price));
    put(&mut value, "airline", Value::text(&f.airline));
    put(&mut value, "flightNumber", Value::text(&f.flight_number));
    put(&mut value, "transfers", Value::number(f.transfers));
    if let Some(transfers) = f.return_transfers {
        put(&mut value, "returnTransfers", Value::number(transfers));
    }
    if let Some(url) = present(f.url.as_deref()) {
        put(&mut value, "url", Value::text(url));
    }
    value
}

fn timestamp(value: &str, zone: &dyn Zone) -> f64 {
    local_time::parse_date(value, zone).unwrap_or(f64::NAN)
}

fn day_diff(a: &str, b: &str, zone: &dyn Zone) -> f64 {
    let day = |d| timestamp(&format!("{d}T00:00:00Z"), zone);
    (day(b) - day(a)) / DAY_MS
}

fn round(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 { floor + 1.0 } else { floor }
}

#[derive(Clone)]
struct OptionFare<'a> {
    kind: &'static str,
    total: f64,
    fares: Vec<&'a Fare>,
    hub: Option<(String, f64, f64)>,
}

impl<'a> OptionFare<'a> {
    fn new(kind: &'static str, fares: Vec<&'a Fare>) -> Self {
        let total = round(fares.iter().map(|f| f.price).sum::<f64>() * 100.0) / 100.0;
        Self { kind, total, fares, hub: None }
    }

    fn legs_value(&self) -> Value {
        Value::Arr(self.fares.iter().map(|f| leg(f)).collect())
    }

    fn to_value(&self) -> Value {
        let warnings = if self.hub.is_some() {
            ["self-transfer", "check-visa", "recheck-bags", "min-connection"].map(Value::text).to_vec()
        } else {
            Vec::new()
        };
        let mut value = object([
            ("kind", Value::text(self.kind)), ("total", Value::number(self.total)),
            ("direct", Value::Bool(self.fares.iter().all(|f| direct(f)))),
            ("legs", self.legs_value()), ("warnings", Value::Arr(warnings)),
        ]);
        if let Some((hub, hours, days)) = &self.hub {
            put(&mut value, "hub", Value::text(hub));
            put(&mut value, "gapHours", Value::number(*hours));
            put(&mut value, "gapDays", Value::number(*days));
        }
        value
    }
}

struct HubFares<'a> {
    hub: &'a str,
    first: Vec<Fare>,
    second: Vec<Fare>,
}

struct Split<'a> {
    q: &'a FlightPricesQuery<'a>,
    out: &'a [Fare],
    round: &'a [Fare],
    home: &'a [Fare],
    hubs: &'a [HubFares<'a>],
    zone: &'a dyn Zone,
}

impl<'a> Split<'a> {
    fn options(&self, day: Option<&str>) -> Vec<OptionFare<'a>> {
        let returns = present(self.q.return_month).is_some();
        let on = |f: &&Fare| day.is_none_or(|date| f.date == date);
        let mut back: Vec<_> = self.home.iter().map(|f| (timestamp(&f.depart_at, self.zone), f)).collect();
        back.sort_by(|a, b| compare(a.0, b.0));
        let mut suffix = vec![0; back.len()];
        for i in (0..back.len()).rev() {
            suffix[i] = if i + 1 < back.len() && back[suffix[i + 1]].1.price <= back[i].1.price {
                suffix[i + 1]
            } else {
                i
            };
        }
        let home = |date| {
            let after = timestamp(&format!("{date}T00:00:00Z"), self.zone) + DAY_MS;
            let i = back.partition_point(|(at, _)| *at < after);
            suffix.get(i).map(|&i| back[i].1)
        };
        let mut all = Vec::new();
        if returns {
            all.extend(self.round.iter().filter(on).filter(|f| present(f.return_date.as_deref()).is_some())
                .map(|f| OptionFare::new("round-trip", vec![f])));
            for f in self.out.iter().filter(on) {
                if let Some(b) = home(&f.date).filter(|b| day_diff(&f.date, &b.date, self.zone) >= 1.0) {
                    all.push(OptionFare::new("one-ways", vec![f, b]));
                }
            }
        } else {
            all.extend(self.out.iter().filter(on).map(|f| {
                OptionFare::new(if direct(f) { "direct" } else { "connection" }, vec![f])
            }));
        }
        let from = self.q.from.to_uppercase();
        let to = self.q.to.to_uppercase();
        for h in self.hubs {
            let hub = h.hub.to_uppercase();
            if hub == from || hub == to {
                continue;
            }
            for a in h.first.iter().filter(on) {
                let lands = timestamp(&a.depart_at, self.zone) + a.minutes.unwrap_or(0.0) * 60_000.0;
                for b in &h.second {
                    let days = day_diff(&a.date, &b.date, self.zone);
                    let hours = round((timestamp(&b.depart_at, self.zone) - lands) / 360_000.0) / 10.0;
                    let valid_days = days.is_nan() || (0.0..=3.0).contains(&days);
                    if !valid_days || hours.is_nan() || hours < 3.0 {
                        continue;
                    }
                    let mut legs = vec![a, b];
                    if returns {
                        let Some(c) = home(&b.date) else { continue };
                        legs.push(c);
                    }
                    let mut option = OptionFare::new("self-transfer", legs);
                    option.hub = Some((hub.clone(), hours, days));
                    all.push(option);
                }
            }
        }
        all.sort_by(|a, b| compare(a.total, b.total)
            .then_with(|| a.fares.len().cmp(&b.fares.len()))
            .then_with(|| a.fares[0].depart_at.cmp(&b.fares[0].depart_at)));
        let mut extras = all.split_off(all.len().min(20));
        let mut seen: std::collections::HashSet<_> = all.iter().map(|o| o.kind).collect();
        extras.retain(|o| seen.insert(o.kind));
        all.extend(extras);
        all
    }
}

struct PricedDay {
    date: String,
    back: Option<String>,
    price: f64,
}

impl PricedDay {
    fn to_value(&self) -> Value {
        let mut value = object([("date", Value::text(&self.date))]);
        if let Some(back) = &self.back {
            put(&mut value, "back", Value::text(back));
        }
        put(&mut value, "price", Value::number(self.price));
        value
    }
}

fn priced_days(
    q: &FlightPricesQuery<'_>,
    grid: Option<&FlightGrid>,
    options: &[OptionFare<'_>],
    out: &[CalendarDay<'_>],
) -> Vec<PricedDay> {
    if present(q.back).is_some() {
        let cells = grid.into_iter().flat_map(|grid| &grid.cells).filter_map(|(key, cell)| {
            let (date, back) = key.split_once('|')?;
            Some(PricedDay { date: date.into(), back: Some(back.into()), price: cell.price })
        });
        cells.chain(options.iter().filter_map(|option| {
            let first = option.fares[0];
            let last = option.fares.last()?;
            let home = first.return_date.as_ref().or_else(|| (last.origin == q.to).then_some(&last.date))?;
            Some(PricedDay { date: first.date.clone(), back: Some(home.clone()), price: option.total })
        })).collect()
    } else if present(q.return_month).is_some() {
        options.iter().map(|o| PricedDay { date: o.fares[0].date.clone(), back: None, price: o.total }).collect()
    } else {
        out.iter().map(CalendarDay::priced).collect()
    }
}

fn closest(mut days: Vec<PricedDay>, target: &str, back: Option<&str>, zone: &dyn Zone) -> Vec<PricedDay> {
    let distance = |d: &PricedDay| {
        day_diff(target, &d.date, zone).abs()
            + back.zip(present(d.back.as_deref())).map_or(0.0, |(a, b)| day_diff(a, b, zone).abs())
    };
    days.sort_by(|a, b| compare(distance(a), distance(b)).then_with(|| compare(a.price, b.price)));
    days.truncate(3);
    days.sort_by(|a, b| a.date.cmp(&b.date));
    days
}
