//! Travel search through Amadeus Self-Service and Duffel (`packages/core/src/travel/amadeus.ts` and `duffel.ts`), as a
//! library nothing calls yet. Search only: nothing is booked or paid. The network sits behind [`HttpFetch`], so a test
//! gives it a fake. A key, secret or token is only ever sent in a request, never put in an error message.
//!
//! The helpers of `travel/types.ts`, `carriers.ts` and `metro.ts` that the two adapters use are kept here, private.
//! Differences from the TypeScript: a failed transport (`Err` from [`HttpFetch`]) becomes a [`TravelError`] with code
//! `http`; there is no abort signal; a number is read as JavaScript's `Number(...)` does for JSON values.

use kesher_base::js;
use kesher_base::json::Value;

/// The two Amadeus hosts the user picks between: `(name, address)`.
pub const AMADEUS_HOSTS: [(&str, &str); 2] = [("test", "https://test.api.amadeus.com"), ("production", "https://api.amadeus.com")];

/// The Duffel API address.
pub const DUFFEL_URL: &str = "https://api.duffel.com";

/// Why a search could not run or finish; `message` never holds a key.
#[derive(Debug, Clone, PartialEq)]
pub struct TravelError {
    /// `no-key`, `bad-input`, `unsupported`, `http` or `rate-limited`.
    pub code: &'static str,
    /// What to tell the user.
    pub message: String,
}

impl TravelError {
    fn new(code: &'static str, message: impl Into<String>) -> TravelError {
        TravelError { code, message: message.into() }
    }

    /// `{code, message}`.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![("code".into(), Value::text(self.code)), ("message".into(), Value::text(&self.message))])
    }
}

/// One request an adapter makes.
#[derive(Debug, Clone, PartialEq)]
pub struct HttpRequest {
    /// The whole address, with its query.
    pub url: String,
    /// `GET` or `POST`.
    pub method: &'static str,
    /// Header names and values, in order.
    pub headers: Vec<(String, String)>,
    /// The body of a POST.
    pub body: Option<String>,
}

/// What a request gives back.
#[derive(Debug, Clone, PartialEq)]
pub struct HttpResponse {
    /// The HTTP status.
    pub status: u16,
    /// The body text.
    pub body: String,
}

/// The network, or a fake in tests.
pub trait HttpFetch {
    /// Sends one request.
    ///
    /// # Errors
    /// The text of a transport failure.
    fn fetch(&mut self, request: &HttpRequest) -> Result<HttpResponse, String>;
}

/// A flight search. Airports are 3-letter IATA codes, dates are `YYYY-MM-DD`.
#[derive(Debug, Clone, Default)]
pub struct FlightQuery {
    /// Where from.
    pub from: String,
    /// Where to.
    pub to: String,
    /// The day out.
    pub depart: String,
    /// The day back (empty: one way).
    pub back: String,
    /// Adults.
    pub adults: i64,
    /// Children's ages (empty: none).
    pub child_ages: Vec<i64>,
    /// `economy`, `premium_economy`, `business` or `first`.
    pub cabin: String,
    /// Nearby airports too.
    pub nearby: bool,
}

/// A stay search.
#[derive(Debug, Clone, Default)]
pub struct StayQuery {
    /// A name or a 3-letter city code.
    pub city: String,
    /// `YYYY-MM-DD`.
    pub checkin: String,
    /// `YYYY-MM-DD`.
    pub checkout: String,
    /// Guests.
    pub guests: i64,
}

/// One connection.
#[derive(Debug, Clone, PartialEq)]
pub struct Layover {
    /// The airport code.
    pub at: String,
    /// The wait, when both times are known.
    pub minutes: Option<i64>,
}

/// One direction of a trip.
#[derive(Debug, Clone, PartialEq)]
pub struct Leg {
    /// Local ISO time.
    pub depart_at: String,
    /// Local ISO time.
    pub arrive_at: String,
    /// Connections.
    pub stops: i64,
    /// Flying time.
    pub minutes: Option<i64>,
    /// The connections in order (left out when none).
    pub layovers: Vec<Layover>,
}

impl Leg {
    /// The leg as the TypeScript writes it.
    pub fn to_value(&self) -> Value {
        let mut m = vec![("departAt".to_string(), Value::text(&self.depart_at)), ("arriveAt".into(), Value::text(&self.arrive_at)), ("stops".into(), Value::number(self.stops as f64))];
        if let Some(x) = self.minutes {
            m.push(("minutes".into(), Value::number(x as f64)));
        }
        if !self.layovers.is_empty() {
            let items = self.layovers.iter().map(|l| {
                let mut o = vec![("at".to_string(), Value::text(&l.at))];
                if let Some(x) = l.minutes {
                    o.push(("minutes".into(), Value::number(x as f64)));
                }
                Value::Obj(o)
            });
            m.push(("layovers".into(), Value::Arr(items.collect())));
        }
        Value::Obj(m)
    }
}

/// A flight offer.
#[derive(Debug, Clone, PartialEq)]
pub struct FlightOffer {
    /// `amadeus` or `duffel`.
    pub provider: &'static str,
    /// The provider's id.
    pub id: String,
    /// IATA airline code.
    pub airline: String,
    /// The name for people.
    pub airline_name: String,
    /// El Al, Israir or Arkia.
    pub israeli: bool,
    /// The price for all passengers.
    pub price: f64,
    /// The currency.
    pub currency: String,
    /// The way out.
    pub out: Leg,
    /// The way back.
    pub back: Option<Leg>,
    /// Checked bags for everyone, when the offer says.
    pub checked_bags: Option<bool>,
}

impl FlightOffer {
    /// The offer as the TypeScript writes it.
    pub fn to_value(&self) -> Value {
        let mut m = vec![
            ("provider".to_string(), Value::text(self.provider)),
            ("id".into(), Value::text(&self.id)),
            ("airline".into(), Value::text(&self.airline)),
            ("airlineName".into(), Value::text(&self.airline_name)),
            ("israeli".into(), Value::Bool(self.israeli)),
            ("price".into(), Value::number(self.price)),
            ("currency".into(), Value::text(&self.currency)),
            ("out".into(), self.out.to_value()),
        ];
        if let Some(b) = &self.back {
            m.push(("back".into(), b.to_value()));
        }
        if let Some(c) = self.checked_bags {
            m.push(("checkedBags".into(), Value::Bool(c)));
        }
        Value::Obj(m)
    }
}

/// A stay offer.
#[derive(Debug, Clone, PartialEq)]
pub struct StayOffer {
    /// The provider.
    pub provider: &'static str,
    /// The hotel or offer id.
    pub id: String,
    /// The hotel's name.
    pub name: String,
    /// The price for the whole stay.
    pub price: f64,
    /// The currency.
    pub currency: String,
    /// Nights (NaN when a date is not one).
    pub nights: f64,
}

impl StayOffer {
    /// The offer as the TypeScript writes it.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("provider".into(), Value::text(self.provider)),
            ("id".into(), Value::text(&self.id)),
            ("name".into(), Value::text(&self.name)),
            ("price".into(), Value::number(self.price)),
            ("currency".into(), Value::text(&self.currency)),
            ("nights".into(), Value::number(self.nights)),
        ])
    }
}

/// One provider behind one interface.
pub trait TravelProvider {
    /// `amadeus` or `duffel`.
    fn id(&self) -> &'static str;
    /// The name for people.
    fn label(&self) -> &'static str;
    /// Flight offers.
    ///
    /// # Errors
    /// A [`TravelError`] when the provider refuses or fails.
    fn search_flights(&mut self, q: &FlightQuery) -> Result<Vec<FlightOffer>, TravelError>;
    /// Stay offers.
    ///
    /// # Errors
    /// A [`TravelError`] when the provider refuses, fails or does not do stays.
    fn search_stays(&mut self, q: &StayQuery) -> Result<Vec<StayOffer>, TravelError>;
}

// ---- reading provider JSON without trusting it ----

static EMPTY_OBJ: Value = Value::Obj(Vec::new());

fn obj(v: Option<&Value>) -> &Value {
    match v {
        Some(o @ Value::Obj(_)) => o,
        _ => &EMPTY_OBJ,
    }
}

fn arr(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// JavaScript's `str`: a string, or a number written as JavaScript writes it, else "".
fn str_of(v: Option<&Value>) -> String {
    match v {
        Some(Value::Str(s)) => s.clone(),
        Some(n @ Value::Num(_)) => n.as_f64().map_or(String::new(), |x| match Value::number(x) {
            Value::Num(t) => t,
            _ => "null".to_string(),
        }),
        _ => String::new(),
    }
}

/// `a ?? b` for a JSON member.
fn coalesce<'a>(a: Option<&'a Value>, b: Option<&'a Value>) -> Option<&'a Value> {
    match a {
        None | Some(Value::Null) => b,
        _ => a,
    }
}

/// JavaScript's `Number(v)` of a JSON value (`None` is undefined).
fn number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Num(n)) => n.parse().unwrap_or(f64::NAN),
        Some(Value::Str(s)) => {
            let t = js::trim(s);
            if t.is_empty() {
                0.0
            } else if t == "Infinity" || t == "+Infinity" {
                f64::INFINITY
            } else if t == "-Infinity" {
                f64::NEG_INFINITY
            } else if t.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-')) {
                t.parse().unwrap_or(f64::NAN)
            } else {
                f64::NAN
            }
        }
        Some(Value::Arr(items)) => match items.as_slice() {
            [] => 0.0,
            [one] => number(Some(one)),
            _ => f64::NAN,
        },
        Some(Value::Obj(_)) => f64::NAN,
    }
}

fn zero() -> Value {
    Value::Num("0".into())
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Num(_)) => v.and_then(Value::as_f64).is_some_and(|x| x != 0.0 && !x.is_nan()),
        Some(Value::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

// ---- types.ts ----

/// An ISO-8601 duration `P[nD][T[nH][nM]]` as minutes; `None` when it is not one.
fn iso_minutes(v: Option<&Value>) -> Option<i64> {
    let Some(Value::Str(d)) = v else { return None };
    let rest = d.strip_prefix('P')?;
    let (date, time) = match rest.split_once('T') {
        Some((a, b)) => (a, Some(b)),
        None => (rest, None),
    };
    // One `<digits><unit>` at the start: its number and the rest.
    let part = |s: &str, unit: char| -> Option<(i64, String)> {
        let digits: String = s.chars().take_while(char::is_ascii_digit).collect();
        if digits.is_empty() || !s[digits.len()..].starts_with(unit) {
            return None;
        }
        Some((digits.parse::<f64>().ok()? as i64, s[digits.len() + 1..].to_string()))
    };
    let (mut days, mut hours, mut mins) = (0, 0, 0);
    let after_days = match part(date, 'D') {
        Some((n, r)) => {
            days = n;
            r
        }
        None => date.to_string(),
    };
    if !after_days.is_empty() {
        return None;
    }
    if let Some(t) = time {
        let after_hours = match part(t, 'H') {
            Some((n, r)) => {
                hours = n;
                r
            }
            None => t.to_string(),
        };
        let after_mins = match part(&after_hours, 'M') {
            Some((n, r)) => {
                mins = n;
                r
            }
            None => after_hours,
        };
        if !after_mins.is_empty() {
            return None;
        }
    }
    Some(days * 1440 + hours * 60 + mins)
}

/// Days since 1970-01-01 of a calendar day, or `None` when the day does not exist.
fn days_from_civil(y: i64, m: i64, d: i64) -> Option<i64> {
    if !(1..=12).contains(&m) || d < 1 {
        return None;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let len = match m {
        2 => 28 + i64::from(leap),
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    if d > len {
        return None;
    }
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// Minutes since 1970 of the first 16 characters of a local ISO time (`YYYY-MM-DDTHH:MM`), when they read as one.
fn local_minutes(v: &str) -> Option<i64> {
    let b = v.as_bytes();
    if b.len() < 16 || !v.is_char_boundary(16) {
        return None;
    }
    let digits = |from: usize, to: usize| -> Option<i64> {
        let s = &b[from..to];
        s.iter().all(u8::is_ascii_digit).then(|| s.iter().fold(0, |n, d| n * 10 + i64::from(d - b'0')))
    };
    if b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' {
        return None;
    }
    let (y, mo, d, h, mi) = (digits(0, 4)?, digits(5, 7)?, digits(8, 10)?, digits(11, 13)?, digits(14, 16)?);
    if h > 24 || mi > 59 || (h == 24 && mi != 0) {
        return None;
    }
    Some(days_from_civil(y, mo, d)? * 1440 + h * 60 + mi)
}

fn local_gap_minutes(from: &str, to: &str) -> Option<i64> {
    let gap = local_minutes(to)? - local_minutes(from)?;
    (gap >= 0).then_some(gap)
}

/// One segment as `layoversOf` reads it: where it lands, when it arrives, when it departs.
struct Seg {
    lands: String,
    arrive_at: String,
    depart_at: String,
}

fn layovers_of(segs: &[Seg]) -> Vec<Layover> {
    let mut out = Vec::new();
    for i in 0..segs.len().saturating_sub(1) {
        let at = segs[i].lands.to_uppercase();
        if at.len() != 3 || !at.bytes().all(|b| b.is_ascii_uppercase()) {
            continue;
        }
        let minutes = local_gap_minutes(&segs[i].arrive_at, &segs[i + 1].depart_at);
        out.push(Layover { at, minutes });
    }
    out
}

/// The nights between two `YYYY-MM-DD` dates, at least 1 (NaN when a date is not one).
fn nights_between(checkin: &str, checkout: &str) -> f64 {
    let day = |s: &str| local_minutes(&format!("{s}T00:00")).map(|m| m as f64 * 60_000.0);
    match (day(checkin), day(checkout)) {
        (Some(a), Some(b)) => ((b - a) / 86_400_000.0 + 0.5).floor().max(1.0),
        _ => f64::NAN,
    }
}

// ---- carriers.ts and metro.ts ----

const ISRAELI_CARRIERS: [(&str, &str); 3] = [("LY", "El Al"), ("6H", "Israir"), ("IZ", "Arkia")];
const COMMON: [(&str, &str); 10] = [
    ("A3", "Aegean"),
    ("W6", "Wizz Air"),
    ("FR", "Ryanair"),
    ("U2", "easyJet"),
    ("TK", "Turkish Airlines"),
    ("LH", "Lufthansa"),
    ("AZ", "ITA Airways"),
    ("AF", "Air France"),
    ("BA", "British Airways"),
    ("KL", "KLM"),
];

fn is_israeli(code: &str) -> bool {
    let c = code.to_uppercase();
    ISRAELI_CARRIERS.iter().any(|(k, _)| *k == c)
}

/// "EL AL ISRAEL AIRLINES" -> "El Al Israel Airlines".
fn title_case(s: &str) -> String {
    if js::len(s) > 3 && s.to_uppercase() == s {
        let mut out = String::new();
        let mut edge = true;
        for c in s.to_lowercase().chars() {
            if edge && c.is_alphabetic() {
                out.extend(c.to_uppercase());
            } else {
                out.push(c);
            }
            edge = c.is_whitespace() || c == '\u{feff}' || c == '-';
        }
        out
    } else {
        s.to_string()
    }
}

fn airline_name(code: &str, given: &str) -> String {
    let c = code.to_uppercase();
    if let Some((_, n)) = ISRAELI_CARRIERS.iter().find(|(k, _)| *k == c) {
        return (*n).to_string();
    }
    if !given.is_empty() {
        return title_case(given);
    }
    COMMON.iter().find(|(k, _)| *k == c).map_or(c, |(_, n)| (*n).to_string())
}

const METRO: [(&str, &[&str]); 25] = [
    ("LON", &["LHR", "LGW", "STN", "LTN", "LCY", "SEN"]),
    ("PAR", &["CDG", "ORY", "BVA"]),
    ("ROM", &["FCO", "CIA"]),
    ("MIL", &["MXP", "LIN", "BGY"]),
    ("VCE", &["VCE", "TSF"]),
    ("BRU", &["BRU", "CRL"]),
    ("STO", &["ARN", "BMA", "NYO"]),
    ("OSL", &["OSL", "TRF"]),
    ("BUH", &["OTP", "BBU"]),
    ("IST", &["IST", "SAW"]),
    ("MOW", &["SVO", "DME", "VKO"]),
    ("DXB", &["DXB", "DWC"]),
    ("NYC", &["JFK", "EWR", "LGA"]),
    ("WAS", &["IAD", "DCA", "BWI"]),
    ("CHI", &["ORD", "MDW"]),
    ("YTO", &["YYZ", "YTZ"]),
    ("BUE", &["EZE", "AEP"]),
    ("SAO", &["GRU", "CGH", "VCP"]),
    ("RIO", &["GIG", "SDU"]),
    ("TYO", &["HND", "NRT"]),
    ("OSA", &["KIX", "ITM"]),
    ("SEL", &["ICN", "GMP"]),
    ("BJS", &["PEK", "PKX"]),
    ("SHA", &["PVG", "SHA"]),
    ("BKK", &["BKK", "DMK"]),
];

/// The city code of a multi-airport city, from an airport or a city code. A city code wins over an airport code.
fn metro_of(code: &str) -> Option<&'static str> {
    let c = js::trim(code).to_uppercase();
    METRO.iter().find(|(city, _)| *city == c).or_else(|| METRO.iter().find(|(_, airports)| airports.contains(&c.as_str()))).map(|(city, _)| *city)
}

fn search_code(code: &str, nearby: bool) -> String {
    nearby.then(|| metro_of(code)).flatten().unwrap_or(code).to_string()
}

// ---- form encoding, as `URLSearchParams.toString()` ----

fn form_escape(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'*' | b'-' | b'.' | b'_' | b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' => out.push(char::from(b)),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn form_encode(params: &[(&str, String)]) -> String {
    params.iter().map(|(k, v)| format!("{}={}", form_escape(k), form_escape(v))).collect::<Vec<_>>().join("&")
}

fn is_ok(status: u16) -> bool {
    (200..300).contains(&status)
}

fn send(http: &mut dyn HttpFetch, request: &HttpRequest) -> Result<HttpResponse, TravelError> {
    http.fetch(request).map_err(|e| TravelError::new("http", e))
}

fn json_or_null(res: &HttpResponse) -> Value {
    Value::parse(&res.body).unwrap_or(Value::Null)
}

fn header(k: &str, v: &str) -> (String, String) {
    (k.to_string(), v.to_string())
}

fn or_default(s: String, fallback: &str) -> String {
    if s.is_empty() { fallback.to_string() } else { s }
}

// ---- Amadeus ----

/// What the Amadeus adapter needs.
pub struct AmadeusOptions {
    /// The user's key.
    pub key: String,
    /// The user's secret.
    pub secret: String,
    /// `test` or `production`.
    pub host: String,
    /// The time now, in milliseconds.
    pub now: Box<dyn Fn() -> f64>,
}

/// The Amadeus adapter.
pub struct Amadeus<'a> {
    o: AmadeusOptions,
    base: &'static str,
    http: &'a mut dyn HttpFetch,
    token: Option<(String, f64)>,
}

impl<'a> Amadeus<'a> {
    /// Makes the adapter. A host that is not `test` or `production` gives `None` (the TypeScript would build `undefined/...` addresses).
    pub fn new(o: AmadeusOptions, http: &'a mut dyn HttpFetch) -> Option<Amadeus<'a>> {
        let base = AMADEUS_HOSTS.iter().find(|(k, _)| *k == o.host)?.1;
        Some(Amadeus { o, base, http, token: None })
    }

    fn bearer(&mut self) -> Result<String, TravelError> {
        if let Some((value, until)) = &self.token {
            if *until > (self.o.now)() {
                return Ok(value.clone());
            }
        }
        let body = form_encode(&[("grant_type", "client_credentials".into()), ("client_id", self.o.key.clone()), ("client_secret", self.o.secret.clone())]);
        let req = HttpRequest { url: format!("{}/v1/security/oauth2/token", self.base), method: "POST", headers: vec![header("Content-Type", "application/x-www-form-urlencoded")], body: Some(body) };
        let res = send(self.http, &req)?;
        if !is_ok(res.status) {
            return Err(TravelError::new(
                "http",
                if res.status == 401 {
                    "Amadeus refused the key or secret (check them in Settings › Travel, and that the host matches: test or production).".to_string()
                } else {
                    format!("Amadeus sign-in failed (HTTP {}).", res.status)
                },
            ));
        }
        let j = Value::parse(&res.body).ok_or_else(|| TravelError::new("http", "Amadeus sent an answer that is not JSON."))?;
        let value = str_of(obj(Some(&j)).get("access_token"));
        if value.is_empty() {
            return Err(TravelError::new("http", "Amadeus sign-in gave no token."));
        }
        let expires = number(obj(Some(&j)).get("expires_in"));
        let expires = if expires == 0.0 || expires.is_nan() { 1799.0 } else { expires };
        self.token = Some((value.clone(), (self.o.now)() + expires.max(60.0) * 1000.0 - 60_000.0));
        Ok(value)
    }

    fn get(&mut self, path: &str, params: &[(&str, String)]) -> Result<Value, TravelError> {
        let url = format!("{}{}?{}", self.base, path, form_encode(params));
        let token = self.bearer()?;
        let req = HttpRequest { url, method: "GET", headers: vec![header("Authorization", &format!("Bearer {token}")), header("Accept", "application/json")], body: None };
        let res = send(self.http, &req)?;
        if res.status == 401 {
            self.token = None;
        }
        if !is_ok(res.status) {
            let j = json_or_null(&res);
            let err = obj(arr(obj(Some(&j)).get("errors")).first());
            let title = str_of(err.get("title"));
            let detail = str_of(err.get("detail"));
            let detail = if detail.is_empty() { String::new() } else { format!(" ({})", js::head(&detail, 160)) };
            return Err(TravelError::new("http", format!("Amadeus: {}{}.", or_default(title, &format!("HTTP {}", res.status)), detail)));
        }
        let j = Value::parse(&res.body).ok_or_else(|| TravelError::new("http", "Amadeus sent an answer that is not JSON."))?;
        Ok(if matches!(j, Value::Obj(_)) { j } else { EMPTY_OBJ.clone() })
    }

    fn city_code(&mut self, city: &str) -> Result<String, TravelError> {
        let t = js::trim(city);
        if t.len() == 3 && t.bytes().all(|b| b.is_ascii_alphabetic()) {
            return Ok(t.to_uppercase());
        }
        let j = self.get("/v1/reference-data/locations/cities", &[("keyword", js::head(t, 40).to_string()), ("max", "1".into())])?;
        let code = str_of(obj(arr(j.get("data")).first()).get("iataCode"));
        if code.is_empty() {
            return Err(TravelError::new("bad-input", format!("Amadeus does not know a city called \"{city}\". Use its 3-letter code (e.g. ROM).")));
        }
        Ok(code)
    }
}

fn amadeus_leg(itin: Option<&Value>) -> Leg {
    let segs: Vec<&Value> = arr(obj(itin).get("segments")).iter().map(|s| obj(Some(s))).collect();
    let first = obj(segs.first().and_then(|s| s.get("departure")));
    let last = obj(segs.last().and_then(|s| s.get("arrival")));
    let seg_of = |s: &&Value| Seg { lands: str_of(obj(s.get("arrival")).get("iataCode")), arrive_at: str_of(obj(s.get("arrival")).get("at")), depart_at: str_of(obj(s.get("departure")).get("at")) };
    Leg {
        depart_at: str_of(first.get("at")),
        arrive_at: str_of(last.get("at")),
        stops: segs.len().saturating_sub(1) as i64,
        minutes: iso_minutes(obj(itin).get("duration")),
        layovers: layovers_of(&segs.iter().map(seg_of).collect::<Vec<_>>()),
    }
}

/// Whether every traveller has a checked bag on every segment; `None` when the offer does not say.
fn amadeus_checked_bags(offer: &Value) -> Option<bool> {
    let segs: Vec<&Value> = arr(offer.get("travelerPricings")).iter().flat_map(|t| arr(obj(Some(t)).get("fareDetailsBySegment"))).map(|s| obj(Some(s))).collect();
    if segs.is_empty() || segs.iter().any(|s| s.get("includedCheckedBags").is_none()) {
        return None;
    }
    let zero = zero();
    Some(segs.iter().all(|s| {
        let bags = obj(s.get("includedCheckedBags"));
        number(coalesce(bags.get("quantity"), Some(&zero))) > 0.0 || number(coalesce(bags.get("weight"), Some(&zero))) > 0.0
    }))
}

fn cabin_of(cabin: &str) -> &'static str {
    match cabin {
        "premium_economy" => "PREMIUM_ECONOMY",
        "business" => "BUSINESS",
        "first" => "FIRST",
        _ => "ECONOMY",
    }
}

impl TravelProvider for Amadeus<'_> {
    fn id(&self) -> &'static str {
        "amadeus"
    }

    fn label(&self) -> &'static str {
        "Amadeus"
    }

    fn search_flights(&mut self, q: &FlightQuery) -> Result<Vec<FlightOffer>, TravelError> {
        // Amadeus counts by kind, not age: under 2 = infants, 2-11 = children, 12-17 pay as adults.
        let infants = q.child_ages.iter().filter(|a| **a < 2).count() as i64;
        let children = q.child_ages.iter().filter(|a| (2..=11).contains(*a)).count() as i64;
        let teens = q.child_ages.iter().filter(|a| **a >= 12).count() as i64;
        let mut params: Vec<(&str, String)> = vec![
            ("originLocationCode", search_code(&q.from, q.nearby)),
            ("destinationLocationCode", search_code(&q.to, q.nearby)),
            ("departureDate", q.depart.clone()),
            ("adults", (q.adults + teens).to_string()),
            ("travelClass", cabin_of(&q.cabin).to_string()),
            ("max", "20".into()),
        ];
        if !q.back.is_empty() {
            params.push(("returnDate", q.back.clone()));
        }
        if children > 0 {
            params.push(("children", children.to_string()));
        }
        if infants > 0 {
            params.push(("infants", infants.to_string()));
        }
        let j = self.get("/v2/shopping/flight-offers", &params)?;
        let names = obj(obj(j.get("dictionaries")).get("carriers"));
        let mut out = Vec::new();
        for raw in arr(j.get("data")) {
            let d = obj(Some(raw));
            let itins = arr(d.get("itineraries"));
            let price_of = obj(d.get("price"));
            let price = number(coalesce(price_of.get("grandTotal"), price_of.get("total")));
            if itins.is_empty() || price.is_nan() || price <= 0.0 {
                continue;
            }
            let code = or_default(str_of(arr(d.get("validatingAirlineCodes")).first()), &str_of(obj(arr(obj(itins.first()).get("segments")).first()).get("carrierCode")));
            out.push(FlightOffer {
                provider: "amadeus",
                id: str_of(d.get("id")),
                airline_name: airline_name(&code, &str_of(names.get(&code))),
                israeli: is_israeli(&code),
                airline: code,
                price,
                currency: or_default(str_of(price_of.get("currency")), "EUR"),
                out: amadeus_leg(itins.first()),
                back: truthy(itins.get(1)).then(|| amadeus_leg(itins.get(1))),
                checked_bags: amadeus_checked_bags(d),
            });
        }
        Ok(out)
    }

    fn search_stays(&mut self, q: &StayQuery) -> Result<Vec<StayOffer>, TravelError> {
        let city = self.city_code(&q.city)?;
        let hotels = self.get("/v1/reference-data/locations/hotels/by-city", &[("cityCode", city)])?;
        let ids: Vec<String> = arr(hotels.get("data")).iter().map(|h| str_of(obj(Some(h)).get("hotelId"))).filter(|s| !s.is_empty()).take(20).collect();
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let j = self.get("/v3/shopping/hotel-offers", &[("hotelIds", ids.join(",")), ("adults", q.guests.to_string()), ("checkInDate", q.checkin.clone()), ("checkOutDate", q.checkout.clone())])?;
        let nights = nights_between(&q.checkin, &q.checkout);
        let mut out = Vec::new();
        for raw in arr(j.get("data")) {
            let d = obj(Some(raw));
            let offer = obj(arr(d.get("offers")).first());
            let price = number(obj(offer.get("price")).get("total"));
            if price.is_nan() || price <= 0.0 {
                continue;
            }
            let hotel = obj(d.get("hotel"));
            out.push(StayOffer {
                provider: "amadeus",
                id: or_default(str_of(hotel.get("hotelId")), &str_of(offer.get("id"))),
                name: or_default(str_of(hotel.get("name")), &str_of(hotel.get("hotelId"))),
                price,
                currency: or_default(str_of(obj(offer.get("price")).get("currency")), "EUR"),
                nights,
            });
        }
        Ok(out)
    }
}

// ---- Duffel ----

/// The Duffel adapter: the user's own access token; it only searches.
pub struct Duffel<'a> {
    token: String,
    http: &'a mut dyn HttpFetch,
}

/// One slice of an offer request: `(origin, destination, departure_date)`.
type Slice = (String, String, String);

fn duffel_leg(slice: &Value) -> Leg {
    let s = obj(Some(slice));
    let segs: Vec<&Value> = arr(s.get("segments")).iter().map(|g| obj(Some(g))).collect();
    let seg_of = |g: &&Value| Seg { lands: str_of(obj(g.get("destination")).get("iata_code")), arrive_at: str_of(g.get("arriving_at")), depart_at: str_of(g.get("departing_at")) };
    Leg {
        depart_at: str_of(segs.first().and_then(|g| g.get("departing_at"))),
        arrive_at: str_of(segs.last().and_then(|g| g.get("arriving_at"))),
        stops: segs.len().saturating_sub(1) as i64,
        minutes: iso_minutes(s.get("duration")),
        layovers: layovers_of(&segs.iter().map(seg_of).collect::<Vec<_>>()),
    }
}

/// Whether every passenger has a checked bag on every segment; `None` when the offer does not list the baggages.
fn duffel_checked_bags(slices: &[Value]) -> Option<bool> {
    let pax: Vec<&Value> = slices.iter().flat_map(|sl| arr(obj(Some(sl)).get("segments"))).flat_map(|g| arr(obj(Some(g)).get("passengers"))).map(|p| obj(Some(p))).collect();
    if pax.is_empty() || pax.iter().any(|p| !matches!(p.get("baggages"), Some(Value::Arr(_)))) {
        return None;
    }
    let zero = zero();
    Some(pax.iter().all(|p| {
        arr(p.get("baggages")).iter().any(|b| {
            let b = obj(Some(b));
            str_of(b.get("type")) == "checked" && number(coalesce(b.get("quantity"), Some(&zero))) > 0.0
        })
    }))
}

impl<'a> Duffel<'a> {
    /// Makes the adapter.
    pub fn new(token: impl Into<String>, http: &'a mut dyn HttpFetch) -> Duffel<'a> {
        Duffel { token: token.into(), http }
    }

    fn offer_request(&mut self, slices: &[Slice], adults: i64, child_ages: &[i64], cabin: &str) -> Result<Vec<Value>, TravelError> {
        let slices_v = slices.iter().map(|(o, d, day)| Value::Obj(vec![("origin".into(), Value::text(o)), ("destination".into(), Value::text(d)), ("departure_date".into(), Value::text(day))]));
        let mut pax: Vec<Value> = (0..adults.max(0)).map(|_| Value::Obj(vec![("type".into(), Value::text("adult"))])).collect();
        pax.extend(child_ages.iter().map(|a| Value::Obj(vec![("age".into(), Value::number(*a as f64))])));
        let data = Value::Obj(vec![("slices".into(), Value::Arr(slices_v.collect())), ("passengers".into(), Value::Arr(pax)), ("cabin_class".into(), Value::text(cabin))]);
        let body = Value::Obj(vec![("data".into(), data)]).write();
        let req = HttpRequest {
            url: format!("{DUFFEL_URL}/air/offer_requests?return_offers=true&supplier_timeout=15000"),
            method: "POST",
            headers: vec![header("Authorization", &format!("Bearer {}", self.token)), header("Duffel-Version", "v2"), header("Content-Type", "application/json"), header("Accept", "application/json")],
            body: Some(body),
        };
        let res = send(self.http, &req)?;
        if !is_ok(res.status) {
            let j = json_or_null(&res);
            let err = obj(arr(obj(Some(&j)).get("errors")).first());
            let message = str_of(err.get("message"));
            let message = if message.is_empty() { String::new() } else { format!(" ({})", js::head(&message, 160)) };
            return Err(TravelError::new(
                "http",
                if res.status == 401 {
                    "Duffel refused the token (check it in Settings › Travel).".to_string()
                } else {
                    format!("Duffel: {}{}.", or_default(str_of(err.get("title")), &format!("HTTP {}", res.status)), message)
                },
            ));
        }
        let j = Value::parse(&res.body).ok_or_else(|| TravelError::new("http", "Duffel sent an answer that is not JSON."))?;
        Ok(arr(obj(obj(Some(&j)).get("data")).get("offers")).to_vec())
    }

    /// All the legs `(from, to, date)` of a multi-city trip as one ticket: the cheapest offer as `(price, currency, airline name)`.
    ///
    /// # Errors
    /// A [`TravelError`] when Duffel refuses or fails.
    pub fn search_multi_city(&mut self, legs: &[(String, String, String)], adults: i64, child_ages: &[i64], cabin: &str) -> Result<Option<(f64, String, String)>, TravelError> {
        let data = self.offer_request(legs, adults, child_ages, cabin)?;
        let mut best: Option<(f64, String, String)> = None;
        for raw in &data {
            let d = obj(Some(raw));
            let price = number(d.get("total_amount"));
            if arr(d.get("slices")).len() != legs.len() || price.is_nan() || price <= 0.0 || best.as_ref().is_some_and(|b| b.0 <= price) {
                continue;
            }
            let owner = obj(d.get("owner"));
            best = Some((price, or_default(str_of(d.get("total_currency")), "USD"), airline_name(&str_of(owner.get("iata_code")), &str_of(owner.get("name")))));
        }
        Ok(best)
    }
}

impl TravelProvider for Duffel<'_> {
    fn id(&self) -> &'static str {
        "duffel"
    }

    fn label(&self) -> &'static str {
        "Duffel"
    }

    fn search_flights(&mut self, q: &FlightQuery) -> Result<Vec<FlightOffer>, TravelError> {
        let from = search_code(&q.from, q.nearby);
        let to = search_code(&q.to, q.nearby);
        let mut slices: Vec<Slice> = vec![(from.clone(), to.clone(), q.depart.clone())];
        if !q.back.is_empty() {
            slices.push((to, from, q.back.clone()));
        }
        let offers = self.offer_request(&slices, q.adults, &q.child_ages, &q.cabin)?;
        let mut out = Vec::new();
        for raw in &offers {
            let d = obj(Some(raw));
            let slices_out = arr(d.get("slices"));
            let price = number(d.get("total_amount"));
            if slices_out.is_empty() || price.is_nan() || price <= 0.0 {
                continue;
            }
            let owner = obj(d.get("owner"));
            let code = str_of(owner.get("iata_code"));
            out.push(FlightOffer {
                provider: "duffel",
                id: str_of(d.get("id")),
                airline_name: airline_name(&code, &str_of(owner.get("name"))),
                israeli: is_israeli(&code),
                airline: code,
                price,
                currency: or_default(str_of(d.get("total_currency")), "USD"),
                out: duffel_leg(&slices_out[0]),
                back: truthy(slices_out.get(1)).then(|| duffel_leg(&slices_out[1])),
                checked_bags: duffel_checked_bags(slices_out),
            });
        }
        out.sort_by(|a, b| a.price.partial_cmp(&b.price).unwrap_or(std::cmp::Ordering::Equal));
        out.truncate(20);
        Ok(out)
    }

    fn search_stays(&mut self, _q: &StayQuery) -> Result<Vec<StayOffer>, TravelError> {
        Err(TravelError::new("unsupported", "Duffel stays are not supported yet (it needs map coordinates); use Amadeus for hotels."))
    }
}
