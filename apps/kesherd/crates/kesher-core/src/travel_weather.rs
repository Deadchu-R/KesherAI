//! SD6.4: the weather of a trip, multi-airport cities and airline names (`travel/weather.ts`, `travel/metro.ts`,
//! `travel/carriers.ts`). Library only: the host does the HTTP requests.

use crate::js_coerce;
use crate::json::Value;
use crate::local_time::{self, Zone};
use kesher_base::date::iso;
use kesher_base::js;

/// Open-Meteo's forecast.
pub const FORECAST_URL: &str = "https://api.open-meteo.com/v1/forecast";
/// Open-Meteo's history.
pub const ARCHIVE_URL: &str = "https://archive-api.open-meteo.com/v1/archive";
/// Open-Meteo's geocoding.
pub const GEOCODE_URL: &str = "https://geocoding-api.open-meteo.com/v1/search";
/// Days ahead with a forecast, today included.
pub const FORECAST_DAYS: i64 = 16;
/// Years of history averaged.
pub const CLIMATE_YEARS: i64 = 3;
/// Longest stretch of a trip that is scored.
pub const MAX_TRIP_DAYS: i64 = 14;
/// What the page shows beside a score.
pub const WEATHER_CREDIT: &str = "Weather data by Open-Meteo.com";
const TTL_MS: f64 = 86_400_000.0;
const DAY_MS: f64 = 86_400_000.0;

/// City-level places of common destinations: code, latitude, longitude.
const PLACES: &str = "\
TLV 32.01 34.89,ETM 29.73 35.01,ROM 41.9 12.5,FCO 41.8 12.24,CIA 41.8 12.59,MIL 45.46 9.19,MXP 45.63 8.72,BGY 45.67 9.7,\
VCE 45.5 12.35,NAP 40.88 14.29,BLQ 44.53 11.29,FLR 43.81 11.2,PSA 43.68 10.39,CTA 37.47 15.07,PMO 38.18 13.1,ATH 37.94 23.94,\
SKG 40.52 22.97,HER 35.34 25.18,RHO 36.4 28.09,CFU 39.6 19.91,JTR 36.4 25.48,JMK 37.44 25.35,LCA 34.88 33.63,PFO 34.72 32.49,\
IST 41.26 28.74,SAW 40.9 29.31,AYT 36.9 30.8,ADB 38.29 27.16,DLM 36.71 28.79,BJV 37.25 27.66,TBS 41.67 44.95,BUS 41.61 41.6,\
EVN 40.15 44.4,GYD 40.47 50.05,LON 51.51 -0.13,LHR 51.47 -0.45,LGW 51.15 -0.18,STN 51.89 0.24,LTN 51.87 -0.37,MAN 53.35 -2.27,\
EDI 55.95 -3.37,DUB 53.42 -6.27,PAR 48.86 2.35,CDG 49.01 2.55,ORY 48.72 2.38,BVA 49.45 2.11,NCE 43.66 7.21,MRS 43.44 5.22,\
LYS 45.73 5.08,BCN 41.3 2.08,MAD 40.47 -3.56,AGP 36.67 -4.5,PMI 39.55 2.74,VLC 39.49 -0.48,SVQ 37.42 -5.9,LIS 38.77 -9.13,\
OPO 41.24 -8.68,FAO 37.01 -7.97,FNC 32.69 -16.77,AMS 52.31 4.76,BRU 50.9 4.48,CRL 50.46 4.45,BER 52.36 13.5,MUC 48.35 11.79,\
FRA 50.04 8.56,DUS 51.29 6.77,HAM 53.63 9.99,VIE 48.11 16.57,ZRH 47.46 8.55,GVA 46.24 6.11,PRG 50.1 14.26,BUD 47.44 19.26,\
WAW 52.17 20.97,KRK 50.08 19.78,OTP 44.57 26.09,SOF 42.7 23.41,VAR 43.23 27.83,BEG 44.82 20.31,ZAG 45.74 16.07,SPU 43.54 16.3,\
DBV 42.56 18.27,TIV 42.4 18.72,TGD 42.36 19.25,TIA 41.41 19.72,CPH 55.62 12.65,ARN 59.65 17.92,OSL 60.19 11.1,HEL 60.32 24.96,\
KEF 63.98 -22.61,RIX 56.92 23.97,VNO 54.63 25.29,TLL 59.41 24.83,MLA 35.86 14.48,DXB 25.25 55.36,AUH 24.43 54.65,AMM 31.72 35.99,\
CAI 30.12 31.41,SSH 27.98 34.39,RAK 31.61 -8.04,CMN 33.37 -7.59,NYC 40.71 -74.0,JFK 40.64 -73.78,EWR 40.69 -74.17,MIA 25.79 -80.29,\
LAX 33.94 -118.41,SFO 37.62 -122.38,YYZ 43.68 -79.63,BKK 13.69 100.75,HKT 8.11 98.31,DEL 28.56 77.1,BOM 19.09 72.87,GOI 15.38 73.83,\
NRT 35.77 140.39,HND 35.55 139.78,TYO 35.68 139.69,SIN 1.36 103.99,MLE 4.19 73.53,SEZ -4.67 55.52,ZNZ -6.22 39.22,CPT -33.97 18.6";

/// Multi-airport cities: the city code, the name, the airports (main one first).
pub const METRO_CITIES: &[(&str, &str, &[&str])] = &[
    ("LON", "London", &["LHR", "LGW", "STN", "LTN", "LCY", "SEN"]),
    ("PAR", "Paris", &["CDG", "ORY", "BVA"]),
    ("ROM", "Rome", &["FCO", "CIA"]),
    ("MIL", "Milan", &["MXP", "LIN", "BGY"]),
    ("VCE", "Venice", &["VCE", "TSF"]),
    ("BRU", "Brussels", &["BRU", "CRL"]),
    ("STO", "Stockholm", &["ARN", "BMA", "NYO"]),
    ("OSL", "Oslo", &["OSL", "TRF"]),
    ("BUH", "Bucharest", &["OTP", "BBU"]),
    ("IST", "Istanbul", &["IST", "SAW"]),
    ("MOW", "Moscow", &["SVO", "DME", "VKO"]),
    ("DXB", "Dubai", &["DXB", "DWC"]),
    ("NYC", "New York", &["JFK", "EWR", "LGA"]),
    ("WAS", "Washington", &["IAD", "DCA", "BWI"]),
    ("CHI", "Chicago", &["ORD", "MDW"]),
    ("YTO", "Toronto", &["YYZ", "YTZ"]),
    ("BUE", "Buenos Aires", &["EZE", "AEP"]),
    ("SAO", "Sao Paulo", &["GRU", "CGH", "VCP"]),
    ("RIO", "Rio de Janeiro", &["GIG", "SDU"]),
    ("TYO", "Tokyo", &["HND", "NRT"]),
    ("OSA", "Osaka", &["KIX", "ITM"]),
    ("SEL", "Seoul", &["ICN", "GMP"]),
    ("BJS", "Beijing", &["PEK", "PKX"]),
    ("SHA", "Shanghai", &["PVG", "SHA"]),
    ("BKK", "Bangkok", &["BKK", "DMK"]),
];

/// `metroOf`: the multi-airport city of an airport or city code.
pub fn metro_of(code: &str) -> Option<&'static (&'static str, &'static str, &'static [&'static str])> {
    let code = js::trim(code).to_uppercase();
    METRO_CITIES.iter().find(|c| c.0 == code).or_else(|| METRO_CITIES.iter().find(|c| c.2.contains(&code.as_str())))
}

/// `searchCode`: the code to send an airline API.
pub fn search_code(code: &str, nearby: bool) -> String {
    match metro_of(code) {
        Some(city) if nearby => city.0.to_string(),
        _ => code.to_string(),
    }
}

const ISRAELI: &[(&str, &str)] = &[("LY", "El Al"), ("6H", "Israir"), ("IZ", "Arkia")];
const COMMON: &[(&str, &str)] = &[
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

/// `isIsraeli`.
pub fn is_israeli(code: &str) -> bool {
    let code = code.to_uppercase();
    ISRAELI.iter().any(|(c, _)| *c == code)
}

/// `airlineName`: the airline's name for people.
pub fn airline_name(code: &str, given: Option<&str>) -> String {
    let code = code.to_uppercase();
    let named = |table: &[(&str, &str)]| table.iter().find(|(c, _)| *c == code).map(|(_, n)| (*n).to_string());
    named(ISRAELI).unwrap_or_else(|| match given.filter(|g| !g.is_empty()) {
        Some(g) => title_case(g),
        None => named(COMMON).unwrap_or_else(|| code.clone()),
    })
}

/// "EL AL ISRAEL AIRLINES" to "El Al Israel Airlines".
fn title_case(s: &str) -> String {
    if js::len(s) <= 3 || s != s.to_uppercase() {
        return s.to_string();
    }
    let letter = js::pattern(r"^\p{L}", false);
    let mut out = String::new();
    let mut starts = true;
    for c in s.to_lowercase().chars() {
        if starts && js::found(&letter, c.encode_utf8(&mut [0; 4])) {
            out.extend(c.to_uppercase());
        } else {
            out.push(c);
        }
        starts = c == '-' || js::js_space(c);
    }
    out
}

/// One day of weather: the highest temperature (C) and the rain (mm).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DayWeather {
    pub tmax: f64,
    pub rain: f64,
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    let low = x.floor();
    let r = if x - low >= 0.5 { low + 1.0 } else { low };
    if r == 0.0 { 0.0_f64.copysign(x) } else { r }
}

/// `dayScore`: the comfort of one day, 0 to 1.
pub fn day_score(d: DayWeather) -> f64 {
    let t = d.tmax;
    let warm = if (21.0..=28.0).contains(&t) {
        1.0
    } else if t < 21.0 {
        ((t - 8.0) / 13.0).max(0.0)
    } else {
        ((38.0 - t) / 10.0).max(0.0)
    };
    let wet = if d.rain < 1.0 { 0.0 } else { (0.6 + d.rain / 25.0).min(1.0) };
    warm * (1.0 - 0.5 * wet)
}

/// `weatherScore`: the summary of a run of days (`kind` is "forecast" or "climate"); `None` with no day.
pub fn weather_score(days: &[DayWeather], kind: &str, years: f64) -> Option<Value> {
    if days.is_empty() {
        return None;
    }
    let count = days.len() as f64;
    let avg = days.iter().fold(0.0, |a, d| a + day_score(*d)) / count;
    let tmax = days.iter().fold(0.0, |a, d| a + d.tmax) / count;
    let n = years.max(1.0);
    let wet = days.iter().filter(|d| d.rain >= 1.0).count() as f64;
    let members = [("score", round(avg * 100.0)), ("tempMax", round(tmax)), ("rainyDays", round(wet / n)), ("days", round(count / n))];
    let mut out = vec![("kind".to_string(), Value::text(kind))];
    out.extend(members.map(|(k, v)| (k.to_string(), Value::number(v))));
    Some(Value::Obj(out))
}

struct Utc;
impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

/// The year, month and day of "YYYY-MM-DD" (`None` where `Date.parse` gives no date).
fn day_parts(day: &str) -> Option<(i64, i64, i64)> {
    let b = day.as_bytes();
    let shape = b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() });
    if !shape {
        return None;
    }
    let (y, m, d) = (day[..4].parse().ok()?, day[5..7].parse().ok()?, day[8..].parse().ok()?);
    ((1..=12).contains(&m) && (1..=31).contains(&d)).then_some((y, m, d))
}

fn day_of(year: i64, month: i64, day: i64) -> String {
    let text = iso(local_time::from_local(&Utc, year, month - 1, day, 0, 0, 0));
    text.chars().take(10).collect()
}

fn plus(day: &str, n: i64) -> Result<String, String> {
    let (y, m, d) = day_parts(day).ok_or("Invalid time value")?;
    let text = iso(local_time::from_local(&Utc, y, m - 1, d, 0, 0, 0) + n as f64 * DAY_MS);
    Ok(text.chars().take(10).collect())
}

fn years_back(day: &str, years: i64) -> Result<String, String> {
    let (y, m, d) = day_parts(day).ok_or("Invalid time value")?;
    // The date is made first (31 February is 3 March), then its year is set back.
    let (y2, m2, d2) = day_parts(&day_of(y, m, d)).ok_or("Invalid time value")?;
    Ok(day_of(y2 - years, m2, d2))
}

/// Which days to score and where to ask.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    /// "forecast" or "climate".
    pub kind: &'static str,
    /// The ranges to ask for.
    pub ranges: Vec<(String, String)>,
}

/// `weatherPlan`; the error is a date JavaScript cannot read.
pub fn weather_plan(start: &str, end: &str, today: &str) -> Result<Plan, String> {
    let last = if end < start {
        start.to_string()
    } else {
        let longest = plus(start, MAX_TRIP_DAYS - 1)?;
        if end > longest.as_str() { longest } else { end.to_string() }
    };
    if start >= today && last <= plus(today, FORECAST_DAYS - 1)? {
        return Ok(Plan { kind: "forecast", ranges: vec![(start.to_string(), last)] });
    }
    let mut ranges = Vec::new();
    for i in 1..=CLIMATE_YEARS {
        ranges.push((years_back(start, i)?, years_back(&last, i)?));
    }
    Ok(Plan { kind: "climate", ranges })
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

/// `parseDaily`: the days of an Open-Meteo `daily` answer.
pub fn parse_daily(raw: &Value) -> Vec<DayWeather> {
    let daily = raw.get("daily");
    let t = list(daily.and_then(|d| d.get("temperature_2m_max")));
    let r = list(daily.and_then(|d| d.get("precipitation_sum")));
    let finite = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|x| x.is_finite());
    (0..t.len()).filter_map(|i| Some(DayWeather { tmax: finite(t.get(i))?, rain: finite(r.get(i))? })).collect()
}

/// `x.toFixed(2)`: an exact half goes away from zero.
fn fixed2(x: f64) -> String {
    let x = if x == 0.0 { 0.0 } else { x };
    let eighths = x * 8.0;
    let tie = eighths.fract() == 0.0 && (eighths / 2.0).fract() != 0.0;
    let x = if tie { x + 0.001_f64.copysign(x) } else { x };
    format!("{x:.2}")
}

/// A value as `URLSearchParams` writes it.
pub(crate) fn form_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b' ' => out.push('+'),
            b if b.is_ascii_alphanumeric() || b"*-._".contains(&b) => out.push(char::from(b)),
            b => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// `s.slice(0, n)` as it reaches a URL: half a surrogate pair becomes U+FFFD.
pub(crate) fn cut(s: &str, n: usize) -> String {
    let mut out = js::head(s, n).to_string();
    if js::len(&out) < n.min(js::len(s)) {
        out.push('\u{fffd}');
    }
    out
}

/// One GET: the URL gives the status and the body, or why there is none.
pub type Get<'a> = dyn FnMut(&str) -> Result<(u16, String), String> + 'a;

/// The weather lookups for trips, cached in memory for a day.
#[derive(Default)]
pub struct TripWeather {
    cache: Vec<(String, f64, Option<Value>)>,
}

impl TripWeather {
    fn cached(&mut self, key: String, now: &dyn Fn() -> f64, job: impl FnOnce() -> Result<Option<Value>, String>) -> Result<Option<Value>, String> {
        if let Some((_, _, value)) = self.cache.iter().find(|e| e.0 == key && now() - e.1 < TTL_MS) {
            return Ok(value.clone());
        }
        let value = job()?;
        if self.cache.len() > 300 {
            self.cache.remove(0);
        }
        match self.cache.iter_mut().find(|e| e.0 == key) {
            Some(entry) => (entry.1, entry.2) = (now(), value.clone()),
            None => self.cache.push((key, now(), value.clone())),
        }
        Ok(value)
    }

    fn get(get: &mut Get<'_>, url: &str) -> Result<Value, String> {
        let (status, body) = get(url)?;
        if !(200..300).contains(&status) {
            return Err(format!("Open-Meteo: HTTP {status}"));
        }
        Value::parse(&body).map(js_coerce::as_parsed).ok_or_else(|| "not JSON".to_string())
    }

    /// `place`: `{lat, lon}` of a destination; `None` when it cannot be found.
    pub fn place(&mut self, code: &str, city: Option<&str>, now: &dyn Fn() -> f64, get: &mut Get<'_>) -> Result<Option<Value>, String> {
        let point = |lat: f64, lon: f64| Value::Obj(vec![("lat".to_string(), Value::number(lat)), ("lon".to_string(), Value::number(lon))]);
        let upper = code.to_uppercase();
        for row in PLACES.split(',') {
            let mut words = row.split(' ');
            if words.next() == Some(upper.as_str()) {
                let mut number = || words.next().and_then(|w| w.parse().ok()).unwrap_or(f64::NAN);
                return Ok(Some(point(number(), number())));
            }
        }
        let name = cut(js::trim(city.filter(|c| !c.is_empty()).unwrap_or(code)), 60);
        if js::len(&name) < 2 {
            return Ok(None);
        }
        self.cached(format!("geo|{}", name.to_lowercase()), now, || {
            let url = format!("{GEOCODE_URL}?name={}&count=1&format=json", form_encode(&name));
            let json = Self::get(get, &url)?;
            let first = list(json.get("results")).first();
            let member = |k: &str| first.and_then(|f| f.get(k));
            let lat = member("latitude").map_or(f64::NAN, js_coerce::number);
            let lon = member("longitude").map_or(f64::NAN, js_coerce::number);
            let named = match member("name") {
                Some(Value::Str(s)) => !s.is_empty(),
                Some(Value::Num(_)) => true,
                _ => false,
            };
            Ok((lat.is_finite() && lon.is_finite() && named).then(|| point(lat, lon)))
        })
    }

    /// `forTrip`: the score of a trip at a place; `None` when Open-Meteo had no days.
    pub fn for_trip(&mut self, lat: f64, lon: f64, start: &str, end: &str, now: &dyn Fn() -> f64, get: &mut Get<'_>) -> Result<Option<Value>, String> {
        let today: String = iso(now()).chars().take(10).collect();
        let plan = weather_plan(start, end, &today)?;
        let (lat, lon) = (fixed2(lat), fixed2(lon));
        let (a, b) = plan.ranges.first().cloned().unwrap_or_default();
        self.cached(format!("w|{lat},{lon}|{}|{a}|{b}", plan.kind), now, || {
            let mut days = Vec::new();
            for (a, b) in &plan.ranges {
                let base = if plan.kind == "forecast" { FORECAST_URL } else { ARCHIVE_URL };
                let url = format!("{base}?latitude={lat}&longitude={lon}&daily=temperature_2m_max%2Cprecipitation_sum&timezone=auto&start_date={}&end_date={}", form_encode(a), form_encode(b));
                days.extend(parse_daily(&Self::get(get, &url)?));
            }
            Ok(weather_score(&days, plan.kind, plan.ranges.len() as f64))
        })
    }
}
