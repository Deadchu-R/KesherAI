//! SD6.7 (SD-28): places to sleep, `travel/stays.ts`: deep links with the search filled in, and the result pages of
//! Booking.com and Hostelworld read through the caller's private browser. Library only: nothing calls it yet.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;
use kesher_base::date;
use kesher_base::js::{found, head, len, one_space, pattern, trim};

use crate::engines::js::truthy;
use crate::json::Value;
use crate::local_time::Zone;
use crate::net::url::Url;
use crate::travel_rank::add_days;
use crate::travel_site_read::{blocks_for, distance_in, free_cancel_in, money_in, on_site, page_lines, page_links, rating_in, reviews_in, short_id, without_prices, Money, PageRead, PrivateReader, ReadCache};
use crate::travel_split_search::day_diff;
use crate::travel_tours::{clean, given, Rate, Rates};
use crate::travel_weather::form_encode;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct StaySearchQuery {
    pub city: String,
    pub area: Option<String>,
    pub near: Option<String>,
    pub checkin: String,
    pub checkout: String,
    pub nights: f64,
    pub guests: u32,
    /// `hotel`, `hostel`, `apartment` or `any`.
    pub kind: String,
    pub max_price: Option<f64>,
    pub currency2: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StayLink {
    /// `booking`, `hostelworld`, `airbnb`, `agoda` or `hotels`.
    pub site: &'static str,
    pub url: String,
}

/// One place to sleep, as read.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct StayCard {
    pub id: String,
    /// `booking` or `hostelworld`.
    pub site: &'static str,
    pub name: String,
    /// `hotel`, `hostel` or `apartment`.
    pub kind: &'static str,
    /// `dorm`, `private` or `unknown`.
    pub room: &'static str,
    /// USD per night.
    pub per_night: Option<f64>,
    pub total: Option<f64>,
    pub rating: Option<f64>,
    pub reviews: Option<f64>,
    pub distance_m: Option<f64>,
    pub distance_text: Option<String>,
    pub free_cancel: Option<bool>,
    /// The price as the page showed it, before conversion.
    pub raw: Option<Money>,
    pub url: String,
}

/// Places of the first of the sorted list: nearest, cheapest and the balance of both.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Picks {
    pub near: Option<usize>,
    pub cheap: Option<usize>,
    pub balanced: Option<usize>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StaysResult {
    pub query: StaySearchQuery,
    pub links: Vec<StayLink>,
    pub stays: Vec<StayCard>,
    pub picks: Picks,
    pub read: bool,
    pub read_note: String,
    /// The second currency's rate: `None` when none was asked, `Some(None)` when it is unknown.
    pub second: Option<Option<(String, Rate)>>,
    pub fetched_at: f64,
}

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

macro_rules! fixed {
    ($source:expr) => {{
        static MATCHER: OnceLock<RegexMatcher> = OnceLock::new();
        MATCHER.get_or_init(|| pattern($source, true))
    }};
}

/// Cleans a stay search's parameters (from the model or the page); the error is the text of a refusal.
pub fn clean_stay_search(raw: &Value, now: f64) -> Result<StaySearchQuery, String> {
    let city = clean(raw.get("city"), 80).ok_or("city is needed (a city name).")?;
    let day = |what: &str| {
        let text = raw.get(what).filter(|v| **v != Value::Null).map(crate::js_coerce::string).unwrap_or_default();
        let d = trim(&text).to_string();
        if add_days(&d, 0).as_deref() != Some(d.as_str()) {
            return Err(format!("{what} must be a date, YYYY-MM-DD."));
        }
        Ok(d)
    };
    let checkin = day("checkin")?;
    let checkout = day("checkout")?;
    if Some(checkin.as_str()) < date::iso(now).get(..10) {
        return Err("checkin is in the past.".into());
    }
    let nights = day_diff(&checkin, &checkout, &Utc);
    if nights.is_nan() || nights < 1.0 {
        return Err("checkout must be after checkin.".into());
    }
    if nights > 60.0 {
        return Err("At most 60 nights.".into());
    }
    let guests = raw.get("guests").map_or(2.0, crate::js_coerce::number);
    if guests.fract() != 0.0 || !(1.0..=9.0).contains(&guests) {
        return Err("guests must be 1-9.".into());
    }
    let kind = raw.get("type").filter(|v| v.as_str() != Some("")).map_or_else(|| "any".to_string(), crate::js_coerce::string);
    if !["hotel", "hostel", "apartment", "any"].contains(&kind.as_str()) {
        return Err("type must be hotel, hostel, apartment or any.".into());
    }
    let mut q = StaySearchQuery { city, area: clean(raw.get("area"), 60), near: clean(raw.get("near"), 80), checkin, checkout, nights, guests: guests as u32, kind, ..StaySearchQuery::default() };
    if let Some(v) = given(raw.get("maxPrice")) {
        let p = crate::js_coerce::number(v);
        if !(p > 0.0 && p <= 100_000.0) {
            return Err("maxPrice must be a number above 0 (USD per night).".into());
        }
        q.max_price = Some((p + 0.5).floor());
    }
    if let Some(v) = raw.get("currency2").filter(|v| truthy(v)) {
        let mut c = trim(&crate::js_coerce::string(v)).to_uppercase();
        if c == "NIS" {
            c = "ILS".into();
        }
        if c.len() != 3 || !c.bytes().all(|b| b.is_ascii_uppercase()) {
            return Err("currency2 must be a 3-letter currency code (ILS, EUR).".into());
        }
        if c != "USD" {
            q.currency2 = Some(c);
        }
    }
    Ok(q)
}

/// `new URLSearchParams(pairs).toString()`.
fn params(pairs: &[(&str, &str)]) -> String {
    pairs.iter().map(|(k, v)| format!("{}={}", form_encode(k), form_encode(v))).collect::<Vec<_>>().join("&")
}

/// `encodeURIComponent`.
fn component(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

fn joined(parts: &[Option<&str>]) -> String {
    parts.iter().flatten().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join(", ")
}

/// The deep links of a search: the sites whose results are read first, then the ones only linked.
pub fn stay_links(q: &StaySearchQuery) -> Vec<StayLink> {
    let place = joined(&[q.near.as_deref(), q.area.as_deref(), Some(&q.city)]);
    let guests = q.guests.to_string();
    let order = if q.near.is_some() { "distance_from_search" } else { "price" };
    let mut b = params(&[("ss", &place), ("checkin", &q.checkin), ("checkout", &q.checkout), ("group_adults", &guests), ("no_rooms", "1"), ("group_children", "0"), ("selected_currency", "USD"), ("order", order)]);
    let mut filters = Vec::new();
    match q.kind.as_str() {
        "hotel" => filters.push("ht_id=204".to_string()),
        "hostel" => filters.push("ht_id=203".to_string()),
        "apartment" => filters.push("ht_id=201".to_string()),
        _ => {}
    }
    if let Some(max) = q.max_price.filter(|m| *m != 0.0) {
        filters.push(format!("price=USD-min-{}-1", Value::number(max).write()));
    }
    if !filters.is_empty() {
        b.push('&');
        b.push_str(&params(&[("nflt", &filters.join(";"))]));
    }
    let mut links = vec![StayLink { site: "booking", url: format!("https://www.booking.com/searchresults.html?{b}") }];
    if q.kind == "hostel" || q.kind == "any" {
        let h = params(&[("q", &joined(&[q.area.as_deref(), Some(&q.city)])), ("type", "city"), ("from", &q.checkin), ("to", &q.checkout), ("guests", &guests), ("currency", "USD")]);
        links.push(StayLink { site: "hostelworld", url: format!("https://www.hostelworld.com/s?{h}") });
    }
    links.extend(more_stay_links(q));
    links
}

/// The other big sites (links only, never read).
pub fn more_stay_links(q: &StaySearchQuery) -> Vec<StayLink> {
    let place = joined(&[q.area.as_deref(), Some(&q.city)]);
    let guests = q.guests.to_string();
    let mut out = Vec::new();
    if q.kind == "apartment" || q.kind == "any" {
        let mut a = params(&[("checkin", &q.checkin), ("checkout", &q.checkout), ("adults", &guests), ("currency", "USD")]);
        if let Some(max) = q.max_price.filter(|m| *m != 0.0) {
            a.push_str(&format!("&price_max={}", Value::number(max).write()));
        }
        if q.kind == "apartment" {
            a.push('&');
            a.push_str(&params(&[("room_types[]", "Entire home/apt")]));
        }
        out.push(StayLink { site: "airbnb", url: format!("https://www.airbnb.com/s/{}/homes?{a}", component(&place)) });
    }
    if q.kind != "hostel" {
        let nights = Value::number(q.nights).write();
        let g = params(&[("textToSearch", &place), ("checkIn", &q.checkin), ("checkOut", &q.checkout), ("los", &nights), ("adults", &guests), ("rooms", "1"), ("currencyCode", "USD"), ("sort", "priceLowToHigh")]);
        out.push(StayLink { site: "agoda", url: format!("https://www.agoda.com/search?{g}") });
    }
    if q.kind == "hotel" || q.kind == "any" {
        let h = params(&[("destination", &place), ("startDate", &q.checkin), ("endDate", &q.checkout), ("adults", &guests), ("rooms", "1"), ("sort", "PRICE_LOW_TO_HIGH")]);
        out.push(StayLink { site: "hotels", url: format!("https://www.hotels.com/Hotel-Search?{h}") });
    }
    out
}

/// A property's own address on a read site, with the search's dates and guests.
pub fn stay_url(site: &str, href: &str, q: &StaySearchQuery) -> Option<String> {
    let host = match site {
        "booking" => "booking.com",
        "hostelworld" => "hostelworld.com",
        _ => return None,
    };
    let ok = on_site(href, &[host])?;
    let u = Url::parse(ok.split('#').next()?)?;
    let path = u.path.split('?').next()?.to_string();
    // Dot segments are not resolved here, so an address that has them is refused.
    if path.split('/').any(|part| matches!(part.to_ascii_lowercase().replace("%2e", ".").as_str(), "." | "..")) {
        return None;
    }
    let item = if site == "booking" {
        fixed!(r"^/hotel/[a-z]{2}/[^/?#]+\.html$")
    } else {
        fixed!(r"/(?:pwa/)?hosteldetails\.php/|/hostels?/[^/?#]+/[^/?#]+/[0-9]+|/hostels?/p/[0-9]+")
    };
    if !found(item, &path) {
        return None;
    }
    let guests = q.guests.to_string();
    let query = if site == "booking" {
        params(&[("checkin", &q.checkin), ("checkout", &q.checkout), ("group_adults", &guests), ("selected_currency", "USD")])
    } else {
        params(&[("from", &q.checkin), ("to", &q.checkout), ("guests", &guests)])
    };
    Some(format!("{}?{query}", Url { path, ..u }.href()))
}

/// The current price of a card: a struck-through original comes first, so the last of the leading price-only lines.
pub fn current_price(block: &[String]) -> Option<Money> {
    let mut j = block.iter().position(|l| !money_in(l).is_empty())?;
    let pure = |l: &String| {
        let left = without_prices(l).to_lowercase().replace("from", "");
        !money_in(l).is_empty() && one_space(&left).chars().all(|c| matches!(c, ' ' | '~' | '-' | '–'))
    };
    while block.get(j + 1).is_some_and(pure) {
        j += 1;
    }
    money_in(&block[j]).pop()
}

/// Per night and for the whole stay.
fn set_price(card: &mut StayCard, usd: f64, per_night: bool, nights: f64) {
    let cents = |v: f64| (v * 100.0 + 0.5).floor() / 100.0;
    let (per, total) = if per_night { (usd, usd * nights) } else { (usd / nights, usd) };
    (card.per_night, card.total) = (Some(cents(per)), Some(cents(total)));
}

/// Reads a site's result page into stay cards.
pub fn extract_stays(site: &str, read: &PageRead, q: &StaySearchQuery) -> Vec<StayCard> {
    let site = if site == "hostelworld" { "hostelworld" } else { "booking" };
    let button = fixed!("^(see|view|show|availability|הצג|בדוק)");
    let base = |url: &str| url.split('?').next().unwrap_or_default().to_string();
    let mut items: Vec<(String, String)> = Vec::new();
    for link in page_links(read) {
        let Some(url) = stay_url(site, &link.href, q) else { continue };
        let name = trim(&one_space(&link.label)).to_string();
        if len(&name) < 3 || found(button, &name) || items.iter().any(|i| base(&i.1) == base(&url)) {
            continue;
        }
        items.push((name, url));
    }
    let names: Vec<String> = items.iter().map(|i| i.0.clone()).collect();
    let mut out = Vec::new();
    for (name, block) in blocks_for(&page_lines(&read.text), &names, 16).into_iter().take(25) {
        let Some((name, url)) = items.iter().find(|i| i.0 == name) else { continue };
        let text = block.join("\n");
        let per = site == "hostelworld" || found(fixed!("per night|ללילה|/night"), &text);
        let mut card = StayCard { id: short_id(url), site, name: head(name, 120).to_string(), url: url.clone(), raw: current_price(&block), ..StayCard::default() };
        for l in &block {
            card.rating = card.rating.or_else(|| rating_in(l));
            card.reviews = card.reviews.or_else(|| reviews_in(l));
            if card.distance_m.is_none() {
                if let Some(m) = distance_in(l) {
                    (card.distance_m, card.distance_text) = (Some(m), Some(head(l, 80).to_string()));
                }
            }
            card.free_cancel = card.free_cancel.or_else(|| free_cancel_in(l));
        }
        card.kind = if site == "hostelworld" || found(fixed!("hostel|הוסטל|backpacker|dorm|מעונות"), name) {
            "hostel"
        } else if found(fixed!("apartment|apart|flat|studio|loft|דירה|סטודיו|villa|house"), name) {
            "apartment"
        } else if found(fixed!("dorm|shared room|bed in"), &text) {
            "hostel"
        } else {
            "hotel"
        };
        card.room = if found(fixed!("dorm|bed in|מעונות|shared room"), &format!("{name}\n{text}")) {
            "dorm"
        } else if found(fixed!("private|פרטי"), &text) {
            "private"
        } else {
            "unknown"
        };
        if let Some(usd) = card.raw.as_ref().filter(|p| p.currency == "USD").map(|p| p.amount) {
            set_price(&mut card, usd, per, q.nights);
        }
        out.push(card);
    }
    out
}

/// Sorts the cards (by distance or price, a higher rating breaking a tie), keeps those that fit, and picks.
pub fn rank_stays(cards: &[StayCard], q: &StaySearchQuery) -> (Vec<StayCard>, Picks) {
    let fits = |c: &&StayCard| {
        q.max_price.zip(c.per_night).is_none_or(|(max, p)| p <= max)
            && (q.kind != "hotel" || c.kind != "hostel")
            && (q.kind != "hostel" || c.kind == "hostel")
            && (q.kind != "apartment" || c.kind == "apartment")
    };
    let mut sorted: Vec<StayCard> = cards.iter().filter(fits).cloned().collect();
    let or_last = |v: Option<f64>| v.unwrap_or(f64::INFINITY);
    sorted.sort_by(|a, b| {
        let distance = or_last(a.distance_m).total_cmp(&or_last(b.distance_m));
        let price = or_last(a.per_night).total_cmp(&or_last(b.per_night));
        let first = if q.near.is_some() { distance.then(price) } else { price.then(distance) };
        first.then(b.rating.unwrap_or(0.0).total_cmp(&a.rating.unwrap_or(0.0)))
    });
    // (place, price, distance)
    let priced: Vec<(usize, f64, Option<f64>)> = sorted.iter().enumerate().filter_map(|(i, c)| Some((i, c.per_night?, c.distance_m))).collect();
    let with_distance: Vec<(usize, f64, f64)> = priced.iter().filter_map(|&(i, p, d)| Some((i, p, d?))).collect();
    let mut picks = Picks {
        near: with_distance.iter().copied().reduce(|a, b| if b.2 < a.2 { b } else { a }).map(|x| x.0),
        cheap: priced.iter().copied().reduce(|a, b| if b.1 < a.1 { b } else { a }).map(|x| x.0),
        balanced: None,
    };
    if with_distance.len() >= 3 {
        // The balance: the smallest sum of price and distance, each as a share of its largest value.
        let max_price = with_distance.iter().fold(0.0, |m: f64, x| m.max(x.1));
        let max_distance = with_distance.iter().fold(0.0, |m: f64, x| m.max(x.2));
        let score = |x: &(usize, f64, f64)| x.1 / max_price + x.2 / max_distance;
        let mid = with_distance.iter().copied().filter(|x| Some(x.0) != picks.near && Some(x.0) != picks.cheap);
        picks.balanced = mid.reduce(|a, b| if score(&b) < score(&a) { b } else { a }).map(|x| x.0);
    }
    (sorted, picks)
}

/// Stay searches with a cooldown cache per address.
#[derive(Default)]
pub struct StaySearchService {
    cache: ReadCache<Vec<StayCard>>,
}

impl StaySearchService {
    pub fn new() -> Self {
        StaySearchService { cache: ReadCache::new() }
    }

    /// `reader` is `None` without a private browser: the answer then has the links only. `log` says what was read.
    #[allow(clippy::too_many_arguments)]
    pub fn search(&mut self, query: StaySearchQuery, reader: Option<&dyn PrivateReader>, rates: &mut dyn Rates, now: &dyn Fn() -> f64, stop: &AtomicBool, log: &mut dyn FnMut(&str, bool, &str)) -> StaysResult {
        let links = stay_links(&query);
        let mut all = Vec::new();
        let mut read = false;
        let mut note = if reader.is_some() { "" } else { "no-browser" };
        let second = query.currency2.as_ref().map(|c| rates.usd_to(c).map(|r| (c.clone(), r)));
        if let Some(reader) = reader {
            for link in links.iter().filter(|l| matches!(l.site, "booking" | "hostelworld")) {
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                let cards = match self.cache.get(&link.url, now()) {
                    Some(cards) => cards,
                    None => {
                        let host = Url::parse(&link.url).map(|u| u.host).unwrap_or_default();
                        match reader.read(&link.url) {
                            Ok(page) => {
                                let cards = page.as_ref().map(|p| extract_stays(link.site, p, &query)).unwrap_or_default();
                                if page.is_none() && note.is_empty() {
                                    note = "blocked";
                                }
                                let said = if cards.is_empty() { "no results read".to_string() } else { format!("{} stays", cards.len()) };
                                log(&host, page.is_some(), &said);
                                if page.is_some() {
                                    self.cache.set(&link.url, cards.clone(), now());
                                }
                                cards
                            }
                            Err(why) => {
                                note = if stop.load(Ordering::Relaxed) { "stopped" } else { "error" };
                                log(&host, false, head(&why, 80));
                                continue;
                            }
                        }
                    }
                };
                read |= !cards.is_empty();
                for mut card in cards {
                    let raw = card.raw.take().filter(|r| card.per_night.is_none() && r.currency != "USD");
                    if let Some(raw) = raw {
                        if let Some(r) = rates.usd_to(raw.currency).filter(|r| r.rate > 0.0) {
                            let per = card.site == "hostelworld";
                            set_price(&mut card, raw.amount / r.rate, per, query.nights);
                        }
                    }
                    all.push(card);
                }
            }
            if !read && note.is_empty() {
                note = "empty";
            }
        }
        let (mut stays, picks) = rank_stays(&all, &query);
        stays.truncate(20);
        let read_note = if read { String::new() } else { note.to_string() };
        StaysResult { query, links, stays, picks, read, read_note, second, fetched_at: now() }
    }
}
