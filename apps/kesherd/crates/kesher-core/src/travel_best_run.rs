//! SD6.7 (SD-26): runs a "best option" comparison, `travel/best-run.ts`: each trip is searched with the chat's flight
//! search one after the other, then ranked. Library only: nothing calls it yet. The search and the weather are the
//! caller's, so this module opens no connection. Unlike the TypeScript, the weather is asked after the searches, not
//! at the same time.

use std::sync::atomic::{AtomicBool, Ordering};

use grep_matcher::Matcher;
use kesher_base::js::{head, pattern, trim};

use crate::json::Value;
use crate::travel_flight_sites::{FlightRow, FlightRowsResult};
use crate::travel_rank::{add_days, rank_best, BestInput, BestPrice, BestResult, WeatherSummary, BEST_MAX_OPTIONS};
use crate::travel_weather::WEATHER_CREDIT;

/// One trip to compare.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub to: String,
    pub depart: String,
    pub return_: Option<String>,
    pub city: Option<String>,
}

/// A checked comparison: the origin, the travellers, the sources and the 2-6 trips.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BestQuery {
    pub from: Option<String>,
    pub adults: u32,
    pub sources: Vec<String>,
    pub options: Vec<Candidate>,
}

/// What the flight search tool answered.
#[derive(Debug, Clone)]
pub struct SearchOutput {
    pub output: String,
    /// The surface's kind and data, when it showed one.
    pub surface: Option<(String, Value)>,
}

/// The chat's `travel_search_flights` tool.
pub trait FlightSearch {
    /// `Err` when the search failed.
    fn search(&mut self, input: &Value, stop: &AtomicBool) -> Result<SearchOutput, String>;
}

/// The Open-Meteo lookups; `None` leaves a trip without a weather score.
pub trait TripForecast {
    fn forecast(&mut self, to: &str, city: Option<&str>, start: &str, end: &str) -> Option<WeatherSummary>;
}

fn code(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).filter(|s| s.len() == 3 && s.bytes().all(|b| b.is_ascii_alphabetic())).map(str::to_ascii_uppercase)
}

/// `^\d{4}-\d{2}-\d{2}$` with the month and day ranges `Date.parse` takes (the day up to 31 in every month).
fn day(s: &str) -> bool {
    let shape = s.len() == 10 && s.bytes().zip(b"0000-00-00").all(|(b, p)| if *p == b'0' { b.is_ascii_digit() } else { b == *p });
    let part = |from: usize| s.get(from..from + 2).and_then(|p| p.parse::<u32>().ok());
    shape && part(5).is_some_and(|m| (1..=12).contains(&m)) && part(8).is_some_and(|d| (1..=31).contains(&d))
}

/// Six days after `depart`; a day past the month's end rolls over, as in JavaScript.
fn week_end(depart: &str) -> Option<String> {
    let day: i64 = depart.get(8..)?.parse().ok()?;
    add_days(&format!("{}01", depart.get(..8)?), day - 1 + 6)
}

fn city(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?;
    let other = pattern(r"[^\p{L}\p{N} .'\-]", false);
    let mut kept = String::new();
    let mut end = 0;
    other
        .find_iter(text.as_bytes(), |m| {
            kept.push_str(&text[end..m.start()]);
            end = m.end();
            true
        })
        .ok()?;
    kept.push_str(&text[end..]);
    let cut = head(trim(&kept), 60);
    (!cut.is_empty()).then(|| cut.to_string())
}

fn list(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// Checks the body of `POST /api/travel/best`; the error is the reason it is refused.
pub fn clean_best_body(body: &Value) -> Result<BestQuery, String> {
    let raw = list(body.get("options"));
    if raw.len() < 2 || raw.len() > BEST_MAX_OPTIONS {
        return Err(format!("Pick 2 to {BEST_MAX_OPTIONS} trips to compare."));
    }
    let mut options = Vec::new();
    for o in raw {
        let to = code(o.get("to"));
        let depart = o.get("depart").and_then(Value::as_str).filter(|d| day(d));
        let back = match o.get("return") {
            None => Some(None),
            Some(v) => match v.as_str() {
                Some("") => Some(None),
                // The return needs the day's shape and not to be before the departure; it is not parsed.
                Some(r) if r.len() == 10 && r.bytes().zip(b"0000-00-00").all(|(b, p)| if *p == b'0' { b.is_ascii_digit() } else { b == *p }) && r >= depart.unwrap_or_default() => Some(Some(r.to_string())),
                _ => None,
            },
        };
        let (Some(to), Some(depart), Some(return_)) = (to, depart, back) else {
            return Err("Each trip needs a 3-letter destination code and dates (the return not before the departure).".into());
        };
        options.push(Candidate { to, depart: depart.to_string(), return_, city: city(o.get("city")) });
    }
    let number = body.get("adults").map_or(f64::NAN, crate::js_coerce::number);
    let rounded = (number + 0.5).floor();
    let adults = if rounded == 0.0 || rounded.is_nan() { 1.0 } else { rounded.clamp(1.0, 9.0) };
    let sources = list(body.get("sources")).iter().filter_map(|s| s.as_str().map(str::to_string)).take(8).collect();
    Ok(BestQuery { from: code(body.get("from")), adults: adults as u32, sources, options })
}

/// The trips of a chat request: every destination on every date pair, for [`clean_best_body`]'s `options`.
pub fn best_trips(destinations: &Value, dates: &Value) -> Vec<Value> {
    let mut codes: Vec<String> = Vec::new();
    for c in list(Some(destinations)).iter().filter_map(Value::as_str) {
        let c = trim(c).to_uppercase();
        if !codes.contains(&c) {
            codes.push(c);
        }
    }
    let mut trips = Vec::new();
    // Bounded before multiplying (the count is checked after).
    for to in codes.iter().take(BEST_MAX_OPTIONS + 1) {
        for pair in list(Some(dates)).iter().take(BEST_MAX_OPTIONS + 1) {
            let mut trip = vec![("to".to_string(), Value::text(to))];
            for key in ["depart", "return"] {
                if let Some(v) = pair.get(key) {
                    trip.push((key.to_string(), v.clone()));
                }
            }
            trips.push(Value::Obj(trip));
        }
    }
    trips
}

fn search_input(q: &BestQuery, o: &Candidate) -> Value {
    let mut input = Vec::new();
    if let Some(from) = &q.from {
        input.push(("from".to_string(), Value::text(from)));
    }
    input.push(("to".to_string(), Value::text(&o.to)));
    input.push(("depart".to_string(), Value::text(&o.depart)));
    if let Some(back) = &o.return_ {
        input.push(("return".to_string(), Value::text(back)));
    }
    input.push(("adults".to_string(), Value::number(f64::from(q.adults))));
    if !q.sources.is_empty() {
        input.push(("sources".to_string(), Value::Arr(q.sources.iter().map(Value::text).collect())));
    }
    Value::Obj(input)
}

/// The total flying time of a row; `None` when a leg does not say.
fn row_minutes(r: &FlightRow) -> Option<f64> {
    let back = match &r.back {
        Some(leg) => leg.minutes?,
        None => 0.0,
    };
    Some(r.out.minutes? + back)
}

/// Searches every trip of a checked comparison and ranks them.
pub fn run_best(q: &BestQuery, flights: &mut dyn FlightSearch, mut weather: Option<&mut dyn TripForecast>, stop: &AtomicBool) -> BestResult {
    let mut errors = Vec::new();
    let mut found = Vec::new();
    for o in &q.options {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let out = flights.search(&search_input(q, o), stop).unwrap_or_else(|_| SearchOutput { output: "Error: the search failed.".into(), surface: None });
        let row = out.surface.filter(|s| s.0 == "flight-offers").and_then(|s| FlightRowsResult::from_value(&s.1)).and_then(|d| d.rows.into_iter().next());
        let mut input = BestInput { to: o.to.clone(), depart: o.depart.clone(), return_: o.return_.clone(), city: o.city.clone(), ..BestInput::default() };
        match row {
            Some(row) => {
                input.minutes = row_minutes(&row);
                input.stops = Some(row.back.as_ref().map_or(0.0, |b| b.stops).max(row.out.stops));
                input.price = Some(BestPrice { amount: row.price, currency: row.currency, ils: row.ils });
                input.airline = (!row.airline.is_empty()).then_some(row.airline);
            }
            None => {
                let why = out.output.strip_prefix("Error:").map_or("no flights found", trim);
                errors.push(format!("{} {}: {why}", o.to, o.depart));
            }
        }
        found.push(input);
    }
    if let Some(weather) = weather.as_mut() {
        // Every trip's weather, also of one that a stopped run did not search (it is not in the answer).
        for (input, o) in found.iter_mut().zip(&q.options) {
            let Some(end) = o.return_.clone().or_else(|| week_end(&o.depart)) else { continue };
            input.weather = weather.forecast(&o.to, o.city.as_deref(), &o.depart, &end);
        }
    }
    BestResult { options: rank_best(&found), errors, weather_credit: WEATHER_CREDIT.to_string() }
}
