//! The update guard (port of `packages/core/src/update-guard.ts`): after an update restarts KesherAI a self-check runs;
//! when it does not pass within [`HEALTH_WINDOW_MS`] the previous installer is run again and the new version is
//! marked bad. Nothing calls this yet. Everything that touches the disk, the network or a program is behind
//! [`GuardHost`], so a test uses a fake.
//!
//! Known differences from the TypeScript, only for input the TypeScript never meets: a state file whose top level is
//! not an object starts clean (JavaScript would spread an array's or a string's members into the state), and a broken
//! install note ends the start with "no note" (JavaScript would throw out of `onStart`).

use crate::json::Value;

/// How long after the restart the self-check may take before the update counts as failed.
pub const HEALTH_WINDOW_MS: u64 = 3 * 60_000;
/// How often the self-check is tried inside the window.
pub const HEALTH_EVERY_MS: u64 = 15_000;

/// The language the person chose for the interface (`None`: nothing chosen, both languages are written).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UiLang {
    /// Hebrew.
    He,
    /// English.
    En,
}

/// A text in the chosen language, or "he / en" while nothing is chosen.
pub fn bi(lang: Option<UiLang>, he: &str, en: &str) -> String {
    match lang {
        Some(UiLang::He) => he.to_string(),
        Some(UiLang::En) => en.to_string(),
        None => format!("{he} / {en}"),
    }
}

/// One self-check's answers. `hub` is `None` when the hub link was not up before the update.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct HealthResults {
    /// The server answered at all.
    pub server: bool,
    /// GET /api/health answered ok.
    pub health: bool,
    /// The web page loaded.
    pub web: bool,
    /// The local model list answered.
    pub models: bool,
    /// The hub link is up.
    pub hub: Option<bool>,
}

/// What a start does with the saved state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartDecision {
    /// Nothing pending.
    None,
    /// Check the new version.
    Check,
    /// Finish a rollback.
    RolledBack,
    /// An install that never happened.
    NotInstalled,
}

impl StartDecision {
    /// The word the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            StartDecision::None => "none",
            StartDecision::Check => "check",
            StartDecision::RolledBack => "rolled-back",
            StartDecision::NotInstalled => "not-installed",
        }
    }
}

/// The version order: a leading `v` goes, parts split at `.` or `-`, each part read like `parseInt` (not a number: 0).
/// Positive when `a` is newer, negative when `b` is, 0 when equal.
pub fn compare_versions(a: &str, b: &str) -> f64 {
    let parts = |v: &str| -> Vec<f64> { v.strip_prefix('v').unwrap_or(v).split(['.', '-']).map(parse_int).collect() };
    let (pa, pb) = (parts(a), parts(b));
    for i in 0..pa.len().max(pb.len()) {
        let (x, y) = (pa.get(i).copied().unwrap_or(0.0), pb.get(i).copied().unwrap_or(0.0));
        if x != y {
            return x - y;
        }
    }
    0.0
}

/// `Number.parseInt(x, 10) || 0`.
fn parse_int(x: &str) -> f64 {
    let t = x.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let t = t.strip_prefix('+').unwrap_or(t);
    let digits: String = t.chars().take_while(char::is_ascii_digit).collect();
    digits.parse::<f64>().unwrap_or(0.0)
}

/// Whether a pending install that did not happen is a silent failure worth telling: the running version is older than
/// the one being installed.
pub fn silent_install_failure(pending_to: &str, running: &str) -> bool {
    compare_versions(running, pending_to) < 0.0
}

/// Why a self-check failed, or `None` when it passed.
pub fn health_failure(r: &HealthResults, hub_was_up: bool) -> Option<&'static str> {
    if !r.server {
        return Some("the server did not answer");
    }
    if !r.health {
        return Some("/api/health did not answer ok");
    }
    if !r.web {
        return Some("the web page did not load");
    }
    if !r.models {
        return Some("the model list did not answer");
    }
    if hub_was_up && r.hub != Some(true) {
        return Some("the hub link did not come back");
    }
    None
}

/// JavaScript truthiness of a value.
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Num(n)) => n.parse::<f64>().map_or(true, |x| x != 0.0 && !x.is_nan()),
        Some(_) => true,
    }
}

/// What to do at start with the saved state (an object): finish a rollback, nothing, check, or drop the install.
pub fn start_decision(st: &Value, running: &str) -> StartDecision {
    if truthy(st.get("rollingBack")) {
        return StartDecision::RolledBack;
    }
    let Some(pending) = st.get("pending").filter(|p| truthy(Some(p))) else { return StartDecision::None };
    if pending.get("to").and_then(Value::as_str) == Some(running) {
        StartDecision::Check
    } else {
        StartDecision::NotInstalled
    }
}

/// Whether the automatic update must skip this version (it failed its self-check here before).
pub fn is_bad_version(bad: &[String], version: Option<&str>) -> bool {
    matches!(version, Some(v) if !v.is_empty() && bad.iter().any(|b| b == v))
}

/// Why the self-release waits, or `None` when it may go on.
pub fn release_hold_reason(bad: &[String], running: &str) -> Option<String> {
    let mut newer: Vec<&String> = bad.iter().filter(|b| compare_versions(b, running) >= 0.0).collect();
    newer.sort_by(|a, b| compare_versions(a, b).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
    newer.pop().map(|n| format!("Update {n} was rolled back; the self-release waits for a version newer than it."))
}

/// The last rollback, for the Updates card.
#[derive(Debug, Clone, PartialEq)]
pub struct RollbackRecord {
    /// The version that failed.
    pub from: String,
    /// The version it went back to.
    pub to: String,
    /// When.
    pub at: f64,
    /// Why (English, short).
    pub reason: String,
    /// Whether the previous installer was found and started.
    pub reinstalled: bool,
}

impl RollbackRecord {
    /// As the TypeScript writes it.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("from".into(), Value::text(&self.from)),
            ("to".into(), Value::text(&self.to)),
            ("at".into(), Value::number(self.at)),
            ("reason".into(), Value::text(&self.reason)),
            ("reinstalled".into(), Value::Bool(self.reinstalled)),
        ])
    }
}

/// A notification for the phone.
#[derive(Debug, Clone, PartialEq)]
pub struct Notice {
    /// The title.
    pub title: String,
    /// The body.
    pub body: String,
    /// Where it leads.
    pub path: String,
}

/// What the guard needs from KesherAI: the disk, the clock, the probe, the installers and the phone.
pub trait GuardHost {
    /// The text of a file, or `None` when it cannot be read.
    fn read(&self, path: &str) -> Option<String>;
    /// Writes a file, making its folder first; an error is ignored by the guard.
    fn write(&mut self, path: &str, text: &str) -> Result<(), String>;
    /// Removes one file (never a folder); a missing file is no error.
    fn remove(&mut self, path: &str);
    /// Whether a file exists.
    fn exists(&self, path: &str) -> bool;
    /// The version that runs now.
    fn version(&mut self) -> String;
    /// One self-check; `Err` when it threw.
    fn probe(&mut self, need_hub: bool) -> Result<HealthResults, String>;
    /// Whether the hub link is up now.
    fn hub_up(&mut self) -> bool;
    /// The previous version's installer kept on disk: its version and file.
    fn previous(&mut self) -> Option<(String, String)>;
    /// Runs an installer (restarts KesherAI).
    fn reinstall(&mut self, file: &str) -> Result<(), String>;
    /// Sends the one phone notification.
    fn notify(&mut self, n: Notice) -> Result<(), String>;
    /// Tells the autonomy loop (the self-release pauses).
    fn on_rollback(&mut self, r: &RollbackRecord);
    /// Now, in milliseconds.
    fn now(&mut self) -> f64;
    /// Waits.
    fn sleep(&mut self, ms: u64);
}

type Members = Vec<(String, Value)>;

/// The guard: notes installs, checks the version after the restart, and rolls a failed one back.
pub struct UpdateGuard<H: GuardHost> {
    host: H,
    file: String,
    lang: Option<UiLang>,
    window_ms: u64,
    every_ms: u64,
    st: Members,
    /// The check after this start: "idle", "running", "passed" or "failed".
    pub checking: &'static str,
    running: Option<String>,
}

fn get<'a>(st: &'a [(String, Value)], key: &str) -> Option<&'a Value> {
    st.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

/// JavaScript's `obj[key] = v`: replaces in place, or appends.
fn set(st: &mut Members, key: &str, v: Value) {
    match st.iter_mut().find(|(k, _)| k == key) {
        Some(slot) => slot.1 = v,
        None => st.push((key.to_string(), v)),
    }
}

fn del(st: &mut Members, key: &str) {
    st.retain(|(k, _)| k != key);
}

fn bad_list(st: &[(String, Value)]) -> Vec<String> {
    match get(st, "bad") {
        Some(Value::Arr(items)) => items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
        _ => Vec::new(),
    }
}

fn last_20(mut v: Vec<String>) -> Vec<String> {
    let cut = v.len().saturating_sub(20);
    v.drain(..cut);
    v
}

fn strings(v: &[String]) -> Value {
    Value::Arr(v.iter().map(Value::text).collect())
}

/// `JSON.stringify(v, null, 1)`.
pub fn pretty(v: &Value) -> String {
    fn pad(n: usize, out: &mut String) {
        out.extend(std::iter::repeat_n(' ', n));
    }
    fn go(v: &Value, depth: usize, out: &mut String) {
        match v {
            Value::Arr(items) if !items.is_empty() => {
                out.push_str("[\n");
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push_str(",\n");
                    }
                    pad(depth + 1, out);
                    go(item, depth + 1, out);
                }
                out.push('\n');
                pad(depth, out);
                out.push(']');
            }
            Value::Obj(members) if !members.is_empty() => {
                out.push_str("{\n");
                for (i, (k, item)) in members.iter().enumerate() {
                    if i > 0 {
                        out.push_str(",\n");
                    }
                    pad(depth + 1, out);
                    out.push_str(&Value::text(k).write());
                    out.push_str(": ");
                    go(item, depth + 1, out);
                }
                out.push('\n');
                pad(depth, out);
                out.push('}');
            }
            other => out.push_str(&other.write()),
        }
    }
    let mut out = String::new();
    go(v, 0, &mut out);
    out
}

/// A file beside another one (`join(dirname(file), name)`).
fn join_beside(file: &str, name: &str) -> String {
    match file.rfind(['/', '\\']) {
        Some(i) => format!("{}{}", &file[..=i], name),
        None => name.to_string(),
    }
}

/// `String.prototype.slice(0, 120)` on UTF-16 units.
fn first_120_units(s: &str) -> String {
    let units: Vec<u16> = s.encode_utf16().take(120).collect();
    String::from_utf16_lossy(&units)
}

impl<H: GuardHost> UpdateGuard<H> {
    /// A guard keeping its state in `file`; `window_ms`/`every_ms` default to the constants.
    pub fn new(host: H, file: &str, lang: Option<UiLang>, window_ms: Option<u64>, every_ms: Option<u64>) -> Self {
        UpdateGuard {
            host,
            file: file.to_string(),
            lang,
            window_ms: window_ms.unwrap_or(HEALTH_WINDOW_MS),
            every_ms: every_ms.unwrap_or(HEALTH_EVERY_MS),
            st: vec![("bad".into(), Value::Arr(Vec::new()))],
            checking: "idle",
            running: None,
        }
    }

    /// The host (a test looks at what the fake saw).
    pub fn host(&self) -> &H {
        &self.host
    }

    /// The host, to change (a test sets the version that "runs" after a restart).
    pub fn host_mut(&mut self) -> &mut H {
        &mut self.host
    }

    /// The state as an object.
    pub fn state(&self) -> Value {
        Value::Obj(self.st.clone())
    }

    /// Reads the saved state (a missing or broken file starts clean).
    pub fn load(&mut self) {
        let raw = self.host.read(&self.file).and_then(|t| Value::parse(&t));
        self.st = match raw {
            Some(Value::Obj(mut members)) => {
                let bad = match get(&members, "bad") {
                    Some(Value::Arr(items)) => last_20(items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()),
                    _ => Vec::new(),
                };
                set(&mut members, "bad", strings(&bad));
                members
            }
            _ => vec![("bad".into(), Value::Arr(Vec::new()))],
        };
    }

    fn save(&mut self) {
        let text = pretty(&self.state());
        let _ = self.host.write(&self.file, &text);
    }

    /// The state for the Updates card.
    pub fn view(&self) -> Value {
        let mut out = vec![("bad".to_string(), strings(&bad_list(&self.st)))];
        for key in ["lastRollback", "lastOk", "lastNotInstalled"] {
            if let Some(v) = get(&self.st, key).filter(|v| truthy(Some(v))) {
                out.push((key.to_string(), v.clone()));
            }
        }
        out.push(("checking".into(), Value::text(self.checking)));
        Value::Obj(out)
    }

    /// Whether the automatic update must skip this version.
    pub fn is_bad(&self, version: Option<&str>) -> bool {
        is_bad_version(&bad_list(&self.st), version)
    }

    /// Why the self-release waits, or `None`.
    pub fn release_hold(&self, running: &str) -> Option<String> {
        release_hold_reason(&bad_list(&self.st), running)
    }

    /// Why the self-release waits now (the running version as [`Self::on_start`] read it), or `None`.
    pub fn release_hold_now(&self) -> Option<String> {
        self.running.as_deref().and_then(|r| self.release_hold(r))
    }

    /// Notes an install that is about to start, so the next start checks it.
    pub fn before_install(&mut self, to: Option<&str>) {
        let Some(to) = to.filter(|t| !t.is_empty()) else { return };
        let from = self.host.version();
        if compare_versions(to, &from) <= 0.0 {
            return;
        }
        let (at, hub) = (self.host.now(), self.host.hub_up());
        let pending = Value::Obj(vec![
            ("from".into(), Value::text(from)),
            ("to".into(), Value::text(to)),
            ("at".into(), Value::number(at)),
            ("hubUp".into(), Value::Bool(hub)),
        ]);
        set(&mut self.st, "pending", pending);
        self.save();
    }

    fn mark_file(&self) -> String {
        join_beside(&self.file, "install-started.json")
    }

    /// Reads and removes the desktop app's note of an installer it started by itself.
    fn take_mark(&mut self) -> Option<Value> {
        let path = self.mark_file();
        let raw = self.host.read(&path).and_then(|t| Value::parse(&t));
        self.host.remove(&path);
        let raw = raw?;
        let to = raw.get("to")?.as_str()?.to_string();
        let from = match raw.get("from") {
            Some(Value::Str(s)) => s.clone(),
            Some(Value::Num(n)) => Value::number(n.parse().unwrap_or(f64::NAN)).write(),
            Some(Value::Bool(b)) => b.to_string(),
            _ => String::new(),
        };
        let at = match raw.get("at") {
            Some(Value::Num(n)) => n.parse::<f64>().unwrap_or(0.0),
            Some(Value::Str(s)) => s.trim().parse::<f64>().unwrap_or(0.0),
            Some(Value::Bool(true)) => 1.0,
            _ => 0.0,
        };
        let at = if at == 0.0 || at.is_nan() { self.host.now() } else { at };
        Some(Value::Obj(vec![
            ("from".into(), Value::text(from)),
            ("to".into(), Value::text(to)),
            ("at".into(), Value::number(at)),
            ("hubUp".into(), Value::Bool(false)),
        ]))
    }

    /// At start: checks the new version within the window and rolls it back when the check fails; finishes a rollback
    /// or drops an install that never happened.
    pub fn on_start(&mut self) -> StartDecision {
        self.load();
        let running = self.host.version();
        self.running = Some(running.clone());
        if let Some(mark) = self.take_mark() {
            let to = mark.get("to").and_then(Value::as_str).unwrap_or("");
            if !truthy(get(&self.st, "pending")) && !truthy(get(&self.st, "rollingBack")) && silent_install_failure(to, &running) {
                set(&mut self.st, "pending", mark);
            }
        }
        let decision = start_decision(&self.state(), &running);
        if decision == StartDecision::RolledBack || decision == StartDecision::NotInstalled {
            let pending = get(&self.st, "pending").filter(|p| truthy(Some(p))).cloned();
            del(&mut self.st, "rollingBack");
            del(&mut self.st, "pending");
            let mut failed = None;
            if decision == StartDecision::NotInstalled {
                if let Some(p) = &pending {
                    let to = p.get("to").and_then(Value::as_str).unwrap_or("");
                    if silent_install_failure(to, &running) {
                        failed = Some((to.to_string(), p.get("at").cloned().unwrap_or(Value::Null)));
                    }
                }
            }
            if let Some((to, started)) = &failed {
                let at = self.host.now();
                let rec = Value::Obj(vec![
                    ("from".into(), Value::text(&running)),
                    ("to".into(), Value::text(to)),
                    ("startedAt".into(), started.clone()),
                    ("at".into(), Value::number(at)),
                ]);
                set(&mut self.st, "lastNotInstalled", rec);
            }
            self.save();
            if let Some((to, _)) = failed {
                self.tell_not_installed(&running, &to);
            }
        }
        if decision != StartDecision::Check {
            return decision;
        }
        let pending = get(&self.st, "pending").cloned().unwrap_or(Value::Null);
        let hub_up = truthy(pending.get("hubUp"));
        self.checking = "running";
        let end = self.host.now() + self.window_ms as f64;
        let reason = loop {
            let r = self.host.probe(hub_up).unwrap_or_default();
            let reason = health_failure(&r, hub_up);
            if reason.is_none() || self.host.now() >= end {
                break reason;
            }
            self.host.sleep(self.every_ms);
        };
        match reason {
            None => {
                self.checking = "passed";
                del(&mut self.st, "pending");
                let at = self.host.now();
                set(&mut self.st, "lastOk", Value::Obj(vec![("version".into(), Value::text(&running)), ("at".into(), Value::number(at))]));
                if let Some(last) = get(&self.st, "lastNotInstalled").filter(|v| truthy(Some(v))) {
                    if !silent_install_failure(last.get("to").and_then(Value::as_str).unwrap_or(""), &running) {
                        del(&mut self.st, "lastNotInstalled");
                    }
                }
                self.save();
            }
            Some(reason) => {
                self.checking = "failed";
                self.rollback(&pending, reason);
            }
        }
        decision
    }

    /// Notes an install that failed while this process still runs; the pending install is dropped.
    pub fn install_failed_now(&mut self) {
        let path = self.mark_file();
        self.host.remove(&path);
        let Some(pending) = get(&self.st, "pending").filter(|p| truthy(Some(p))).cloned() else { return };
        del(&mut self.st, "pending");
        let at = self.host.now();
        let field = |k: &str| pending.get(k).cloned().unwrap_or(Value::Null);
        let rec = Value::Obj(vec![("from".into(), field("from")), ("to".into(), field("to")), ("startedAt".into(), field("at")), ("at".into(), Value::number(at))]);
        set(&mut self.st, "lastNotInstalled", rec);
        self.save();
    }

    fn tell_not_installed(&mut self, running: &str, to: &str) {
        let n = Notice {
            title: bi(self.lang, &format!("העדכון {to} לא הותקן"), &format!("Update {to} did not install")),
            body: bi(self.lang, &format!("KesherAI עדיין בגרסה {running}. נסה שוב מהעדכונים."), &format!("KesherAI is still on {running}. Try again from Updates.")),
            path: "#/updates".into(),
        };
        let _ = self.host.notify(n);
    }

    fn rollback(&mut self, pending: &Value, reason: &str) {
        let text = |k: &str| pending.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let (to, from) = (text("to"), text("from"));
        let mut bad = bad_list(&self.st);
        if !bad.contains(&to) {
            bad.push(to.clone());
        }
        set(&mut self.st, "bad", strings(&last_20(bad)));
        let usable = match self.host.previous() {
            Some((version, file)) if pending.get("from").and_then(Value::as_str) == Some(version.as_str()) && self.host.exists(&file) => Some(file),
            _ => None,
        };
        let at = self.host.now();
        let mut record = RollbackRecord { from: to.clone(), to: from.clone(), at, reason: reason.to_string(), reinstalled: usable.is_some() };
        set(&mut self.st, "lastRollback", record.to_value());
        del(&mut self.st, "pending");
        if usable.is_some() {
            set(&mut self.st, "rollingBack", Value::Obj(vec![("from".into(), Value::text(&to)), ("to".into(), Value::text(&from))]));
        }
        self.save();
        self.host.on_rollback(&record);
        let n = Notice {
            title: bi(self.lang, &format!("העדכון {to} בוטל"), &format!("Update {to} rolled back: {reason}")),
            body: if usable.is_some() {
                bi(self.lang, &format!("חוזר ל-{from}; העדכון האוטומטי ידלג על {to}."), &format!("KesherAI goes back to {from}. The automatic update skips {to}."))
            } else {
                bi(self.lang, "ההתקנה הקודמת לא נמצאה במחשב.", &format!("The previous installer is not on this computer: KesherAI stays on {to}; reinstall {from} from Updates."))
            },
            path: "#/updates".into(),
        };
        let _ = self.host.notify(n);
        if let Some(file) = usable {
            if let Err(err) = self.host.reinstall(&file) {
                del(&mut self.st, "rollingBack");
                record.reinstalled = false;
                record.reason = format!("{reason}; the previous installer did not start ({})", first_120_units(&err));
                set(&mut self.st, "lastRollback", record.to_value());
                self.save();
            }
        }
    }
}
