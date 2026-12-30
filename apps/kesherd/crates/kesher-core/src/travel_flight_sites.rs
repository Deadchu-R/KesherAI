//! Search links, page extraction and merged flight rows.

use kesher_base::js::pattern;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlightSite {
    Google,
    Skyscanner,
    Kayak,
}

pub const FLIGHT_SITES: [FlightSite; 3] = [FlightSite::Google, FlightSite::Skyscanner, FlightSite::Kayak];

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
            Self::Site(FlightSite::Google) => "google",
            Self::Site(FlightSite::Skyscanner) => "skyscanner",
            Self::Site(FlightSite::Kayak) => "kayak",
        }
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

#[derive(Clone, Debug)]
pub struct FlightSiteLink {
    pub site: FlightSite,
    pub url: String,
}

fn passengers_text(q: &FlightQuery) -> String {
    let adults = if q.adults == 1 { "adult" } else { "adults" };
    let mut text = format!("{} {adults}", q.adults);
    if !q.child_ages.is_empty() {
        let children = if q.child_ages.len() == 1 { "child" } else { "children" };
        let ages: Vec<_> = q.child_ages.iter().map(u32::to_string).collect();
        text.push_str(&format!(", {} {children} ({})", ages.len(), ages.join(", ")));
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

pub fn flight_site_links(q: &FlightQuery) -> Vec<FlightSiteLink> {
    let cabin = if q.cabin == "premium_economy" { "premiumeconomy" } else { &q.cabin };
    let back = q.back.as_deref().filter(|date| !date.is_empty());
    let place = |code: &str| {
        if q.nearby {
            metro_name(code).unwrap_or(code).to_owned()
        } else {
            code.to_owned()
        }
    };
    let kay = |code: &str| format!("{code}{}", if q.nearby { ",nearby" } else { "" });
    let through = back.map_or_else(String::new, |date| format!(" through {date}"));
    let google_cabin = if q.cabin == "economy" { String::new() } else { format!(" {}", q.cabin.replacen('_', " ", 1)) };
    let text = format!(
        "Flights from {} to {} on {}{through} for {}{google_cabin}",
        place(&q.from), place(&q.to), q.depart, passengers_text(q)
    );
    let google = format!("https://www.google.com/travel/flights?q={}&curr=USD&hl=en", encode_component(&text));
    let sky_back = back.map_or_else(String::new, |date| format!("{}/", yymmdd(date)));
    let sky_kids = if q.child_ages.is_empty() { String::new() } else {
        let ages: Vec<_> = q.child_ages.iter().map(u32::to_string).collect();
        format!("&childrenv2={}", ages.join("|"))
    };
    let alts = if q.nearby { "&outboundaltsenabled=true&inboundaltsenabled=true" } else { "" };
    let skyscanner = format!(
        "https://www.skyscanner.com/transport/flights/{}/{}/{}/{sky_back}?adultsv2={}{sky_kids}&cabinclass={cabin}&currency=USD&rtn={}{alts}",
        q.from.to_lowercase(), q.to.to_lowercase(), yymmdd(&q.depart), q.adults, u8::from(back.is_some())
    );
    let kay_back = back.map_or_else(String::new, |date| format!("/{date}"));
    let kay_kids = if q.child_ages.is_empty() { String::new() } else {
        let ages: Vec<_> = q.child_ages.iter().map(|&age| if age < 2 { "1L".into() } else { age.to_string() }).collect();
        format!("/children-{}", ages.join("-"))
    };
    let kay_cabin = if q.cabin == "economy" { String::new() } else { format!("/{cabin}") };
    let kayak = format!(
        "https://www.kayak.com/flights/{}-{}/{}{kay_back}/{}adults{kay_kids}{kay_cabin}?sort=price_a&currency=USD",
        kay(&q.from), kay(&q.to), q.depart, q.adults
    );
    FLIGHT_SITES.into_iter().zip([google, skyscanner, kayak]).map(|(site, url)| FlightSiteLink { site, url }).collect()
}

pub fn duration_in(line: &str) -> Option<u32> {
    let hours = pattern(r"(\d{1,2})\s*(?:h|hr|hrs|hours?){B}(?:\s*(\d{1,2})\s*(?:m|min|mins|minutes?){B})?", true);
    if let Some(m) = hours.captures(line) {
        return Some(number(m.get(1).map(|v| v.as_str())) * 60 + number(m.get(2).map(|v| v.as_str())));
    }
    let only = pattern(r"^(\d{2,3})\s*(?:m|min|mins)$", true);
    only.captures(js_trim(line))?.get(1)?.as_str().parse().ok()
}

pub fn stops_in(line: &str) -> Option<u32> {
    if pattern(r"{B}(non-?stop|direct){B}", true).is_match(line) {
        return Some(0);
    }
    let stops = pattern(r"{B}(\d)\s*stops?{B}", true);
    stops.captures(line)?.get(1)?.as_str().parse().ok()
}

fn number(text: Option<&str>) -> u32 {
    text.and_then(|s| s.parse().ok()).unwrap_or(0)
}

fn js_trim(text: &str) -> &str {
    text.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}
