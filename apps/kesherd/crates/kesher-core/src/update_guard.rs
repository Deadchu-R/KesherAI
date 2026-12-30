//! The update guard (port of packages/core/src/update-guard.ts): after an update restarts KesherAI a quick self-check
//! runs; when it does not pass within the window, the previous version's installer is run again, the new version is
//! marked "bad" (the automatic update skips it), the phone hears about it once, and the self-release waits.
//!
//! Nothing calls this yet: the app keeps its own path while kesherd is off. The disk, the clock, the probe and the
//! installer are behind [`GuardHost`], so a test brings a fake and no real program ever starts.

use std::cmp::Ordering;

use crate::json::Value;

/// How long after the restart the self-check may take before the update counts as failed.
pub const HEALTH_WINDOW_MS: f64 = 3.0 * 60_000.0;
/// How often the self-check is tried inside the window.
pub const HEALTH_EVERY_MS: f64 = 15_000.0;
/// How many bad versions are kept.
const KEEP_BAD: usize = 20;

/// One self-check's answers. `hub` is `None` when the hub link was not up before the update.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct HealthResults {
    pub server: bool,
    pub health: bool,
    pub web: bool,
    pub models: bool,
    pub hub: Option<bool>,
}

/// An install that was started and not yet checked.
#[derive(Clone, Debug, PartialEq)]
pub struct Pending {
    pub from: String,
    pub to: String,
    pub at: f64,
    pub hub_up: bool,
}

/// The last rollback, for the Updates card.
#[derive(Clone, Debug, PartialEq)]
pub struct RollbackRecord {
    /// The version that failed.
    pub from: String,
    /// The version it went back to.
    pub to: String,
    pub at: f64,
    pub reason: String,
    /// Whether the previous installer was found and started.
    pub reinstalled: bool,
}

/// An install that failed silently, noticed at the next start.
#[derive(Clone, Debug, PartialEq)]
pub struct NotInstalled {
    pub from: String,
    pub to: String,
    pub started_at: f64,
    pub at: f64,
}

/// What the guard keeps on disk.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct GuardState {
    pub pending: Option<Pending>,
    /// A rollback started (`from`, `to`): the next start only clears it.
    pub rolling_back: Option<(String, String)>,
    pub bad: Vec<String>,
    pub last_rollback: Option<RollbackRecord>,
    /// The last version that passed its check, and when.
    pub last_ok: Option<(String, f64)>,
    pub last_not_installed: Option<NotInstalled>,
}

/// What a start does with the saved state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartDecision {
    None,
    Check,
    RolledBack,
    NotInstalled,
}

impl StartDecision {
    /// The TypeScript's word for it.
    pub fn as_str(self) -> &'static str {
        match self {
            StartDecision::None => "none",
            StartDecision::Check => "check",
            StartDecision::RolledBack => "rolled-back",
            StartDecision::NotInstalled => "not-installed",
        }
    }
}

/// The check after this start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Checking {
    Idle,
    Running,
    Passed,
    Failed,
}

impl Checking {
    pub fn as_str(self) -> &'static str {
        match self {
            Checking::Idle => "idle",
            Checking::Running => "running",
            Checking::Passed => "passed",
            Checking::Failed => "failed",
        }
    }
}

/// The one phone notification.
#[derive(Clone, Debug, PartialEq)]
pub struct Notice {
    pub title: String,
    pub body: String,
    pub path: String,
}

/// The previous version's installer kept on disk.
#[derive(Clone, Debug, PartialEq)]
pub struct Previous {
    pub version: String,
    pub file: String,
}

/// The state for the Updates card.
#[derive(Clone, Debug, PartialEq)]
pub struct View {
    pub bad: Vec<String>,
    pub last_rollback: Option<RollbackRecord>,
    pub last_ok: Option<(String, f64)>,
    pub last_not_installed: Option<NotInstalled>,
    pub checking: Checking,
}

/// What the guard needs from KesherAI (disk, clock, probe, installer, phone).
pub trait GuardHost {
    /// The state file's text, if it can be read.
    fn read_state(&mut self) -> Option<String>;
    /// Writes the state file (errors are the host's to swallow, as in the TypeScript).
    fn write_state(&mut self, text: &str);
    /// The desktop app's note of an installer it started (`install-started.json`, beside the state), if readable.
    fn read_mark(&mut self) -> Option<String>;
    /// Removes that note.
    fn remove_mark(&mut self);
    /// Whether a file exists.
    fn file_exists(&mut self, path: &str) -> bool;
    /// The clock, in milliseconds.
    fn now(&mut self) -> f64;
    /// Waits.
    fn sleep(&mut self, ms: f64);
    /// The version that runs now.
    fn version(&mut self) -> String;
    /// One self-check (an `Err` counts as everything down).
    fn probe(&mut self, need_hub: bool) -> Result<HealthResults, String>;
    /// Whether the hub link is up now.
    fn hub_up(&mut self) -> bool;
    /// The previous version's installer kept on disk, if any.
    fn previous(&mut self) -> Option<Previous>;
    /// Runs an installer (restarts KesherAI).
    fn reinstall(&mut self, file: &str) -> Result<(), String>;
    /// Sends the phone notification (an `Err` is ignored).
    fn notify(&mut self, notice: &Notice) -> Result<(), String>;
    /// Tells the autonomy loop (the self-release pauses).
    fn on_rollback(&mut self, record: &RollbackRecord);
    /// A text in the chosen language: Hebrew, English, or "he / en" while nothing is chosen.
    fn bi(&mut self, he: &str, en: &str) -> String;
}

/// JS `parseInt(x, 10) || 0`.
fn parse_int(part: &str) -> f64 {
    let t = part.trim_start();
    let (sign, rest) = match t.strip_prefix('-') {
        Some(r) => (-1.0, r),
        None => (1.0, t.strip_prefix('+').unwrap_or(t)),
    };
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    let n = digits.parse::<f64>().unwrap_or(0.0) * sign;
    if n == 0.0 {
        0.0
    } else {
        n
    }
}

/// `compareVersions` of packages/shared/src/update-helpers.ts: `Greater` when `a` is newer.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let parts = |v: &str| v.strip_prefix('v').unwrap_or(v).split(['.', '-']).map(parse_int).collect::<Vec<f64>>();
    let (pa, pb) = (parts(a), parts(b));
    for i in 0..pa.len().max(pb.len()) {
        let (x, y) = (pa.get(i).copied().unwrap_or(0.0), pb.get(i).copied().unwrap_or(0.0));
        if x != y {
            return x.partial_cmp(&y).unwrap_or(Ordering::Equal);
        }
    }
    Ordering::Equal
}

/// Whether a pending install that did not happen is a silent failure worth telling: the running version is older than
/// the one being installed.
pub fn silent_install_failure(to: &str, running: &str) -> bool {
    compare_versions(running, to) == Ordering::Less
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

/// What to do at start.
pub fn start_decision(st: &GuardState, running: &str) -> StartDecision {
    if st.rolling_back.is_some() {
        return StartDecision::RolledBack;
    }
    match &st.pending {
        None => StartDecision::None,
        Some(p) if p.to == running => StartDecision::Check,
        Some(_) => StartDecision::NotInstalled,
    }
}

/// Whether the automatic update must skip this version.
pub fn is_bad_version(bad: &[String], version: Option<&str>) -> bool {
    version.is_some_and(|v| !v.is_empty() && bad.iter().any(|b| b == v))
}

/// Why the self-release waits, or `None` when it may go on.
pub fn release_hold_reason(bad: &[String], running: &str) -> Option<String> {
    let mut newer: Vec<&String> = bad.iter().filter(|b| compare_versions(b, running) != Ordering::Less).collect();
    newer.sort_by(|a, b| compare_versions(a, b));
    newer.last().map(|n| format!("Update {n} was rolled back; the self-release waits for a version newer than it."))
}

fn text_of(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn num_of(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn pair(from: &str, to: &str) -> Value {
    Value::Obj(vec![("from".into(), Value::text(from)), ("to".into(), Value::text(to))])
}

impl RollbackRecord {
    fn from_value(v: &Value) -> Option<Self> {
        Some(RollbackRecord {
            from: text_of(v, "from")?,
            to: text_of(v, "to")?,
            at: num_of(v, "at")?,
            reason: text_of(v, "reason")?,
            reinstalled: v.get("reinstalled") == Some(&Value::Bool(true)),
        })
    }

    /// As the TypeScript's object, keys in a fixed order.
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

impl NotInstalled {
    fn from_value(v: &Value) -> Option<Self> {
        Some(NotInstalled { from: text_of(v, "from")?, to: text_of(v, "to")?, started_at: num_of(v, "startedAt")?, at: num_of(v, "at")? })
    }

    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("from".into(), Value::text(&self.from)),
            ("to".into(), Value::text(&self.to)),
            ("startedAt".into(), Value::number(self.started_at)),
            ("at".into(), Value::number(self.at)),
        ])
    }
}

fn last_ok_value(ok: &(String, f64)) -> Value {
    Value::Obj(vec![("version".into(), Value::text(&ok.0)), ("at".into(), Value::number(ok.1))])
}

impl GuardState {
    /// Reads the saved text (a missing or broken file starts clean; a malformed part is dropped).
    pub fn from_text(text: Option<&str>) -> GuardState {
        let Some(raw) = text.and_then(Value::parse) else { return GuardState::default() };
        let bad = match raw.get("bad") {
            Some(Value::Arr(items)) => {
                let all: Vec<String> = items.iter().filter_map(|i| i.as_str().map(str::to_string)).collect();
                all[all.len().saturating_sub(KEEP_BAD)..].to_vec()
            }
            _ => vec![],
        };
        GuardState {
            pending: raw.get("pending").and_then(|p| {
                Some(Pending { from: text_of(p, "from")?, to: text_of(p, "to")?, at: num_of(p, "at")?, hub_up: p.get("hubUp") == Some(&Value::Bool(true)) })
            }),
            rolling_back: raw.get("rollingBack").and_then(|r| Some((text_of(r, "from")?, text_of(r, "to")?))),
            bad,
            last_rollback: raw.get("lastRollback").and_then(RollbackRecord::from_value),
            last_ok: raw.get("lastOk").and_then(|o| Some((text_of(o, "version")?, num_of(o, "at")?))),
            last_not_installed: raw.get("lastNotInstalled").and_then(NotInstalled::from_value),
        }
    }

    /// As the TypeScript's object, keys in a fixed order (absent parts left out).
    pub fn to_value(&self) -> Value {
        let mut out: Vec<(String, Value)> = vec![];
        if let Some(p) = &self.pending {
            let mut o = vec![("from".to_string(), Value::text(&p.from)), ("to".into(), Value::text(&p.to)), ("at".into(), Value::number(p.at))];
            o.push(("hubUp".into(), Value::Bool(p.hub_up)));
            out.push(("pending".into(), Value::Obj(o)));
        }
        if let Some((from, to)) = &self.rolling_back {
            out.push(("rollingBack".into(), pair(from, to)));
        }
        out.push(("bad".into(), Value::Arr(self.bad.iter().map(Value::text).collect())));
        if let Some(r) = &self.last_rollback {
            out.push(("lastRollback".into(), r.to_value()));
        }
        if let Some(ok) = &self.last_ok {
            out.push(("lastOk".into(), last_ok_value(ok)));
        }
        if let Some(n) = &self.last_not_installed {
            out.push(("lastNotInstalled".into(), n.to_value()));
        }
        Value::Obj(out)
    }
}

impl View {
    /// As the TypeScript's `view()` object.
    pub fn to_value(&self) -> Value {
        let mut out = vec![("bad".to_string(), Value::Arr(self.bad.iter().map(Value::text).collect()))];
        if let Some(r) = &self.last_rollback {
            out.push(("lastRollback".into(), r.to_value()));
        }
        if let Some(ok) = &self.last_ok {
            out.push(("lastOk".into(), last_ok_value(ok)));
        }
        if let Some(n) = &self.last_not_installed {
            out.push(("lastNotInstalled".into(), n.to_value()));
        }
        out.push(("checking".into(), Value::text(self.checking.as_str())));
        Value::Obj(out)
    }
}

/// `JSON.stringify(value, null, 1)`.
pub fn pretty(value: &Value) -> String {
    fn go(v: &Value, depth: usize, out: &mut String) {
        let pad = |n: usize| " ".repeat(n);
        match v {
            Value::Arr(items) if !items.is_empty() => {
                out.push_str("[\n");
                for (i, item) in items.iter().enumerate() {
                    out.push_str(&pad(depth + 1));
                    go(item, depth + 1, out);
                    out.push_str(if i + 1 < items.len() { ",\n" } else { "\n" });
                }
                out.push_str(&pad(depth));
                out.push(']');
            }
            Value::Obj(members) if !members.is_empty() => {
                out.push_str("{\n");
                for (i, (key, item)) in members.iter().enumerate() {
                    out.push_str(&pad(depth + 1));
                    out.push_str(&Value::text(key).write());
                    out.push_str(": ");
                    go(item, depth + 1, out);
                    out.push_str(if i + 1 < members.len() { ",\n" } else { "\n" });
                }
                out.push_str(&pad(depth));
                out.push('}');
            }
            other => out.push_str(&other.write()),
        }
    }
    let mut out = String::new();
    go(value, 0, &mut out);
    out
}

/// The guard: notes installs, checks the version after the restart, and rolls a failed one back.
pub struct UpdateGuard<H: GuardHost> {
    host: H,
    state: GuardState,
    /// The check after this start.
    pub checking: Checking,
    running: Option<String>,
    pub window_ms: f64,
    pub every_ms: f64,
}

impl<H: GuardHost> UpdateGuard<H> {
    pub fn new(host: H) -> Self {
        UpdateGuard { host, state: GuardState::default(), checking: Checking::Idle, running: None, window_ms: HEALTH_WINDOW_MS, every_ms: HEALTH_EVERY_MS }
    }

    /// The host (a test reads what its fake saw).
    pub fn host(&self) -> &H {
        &self.host
    }

    /// The host, to change (a test moves its fake's version between starts).
    pub fn host_mut(&mut self) -> &mut H {
        &mut self.host
    }

    /// Reads the saved state (a missing or broken file starts clean).
    pub fn load(&mut self) -> &GuardState {
        let text = self.host.read_state();
        self.state = GuardState::from_text(text.as_deref());
        &self.state
    }

    fn save(&mut self) {
        let text = pretty(&self.state.to_value());
        self.host.write_state(&text);
    }

    /// The state for the Updates card.
    pub fn view(&self) -> View {
        let st = &self.state;
        View { bad: st.bad.clone(), last_rollback: st.last_rollback.clone(), last_ok: st.last_ok.clone(), last_not_installed: st.last_not_installed.clone(), checking: self.checking }
    }

    /// Whether the automatic update must skip this version.
    pub fn is_bad(&self, version: Option<&str>) -> bool {
        is_bad_version(&self.state.bad, version)
    }

    /// Why the self-release waits for this running version, or `None`.
    pub fn release_hold(&self, running: &str) -> Option<String> {
        release_hold_reason(&self.state.bad, running)
    }

    /// Why the self-release waits now (the running version as [`Self::on_start`] read it), or `None`.
    pub fn release_hold_now(&self) -> Option<String> {
        self.running.as_deref().and_then(|r| release_hold_reason(&self.state.bad, r))
    }

    /// Notes an install that is about to start, so the next start checks it (an unknown version notes nothing).
    pub fn before_install(&mut self, to: Option<&str>) {
        let Some(to) = to.filter(|t| !t.is_empty()) else { return };
        let from = self.host.version();
        if compare_versions(to, &from) != Ordering::Greater {
            return;
        }
        let (at, hub_up) = (self.host.now(), self.host.hub_up());
        self.state.pending = Some(Pending { from, to: to.to_string(), at, hub_up });
        self.save();
    }

    /// Reads and removes the desktop app's note of an installer it started.
    fn take_mark(&mut self) -> Option<Pending> {
        let raw = self.host.read_mark().and_then(|t| Value::parse(&t));
        self.host.remove_mark();
        let raw = raw?;
        let to = text_of(&raw, "to")?;
        let from = text_of(&raw, "from").unwrap_or_default();
        let at = match raw.get("at") {
            Some(Value::Str(s)) => s.trim().parse::<f64>().unwrap_or(0.0),
            Some(v) => v.as_f64().unwrap_or(0.0),
            None => 0.0,
        };
        let at = if at == 0.0 || at.is_nan() { self.host.now() } else { at };
        Some(Pending { from, to, at, hub_up: false })
    }

    /// At start: checks the new version within the window and rolls it back when the check fails; finishes a rollback
    /// or drops an install that never happened.
    pub fn on_start(&mut self) -> StartDecision {
        self.load();
        let running = self.host.version();
        self.running = Some(running.clone());
        if let Some(mark) = self.take_mark() {
            if self.state.pending.is_none() && self.state.rolling_back.is_none() && silent_install_failure(&mark.to, &running) {
                self.state.pending = Some(mark);
            }
        }
        let decision = start_decision(&self.state, &running);
        if decision == StartDecision::RolledBack || decision == StartDecision::NotInstalled {
            let pending = self.state.pending.take();
            self.state.rolling_back = None;
            let failed = pending.filter(|p| decision == StartDecision::NotInstalled && silent_install_failure(&p.to, &running));
            if let Some(f) = &failed {
                let at = self.host.now();
                self.state.last_not_installed = Some(NotInstalled { from: running.clone(), to: f.to.clone(), started_at: f.at, at });
            }
            self.save();
            if let Some(f) = failed {
                self.tell_not_installed(&running, &f.to);
            }
        }
        if decision != StartDecision::Check {
            return decision;
        }
        let pending = self.state.pending.clone().expect("a check has a pending install");
        self.checking = Checking::Running;
        let end = self.host.now() + self.window_ms;
        let reason = loop {
            let r = self.host.probe(pending.hub_up).unwrap_or_default();
            let reason = health_failure(&r, pending.hub_up);
            if reason.is_none() || self.host.now() >= end {
                break reason;
            }
            self.host.sleep(self.every_ms);
        };
        match reason {
            None => {
                self.checking = Checking::Passed;
                self.state.pending = None;
                let at = self.host.now();
                self.state.last_ok = Some((running.clone(), at));
                if self.state.last_not_installed.as_ref().is_some_and(|n| !silent_install_failure(&n.to, &running)) {
                    self.state.last_not_installed = None;
                }
                self.save();
            }
            Some(reason) => {
                self.checking = Checking::Failed;
                self.rollback(&pending, reason);
            }
        }
        decision
    }

    /// Notes an install that failed while this process still runs (the updater already sent the notification).
    pub fn install_failed_now(&mut self) {
        self.host.remove_mark();
        let Some(p) = self.state.pending.take() else { return };
        let at = self.host.now();
        self.state.last_not_installed = Some(NotInstalled { from: p.from, to: p.to, started_at: p.at, at });
        self.save();
    }

    fn tell_not_installed(&mut self, running: &str, to: &str) {
        let notice = Notice {
            title: self.host.bi(&format!("העדכון {to} לא הותקן"), &format!("Update {to} did not install")),
            body: self.host.bi(&format!("KesherAI עדיין בגרסה {running}. נסה שוב מהעדכונים."), &format!("KesherAI is still on {running}. Try again from Updates.")),
            path: "#/updates".into(),
        };
        let _ = self.host.notify(&notice);
    }

    /// Marks the version bad, tells the phone and autonomy, and runs the previous installer when it is kept.
    fn rollback(&mut self, pending: &Pending, reason: &str) {
        if !self.state.bad.contains(&pending.to) {
            self.state.bad.push(pending.to.clone());
            let cut = self.state.bad.len().saturating_sub(KEEP_BAD);
            self.state.bad.drain(..cut);
        }
        let prev = self.host.previous();
        let usable = match prev {
            Some(p) if p.version == pending.from && self.host.file_exists(&p.file) => Some(p),
            _ => None,
        };
        let at = self.host.now();
        let mut record = RollbackRecord { from: pending.to.clone(), to: pending.from.clone(), at, reason: reason.to_string(), reinstalled: usable.is_some() };
        self.state.last_rollback = Some(record.clone());
        self.state.pending = None;
        if usable.is_some() {
            self.state.rolling_back = Some((pending.to.clone(), pending.from.clone()));
        }
        self.save();
        self.host.on_rollback(&record);
        let (to, from) = (&pending.to, &pending.from);
        let notice = Notice {
            title: self.host.bi(&format!("העדכון {to} בוטל"), &format!("Update {to} rolled back: {reason}")),
            body: if usable.is_some() {
                self.host.bi(&format!("חוזר ל-{from}; העדכון האוטומטי ידלג על {to}."), &format!("KesherAI goes back to {from}. The automatic update skips {to}."))
            } else {
                self.host.bi("ההתקנה הקודמת לא נמצאה במחשב.", &format!("The previous installer is not on this computer: KesherAI stays on {to}; reinstall {from} from Updates."))
            },
            path: "#/updates".into(),
        };
        let _ = self.host.notify(&notice);
        if let Some(p) = usable {
            if let Err(err) = self.host.reinstall(&p.file) {
                self.state.rolling_back = None;
                // JavaScript cuts `slice(0, 120)` in UTF-16 units.
                let units: Vec<u16> = err.encode_utf16().take(120).collect();
                record.reinstalled = false;
                record.reason = format!("{reason}; the previous installer did not start ({})", String::from_utf16_lossy(&units));
                self.state.last_rollback = Some(record);
                self.save();
            }
        }
    }
}
