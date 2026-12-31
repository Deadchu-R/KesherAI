//! Price watches (port of `packages/core/src/travel/watches.ts`): the decisions (is a watch due, is a new price worth
//! an alert), the texts and the poll loop. Nothing here touches the disk or the network: the schedule grammar of the
//! chat, the price lookup and the phone alert are the small traits [`ScheduleGrammar`] and [`WatchDeps`]. The file
//! (`travel-watches.json`) and the random ids are left to the caller.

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
