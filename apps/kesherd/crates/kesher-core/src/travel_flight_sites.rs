//! Flights from the public search sites (Google Flights, Skyscanner, Kayak): the search links, the rows read from a
//! results page, the airline-API offers as rows, the merge of every source and the text for the model. A library
//! nothing calls yet; the same as `packages/core/src/travel/flight-sites.ts`, texts and key order included.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::LazyLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{head, len, one_space, pattern, trim};
use kesher_base::json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlightSite {
    Google,
    Skyscanner,
    Kayak,
}

pub const FLIGHT_SITES: [FlightSite; 3] = [FlightSite::Google, FlightSite::Skyscanner, FlightSite::Kayak];

impl FlightSite {
    pub fn key(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::Skyscanner => "skyscanner",
            Self::Kayak => "kayak",
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        FLIGHT_SITES.into_iter().find(|s| s.key() == key)
    }

    fn hosts(self) -> &'static [&'static str] {
        match self {
            Self::Google => &["google.com"],
            Self::Skyscanner => &["skyscanner.com", "skyscanner.net"],
            Self::Kayak => &["kayak.com"],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlightSource {
    Amadeus,
    Duffel,
    Travelpayouts,
    Site(FlightSite),
}

impl FlightSource {
    pub fn key(self) -> &'static str {
        match self {
            Self::Amadeus => "amadeus",
            Self::Duffel => "duffel",
            Self::Travelpayouts => "travelpayouts",
            Self::Site(site) => site.key(),
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        match key {
            "amadeus" => Some(Self::Amadeus),
            "duffel" => Some(Self::Duffel),
            "travelpayouts" => Some(Self::Travelpayouts),
            _ => FlightSite::from_key(key).map(Self::Site),
        }
    }
}

/// `sourceName`: the source's name for people.
pub fn source_name(source: FlightSource) -> &'static str {
    match source {
        FlightSource::Amadeus => "Amadeus",
        FlightSource::Duffel => "Duffel",
        FlightSource::Travelpayouts => "Travelpayouts",
        FlightSource::Site(FlightSite::Google) => "Google Flights",
        FlightSource::Site(FlightSite::Skyscanner) => "Skyscanner",
        FlightSource::Site(FlightSite::Kayak) => "Kayak",
    }
}

#[derive(Clone, Debug)]
pub struct FlightQuery {
    pub from: String,
    pub to: String,
    pub depart: String,
    pub back: Option<String>,
    pub adults: u32,
    pub cabin: String,
    pub child_ages: Vec<u32>,
    pub nearby: bool,
}

impl FlightQuery {
    /// Reads the query as the TypeScript writes it (`return` is the back date).
    pub fn from_value(v: &Value) -> Option<Self> {
        let text = |key: &str| v.get(key).and_then(Value::as_str).map(str::to_owned);
        let ages = match v.get("childAges") {
            Some(Value::Arr(items)) => items.iter().filter_map(|a| a.as_f64()).map(|a| a as u32).collect(),
            _ => Vec::new(),
        };
        Some(Self {
            from: text("from")?,
            to: text("to")?,
            depart: text("depart")?,
            back: text("return").filter(|d| !d.is_empty()),
            adults: v.get("adults")?.as_f64()? as u32,
            cabin: text("cabin")?,
            child_ages: ages,
            nearby: matches!(v.get("nearby"), Some(Value::Bool(true))),
        })
    }
}

#[derive(Clone, Debug)]
pub struct FlightSiteLink {
    pub site: FlightSite,
    pub url: String,
}

impl FlightSiteLink {
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![("site".into(), Value::text(self.site.key())), ("url".into(), Value::text(self.url.clone()))])
    }
}

/// One direction of a row; unknown parts are left out.
#[derive(Clone, Debug, Default)]
pub struct RowLeg {
    pub depart: Option<String>,
    pub arrive: Option<String>,
    pub stops: f64,
    pub minutes: Option<f64>,
    pub layovers: Option<Vec<Value>>,
}

impl RowLeg {
    pub fn from_value(v: &Value) -> Option<Self> {
        let text = |key: &str| v.get(key).and_then(Value::as_str).map(str::to_owned);
        Some(Self {
            depart: text("depart"),
            arrive: text("arrive"),
            stops: v.get("stops")?.as_f64()?,
            minutes: v.get("minutes").and_then(Value::as_f64),
            layovers: match v.get("layovers") {
                Some(Value::Arr(items)) => Some(items.clone()),
                _ => None,
            },
        })
    }

    pub fn to_value(&self) -> Value {
        let mut m: Vec<(String, Value)> = Vec::new();
        if let Some(d) = &self.depart {
            m.push(("depart".into(), Value::text(d.clone())));
        }
        if let Some(a) = &self.arrive {
            m.push(("arrive".into(), Value::text(a.clone())));
        }
        m.push(("stops".into(), Value::number(self.stops)));
        if let Some(x) = self.minutes {
            m.push(("minutes".into(), Value::number(x)));
        }
        if let Some(l) = &self.layovers {
            m.push(("layovers".into(), Value::Arr(l.clone())));
        }
        Value::Obj(m)
    }
}

const ROW_KEYS: [&str; 11] = ["id", "source", "airline", "israeli", "out", "back", "price", "currency", "ils", "bags", "url"];

/// One flight option from any source. `order` is the order its keys are written in (the TypeScript's object order).
#[derive(Clone, Debug)]
pub struct FlightRow {
    pub id: String,
    pub source: FlightSource,
    pub airline: String,
    pub israeli: Option<bool>,
    pub out: RowLeg,
    pub back: Option<RowLeg>,
    pub price: f64,
    pub currency: String,
    pub ils: Option<f64>,
    pub bags: Option<bool>,
    pub url: Option<String>,
    pub order: Vec<&'static str>,
}

impl FlightRow {
    pub fn from_value(v: &Value) -> Option<Self> {
        let Value::Obj(members) = v else { return None };
        let order = members.iter().filter_map(|(k, _)| ROW_KEYS.into_iter().find(|n| n == k)).collect();
        let boolean = |key: &str| match v.get(key) {
            Some(Value::Bool(b)) => Some(*b),
            _ => None,
        };
        Some(Self {
            id: v.get("id")?.as_str()?.to_owned(),
            source: FlightSource::from_key(v.get("source")?.as_str()?)?,
            airline: v.get("airline")?.as_str()?.to_owned(),
            israeli: boolean("israeli"),
            out: RowLeg::from_value(v.get("out")?)?,
            back: v.get("back").and_then(RowLeg::from_value),
            price: v.get("price")?.as_f64()?,
            currency: v.get("currency")?.as_str()?.to_owned(),
            ils: v.get("ils").and_then(Value::as_f64),
            bags: boolean("bags"),
            url: v.get("url").and_then(Value::as_str).map(str::to_owned),
            order,
        })
    }

    pub fn to_value(&self) -> Value {
        let mut m = Vec::new();
        for key in &self.order {
            let value = match *key {
                "id" => Some(Value::text(self.id.clone())),
                "source" => Some(Value::text(self.source.key())),
                "airline" => Some(Value::text(self.airline.clone())),
                "israeli" => self.israeli.map(Value::Bool),
                "out" => Some(self.out.to_value()),
                "back" => self.back.as_ref().map(RowLeg::to_value),
                "price" => Some(Value::number(self.price)),
                "currency" => Some(Value::text(self.currency.clone())),
                "ils" => self.ils.map(Value::number),
                "bags" => self.bags.map(Value::Bool),
                "url" => self.url.clone().map(Value::text),
                _ => None,
            };
            if let Some(value) = value {
                m.push(((*key).to_owned(), value));
            }
        }
        Value::Obj(m)
    }
}

/// What a private browser read of a page gives (the part the extractor uses).
#[derive(Clone, Debug)]
pub struct PageRead {
    pub url: String,
    pub text: String,
}

// ---------- small JavaScript helpers ----------

/// A JavaScript `\s` as an explicit class (not Rust's, which has U+0085 and not U+FEFF).
const SPACE: &str = r"\t\n\x0B\f\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

fn js_pattern(source: &str, any_case: bool) -> RegexMatcher {
    pattern(&source.replace("{J}", SPACE), any_case)
}

fn is_match(re: &RegexMatcher, text: &str) -> bool {
    re.is_match(text.as_bytes()).unwrap_or(false)
}

fn groups(caps: &<RegexMatcher as Matcher>::Captures, text: &str) -> Vec<Option<String>> {
    (0..caps.len()).map(|i| caps.get(i).and_then(|m| text.get(m.start()..m.end())).map(str::to_owned)).collect()
}

fn captures(re: &RegexMatcher, text: &str) -> Option<Vec<Option<String>>> {
    let mut caps = re.new_captures().ok()?;
    if !re.captures(text.as_bytes(), &mut caps).ok()? {
        return None;
    }
    Some(groups(&caps, text))
}

fn captures_all(re: &RegexMatcher, text: &str) -> Vec<Vec<Option<String>>> {
    let Ok(mut caps) = re.new_captures() else { return Vec::new() };
    let mut all = Vec::new();
    let _ = re.captures_iter(text.as_bytes(), &mut caps, |c| {
        all.push(groups(c, text));
        true
    });
    all
}

/// `Number(x)` written as JavaScript writes it.
fn js_num(x: f64) -> String {
    match Value::number(x) {
        Value::Num(text) => text,
        _ => "NaN".to_owned(),
    }
}

/// `Math.round`.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn number(text: Option<&str>) -> u32 {
    text.and_then(|s| s.parse().ok()).unwrap_or(0)
}

// ---------- the links ----------

struct Metro {
    code: &'static str,
    name: &'static str,
    airports: &'static [&'static str],
}

const METRO_CITIES: [Metro; 25] = [
    Metro { code: "LON", name: "London", airports: &["LHR", "LGW", "STN", "LTN", "LCY", "SEN"] },
    Metro { code: "PAR", name: "Paris", airports: &["CDG", "ORY", "BVA"] },
    Metro { code: "ROM", name: "Rome", airports: &["FCO", "CIA"] },
    Metro { code: "MIL", name: "Milan", airports: &["MXP", "LIN", "BGY"] },
    Metro { code: "VCE", name: "Venice", airports: &["VCE", "TSF"] },
    Metro { code: "BRU", name: "Brussels", airports: &["BRU", "CRL"] },
    Metro { code: "STO", name: "Stockholm", airports: &["ARN", "BMA", "NYO"] },
    Metro { code: "OSL", name: "Oslo", airports: &["OSL", "TRF"] },
    Metro { code: "BUH", name: "Bucharest", airports: &["OTP", "BBU"] },
    Metro { code: "IST", name: "Istanbul", airports: &["IST", "SAW"] },
    Metro { code: "MOW", name: "Moscow", airports: &["SVO", "DME", "VKO"] },
    Metro { code: "DXB", name: "Dubai", airports: &["DXB", "DWC"] },
    Metro { code: "NYC", name: "New York", airports: &["JFK", "EWR", "LGA"] },
    Metro { code: "WAS", name: "Washington", airports: &["IAD", "DCA", "BWI"] },
    Metro { code: "CHI", name: "Chicago", airports: &["ORD", "MDW"] },
    Metro { code: "YTO", name: "Toronto", airports: &["YYZ", "YTZ"] },
    Metro { code: "BUE", name: "Buenos Aires", airports: &["EZE", "AEP"] },
    Metro { code: "SAO", name: "Sao Paulo", airports: &["GRU", "CGH", "VCP"] },
    Metro { code: "RIO", name: "Rio de Janeiro", airports: &["GIG", "SDU"] },
    Metro { code: "TYO", name: "Tokyo", airports: &["HND", "NRT"] },
    Metro { code: "OSA", name: "Osaka", airports: &["KIX", "ITM"] },
    Metro { code: "SEL", name: "Seoul", airports: &["ICN", "GMP"] },
    Metro { code: "BJS", name: "Beijing", airports: &["PEK", "PKX"] },
    Metro { code: "SHA", name: "Shanghai", airports: &["PVG", "SHA"] },
    Metro { code: "BKK", name: "Bangkok", airports: &["BKK", "DMK"] },
];

/// `metroOf(code)?.name`: a city code wins over an airport code that is the same.
fn metro_name(code: &str) -> Option<&'static str> {
    let up = trim(code).to_uppercase();
    METRO_CITIES
        .iter()
        .find(|c| c.code == up)
        .or_else(|| METRO_CITIES.iter().find(|c| c.airports.contains(&up.as_str())))
        .map(|c| c.name)
}

fn passengers_text(adults: u32, child_ages: &[u32]) -> String {
    let mut text = format!("{adults} adult{}", if adults == 1 { "" } else { "s" });
    if !child_ages.is_empty() {
        let ages: Vec<_> = child_ages.iter().map(u32::to_string).collect();
        text.push_str(&format!(", {} {} ({})", ages.len(), if ages.len() == 1 { "child" } else { "children" }, ages.join(", ")));
    }
    text
}

fn date_slice(date: &str, start: usize, end: usize) -> String {
    String::from_utf16_lossy(&date.encode_utf16().skip(start).take(end - start).collect::<Vec<_>>())
}

fn yymmdd(date: &str) -> String {
    date_slice(date, 2, 4) + &date_slice(date, 5, 7) + &date_slice(date, 8, 10)
}

fn encode_component(text: &str) -> String {
    use std::fmt::Write;
    let mut result = String::new();
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            result.push(char::from(b));
        } else {
            let _ = write!(result, "%{b:02X}");
        }
    }
    result
}

/// `flightSiteLinks`: the public search pages of the three sites for one query.
pub fn flight_site_links(q: &FlightQuery) -> Vec<FlightSiteLink> {
    let cabin = if q.cabin == "premium_economy" { "premiumeconomy" } else { &q.cabin };
    let back = q.back.as_deref().filter(|date| !date.is_empty());
    let place = |code: &str| if q.nearby { metro_name(code).unwrap_or(code).to_owned() } else { code.to_owned() };
    let kay = |code: &str| format!("{code}{}", if q.nearby { ",nearby" } else { "" });
    let through = back.map_or_else(String::new, |date| format!(" through {date}"));
    let google_cabin = if q.cabin == "economy" { String::new() } else { format!(" {}", q.cabin.replacen('_', " ", 1)) };
    let text = format!(
        "Flights from {} to {} on {}{through} for {}{google_cabin}",
        place(&q.from),
        place(&q.to),
        q.depart,
        passengers_text(q.adults, &q.child_ages)
    );
    let google = format!("https://www.google.com/travel/flights?q={}&curr=USD&hl=en", encode_component(&text));
    let sky_back = back.map_or_else(String::new, |date| format!("{}/", yymmdd(date)));
    let sky_kids = if q.child_ages.is_empty() {
        String::new()
    } else {
        let ages: Vec<_> = q.child_ages.iter().map(u32::to_string).collect();
        format!("&childrenv2={}", ages.join("|"))
    };
    let alts = if q.nearby { "&outboundaltsenabled=true&inboundaltsenabled=true" } else { "" };
    let skyscanner = format!(
        "https://www.skyscanner.com/transport/flights/{}/{}/{}/{sky_back}?adultsv2={}{sky_kids}&cabinclass={cabin}&currency=USD&rtn={}{alts}",
        q.from.to_lowercase(),
        q.to.to_lowercase(),
        yymmdd(&q.depart),
        q.adults,
        u8::from(back.is_some())
    );
    let kay_back = back.map_or_else(String::new, |date| format!("/{date}"));
    let kay_kids = if q.child_ages.is_empty() {
        String::new()
    } else {
        let ages: Vec<_> = q.child_ages.iter().map(|&age| if age < 2 { "1L".to_owned() } else { age.to_string() }).collect();
        format!("/children-{}", ages.join("-"))
    };
    let kay_cabin = if q.cabin == "economy" { String::new() } else { format!("/{cabin}") };
    let kayak = format!(
        "https://www.kayak.com/flights/{}-{}/{}{kay_back}/{}adults{kay_kids}{kay_cabin}?sort=price_a&currency=USD",
        kay(&q.from),
        kay(&q.to),
        q.depart,
        q.adults
    );
    FLIGHT_SITES.into_iter().zip([google, skyscanner, kayak]).map(|(site, url)| FlightSiteLink { site, url }).collect()
}

// ---------- reading a page ----------

static TIMES: LazyLock<RegexMatcher> = LazyLock::new(|| {
    js_pattern(
        r"([0-9]{1,2}:[0-9]{2})[{J}]*([ap]\.?m\.?)?[{J}]*[–—−-][{J}]*([0-9]{1,2}:[0-9]{2})[{J}]*([ap]\.?m\.?)?[{J}]*(\+[0-9])?",
        true,
    )
});
static NOT_AIRLINE: LazyLock<RegexMatcher> = LazyLock::new(|| {
    js_pattern(
        r"^(nonstop|non-stop|direct|[0-9]+ stops?|round ?trip|one ?way|best|cheapest|fastest|sponsored|ad|select|book|view deal|deal|from|per person|total|price|flight|flights|overnight|bags?){B}",
        true,
    )
});
static ROUTE: LazyLock<RegexMatcher> = LazyLock::new(|| js_pattern(r"^[A-Z]{3}[{J}]*[–—-][{J}]*[A-Z]{3}$", false));
static HOURS: LazyLock<RegexMatcher> = LazyLock::new(|| {
    js_pattern(r"([0-9]{1,2})[{J}]*(?:h|hr|hrs|hours?){B}(?:[{J}]*([0-9]{1,2})[{J}]*(?:m|min|mins|minutes?){B})?", true)
});
static MINUTES_ONLY: LazyLock<RegexMatcher> = LazyLock::new(|| js_pattern(r"^([0-9]{2,3})[{J}]*(?:m|min|mins)$", true));
static NONSTOP: LazyLock<RegexMatcher> = LazyLock::new(|| js_pattern(r"{B}(non-?stop|direct){B}", true));
static STOPS: LazyLock<RegexMatcher> = LazyLock::new(|| js_pattern(r"{B}([0-9])[{J}]*stops?{B}", true));
static HHMM: LazyLock<RegexMatcher> = LazyLock::new(|| js_pattern(r"T([0-9]{2}:[0-9]{2})", false));
static DIGIT: LazyLock<RegexMatcher> = LazyLock::new(|| js_pattern(r"[0-9]", false));
static GROUPED: LazyLock<RegexMatcher> = LazyLock::new(|| js_pattern(r"^[0-9]{1,3}(,[0-9]{3})+$", false));
static DOTTED: LazyLock<RegexMatcher> = LazyLock::new(|| js_pattern(r"^[0-9]{1,3}(\.[0-9]{3})+$", false));
static PRICE_TEXT: LazyLock<RegexMatcher> = LazyLock::new(|| {
    let amount = r"[0-9]{1,3}(?:[,.{J}][0-9]{3})*(?:[.,][0-9]{1,2})?|[0-9]+(?:[.,][0-9]{1,2})?";
    let sign = r"US\$|\$|€|£|₪|USD|EUR|GBP|ILS|NIS";
    js_pattern(&format!(r"({sign})[{{J}}]?({amount})|({amount})[{{J}}]?({sign})"), false)
});

/// `durationIn`: minutes from "3 hr 55 min", "3h 55m" or "5h", else `None`.
pub fn duration_in(line: &str) -> Option<u32> {
    if let Some(m) = captures(&HOURS, line) {
        return Some(number(m[1].as_deref()) * 60 + number(m[2].as_deref()));
    }
    captures(&MINUTES_ONLY, trim(line))?[1].as_deref()?.parse().ok()
}

/// `stopsIn`: 0 for "Nonstop" / "Direct", n for "n stops", else `None`.
pub fn stops_in(line: &str) -> Option<u32> {
    if is_match(&NONSTOP, line) {
        return Some(0);
    }
    captures(&STOPS, line)?[1].as_deref()?.parse().ok()
}

/// The non-empty trimmed lines of the page text, white space made one space.
fn page_lines(text: &str) -> Vec<String> {
    text.split('\n').map(|l| trim(&one_space(l)).to_owned()).filter(|l| !l.is_empty()).collect()
}

/// `toNumber` of the sites' number text ("1,234.50", "1.234,50", "12,5").
fn to_number(s: &str) -> Option<f64> {
    let t: String = s.chars().filter(|&c| c != '\u{202f}' && !kesher_base::js::js_space(c)).collect();
    let dot = t.rfind('.');
    let comma = t.rfind(',');
    let n = match (dot, comma) {
        (Some(d), Some(c)) if d > c => t.replace(',', ""),
        (Some(_), Some(_)) => t.replace('.', "").replacen(',', ".", 1),
        (None, Some(_)) if is_match(&GROUPED, &t) => t.replace(',', ""),
        (None, Some(_)) => t.replacen(',', ".", 1),
        (Some(_), None) if is_match(&DOTTED, &t) => t.replace('.', ""),
        _ => t,
    };
    n.parse::<f64>().ok().filter(|v| v.is_finite())
}

/// `moneyIn`: every amount with a currency sign or code in a line, in order.
fn money_in(line: &str) -> Vec<(f64, &'static str)> {
    let mut out = Vec::new();
    for m in captures_all(&PRICE_TEXT, line) {
        let amount = m[2].as_deref().or(m[3].as_deref()).and_then(to_number);
        let sign = m[1].as_deref().or(m[4].as_deref()).unwrap_or("");
        let currency = match sign {
            "$" | "US$" | "USD" => "USD",
            "€" | "EUR" => "EUR",
            "£" | "GBP" => "GBP",
            "₪" | "NIS" | "ILS" => "ILS",
            _ => continue,
        };
        if let Some(amount) = amount.filter(|a| *a > 0.0) {
            out.push((amount, currency));
        }
    }
    out
}

/// `shortId`.
fn short_id(s: &str) -> String {
    let mut h: i32 = 5381;
    for unit in s.encode_utf16() {
        h = h.wrapping_shl(5).wrapping_add(h).wrapping_add(i32::from(unit));
    }
    let mut n = h as u32;
    if n == 0 {
        return "0".to_owned();
    }
    let mut digits = Vec::new();
    while n > 0 {
        digits.push(char::from_digit(n % 36, 36).unwrap_or('0'));
        n /= 36;
    }
    digits.iter().rev().collect()
}

/// A time such as "6:10 AM" or "18:05" as "HH:MM".
fn clock(t: &str, ampm: Option<&str>) -> String {
    let (h, m) = t.split_once(':').unwrap_or((t, ""));
    let mut hh: u32 = h.parse().unwrap_or(0);
    let p = ampm.map(|a| a.to_lowercase().replace('.', ""));
    if p.as_deref() == Some("pm") && hh < 12 {
        hh += 12;
    }
    if p.as_deref() == Some("am") && hh == 12 {
        hh = 0;
    }
    format!("{hh:02}:{m}")
}

struct Leg {
    leg: RowLeg,
    airline: String,
    price: Option<(f64, &'static str)>,
}

/// `extractFlightRows`: the options of one results page, in page order, at most 12 (an option with no price is dropped).
pub fn extract_flight_rows(site: FlightSite, page: &PageRead, q: &FlightQuery, page_url: &str) -> Vec<FlightRow> {
    let lines = page_lines(&page.text);
    let starts: Vec<usize> = lines.iter().enumerate().filter(|(_, l)| is_match(&TIMES, l)).map(|(i, _)| i).collect();
    let legs: Vec<Leg> = starts
        .iter()
        .enumerate()
        .map(|(k, &at)| {
            let end = starts.get(k + 1).copied().unwrap_or(lines.len()).min(at + 12);
            let block = &lines[at..end];
            let t = captures(&TIMES, &block[0]).unwrap_or_default();
            let g = |i: usize| t.get(i).and_then(|v| v.as_deref());
            let mut leg = RowLeg {
                depart: Some(clock(g(1).unwrap_or(""), g(2))),
                arrive: Some(clock(g(3).unwrap_or(""), g(4))),
                ..RowLeg::default()
            };
            let mut stops = None;
            let mut airline = String::new();
            for (i, l) in block.iter().enumerate() {
                let stripped;
                let rest = if i == 0 {
                    stripped = match TIMES.find(l.as_bytes()) {
                        Ok(Some(m)) => format!("{}{}", &l[..m.start()], &l[m.end()..]),
                        _ => l.clone(),
                    };
                    trim(&stripped)
                } else {
                    trim(l)
                };
                if let Some(d) = duration_in(rest) {
                    if leg.minutes.is_none() {
                        leg.minutes = Some(f64::from(d));
                    }
                }
                if stops.is_none() {
                    stops = stops_in(rest);
                }
                let n = len(rest);
                if airline.is_empty()
                    && !rest.is_empty()
                    && !is_match(&DIGIT, rest)
                    && (2..=40).contains(&n)
                    && !is_match(&NOT_AIRLINE, rest)
                    && !is_match(&ROUTE, rest)
                {
                    airline = rest.to_owned();
                }
            }
            leg.stops = f64::from(stops.unwrap_or(0));
            let price = block.iter().flat_map(|l| money_in(l)).find(|m| m.0 >= 20.0);
            Leg { leg, airline, price }
        })
        .collect();
    let mut out: Vec<FlightRow> = Vec::new();
    let mut i = 0;
    while i < legs.len() {
        let a = &legs[i];
        let b = legs.get(i + 1);
        let paired = q.back.is_some() && a.price.is_none() && b.is_some_and(|b| b.price.is_some());
        let priced = if paired { b.unwrap_or(a) } else { a };
        let airline = if !a.airline.is_empty() { a.airline.clone() } else if paired { b.map(|b| b.airline.clone()).unwrap_or_default() } else { String::new() };
        if let Some((amount, currency)) = priced.price {
            let back = if paired { b.map(|b| b.leg.clone()) } else { None };
            let key = format!(
                "{airline}|{}|{}|{}|{}",
                a.leg.depart.as_deref().unwrap_or(""),
                a.leg.arrive.as_deref().unwrap_or(""),
                back.as_ref().and_then(|l| l.depart.as_deref()).unwrap_or(""),
                js_num(amount)
            );
            let id = format!("{}-{}", site.key(), short_id(&key));
            if out.len() < 12 && !out.iter().any(|r| r.id == id) {
                let mut order = vec!["id", "source", "airline", "out"];
                if back.is_some() {
                    order.push("back");
                }
                order.extend(["price", "currency", "url"]);
                out.push(FlightRow {
                    id,
                    source: FlightSource::Site(site),
                    airline,
                    israeli: None,
                    out: a.leg.clone(),
                    back,
                    price: amount,
                    currency: currency.to_owned(),
                    ils: None,
                    bags: None,
                    url: Some(page_url.to_owned()),
                    order,
                });
            }
        }
        i += if paired { 2 } else { 1 };
    }
    out
}

// ---------- the search ----------

/// The cooldown: the same address is not read again within 10 minutes.
const READ_COOLDOWN_MS: i64 = 10 * 60_000;

struct ReadCache<T> {
    entries: Vec<(String, i64, T)>,
}

impl<T: Clone> ReadCache<T> {
    fn get(&self, url: &str, now: i64) -> Option<T> {
        self.entries.iter().find(|e| e.0 == url).filter(|e| now - e.1 < READ_COOLDOWN_MS).map(|e| e.2.clone())
    }

    fn set(&mut self, url: &str, value: T, now: i64) {
        if self.entries.len() >= 50 {
            self.entries.remove(0);
        }
        match self.entries.iter_mut().find(|e| e.0 == url) {
            Some(e) => {
                e.1 = now;
                e.2 = value;
            }
            None => self.entries.push((url.to_owned(), now, value)),
        }
    }
}

/// What `FlightSiteSearch` needs: the private browser's reader, the rates, a log and the clock.
pub trait FlightSiteDeps {
    /// Whether the private browser is there (the desktop app); asked at each search.
    fn can_read(&self) -> bool;
    /// Reads one address: `Ok(None)` when there is no page, `Err` with the message when reading failed.
    fn read(&self, url: &str) -> Result<Option<PageRead>, String>;
    /// Units of `currency` per dollar (ECB), when a rate can be had.
    fn usd_to(&self, currency: &str) -> Option<f64>;
    /// Says what was read, for the browser's activity log.
    fn log(&self, _host: &str, _ok: bool, _note: &str) {}
    fn now(&self) -> i64;
}

/// What one read of the sites gives.
#[derive(Clone, Debug)]
pub struct FlightSiteResult {
    pub links: Vec<FlightSiteLink>,
    pub rows: Vec<FlightRow>,
    pub read: bool,
    pub note: String,
}

impl FlightSiteResult {
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("links".into(), Value::Arr(self.links.iter().map(FlightSiteLink::to_value).collect())),
            ("rows".into(), Value::Arr(self.rows.iter().map(FlightRow::to_value).collect())),
            ("read".into(), Value::Bool(self.read)),
            ("note".into(), Value::text(self.note.clone())),
        ])
    }
}

/// Whether an address is https, has no user or password, and is on one of the sites (or a sub-domain).
fn on_site(url: &str, hosts: &[&str]) -> bool {
    let url = url.trim_matches(|c: char| c <= ' ');
    let Some(rest) = url.get(..8).filter(|s| s.eq_ignore_ascii_case("https://")).map(|_| &url[8..]) else { return false };
    let authority = rest.split(['/', '?', '#', '\\']).next().unwrap_or("");
    if authority.contains('@') {
        return false;
    }
    let host = authority.split(':').next().unwrap_or("").to_lowercase();
    hosts.iter().any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

fn host_of(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    rest.split(['/', '?', '#']).next().unwrap_or("").split(':').next().unwrap_or("").to_lowercase()
}

/// Reads the flight sites' first results pages, once each, in the private browser.
pub struct FlightSiteSearch<D: FlightSiteDeps> {
    d: D,
    cache: RefCell<ReadCache<Vec<FlightRow>>>,
}

impl<D: FlightSiteDeps> FlightSiteSearch<D> {
    pub fn new(d: D) -> Self {
        Self { d, cache: RefCell::new(ReadCache { entries: Vec::new() }) }
    }

    pub fn can_read(&self) -> bool {
        self.d.can_read()
    }

    /// Shekels per dollar, or `None` when no rate can be had.
    pub fn ils_per_usd(&self) -> Option<f64> {
        self.d.usd_to("ILS")
    }

    /// Reads one page per wanted site, one after the other, and converts to USD.
    pub fn search(&self, q: &FlightQuery, sites: &[FlightSite], aborted: bool) -> FlightSiteResult {
        let links = flight_site_links(q);
        let reader = self.d.can_read();
        let mut rows = Vec::new();
        let mut note = if reader { "" } else { "no-browser" }.to_owned();
        let mut read = false;
        if reader {
            for l in &links {
                if !sites.contains(&l.site) {
                    continue;
                }
                if aborted {
                    if note.is_empty() {
                        note = "stopped".to_owned();
                    }
                    break;
                }
                let cached = self.cache.borrow().get(&l.url, self.d.now());
                let raw = match cached {
                    Some(raw) => raw,
                    None => {
                        let host = host_of(&l.url);
                        match self.d.read(&l.url) {
                            Ok(page) => {
                                let page = page.filter(|p| on_site(&p.url, l.site.hosts()));
                                let raw = page.as_ref().map_or_else(Vec::new, |p| extract_flight_rows(l.site, p, q, &l.url));
                                if page.is_none() && note.is_empty() {
                                    note = "blocked".to_owned();
                                }
                                let text = if raw.is_empty() { "no results read".to_owned() } else { format!("{} flights", raw.len()) };
                                self.d.log(&host, page.is_some(), &text);
                                if page.is_some() {
                                    self.cache.borrow_mut().set(&l.url, raw.clone(), self.d.now());
                                }
                                raw
                            }
                            Err(message) => {
                                note = if aborted { "stopped" } else { "error" }.to_owned();
                                self.d.log(&host, false, head(&message, 80));
                                continue;
                            }
                        }
                    }
                };
                if !raw.is_empty() {
                    read = true;
                }
                rows.extend(raw.iter().filter_map(|r| self.to_usd(r)));
            }
            if !read && note.is_empty() {
                note = "empty".to_owned();
            }
        }
        FlightSiteResult { links, rows, read, note: if read { String::new() } else { note } }
    }

    /// Converts a row whose page showed another currency to USD; a row with no rate is dropped.
    fn to_usd(&self, r: &FlightRow) -> Option<FlightRow> {
        if r.currency.is_empty() {
            return None;
        }
        let mut row = r.clone();
        row.order = vec!["id", "source", "airline", "out"];
        if r.back.is_some() {
            row.order.push("back");
        }
        row.order.extend(["url", "price", "currency"]);
        if r.currency == "USD" {
            return Some(row);
        }
        let rate = self.d.usd_to(&r.currency).filter(|rate| *rate > 0.0)?;
        row.price = js_round(r.price / rate * 100.0) / 100.0;
        row.currency = "USD".to_owned();
        Some(row)
    }
}

// ---------- offers, merge and text ----------

fn hhmm(iso: &str) -> Option<String> {
    captures(&HHMM, iso)?[1].clone()
}

fn leg_from_offer(l: &Value) -> Option<RowLeg> {
    let at = |key: &str| l.get(key).and_then(Value::as_str).and_then(hhmm);
    Some(RowLeg {
        depart: at("departAt"),
        arrive: at("arriveAt"),
        stops: l.get("stops")?.as_f64()?,
        minutes: l.get("minutes").and_then(Value::as_f64),
        layovers: match l.get("layovers") {
            Some(Value::Arr(items)) if !items.is_empty() => Some(items.clone()),
            _ => None,
        },
    })
}

/// `rowFromOffer`: an airline-API offer (as the TypeScript's `FlightOffer` JSON) as a row.
pub fn row_from_offer(o: &Value) -> Option<FlightRow> {
    let text = |key: &str| o.get(key).and_then(Value::as_str);
    let provider = text("provider")?;
    let israeli = matches!(o.get("israeli"), Some(Value::Bool(true)));
    let back = o.get("back").filter(|b| matches!(b, Value::Obj(_))).and_then(leg_from_offer);
    let mut order = vec!["id", "source", "airline"];
    if israeli {
        order.push("israeli");
    }
    order.push("out");
    if back.is_some() {
        order.push("back");
    }
    order.extend(["price", "currency"]);
    let ils = o.get("ils").and_then(Value::as_f64);
    let bags = match o.get("checkedBags") {
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    };
    if ils.is_some() {
        order.push("ils");
    }
    if bags.is_some() {
        order.push("bags");
    }
    Some(FlightRow {
        id: format!("{provider}-{}", text("id")?),
        source: FlightSource::from_key(provider)?,
        airline: trim(&format!("{} {}", text("airlineName")?, text("airline")?)).to_owned(),
        israeli: israeli.then_some(true),
        out: leg_from_offer(o.get("out")?)?,
        back,
        price: o.get("price")?.as_f64()?,
        currency: text("currency")?.to_owned(),
        ils,
        bags,
        url: None,
        order,
    })
}

fn worth(r: &FlightRow) -> f64 {
    r.ils.unwrap_or(f64::INFINITY)
}

/// The comparator of `mergeFlightRows`' sort (a NaN difference counts as 0).
fn compare(a: &FlightRow, b: &FlightRow) -> f64 {
    let d = worth(a) - worth(b);
    if d != 0.0 && !d.is_nan() {
        d
    } else if a.currency == b.currency {
        a.price - b.price
    } else {
        0.0
    }
}

/// `mergeFlightRows`: every source's rows together, cheapest first; a flight two sources both found is kept once.
pub fn merge_flight_rows(groups: &[Vec<FlightRow>], ils_per_usd: Option<f64>) -> Vec<FlightRow> {
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut merged: Vec<FlightRow> = Vec::new();
    for r in groups.iter().flatten() {
        let rate = ils_per_usd.filter(|rate| *rate != 0.0 && !rate.is_nan());
        let ils = r.ils.or_else(|| rate.filter(|_| r.currency == "USD").map(|rate| js_round(r.price * rate)));
        let mut row = r.clone();
        if ils.is_some() {
            row.ils = ils;
            if !row.order.contains(&"ils") {
                row.order.push("ils");
            }
        }
        let depart = r.out.depart.as_deref().filter(|d| !d.is_empty());
        let key = format!(
            "{}|{}|{}|{}",
            r.airline.to_lowercase(),
            r.out.depart.as_deref().unwrap_or(""),
            r.out.arrive.as_deref().unwrap_or(""),
            r.back.as_ref().and_then(|b| b.depart.as_deref()).unwrap_or("")
        );
        if let Some(&i) = depart.and_then(|_| at.get(&key)) {
            if worth(&row) < worth(&merged[i]) {
                merged[i] = row;
            }
            continue;
        }
        if depart.is_some() {
            at.insert(key, merged.len());
        }
        merged.push(row);
    }
    // A stable insertion sort: the comparator is not a total order across currencies.
    for i in 1..merged.len() {
        let mut j = i;
        while j > 0 && compare(&merged[j - 1], &merged[j]) > 0.0 {
            merged.swap(j - 1, j);
            j -= 1;
        }
    }
    merged
}

fn leg_text(l: &RowLeg) -> String {
    let mut parts: Vec<String> = Vec::new();
    match (l.depart.as_deref().filter(|d| !d.is_empty()), l.arrive.as_deref().filter(|a| !a.is_empty())) {
        (Some(d), Some(a)) => parts.push(format!("{d}-{a}")),
        (Some(d), None) => parts.push(d.to_owned()),
        _ => {}
    }
    parts.push(if l.stops == 0.0 {
        "direct".to_owned()
    } else {
        format!("{} stop{}", js_num(l.stops), if l.stops == 1.0 { "" } else { "s" })
    });
    if let Some(m) = l.minutes {
        parts.push(format!("{}h{:0>2}", js_num((m / 60.0).floor()), js_num(m % 60.0)));
    }
    parts.join(" ")
}

/// What the merged flights search gives the chat (the part the text uses).
#[derive(Clone, Debug)]
pub struct FlightRowsResult {
    pub query: FlightQuery,
    pub rows: Vec<FlightRow>,
    pub used: Vec<FlightSource>,
    pub read_note: String,
    pub errors: Vec<String>,
}

impl FlightRowsResult {
    pub fn from_value(v: &Value) -> Option<Self> {
        let list = |key: &str| match v.get(key) {
            Some(Value::Arr(items)) => Some(items.clone()),
            _ => None,
        };
        Some(Self {
            query: FlightQuery::from_value(v.get("query")?)?,
            rows: list("rows")?.iter().map(FlightRow::from_value).collect::<Option<_>>()?,
            used: list("used")?.iter().map(|s| s.as_str().and_then(FlightSource::from_key)).collect::<Option<_>>()?,
            read_note: v.get("readNote")?.as_str()?.to_owned(),
            errors: list("errors")?.iter().map(|s| s.as_str().map(str::to_owned)).collect::<Option<_>>()?,
        })
    }
}

/// `flightRowsText`: the merged search as text for the model (`max` is the most rows shown; JavaScript's `slice` rules).
pub fn flight_rows_text(r: &FlightRowsResult, max: i64) -> String {
    let q = &r.query;
    let used: Vec<_> = r.used.iter().map(|s| source_name(*s)).collect();
    let used = if used.is_empty() { "none gave prices".to_owned() } else { used.join(", ") };
    let mut lines = vec![format!(
        "Flights {} -> {}{} · {}{} · {} · sources: {used}",
        q.from,
        q.to,
        if q.nearby { " (+ nearby airports)" } else { "" },
        q.depart,
        q.back.as_ref().map_or_else(|| " one way".to_owned(), |b| format!(" to {b}")),
        passengers_text(q.adults, &q.child_ages)
    )];
    if r.rows.is_empty() {
        lines.push("No flights found.".to_owned());
    } else {
        lines.push("| # | Source | Airline | Out | Back | Price |".to_owned());
        lines.push("| - | - | - | - | - | - |".to_owned());
        let total = r.rows.len() as i64;
        let end = if max < 0 { (total + max).max(0) } else { max.min(total) } as usize;
        for (i, o) in r.rows.iter().take(end).enumerate() {
            let usd = o.currency == "USD";
            lines.push(format!(
                "| {} | {} | {}{} | {} | {} | {}{}{}{} |",
                i + 1,
                source_name(o.source),
                if o.airline.is_empty() { "-" } else { &o.airline },
                if o.israeli == Some(true) { " ★" } else { "" },
                leg_text(&o.out),
                o.back.as_ref().map_or_else(|| "-".to_owned(), leg_text),
                if usd { "$" } else { "" },
                js_num(js_round(o.price)),
                if usd { String::new() } else { format!(" {}", o.currency) },
                o.ils.map_or_else(String::new, |ils| format!(" (₪{})", js_num(ils)))
            ));
        }
        if total > max {
            lines.push(format!("({} more not shown)", total - max));
        }
        lines.push("Page prices are as the site shows them (usually per passenger); airline API prices are for all passengers. The site has the real price.".to_owned());
    }
    match r.read_note.as_str() {
        "no-browser" => lines.push("KesherAI's private browser is not available on this computer, so the sites were not read: the search links are given.".to_owned()),
        "blocked" => lines.push("A site would not show its results page to the private browser (a robot check or an error).".to_owned()),
        "stopped" => lines.push("The user stopped the search.".to_owned()),
        "error" => lines.push("Reading a results page failed.".to_owned()),
        "empty" => lines.push("No flights could be read from the results pages.".to_owned()),
        _ => {}
    }
    if !r.errors.is_empty() {
        lines.push(format!("Not found: {}", r.errors.join("; ")));
    }
    lines.push("You only search: never book or pay.".to_owned());
    lines.join("\n")
}
