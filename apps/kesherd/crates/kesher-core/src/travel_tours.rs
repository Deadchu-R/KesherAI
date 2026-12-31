//! SD6.7 (SD-29): tour and activity search, `travel/tours.ts`: the public result pages of GetYourGuide and Viator, read
//! through the caller's private browser, and the deep links that are always given. Library only: nothing calls it yet.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::date;
use kesher_base::js::{found, head, len, one_space, pattern, trim};

use crate::engines::js::truthy;
use crate::json::Value;
use crate::net::url::Url;
use crate::travel_rank::add_days;
use crate::travel_site_read::{blocks_for, free_cancel_in, money_in, on_site, page_lines, page_links, reviews_in, short_id, without_prices, Money, PageRead, PrivateReader, ReadCache};
use crate::travel_weather::form_encode;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TourSearchQuery {
    pub city: String,
    pub date: Option<String>,
    pub interests: Vec<String>,
    pub max_price: Option<f64>,
    pub currency2: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TourSite {
    GetYourGuide,
    Viator,
}

impl TourSite {
    pub fn key(self) -> &'static str {
        match self {
            TourSite::GetYourGuide => "getyourguide",
            TourSite::Viator => "viator",
        }
    }

    fn host(self) -> &'static str {
        match self {
            TourSite::GetYourGuide => "getyourguide.com",
            TourSite::Viator => "viator.com",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TourLink {
    pub site: TourSite,
    pub url: String,
}

/// One tour as read.
#[derive(Debug, Clone, PartialEq)]
pub struct TourCard {
    pub id: String,
    pub site: TourSite,
    pub name: String,
    pub duration_h: Option<f64>,
    pub rating: Option<f64>,
    pub reviews: Option<f64>,
    pub meeting: Option<String>,
    pub free_cancel: Option<bool>,
    pub cancel_text: Option<String>,
    /// USD, per person.
    pub price: Option<f64>,
    /// The price as the page showed it, before conversion.
    pub raw: Option<Money>,
    pub url: String,
}

/// A free or well-known place, as the caller named it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub name: String,
    pub note: Option<String>,
    pub free: bool,
}

/// The exchange rate of a currency to one US dollar.
#[derive(Debug, Clone, PartialEq)]
pub struct Rate {
    pub rate: f64,
    pub date: String,
    pub stale: bool,
}

/// The ECB rates.
pub trait Rates {
    fn usd_to(&mut self, currency: &str) -> Option<Rate>;
}

#[derive(Debug, Clone, PartialEq)]
pub struct ToursResult {
    pub query: TourSearchQuery,
    pub links: Vec<TourLink>,
    pub tours: Vec<TourCard>,
    pub places: Vec<Place>,
    pub read: bool,
    pub read_note: String,
    /// The second currency's rate: `None` when none was asked, `Some(None)` when it is unknown.
    pub second: Option<Option<(String, Rate)>>,
    pub fetched_at: f64,
}

/// `String(v ?? "")` without control characters, spaces collapsed, cut; `None` when empty.
pub(crate) fn clean(v: Option<&Value>, max: usize) -> Option<String> {
    let text = match v {
        None | Some(Value::Null) => return None,
        Some(v) => crate::js_coerce::string(v),
    };
    let printable: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let cut = head(trim(&one_space(&printable)), max).to_string();
    (!cut.is_empty()).then_some(cut)
}

pub(crate) fn given(v: Option<&Value>) -> Option<&Value> {
    v.filter(|v| !matches!(v, Value::Null) && v.as_str() != Some(""))
}

/// Cleans a tour search's parameters (from the model or the page); the error is the text of a refusal.
pub fn clean_tour_search(raw: &Value, now: f64) -> Result<(TourSearchQuery, Vec<Place>), String> {
    let city = clean(raw.get("city"), 80).ok_or("city is needed (a city name).")?;
    let mut query = TourSearchQuery { city, ..TourSearchQuery::default() };
    if let Some(v) = raw.get("date").filter(|v| v.as_str() != Some("")) {
        let text = crate::js_coerce::string(v);
        let d = trim(&text);
        if add_days(d, 0).as_deref() != Some(d) {
            return Err("date must be YYYY-MM-DD.".into());
        }
        if Some(d) < date::iso(now).get(..10) {
            return Err("date is in the past.".into());
        }
        query.date = Some(d.to_string());
    }
    let interests: Vec<&Value> = match raw.get("interests") {
        Some(Value::Arr(items)) => items.iter().collect(),
        Some(v @ Value::Str(_)) => vec![v],
        _ => Vec::new(),
    };
    query.interests = interests.into_iter().filter_map(|i| clean(Some(i), 40)).take(5).collect();
    if let Some(v) = given(raw.get("maxPrice")) {
        let p = crate::js_coerce::number(v);
        if !(p > 0.0 && p <= 100_000.0) {
            return Err("maxPrice must be a number above 0 (USD per person).".into());
        }
        query.max_price = Some((p + 0.5).floor());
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
            query.currency2 = Some(c);
        }
    }
    let mut places = Vec::new();
    if let Some(Value::Arr(list)) = raw.get("places") {
        for p in list.iter().take(12) {
            let object = matches!(p, Value::Obj(_) | Value::Arr(_));
            let Some(name) = clean(if object { p.get("name") } else { Some(p) }, 80) else { continue };
            places.push(Place { name, note: clean(p.get("note"), 160), free: p.get("free") == Some(&Value::Bool(true)) });
        }
    }
    Ok((query, places))
}

/// The deep links of a search on both sites.
pub fn tour_links(q: &TourSearchQuery) -> Vec<TourLink> {
    let mut words = q.interests.clone();
    words.push(q.city.clone());
    let text = form_encode(&words.join(" "));
    let mut g = format!("https://www.getyourguide.com/s/?q={text}&currency=USD");
    let mut v = format!("https://www.viator.com/searchResults/all?text={text}&currency=USD");
    if let Some(date) = q.date.as_deref().map(form_encode) {
        g.push_str(&format!("&date_from={date}&date_to={date}"));
        v.push_str(&format!("&startDate={date}&endDate={date}"));
    }
    vec![TourLink { site: TourSite::GetYourGuide, url: g }, TourLink { site: TourSite::Viator, url: v }]
}

macro_rules! fixed {
    ($source:expr) => {{
        static MATCHER: OnceLock<RegexMatcher> = OnceLock::new();
        MATCHER.get_or_init(|| pattern($source, true))
    }};
}

fn first_group<'a>(matcher: &RegexMatcher, text: &'a str) -> Option<&'a str> {
    let mut captures = matcher.new_captures().ok()?;
    if !matcher.captures(text.as_bytes(), &mut captures).ok()? {
        return None;
    }
    captures.get(1).map(|m| &text[m])
}

/// A tour's own address on the site, without its query.
pub fn tour_url(site: TourSite, href: &str) -> Option<String> {
    let ok = on_site(href, &[site.host()])?;
    let u = Url::parse(ok.split('#').next()?)?;
    let path = u.path.split('?').next()?.to_string();
    // Dot segments are not resolved here, so an address that has them is refused.
    let dots = path.split('/').any(|part| matches!(part.to_ascii_lowercase().replace("%2e", ".").as_str(), "." | ".."));
    let item = match site {
        TourSite::GetYourGuide => fixed!(r"-t[0-9]+/?$"),
        TourSite::Viator => fixed!(r"/tours/[^/]+/[^/]+/d[0-9]+-[A-Za-z0-9]+/?$"),
    };
    (!dots && found(item, &path)).then(|| Url { path, ..u }.href())
}

fn decimal(text: &str) -> Option<f64> {
    text.replacen(',', ".", 1).parse().ok()
}

/// A rating out of 5 on its own line: `4.7`, `4.7/5`, `Rated 4.7 out of 5`.
pub fn stars_in(line: &str) -> Option<f64> {
    let stars = fixed!(r"^(?:(?:Rated|Rating|דירוג){S}*:?{S}*)?([0-9](?:[.,][0-9])?)(?:{S}*(?:/|out of){S}*5)?$");
    decimal(first_group(stars, trim(line))?).filter(|n| (0.0..=5.0).contains(n))
}

/// Hours from "3 hours", "2.5-hour", "90 minutes", "3 שעות".
pub fn duration_in(line: &str) -> Option<f64> {
    // The last group stands for the TypeScript's `(?![a-z])`.
    let hours = fixed!(r"([0-9]+(?:[.,][0-9]+)?){S}*(?:hours?|hrs?|h|שעות|שעה)(?:[^a-z]|$)");
    if let Some(h) = first_group(hours, line) {
        return decimal(h);
    }
    let minutes = fixed!(r"([0-9]+){S}*(?:minutes?|mins?|דקות|דק')");
    let m: f64 = first_group(minutes, line)?.parse().ok()?;
    Some((m / 60.0 * 100.0 + 0.5).floor() / 100.0)
}

/// The price of a card: a struck-through original comes first, so the last of the leading price-only lines is taken.
fn current_price(block: &[String]) -> Option<Money> {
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

/// Reads a site's result page into tour cards.
pub fn extract_tours(site: TourSite, read: &PageRead) -> Vec<TourCard> {
    let mut items: Vec<(String, String)> = Vec::new();
    for link in page_links(read) {
        let name = trim(&one_space(&link.label)).to_string();
        let Some(url) = tour_url(site, &link.href) else { continue };
        if len(&name) < 3 || items.iter().any(|i| i.1 == url) {
            continue;
        }
        items.push((name, url));
    }
    let names: Vec<String> = items.iter().map(|i| i.0.clone()).collect();
    let mut out = Vec::new();
    for (name, block) in blocks_for(&page_lines(&read.text), &names, 16).into_iter().take(25) {
        let Some((name, url)) = items.iter().find(|i| i.0 == name) else { continue };
        let raw = current_price(&block);
        let price = raw.as_ref().filter(|p| p.currency == "USD").map(|p| p.amount);
        let mut card = TourCard { id: short_id(url), site, name: head(name, 140).to_string(), duration_h: None, rating: None, reviews: None, meeting: None, free_cancel: None, cancel_text: None, price, raw, url: url.clone() };
        for l in &block {
            card.rating = card.rating.or_else(|| stars_in(l));
            card.reviews = card.reviews.or_else(|| reviews_in(l));
            if card.duration_h.is_none() && found(fixed!("duration|hours?|hrs?|שעות|minutes?|דקות"), l) {
                card.duration_h = duration_in(l);
            }
            if card.meeting.is_none() {
                card.meeting = first_group(fixed!(r"(?:meeting point|meet at|נקודת מפגש){S}*:?{S}*(.{3,100})"), l).map(|m| trim(m).to_string());
            }
            if let (None, Some(free)) = (card.free_cancel, free_cancel_in(l)) {
                card.free_cancel = Some(free);
                card.cancel_text = Some(head(l, 90).to_string());
            }
        }
        out.push(card);
    }
    out
}

/// Cheapest first (unknown prices last), a higher rating breaking a tie; over `max_price` is left out.
pub fn rank_tours(cards: &[TourCard], max_price: Option<f64>) -> Vec<TourCard> {
    let mut kept: Vec<TourCard> = cards.iter().filter(|c| max_price.zip(c.price).is_none_or(|(max, p)| p <= max)).cloned().collect();
    let price = |c: &TourCard| c.price.unwrap_or(f64::INFINITY);
    let rating = |c: &TourCard| c.rating.unwrap_or(0.0);
    kept.sort_by(|a, b| price(a).total_cmp(&price(b)).then(rating(b).total_cmp(&rating(a))));
    kept
}

/// Tour searches with a cooldown cache per address.
#[derive(Default)]
pub struct TourSearchService {
    cache: ReadCache<Vec<TourCard>>,
}

impl TourSearchService {
    pub fn new() -> Self {
        TourSearchService { cache: ReadCache::new() }
    }

    /// `reader` is `None` without a private browser: the answer then has the links only. `log` says what was read.
    #[allow(clippy::too_many_arguments)]
    pub fn search(&mut self, query: TourSearchQuery, places: Vec<Place>, reader: Option<&dyn PrivateReader>, rates: &mut dyn Rates, now: &dyn Fn() -> f64, stop: &AtomicBool, log: &mut dyn FnMut(&str, bool, &str)) -> ToursResult {
        let links = tour_links(&query);
        let mut found = Vec::new();
        let mut read = false;
        let mut note = if reader.is_some() { "" } else { "no-browser" };
        let second = query.currency2.as_ref().map(|c| rates.usd_to(c).map(|r| (c.clone(), r)));
        if let Some(reader) = reader {
            for link in &links {
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                let cards = match self.cache.get(&link.url, now()) {
                    Some(cards) => cards,
                    None => {
                        let host = Url::parse(&link.url).map(|u| u.host).unwrap_or_default();
                        match reader.read(&link.url) {
                            Ok(page) => {
                                let cards = page.as_ref().map(|p| extract_tours(link.site, p)).unwrap_or_default();
                                if page.is_none() && note.is_empty() {
                                    note = "blocked";
                                }
                                let said = if cards.is_empty() { "no results read".to_string() } else { format!("{} tours", cards.len()) };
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
                    if card.price.is_none() {
                        if let Some(raw) = &card.raw {
                            if let Some(r) = rates.usd_to(raw.currency).filter(|r| r.rate > 0.0) {
                                card.price = Some((raw.amount / r.rate * 100.0 + 0.5).floor() / 100.0);
                            }
                        }
                    }
                    card.raw = None;
                    found.push(card);
                }
            }
            if !read && note.is_empty() {
                note = "empty";
            }
        }
        let mut tours = rank_tours(&found, query.max_price);
        tours.truncate(20);
        let read_note = if read { String::new() } else { note.to_string() };
        ToursResult { query, links, tours, places, read, read_note, second, fetched_at: now() }
    }
}
