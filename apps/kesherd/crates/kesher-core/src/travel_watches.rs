//! Price watches (port of `packages/core/src/travel/watches.ts`): the decisions (is a watch due, is a new price worth
//! an alert), the texts and the poll loop. Nothing here touches the disk or the network: the schedule grammar of the
//! chat, the price lookup and the phone alert are the small traits [`ScheduleGrammar`] and [`WatchDeps`]. The file
//! (`travel-watches.json`) is kept by [`TravelWatches`]; its timer (a poll every 10 minutes) is left to the caller.

use std::io::Write as _;
use std::path::{Path, PathBuf};

use aws_lc_rs::rand::{SecureRandom as _, SystemRandom};

use kesher_base::js;
use kesher_base::json::Value;

/// Most watches at once.
pub const MAX_WATCHES: usize = 10;
/// Most polls of one watch in a day.
pub const MAX_POLLS_PER_DAY: u32 = 4;
/// Price points kept per watch.
pub const MAX_HISTORY: usize = 60;
/// Default hours between polls.
pub const DEFAULT_EVERY_HOURS: f64 = 6.0;
/// Most polls in a day of a watch with its own schedule.
pub const MAX_SCHEDULED_POLLS_PER_DAY: u32 = 24;
/// Default alert thresholds: a drop of 8 % or of 150 shekels.
pub const DEFAULT_DROP: DropRule = DropRule { percent: 8.0, shekel: 150.0 };
/// How many looks a watch keeps in its "last checks" log.
pub const MAX_CHECKS: usize = 10;

/// Alert thresholds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DropRule {
    /// Share of the last price, in percent.
    pub percent: f64,
    /// Shekels.
    pub shekel: f64,
}

/// One price seen.
#[derive(Debug, Clone, PartialEq)]
pub struct PricePoint {
    /// When (ms).
    pub at: i64,
    /// The cheapest price then, in shekels.
    pub ils: f64,
    /// Who offers it.
    pub who: Option<String>,
}

/// Why an alert went out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Alert {
    /// The price dropped.
    Drop,
    /// The price went under the user's highest price.
    Target,
}

impl Alert {
    /// The word the TypeScript writes.
    pub fn as_str(self) -> &'static str {
        match self {
            Alert::Drop => "drop",
            Alert::Target => "target",
        }
    }
}

/// One look of a watch, good or not.
#[derive(Debug, Clone, PartialEq)]
pub struct CheckLog {
    /// When (ms).
    pub at: i64,
    /// The cheapest price found.
    pub ils: Option<f64>,
    /// Who offers it.
    pub who: Option<String>,
    /// Why the look failed.
    pub error: Option<String>,
    /// This look sent a phone alert.
    pub alert: Option<Alert>,
}

/// What a watch looks at.
#[derive(Debug, Clone, PartialEq)]
pub enum Query {
    /// A flight.
    Flight {
        /// Origin.
        from: String,
        /// Destination.
        to: String,
        /// Day of departure, "YYYY-MM-DD".
        depart: String,
        /// Day of return.
        ret: Option<String>,
    },
    /// A stay.
    Stay {
        /// The city.
        city: String,
        /// First night, "YYYY-MM-DD".
        checkin: String,
        /// Day of leaving.
        checkout: String,
    },
}

/// A saved watch.
#[derive(Debug, Clone, PartialEq)]
pub struct Watch {
    /// Its id.
    pub id: String,
    /// What it looks at.
    pub query: Query,
    /// Tell me when the price is at or under this.
    pub max_ils: Option<f64>,
    /// Paused by the user.
    pub paused: bool,
    /// When it was made (ms).
    pub created_at: i64,
    /// The last poll (ms).
    pub last_poll_at: Option<i64>,
    /// The local day of `polls_today`.
    pub poll_day: Option<String>,
    /// Polls on `poll_day`.
    pub polls_today: u32,
    /// The prices seen, oldest first.
    pub history: Vec<PricePoint>,
    /// The day an alert last went out.
    pub last_alert_day: Option<String>,
    /// The last problem.
    pub last_error: Option<String>,
    /// The trip is over: the watch stopped by itself.
    pub expired: bool,
    /// Its own schedule text; empty text counts as none, as in the TypeScript.
    pub schedule: Option<String>,
    /// Next look of a scheduled watch (ms).
    pub next_at: Option<i64>,
    /// Stop looking after this day, inclusive.
    pub until: Option<String>,
    /// Tell me on a drop of this share (%).
    pub drop_percent: Option<f64>,
    /// A name for the lists.
    pub title: Option<String>,
    /// The last [`MAX_CHECKS`] looks, oldest first.
    pub checks: Vec<CheckLog>,
}

/// The kinds of schedule the chat grammar knows, as far as a watch cares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScheduleKind {
    /// One time (a watch refuses it).
    Once,
    /// A repeat; the normalized text.
    Repeat(String),
}

/// The chat's schedule grammar (`chat-schedule.ts`), which this module does not own.
pub trait ScheduleGrammar {
    /// Reads a schedule text: its kind, or the reason it is refused.
    fn parse(&self, when: &str, now: i64) -> Result<ScheduleKind, String>;
    /// The next run of a repeating schedule after `after` (ms).
    fn next_run(&self, when: &str, after: i64) -> i64;
}

/// Reads a tracking schedule: a repeat of the chat grammar (a one-time date is refused).
///
/// # Errors
/// The reason it is refused.
pub fn track_schedule(grammar: &dyn ScheduleGrammar, when: &str, now: i64) -> Result<String, String> {
    match grammar.parse(when, now)? {
        ScheduleKind::Once => Err("A price tracking repeats: give \"every N hours\", \"daily HH:MM\", \"weekdays HH:MM\" or \"weekly mon HH:MM\".".to_string()),
        ScheduleKind::Repeat(text) => Ok(text),
    }
}

/// The next look of a scheduled watch after `after` (ms); six hours on when the text is not a schedule.
pub fn next_look(grammar: &dyn ScheduleGrammar, when: &str, after: i64) -> i64 {
    match grammar.parse(when, after) {
        Err(_) => after + 6 * 3_600_000,
        Ok(_) => grammar.next_run(when, after),
    }
}

/// The day "YYYY-MM-DD" of a time, for a zone `offset_min` minutes east of UTC (the TypeScript uses the machine's).
pub fn day_key(ms: i64, offset_min: i64) -> String {
    let days = (ms + offset_min * 60_000).div_euclid(86_400_000);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y}-{m:02}-{d:02}")
}

fn start_of(w: &Watch) -> &str {
    match &w.query {
        Query::Flight { depart, .. } => depart,
        Query::Stay { checkin, .. } => checkin,
    }
}

/// Whether a watch may be polled now: not paused or over, under today's budget, and the wait since the last poll is up.
pub fn is_due(w: &Watch, now: i64, every_hours: f64, offset_min: i64) -> bool {
    if w.paused || w.expired {
        return false;
    }
    let today = day_key(now, offset_min);
    if start_of(w) < today.as_str() {
        return false;
    }
    let polled_today = w.poll_day.as_deref() == Some(today.as_str());
    if w.schedule.as_deref().is_some_and(|s| !s.is_empty()) {
        if w.until.as_deref().is_some_and(|u| !u.is_empty() && u < today.as_str()) {
            return false;
        }
        if polled_today && w.polls_today >= MAX_SCHEDULED_POLLS_PER_DAY {
            return false;
        }
        return now >= w.next_at.unwrap_or(w.created_at);
    }
    if polled_today && w.polls_today >= MAX_POLLS_PER_DAY {
        return false;
    }
    let wait = every_hours.max(1.0) * 3_600_000.0;
    w.last_poll_at.is_none_or(|last| (now - last) as f64 >= wait)
}

/// An alert worth sending.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Hit {
    /// Why.
    pub reason: Alert,
    /// The earlier price.
    pub from: f64,
    /// How far it fell.
    pub drop: f64,
}

/// Whether a new price is worth an alert. Never twice the same day, never for a rise.
pub fn detect_drop(w: &Watch, ils: f64, rule: DropRule, now: i64, offset_min: i64) -> Option<Hit> {
    let prev = w.history.last();
    if w.last_alert_day.as_deref() == Some(day_key(now, offset_min).as_str()) {
        return None;
    }
    let scheduled = w.schedule.as_deref().is_some_and(|s| !s.is_empty());
    if let (None, true, Some(max)) = (prev, scheduled, w.max_ils) {
        if ils <= max {
            return Some(Hit { reason: Alert::Target, from: ils, drop: 0.0 });
        }
    }
    let prev = prev?;
    if ils >= prev.ils {
        return None;
    }
    let drop = prev.ils - ils;
    let percent = w.drop_percent.unwrap_or(rule.percent);
    if (w.drop_percent.is_none() && drop >= rule.shekel) || (drop / prev.ils) * 100.0 >= percent {
        return Some(Hit { reason: Alert::Drop, from: prev.ils, drop });
    }
    match w.max_ils {
        Some(max) if ils <= max && prev.ils > max => Some(Hit { reason: Alert::Target, from: prev.ils, drop }),
        _ => None,
    }
}

/// A short name for a watch: "TLV → FCO · 2027-03-12".
pub fn watch_label(q: &Query) -> String {
    match q {
        Query::Flight { from, to, depart, ret } => {
            let back = ret.as_deref().filter(|r| !r.is_empty()).map(|r| format!(" – {r}")).unwrap_or_default();
            format!("{from} → {to} · {depart}{back}")
        }
        Query::Stay { city, checkin, checkout } => format!("{city} · {checkin} – {checkout}"),
    }
}

/// What the poll loop needs from outside.
pub trait WatchDeps {
    /// Looks the price up: the cheapest offer in shekels and who offers it, or why not.
    fn price(&mut self, w: &Watch) -> Result<(f64, String), String>;
    /// Tells the phone.
    fn notify(&mut self, title: &str, body: &str);
    /// Thresholds and wait in hours.
    fn rule(&self) -> (DropRule, f64);
}

/// Groups digits by thousands as `toLocaleString("en-US")` does for a whole or fractional price.
fn money(x: f64) -> String {
    let rounded = (x * 1000.0).round() / 1000.0;
    let text = format!("{}", rounded.abs());
    let (int, frac) = text.split_once('.').map_or((text.as_str(), ""), |(i, f)| (i, f));
    let mut out = String::new();
    for (i, c) in int.chars().enumerate() {
        if i > 0 && (int.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    if !frac.is_empty() {
        out.push('.');
        out.push_str(frac);
    }
    if rounded < 0.0 { format!("-{out}") } else { out }
}

fn log_check(w: &mut Watch, c: CheckLog) {
    w.checks.push(c);
    if w.checks.len() > MAX_CHECKS {
        let extra = w.checks.len() - MAX_CHECKS;
        w.checks.drain(..extra);
    }
}

/// Looks at every watch that is due (one at a time), records the price and alerts on a drop.
///
/// # Returns
/// How many watches were polled.
pub fn poll_due(list: &mut [Watch], only: Option<&[String]>, deps: &mut dyn WatchDeps, grammar: &dyn ScheduleGrammar, now: i64, offset_min: i64) -> usize {
    let mut polled = 0;
    for w in list.iter_mut() {
        if only.is_some_and(|o| !o.contains(&w.id)) {
            continue;
        }
        let (rule, every) = deps.rule();
        let today = day_key(now, offset_min);
        if !w.expired && (start_of(w) < today.as_str() || w.until.as_deref().is_some_and(|u| !u.is_empty() && u < today.as_str())) {
            w.expired = true;
            continue;
        }
        if !is_due(w, now, every, offset_min) {
            continue;
        }
        if let Some(s) = w.schedule.clone().filter(|s| !s.is_empty()) {
            w.next_at = Some(next_look(grammar, &s, now));
        }
        polled += 1;
        // The poll counts against the budget even when it fails.
        w.polls_today = if w.poll_day.as_deref() == Some(today.as_str()) { w.polls_today + 1 } else { 1 };
        w.poll_day = Some(today.clone());
        w.last_poll_at = Some(now);
        let (ils, who) = match deps.price(w) {
            Err(e) => {
                let e: String = e.chars().take(200).collect();
                w.last_error = Some(e.clone());
                log_check(w, CheckLog { at: now, ils: None, who: None, error: Some(e), alert: None });
                continue;
            }
            Ok(r) => r,
        };
        w.last_error = None;
        let hit = detect_drop(w, ils, rule, now, offset_min);
        w.history.push(PricePoint { at: now, ils, who: Some(who.clone()) });
        if w.history.len() > MAX_HISTORY {
            let extra = w.history.len() - MAX_HISTORY;
            w.history.drain(..extra);
        }
        log_check(w, CheckLog { at: now, ils: Some(ils), who: Some(who.clone()).filter(|x| !x.is_empty()), error: None, alert: hit.map(|h| h.reason) });
        if let Some(h) = hit {
            w.last_alert_day = Some(today);
            let name = w.title.clone().unwrap_or_else(|| watch_label(&w.query));
            let head = format!("{name}: ₪{}", money(ils));
            let lead = if h.reason == Alert::Target { "Now under your limit".to_string() } else { format!("Down ₪{}", money(h.drop)) };
            deps.notify(&head, &format!("{lead} (was ₪{}) · {who}", money(h.from)));
        }
    }
    polled
}

/// A new watch from a chat's tracking.
pub struct Track<'a> {
    pub kind: &'a str,
    pub query: Value,
    pub when: &'a str,
    pub until: Option<&'a str>,
    pub max_ils: Option<f64>,
    pub drop_percent: Option<f64>,
    pub saved_id: Option<&'a str>,
    pub title: Option<&'a str>,
}

/// The clock of one call: the time now (ms) and the local zone's offset from UTC.
#[derive(Clone, Copy)]
pub struct Now {
    pub ms: i64,
    pub offset_min: i64,
}

type Members = Vec<(String, Value)>;

fn set(members: &mut Members, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(member) => member.1 = value,
        None => members.push((key.to_string(), value)),
    }
}

fn delete(members: &mut Members, key: &str) {
    members.retain(|(k, _)| k != key);
}

fn int(x: i64) -> Value {
    Value::number(x as f64)
}

fn string_of(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn number_of(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn id_of(w: &Value) -> &str {
    w.get("id").and_then(Value::as_str).unwrap_or_default()
}

fn expired(w: &Value) -> bool {
    w.get("expired") == Some(&Value::Bool(true))
}

/// The fields the decisions read, from a stored watch.
fn watch_of(w: &Value) -> Watch {
    let empty = Value::Obj(Vec::new());
    let q = w.get("query").unwrap_or(&empty);
    let text = |k: &str| string_of(q, k).unwrap_or_default();
    let query = if w.get("kind").and_then(Value::as_str) == Some("flight") {
        Query::Flight { from: text("from"), to: text("to"), depart: text("depart"), ret: string_of(q, "return") }
    } else {
        Query::Stay { city: text("city"), checkin: text("checkin"), checkout: text("checkout") }
    };
    let ms = |k: &str| number_of(w, k).map(|x| x as i64);
    let history = match w.get("history") {
        Some(Value::Arr(points)) => points
            .iter()
            .map(|p| PricePoint { at: number_of(p, "at").unwrap_or_default() as i64, ils: number_of(p, "ils").unwrap_or_default(), who: string_of(p, "who") })
            .collect(),
        _ => Vec::new(),
    };
    Watch {
        id: id_of(w).to_string(),
        query,
        max_ils: number_of(w, "maxIls"),
        paused: w.get("paused") == Some(&Value::Bool(true)),
        created_at: ms("createdAt").unwrap_or_default(),
        last_poll_at: ms("lastPollAt"),
        poll_day: string_of(w, "pollDay"),
        polls_today: number_of(w, "pollsToday").unwrap_or_default() as u32,
        history,
        last_alert_day: string_of(w, "lastAlertDay"),
        last_error: string_of(w, "lastError"),
        expired: expired(w),
        schedule: string_of(w, "schedule"),
        next_at: ms("nextAt"),
        until: string_of(w, "until"),
        drop_percent: number_of(w, "dropPercent"),
        title: string_of(w, "title").filter(|t| !t.is_empty()),
        checks: Vec::new(),
    }
}

/// Appends to a stored list and keeps its last `most`.
fn push_capped(members: &mut Members, key: &str, item: Value, most: usize) {
    let mut items = match members.iter().find(|(k, _)| k == key) {
        Some((_, Value::Arr(items))) => items.clone(),
        _ => Vec::new(),
    };
    items.push(item);
    let extra = items.len().saturating_sub(most);
    items.drain(..extra);
    set(members, key, Value::Arr(items));
}

/// Writes what one poll changed back into the stored watch, in the order the TypeScript sets the keys.
fn write_back(stored: &mut Value, before: &Watch, after: &Watch) {
    let Value::Obj(m) = stored else { return };
    if after.expired && !before.expired {
        set(m, "expired", Value::Bool(true));
    }
    if after.last_poll_at == before.last_poll_at && after.polls_today == before.polls_today {
        return;
    }
    if let Some(next) = after.next_at.filter(|_| after.schedule.as_deref().is_some_and(|s| !s.is_empty())) {
        set(m, "nextAt", int(next));
    }
    set(m, "pollsToday", int(i64::from(after.polls_today)));
    set(m, "pollDay", Value::text(after.poll_day.clone().unwrap_or_default()));
    set(m, "lastPollAt", int(after.last_poll_at.unwrap_or_default()));
    let Some(check) = after.checks.last() else { return };
    let mut entry: Members = vec![("at".into(), int(check.at))];
    if let Some(error) = &check.error {
        set(m, "lastError", Value::text(error.clone()));
        entry.push(("error".into(), Value::text(error.clone())));
        push_capped(m, "checks", Value::Obj(entry), MAX_CHECKS);
        return;
    }
    delete(m, "lastError");
    if let Some(point) = after.history.last() {
        let point = vec![
            ("at".to_string(), int(point.at)),
            ("ils".to_string(), Value::number(point.ils)),
            ("who".to_string(), Value::text(point.who.clone().unwrap_or_default())),
        ];
        push_capped(m, "history", Value::Obj(point), MAX_HISTORY);
    }
    entry.push(("ils".into(), Value::number(check.ils.unwrap_or_default())));
    if let Some(who) = &check.who {
        entry.push(("who".into(), Value::text(who.clone())));
    }
    if let Some(alert) = check.alert {
        entry.push(("alert".into(), Value::text(alert.as_str())));
    }
    push_capped(m, "checks", Value::Obj(entry), MAX_CHECKS);
    if check.alert.is_some() {
        set(m, "lastAlertDay", Value::text(after.last_alert_day.clone().unwrap_or_default()));
    }
}

/// `JSON.stringify(value, null, 1)`.
fn pretty(value: &Value, depth: usize, out: &mut String) {
    let (open, close, items): (char, char, Vec<(Option<&String>, &Value)>) = match value {
        Value::Arr(a) if !a.is_empty() => ('[', ']', a.iter().map(|v| (None, v)).collect()),
        Value::Obj(o) if !o.is_empty() => ('{', '}', o.iter().map(|(k, v)| (Some(k), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (key, item)) in items.into_iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push('\n');
        out.push_str(&" ".repeat(depth + 1));
        if let Some(key) = key {
            out.push_str(&Value::text(key.clone()).write());
            out.push_str(": ");
        }
        pretty(item, depth + 1, out);
    }
    out.push('\n');
    out.push_str(&" ".repeat(depth));
    out.push(close);
}

/// `/^\d{4}-\d{2}-\d{2}$/` and not before today.
fn from_today(day: &str, today: &str) -> bool {
    let shaped = day.len() == 10 && day.bytes().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == b'-' } else { c.is_ascii_digit() });
    shaped && day >= today
}

const BAD_DAY: &str = "The last day must be a date from today on (YYYY-MM-DD).";

/// Eight random hex digits (the head of a random UUID).
fn random_id() -> String {
    let mut bytes = [0u8; 4];
    // Without the system's secure source no id is made.
    SystemRandom::new().fill(&mut bytes).expect("the system's random source");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The watches, on disk. An outer `Err` is a file that cannot be read or written; an inner one is told to the user.
pub struct TravelWatches {
    file: PathBuf,
    list: Option<Vec<Value>>,
    new_id: Box<dyn FnMut() -> String + Send>,
}

impl TravelWatches {
    pub fn new(file: PathBuf) -> Self {
        Self::with_ids(file, random_id)
    }

    /// With the given source of ids.
    pub fn with_ids(file: PathBuf, new_id: impl FnMut() -> String + Send + 'static) -> Self {
        TravelWatches { file, list: None, new_id: Box::new(new_id) }
    }

    /// The stored list, read once. Only a missing file is an empty list: any other failure is an error, so a file
    /// that cannot be read or parsed is never written over.
    fn load(&mut self) -> Result<&mut Vec<Value>, String> {
        if self.list.is_none() {
            let list = match std::fs::read(&self.file) {
                Ok(bytes) => {
                    let json = Value::parse(&String::from_utf8_lossy(&bytes)).ok_or("The price watches file is not valid JSON.")?;
                    match json.get("watches") {
                        Some(Value::Arr(items)) => items
                            .iter()
                            .filter(|w| w.get("id").and_then(Value::as_str).is_some() && matches!(w.get("history"), Some(Value::Arr(_))))
                            .cloned()
                            .collect(),
                        _ => Vec::new(),
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
                Err(e) => return Err(e.to_string()),
            };
            self.list = Some(list);
        }
        Ok(self.list.get_or_insert_with(Vec::new))
    }

    fn save(&mut self) -> Result<(), String> {
        let list = self.load()?.clone();
        let mut text = String::new();
        pretty(&Value::Obj(vec![("watches".to_string(), Value::Arr(list))]), 0, &mut text);
        if let Some(folder) = self.file.parent() {
            std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        }
        write_private(&self.file, text.as_bytes()).map_err(|e| e.to_string())
    }

    pub fn all(&mut self) -> Result<Vec<Value>, String> {
        Ok(self.load()?.clone())
    }

    /// Changes one watch and saves; `Ok(false)`: no such watch.
    fn change(&mut self, id: &str, edit: impl FnOnce(&mut Members)) -> Result<bool, String> {
        match self.load()?.iter_mut().find(|w| id_of(w) == id) {
            Some(Value::Obj(members)) => edit(members),
            _ => return Ok(false),
        }
        self.save()?;
        Ok(true)
    }

    pub fn set_title(&mut self, id: &str, title: &str) -> Result<bool, String> {
        let title = js::head(js::trim(title), 80).to_string();
        self.change(id, |w| if title.is_empty() { delete(w, "title") } else { set(w, "title", Value::text(title)) })
    }

    pub fn set_paused(&mut self, id: &str, paused: bool) -> Result<bool, String> {
        self.change(id, |w| set(w, "paused", Value::Bool(paused)))
    }

    pub fn remove(&mut self, id: &str) -> Result<bool, String> {
        let list = self.load()?;
        let before = list.len();
        list.retain(|w| id_of(w) != id);
        if list.len() == before {
            return Ok(false);
        }
        self.save()?;
        Ok(true)
    }

    fn full(&mut self) -> Result<bool, String> {
        Ok(self.load()?.iter().filter(|w| !expired(w)).count() >= MAX_WATCHES)
    }

    fn keep(&mut self, watch: Members) -> Result<Value, String> {
        let watch = Value::Obj(watch);
        self.load()?.push(watch.clone());
        self.save()?;
        Ok(watch)
    }

    fn fresh(&mut self, kind: &str, query: Value) -> Members {
        vec![("id".into(), Value::text((self.new_id)())), ("kind".into(), Value::text(kind)), ("query".into(), query)]
    }

    pub fn add(&mut self, kind: &str, query: Value, max_ils: Option<f64>, now: Now) -> Result<Result<Value, String>, String> {
        if self.full()? {
            return Ok(Err(format!("Up to {MAX_WATCHES} price watches at once: delete one in Settings › Travel first.")));
        }
        let mut w = self.fresh(kind, query);
        if let Some(max) = max_ils.filter(|m| *m > 0.0) {
            w.push(("maxIls".into(), Value::number((max + 0.5).floor())));
        }
        w.extend([("paused".into(), Value::Bool(false)), ("createdAt".into(), int(now.ms))]);
        w.extend([("pollsToday".into(), int(0)), ("history".into(), Value::Arr(Vec::new()))]);
        self.keep(w).map(Ok)
    }

    pub fn track(&mut self, t: Track<'_>, grammar: &dyn ScheduleGrammar, now: Now) -> Result<Result<Value, String>, String> {
        self.load()?;
        let when = match track_schedule(grammar, t.when, now.ms) {
            Ok(when) => when,
            Err(e) => return Ok(Err(e)),
        };
        if t.until.is_some_and(|u| !from_today(u, &day_key(now.ms, now.offset_min))) {
            return Ok(Err(BAD_DAY.to_string()));
        }
        if self.full()? {
            return Ok(Err(format!("Up to {MAX_WATCHES} price watches at once: delete one first.")));
        }
        let mut w = self.fresh(t.kind, t.query);
        w.extend([("paused".into(), Value::Bool(false)), ("createdAt".into(), int(now.ms))]);
        w.extend([("pollsToday".into(), int(0)), ("history".into(), Value::Arr(Vec::new()))]);
        w.extend([("schedule".into(), Value::text(when)), ("nextAt".into(), int(now.ms))]);
        if let Some(max) = t.max_ils.filter(|m| *m > 0.0) {
            w.push(("maxIls".into(), Value::number((max + 0.5).floor())));
        }
        if let Some(until) = t.until.filter(|u| !u.is_empty()) {
            w.push(("until".into(), Value::text(until)));
        }
        if let Some(percent) = t.drop_percent.filter(|p| *p > 0.0 && *p < 100.0) {
            w.push(("dropPercent".into(), Value::number((percent + 0.5).floor())));
        }
        if let Some(saved) = t.saved_id.filter(|s| !s.is_empty()) {
            w.push(("savedId".into(), Value::text(saved)));
        }
        if let Some(title) = t.title.filter(|s| !s.is_empty()) {
            w.push(("title".into(), Value::text(js::head(title, 80))));
        }
        self.keep(w).map(Ok)
    }

    /// `until`: `None` keeps the last day, `Some("")` removes it. Gives the next look and the schedule's text.
    #[allow(clippy::type_complexity)]
    pub fn reschedule(
        &mut self,
        id: &str,
        when: &str,
        until: Option<&str>,
        grammar: &dyn ScheduleGrammar,
        now: Now,
    ) -> Result<Option<Result<(i64, String), String>>, String> {
        if !self.load()?.iter().any(|w| id_of(w) == id) {
            return Ok(None);
        }
        let text = match track_schedule(grammar, when, now.ms) {
            Ok(text) => text,
            Err(e) => return Ok(Some(Err(e))),
        };
        if until.is_some_and(|u| !u.is_empty() && !from_today(u, &day_key(now.ms, now.offset_min))) {
            return Ok(Some(Err(BAD_DAY.to_string())));
        }
        let due = next_look(grammar, &text, now.ms);
        let schedule = text.clone();
        self.change(id, |w| {
            match until {
                Some("") => delete(w, "until"),
                Some(until) => set(w, "until", Value::text(until)),
                None => {}
            }
            set(w, "schedule", Value::text(schedule));
            set(w, "nextAt", int(due));
            delete(w, "expired");
        })?;
        Ok(Some(Ok((due, text))))
    }

    /// Looks one watch's price up now (within its daily budget).
    pub fn run_now(&mut self, id: &str, deps: &mut dyn WatchDeps, grammar: &dyn ScheduleGrammar, now: Now) -> Result<bool, String> {
        match self.load()?.iter_mut().find(|w| id_of(w) == id) {
            Some(Value::Obj(w)) => {
                if w.iter().any(|(k, v)| k == "schedule" && v.as_str().is_some_and(|s| !s.is_empty())) {
                    set(w, "nextAt", int(0));
                } else {
                    delete(w, "lastPollAt");
                }
            }
            _ => return Ok(false),
        }
        self.poll_due(Some(&[id.to_string()]), deps, grammar, now)?;
        Ok(true)
    }

    /// Polls the watches that are due and saves; gives how many were polled.
    pub fn poll_due(
        &mut self,
        only: Option<&[String]>,
        deps: &mut dyn WatchDeps,
        grammar: &dyn ScheduleGrammar,
        now: Now,
    ) -> Result<usize, String> {
        let mut polled = 0;
        for stored in self.load()?.iter_mut() {
            let before = watch_of(stored);
            let mut after = [before.clone()];
            polled += poll_due(&mut after, only, deps, grammar, now.ms, now.offset_min);
            write_back(stored, &before, &after[0]);
        }
        self.save()?;
        Ok(polled)
    }
}

/// Writes beside the file and renames over it; only the owner may read it.
pub(crate) fn write_private(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut name = file.as_os_str().to_owned();
    name.push(".tmp");
    let tmp = PathBuf::from(name);
    // A leftover would keep its own permissions.
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(&tmp)?.write_all(bytes)?;
    std::fs::rename(&tmp, file)
}
