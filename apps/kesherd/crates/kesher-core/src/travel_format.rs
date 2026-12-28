//! SD6.5: a travel search as text and the map's place lookup (`travel/format.ts`, `travel/geocode.ts`). Library only:
//! the host does the HTTP requests and the waiting. Queries and results are the TypeScript's objects as JSON values.

use std::path::PathBuf;

use crate::config_keep;
use crate::js_coerce;
use crate::json::Value;
use crate::travel_weather::{cut, form_encode};
use kesher_base::js;

/// Rows shown.
pub const MAX_ROWS: usize = 8;
/// `NO_KEY_TEXT` of `travel/service.ts`.
pub const NO_KEY_TEXT: &str = "Travel search needs a free key: add one in Settings \u{203a} Travel (Amadeus Self-Service or Duffel).";
const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// Nominatim's search.
pub const NOMINATIM_URL: &str = "https://nominatim.openstreetmap.org/search";
/// Identifies the app, never the user.
pub const GEOCODE_AGENT: &str = "KesherAI/1.0 (travel map)";
/// Most names one call looks up.
pub const GEOCODE_MAX: usize = 20;
/// The least time between two requests, ms.
pub const GEOCODE_GAP_MS: f64 = 1100.0;
/// Most answers kept.
pub const GEOCODE_CACHE_MAX: usize = 2000;

/// `Math.round(n).toLocaleString("en-US")`.
fn num(n: f64) -> String {
    if !n.is_finite() {
        return if n.is_nan() { "NaN".to_string() } else if n > 0.0 { "\u{221e}".to_string() } else { "-\u{221e}".to_string() };
    }
    let low = n.floor();
    let r = if n - low >= 0.5 { low + 1.0 } else { low };
    let digits = format!("{:.0}", r.abs());
    let mut out = if n.is_sign_negative() && r <= 0.0 { "-".to_string() } else { String::new() };
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// `priceText`: "\u{20aa}1,380 ($382)", or just "\u{20ac}385" with no shekel price.
pub fn price_text(price: f64, currency: &str, ils: Option<f64>) -> String {
    let symbol = match currency {
        "USD" => "$".to_string(),
        "EUR" => "\u{20ac}".to_string(),
        "GBP" => "\u{a3}".to_string(),
        other => format!("{other} "),
    };
    let source = format!("{symbol}{}", num(price));
    if currency == "ILS" {
        return format!("\u{20aa}{}", num(price));
    }
    match ils {
        Some(ils) => format!("\u{20aa}{} ({source})", num(ils)),
        None => source,
    }
}

/// `String(v)` of a member that may be missing.
fn said(v: &Value, key: &str) -> String {
    v.get(key).map_or_else(|| "undefined".to_string(), js_coerce::string)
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

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).map_or(f64::NAN, js_coerce::number)
}

fn offer_price(o: &Value) -> String {
    price_text(number(o, "price"), &said(o, "currency"), o.get("ils").and_then(Value::as_f64))
}

/// The date, the time and the three date groups of "YYYY-MM-DDTHH:MM".
fn stamp(text: &str) -> Option<(&str, &str)> {
    let b = text.as_bytes();
    let shape = b.len() >= 16
        && b[..16].iter().enumerate().all(|(i, c)| match i {
            4 | 7 => *c == b'-',
            10 => *c == b'T',
            13 => *c == b':',
            _ => c.is_ascii_digit(),
        });
    shape.then(|| (&text[..10], &text[11..16]))
}

/// `legText`: "12 Mar 06:10 \u{2192} 09:05", with "+1" when it lands another day.
pub fn leg_text(leg: &Value) -> String {
    let at = |key| leg.get(key).map(js_coerce::string).unwrap_or_default();
    let (depart, arrive) = (at("departAt"), at("arriveAt"));
    let (Some((d, leaves)), Some((a, lands))) = (stamp(&depart), stamp(&arrive)) else { return "?".to_string() };
    let next = if a != d { "+1" } else { "" };
    let month: usize = d[5..7].parse().unwrap_or(0);
    let month = month.checked_sub(1).and_then(|m| MONTHS.get(m)).copied().unwrap_or("");
    let day: u32 = d[8..10].parse().unwrap_or(0);
    format!("{day} {month} {leaves} \u{2192} {lands}{next}")
}

fn notes(r: &Value) -> Vec<String> {
    let mut out = Vec::new();
    if truthy(r.get("test")) {
        out.push("Amadeus is on its test host: these are sample fares, not real ones (switch to production in Settings \u{203a} Travel).".to_string());
    }
    if truthy(r.get("rateDate")) {
        let stale = if truthy(r.get("rateStale")) { " (older table: the bank could not be reached)" } else { "" };
        out.push(format!("Prices in \u{20aa} at the Bank of Israel rate of {}{stale}; the airline's currency is in brackets.", said(r, "rateDate")));
    } else if !list(r, "offers").is_empty() {
        out.push("No shekel rate could be read from the Bank of Israel, so prices are in their own currency.".to_string());
    }
    out.extend(list(r, "errors").iter().map(js_coerce::string));
    out
}

fn used(r: &Value) -> String {
    let joined = list(r, "used").iter().map(js_coerce::string).collect::<Vec<_>>().join(" + ");
    if joined.is_empty() { "no provider answered".to_string() } else { joined }
}

fn kept(lines: Vec<String>) -> String {
    lines.into_iter().filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n")
}

fn more(offers: usize) -> String {
    if offers > MAX_ROWS { format!("({} more not shown)", offers - MAX_ROWS) } else { String::new() }
}

/// `passengersText` of `travel/types.ts`.
fn passengers(q: &Value) -> String {
    let adults = said(q, "adults");
    let s = if number(q, "adults") == 1.0 { "" } else { "s" };
    let mut out = format!("{adults} adult{s}");
    let kids = list(q, "childAges");
    if !kids.is_empty() {
        let word = if kids.len() == 1 { "child" } else { "children" };
        let ages = kids.iter().map(js_coerce::string).collect::<Vec<_>>().join(", ");
        out.push_str(&format!(", {} {word} ({ages})", kids.len()));
    }
    out
}

/// `flightsText`: the query and the result of a flight search.
pub fn flights_text(q: &Value, r: &Value) -> String {
    if truthy(r.get("noKey")) {
        return NO_KEY_TEXT.to_string();
    }
    let nearby = if truthy(q.get("nearby")) { " (+ nearby airports)" } else { "" };
    let back = if truthy(q.get("return")) { format!(" to {}", said(q, "return")) } else { " one way".to_string() };
    let head = format!(
        "Flights {} -> {}{nearby} \u{b7} {}{back} \u{b7} {} \u{b7} {} \u{b7} {}",
        said(q, "from"),
        said(q, "to"),
        said(q, "depart"),
        passengers(q),
        said(q, "cabin").replacen('_', " ", 1),
        used(r)
    );
    let offers = list(r, "offers");
    let Some(first) = offers.first() else {
        let mut lines = vec![head, "No flights found.".to_string()];
        lines.extend(notes(r));
        return lines.join("\n");
    };
    let mut lines = vec![head, "| # | Airline | Out | Back | Stops | Price |".to_string(), "| - | - | - | - | - | - |".to_string()];
    for (i, o) in offers.iter().take(MAX_ROWS).enumerate() {
        let star = if truthy(o.get("israeli")) { " \u{2605}" } else { "" };
        let out = o.get("out").cloned().unwrap_or(Value::Null);
        let back = o.get("back").filter(|b| truthy(Some(b))).map_or_else(|| "-".to_string(), leg_text);
        lines.push(format!(
            "| {} | {} {}{star} | {} | {back} | {} | {} |",
            i + 1,
            said(o, "airlineName"),
            said(o, "airline"),
            leg_text(&out),
            said(&out, "stops"),
            offer_price(o)
        ));
    }
    lines.push(more(offers.len()));
    lines.push(format!(
        "Cheapest: {} ({}). Prices are for all passengers, bags not included unless the airline says so. Search only: KesherAI does not book or pay.",
        offer_price(first),
        said(first, "airlineName")
    ));
    lines.extend(notes(r));
    kept(lines)
}

/// `staysText`: the query and the result of a stay search.
pub fn stays_text(q: &Value, r: &Value) -> String {
    if truthy(r.get("noKey")) {
        return NO_KEY_TEXT.to_string();
    }
    let s = if number(q, "guests") == 1.0 { "" } else { "s" };
    let head = format!(
        "Stays in {} \u{b7} {} to {} \u{b7} {} guest{s} \u{b7} {}",
        said(q, "city"),
        said(q, "checkin"),
        said(q, "checkout"),
        said(q, "guests"),
        used(r)
    );
    let offers = list(r, "offers");
    if offers.is_empty() {
        let mut lines = vec![head, "No stays found.".to_string()];
        lines.extend(notes(r));
        return lines.join("\n");
    }
    let mut lines = vec![head, "| # | Stay | Nights | Total | Per night |".to_string(), "| - | - | - | - | - |".to_string()];
    for (i, o) in offers.iter().take(MAX_ROWS).enumerate() {
        let night = o.get("ils").and_then(Value::as_f64).map_or_else(|| "-".to_string(), |ils| format!("\u{20aa}{}", num(ils / number(o, "nights"))));
        lines.push(format!("| {} | {} | {} | {} | {night} |", i + 1, said(o, "name"), said(o, "nights"), offer_price(o)));
    }
    lines.push(more(offers.len()));
    lines.push("Search only: KesherAI does not book or pay.".to_string());
    lines.extend(notes(r));
    kept(lines)
}

/// What the geocoder asks of its host.
pub trait GeoHost {
    /// `Date.now()`.
    fn now(&mut self) -> f64;
    /// Waits.
    fn sleep(&mut self, ms: f64);
    /// Whether the caller stopped asking.
    fn stopped(&mut self) -> bool;
    /// One GET with these headers, given up after 10 seconds or when stopped: the status and the body.
    fn get(&mut self, url: &str, headers: &[(&str, &str)]) -> Result<(u16, String), String>;
}

/// What a look-up gives.
#[derive(Debug, PartialEq)]
pub struct Geocoded {
    /// The points found, by name.
    pub points: Vec<(String, Value)>,
    /// How many of the asked names have none.
    pub missing: usize,
}

/// Looks places up, paced and cached. `&mut self` keeps calls one after another.
pub struct Geocoder {
    file: Option<PathBuf>,
    cache: Option<Vec<(String, Value)>>,
    last: f64,
}

impl Geocoder {
    /// A geocoder with its cache file (`None`: memory only).
    pub fn new(file: Option<PathBuf>) -> Geocoder {
        Geocoder { file, cache: None, last: 0.0 }
    }

    /// `lookup`: the coordinates of places in one city.
    pub fn lookup(&mut self, names: &[&str], city: &str, host: &mut dyn GeoHost) -> Geocoded {
        let file = self.file.as_deref();
        let cache = self.cache.get_or_insert_with(|| {
            let empty = Value::Obj(Vec::new());
            let read = file.map_or_else(|| empty.clone(), |f| config_keep::read_json_or(f, empty.clone(), |v| matches!(v, Value::Obj(_))));
            match js_coerce::as_parsed(read) {
                Value::Obj(members) => members,
                _ => Vec::new(),
            }
        });
        let mut unique: Vec<String> = Vec::new();
        for name in names {
            let name = cut(js::trim(name), 120);
            if !name.is_empty() && !unique.contains(&name) {
                unique.push(name);
            }
        }
        let mut points = Vec::new();
        let (mut changed, mut refused) = (false, false);
        for name in unique.iter().take(GEOCODE_MAX) {
            let key = format!("{name}|{city}").to_lowercase();
            let mut hit = cache.iter().find(|(k, _)| *k == key).map(|(_, v)| v.clone());
            if hit.is_none() {
                if refused || host.stopped() {
                    continue;
                }
                let wait = self.last + GEOCODE_GAP_MS - host.now();
                if wait > 0.0 {
                    host.sleep(wait);
                }
                self.last = host.now();
                let url = format!("{NOMINATIM_URL}?q={}&format=jsonv2&limit=1", form_encode(&format!("{name}, {city}")));
                // A failed look is not remembered: it may work next time.
                let Ok((status, body)) = host.get(&url, &[("User-Agent", GEOCODE_AGENT), ("Accept", "application/json")]) else { continue };
                if status == 429 || status == 403 {
                    refused = true;
                }
                if !(200..300).contains(&status) {
                    continue;
                }
                let Some(body) = Value::parse(&body).map(js_coerce::as_parsed) else { continue };
                let first = match &body {
                    Value::Arr(items) => items.first(),
                    _ => None,
                };
                let at = |k: &str| first.and_then(|f| f.get(k)).map_or(f64::NAN, js_coerce::number);
                let (lat, lon) = (at("lat"), at("lon"));
                let good = truthy(first) && lat.is_finite() && lon.is_finite() && lat.abs() <= 90.0 && lon.abs() <= 180.0;
                let found = if good {
                    Value::Obj(vec![("lat".to_string(), Value::number(lat)), ("lon".to_string(), Value::number(lon))])
                } else {
                    Value::Null
                };
                cache.push((key, found.clone()));
                hit = Some(found);
                changed = true;
            }
            if let Some(hit) = hit.filter(|h| truthy(Some(h))) {
                points.push((name.clone(), hit));
            }
        }
        if changed {
            let over = cache.len().saturating_sub(GEOCODE_CACHE_MAX);
            cache.drain(..over);
            if let Some(file) = file {
                // A cache that cannot be written is asked for again another time.
                let _ = config_keep::write_json_atomic(file, &Value::Obj(cache.clone()));
            }
        }
        let missing = unique.len() - points.len();
        Geocoded { points, missing }
    }
}
