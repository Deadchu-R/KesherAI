//! `plugin-auto-update.ts` (marketplace plugins update themselves when the owner turns it on) and
//! `component-updates.ts` (KesherAI's engine plugins update while the editor is closed). Nothing calls it yet (CX2.3).

use std::cmp::Ordering;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

use kesher_base::js;

use crate::json::Value;

/// `parseInt(part, 10) || 0`.
fn leading_int(part: &str) -> f64 {
    let t = part.trim_start_matches(crate::agent_rules::js_space);
    let (sign, t) = match t.as_bytes().first() {
        Some(b'-') => (-1.0, &t[1..]),
        Some(b'+') => (1.0, &t[1..]),
        _ => (1.0, t),
    };
    let digits = t.len() - t.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let n: f64 = t[..digits].parse().unwrap_or(0.0);
    if n == 0.0 { 0.0 } else { sign * n }
}

/// `compareVersions` of `@kesher/shared`: part by part, split at `.` and `-`, a leading `v` ignored.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let parts = |v: &str| v.strip_prefix('v').unwrap_or(v).split(['.', '-']).map(leading_int).collect::<Vec<_>>();
    let (a, b) = (parts(a), parts(b));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (a.get(i).copied().unwrap_or(0.0), b.get(i).copied().unwrap_or(0.0));
        if x != y {
            return x.partial_cmp(&y).unwrap_or(Ordering::Equal);
        }
    }
    Ordering::Equal
}

/// Shortest wait between passes, in hours.
pub const AUTO_UPDATE_MIN_HOURS: f64 = 1.0;
/// Longest wait between passes, in hours.
pub const AUTO_UPDATE_MAX_HOURS: f64 = 24.0 * 30.0;

/// Whole hours in range; `None` (not a number) and what is not finite give one day.
pub fn clamp_hours(hours: Option<f64>) -> f64 {
    let n = hours.filter(|h| h.is_finite()).map_or(24.0, |h| (h + 0.5).floor());
    n.clamp(AUTO_UPDATE_MIN_HOURS, AUTO_UPDATE_MAX_HOURS)
}

/// A plugin a marketplace lists.
#[derive(Debug, Clone)]
pub struct Listed {
    /// Its name.
    pub name: String,
    /// Whether it is installed.
    pub installed: bool,
    /// Whether the marketplace has a newer version.
    pub update: bool,
}

/// A marketplace.
#[derive(Debug, Clone)]
pub struct Market {
    /// Its name.
    pub name: String,
    /// What it lists.
    pub plugins: Vec<Listed>,
}

/// The part of the plugin store the updater uses.
pub trait UpdaterStore {
    /// The marketplaces.
    fn marketplaces(&self) -> Result<Vec<Market>, String>;
    /// Re-reads one.
    fn refresh(&self, name: &str) -> Result<(), String>;
    /// Updates a plugin; false for a pinned plugin or a folder, where nothing changes.
    fn update(&self, name: &str) -> Result<bool, String>;
}

/// What one pass did.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AutoUpdateResult {
    /// When the pass ended (ms since 1970).
    pub at: f64,
    /// Marketplaces re-read.
    pub refreshed: Vec<String>,
    /// Plugins updated.
    pub updated: Vec<String>,
    /// What failed: name and why.
    pub failed: Vec<(String, String)>,
}

fn texts(all: &[String]) -> Value {
    Value::Arr(all.iter().map(Value::text).collect())
}

impl AutoUpdateResult {
    /// The record as the page reads it.
    pub fn to_value(&self) -> Value {
        let failed = self.failed.iter().map(|(name, reason)| Value::Obj(vec![("name".into(), Value::text(name)), ("reason".into(), Value::text(reason))]));
        Value::Obj(vec![
            ("at".into(), Value::number(self.at)),
            ("refreshed".into(), texts(&self.refreshed)),
            ("updated".into(), texts(&self.updated)),
            ("failed".into(), Value::Arr(failed.collect())),
        ])
    }
}

/// One pass: re-read every marketplace, then update the installed plugins with a newer version.
pub fn run_auto_update(store: &dyn UpdaterStore, now: &dyn Fn() -> f64) -> AutoUpdateResult {
    let mut result = AutoUpdateResult::default();
    let why = |e: String| js::head(&e, 200).to_string();
    for market in store.marketplaces().unwrap_or_default() {
        match store.refresh(&market.name) {
            Ok(()) => result.refreshed.push(market.name),
            Err(e) => result.failed.push((market.name, why(e))),
        }
    }
    let mut seen = HashSet::new();
    for market in store.marketplaces().unwrap_or_default() {
        for p in market.plugins {
            if !p.installed || !p.update || !seen.insert(p.name.clone()) {
                continue;
            }
            match store.update(&p.name) {
                Ok(true) => result.updated.push(p.name),
                Ok(false) => {}
                Err(e) => result.failed.push((p.name, why(e))),
            }
        }
    }
    result.at = now();
    result
}

/// The setting, read each time.
#[derive(Debug, Clone, Copy)]
pub struct AutoUpdateSettings {
    /// Off by default.
    pub auto_update: bool,
    /// Hours between passes.
    pub hours: f64,
}

/// A stoppable repeating thread; dropping it stops and waits.
pub struct Timer {
    stop: Option<Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Timer {
    fn drop(&mut self) {
        self.stop = None;
        if let Some(thread) = self.thread.take() {
            drop(thread.join());
        }
    }
}

type Settings = Box<dyn Fn() -> AutoUpdateSettings + Send + Sync>;
type Clock = Box<dyn Fn() -> f64 + Send + Sync>;

/// Runs [`run_auto_update`] on a timer while the setting is on.
pub struct PluginAutoUpdater {
    store: Box<dyn UpdaterStore + Send + Sync>,
    settings: Settings,
    now: Clock,
    running: AtomicBool,
    last: Mutex<Option<AutoUpdateResult>>,
}

/// Clears the running flag also when a pass panics.
struct Running<'a>(&'a AtomicBool);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.store(false, SeqCst);
    }
}

impl PluginAutoUpdater {
    /// `now` is in ms since 1970.
    pub fn new(store: Box<dyn UpdaterStore + Send + Sync>, settings: Settings, now: Clock) -> Self {
        PluginAutoUpdater { store, settings, now, running: AtomicBool::new(false), last: Mutex::new(None) }
    }

    /// The last pass, if one ran since the start.
    pub fn last_result(&self) -> Option<AutoUpdateResult> {
        self.last.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// One pass now; `None` when one is already running.
    pub fn run_now(&self) -> Option<AutoUpdateResult> {
        if self.running.swap(true, SeqCst) {
            return None;
        }
        let _running = Running(&self.running);
        let result = run_auto_update(self.store.as_ref(), &*self.now);
        *self.last.lock().unwrap_or_else(PoisonError::into_inner) = Some(result.clone());
        Some(result)
    }

    /// One tick of the timer: a pass only when the setting is on and the interval has passed.
    pub fn tick(&self) -> Option<AutoUpdateResult> {
        let settings = (self.settings)();
        if !settings.auto_update {
            return None;
        }
        let due = self.last_result().is_none_or(|l| (self.now)() - l.at >= clamp_hours(Some(settings.hours)) * 3_600_000.0);
        due.then(|| self.run_now()).flatten()
    }

    /// Ticks every `every` (an hour in the app) until the timer is dropped.
    pub fn start(self: &Arc<Self>, every: Duration) -> Timer {
        let (stop, stopped) = channel::<()>();
        let me = Arc::clone(self);
        let thread = std::thread::spawn(move || {
            while stopped.recv_timeout(every) == Err(RecvTimeoutError::Timeout) {
                me.tick();
            }
        });
        Timer { stop: Some(stop), thread: Some(thread) }
    }
}

/// One project's engine plugin.
#[derive(Debug, Clone, PartialEq)]
pub struct PluginProject {
    /// `unity`, `unreal` or `godot`.
    pub engine: String,
    /// The project's name.
    pub name: String,
    /// The project's folder.
    pub path: String,
    /// The plugin version in the project; `None` when the plugin is not in it.
    pub have: Option<String>,
    /// The bundled version.
    pub latest: String,
    /// Whether the editor is open; `None` when it could not be told (then it counts as open).
    pub open: Option<bool>,
}

/// `\d+(\.\d+)*`.
fn dotted(s: &str) -> bool {
    s.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

/// Whether a project's plugin should update to the bundled one.
pub fn plugin_needs_update(have: Option<&str>, latest: &str) -> bool {
    let Some(have) = have.filter(|h| *h != latest) else { return false };
    // An AI-converted copy for another engine keeps its own build.
    if have.split_once('-').is_some_and(|(before, _)| dotted(before)) {
        return false;
    }
    !dotted(have) || compare_versions(have, latest) == Ordering::Less
}

/// Those to update now and those waiting for their editor to close.
pub fn plan_plugin_updates(list: &[PluginProject]) -> (Vec<PluginProject>, Vec<PluginProject>) {
    list.iter().filter(|p| plugin_needs_update(p.have.as_deref(), &p.latest)).cloned().partition(|p| p.open == Some(false))
}

/// One engine's plugins.
pub trait PluginSource {
    /// The engine.
    fn engine(&self) -> &str;
    /// The projects with their versions.
    fn list(&self) -> Result<Vec<PluginProject>, String>;
    /// Updates the given projects (checked: older and closed).
    fn update(&self, projects: &[PluginProject]) -> Result<(), String>;
}

/// The record of an idle run.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct IdleRun {
    /// When (ms since 1970).
    pub at: f64,
    /// `engine:name` updated.
    pub updated: Vec<String>,
    /// Waiting for an editor to close.
    pub waiting: Vec<String>,
    /// Failed.
    pub failed: Vec<String>,
}

impl IdleRun {
    /// The record as the page reads it.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![("at".into(), Value::number(self.at)), ("updated".into(), texts(&self.updated)), ("waiting".into(), texts(&self.waiting)), ("failed".into(), texts(&self.failed))])
    }
}

/// The engine plugins' sources and their last idle run.
#[derive(Default)]
pub struct ComponentUpdates {
    sources: Vec<Box<dyn PluginSource>>,
    /// The last idle run.
    pub last: Option<IdleRun>,
}

impl ComponentUpdates {
    /// Adds one engine's plugins.
    pub fn register(&mut self, source: Box<dyn PluginSource>) {
        self.sources.push(source);
    }

    /// Every registered project's plugin with its state.
    pub fn view(&self) -> Value {
        let all = self.sources.iter().flat_map(|s| s.list().unwrap_or_default());
        let rows = all.filter_map(|p| {
            let have = p.have.as_deref()?;
            let state = match plugin_needs_update(Some(have), &p.latest) {
                false => "current",
                true if p.open == Some(false) => "older",
                true => "waiting-editor",
            };
            let members = [("engine", p.engine.as_str()), ("name", &p.name), ("have", have), ("latest", &p.latest), ("state", state)];
            Some(Value::Obj(members.iter().map(|(k, v)| (k.to_string(), Value::text(*v))).collect()))
        });
        Value::Arr(rows.collect())
    }

    /// Updates every older plugin whose editor is closed (`&mut self`: two runs cannot overlap).
    pub fn run_idle(&mut self, now: f64) -> IdleRun {
        let mut run = IdleRun { at: now, ..IdleRun::default() };
        for source in &self.sources {
            let (update, waiting) = plan_plugin_updates(&source.list().unwrap_or_default());
            let tag = |p: &PluginProject| format!("{}:{}", source.engine(), p.name);
            run.waiting.extend(waiting.iter().map(tag));
            if update.is_empty() {
                continue;
            }
            let to = if source.update(&update).is_ok() { &mut run.updated } else { &mut run.failed };
            to.extend(update.iter().map(tag));
        }
        self.last = Some(run.clone());
        run
    }
}
