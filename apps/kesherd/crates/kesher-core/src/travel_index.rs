//! SD6.7: how the travel parts are put together (`travel/index.ts`: `realFetch`, `buildTravel`). Library only: the
//! host does the requests, the searches and the rate lookups. Queries, results and settings are the TypeScript's
//! objects as JSON values.

use std::path::{Path, PathBuf};

use crate::js_coerce;
use crate::json::Value;
use crate::travel_format::NO_KEY_TEXT;

/// The time a request may take when the caller gives no signal of its own, ms.
pub const FETCH_TIMEOUT_MS: u64 = 30_000;
/// `NO_PRICE_YET` of `travel/service.ts`.
pub const NO_PRICE_YET: &str = "\u{5d0}\u{5d9}\u{5df} \u{5e2}\u{5d3}\u{5d9}\u{5d9}\u{5df} \u{5de}\u{5d7}\u{5d9}\u{5e8} (no price yet)";

/// The shekel rates' cache.
pub const RATES_FILE: &str = "travel-rates.json";
/// The price watches.
pub const WATCHES_FILE: &str = "travel-watches.json";
/// The European Central Bank's rates.
pub const ECB_RATES_FILE: &str = "travel-ecb-rates.json";
/// The month prices.
pub const FLIGHT_PRICES_FILE: &str = "travel-flight-prices.json";
/// The saved places.
pub const PLACES_FILE: &str = "travel-places.json";
/// The place lookups.
pub const GEOCODE_FILE: &str = "travel-geocode.json";
/// The saved options.
pub const SAVED_FILE: &str = "travel-saved.json";

/// Where each travel part keeps its data, in KesherAI's data folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TravelFiles {
    pub rates: PathBuf,
    pub watches: PathBuf,
    pub ecb_rates: PathBuf,
    pub flight_prices: PathBuf,
    pub places: PathBuf,
    pub geocode: PathBuf,
    pub saved: PathBuf,
}

/// The files `buildTravel` gives its parts.
pub fn travel_files(dir: &Path) -> TravelFiles {
    TravelFiles {
        rates: dir.join(RATES_FILE),
        watches: dir.join(WATCHES_FILE),
        ecb_rates: dir.join(ECB_RATES_FILE),
        flight_prices: dir.join(FLIGHT_PRICES_FILE),
        places: dir.join(PLACES_FILE),
        geocode: dir.join(GEOCODE_FILE),
        saved: dir.join(SAVED_FILE),
    }
}

/// The one request the host makes.
pub trait Http {
    /// Asks `url` with the request options; `timeout_ms` is `None` when the caller stops the request itself.
    fn fetch(&mut self, url: &str, init: Option<&Value>, timeout_ms: Option<u64>) -> Result<(u16, String), String>;
}

/// `realFetch`: a request with no signal of its own gets [`FETCH_TIMEOUT_MS`].
pub fn real_fetch(http: &mut dyn Http, url: &str, init: Option<&Value>, own_signal: bool) -> Result<(u16, String), String> {
    http.fetch(url, init, (!own_signal).then_some(FETCH_TIMEOUT_MS))
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(n @ Value::Num(_)) => n.as_f64().is_some_and(|x| x != 0.0),
        Some(_) => true,
    }
}

fn object(members: Vec<(&str, Option<Value>)>) -> Value {
    Value::Obj(members.into_iter().filter_map(|(k, v)| Some((k.to_string(), v?))).collect())
}

/// The price watches' rule, read from the settings on every poll.
pub fn watch_rule(settings: &Value) -> Value {
    let of = |k: &str| settings.get(k).cloned();
    object(vec![("percent", of("dropPercent")), ("shekel", of("dropShekel")), ("everyHours", of("everyHours"))])
}

/// The Travelpayouts token of the month prices; `None` when there is none, and then there is no price source.
pub fn travelpayouts_token(settings: &Value) -> Option<&Value> {
    settings.get("travelpayoutsToken").filter(|t| truthy(Some(t)))
}

/// What the price lookups ask of the other travel parts.
pub trait PriceHost {
    /// `TravelService.searchFlights`: `{offers, errors, noKey}`.
    fn search_flights(&mut self, query: &Value) -> Result<Value, String>;
    /// `TravelService.searchStays`.
    fn search_stays(&mut self, query: &Value) -> Result<Value, String>;
    /// `FlightPricesService.hasKey`.
    fn has_flight_key(&mut self) -> bool;
    /// `FlightPricesService.exact`: the fares of those days, cheapest first.
    fn exact(&mut self, query: &Value) -> Result<Vec<Value>, String>;
    /// `EcbRates.usdTo`: units of `currency` for one US dollar; `None` when unknown.
    fn usd_to(&mut self, currency: &str) -> Result<Option<f64>, String>;
}

/// `toIls`: `amount` of `currency` in shekels at the ECB rate; `None` when a rate is unknown.
pub fn to_ils(host: &mut dyn PriceHost, amount: f64, currency: &str) -> Result<Option<f64>, String> {
    let ils = host.usd_to("ILS")?;
    let from = if currency == "USD" { Some(1.0) } else { host.usd_to(currency)? };
    Ok(match (ils, from) {
        (Some(ils), Some(from)) if from > 0.0 => Some(amount * ils / from),
        _ => None,
    })
}

/// `seatedTravellers`: adults and children of 2 or more, at least 1.
fn seated_travellers(q: &Value) -> f64 {
    let children = match q.get("childAges") {
        Some(Value::Arr(ages)) => ages.iter().filter(|a| js_coerce::number(a) >= 2.0).count(),
        _ => 0,
    };
    let all = q.get("adults").map_or(f64::NAN, js_coerce::number) + children as f64;
    if all.is_nan() { all } else { all.max(1.0) }
}

/// `String(v)` of a member that may be missing.
fn said(v: &Value, key: &str) -> String {
    v.get(key).map_or_else(|| "undefined".to_string(), js_coerce::string)
}

fn error(text: Value) -> Value {
    object(vec![("error", Some(text))])
}

/// `cheapest`: the cheapest offer of a watch's search in shekels (`{ils, who}`), or why there is none (`{error}`).
/// The error of the result itself is a search that failed.
pub fn cheapest(host: &mut dyn PriceHost, watch: &Value) -> Result<Value, String> {
    let flight = watch.get("kind").and_then(Value::as_str) == Some("flight");
    let q = watch.get("query").cloned().unwrap_or(Value::Null);
    let r = if flight { host.search_flights(&q)? } else { host.search_stays(&q)? };
    let no_key = truthy(r.get("noKey"));
    let best = match r.get("offers") {
        Some(Value::Arr(offers)) if !no_key => offers.iter().find(|o| o.get("ils").is_some()),
        _ => None,
    };
    if best.is_none() && flight && host.has_flight_key() {
        let of = |k: &str| q.get(k).cloned();
        let back = q.get("return").filter(|v| truthy(Some(v))).cloned();
        let asked = object(vec![("from", of("from")), ("to", of("to")), ("depart", of("depart")), ("return", back)]);
        let fare = host.exact(&asked).unwrap_or_default().into_iter().next().filter(|f| truthy(Some(f)));
        if let Some(fare) = fare {
            if let Some(rate) = host.usd_to("ILS").unwrap_or(None) {
                let price = fare.get("price").map_or(f64::NAN, js_coerce::number) * rate * seated_travellers(&q);
                // `Math.round`: a half goes up.
                let ils = if price - price.floor() >= 0.5 { price.floor() + 1.0 } else { price.floor() };
                let who = format!("{} (Travelpayouts)", said(&fare, "airline"));
                return Ok(object(vec![("ils", Some(Value::number(ils))), ("who", Some(Value::text(who)))]));
            }
        }
    }
    // With only Travelpayouts' key, a day nobody searched lately is not a missing key: the watch keeps looking.
    if no_key {
        return Ok(error(Value::text(if flight && host.has_flight_key() { NO_PRICE_YET } else { NO_KEY_TEXT })));
    }
    let Some(best) = best else {
        let first = match r.get("errors") {
            Some(Value::Arr(errors)) => errors.first().filter(|e| **e != Value::Null).cloned(),
            _ => None,
        };
        return Ok(error(first.unwrap_or_else(|| Value::text("No price found."))));
    };
    let who = if best.get("airlineName").is_some() {
        Some(Value::text(format!("{} {}", said(best, "airlineName"), said(best, "airline"))))
    } else {
        best.get("name").cloned()
    };
    Ok(object(vec![("ils", best.get("ils").cloned()), ("who", who)]))
}
