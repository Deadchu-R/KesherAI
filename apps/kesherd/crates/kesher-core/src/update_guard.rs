//! The update guard (port of `packages/core/src/update-guard.ts`): after an update restarts KesherAI a quick self-check
//! runs; when it does not pass within [`HEALTH_WINDOW_MS`] the previous installer is run again and the new version is
//! marked bad. The disk, the clock, the probe and the installer sit behind [`UpdateGuardEnv`]; nothing calls this yet.
//! The state is kept as an ordered JSON object, so the file is written with the TypeScript's key order.

use kesher_base::json::Value;

/// How long after the restart the self-check may take before the update counts as failed.
pub const HEALTH_WINDOW_MS: f64 = 180_000.0;
/// How often the self-check is tried inside the window.
pub const HEALTH_EVERY_MS: f64 = 15_000.0;

/// One self-check's answers; `hub` is `None` when the hub link was not up before the update.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HealthResults {
    pub server: bool,
    pub health: bool,
    pub web: bool,
    pub models: bool,
    pub hub: Option<bool>,
}

/// What a start does with the saved state.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum StartDecision {
    None,
    Check,
    RolledBack,
    NotInstalled,
}

impl StartDecision {
    /// The TypeScript's text for it.
    pub fn as_str(self) -> &'static str {
        match self {
            StartDecision::None => "none",
            StartDecision::Check => "check",
            StartDecision::RolledBack => "rolled-back",
            StartDecision::NotInstalled => "not-installed",
        }
    }
}

type Members = Vec<(String, Value)>;

/// JavaScript truthiness of an optional value.
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0 && !x.is_nan()),
        Some(Value::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// `Number(v)` for the plain kinds (an array or object counts as NaN here).
fn js_number(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Num(n) => n.parse().unwrap_or(f64::NAN),
        Value::Str(s) => {
            let t = s.trim();
            if t.is_empty() { 0.0 } else { t.parse().unwrap_or(f64::NAN) }
        }
        _ => f64::NAN,
    }
}

/// A value as a template string would write it (strings, numbers and booleans).
fn text_of(v: Option<&Value>) -> String {
    match v {
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Num(n)) => n.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

fn put(m: &mut Members, key: &str, v: Value) {
    match m.iter_mut().find(|(k, _)| k == key) {
        Some(slot) => slot.1 = v,
        None => m.push((key.to_string(), v)),
    }
}

fn del(m: &mut Members, key: &str) {
    m.retain(|(k, _)| k != key);
}

fn field<'a>(m: &'a Members, key: &str) -> Option<&'a Value> {
    m.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn obj(pairs: Vec<(&str, Value)>) -> Value {
    Value::Obj(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `Number.parseInt(x, 10) || 0`.
fn parse_int(x: &str) -> f64 {
    let t = x.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let (neg, rest) = match t.as_bytes().first() {
        Some(b'-') => (true, &t[1..]),
        Some(b'+') => (false, &t[1..]),
        _ => (false, t),
    };
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    let n: f64 = digits.parse().unwrap_or(0.0);
    if neg { -n } else { n }
}

/// `compareVersions` of `@kesher/shared/update-helpers`: positive when `a` is newer, negative when older, 0 when equal.
pub fn compare_versions(a: &str, b: &str) -> f64 {
    let parts = |v: &str| v.strip_prefix('v').unwrap_or(v).split(['.', '-']).map(parse_int).collect::<Vec<_>>();
    let (pa, pb) = (parts(a), parts(b));
    for i in 0..pa.len().max(pb.len()) {
        let (x, y) = (pa.get(i).copied().unwrap_or(0.0), pb.get(i).copied().unwrap_or(0.0));
        if x != y {
            return x - y;
        }
    }
    0.0
}

fn order(a: &str, b: &str) -> std::cmp::Ordering {
    compare_versions(a, b).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
}

/// Whether a pending install that did not happen is a silent failure worth telling.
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

fn decide(st: &Members, running: &str) -> StartDecision {
    if truthy(field(st, "rollingBack")) {
        return StartDecision::RolledBack;
    }
    match field(st, "pending").filter(|p| truthy(Some(p))) {
        None => StartDecision::None,
        Some(p) if p.get("to").and_then(Value::as_str) == Some(running) => StartDecision::Check,
        Some(_) => StartDecision::NotInstalled,
    }
}

/// What to do at start; `st` is the saved state object.
pub fn start_decision(st: &Value, running: &str) -> StartDecision {
    match st {
        Value::Obj(m) => decide(m, running),
        _ => StartDecision::None,
    }
}

/// Whether the automatic update must skip this version.
pub fn is_bad_version(bad: &[String], version: Option<&str>) -> bool {
    version.is_some_and(|v| !v.is_empty() && bad.iter().any(|b| b == v))
}

/// Why the self-release waits, or `None` when it may go on.
pub fn release_hold_reason(bad: &[String], running: &str) -> Option<String> {
    let mut newer: Vec<&String> = bad.iter().filter(|b| compare_versions(b, running) >= 0.0).collect();
    newer.sort_by(|a, b| order(a, b));
    newer.pop().map(|n| format!("Update {n} was rolled back; the self-release waits for a version newer than it."))
}

/// A kept installer.
#[derive(Debug, Clone)]
pub struct Installer {
    pub version: String,
    pub file: String,
}

/// What the guard needs from KesherAI: the disk, the clock, the self-check, the installer and the phone.
pub trait UpdateGuardEnv {
    fn read(&mut self, path: &str) -> Option<String>;
    fn write(&mut self, path: &str, text: &str);
    fn remove(&mut self, path: &str);
    fn exists(&mut self, path: &str) -> bool;
    /// The version that runs now.
    fn version(&mut self) -> String;
    /// One self-check; `None` when it failed to run.
    fn probe(&mut self, need_hub: bool) -> Option<HealthResults>;
    fn hub_up(&mut self) -> bool;
    fn previous(&mut self) -> Option<Installer>;
    /// Runs an installer; `Err` carries the message.
    fn reinstall(&mut self, file: &str) -> Result<(), String>;
    fn notify(&mut self, title: &str, body: &str, path: &str);
    fn on_rollback(&mut self, _record: &Value) {}
    fn now(&mut self) -> f64;
    fn sleep(&mut self, ms: f64);
    /// The chosen interface language ("he" or "en"); `None` writes both.
    fn lang(&self) -> Option<&'static str> {
        None
    }
}

/// The guard's settings.
pub struct GuardConfig {
    pub file: String,
    pub window_ms: f64,
    pub every_ms: f64,
}

impl GuardConfig {
    /// The state file with the default window and interval.
    pub fn new(file: &str) -> Self {
        GuardConfig { file: file.to_string(), window_ms: HEALTH_WINDOW_MS, every_ms: HEALTH_EVERY_MS }
    }
}

fn pretty(v: &Value, depth: usize, out: &mut String) {
    let pad = |out: &mut String, n: usize| out.extend(std::iter::repeat_n(' ', n));
    match v {
        Value::Arr(items) if !items.is_empty() => {
            out.push('[');
            for (i, x) in items.iter().enumerate() {
                out.push_str(if i > 0 { ",\n" } else { "\n" });
                pad(out, depth + 1);
                pretty(x, depth + 1, out);
            }
            out.push('\n');
            pad(out, depth);
            out.push(']');
        }
        Value::Obj(m) if !m.is_empty() => {
            out.push('{');
            for (i, (k, x)) in m.iter().enumerate() {
                out.push_str(if i > 0 { ",\n" } else { "\n" });
                pad(out, depth + 1);
                out.push_str(&Value::Str(k.clone()).write());
                out.push_str(": ");
                pretty(x, depth + 1, out);
            }
            out.push('\n');
            pad(out, depth);
            out.push('}');
        }
        other => out.push_str(&other.write()),
    }
}

/// The guard: notes installs, checks the version after the restart, and rolls a failed one back.
pub struct UpdateGuard<E: UpdateGuardEnv> {
    pub env: E,
    cfg: GuardConfig,
    st: Members,
    /// The check after this start: "idle", "running", "passed" or "failed".
    pub checking: &'static str,
    running: Option<String>,
}

impl<E: UpdateGuardEnv> UpdateGuard<E> {
    pub fn new(env: E, cfg: GuardConfig) -> Self {
        UpdateGuard { env, cfg, st: vec![("bad".to_string(), Value::Arr(Vec::new()))], checking: "idle", running: None }
    }

    fn bi(&self, he: String, en: String) -> String {
        match self.env.lang() {
            Some("he") => he,
            Some(_) => en,
            None => format!("{he} / {en}"),
        }
    }

    fn bad(&self) -> Vec<String> {
        match field(&self.st, "bad") {
            Some(Value::Arr(a)) => a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
            _ => Vec::new(),
        }
    }

    fn set_bad(&mut self, bad: &[String]) {
        let from = bad.len().saturating_sub(20);
        put(&mut self.st, "bad", Value::Arr(bad[from..].iter().map(|b| Value::text(b.clone())).collect()));
    }

    /// Reads the saved state (a missing or broken file starts clean).
    pub fn load(&mut self) {
        let raw = self.env.read(&self.cfg.file).and_then(|t| Value::parse(&t));
        let mut st: Members = match raw {
            Some(Value::Obj(m)) => m,
            _ => Vec::new(),
        };
        let bad: Vec<Value> = match field(&st, "bad") {
            Some(Value::Arr(a)) => a.iter().filter(|v| matches!(v, Value::Str(_))).cloned().collect(),
            _ => Vec::new(),
        };
        put(&mut st, "bad", Value::Arr(bad[bad.len().saturating_sub(20)..].to_vec()));
        self.st = st;
    }

    fn save(&mut self) {
        let mut out = String::new();
        pretty(&Value::Obj(self.st.clone()), 0, &mut out);
        let file = self.cfg.file.clone();
        self.env.write(&file, &out);
    }

    /// The state for the Updates card.
    pub fn view(&self) -> Value {
        let mut m: Vec<(&str, Value)> = vec![("bad", Value::Arr(self.bad().into_iter().map(Value::Str).collect()))];
        for key in ["lastRollback", "lastOk", "lastNotInstalled"] {
            if let Some(v) = field(&self.st, key).filter(|v| truthy(Some(v))) {
                m.push((key, v.clone()));
            }
        }
        m.push(("checking", Value::text(self.checking)));
        obj(m)
    }

    /// Whether the automatic update must skip this version.
    pub fn is_bad(&self, version: Option<&str>) -> bool {
        is_bad_version(&self.bad(), version)
    }

    /// Why the self-release waits, or `None`.
    pub fn release_hold(&self, running: &str) -> Option<String> {
        release_hold_reason(&self.bad(), running)
    }

    /// Why the self-release waits now (the running version as `on_start` read it), or `None`.
    pub fn release_hold_now(&self) -> Option<String> {
        self.running.as_deref().filter(|r| !r.is_empty()).and_then(|r| release_hold_reason(&self.bad(), r))
    }

    /// Notes an install that is about to start, so the next start checks it.
    pub fn before_install(&mut self, to: Option<&str>) {
        let Some(to) = to.filter(|t| !t.is_empty()) else { return };
        let from = self.env.version();
        if compare_versions(to, &from) <= 0.0 {
            return;
        }
        let at = self.env.now();
        let hub = self.env.hub_up();
        let pending = obj(vec![("from", Value::text(from)), ("to", Value::text(to)), ("at", Value::number(at)), ("hubUp", Value::Bool(hub))]);
        put(&mut self.st, "pending", pending);
        self.save();
    }

    fn mark_file(&self) -> String {
        match self.cfg.file.rfind(['/', '\\']) {
            Some(i) => format!("{}/install-started.json", &self.cfg.file[..i]),
            None => "install-started.json".to_string(),
        }
    }

    /// Reads and removes the desktop app's note of an installer it started by itself.
    fn take_mark(&mut self) -> Option<Value> {
        let file = self.mark_file();
        let raw = self.env.read(&file).and_then(|t| Value::parse(&t));
        self.env.remove(&file);
        let raw = raw?;
        let to = raw.get("to").filter(|t| matches!(t, Value::Str(_)))?.clone();
        let from = match raw.get("from") {
            None | Some(Value::Null) => String::new(),
            other => text_of(other),
        };
        let at = raw.get("at").map_or(f64::NAN, js_number);
        let at = if at != 0.0 && !at.is_nan() { at } else { self.env.now() };
        Some(obj(vec![("from", Value::text(from)), ("to", to), ("at", Value::number(at)), ("hubUp", Value::Bool(false))]))
    }

    /// At start: checks the new version within the window and rolls it back when the check fails; finishes a rollback
    /// or drops an install that never happened.
    pub fn on_start(&mut self) -> StartDecision {
        self.load();
        let running = self.env.version();
        self.running = Some(running.clone());
        if let Some(mark) = self.take_mark() {
            let to = text_of(mark.get("to"));
            if !truthy(field(&self.st, "pending")) && !truthy(field(&self.st, "rollingBack")) && silent_install_failure(&to, &running) {
                put(&mut self.st, "pending", mark);
            }
        }
        let decision = decide(&self.st, &running);
        if decision == StartDecision::RolledBack || decision == StartDecision::NotInstalled {
            let pending = field(&self.st, "pending").cloned();
            del(&mut self.st, "rollingBack");
            del(&mut self.st, "pending");
            let failed = pending.filter(|p| decision == StartDecision::NotInstalled && truthy(Some(p)) && silent_install_failure(&text_of(p.get("to")), &running));
            if let Some(f) = &failed {
                let at = self.env.now();
                let rec = obj(vec![
                    ("from", Value::text(running.clone())),
                    ("to", f.get("to").cloned().unwrap_or(Value::Null)),
                    ("startedAt", f.get("at").cloned().unwrap_or(Value::Null)),
                    ("at", Value::number(at)),
                ]);
                put(&mut self.st, "lastNotInstalled", rec);
            }
            self.save();
            if let Some(f) = failed {
                self.tell_not_installed(&running, &text_of(f.get("to")));
            }
        }
        if decision != StartDecision::Check {
            return decision;
        }
        let pending = field(&self.st, "pending").cloned().unwrap_or(Value::Null);
        let hub_up = truthy(pending.get("hubUp"));
        self.checking = "running";
        let end = self.env.now() + self.cfg.window_ms;
        let reason = loop {
            let r = self.env.probe(hub_up).unwrap_or(HealthResults { server: false, health: false, web: false, models: false, hub: None });
            let reason = health_failure(&r, hub_up);
            if reason.is_none() || self.env.now() >= end {
                break reason;
            }
            self.env.sleep(self.cfg.every_ms);
        };
        match reason {
            None => {
                self.checking = "passed";
                del(&mut self.st, "pending");
                let at = self.env.now();
                put(&mut self.st, "lastOk", obj(vec![("version", Value::text(running.clone())), ("at", Value::number(at))]));
                let stale = field(&self.st, "lastNotInstalled").filter(|v| truthy(Some(v))).is_some_and(|n| !silent_install_failure(&text_of(n.get("to")), &running));
                if stale {
                    del(&mut self.st, "lastNotInstalled");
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

    /// Notes an install that failed while this process still runs; the next start does not tell it again.
    pub fn install_failed_now(&mut self) {
        let mark = self.mark_file();
        self.env.remove(&mark);
        let Some(pending) = field(&self.st, "pending").filter(|v| truthy(Some(v))).cloned() else { return };
        del(&mut self.st, "pending");
        let at = self.env.now();
        let rec = obj(vec![
            ("from", pending.get("from").cloned().unwrap_or(Value::Null)),
            ("to", pending.get("to").cloned().unwrap_or(Value::Null)),
            ("startedAt", pending.get("at").cloned().unwrap_or(Value::Null)),
            ("at", Value::number(at)),
        ]);
        put(&mut self.st, "lastNotInstalled", rec);
        self.save();
    }

    fn tell_not_installed(&mut self, running: &str, to: &str) {
        let title = self.bi(format!("העדכון {to} לא הותקן"), format!("Update {to} did not install"));
        let body = self.bi(format!("KesherAI עדיין בגרסה {running}. נסה שוב מהעדכונים."), format!("KesherAI is still on {running}. Try again from Updates."));
        self.env.notify(&title, &body, "#/updates");
    }

    fn rollback(&mut self, pending: &Value, reason: &str) {
        let (from, to) = (text_of(pending.get("from")), text_of(pending.get("to")));
        let mut bad = self.bad();
        if !bad.contains(&to) {
            bad.push(to.clone());
        }
        self.set_bad(&bad);
        let usable = match self.env.previous() {
            Some(p) if p.version == from && self.env.exists(&p.file) => Some(p),
            _ => None,
        };
        let at = self.env.now();
        let record = |reinstalled: bool, reason: &str| {
            obj(vec![
                ("from", Value::text(to.clone())),
                ("to", Value::text(from.clone())),
                ("at", Value::number(at)),
                ("reason", Value::text(reason)),
                ("reinstalled", Value::Bool(reinstalled)),
            ])
        };
        let rec = record(usable.is_some(), reason);
        put(&mut self.st, "lastRollback", rec.clone());
        del(&mut self.st, "pending");
        if usable.is_some() {
            put(&mut self.st, "rollingBack", obj(vec![("from", Value::text(to.clone())), ("to", Value::text(from.clone()))]));
        }
        self.save();
        self.env.on_rollback(&rec);
        let title = self.bi(format!("העדכון {to} בוטל"), format!("Update {to} rolled back: {reason}"));
        let body = if usable.is_some() {
            self.bi(format!("חוזר ל-{from}; העדכון האוטומטי ידלג על {to}."), format!("KesherAI goes back to {from}. The automatic update skips {to}."))
        } else {
            self.bi("ההתקנה הקודמת לא נמצאה במחשב.".to_string(), format!("The previous installer is not on this computer: KesherAI stays on {to}; reinstall {from} from Updates."))
        };
        self.env.notify(&title, &body, "#/updates");
        if let Some(u) = usable {
            if let Err(msg) = self.env.reinstall(&u.file) {
                del(&mut self.st, "rollingBack");
                let units: Vec<u16> = msg.encode_utf16().take(120).collect();
                let cut = String::from_utf16_lossy(&units);
                let failed = record(false, &format!("{reason}; the previous installer did not start ({cut})"));
                put(&mut self.st, "lastRollback", failed);
                self.save();
            }
        }
    }
}
