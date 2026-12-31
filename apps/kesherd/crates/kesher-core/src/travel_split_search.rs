//! SD6.7 (SD-27): split and self-transfer flight search, `travel/split-search.ts`: pure, over fares already fetched.
//! Library only: nothing calls it yet. Unlike the TypeScript, a connection whose days cannot be read is left out.

use std::cmp::Ordering;

use crate::json::Value;
use crate::local_time::{parse_date, Zone};
use crate::travel_flights::Fare;

/// What the traveller is told about a self-transfer.
pub const SELF_TRANSFER_WARNINGS: [&str; 4] = ["self-transfer", "check-visa", "recheck-bags", "min-connection"];
pub const MIN_CONNECTION_HOURS: f64 = 3.0;
pub const MAX_GAP_DAYS: f64 = 3.0;

const DAY_MS: f64 = 86_400_000.0;

/// One ticket of an option.
#[derive(Debug, Clone, PartialEq)]
pub struct FlightOption {
    /// `direct`, `connection`, `round-trip`, `one-ways` or `self-transfer`.
    pub kind: &'static str,
    pub total: f64,
    pub direct: bool,
    pub legs: Vec<Fare>,
    pub hub: Option<String>,
    pub gap_hours: Option<f64>,
    pub gap_days: Option<f64>,
}

/// Fares through one hub.
#[derive(Debug, Clone, Default)]
pub struct Hub {
    pub hub: String,
    pub first: Vec<Fare>,
    pub second: Vec<Fare>,
}

#[derive(Debug, Clone, Default)]
pub struct SplitInput {
    pub from: String,
    pub to: String,
    pub return_trip: bool,
    pub out: Vec<Fare>,
    pub back: Vec<Fare>,
    pub round_trips: Vec<Fare>,
    pub hubs: Vec<Hub>,
    pub max_gap_days: Option<f64>,
    pub min_connection_hours: Option<f64>,
    pub limit: Option<usize>,
}

/// The cheapest fare of one day.
#[derive(Debug, Clone, PartialEq)]
pub struct CalendarDay {
    pub date: String,
    pub price: f64,
    pub direct: Option<f64>,
    pub airline: String,
    pub transfers: f64,
}

fn members(list: Vec<(&str, Value)>) -> Value {
    Value::Obj(list.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn leg_value(f: &Fare) -> Value {
    let mut out = vec![("from", Value::text(&f.origin)), ("to", Value::text(&f.destination)), ("date", Value::text(&f.date)), ("departAt", Value::text(&f.depart_at))];
    if let Some(back) = f.return_date.as_ref().filter(|d| !d.is_empty()) {
        out.push(("returnDate", Value::text(back)));
    }
    out.extend([("price", Value::number(f.price)), ("airline", Value::text(&f.airline)), ("flightNumber", Value::text(&f.flight_number)), ("transfers", Value::number(f.transfers))]);
    if let Some(n) = f.return_transfers {
        out.push(("returnTransfers", Value::number(n)));
    }
    if let Some(url) = f.url.as_ref().filter(|u| !u.is_empty()) {
        out.push(("url", Value::text(url)));
    }
    members(out)
}

impl FlightOption {
    /// The option as the TypeScript writes it.
    pub fn to_value(&self) -> Value {
        let warnings = if self.kind == "self-transfer" { SELF_TRANSFER_WARNINGS.iter().map(|w| Value::text(*w)).collect() } else { Vec::new() };
        let mut out = vec![("kind", Value::text(self.kind)), ("total", Value::number(self.total)), ("direct", Value::Bool(self.direct)), ("legs", Value::Arr(self.legs.iter().map(leg_value).collect())), ("warnings", Value::Arr(warnings))];
        if let Some(hub) = &self.hub {
            out.push(("hub", Value::text(hub)));
        }
        for (key, value) in [("gapHours", self.gap_hours), ("gapDays", self.gap_days)] {
            if let Some(v) = value {
                out.push((key, Value::number(v)));
            }
        }
        members(out)
    }
}

impl CalendarDay {
    pub fn to_value(&self) -> Value {
        members(vec![("date", Value::text(&self.date)), ("price", Value::number(self.price)), ("direct", self.direct.map_or(Value::Null, Value::number)), ("airline", Value::text(&self.airline)), ("transfers", Value::number(self.transfers))])
    }
}

/// The start of a day in UTC; `NaN` when it cannot be read.
fn day_ms(day: &str, zone: &dyn Zone) -> f64 {
    parse_date(&format!("{day}T00:00:00Z"), zone).unwrap_or(f64::NAN)
}

/// Days between two "YYYY-MM-DD" days (b − a); `NaN` when one cannot be read.
pub fn day_diff(a: &str, b: &str, zone: &dyn Zone) -> f64 {
    ((day_ms(b, zone) - day_ms(a, zone)) / DAY_MS + 0.5).floor()
}

/// Nonstop, both ways for a return ticket.
pub fn is_direct(f: &Fare) -> bool {
    f.transfers == 0.0 && f.return_transfers.unwrap_or(0.0) == 0.0
}

fn option(kind: &'static str, legs: Vec<Fare>) -> FlightOption {
    let total = (legs.iter().fold(0.0, |s, f| s + f.price) * 100.0 + 0.5).floor() / 100.0;
    FlightOption { kind, total, direct: legs.iter().all(is_direct), legs, hub: None, gap_hours: None, gap_days: None }
}

/// The cheapest fare of each departure day, with the cheapest nonstop one; sorted by day.
pub fn month_calendar(fares: &[Fare]) -> Vec<CalendarDay> {
    let mut days: Vec<CalendarDay> = Vec::new();
    for f in fares {
        let direct = is_direct(f).then_some(f.price);
        let Some(d) = days.iter_mut().find(|d| d.date == f.date) else {
            days.push(CalendarDay { date: f.date.clone(), price: f.price, direct, airline: f.airline.clone(), transfers: f.transfers });
            continue;
        };
        if f.price < d.price {
            (d.price, d.airline, d.transfers) = (f.price, f.airline.clone(), f.transfers);
        }
        if direct.is_some_and(|p| d.direct.is_none_or(|have| p < have)) {
            d.direct = direct;
        }
    }
    days.sort_by(|a, b| a.date.cmp(&b.date));
    days
}

/// Fares by departure time, with the cheapest from each place on.
struct ByDeparture<'a> {
    /// The departure time (unreadable: last) and the fare.
    sorted: Vec<(f64, &'a Fare)>,
    cheapest: Vec<usize>,
}

impl<'a> ByDeparture<'a> {
    fn new(fares: &'a [Fare], zone: &dyn Zone) -> Self {
        let mut sorted: Vec<(f64, &Fare)> = fares.iter().map(|f| (parse_date(&f.depart_at, zone).unwrap_or(f64::INFINITY), f)).collect();
        sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut cheapest = vec![0; sorted.len()];
        for i in (0..sorted.len()).rev() {
            cheapest[i] = match cheapest.get(i + 1) {
                Some(&next) if sorted[next].1.price <= sorted[i].1.price => next,
                _ => i,
            };
        }
        ByDeparture { sorted, cheapest }
    }

    /// The cheapest fare leaving at or after a moment.
    fn after(&self, moment: f64) -> Option<&'a Fare> {
        // As the TypeScript's search: a moment that is not a number is after nothing.
        let from = self.sorted.partition_point(|(at, _)| *at < moment);
        self.cheapest.get(from).map(|&i| self.sorted[i].1)
    }
}

/// Builds the options, cheapest first: at most `limit` (20), but the cheapest of every kind stays.
pub fn split_search(input: &SplitInput, zone: &dyn Zone) -> Vec<FlightOption> {
    let max_gap = input.max_gap_days.unwrap_or(MAX_GAP_DAYS).floor().min(MAX_GAP_DAYS).max(0.0);
    let min_hours = input.min_connection_hours.unwrap_or(MIN_CONNECTION_HOURS);
    let limit = input.limit.unwrap_or(20).max(1);
    let mut all = Vec::new();
    let back = input.return_trip.then(|| ByDeparture::new(&input.back, zone));
    let home = |moment: f64| back.as_ref().and_then(|b| b.after(moment));

    if !input.return_trip {
        for f in &input.out {
            all.push(option(if is_direct(f) { "direct" } else { "connection" }, vec![f.clone()]));
        }
    } else {
        for f in input.round_trips.iter().filter(|f| f.return_date.as_ref().is_some_and(|d| !d.is_empty())) {
            all.push(option("round-trip", vec![f.clone()]));
        }
        for f in &input.out {
            if let Some(b) = home(day_ms(&f.date, zone) + DAY_MS).filter(|b| day_diff(&f.date, &b.date, zone) >= 1.0) {
                all.push(option("one-ways", vec![f.clone(), b.clone()]));
            }
        }
    }

    for h in &input.hubs {
        let hub = h.hub.to_uppercase();
        if hub == input.from.to_uppercase() || hub == input.to.to_uppercase() {
            continue;
        }
        for a in &h.first {
            let lands = parse_date(&a.depart_at, zone).unwrap_or(f64::NAN) + a.minutes.unwrap_or(0.0) * 60_000.0;
            for b in &h.second {
                let gap_days = day_diff(&a.date, &b.date, zone);
                if !(0.0..=max_gap).contains(&gap_days) {
                    continue;
                }
                let gap_hours = ((parse_date(&b.depart_at, zone).unwrap_or(f64::NAN) - lands) / 3_600_000.0 * 10.0 + 0.5).floor() / 10.0;
                if gap_hours.partial_cmp(&min_hours).is_none_or(|o| o == Ordering::Less) {
                    continue;
                }
                let mut fares = vec![a.clone(), b.clone()];
                if input.return_trip {
                    let Some(ret) = home(day_ms(&b.date, zone) + DAY_MS) else { continue };
                    fares.push(ret.clone());
                }
                all.push(FlightOption { hub: Some(hub.clone()), gap_hours: Some(gap_hours), gap_days: Some(gap_days), ..option("self-transfer", fares) });
            }
        }
    }

    // Cheapest first; on a tie fewer tickets, then the earlier departure.
    let departs = |o: &FlightOption| o.legs.first().map(|l| l.depart_at.clone());
    all.sort_by(|x, y| x.total.total_cmp(&y.total).then(x.legs.len().cmp(&y.legs.len())).then_with(|| departs(x).cmp(&departs(y))));
    let rest = all.split_off(limit.min(all.len()));
    for o in rest {
        if !all.iter().any(|k| k.kind == o.kind) {
            all.push(o);
        }
    }
    all
}
