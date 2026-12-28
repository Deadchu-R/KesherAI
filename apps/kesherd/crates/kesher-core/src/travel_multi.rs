//! Multi-city trips (2-5 one-way legs), ported from `packages/core/src/travel/multi-city.ts`.
//!
//! Pure library module (nothing calls it yet): cleaning the legs, warnings, search links,
//! pricing from given prices, and the summary text.

use std::cmp::Ordering;
use std::collections::HashSet;

use kesher_base::js;
use kesher_base::json::Value;

/// The fewest legs a trip may have.
pub const MIN_LEGS: usize = 2;
/// The most legs a trip may have.
pub const MAX_LEGS: usize = 5;

/// Error kind raised by travel checks and searches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TravelErrorKind {
    BadInput,
    Http,
}

impl TravelErrorKind {
    pub fn as_str(self) -> &'static str {
        match self {
            TravelErrorKind::BadInput => "bad-input",
            TravelErrorKind::Http => "http",
        }
    }
}

/// An error with a kind matching TypeScript's `TravelError`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TravelError {
    pub kind: TravelErrorKind,
    pub message: String,
}

impl TravelError {
    pub fn bad_input(message: impl Into<String>) -> Self {
        Self { kind: TravelErrorKind::BadInput, message: message.into() }
    }

    pub fn http(message: impl Into<String>) -> Self {
        Self { kind: TravelErrorKind::Http, message: message.into() }
    }
}

impl std::fmt::Display for TravelError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for TravelError {}

/// One leg of a multi-city trip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TripLeg {
    pub from: String,
    pub to: String,
    /// `YYYY-MM-DD`.
    pub date: String,
}

impl TripLeg {
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("from".to_string(), Value::text(&self.from)),
            ("to".to_string(), Value::text(&self.to)),
            ("date".to_string(), Value::text(&self.date)),
        ])
    }
}

/// Why the user should look twice before buying.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MultiWarning {
    SeparateTickets,
    SameDay,
    SurfaceGap,
    MissingPrice,
}

impl MultiWarning {
    pub fn as_str(self) -> &'static str {
        match self {
            MultiWarning::SeparateTickets => "separate-tickets",
            MultiWarning::SameDay => "same-day",
            MultiWarning::SurfaceGap => "surface-gap",
            MultiWarning::MissingPrice => "missing-price",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "separate-tickets" => Some(MultiWarning::SeparateTickets),
            "same-day" => Some(MultiWarning::SameDay),
            "surface-gap" => Some(MultiWarning::SurfaceGap),
            "missing-price" => Some(MultiWarning::MissingPrice),
            _ => None,
        }
    }

    fn text(self) -> &'static str {
        match self {
            MultiWarning::SeparateTickets => {
                "the total is of separate one-way tickets: a late or cancelled flight does not protect the next one, and bags are paid and checked in again for each"
            }
            MultiWarning::SameDay => "two legs are on the same day: check there is enough time between them",
            MultiWarning::SurfaceGap => "a leg starts somewhere other than where the one before ended: the user gets there on their own",
            MultiWarning::MissingPrice => "some legs have no price, so there is no total",
        }
    }
}

/// The fields of `FlightRow` read by `price_multi_city`.
#[derive(Debug, Clone, PartialEq)]
pub struct FlightRow {
    pub source: String,
    pub airline: String,
    pub stops: i64,
    pub price: f64,
    pub currency: String,
    pub ils: Option<f64>,
    pub url: Option<String>,
}

/// A leg with its cheapest price, when one was found.
#[derive(Debug, Clone, PartialEq)]
pub struct PricedLeg {
    pub from: String,
    pub to: String,
    pub date: String,
    /// USD.
    pub price: Option<f64>,
    pub ils: Option<f64>,
    pub airline: Option<String>,
    pub source: Option<String>,
    pub url: Option<String>,
    pub stops: Option<i64>,
    /// Why there is no price (safe to show).
    pub error: Option<String>,
}

impl PricedLeg {
    pub fn to_value(&self) -> Value {
        let mut fields = vec![
            ("from".to_string(), Value::text(&self.from)),
            ("to".to_string(), Value::text(&self.to)),
            ("date".to_string(), Value::text(&self.date)),
        ];
        if let Some(p) = self.price {
            fields.push(("price".to_string(), Value::number(p)));
        }
        if let Some(ils) = self.ils {
            fields.push(("ils".to_string(), Value::number(ils)));
        }
        if let Some(airline) = &self.airline {
            fields.push(("airline".to_string(), Value::text(airline)));
        }
        if let Some(source) = &self.source {
            fields.push(("source".to_string(), Value::text(source)));
        }
        if let Some(stops) = self.stops {
            fields.push(("stops".to_string(), Value::number(stops as f64)));
        }
        if let Some(url) = &self.url {
            fields.push(("url".to_string(), Value::text(url)));
        }
        if let Some(error) = &self.error {
            fields.push(("error".to_string(), Value::text(error)));
        }
        Value::Obj(fields)
    }
}

/// All the legs as one ticket (Duffel `slices`).
#[derive(Debug, Clone, PartialEq)]
pub struct SingleTicket {
    pub price: f64,
    pub currency: String,
    pub airline: String,
}

impl SingleTicket {
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("price".to_string(), Value::number(self.price)),
            ("currency".to_string(), Value::text(&self.currency)),
            ("airline".to_string(), Value::text(&self.airline)),
        ])
    }
}

/// One search site in [`MultiCityLink`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MultiCitySite {
    Google,
    Skyscanner,
    Kayak,
}

impl MultiCitySite {
    pub fn as_str(self) -> &'static str {
        match self {
            MultiCitySite::Google => "google",
            MultiCitySite::Skyscanner => "skyscanner",
            MultiCitySite::Kayak => "kayak",
        }
    }
}

/// A link to one site's own multi-city search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MultiCityLink {
    pub site: MultiCitySite,
    pub url: String,
}

impl MultiCityLink {
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("site".to_string(), Value::text(self.site.as_str())),
            ("url".to_string(), Value::text(&self.url)),
        ])
    }
}

/// What a multi-city search gives.
#[derive(Debug, Clone, PartialEq)]
pub struct MultiCityResult {
    pub legs: Vec<PricedLeg>,
    pub adults: f64,
    /// The sum of the legs in USD, only when every leg has a price.
    pub total: Option<f64>,
    pub total_ils: Option<f64>,
    pub ticket: Option<SingleTicket>,
    pub warnings: Vec<MultiWarning>,
    pub links: Vec<MultiCityLink>,
    pub errors: Vec<String>,
    pub fetched_at: f64,
}

impl MultiCityResult {
    pub fn to_value(&self) -> Value {
        let mut fields = vec![
            ("multi".to_string(), Value::Bool(true)),
            ("legs".to_string(), Value::Arr(self.legs.iter().map(PricedLeg::to_value).collect())),
            ("adults".to_string(), Value::number(self.adults)),
        ];
        if let Some(total) = self.total {
            fields.push(("total".to_string(), Value::number(total)));
        }
        if let Some(total_ils) = self.total_ils {
            fields.push(("totalIls".to_string(), Value::number(total_ils)));
        }
        if let Some(ticket) = &self.ticket {
            fields.push(("ticket".to_string(), ticket.to_value()));
        }
        fields.push(("warnings".to_string(), Value::Arr(self.warnings.iter().map(|w| Value::text(w.as_str())).collect())));
        fields.push(("links".to_string(), Value::Arr(self.links.iter().map(MultiCityLink::to_value).collect())));
        fields.push(("errors".to_string(), Value::Arr(self.errors.iter().map(Value::text).collect())));
        fields.push(("fetchedAt".to_string(), Value::number(self.fetched_at)));
        Value::Obj(fields)
    }
}

/// What pricing one leg returned.
#[derive(Debug, Clone, PartialEq)]
pub struct LegQuote {
    pub rows: Vec<FlightRow>,
    pub errors: Vec<String>,
}

/// Why a leg or ticket callback failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CallError {
    Travel(TravelError),
    Other(String),
}

/// JavaScript's `Math.round(x)`: ties toward `+Infinity`, preserving `-0.0`.
fn js_round(x: f64) -> f64 {
    if x.is_nan() || x.is_infinite() || x == 0.0 {
        return x;
    }
    if (-0.5..0.0).contains(&x) {
        return -0.0;
    }
    let f = x.floor();
    if x - f < 0.5 { f } else { f + 1.0 }
}

/// Formats a number as JavaScript's `String(x)` does for finite values (and `NaN`/`Infinity`/`-Infinity`).
fn js_number(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x.is_infinite() {
        return if x.is_sign_negative() { "-Infinity".to_string() } else { "Infinity".to_string() };
    }
    match Value::number(x) {
        Value::Num(s) => s,
        _ => "NaN".to_string(),
    }
}

/// JavaScript's `String(v ?? "")` for JSON values.
fn js_string(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        Value::Num(n) => {
            if let Ok(x) = n.parse::<f64>() {
                js_number(x)
            } else {
                n.clone()
            }
        }
        Value::Str(s) => s.clone(),
        Value::Arr(items) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                other => js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Obj(_) => "[object Object]".to_string(),
    }
}

/// JavaScript truthiness for a JSON value.
fn js_truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(n) => n.parse::<f64>().is_ok_and(|x| x != 0.0 && !x.is_nan()),
        Value::Str(s) => !s.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

/// ECMAScript `encodeURIComponent`.
pub fn encode_uri_component(s: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        let keep = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')');
        if keep {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
    }
    out
}

fn is_leap_year(year: u32) -> bool {
    (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400)
}

/// Matches `/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(\`${date}T00:00:00Z\`))` in V8.
///
/// Note: V8 rejects out-of-range months (`00`, `13`+) and days (`00`, `32`+), and accepts dates like
/// `2027-02-29` by rolling over to March 1.
fn is_valid_js_date(date: &str) -> bool {
    let b = date.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let digits = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
    if !digits(0..4) || !digits(5..7) || !digits(8..10) {
        return false;
    }
    let year: u32 = date[0..4].parse().unwrap_or(0);
    let month: u32 = date[5..7].parse().unwrap_or(0);
    let day: u32 = date[8..10].parse().unwrap_or(0);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return false;
    }
    // Check if calendar month length applies in non-V8 contexts? Wait: V8 actually rolls over Feb 29/30/31
    // and Apr 31 in `Date.parse("YYYY-MM-DDT00:00:00Z")`! Keep exact V8 parity.
    let _ = (year, is_leap_year(year));
    true
}

/// Checks the legs of a multi-city trip.
///
/// `raw` is a JSON value expected to be an array of `{ from, to, date }` (`depart` is read when `date` is absent/null);
/// `from` of the first leg may be left out and defaults to `origin`.
/// `today` is `"YYYY-MM-DD"`; no leg may be earlier.
pub fn clean_legs(raw: &Value, origin: &str, today: &str) -> Result<Vec<TripLeg>, TravelError> {
    let Value::Arr(entries) = raw else {
        return Err(TravelError::bad_input(format!("legs must be {MIN_LEGS} to {MAX_LEGS} flights ({{ from, to, date }}).")));
    };
    if entries.len() < MIN_LEGS || entries.len() > MAX_LEGS {
        return Err(TravelError::bad_input(format!("legs must be {MIN_LEGS} to {MAX_LEGS} flights ({{ from, to, date }}).")));
    }
    let mut previous = today.to_string();
    let mut out = Vec::with_capacity(entries.len());
    for (i, entry) in entries.iter().enumerate() {
        let get = |k: &str| match entry {
            Value::Obj(_) | Value::Arr(_) => entry.get(k),
            _ => None,
        };
        let code = |raw_val: String, what: &str| -> Result<String, TravelError> {
            let c = js::trim(&raw_val).to_uppercase();
            if c.len() != 3 || !c.bytes().all(|b| b.is_ascii_uppercase()) {
                return Err(TravelError::bad_input(format!("leg {}: {what} must be a 3-letter airport code.", i + 1)));
            }
            Ok(c)
        };
        let from_val = get("from");
        let from_raw = match from_val {
            Some(v) if js_truthy(v) => js_string(v),
            _ if i == 0 => origin.to_string(),
            _ => String::new(),
        };
        let from = code(from_raw, "from")?;
        let to_raw = get("to").map(js_string).unwrap_or_default();
        let to = code(to_raw, "to")?;
        if from == to {
            return Err(TravelError::bad_input(format!("leg {}: from and to are the same.", i + 1)));
        }
        let date_val = match get("date") {
            Some(Value::Null) | None => get("depart"),
            Some(v) => Some(v),
        };
        let date = js::trim(&date_val.map(js_string).unwrap_or_default()).to_string();
        if !is_valid_js_date(&date) {
            return Err(TravelError::bad_input(format!("leg {}: date must be like 2027-03-12.", i + 1)));
        }
        if date < previous {
            return Err(TravelError::bad_input(if i == 0 {
                "leg 1: the date is in the past.".to_string()
            } else {
                format!("leg {} is before leg {}: put the legs in date order.", i + 1, i)
            }));
        }
        previous = date.clone();
        out.push(TripLeg { from, to, date });
    }
    Ok(out)
}

/// The warnings a set of priced legs calls for.
pub fn multi_warnings(legs: &[PricedLeg]) -> Vec<MultiWarning> {
    let mut out = vec![MultiWarning::SeparateTickets];
    if legs.windows(2).any(|w| w[1].date == w[0].date) {
        out.push(MultiWarning::SameDay);
    }
    if legs.windows(2).any(|w| w[1].from != w[0].to) {
        out.push(MultiWarning::SurfaceGap);
    }
    if legs.iter().any(|l| l.price.is_none()) {
        out.push(MultiWarning::MissingPrice);
    }
    out
}

/// The sites' own multi-city searches (https links to Google Flights, Skyscanner and Kayak).
pub fn multi_city_links(legs: &[TripLeg], adults: f64) -> Vec<MultiCityLink> {
    let leg_words: Vec<String> = legs.iter().map(|l| format!("from {} to {} on {}", l.from, l.to, l.date)).collect();
    let adults_suffix = if adults > 1.0 { format!(", {} adults", js_number(adults)) } else { String::new() };
    let text = format!("Flights {}{}", leg_words.join(", then "), adults_suffix);
    let adults_s = js_number(adults);
    let sky_path: Vec<String> = legs.iter().map(|l| format!("{}/{}/{}", l.from.to_lowercase(), l.date, l.to.to_lowercase())).collect();
    let kayak_path: Vec<String> = legs.iter().map(|l| format!("{}-{}/{}", l.from, l.to, l.date)).collect();
    vec![
        MultiCityLink {
            site: MultiCitySite::Google,
            url: format!("https://www.google.com/travel/flights?q={}&curr=USD&hl=en", encode_uri_component(&text)),
        },
        MultiCityLink {
            site: MultiCitySite::Skyscanner,
            url: format!("https://www.skyscanner.com/transport/d/{}?adultsv2={adults_s}&currency=USD", sky_path.join("/")),
        },
        MultiCityLink {
            site: MultiCitySite::Kayak,
            url: format!("https://www.kayak.com/flights/{}/{adults_s}adults?sort=price_a&currency=USD", kayak_path.join("/")),
        },
    ]
}

/// Options for [`price_multi_city`].
pub struct PriceOptions<'a> {
    pub adults: f64,
    pub price_leg: &'a mut dyn FnMut(&TripLeg) -> Result<LegQuote, CallError>,
    pub ticket: Option<&'a mut dyn FnMut(&[TripLeg]) -> Result<Option<SingleTicket>, CallError>>,
    pub ils_per_usd: Option<f64>,
    pub aborted: &'a mut dyn FnMut() -> bool,
    pub now: &'a mut dyn FnMut() -> f64,
}

/// Prices a trip: each leg as a one-way (in order), and when given, all legs as one ticket.
pub fn price_multi_city(legs: &[TripLeg], opts: PriceOptions<'_>) -> Result<MultiCityResult, TravelError> {
    let mut errors: Vec<String> = Vec::new();
    let mut priced: Vec<PricedLeg> = Vec::with_capacity(legs.len());
    let usd = |r: &FlightRow| -> Option<f64> {
        if r.currency == "USD" {
            Some(r.price)
        } else if let (Some(ils), Some(rate)) = (r.ils, opts.ils_per_usd) {
            if rate != 0.0 && !rate.is_nan() {
                Some(js_round((ils / rate) * 100.0) / 100.0)
            } else {
                None
            }
        } else {
            None
        }
    };
    for leg in legs {
        if (opts.aborted)() {
            return Err(TravelError::http("The search was stopped."));
        }
        match (opts.price_leg)(leg) {
            Ok(got) => {
                errors.extend(got.errors);
                let mut candidates: Vec<(&FlightRow, f64)> = got.rows.iter().filter_map(|r| usd(r).map(|p| (r, p))).collect();
                candidates.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(Ordering::Equal));
                if let Some((r, p)) = candidates.first() {
                    priced.push(PricedLeg {
                        from: leg.from.clone(),
                        to: leg.to.clone(),
                        date: leg.date.clone(),
                        price: Some(*p),
                        ils: r.ils,
                        airline: (!r.airline.is_empty()).then(|| r.airline.clone()),
                        source: Some(r.source.clone()),
                        url: r.url.as_ref().filter(|u| !u.is_empty()).cloned(),
                        stops: Some(r.stops),
                        error: None,
                    });
                } else {
                    priced.push(PricedLeg {
                        from: leg.from.clone(),
                        to: leg.to.clone(),
                        date: leg.date.clone(),
                        price: None,
                        ils: None,
                        airline: None,
                        source: None,
                        url: None,
                        stops: None,
                        error: Some("No price was found for this leg.".to_string()),
                    });
                }
            }
            Err(err) => {
                let msg = match err {
                    CallError::Travel(t) => t.message,
                    CallError::Other(_) => "The search for this leg failed.".to_string(),
                };
                priced.push(PricedLeg {
                    from: leg.from.clone(),
                    to: leg.to.clone(),
                    date: leg.date.clone(),
                    price: None,
                    ils: None,
                    airline: None,
                    source: None,
                    url: None,
                    stops: None,
                    error: Some(msg),
                });
            }
        }
    }
    let mut ticket: Option<SingleTicket> = None;
    if let Some(ticket_fn) = opts.ticket {
        match ticket_fn(legs) {
            Ok(t) => ticket = t,
            Err(CallError::Travel(t)) => errors.push(t.message),
            Err(CallError::Other(_)) => errors.push("The one-ticket price failed.".to_string()),
        }
    }
    let all_priced = priced.iter().all(|l| l.price.is_some());
    let total = all_priced.then(|| js_round(priced.iter().map(|l| l.price.unwrap()).sum::<f64>() * 100.0) / 100.0);
    let total_ils = (all_priced && priced.iter().all(|l| l.ils.is_some())).then(|| js_round(priced.iter().map(|l| l.ils.unwrap()).sum::<f64>()));
    let mut seen = HashSet::new();
    let dedup_errors: Vec<String> = errors.into_iter().filter(|e| seen.insert(e.clone())).collect();
    let warnings = multi_warnings(&priced);
    let links = multi_city_links(legs, opts.adults);
    let fetched_at = (opts.now)();
    Ok(MultiCityResult {
        legs: priced,
        adults: opts.adults,
        total,
        total_ils,
        ticket,
        warnings,
        links,
        errors: dedup_errors,
        fetched_at,
    })
}

/// The summary of a multi-city search the model reads.
pub fn multi_city_text(r: &MultiCityResult) -> String {
    let mut lines = vec![format!("Multi-city trip, {} legs, {} adult(s):", r.legs.len(), js_number(r.adults))];
    for (i, l) in r.legs.iter().enumerate() {
        let body = if let Some(price) = l.price {
            let ils_part = match l.ils {
                Some(ils) => format!(" (₪{})", js_number(ils)),
                None => String::new(),
            };
            let source = l.source.as_deref().unwrap_or("undefined");
            format!("${}{} ({source})", js_number(js_round(price)), ils_part)
        } else {
            l.error.as_deref().unwrap_or("undefined").to_string()
        };
        lines.push(format!("{}. {}→{} {}: {body}", i + 1, l.from, l.to, l.date));
    }
    if let Some(total) = r.total {
        let ils_part = match r.total_ils {
            Some(ils) => format!(" (₪{})", js_number(ils)),
            None => String::new(),
        };
        lines.push(format!("Total of separate tickets: ${}{}.", js_number(js_round(total)), ils_part));
    }
    if let Some(ticket) = &r.ticket {
        lines.push(format!("One ticket for all legs (Duffel): {} {}, {}.", js_number(js_round(ticket.price)), ticket.currency, ticket.airline));
    }
    let warning_list: Vec<&str> = r.warnings.iter().map(|w| w.text()).collect();
    lines.push(format!("Tell the user: {}.", warning_list.join("; ")));
    let link_list: Vec<&str> = r.links.iter().map(|l| l.url.as_str()).collect();
    lines.push(format!("The sites' multi-city searches (check the legs there): {}", link_list.join(" ")));
    if !r.errors.is_empty() {
        lines.push(format!("Problems: {}", r.errors.join("; ")));
    }
    lines.push("You only search: never book or pay.".to_string());
    lines.join("\n")
}
