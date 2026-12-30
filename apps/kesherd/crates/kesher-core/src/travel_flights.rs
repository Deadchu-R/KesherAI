//! Month flight prices, part 1 of 2 (packages/core/src/travel/flights.ts): the Travelpayouts source (Aviasales Data
//! API `prices_for_dates`), reading one entry into a fare, the best fare per day and the cheapest fare per city. The
//! network sits behind [`HttpFetch`]; nothing here opens a connection. The price store, the ECB rates and the service
//! are part 2.
//!
//! Not ported: the request's abort signal (the caller of [`HttpFetch::get`] gets [`FLIGHTS_TIMEOUT_MS`] to apply), and
//! `Date.parse` for `Retry-After` reads only the two forms servers send (`Fri, 01 Jan 2027 00:00:30 GMT` and
//! `2027-01-01T00:10:00Z`); any other text counts as unreadable and gives the default wait.

use crate::json::Value;
use kesher_base::js;

/// Per-request timeout.
pub const FLIGHTS_TIMEOUT_MS: f64 = 10_000.0;
/// Wait after a 429 without a `Retry-After`.
pub const DEFAULT_COOLDOWN_MS: f64 = 60_000.0;
/// Longest wait a `Retry-After` may ask for.
pub const MAX_COOLDOWN_MS: f64 = 30.0 * 60_000.0;
/// The Aviasales Data API endpoint.
pub const TRAVELPAYOUTS_URL: &str = "https://api.travelpayouts.com/aviasales/v3/prices_for_dates";
/// How long cached month prices are used without asking again.
pub const FLIGHTS_TTL_MS: f64 = 3_600_000.0;

/// One fare as the calendar uses it.
#[derive(Debug, Clone, PartialEq)]
pub struct Fare {
    /// Departure day ("2027-03-12").
    pub date: String,
    /// ISO time with the airport's offset.
    pub depart_at: String,
    /// Return ticket: the day back.
    pub return_date: Option<String>,
    pub return_at: Option<String>,
    /// For all of the trip.
    pub price: f64,
    /// IATA airline code.
    pub airline: String,
    pub flight_number: String,
    /// Connections on the way out (0 = direct).
    pub transfers: f64,
    /// Return ticket: connections on the way back.
    pub return_transfers: Option<f64>,
    /// Flying time out, minutes (when known).
    pub minutes: Option<f64>,
    pub origin: String,
    pub destination: String,
    /// The fare's page on Aviasales.
    pub url: Option<String>,
}

impl Fare {
    /// As the TypeScript's object, members in its order.
    pub fn to_value(&self) -> Value {
        let mut m: Vec<(String, Value)> = vec![("date".into(), Value::text(&self.date)), ("departAt".into(), Value::text(&self.depart_at))];
        if let (Some(d), Some(a)) = (&self.return_date, &self.return_at) {
            m.push(("returnDate".into(), Value::text(d)));
            m.push(("returnAt".into(), Value::text(a)));
        }
        m.push(("price".into(), Value::number(self.price)));
        m.push(("airline".into(), Value::text(&self.airline)));
        m.push(("flightNumber".into(), Value::text(&self.flight_number)));
        m.push(("transfers".into(), Value::number(self.transfers)));
        if let Some(r) = self.return_transfers {
            m.push(("returnTransfers".into(), Value::number(r)));
        }
        if let Some(x) = self.minutes {
            m.push(("minutes".into(), Value::number(x)));
        }
        m.push(("origin".into(), Value::text(&self.origin)));
        m.push(("destination".into(), Value::text(&self.destination)));
        if let Some(u) = &self.url {
            m.push(("url".into(), Value::text(u)));
        }
        Value::Obj(m)
    }

    /// Reads what [`Fare::to_value`] writes (a missing or null number is NaN, as JSON.stringify makes it).
    pub fn from_value(v: &Value) -> Fare {
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let o = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
        let n = |k: &str| v.get(k).and_then(Value::as_f64);
        Fare {
            date: s("date"),
            depart_at: s("departAt"),
            return_date: o("returnDate"),
            return_at: o("returnAt"),
            price: n("price").unwrap_or(f64::NAN),
            airline: s("airline"),
            flight_number: s("flightNumber"),
            transfers: n("transfers").unwrap_or(f64::NAN),
            return_transfers: n("returnTransfers"),
            minutes: n("minutes"),
            origin: s("origin"),
            destination: s("destination"),
            url: o("url"),
        }
    }
}

/// A month of one route. Codes are IATA codes; months are "YYYY-MM".
#[derive(Debug, Clone, PartialEq)]
pub struct MonthQuery {
    pub from: String,
    pub to: String,
    pub month: String,
    /// Return tickets coming back in this month; `None`: one-ways.
    pub return_month: Option<String>,
    /// ISO currency ("USD").
    pub currency: String,
}

/// The cheapest known one-way fare to one destination city.
#[derive(Debug, Clone, PartialEq)]
pub struct AnywhereCity {
    pub city: String,
    pub airport: String,
    pub date: String,
    pub price: f64,
    pub airline: String,
    pub transfers: f64,
    pub url: Option<String>,
}

impl AnywhereCity {
    /// As the TypeScript's object, members in its order.
    pub fn to_value(&self) -> Value {
        let mut m: Vec<(String, Value)> = vec![
            ("city".into(), Value::text(&self.city)),
            ("airport".into(), Value::text(&self.airport)),
            ("date".into(), Value::text(&self.date)),
            ("price".into(), Value::number(self.price)),
            ("airline".into(), Value::text(&self.airline)),
            ("transfers".into(), Value::number(self.transfers)),
        ];
        if let Some(u) = &self.url {
            m.push(("url".into(), Value::text(u)));
        }
        Value::Obj(m)
    }
}

/// A 429: when to ask again.
#[derive(Debug, Clone, PartialEq)]
pub struct RateLimitedError {
    /// How long to wait, ms.
    pub retry_after_ms: f64,
}

impl RateLimitedError {
    /// What to tell the user.
    pub fn message(&self) -> String {
        format!("Travelpayouts asked to wait (too many requests); try again in {} s.", Value::number((self.retry_after_ms / 1000.0).ceil()).write())
    }
}

/// What a source can throw.
#[derive(Debug, Clone, PartialEq)]
pub enum FlightsError {
    /// Code "rate-limited".
    RateLimited(RateLimitedError),
    /// Code "http", with a message safe to show.
    Http(String),
}

impl FlightsError {
    /// The TravelError code.
    pub fn code(&self) -> &'static str {
        match self {
            FlightsError::RateLimited(_) => "rate-limited",
            FlightsError::Http(_) => "http",
        }
    }

    /// The message.
    pub fn message(&self) -> String {
        match self {
            FlightsError::RateLimited(e) => e.message(),
            FlightsError::Http(m) => m.clone(),
        }
    }
}

/// One answer of the network.
#[derive(Debug, Clone, PartialEq)]
pub struct HttpReply {
    pub status: u16,
    /// The `Retry-After` header, if any.
    pub retry_after: Option<String>,
    /// The body text; `None` when it could not be read.
    pub body: Option<String>,
}

/// The network, as the source needs it (a fake in tests).
pub trait HttpFetch {
    /// A GET with these headers; the caller ends it after [`FLIGHTS_TIMEOUT_MS`].
    fn get(&self, url: &str, headers: &[(&str, &str)]) -> Result<HttpReply, String>;
}

/// `Number(x)` of text, the way JavaScript reads it.
fn number_of_text(t: &str) -> f64 {
    let t = js::trim(t);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    let plain = t.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-'));
    if !plain {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// `Number(v)` of a JSON value (an array or an object is NaN here).
fn number_of(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) | Some(Value::Bool(false)) => 0.0,
        Some(Value::Bool(true)) => 1.0,
        Some(Value::Num(n)) => n.parse().unwrap_or(f64::NAN),
        Some(Value::Str(s)) => number_of_text(s),
        Some(_) => f64::NAN,
    }
}

/// `str(v)`: a string or a number as text, else "".
fn text_of(v: Option<&Value>) -> String {
    match v {
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Num(n)) => match n.parse::<f64>() {
            Ok(x) => match Value::number(x) {
                Value::Num(t) => t,
                _ => "null".to_string(),
            },
            Err(_) => String::new(),
        },
        _ => String::new(),
    }
}

/// The optional number: finite, and neither null nor "".
fn finite_of(v: Option<&Value>) -> Option<f64> {
    let x = number_of(v);
    (x.is_finite() && !matches!(v, Some(Value::Null)) && !matches!(v, Some(Value::Str(s)) if s.is_empty())).then_some(x)
}

/// Seconds-free `Date.parse` for the two forms a server sends; `None` when unreadable.
fn parse_date(t: &str) -> Option<f64> {
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let days = |y: i64, m: i64, d: i64| -> i64 {
        let y = if m <= 2 { y - 1 } else { y };
        let era = y.div_euclid(400);
        let yoe = y - era * 400;
        let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
        era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
    };
    let num = |s: &str, len: usize| -> Option<i64> { (s.len() == len && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.parse().ok()).flatten() };
    let (y, mo, d, h, mi, s);
    // V8's fallback reads a bare signed number ("-5", "1.5") as a date in the past.
    if is_number(t) {
        let int = t.split(['.', 'e', 'E']).next().unwrap_or("0");
        let year = int.parse::<i64>().unwrap_or(2001);
        let year = if year.abs() >= 1000 { year } else { 2001 };
        return Some((days(year, 1, 1) * 86_400 * 1000) as f64);
    }
    if let Some((_, rest)) = t.split_once(", ") {
        // "01 Jan 2027 00:00:30 GMT"
        let parts: Vec<&str> = rest.split(' ').collect();
        if parts.len() != 5 || parts[4] != "GMT" {
            return None;
        }
        let clock: Vec<&str> = parts[3].split(':').collect();
        if clock.len() != 3 {
            return None;
        }
        d = num(parts[0], 2)?;
        mo = MONTHS.iter().position(|m| *m == parts[1])? as i64 + 1;
        y = num(parts[2], 4)?;
        (h, mi, s) = (num(clock[0], 2)?, num(clock[1], 2)?, num(clock[2], 2)?);
    } else {
        // "2027-01-01T00:10:00Z"
        let b = t.as_bytes();
        if b.len() != 20 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' || b[19] != b'Z' || !t.is_ascii() {
            return None;
        }
        (y, mo, d) = (num(&t[0..4], 4)?, num(&t[5..7], 2)?, num(&t[8..10], 2)?);
        (h, mi, s) = (num(&t[11..13], 2)?, num(&t[14..16], 2)?, num(&t[17..19], 2)?);
    }
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || s > 59 {
        return None;
    }
    Some(((days(y, mo, d) * 86_400 + h * 3600 + mi * 60 + s) * 1000) as f64)
}

/// Reads `Retry-After` (seconds or an HTTP date).
///
/// `v`: the header, if any. `now`: the time, ms. Returns the wait in ms (default when missing or unreadable, capped).
pub fn retry_after_ms(v: Option<&str>, now: f64) -> f64 {
    let t = js::trim(v.unwrap_or(""));
    let mut ms = DEFAULT_COOLDOWN_MS;
    if !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()) {
        ms = t.parse::<f64>().unwrap_or(f64::NAN) * 1000.0;
    } else if !t.is_empty() {
        if let Some(at) = parse_date(t) {
            ms = at - now;
        }
    }
    1000f64.max(MAX_COOLDOWN_MS.min(ms))
}

/// Fares kept per day: the day and the index of the fare.
type Days = Vec<(String, usize)>;

/// `x > 0` (false for NaN).
fn positive(x: f64) -> bool {
    x > 0.0
}

fn is_day(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
}

/// A bare signed number, as V8's `Date.parse` fallback reads it ("-5", "1.5", "5.").
fn is_number(s: &str) -> bool {
    let b = s.as_bytes();
    let start = if b.first() == Some(&b'-') || b.first() == Some(&b'+') { 1 } else { 0 };
    let rest = &b[start..];
    !rest.is_empty() && rest.iter().all(|c| c.is_ascii_digit() || *c == b'.' || *c == b'e' || *c == b'E') && rest.iter().filter(|c| **c == b'.').count() <= 1
}

/// Keeps, per departure day, the cheapest fare and the cheapest direct one (at most two fares a day).
///
/// Returns the kept fares, by day then price.
pub fn best_per_day(fares: &[Fare]) -> Vec<Fare> {
    // A Map keeps the place of a key that is set again.
    fn put(m: &mut Days, date: &str, i: usize) {
        match m.iter_mut().find(|(d, _)| d == date) {
            Some(e) => e.1 = i,
            None => m.push((date.to_string(), i)),
        }
    }
    let (mut any, mut direct): (Days, Days) = (vec![], vec![]);
    for (i, f) in fares.iter().enumerate() {
        if !positive(f.price) || !is_day(&f.date) {
            continue;
        }
        if any.iter().find(|(d, _)| *d == f.date).is_none_or(|(_, j)| f.price < fares[*j].price) {
            put(&mut any, &f.date, i);
        }
        if f.transfers == 0.0 && f.return_transfers.unwrap_or(0.0) == 0.0 && direct.iter().find(|(d, _)| *d == f.date).is_none_or(|(_, j)| f.price < fares[*j].price) {
            put(&mut direct, &f.date, i);
        }
    }
    let mut out: Vec<usize> = any.iter().map(|(_, i)| *i).collect();
    for (_, i) in &direct {
        if !out.contains(i) {
            out.push(*i);
        }
    }
    out.sort_by(|a, b| fares[*a].date.cmp(&fares[*b].date).then(fares[*a].price.partial_cmp(&fares[*b].price).unwrap_or(std::cmp::Ordering::Equal)));
    out.into_iter().map(|i| fares[i].clone()).collect()
}

/// Maps one `prices_for_dates` entry.
///
/// Returns the fare, or `None` when it lacks a price or a departure.
pub fn parse_travelpayouts_fare(raw: &Value) -> Option<Fare> {
    let price = number_of(raw.get("price"));
    let depart_at = text_of(raw.get("departure_at"));
    if !positive(price) || depart_at.is_empty() {
        return None;
    }
    let return_at = text_of(raw.get("return_at"));
    let link = text_of(raw.get("link"));
    let minutes = finite_of(raw.get("duration_to")).or_else(|| finite_of(raw.get("duration")));
    let back = finite_of(raw.get("return_transfers"));
    let pick = |a: &str, b: &str| {
        let first = text_of(raw.get(a));
        if first.is_empty() { text_of(raw.get(b)) } else { first }
    };
    let has_return = !return_at.is_empty();
    Some(Fare {
        date: js::head(&depart_at, 10).to_string(),
        return_date: has_return.then(|| js::head(&return_at, 10).to_string()),
        return_at: has_return.then(|| return_at.clone()),
        depart_at,
        price,
        airline: js::head(&text_of(raw.get("airline")), 3).to_string(),
        flight_number: js::head(&text_of(raw.get("flight_number")), 8).to_string(),
        transfers: finite_of(raw.get("transfers")).unwrap_or(0.0),
        return_transfers: if has_return { back } else { None },
        minutes,
        origin: pick("origin_airport", "origin").to_uppercase(),
        destination: pick("destination_airport", "destination").to_uppercase(),
        // Only a path on Aviasales' own site becomes a link (never an address from elsewhere).
        url: (link.starts_with('/') && !link.starts_with("//")).then(|| format!("https://www.aviasales.com{link}")),
    })
}

/// `URLSearchParams.toString()`.
fn form(params: &[(&str, String)]) -> String {
    let enc = |s: &str| {
        let mut o = String::new();
        for b in s.bytes() {
            match b {
                b'*' | b'-' | b'.' | b'_' | b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' => o.push(b as char),
                b' ' => o.push('+'),
                _ => o.push_str(&format!("%{b:02X}")),
            }
        }
        o
    };
    params.iter().map(|(k, v)| format!("{}={}", enc(k), enc(v))).collect::<Vec<_>>().join("&")
}

/// The Travelpayouts (Aviasales Data API) source.
pub struct Travelpayouts<'a> {
    token: String,
    http: &'a dyn HttpFetch,
    now: &'a dyn Fn() -> f64,
}

impl<'a> Travelpayouts<'a> {
    /// The user's token, the fetch to use and the clock (ms).
    pub fn new(token: &str, http: &'a dyn HttpFetch, now: &'a dyn Fn() -> f64) -> Self {
        Travelpayouts { token: token.to_string(), http, now }
    }

    /// Name for people.
    pub fn label(&self) -> &'static str {
        "Travelpayouts"
    }

    /// One `prices_for_dates` request: the fares as the API gives them (cheapest first).
    fn rows(&self, params: &[(&str, String)]) -> Result<Vec<Value>, FlightsError> {
        let url = format!("{TRAVELPAYOUTS_URL}?{}", form(params));
        let res = self.http.get(&url, &[("X-Access-Token", &self.token), ("Accept", "application/json")]).map_err(FlightsError::Http)?;
        if res.status == 429 {
            return Err(FlightsError::RateLimited(RateLimitedError { retry_after_ms: retry_after_ms(res.retry_after.as_deref(), (self.now)()) }));
        }
        if res.status == 401 || res.status == 403 {
            return Err(FlightsError::Http("Travelpayouts refused the token (check it in Settings › Travel).".into()));
        }
        if !(200..300).contains(&res.status) {
            return Err(FlightsError::Http(format!("Travelpayouts: HTTP {}.", res.status)));
        }
        let body = res.body.as_deref().and_then(Value::parse).unwrap_or(Value::Obj(vec![]));
        if body.get("success") == Some(&Value::Bool(false)) {
            let why = text_of(body.get("error"));
            let why = js::head(&why, 160);
            return Err(FlightsError::Http(format!("Travelpayouts: {}.", if why.is_empty() { "the search failed" } else { why })));
        }
        Ok(match body.get("data") {
            Some(Value::Arr(a)) => a.clone(),
            _ => vec![],
        })
    }

    /// Every fare of the month pair with its return day (up to a thousand, cheapest first).
    pub fn pairs(&self, q: &MonthQuery) -> Result<Vec<Fare>, FlightsError> {
        let mut p: Vec<(&str, String)> = vec![("origin", q.from.clone()), ("destination", q.to.clone()), ("departure_at", q.month.clone())];
        if let Some(r) = q.return_month.as_ref().filter(|r| !r.is_empty()) {
            p.push(("return_at", r.clone()));
        }
        let round = q.return_month.as_ref().is_some_and(|r| !r.is_empty());
        p.extend([("one_way", (if round { "false" } else { "true" }).into()), ("direct", "false".into()), ("sorting", "price".into()), ("limit", "1000".into()), ("page", "1".into()), ("currency", q.currency.to_lowercase())]);
        Ok(self.rows(&p)?.iter().filter_map(parse_travelpayouts_fare).collect())
    }

    /// The cheapest fare per departure day and the cheapest direct one per day.
    pub fn month(&self, q: &MonthQuery) -> Result<Vec<Fare>, FlightsError> {
        Ok(best_per_day(&self.pairs(q)?))
    }

    /// The cheapest fare to each destination from one origin ("anywhere"); `month` may be empty.
    pub fn anywhere(&self, from: &str, month: Option<&str>, currency: &str) -> Result<Vec<AnywhereCity>, FlightsError> {
        let mut p: Vec<(&str, String)> = vec![("origin", from.to_string())];
        if let Some(m) = month.filter(|m| !m.is_empty()) {
            p.push(("departure_at", m.to_string()));
        }
        p.extend([("unique", "true".into()), ("one_way", "true".into()), ("direct", "false".into()), ("sorting", "price".into()), ("limit", "100".into()), ("page", "1".into()), ("currency", currency.to_lowercase())]);
        Ok(cheapest_per_city(&self.rows(&p)?, from))
    }
}

/// One row per destination city, cheapest first, from raw `prices_for_dates` entries of an origin-only search.
///
/// Entries without a price, a day or a three-letter destination are dropped; `from` is never a destination.
pub fn cheapest_per_city(raw: &[Value], from: &str) -> Vec<AnywhereCity> {
    let mut best: Vec<AnywhereCity> = vec![];
    for entry in raw {
        let Some(f) = parse_travelpayouts_fare(entry) else { continue };
        let named = text_of(entry.get("destination"));
        let city = if named.is_empty() { f.destination.clone() } else { named }.to_uppercase();
        if city.len() != 3 || !city.bytes().all(|b| b.is_ascii_uppercase()) || city == from {
            continue;
        }
        let row = AnywhereCity { city: city.clone(), airport: f.destination, date: f.date, price: f.price, airline: f.airline, transfers: f.transfers, url: f.url };
        match best.iter().position(|c| c.city == city) {
            Some(i) if best[i].price <= row.price => {}
            Some(i) => best[i] = row,
            None => best.push(row),
        }
    }
    best.sort_by(|a, b| a.price.partial_cmp(&b.price).unwrap_or(std::cmp::Ordering::Equal));
    best
}
