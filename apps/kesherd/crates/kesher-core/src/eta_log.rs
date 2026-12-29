//! The finished-runs log, the record of stops for no progress and the work folders' drive, as packages/core/src/
//! eta-log.ts, stuck-stops.ts (with `cleanStuckRecords` and `stuckStopLine` of @kesher/shared) and work-drive.ts: change
//! them together. Library only, nothing calls it yet. The files keep the app's format.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use kesher_base::{date, js};

use crate::json::Value;
use crate::store::chats::write_atomic;
use crate::tasks::eta::median;

pub const ETA_LOG_MAX: usize = 2000;
pub const STUCK_RECENT_MAX: usize = 20;

fn text_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn finite(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64).filter(|x| x.is_finite())
}

/// A short text: not empty and at most 200 units.
fn short<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    text_of(v, key).filter(|s| !s.is_empty() && js::len(s) <= 200)
}

/// A record with only its known fields, in the app's order; `None` when a needed one is missing.
fn clean(r: &Value) -> Option<Value> {
    let outcome = text_of(r, "outcome").filter(|o| ["done", "partial", "failed", "stopped"].contains(o))?;
    let mut out: Vec<(String, Value)> = Vec::new();
    for key in ["taskId", "provider", "kind"] {
        out.push((key.into(), Value::text(short(r, key)?)));
    }
    for key in ["estMs", "actualMs", "attempt"] {
        out.push((key.into(), Value::number(finite(r, key)?)));
    }
    out.push(("outcome".into(), Value::text(outcome)));
    out.push(("endedAt".into(), Value::number(finite(r, "endedAt")?)));
    for key in ["model", "category", "size"] {
        out.extend(short(r, key).map(|s| (key.into(), Value::text(s))));
    }
    for key in ["estSteps", "steps", "rawEstMs", "waitedMs"] {
        out.extend(finite(r, key).map(|n| (key.into(), Value::number(n))));
    }
    Some(Value::Obj(out))
}

/// One run: a retried task keeps its id, so the end time tells runs apart.
fn key_of(r: &Value) -> String {
    let n = |k| finite(r, k).map_or_else(String::new, |x| Value::number(x).write());
    format!("{}#{}#{}", text_of(r, "taskId").unwrap_or_default(), n("attempt"), n("endedAt"))
}

/// The log of finished runs: numbers and ids only.
#[derive(Default)]
pub struct EtaLog {
    records: Vec<Value>,
    keys: HashSet<String>,
    seeded: bool,
    file: Option<PathBuf>,
}

impl EtaLog {
    /// Loads the log from `path` (a missing or broken file starts empty) and writes every change back there.
    pub fn load(path: &Path) -> Self {
        let mut log = EtaLog { file: Some(path.to_path_buf()), ..EtaLog::default() };
        let Some(j) = std::fs::read(path).ok().and_then(|b| Value::parse(&String::from_utf8_lossy(&b))) else { return log };
        log.seeded = j.get("seeded") == Some(&Value::Bool(true));
        if let Some(Value::Arr(records)) = j.get("records") {
            for r in &records[records.len().saturating_sub(ETA_LOG_MAX)..] {
                log.keep(r);
            }
        }
        log
    }

    fn keep(&mut self, r: &Value) -> bool {
        let Some(c) = clean(r) else { return false };
        let new = self.keys.insert(key_of(&c));
        if new {
            self.records.push(c);
        }
        new
    }

    fn save(&self) {
        let Some(file) = &self.file else { return };
        if let Some(dir) = file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let out = Value::Obj(vec![("seeded".into(), Value::Bool(self.seeded)), ("records".into(), Value::Arr(self.records.clone()))]);
        // Not saved now: the next change tries again.
        let _ = write_atomic(file, out.write().as_bytes());
    }

    /// Adds runs that are not there yet, with one write; keeps the newest [`ETA_LOG_MAX`]. Returns how many were new.
    pub fn add(&mut self, list: &[Value]) -> usize {
        let added = list.iter().filter(|r| self.keep(r)).count();
        if added == 0 {
            return 0;
        }
        let over = self.records.len().saturating_sub(ETA_LOG_MAX);
        for old in self.records.drain(..over) {
            self.keys.remove(&key_of(&old));
        }
        self.save();
        added
    }

    /// Seeds the log once from runs already finished; later calls do nothing.
    pub fn seed(&mut self, list: &[Value]) -> usize {
        if self.seeded {
            return 0;
        }
        self.seeded = true;
        let n = self.add(list);
        if n == 0 {
            self.save();
        }
        n
    }

    /// The records kept, oldest first.
    pub fn records(&self) -> &[Value] {
        &self.records
    }
}

/// Per provider, kind and size: runs, median time, median of actual / estimate and the 90th percentile.
pub fn group_stats(list: &[Value]) -> Vec<Value> {
    let mut groups: Vec<([String; 3], Vec<&Value>)> = Vec::new();
    for r in list {
        let of = |k, or: &str| text_of(r, k).unwrap_or(or).to_string();
        let key = [of("provider", ""), of("kind", ""), of("size", "-")];
        match groups.iter_mut().find(|(k, _)| *k == key) {
            Some((_, g)) => g.push(r),
            None => groups.push((key, vec![r])),
        }
    }
    groups
        .into_iter()
        .map(|([provider, kind, size], g)| {
            let n = |r: &Value, k| finite(r, k).unwrap_or(0.0);
            let ratios: Vec<f64> = g.iter().filter(|r| n(r, "estMs") > 0.0 && n(r, "actualMs") > 0.0).map(|r| n(r, "actualMs") / n(r, "estMs")).collect();
            let mut actual: Vec<f64> = g.iter().map(|r| n(r, "actualMs")).collect();
            actual.sort_by(f64::total_cmp);
            // Nearest rank.
            let p90 = actual[((actual.len() as f64 * 0.9).ceil() as usize).saturating_sub(1)];
            let mut out = vec![
                ("provider".to_string(), Value::text(provider)),
                ("kind".to_string(), Value::text(kind)),
                ("size".to_string(), Value::text(size)),
                ("runs".to_string(), Value::number(g.len() as f64)),
                ("medianActualMs".to_string(), Value::number(median(&actual))),
            ];
            if !ratios.is_empty() {
                out.push(("medianRatio".into(), Value::number(median(&ratios))));
            }
            out.push(("p90ActualMs".into(), Value::number(p90)));
            Value::Obj(out)
        })
        .collect()
}

/// The entries of a saved file that are valid, newest first, at most [`STUCK_RECENT_MAX`].
pub fn clean_stuck_records(raw: &Value) -> Vec<Value> {
    let Value::Arr(raw) = raw else { return Vec::new() };
    let mut out: Vec<(f64, Value)> = raw
        .iter()
        .filter_map(|r| {
            let kind = text_of(r, "kind").filter(|k| *k == "chat" || *k == "task")?;
            let outcome = text_of(r, "outcome").filter(|k| *k == "requeue" || *k == "waits")?;
            let reference = text_of(r, "ref").filter(|s| js::len(s) <= 200)?;
            let title = text_of(r, "title")?;
            let minutes = r.get("minutes").and_then(Value::as_f64)?;
            let at = r.get("at").and_then(Value::as_f64)?;
            let fields = [("kind", Value::text(kind)), ("ref", Value::text(reference)), ("title", Value::text(js::head(title, 120))), ("minutes", Value::number(minutes)), ("outcome", Value::text(outcome)), ("at", Value::number(at))];
            Some((at, Value::Obj(fields.map(|(k, v)| (k.to_string(), v)).into())))
        })
        .collect();
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    out.into_iter().take(STUCK_RECENT_MAX).map(|(_, v)| v).collect()
}

/// One stop for no progress.
#[derive(Debug, Clone)]
pub struct StuckStop {
    /// A chat turn, else an agent task.
    pub chat: bool,
    pub reference: String,
    pub title: String,
    pub minutes: f64,
    /// Waiting for "Continue what was running"; else it went back to the queue by itself.
    pub waits: bool,
    pub at: f64,
}

impl StuckStop {
    fn kind(&self) -> &'static str {
        if self.chat { "chat" } else { "task" }
    }

    fn value(&self) -> Value {
        let fields = [
            ("kind", Value::text(self.kind())),
            ("ref", Value::text(&self.reference)),
            ("title", Value::text(&self.title)),
            ("minutes", Value::number(self.minutes)),
            ("outcome", Value::text(if self.waits { "waits" } else { "requeue" })),
            ("at", Value::number(self.at)),
        ];
        Value::Obj(fields.map(|(k, v)| (k.to_string(), v)).into())
    }

    /// One line for the phone and the lead channel.
    pub fn line(&self, hebrew: bool) -> String {
        let (title, minutes) = (&self.title, Value::number(self.minutes).write());
        if hebrew {
            let what = if self.chat { "צ׳אט" } else { "משימה" };
            let then = if self.waits { "\"המשך את מה שרץ\" מחזיר אותו." } else { "חזר לתור פעם אחת." };
            format!("{what} \"{title}\" נעצר: אין התקדמות במשך {minutes} דק׳. {then}")
        } else {
            let what = if self.chat { "Chat" } else { "Task" };
            let then = if self.waits { "\"Continue what was running\" brings it back." } else { "It went back to the queue once." };
            format!("{what} \"{title}\" stopped: no progress for {minutes} min. {then}")
        }
    }

    /// The "Continue what was running" item of a stop that waits.
    pub fn resume_item(&self) -> Value {
        let id = format!("{}:{}", if self.chat { "chat" } else { "inbox" }, self.reference);
        let source = if self.chat { "chat" } else { "inbox" };
        let link = if self.chat { format!("#/c/{}", self.reference) } else { "#/task-inbox".to_string() };
        let fields = [
            ("id", Value::text(id)),
            ("source", Value::text(source)),
            ("kind", Value::text(source)),
            ("title", Value::text(&self.title)),
            ("detail", Value::text(format!("Stopped: no progress for {} min", Value::number(self.minutes).write()))),
            ("at", Value::text(date::iso(self.at))),
            ("auto", Value::Bool(false)),
            ("link", Value::text(link)),
            ("ref", Value::text(&self.reference)),
        ];
        Value::Obj(fields.map(|(k, v)| (k.to_string(), v)).into())
    }
}

/// Whom a stop is told to.
pub trait StuckDeps {
    fn phone(&mut self, _title: &str, _body: &str, _path: &str) {}
    fn lead(&mut self, _kind: &str, _text: &str) {}
    fn resume(&mut self, _item: Value) {}
    fn hebrew(&self) -> bool {
        false
    }
}

/// The record of stops. One per server.
pub struct StuckStops<D: StuckDeps> {
    file: PathBuf,
    deps: D,
    list: Vec<Value>,
    loaded: bool,
    /// Stops already told (kind:ref:at), so one stop is never sent twice.
    told: HashSet<String>,
}

impl<D: StuckDeps> StuckStops<D> {
    pub fn new(file: PathBuf, deps: D) -> Self {
        StuckStops { file, deps, list: Vec::new(), loaded: false, told: HashSet::new() }
    }

    pub fn deps(&self) -> &D {
        &self.deps
    }

    fn load(&mut self) {
        if std::mem::replace(&mut self.loaded, true) {
            return;
        }
        let saved = std::fs::read(&self.file).ok().and_then(|b| Value::parse(&String::from_utf8_lossy(&b)));
        if let Some(saved) = saved {
            self.list = clean_stuck_records(&saved);
        }
    }

    /// The stops kept, newest first.
    pub fn recent(&mut self) -> Vec<Value> {
        self.load();
        self.list.clone()
    }

    /// Keeps one stop and tells it once: the lead channel always; the phone and the card only when it waits for the
    /// owner. False when this stop was already recorded.
    pub fn record(&mut self, stop: &StuckStop) -> bool {
        let key = format!("{}:{}:{}", stop.kind(), stop.reference, Value::number(stop.at).write());
        if !self.told.insert(key) {
            return false;
        }
        self.load();
        let mut kept = stop.clone();
        kept.title = js::head(&stop.title, 120).to_string();
        if kept.title.is_empty() {
            kept.title = stop.reference.clone();
        }
        self.list.insert(0, kept.value());
        self.list.truncate(STUCK_RECENT_MAX);
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = write_atomic(&self.file, Value::Arr(self.list.clone()).write().as_bytes());
        self.deps.lead("stuck-stop", &format!("{} ({} {})", kept.line(false), kept.kind(), kept.reference));
        if kept.waits {
            let hebrew = self.deps.hebrew();
            let path = if kept.chat { format!("#/c/{}", kept.reference) } else { "#/task-inbox".to_string() };
            self.deps.phone(if hebrew { "נעצר: אין התקדמות" } else { "Stopped: no progress" }, &kept.line(hebrew), &path);
            self.deps.resume(kept.resume_item());
        }
        true
    }
}

/// A short name of a drive or folder for a note: `E:` on Windows, the path elsewhere.
pub fn drive_name(drive: &str) -> &str {
    let cut = drive.trim_end_matches(['\\', '/']);
    if cut.is_empty() && !drive.is_empty() { &drive[..1] } else { cut }
}

/// The drive of the work folders when it is not the system drive. `dir` is absolute. `device` is the disk a path is on,
/// `None` when the path is not there.
pub fn other_work_drive(dir: Option<&str>, system: &str, windows: bool, device: &dyn Fn(&str) -> Option<u64>) -> Option<String> {
    let dir = dir.filter(|d| !d.is_empty())?;
    if windows {
        let b = dir.as_bytes();
        let root = (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':').then(|| dir[..2].to_ascii_uppercase())?;
        return (root != js::head(system, 2).to_uppercase()).then(|| format!("{root}\\"));
    }
    let mut at = crate::worktree_safety::comparable_path(dir, false);
    if at.is_empty() {
        at = "/".into();
    }
    loop {
        if let Some(here) = device(&at) {
            return (here != device(system).unwrap_or(here)).then_some(at);
        }
        if at == "/" {
            return None;
        }
        at.truncate(at.rfind('/').unwrap_or(0).max(1));
    }
}
