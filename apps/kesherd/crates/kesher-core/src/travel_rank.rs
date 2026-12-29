//! The flexible-date price grid and the "best option" ranking of the Travel page, ported from
//! `packages/core/src/travel/flight-grid.ts` and `best-option.ts`. Pure: nothing calls it yet, and it does no I/O.
//!
//! Where the TypeScript throws (a date that is not a real day), these functions return `None`. Years are 0000-9999.

use std::collections::HashSet;

/// The most days on one axis (a whole month).
pub const GRID_MAX_DAYS: usize = 31;
/// The widest spread around the chosen dates, in days.
pub const GRID_MAX_SPREAD: i64 = 7;
/// Most options in one comparison (each one is a full flights search).
pub const BEST_MAX_OPTIONS: usize = 6;

/// JavaScript's `Math.round`: halves go up.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// A number as JavaScript writes it in a template string.
fn js_number(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.to_string();
    }
    kesher_base::json::Value::number(x).write()
}

// ---------------------------------------------------------------------------------------------------------------
// Dates

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn digits(s: &[u8]) -> Option<i64> {
    if s.iter().all(u8::is_ascii_digit) {
        s.iter().try_fold(0i64, |n, b| Some(n * 10 + i64::from(b - b'0')))
    } else {
        None
    }
}

/// The year, month and day of a real "YYYY-MM-DD".
fn parse_day(s: &str) -> Option<(i64, i64, i64)> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let (y, m, d) = (digits(&b[..4])?, digits(&b[5..7])?, digits(&b[8..])?);
    // Like V8's date reader, a day up to 31 is taken in any month and rolls over ("2026-02-30" is 2 March).
    ((1..=12).contains(&m) && (1..=31).contains(&d)).then_some((y, m, d))
}

fn format_day(y: i64, m: i64, d: i64) -> Option<String> {
    (0..=9999).contains(&y).then(|| format!("{y:04}-{m:02}-{d:02}"))
}

/// `date` moved by `days`, as YYYY-MM-DD; `None` when `date` is not a real day or the result leaves years 0000-9999.
pub fn add_days(date: &str, days: i64) -> Option<String> {
    let (y, m, d) = parse_day(date)?;
    let (y, m, d) = civil_from_days(days_from_civil(y, m, d).checked_add(days)?);
    format_day(y, m, d)
}

/// The days from `from` to `to` inclusive (at most [`GRID_MAX_DAYS`]).
fn range(from: &str, to: &str) -> Option<Vec<String>> {
    let mut out = Vec::new();
    let mut d = from.to_string();
    while d.as_str() <= to && out.len() < GRID_MAX_DAYS {
        let next = add_days(&d, 1)?;
        out.push(std::mem::replace(&mut d, next));
    }
    Some(out)
}

/// The first and last day of "YYYY-MM".
fn month_span(m: &str) -> Option<(String, String)> {
    let b = m.as_bytes();
    if b.len() != 7 || b[4] != b'-' {
        return None;
    }
    let (y, mo) = (digits(&b[..4])?, digits(&b[5..])?);
    (1..=12).contains(&mo).then_some(())?;
    Some((format!("{m}-01"), format_day(y, mo, days_in_month(y, mo))?))
}

/// The distinct "YYYY-MM" months of some days, in order.
pub fn months_of(days: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for d in days {
        let month: String = d.chars().take(7).collect();
        if !out.contains(&month) {
            out.push(month);
        }
    }
    out
}

/// The key of a date pair in [`FlightGrid::cells`].
pub fn grid_key(depart: &str, back: &str) -> String {
    format!("{depart}|{back}")
}

// ---------------------------------------------------------------------------------------------------------------
// The grid

/// Which kind of grid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GridMode {
    /// ± days around the chosen dates.
    Around,
    /// A whole departure month against the return month.
    Month,
}

impl GridMode {
    /// The word the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            GridMode::Around => "around",
            GridMode::Month => "month",
        }
    }
}

/// What the axes are made from: chosen dates and a spread, or a departure month (and a return month).
#[derive(Debug, Clone, PartialEq)]
pub enum GridAxesInput {
    /// `spread` is clamped to 1..=[`GRID_MAX_SPREAD`].
    Around { depart: String, back: String, spread: f64, today: String },
    /// Whole months, "YYYY-MM".
    Month { month: String, return_month: String, today: String },
}

/// The rows and the columns of a grid.
#[derive(Debug, Clone, PartialEq)]
pub struct GridAxes {
    pub mode: GridMode,
    /// Rows, oldest first.
    pub depart_dates: Vec<String>,
    /// Columns, oldest first.
    pub return_dates: Vec<String>,
}

/// The two axes. Days before `today` are left out; a return day on or before the first departure day is left out.
/// `None` where the TypeScript throws (a date or month that is not real).
pub fn grid_axes(input: &GridAxesInput) -> Option<GridAxes> {
    let (mode, dep, ret, today) = match input {
        GridAxesInput::Around { depart, back, spread, today } => {
            let rounded = js_round(*spread);
            let s = if rounded == 0.0 || rounded.is_nan() { 3.0 } else { rounded };
            let s = s.clamp(1.0, GRID_MAX_SPREAD as f64) as i64;
            (GridMode::Around, range(&add_days(depart, -s)?, &add_days(depart, s)?)?, range(&add_days(back, -s)?, &add_days(back, s)?)?, today)
        }
        GridAxesInput::Month { month, return_month, today } => {
            let (a, b) = month_span(month)?;
            let (c, d) = month_span(return_month)?;
            (GridMode::Month, range(&a, &b)?, range(&c, &d)?, today)
        }
    };
    let depart_dates: Vec<String> = dep.into_iter().filter(|d| d >= today).collect();
    let first = depart_dates.first().cloned();
    let return_dates = ret.into_iter().filter(|d| d >= today && first.as_ref().is_none_or(|f| d > f)).collect();
    Some(GridAxes { mode, depart_dates, return_dates })
}

/// The cheapest entry of a pair.
#[derive(Debug, Clone, PartialEq)]
pub struct GridCell {
    pub price: f64,
    pub source: String,
    /// Connections on the way out (0 = direct).
    pub transfers: Option<f64>,
    pub airline: Option<String>,
    pub url: Option<String>,
}

/// One priced date pair.
#[derive(Debug, Clone, PartialEq)]
pub struct GridEntry {
    pub depart: String,
    pub back: String,
    pub cell: GridCell,
}

/// The pair the user asked for.
#[derive(Debug, Clone, PartialEq)]
pub struct Chosen {
    pub depart: String,
    pub back: String,
}

/// What the surface draws.
#[derive(Debug, Clone, PartialEq)]
pub struct FlightGrid {
    pub axes: GridAxes,
    /// `"<depart>|<back>"` → the cheapest cell, in the order the pairs first came; a pair with no price is absent.
    pub cells: Vec<(String, GridCell)>,
    /// The sources that priced at least one cell.
    pub sources: Vec<String>,
    pub chosen: Option<Chosen>,
}

fn is_day(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
}

/// Fills the grid: for each pair on the axes the cheapest entry wins (a cheaper one from another source replaces it).
/// Entries off the axes, with a return not after the departure, or with no price are ignored.
pub fn build_grid(axes: &GridAxes, entries: &[GridEntry], chosen: Option<Chosen>) -> FlightGrid {
    let dep: HashSet<&str> = axes.depart_dates.iter().map(String::as_str).collect();
    let ret: HashSet<&str> = axes.return_dates.iter().map(String::as_str).collect();
    let mut cells: Vec<(String, GridCell)> = Vec::new();
    for e in entries {
        let c = &e.cell;
        if c.price.is_nan() || c.price <= 0.0 || !is_day(&e.depart) || !is_day(&e.back) || e.back <= e.depart || !dep.contains(e.depart.as_str()) || !ret.contains(e.back.as_str()) {
            continue;
        }
        let key = grid_key(&e.depart, &e.back);
        match cells.iter_mut().find(|(k, _)| *k == key) {
            Some((_, old)) => {
                if c.price < old.price {
                    *old = c.clone();
                }
            }
            None => cells.push((key, c.clone())),
        }
    }
    let mut sources: Vec<String> = Vec::new();
    for (_, c) in &cells {
        if !sources.contains(&c.source) {
            sources.push(c.source.clone());
        }
    }
    FlightGrid { axes: axes.clone(), cells, sources, chosen }
}

// ---------------------------------------------------------------------------------------------------------------
// The best option

/// What the weather of a trip came to (Open-Meteo, scored 0-100).
#[derive(Debug, Clone, PartialEq)]
pub struct WeatherSummary {
    /// "forecast" or "climate".
    pub kind: String,
    pub score: f64,
    pub temp_max: f64,
    pub rainy_days: f64,
    pub days: f64,
}

/// The cheapest flight's price.
#[derive(Debug, Clone, PartialEq)]
pub struct BestPrice {
    pub amount: f64,
    pub currency: String,
    pub ils: Option<f64>,
}

/// What was found for one candidate trip.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct BestInput {
    pub to: String,
    pub depart: String,
    pub return_: Option<String>,
    pub city: Option<String>,
    pub price: Option<BestPrice>,
    /// Total flying time, minutes.
    pub minutes: Option<f64>,
    /// Most connections either way.
    pub stops: Option<f64>,
    pub airline: Option<String>,
    pub weather: Option<WeatherSummary>,
}

/// Why an option ranks where it does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BestReason {
    Cheapest,
    Fastest,
    FewestStops,
    BestWeather,
    Rainy,
    NoPrice,
    WeatherUnknown,
}

impl BestReason {
    /// The key the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            BestReason::Cheapest => "cheapest",
            BestReason::Fastest => "fastest",
            BestReason::FewestStops => "fewest-stops",
            BestReason::BestWeather => "best-weather",
            BestReason::Rainy => "rainy",
            BestReason::NoPrice => "no-price",
            BestReason::WeatherUnknown => "weather-unknown",
        }
    }

    fn text(self) -> &'static str {
        match self {
            BestReason::Cheapest => "cheapest",
            BestReason::Fastest => "shortest flying time",
            BestReason::FewestStops => "fewest connections",
            BestReason::BestWeather => "best weather",
            BestReason::Rainy => "rainy days likely",
            BestReason::NoPrice => "no price found",
            BestReason::WeatherUnknown => "weather unknown",
        }
    }
}

/// One ranked option.
#[derive(Debug, Clone, PartialEq)]
pub struct BestRanked {
    pub input: BestInput,
    pub rank: usize,
    /// 0-100, higher is better (0 for an option with no price).
    pub score: f64,
    pub reasons: Vec<BestReason>,
    /// How much dearer than the cheapest option (0 for the cheapest).
    pub over_cheapest: Option<f64>,
}

/// What `POST /api/travel/best` answers.
#[derive(Debug, Clone, PartialEq)]
pub struct BestResult {
    pub options: Vec<BestRanked>,
    pub errors: Vec<String>,
    pub weather_credit: String,
}

const W_PRICE: f64 = 0.5;
const W_MINUTES: f64 = 0.2;
const W_STOPS: f64 = 0.1;
const W_WEATHER: f64 = 0.2;

/// The value on the shared price scale: shekels when every priced option has them, else the amount.
fn scale_of(list: &[BestInput]) -> impl Fn(&BestInput) -> Option<f64> {
    let all_ils = list.iter().filter(|b| b.price.is_some()).all(|b| b.price.as_ref().is_some_and(|p| p.ils.is_some())) && list.iter().any(|b| b.price.is_some());
    move |b| b.price.as_ref().map(|p| if all_ils { p.ils.unwrap_or(p.amount) } else { p.amount })
}

fn min_of(values: &[f64]) -> Option<f64> {
    values.iter().copied().reduce(f64::min)
}

/// 0 (best) - 1 (worst) for a value between the lowest and the highest; the average when the value is missing.
fn norm(v: Option<f64>, values: &[f64]) -> f64 {
    let (Some(lo), Some(hi)) = (min_of(values), values.iter().copied().reduce(f64::max)) else { return 0.5 };
    let x = v.unwrap_or_else(|| values.iter().fold(0.0, |a, b| a + b) / values.len() as f64);
    if hi > lo { (x - lo) / (hi - lo) } else { 0.0 }
}

/// Ranks the options, best first, each with its score, its reasons and how much dearer it is than the cheapest.
pub fn rank_best(list: &[BestInput]) -> Vec<BestRanked> {
    let worth = scale_of(list);
    let priced: Vec<&BestInput> = list.iter().filter(|b| worth(b).is_some()).collect();
    let prices: Vec<f64> = priced.iter().filter_map(|b| worth(b)).collect();
    let mins: Vec<f64> = priced.iter().filter_map(|b| b.minutes).collect();
    let stops: Vec<f64> = priced.iter().filter_map(|b| b.stops).collect();
    // Weather is "higher is better", so it is scaled as 100 - score.
    let wet: Vec<f64> = priced.iter().filter_map(|b| b.weather.as_ref()).map(|w| 100.0 - w.score).collect();
    let cheapest = min_of(&prices);
    let fastest = min_of(&mins);
    let fewest = min_of(&stops);
    let sunniest = min_of(&wet).map(|m| 100.0 - m);
    let mut scored: Vec<BestRanked> = list
        .iter()
        .map(|b| {
            let Some(p) = worth(b) else {
                let mut reasons = vec![BestReason::NoPrice];
                if b.weather.is_none() {
                    reasons.push(BestReason::WeatherUnknown);
                }
                return BestRanked { input: b.clone(), rank: 0, score: 0.0, reasons, over_cheapest: None };
            };
            let bad = W_PRICE * norm(Some(p), &prices) + W_MINUTES * norm(b.minutes, &mins) + W_STOPS * norm(b.stops, &stops) + W_WEATHER * norm(b.weather.as_ref().map(|w| 100.0 - w.score), &wet);
            let mut reasons = Vec::new();
            if priced.len() > 1 && Some(p) == cheapest {
                reasons.push(BestReason::Cheapest);
            }
            if mins.len() > 1 && b.minutes.is_some() && b.minutes == fastest {
                reasons.push(BestReason::Fastest);
            }
            if stops.len() > 1 && b.stops.is_some() && b.stops == fewest && stops.iter().any(|s| *s != stops[0]) {
                reasons.push(BestReason::FewestStops);
            }
            if wet.len() > 1 && b.weather.as_ref().is_some_and(|w| Some(w.score) == sunniest) {
                reasons.push(BestReason::BestWeather);
            }
            if b.weather.as_ref().is_some_and(|w| w.days > 0.0 && w.rainy_days / w.days >= 0.4) {
                reasons.push(BestReason::Rainy);
            }
            if b.weather.is_none() {
                reasons.push(BestReason::WeatherUnknown);
            }
            BestRanked { input: b.clone(), rank: 0, score: js_round((1.0 - bad) * 100.0), reasons, over_cheapest: Some(js_round(p - cheapest.unwrap_or(p))) }
        })
        .collect();
    let key = |o: &BestRanked| (worth_of(&worth, o), u8::from(o.input.price.is_none()));
    scored.sort_by(|a, b| {
        let (wa, pa) = key(a);
        let (wb, pb) = key(b);
        pa.cmp(&pb).then_with(|| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal)).then_with(|| wa.partial_cmp(&wb).unwrap_or(std::cmp::Ordering::Equal))
    });
    for (i, s) in scored.iter_mut().enumerate() {
        s.rank = i + 1;
    }
    scored
}

fn worth_of(worth: &impl Fn(&BestInput) -> Option<f64>, o: &BestRanked) -> f64 {
    worth(&o.input).unwrap_or(0.0)
}

/// The ranking as text (for "send to a chat" and the model).
pub fn best_text(r: &BestResult) -> String {
    let lines = r.options.iter().map(|o| {
        let i = &o.input;
        let price = match &i.price {
            Some(p) => match p.ils {
                Some(ils) => format!("₪{}", js_number(ils)),
                None => format!("{} {}", js_number(p.amount), p.currency),
            },
            None => "no price".to_string(),
        };
        let weather = i.weather.as_ref().map_or(String::new(), |w| {
            let kind = if w.kind == "forecast" { "forecast" } else { "past years' average" };
            format!(", {}°C, {}/{} rainy days ({kind})", js_number(w.temp_max), js_number(w.rainy_days), js_number(w.days))
        });
        let back = i.return_.as_deref().filter(|s| !s.is_empty()).map_or(String::new(), |s| format!("→{s}"));
        let why = if o.reasons.is_empty() { String::new() } else { format!(" · {}", o.reasons.iter().map(|x| x.text()).collect::<Vec<_>>().join(", ")) };
        format!("{}. {} {}{back}: {price}, score {}{weather}{why}", o.rank, i.to, i.depart, js_number(o.score))
    });
    let mut out = vec![format!("Best option of {} trips (price 50 %, flying time 20 %, connections 10 %, weather 20 %):", r.options.len())];
    out.extend(lines);
    out.push(r.weather_credit.clone());
    if !r.errors.is_empty() {
        out.push(format!("Not found: {}", r.errors.join("; ")));
    }
    out.join("\n")
}
