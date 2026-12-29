//! The update drain and what an update waits for (port of packages/core/src/update-drain.ts and update-waits.ts, with
//! `updateWaitsOf` from packages/shared/src/update-waits.ts). A library nothing calls yet.
//!
//! Differences from the TypeScript, all because a Rust library has no services to read:
//! - the random code of `makeCode` is given by the caller ([`UpdateDrain::make_code_with`]);
//! - `readUpdateFacts` and `readUpdateWaits` take the readings (what the services answered) as a JSON [`Value`]:
//!   `activity`, `titles`, `run`, `jobs`, `agent`, `leadHold`, `leadSeen`, `workerHost`, `downloads`, `updating`,
//!   `study`, `localRuns`; the `waitingSince` argument only goes to the lead session's `hold`, so it is not here;
//! - `Date.parse` is read for `YYYY-MM-DDTHH:MM:SS[.fff]Z` only (anything else counts as not a date).

use crate::json::Value;

/// A drain longer than this tells the phone once.
pub const DRAIN_NOTIFY_MS: f64 = 90.0 * 60_000.0;
/// How long the "Install now" button's one-time code works.
pub const INSTALL_CODE_MS: f64 = 6.0 * 3_600_000.0;
/// The note a task shows while it waits for the update.
pub const DRAIN_NOTE: &str = "An update waits: new tasks start after it. / העדכון ממתין: משימות חדשות יתחילו אחריו.";

/// The shared flag the inbox, the work loop and the routines read, and the waiter sets.
pub struct UpdateDrain {
    now: Box<dyn Fn() -> f64>,
    since: Option<f64>,
    notified: bool,
    code: Option<(String, f64)>,
}

impl Default for UpdateDrain {
    fn default() -> Self {
        Self::new(|| {
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
        })
    }
}

impl UpdateDrain {
    /// A drain with the given clock (milliseconds).
    pub fn new(now: impl Fn() -> f64 + 'static) -> Self {
        Self { now: Box::new(now), since: None, notified: false, code: None }
    }

    /// Whether an update waits and no new run may start.
    pub fn pending(&self) -> bool {
        self.since.is_some()
    }

    /// How long the drain has lasted, in ms (0 when none).
    pub fn elapsed_ms(&self) -> f64 {
        self.since.map_or(0.0, |s| (self.now)() - s)
    }

    /// Starts draining (does nothing when it already does, so the clock keeps its start).
    pub fn begin(&mut self) {
        if self.since.is_none() {
            self.since = Some((self.now)());
        }
    }

    /// Stops draining; `keep_code` keeps the notification button's code.
    pub fn end(&mut self, keep_code: bool) {
        self.since = None;
        self.notified = false;
        if !keep_code {
            self.code = None;
        }
    }

    /// True once per drain, when it lasted over [`DRAIN_NOTIFY_MS`] and the phone was not told yet.
    pub fn take_long_notice(&mut self) -> bool {
        if self.since.is_none() || self.notified || self.elapsed_ms() < DRAIN_NOTIFY_MS {
            return false;
        }
        self.notified = true;
        true
    }

    /// Sets the button's code to `value` (the TypeScript draws 24 random bytes as base64url) and returns it.
    pub fn make_code_with(&mut self, value: &str) -> String {
        self.code = Some((value.to_string(), (self.now)() + INSTALL_CODE_MS));
        value.to_string()
    }

    /// Checks and uses the button's code: true once for the right, fresh code. A wrong guess leaves the code alone.
    pub fn use_code(&mut self, code: &str) -> bool {
        let Some((value, expires)) = self.code.as_ref() else { return false };
        if *expires <= (self.now)() {
            self.code = None;
            return false;
        }
        let (a, b) = (value.as_bytes(), code.as_bytes());
        // Compared in constant time (all bytes, no early exit).
        let same = a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0;
        if !same {
            return false;
        }
        self.code = None;
        true
    }
}

const NAME_MAX: usize = 80;
const PER_KIND: usize = 8;

/// JavaScript's `\s` (not Rust's `White_Space`: U+0085 is not one there, U+FEFF is).
fn is_js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// A name cut to 80 UTF-16 units, one line.
fn short(s: &str) -> String {
    let mut one = String::new();
    let mut gap = false;
    for c in s.chars() {
        if is_js_space(c) {
            gap = true;
        } else {
            if gap {
                one.push(' ');
                gap = false;
            }
            one.push(c);
        }
    }
    // A leading gap was pushed as a space (text followed it); a trailing one never was.
    let one = one.trim_start_matches(' ');
    let units: Vec<u16> = one.encode_utf16().collect();
    if units.len() > NAME_MAX {
        format!("{}…", String::from_utf16_lossy(&units[..NAME_MAX - 1]))
    } else {
        one.to_string()
    }
}

fn is_truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0 && !x.is_nan()),
        Some(_) => true,
    }
}

fn items_of<'a>(f: &'a Value, key: &str) -> &'a [Value] {
    match f.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn text_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn count(n: usize) -> Value {
    Value::number(n as f64)
}

fn defined(v: Option<&Value>) -> Option<Value> {
    v.cloned()
}

struct Item {
    members: Vec<(&'static str, Value)>,
    holds: bool,
    forceable: bool,
}

impl Item {
    fn new(kind: &str, mut rest: Vec<(&'static str, Value)>, holds: bool, forceable: bool) -> Item {
        let mut members = vec![("kind", Value::text(kind))];
        members.append(&mut rest);
        Item { members, holds, forceable }
    }
}

fn opt(key: &'static str, v: Option<Value>) -> Vec<(&'static str, Value)> {
    v.map(|v| (key, v)).into_iter().collect()
}

/// `updateWaitsOf`: the list of what an update waits for, from the facts.
pub fn update_waits_of(f: &Value, now: f64) -> Value {
    let mut items: Vec<Item> = Vec::new();
    let mut chats: Vec<&Value> = items_of(f, "chats").iter().collect();
    let running = |c: &Value| text_of(c, "status") == "running";
    chats.sort_by(|a, b| match (running(a), running(b)) {
        (x, y) if x == y => std::cmp::Ordering::Equal,
        (true, _) => std::cmp::Ordering::Less,
        _ => std::cmp::Ordering::Greater,
    });
    for c in chats.iter().take(PER_KIND) {
        let working = running(c);
        let mut m = vec![("name", Value::text(short(text_of(c, "name"))))];
        m.extend(opt("id", is_truthy(c.get("id")).then(|| c.get("id").cloned()).flatten()));
        m.extend(opt("since", defined(c.get("since"))));
        m.extend(opt("model", is_truthy(c.get("model")).then(|| Value::text(short(text_of(c, "model"))))));
        items.push(Item::new(if working { "chat" } else { "waiting-chat" }, m, working, true));
    }
    let more_working = chats.iter().skip(PER_KIND).filter(|c| running(c)).count();
    if more_working > 0 {
        items.push(Item::new("chat", vec![("count", count(more_working))], true, true));
    }
    if let Some(sw) = f.get("selfWork").filter(|v| is_truthy(Some(v))) {
        let goal = sw.get("goal").and_then(Value::as_str).unwrap_or("");
        let named = goal.trim_matches(is_js_space);
        let m = opt("name", (!named.is_empty()).then(|| Value::text(short(goal))));
        items.push(Item::new("self-work", m, !is_truthy(sw.get("ownProcess")), true));
    }
    let downloads = items_of(f, "downloads");
    for d in downloads.iter().take(PER_KIND) {
        let mut m = vec![("name", Value::text(short(text_of(d, "label"))))];
        m.extend(opt("id", is_truthy(d.get("id")).then(|| d.get("id").cloned()).flatten()));
        items.push(Item::new("download", m, true, true));
    }
    if downloads.len() > PER_KIND {
        items.push(Item::new("download", vec![("count", count(downloads.len() - PER_KIND))], true, true));
    }
    if let Some(a) = f.get("agentTask").filter(|v| is_truthy(Some(v))) {
        let mut m = vec![("name", Value::text(short(text_of(a, "title"))))];
        m.extend(opt("id", is_truthy(a.get("id")).then(|| a.get("id").cloned()).flatten()));
        items.push(Item::new("agent", m, true, true));
    }
    let positive = |key: &str| f.get(key).and_then(Value::as_f64).is_some_and(|x| x > 0.0);
    if positive("study") {
        items.push(Item::new("study", vec![("count", f.get("study").cloned().unwrap_or(Value::Null))], true, true));
    }
    if positive("engineBusy") {
        items.push(Item::new("engine", vec![("count", f.get("engineBusy").cloned().unwrap_or(Value::Null))], true, true));
    }
    for r in items_of(f, "localRuns").iter().take(PER_KIND) {
        let mut m = vec![("name", r.get("kind").cloned().unwrap_or(Value::Null))];
        m.extend(opt("since", defined(r.get("since"))));
        items.push(Item::new("local-run", m, true, true));
    }
    if let Some(l) = f.get("lead").filter(|v| is_truthy(Some(v))) {
        items.push(Item::new("lead", vec![("since", l.get("lastSeen").cloned().unwrap_or(Value::Null))], !is_truthy(l.get("capped")), true));
    }
    if is_truthy(f.get("updating")) {
        items.push(Item::new("update", Vec::new(), true, false));
    }
    for b in items_of(f, "builds").iter().take(PER_KIND) {
        let key = text_of(b, "key");
        let mut m = vec![("name", Value::text(short(key.split(':').next().unwrap_or(key))))];
        m.extend(opt("since", defined(b.get("since"))));
        items.push(Item::new("build", m, false, true));
    }
    // Holding items first (a stable sort, as JavaScript's).
    items.sort_by_key(|i| !i.holds);
    let holding = items.iter().filter(|i| i.holds).count();
    let can_force = items.iter().all(|i| !i.holds || i.forceable);
    let items = items
        .into_iter()
        .map(|mut i| {
            i.members.push(("holds", Value::Bool(i.holds)));
            i.members.push(("forceable", Value::Bool(i.forceable)));
            obj(i.members)
        })
        .collect();
    obj(vec![("items", Value::Arr(items)), ("holding", count(holding)), ("canForce", Value::Bool(can_force)), ("at", Value::number(now))])
}

/// `freeStateOf`: the waiter's counts from the facts.
pub fn free_state_of(f: &Value) -> Value {
    let mut m = vec![
        ("chats", count(items_of(f, "chats").iter().filter(|c| text_of(c, "status") == "running").count())),
        ("selfWork", Value::Bool(f.get("selfWork").is_some_and(|s| is_truthy(Some(s)) && !is_truthy(s.get("ownProcess"))))),
        ("downloads", count(items_of(f, "downloads").len())),
    ];
    m.extend(opt("updating", defined(f.get("updating"))));
    m.extend(opt("study", defined(f.get("study"))));
    if let Some(a) = f.get("agentTask").filter(|v| is_truthy(Some(v))) {
        m.extend(opt("agentTask", defined(a.get("title"))));
    }
    m.extend(opt("engineBusy", defined(f.get("engineBusy"))));
    m.push(("localRuns", count(items_of(f, "localRuns").len())));
    if f.get("lead").is_some_and(|l| is_truthy(Some(l)) && !is_truthy(l.get("capped"))) {
        m.push(("lead", Value::Bool(true)));
    }
    obj(m)
}

/// `Date.parse` for `YYYY-MM-DDTHH:MM:SS[.fff]Z` (None for anything else).
fn parse_iso(s: &str) -> Option<f64> {
    let b = s.as_bytes();
    let num = |from: usize, to: usize| -> Option<i64> {
        let part = s.get(from..to)?;
        part.bytes().all(|c| c.is_ascii_digit()).then(|| part.parse().ok())?
    };
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let (y, mo, d, h, mi, sec) = (num(0, 4)?, num(5, 7)?, num(8, 10)?, num(11, 13)?, num(14, 16)?, num(17, 19)?);
    let mut at = 19;
    let mut ms = 0;
    if b[at] == b'.' {
        let digits = s[at + 1..].bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            return None;
        }
        let frac = format!("{:0<3}", &s[at + 1..at + 1 + digits.min(3)]);
        ms = frac.parse::<i64>().ok()?;
        at += 1 + digits;
    }
    if &s[at..] != "Z" || !(1..=12).contains(&mo) || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59 {
        return None;
    }
    let (yy, mm) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = yy.div_euclid(400);
    let yoe = yy - era * 400;
    let doy = (153 * mm + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some((((days * 24 + h) * 60 + mi) * 60 + sec) as f64 * 1000.0 + ms as f64)
}

/// `readUpdateFacts`, from the readings (see the module notes).
pub fn read_update_facts(r: &Value) -> Value {
    let mut chats = Vec::new();
    if let Some(Value::Obj(activity)) = r.get("activity") {
        for (id, a) in activity {
            let title = r.get("titles").and_then(|t| t.get(id)).and_then(Value::as_str);
            let mut m = vec![("id", Value::text(id.clone())), ("name", Value::text(title.unwrap_or(id))), ("status", a.get("status").cloned().unwrap_or(Value::Null))];
            m.extend(opt("since", defined(a.get("since"))));
            m.extend(opt("model", is_truthy(a.get("model")).then(|| a.get("model").cloned()).flatten()));
            chats.push(obj(m));
        }
    }
    let run = r.get("run").filter(|v| matches!(v, Value::Obj(_)));
    let self_work = run.filter(|run| text_of(run, "status") == "running").map(|run| {
        let mut m = opt("goal", is_truthy(run.get("goal")).then(|| run.get("goal").cloned()).flatten());
        if is_truthy(r.get("workerHost")) {
            m.push(("ownProcess", Value::Bool(true)));
        }
        obj(m)
    });
    let downloads = items_of(r, "downloads")
        .iter()
        .filter(|j| matches!(text_of(j, "status"), "downloading" | "queued"))
        .map(|j| obj(vec![("id", j.get("id").cloned().unwrap_or(Value::Null)), ("label", j.get("label").cloned().unwrap_or(Value::Null))]))
        .collect();
    let jobs = items_of(r, "jobs");
    let compiling = jobs.iter().filter(|j| text_of(j, "key").starts_with("unreal-compile:")).count();
    let builds = jobs
        .iter()
        .filter(|j| !text_of(j, "key").starts_with("unreal-compile:"))
        .map(|j| {
            let mut m = vec![("key", j.get("key").cloned().unwrap_or(Value::Null))];
            if let Some(t) = parse_iso(text_of(j, "startedAt")).filter(|t| *t != 0.0) {
                m.push(("since", Value::number(t)));
            }
            obj(m)
        })
        .collect();
    let agent = r.get("agent").filter(|v| is_truthy(Some(v))).map(|a| obj(vec![("id", a.get("id").cloned().unwrap_or(Value::Null)), ("title", a.get("title").cloned().unwrap_or(Value::Null))]));
    let local_runs = items_of(r, "localRuns")
        .iter()
        .map(|x| {
            let mut m = vec![("kind", x.get("kind").cloned().unwrap_or(Value::Null))];
            m.extend(opt("since", defined(x.get("since"))));
            obj(m)
        })
        .collect();
    let hold = r.get("leadHold").and_then(Value::as_str).unwrap_or("none");
    let lead = (hold != "none").then(|| r.get("leadSeen")).flatten().map(|seen| {
        let mut m = vec![("lastSeen", seen.clone())];
        if hold == "capped" {
            m.push(("capped", Value::Bool(true)));
        }
        obj(m)
    });
    let mut m = vec![("chats", Value::Arr(chats))];
    m.extend(opt("selfWork", self_work));
    m.push(("downloads", Value::Arr(downloads)));
    m.push(("updating", r.get("updating").cloned().unwrap_or(Value::Null)));
    m.push(("study", r.get("study").filter(|v| matches!(v, Value::Num(_))).cloned().unwrap_or_else(|| Value::number(0.0))));
    m.extend(opt("agentTask", agent));
    m.push(("engineBusy", count(compiling)));
    m.push(("builds", Value::Arr(builds)));
    m.push(("localRuns", Value::Arr(local_runs)));
    m.extend(opt("lead", lead));
    obj(m)
}

/// `readUpdateWaits`, from the readings and the time now (ms).
pub fn read_update_waits(r: &Value, now: f64) -> Value {
    update_waits_of(&read_update_facts(r), now)
}
