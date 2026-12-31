//! Saved travel options ("☆ Save" on a flight or stay card), ported from `packages/core/src/travel/saved.ts` (R172).
//!
//! The decisions, arguments and texts of `cleanSaved` and the `SavedTravel` store, with the disk behind a small
//! trait: no real disk, network or program in a test. A delete never leaves the folder it was given: the store
//! only ever writes the one file it was made with, through a `.tmp` sibling, and the folder is the file's own.

use std::collections::HashMap;
use std::sync::Mutex;

use kesher_base::js::{head, trim};

use crate::json::Value;
use crate::parts_update::pretty_one;

/// Most saved options.
pub const MAX_SAVED: usize = 50;

/// The longest name the user can give a saved option.
pub const MAX_LABEL: usize = 60;

fn is_obj(v: &Value) -> bool {
    matches!(v, Value::Obj(_))
}

/// `num(v, lo, hi)`: a finite number in range, else `None`.
fn num(v: Option<&Value>, lo: f64, hi: f64) -> Option<f64> {
    match v?.as_f64() {
        Some(n) if n.is_finite() && n >= lo && n <= hi => Some(n),
        _ => None,
    }
}

/// `text(v, max)`: the text without control characters, trimmed and cut to `max` (UTF-16 units, as JavaScript).
fn text(v: Option<&Value>, max: usize) -> String {
    let Some(s) = v.and_then(Value::as_str) else { return String::new() };
    let kept: String = s.chars().filter(|c| (*c as u32) >= 32).collect();
    head(trim(&kept), max).to_string()
}

fn shaped(s: &str, shape: &[u8]) -> bool {
    s.len() == shape.len() && s.bytes().zip(shape).all(|(b, p)| match p {
        b'0' => b.is_ascii_digit(),
        b'A' => b.is_ascii_uppercase(),
        p => b == *p,
    })
}

fn day_ok(s: &str) -> bool {
    shaped(s, b"0000-00-00")
}

fn code_ok(s: &str) -> bool {
    shaped(s, b"AAA")
}

fn time_ok(s: &str) -> bool {
    shaped(s, b"00:00")
}

/// An `https` address with a host, cut to 600. Stricter than `new URL`: no spaces or control characters, a plain host
/// name or address and a numeric port.
fn https_url(u: &str) -> Option<String> {
    let rest = u.get(..8).filter(|p| p.eq_ignore_ascii_case("https://")).and_then(|_| u.get(8..))?;
    if u.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let authority = rest.split(['/', '?', '#', '\\']).next()?;
    let host_port = authority.rsplit('@').next()?;
    let (host, port) = match host_port.strip_prefix('[') {
        Some(v6) => {
            let (host, after) = v6.split_once(']')?;
            host.parse::<std::net::Ipv6Addr>().ok()?;
            (host, if after.is_empty() { None } else { Some(after.strip_prefix(':')?) })
        }
        None => {
            let (host, port) = host_port.split_once(':').map_or((host_port, None), |(h, p)| (h, Some(p)));
            if !host.chars().all(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_')) {
                return None;
            }
            (host, port)
        }
    };
    if host.is_empty() || port.is_some_and(|p| !p.is_empty() && p.parse::<u16>().is_err()) {
        return None;
    }
    Some(head(u, 600).to_string())
}

/// The children's ages of a saved flight, checked like a search's; ages that do not pass are dropped (the card still
/// saves, as a search with adults only). `cleanChildAges` from `service.ts`, in the shape `savedChildAges` wraps it.
fn saved_child_ages(raw: Option<&Value>, adults: f64) -> Option<Vec<f64>> {
    let number = |v: &Value| crate::js_coerce::number(v);
    let list: Vec<f64> = match raw {
        None | Some(Value::Null) => return Some(Vec::new()),
        Some(Value::Str(s)) if s.is_empty() => return Some(Vec::new()),
        Some(Value::Arr(items)) => items.iter().map(number).collect(),
        Some(v @ Value::Num(_)) => vec![number(v)],
        Some(v) => crate::js_coerce::string(v)
            .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
            .filter(|part| !part.is_empty())
            .map(|part| number(&Value::text(part)))
            .collect(),
    };
    if list.iter().any(|a| !a.is_finite() || a.fract() != 0.0 || !(0.0..=17.0).contains(a)) {
        return None;
    }
    if adults + list.len() as f64 > 9.0 {
        return None;
    }
    if list.iter().filter(|a| **a < 2.0).count() > adults as usize {
        return None;
    }
    Some(list)
}

/// A checked leg, or `None`.
fn clean_leg(v: Option<&Value>) -> Option<SavedLeg> {
    let Value::Obj(_) = v? else { return None };
    let stops = num(v.unwrap().get("stops"), 0.0, 5.0)?;
    let lays = match v.unwrap().get("layovers") {
        Some(Value::Arr(items)) => items
            .iter()
            .filter(|l| is_obj(l) && l.get("at").and_then(Value::as_str).is_some_and(code_ok))
            .take(4)
            .map(|l| SavedLayover {
                at: l.get("at").unwrap().as_str().unwrap().to_string(),
                minutes: num(l.get("minutes"), 0.0, 7.0 * 1440.0).map(|m| m.round()),
            })
            .collect::<Vec<_>>(),
        _ => Vec::new(),
    };
    let mut leg = SavedLeg {
        stops: stops.round(),
        depart: None,
        arrive: None,
        minutes: None,
        layovers: None,
    };
    if let Some(d) = v.unwrap().get("depart").and_then(Value::as_str) {
        if time_ok(d) {
            leg.depart = Some(d.to_string());
        }
    }
    if let Some(a) = v.unwrap().get("arrive").and_then(Value::as_str) {
        if time_ok(a) {
            leg.arrive = Some(a.to_string());
        }
    }
    if let Some(m) = num(v.unwrap().get("minutes"), 1.0, 7.0 * 1440.0) {
        leg.minutes = Some(m.round());
    }
    if !lays.is_empty() {
        leg.layovers = Some(lays);
    }
    Some(leg)
}

/// What `cleanSaved` returns: the parts of a saved item, or why it is refused.
#[derive(Debug, Clone, PartialEq)]
#[allow(clippy::large_enum_variant)] // one value per request
pub enum Cleaned {
    /// The parts of a saved item.
    Ok {
        /// The kind.
        kind: String,
        /// The title.
        title: String,
        /// The search, so a price tracking can look again.
        query: Value,
        /// What the card showed.
        card: SavedCard,
    },
    /// Why it is refused.
    Error(String),
}

/// One connection of a saved flight.
#[derive(Debug, Clone, PartialEq)]
pub struct SavedLayover {
    /// The airport code.
    pub at: String,
    /// The wait, minutes.
    pub minutes: Option<f64>,
}

/// One direction of a saved flight.
#[derive(Debug, Clone, PartialEq)]
pub struct SavedLeg {
    /// The departure time.
    pub depart: Option<String>,
    /// The arrival time.
    pub arrive: Option<String>,
    /// Connections (0 = direct).
    pub stops: f64,
    /// Flying time in minutes.
    pub minutes: Option<f64>,
    /// The connections in order.
    pub layovers: Option<Vec<SavedLayover>>,
}

/// What the card showed.
#[derive(Debug, Clone, PartialEq)]
pub struct SavedCard {
    /// Airline (flight) or the place's name (stay).
    pub name: String,
    /// The source.
    pub source: String,
    /// The price as the source gave it.
    pub price: f64,
    /// The currency.
    pub currency: String,
    /// The shekel price, when known.
    pub ils: Option<f64>,
    /// Per passenger / guest.
    pub per_person: Option<bool>,
    /// How many people.
    pub people: f64,
    /// The outbound leg.
    pub out: Option<SavedLeg>,
    /// The return leg.
    pub back: Option<SavedLeg>,
    /// Checked bag included (flights).
    pub bags: Option<bool>,
    /// Stays: nights.
    pub nights: Option<f64>,
    /// The rating out of 10.
    pub rating: Option<f64>,
    /// Tours: how long it lasts, hours.
    pub hours: Option<f64>,
    /// A weather score 0-100.
    pub weather: Option<f64>,
    /// The link, https only.
    pub url: Option<String>,
}

impl SavedCard {
    /// The card as JSON, in the TypeScript's member order.
    pub fn to_value(&self) -> Value {
        let mut out: Vec<(String, Value)> = vec![
            ("name".into(), Value::text(self.name.clone())),
            ("source".into(), Value::text(self.source.clone())),
            ("price".into(), Value::number(self.price)),
            ("currency".into(), Value::text(self.currency.clone())),
            ("people".into(), Value::number(self.people)),
        ];
        if let Some(ils) = self.ils {
            out.push(("ils".into(), Value::number(ils)));
        }
        if let Some(per_person) = self.per_person {
            out.push(("perPerson".into(), Value::Bool(per_person)));
        }
        if let Some(leg) = &self.out {
            out.push(("out".into(), leg_value(leg)));
        }
        if let Some(back) = &self.back {
            out.push(("back".into(), leg_value(back)));
        }
        if let Some(bags) = self.bags {
            out.push(("bags".into(), Value::Bool(bags)));
        }
        if let Some(nights) = self.nights {
            out.push(("nights".into(), Value::number(nights)));
        }
        if let Some(rating) = self.rating {
            out.push(("rating".into(), Value::number(rating)));
        }
        if let Some(hours) = self.hours {
            out.push(("hours".into(), Value::number(hours)));
        }
        if let Some(weather) = self.weather {
            out.push(("weather".into(), Value::number(weather)));
        }
        if let Some(url) = &self.url {
            out.push(("url".into(), Value::text(url.clone())));
        }
        Value::Obj(out)
    }
}

fn leg_value(leg: &SavedLeg) -> Value {
    let mut out: Vec<(String, Value)> = Vec::new();
    out.push(("stops".into(), Value::number(leg.stops)));
    if let Some(depart) = &leg.depart {
        out.push(("depart".into(), Value::text(depart.clone())));
    }
    if let Some(arrive) = &leg.arrive {
        out.push(("arrive".into(), Value::text(arrive.clone())));
    }
    if let Some(minutes) = leg.minutes {
        out.push(("minutes".into(), Value::number(minutes)));
    }
    if let Some(layovers) = &leg.layovers {
        out.push((
            "layovers".into(),
            Value::Arr(
                layovers
                    .iter()
                    .map(|l| {
                        let mut m: Vec<(String, Value)> = vec![("at".into(), Value::text(l.at.clone()))];
                        if let Some(minutes) = l.minutes {
                            m.push(("minutes".into(), Value::number(minutes)));
                        }
                        Value::Obj(m)
                    })
                    .collect(),
            ),
        ));
    }
    Value::Obj(out)
}

/// Checks what the page sends to save: the kind, the search and the card. Only https links are kept.
pub fn clean_saved(body: &Value) -> Cleaned {
    let b = if is_obj(body) { body } else { &Value::Null };
    let kind = match b.get("kind").and_then(Value::as_str) {
        Some("flight") => "flight",
        Some("stay") => "stay",
        Some("tour") => "tour",
        _ => return Cleaned::Error("kind must be flight, stay or tour.".into()),
    };
    let q = b.get("query").filter(|v| is_obj(v)).unwrap_or(&Value::Null);
    let (query, title) = match kind {
        "flight" => {
            let from = q.get("from").and_then(Value::as_str).unwrap_or("").to_uppercase();
            let to = q.get("to").and_then(Value::as_str).unwrap_or("").to_uppercase();
            let depart = match q.get("depart").and_then(Value::as_str) {
                Some(d) if day_ok(d) => d.to_string(),
                _ => String::new(),
            };
            let ret = match q.get("return").and_then(Value::as_str) {
                Some(r) if day_ok(r) && r >= depart.as_str() => Some(r.to_string()),
                _ => None,
            };
            if !code_ok(&from) || !code_ok(&to) || depart.is_empty() {
                return Cleaned::Error("A saved flight needs from, to and the departure day.".into());
            }
            let adults = num(q.get("adults"), 1.0, 9.0).unwrap_or(1.0).round();
            let mut query: Vec<(String, Value)> = vec![
                ("from".into(), Value::text(from.clone())),
                ("to".into(), Value::text(to.clone())),
                ("depart".into(), Value::text(depart.clone())),
            ];
            if let Some(ret) = &ret {
                query.push(("return".into(), Value::text(ret.clone())));
            }
            query.push(("adults".into(), Value::number(adults)));
            let raw = q.get("child_ages").filter(|v| **v != Value::Null).or_else(|| q.get("childAges"));
            if let Some(ages) = saved_child_ages(raw, adults) {
                if !ages.is_empty() {
                    query.push(("childAges".into(), Value::Arr(ages.iter().map(|a| Value::number(*a)).collect())));
                }
            }
            let cabin = match q.get("cabin").and_then(Value::as_str) {
                Some(c) if ["economy", "premium_economy", "business", "first"].contains(&c) => c.to_string(),
                _ => "economy".to_string(),
            };
            query.push(("cabin".into(), Value::text(cabin)));
            let title = format!("{from} → {to} · {depart}{}", ret.map(|r| format!(" – {r}")).unwrap_or_default());
            (Value::Obj(query), title)
        }
        "tour" => {
            let city = text(q.get("city"), 60);
            let date = q.get("date").and_then(Value::as_str).filter(|d| day_ok(d)).map(str::to_string);
            if city.is_empty() {
                return Cleaned::Error("A saved tour needs the city.".into());
            }
            let mut query: Vec<(String, Value)> = vec![("city".into(), Value::text(city.clone()))];
            if let Some(date) = &date {
                query.push(("date".into(), Value::text(date.clone())));
            }
            let title = format!("{city}{}", date.map(|d| format!(" · {d}")).unwrap_or_default());
            (Value::Obj(query), title)
        }
        _ => {
            let city = text(q.get("city"), 60);
            let checkin = match q.get("checkin").and_then(Value::as_str) {
                Some(d) if day_ok(d) => d.to_string(),
                _ => String::new(),
            };
            let checkout = match q.get("checkout").and_then(Value::as_str) {
                Some(d) if day_ok(d) && d > checkin.as_str() => d.to_string(),
                _ => String::new(),
            };
            if city.is_empty() || checkin.is_empty() || checkout.is_empty() {
                return Cleaned::Error("A saved stay needs the city and both days.".into());
            }
            let guests = num(q.get("guests"), 1.0, 16.0).unwrap_or(1.0).round();
            let query = Value::Obj(vec![
                ("city".into(), Value::text(city.clone())),
                ("checkin".into(), Value::text(checkin.clone())),
                ("checkout".into(), Value::text(checkout.clone())),
                ("guests".into(), Value::number(guests)),
            ]);
            let title = format!("{city} · {checkin} – {checkout}");
            (query, title)
        }
    };
    let c = b.get("card").filter(|v| is_obj(v)).unwrap_or(&Value::Null);
    let price = num(c.get("price"), 0.01, 1e9);
    let currency = match c.get("currency").and_then(Value::as_str) {
        Some(cur) if code_ok(cur) => cur.to_string(),
        _ => String::new(),
    };
    let (Some(price), true) = (price, !currency.is_empty()) else {
        return Cleaned::Error("The card needs a price and its currency.".into());
    };
    let out = clean_leg(c.get("out"));
    let back = clean_leg(c.get("back"));
    let url = c.get("url").and_then(Value::as_str).and_then(https_url);
    let card = SavedCard {
        name: text(c.get("name"), 80),
        source: text(c.get("source"), 30),
        price,
        currency,
        ils: num(c.get("ils"), 0.01, 1e9).map(|v| v.round()),
        per_person: (c.get("perPerson") == Some(&Value::Bool(true))).then_some(true),
        people: num(c.get("people"), 1.0, 16.0).unwrap_or(1.0).round(),
        out,
        back,
        bags: match c.get("bags") {
            Some(Value::Bool(b)) => Some(*b),
            _ => None,
        },
        nights: num(c.get("nights"), 1.0, 60.0).map(|v| v.round()),
        rating: num(c.get("rating"), 0.0, 10.0),
        hours: num(c.get("hours"), 0.1, 240.0).map(|v| (v * 10.0).round() / 10.0),
        weather: num(c.get("weather"), 0.0, 100.0).map(|v| v.round()),
        url,
    };
    Cleaned::Ok {
        kind: kind.to_string(),
        title,
        query,
        card,
    }
}

/// The disk the store reads and writes: one file, through a `.tmp` sibling.
/// The writer creates the file for its owner only (mode 0600), and the folder when it is missing.
pub trait SavedDisk {
    /// The text of the file, or `None` when it is not there.
    fn read(&self, file: &str) -> Option<String>;
    /// Writes `text` to `file` (the caller writes the `.tmp` sibling first, then swaps it in).
    fn write(&self, file: &str, text: &str) -> Result<(), String>;
    /// Swaps the `.tmp` sibling in over `file`.
    fn replace(&self, tmp: &str, file: &str) -> Result<(), String>;
}

/// A disk that keeps its files in memory, for tests.
#[derive(Default)]
pub struct MemoryDisk {
    files: Mutex<HashMap<String, String>>,
}

impl MemoryDisk {
    /// An empty disk.
    pub fn new() -> Self {
        Self::default()
    }
}

impl SavedDisk for MemoryDisk {
    fn read(&self, file: &str) -> Option<String> {
        self.files.lock().unwrap().get(file).cloned()
    }
    fn write(&self, file: &str, text: &str) -> Result<(), String> {
        self.files.lock().map_err(|e| e.to_string())?.insert(file.to_string(), text.to_string());
        Ok(())
    }
    fn replace(&self, tmp: &str, file: &str) -> Result<(), String> {
        let mut files = self.files.lock().map_err(|e| e.to_string())?;
        let text = files.remove(tmp).ok_or("nothing to replace with")?;
        files.insert(file.to_string(), text);
        Ok(())
    }
}

/// Converts a price in a currency to shekels, when the rate is known.
pub type ToIls = dyn Fn(f64, &str) -> Option<f64>;

/// The saved options, on disk.
pub struct SavedTravel<D: SavedDisk> {
    file: String,
    disk: D,
    now: Box<dyn Fn() -> f64>,
    to_ils: Option<Box<ToIls>>,
    list: Vec<Value>,
    loaded: bool,
}

impl<D: SavedDisk> SavedTravel<D> {
    /// @param file - `travel-saved.json`.
    /// @param disk - The disk (a fake in tests).
    /// @param now - The clock (tests).
    /// @param to_ils - Converts a price to shekels (ECB rate), so cards saved in another currency compare in ₪;
    ///   `None` when the rate is not known (the card keeps its own currency).
    pub fn new(
        file: impl Into<String>,
        disk: D,
        now: Box<dyn Fn() -> f64>,
        to_ils: Option<Box<ToIls>>,
    ) -> Self {
        Self {
            file: file.into(),
            disk,
            now,
            to_ils,
            list: Vec::new(),
            loaded: false,
        }
    }

    /// A file that cannot be parsed is an error, so it is never written over.
    fn load(&mut self) -> Result<(), String> {
        if self.loaded {
            return Ok(());
        }
        if let Some(text) = self.disk.read(&self.file) {
            let parsed = Value::parse(&text).filter(|v| *v != Value::Null).ok_or("The saved options file cannot be read.")?;
            if let Some(Value::Arr(items)) = parsed.get("saved") {
                self.list = items.iter().filter(|x| x.get("id").and_then(Value::as_str).is_some() && x.get("card").is_some_and(is_obj)).cloned().collect();
            }
        }
        self.loaded = true;
        Ok(())
    }

    fn save(&self) -> Result<(), String> {
        let text = pretty_one(&Value::Obj(vec![("saved".into(), Value::Arr(self.list.clone()))]));
        let tmp = format!("{}.tmp", self.file);
        self.disk.write(&tmp, &text)?;
        self.disk.replace(&tmp, &self.file)
    }

    /// Every saved option, newest first (a copy).
    pub fn all(&mut self) -> Result<Vec<Value>, String> {
        self.load()?;
        let mut items = self.list.clone();
        items.sort_by(|a, b| {
            let at = a.get("savedAt").and_then(Value::as_f64).unwrap_or(0.0);
            let bt = b.get("savedAt").and_then(Value::as_f64).unwrap_or(0.0);
            bt.partial_cmp(&at).unwrap_or(std::cmp::Ordering::Equal)
        });
        Ok(items)
    }

    /// One saved option, or `None`.
    pub fn get(&mut self, id: &str) -> Result<Option<Value>, String> {
        self.load()?;
        Ok(self.list.iter().find(|x| x.get("id").and_then(Value::as_str) == Some(id)).cloned())
    }

    /// Saves an option (the same card twice is kept once: the newer copy).
    pub fn add(&mut self, body: &Value) -> Result<Value, String> {
        let cleaned = clean_saved(body);
        let Cleaned::Ok { kind, title, query, mut card } = cleaned else {
            return Err(match cleaned {
                Cleaned::Error(e) => e,
                Cleaned::Ok { .. } => unreachable!(),
            });
        };
        if card.ils.is_none() {
            let ils = if card.currency == "ILS" {
                Some(card.price)
            } else {
                self.to_ils.as_ref().and_then(|f| f(card.price, &card.currency))
            };
            if let Some(ils) = ils {
                if ils.is_finite() && ils > 0.0 {
                    card.ils = Some(ils.round());
                }
            }
        }
        self.load()?;
        let same = self.list.iter().position(|x| {
            x.get("kind").and_then(Value::as_str) == Some(kind.as_str())
                && x.get("title").and_then(Value::as_str) == Some(title.as_str())
                && x.get("card").and_then(|c| c.get("name")).and_then(Value::as_str) == Some(card.name.as_str())
                && x.get("card").and_then(|c| c.get("source")).and_then(Value::as_str) == Some(card.source.as_str())
                && x.get("card").and_then(|c| c.get("out")).and_then(|o| o.get("depart")).and_then(Value::as_str)
                    == card.out.as_ref().and_then(|o| o.depart.as_deref())
                && x.get("card").and_then(|c| c.get("back")).and_then(|b| b.get("depart")).and_then(Value::as_str)
                    == card.back.as_ref().and_then(|b| b.depart.as_deref())
        });
        if let Some(at) = same {
            // As `Object.assign`: the id, the user's label and the members' order stay.
            let fresh = item_value(&kind, &title, &query, &card);
            if let (Value::Obj(members), Value::Obj(fresh)) = (&mut self.list[at], fresh) {
                for (key, value) in fresh.into_iter().chain([("savedAt".to_string(), Value::number((self.now)()))]) {
                    put(members, &key, value);
                }
            }
            self.save()?;
            return Ok(self.list[at].clone());
        }
        if self.list.len() >= MAX_SAVED {
            return Err(format!("Up to {MAX_SAVED} saved options: remove one first."));
        }
        let mut item = item_value(&kind, &title, &query, &card);
        if let Value::Obj(members) = &mut item {
            members.insert(0, ("id".into(), Value::text(id8())));
            members.insert(1, ("savedAt".into(), Value::number((self.now)())));
        }
        self.list.push(item.clone());
        self.save()?;
        Ok(item)
    }

    /// Gives a saved option the user's own name (an empty name goes back to the airline / place).
    pub fn rename(&mut self, id: &str, label: &Value) -> Result<Option<Value>, String> {
        self.load()?;
        let Some(at) = self.list.iter().position(|x| x.get("id").and_then(Value::as_str) == Some(id)) else { return Ok(None) };
        let t = text(Some(label), MAX_LABEL);
        if let Value::Obj(members) = &mut self.list[at] {
            if t.is_empty() {
                members.retain(|(k, _)| k != "label");
            } else {
                put(members, "label", Value::text(t));
            }
        }
        self.save()?;
        Ok(Some(self.list[at].clone()))
    }

    /// Whether the option existed (removed).
    pub fn remove(&mut self, id: &str) -> Result<bool, String> {
        self.load()?;
        let before = self.list.len();
        self.list.retain(|x| x.get("id").and_then(Value::as_str) != Some(id));
        if before == self.list.len() {
            return Ok(false);
        }
        self.save()?;
        Ok(true)
    }
}

fn put(members: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(member) => member.1 = value,
        None => members.push((key.to_string(), value)),
    }
}

fn item_value(kind: &str, title: &str, query: &Value, card: &SavedCard) -> Value {
    Value::Obj(vec![
        ("kind".into(), Value::text(kind.to_string())),
        ("title".into(), Value::text(title.to_string())),
        ("query".into(), query.clone()),
        ("card".into(), card.to_value()),
    ])
}

/// An 8-character id, from the clock and a counter (the TypeScript uses `randomUUID().slice(0, 8)`).
fn id8() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    format!("{:08x}", n.wrapping_mul(0x9e3779b97f4a7c15) ^ (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0)))
        .chars()
        .take(8)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body() -> Value {
        Value::parse(
            r#"{"kind":"flight","query":{"from":"tlv","to":"FCO","depart":"2027-03-10","return":"2027-03-17","adults":2},"card":{"name":"Wizz Air","source":"google","price":327,"currency":"USD","ils":1184,"perPerson":true,"people":2,"out":{"depart":"06:10","arrive":"09:05","stops":1,"minutes":295,"layovers":[{"at":"ATH","minutes":70},{"at":"bad"}]},"bags":false,"url":"https://www.google.com/travel/flights?q=x"}}"#,
        )
        .unwrap()
    }

    #[test]
    fn clean_saved_checks_the_card() {
        let Cleaned::Ok { title, card, .. } = clean_saved(&body()) else { panic!("clean") };
        assert_eq!(title, "TLV → FCO · 2027-03-10 – 2027-03-17");
        assert_eq!(card.bags, Some(false));
        assert_eq!(card.out.as_ref().unwrap().layovers.as_ref().unwrap().len(), 1);
        assert_eq!(card.out.as_ref().unwrap().layovers.as_ref().unwrap()[0].at, "ATH");
    }

    #[test]
    fn clean_saved_refuses_bad_bodies() {
        assert!(matches!(clean_saved(&Value::parse(r#"{"kind":"car"}"#).unwrap()), Cleaned::Error(_)));
        assert!(matches!(clean_saved(&Value::parse(r#"{"kind":"flight","query":{"from":"TLV","to":"FCO"},"card":{"price":1,"currency":"USD"}}"#).unwrap()), Cleaned::Error(_)));
        assert!(matches!(clean_saved(&Value::parse(r#"{"kind":"flight","query":{"from":"TLV","to":"FCO","depart":"2027-03-10"},"card":{"name":"x"}}"#).unwrap()), Cleaned::Error(_)));
    }

    #[test]
    fn store_keeps_the_same_card_once_and_removes() {
        let mut store = SavedTravel::new("travel-saved.json", MemoryDisk::new(), Box::new(|| 1000.0), None);
        let a = store.add(&body()).unwrap();
        let b = store.add(&body()).unwrap();
        assert_eq!(a.get("id"), b.get("id"));
        assert_eq!(store.all().unwrap().len(), 1);
        let id = a.get("id").and_then(Value::as_str).unwrap().to_string();
        assert!(store.remove(&id).unwrap());
        assert!(!store.remove(&id).unwrap());
    }

    #[test]
    fn rename_cuts_and_clears() {
        let mut store = SavedTravel::new("travel-saved.json", MemoryDisk::new(), Box::new(|| 1000.0), None);
        let a = store.add(&body()).unwrap();
        let id = a.get("id").and_then(Value::as_str).unwrap().to_string();
        let renamed = store.rename(&id, &Value::text("  Rome\u{7} with the kids  ")).unwrap().unwrap();
        assert_eq!(renamed.get("label").and_then(Value::as_str), Some("Rome with the kids"));
        let long = store.rename(&id, &Value::text("x".repeat(200))).unwrap().unwrap();
        assert_eq!(long.get("label").and_then(Value::as_str).unwrap().len(), MAX_LABEL);
        let cleared = store.rename(&id, &Value::text("")).unwrap().unwrap();
        assert_eq!(cleared.get("label"), None);
        assert!(store.rename("nope", &Value::text("x")).unwrap().is_none());
    }

    #[test]
    fn a_saved_again_card_keeps_its_name_and_a_damaged_file_is_left_alone() {
        let mut store = SavedTravel::new("f", MemoryDisk::new(), Box::new(|| 1.0), None);
        let id = store.add(&body()).unwrap().get("id").and_then(Value::as_str).unwrap().to_string();
        store.rename(&id, &Value::text("mine")).unwrap();
        assert_eq!(store.add(&body()).unwrap().get("label").and_then(Value::as_str), Some("mine"));
        let disk = MemoryDisk::new();
        disk.write("f", "{broken").unwrap();
        let mut store = SavedTravel::new("f", disk, Box::new(|| 1.0), None);
        assert!(store.add(&body()).is_err());
        assert_eq!(store.disk.read("f").as_deref(), Some("{broken"));
    }
}
