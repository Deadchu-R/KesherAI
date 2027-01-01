//! The `GeminiReader` class of `packages/core/src/gemini-reader.ts` (R248): its saved state, `load`, `closeAnswered`,
//! `save`, `view` and `configure`. A library: nothing calls it yet. The state stays a JSON object, so keys this code
//! does not know, and the key order of the file, stay as they are. Later cards add their methods in their own modules.

use std::path::{Path, PathBuf};

use kesher_base::json::Value;

use crate::gemini_reader::READER_DEFAULTS;
use crate::gemini_reader_6::{clean_settings, Settings};
use crate::js_coerce;
use crate::research_adopt::DEEP_BACKFILL_IDS;
use crate::research_close::{answered_ids, close_in_queue, OpenRequest};
use crate::research_queue::{self, Queue};
use crate::research_refill::clean_refill;

/// The members of a JSON object, in order.
pub type Obj = Vec<(String, Value)>;

/// What the reader needs from outside: the clock, its files and the log.
pub trait ReaderStore {
    fn now(&self) -> f64;
    /// A file's text; `None` when it cannot be read.
    fn read(&self, path: &Path) -> Option<String>;
    fn is_dir(&self, path: &Path) -> bool;
    /// Replaces the file atomically, making its folder first.
    fn write(&mut self, path: &Path, text: &str) -> Result<(), String>;
    /// Whether a browser pane is there to read with.
    fn pane(&self) -> bool;
    fn log(&mut self, _line: &str) {}
    /// The one-time repairs of the loaded state (`resetReaderData`, `dropStaleDuplicates`: R256).
    fn repair(&mut self, _saved: &mut Obj) {}
    /// Tells the owner something (R261).
    fn notify(&mut self, _title: &str, _body: &str) {}
    /// A prompt was made (`agentsChanged`).
    fn agents_changed(&mut self) {}
    /// The inbox tasks' prompts are adopted first (`adoptInboxTasks`, R258); a no-op until that card lands.
    fn adopt_inbox_tasks(&mut self) {}
}

/// The reader: settings and the state kept in a file.
pub struct GeminiReader<S: ReaderStore> {
    pub(crate) store: S,
    pub(crate) file: PathBuf,
    pub(crate) data_dir: PathBuf,
    pub(crate) saved: Obj,
    /// The chats of the last run; memory only.
    pub(crate) seen: Vec<Value>,
    pub(crate) running: bool,
    /// Chats without "KesherAI" in their title opened this run (R260).
    pub(crate) plain_opens: usize,
    /// The page hashes read this run, with the chat of each (R261).
    pub(crate) run_hashes: Vec<(String, String)>,
    /// The report hashes saved this run (R262).
    pub(crate) run_reports: Vec<String>,
    /// Whether the timer is set (R264).
    pub(crate) ticking: bool,
    /// The sidebar part of the run's log line.
    pub(crate) sidebar: String,
    loaded: bool,
}

/// A member of an object.
pub(crate) fn field<'a>(o: &'a Obj, key: &str) -> Option<&'a Value> {
    o.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

/// Sets a member: in its place, or added at the end.
pub(crate) fn set(o: &mut Obj, key: &str, value: Value) {
    match o.iter_mut().find(|(k, _)| k == key) {
        Some((_, v)) => *v = value,
        None => o.push((key.to_owned(), value)),
    }
}

/// JavaScript's "truthy".
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(_) => v.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::Str(s) => !s.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

/// A key JavaScript counts as an array index.
fn index_key(k: &str) -> Option<u32> {
    k.parse::<u32>().ok().filter(|n| *n != u32::MAX && n.to_string() == k)
}

/// The value as `JSON.parse` holds it: numbers as JavaScript writes them, index keys first and ascending.
pub(crate) fn as_parsed(v: Value) -> Value {
    match v {
        Value::Num(_) => v.as_f64().map_or(Value::Null, Value::number),
        Value::Arr(items) => Value::Arr(items.into_iter().map(as_parsed).collect()),
        Value::Obj(members) => {
            let mut out: Obj = Vec::new();
            for (k, v) in members {
                set(&mut out, &k, as_parsed(v));
            }
            out.sort_by_key(|(k, _)| index_key(k).map_or((1, 0), |n| (0, n)));
            Value::Obj(out)
        }
        other => other,
    }
}

/// `cleanSettings`' result, in its key order.
pub(crate) fn settings_value(s: &Settings) -> Value {
    let text = |t: &str| Value::text(t.to_owned());
    Value::Obj(
        [
            ("on", Value::Bool(s.on)),
            ("intervalHours", Value::number(s.interval_hours)),
            ("prefix", text(&s.prefix)),
            ("planOn", Value::Bool(s.plan_on)),
            ("planPrefix", text(&s.plan_prefix)),
            ("notifyOn", Value::Bool(s.notify_on)),
            ("megaChatIds", Value::Arr(s.mega_chat_ids.iter().map(|i| text(i)).collect())),
            ("megaTail", Value::number(s.mega_tail)),
            ("targetDir", text(&s.target_dir)),
        ]
        .map(|(k, v)| (k.to_owned(), v))
        .into(),
    )
}

/// The saved state of a new reader: `READER_DEFAULTS` in its own key order.
fn fresh() -> Obj {
    let mut settings = match settings_value(&Settings::from(READER_DEFAULTS)) {
        Value::Obj(m) => m,
        _ => Vec::new(),
    };
    if let Some(dir) = settings.pop() {
        settings.insert(5, dir);
    }
    let empty = || Value::Obj(Vec::new());
    [("settings", Value::Obj(settings)), ("status", Value::text("unknown")), ("counter", Value::number(0.0)), ("requests", empty()), ("chats", empty()), ("probed", empty()), ("results", Value::Arr(Vec::new()))].map(|(k, v)| (k.to_owned(), v)).into()
}

/// A queue state as `JSON.stringify` writes it.
pub(crate) fn queue_value(q: &Queue) -> Value {
    let obj = |m: Vec<(&str, Value)>| Value::Obj(m.into_iter().map(|(k, v)| (k.to_owned(), v)).collect());
    let num = |x: u64| Value::number(x as f64);
    let ids = |l: &[u64]| Value::Arr(l.iter().map(|&x| num(x)).collect());
    let leases = q.leases.iter().map(|(k, l)| (k.to_owned(), obj(vec![("agent", Value::text(l.agent.clone())), ("title", Value::text(l.title.clone())), ("at", Value::number(l.at)), ("until", Value::number(l.until))]))).collect();
    let log = q.log.iter().map(|(k, l)| {
        let mut m = Vec::new();
        m.extend(l.last_pull_at.map(|x| ("lastPullAt", Value::number(x))));
        m.extend(l.last_submit_at.map(|x| ("lastSubmitAt", Value::number(x))));
        m.extend(l.last_title.clone().map(|t| ("lastTitle", Value::text(t))));
        (k.clone(), obj(m))
    });
    let mut m = vec![("on", Value::Bool(q.on)), ("agents", num(q.agents.into())), ("leaseHours", num(q.lease_hours.into())), ("everyHours", num(q.every_hours.into())), ("order", ids(&q.order)), ("paused", ids(&q.paused)), ("removed", ids(&q.removed)), ("leases", Value::Obj(leases)), ("submitted", ids(&q.submitted)), ("log", Value::Obj(log.collect()))];
    m.extend(q.empty_told.filter(|&b| b).map(|b| ("emptyTold", Value::Bool(b))));
    as_parsed(obj(m))
}

/// `cleanQueue` keeps the agents' log in the saved order; [`Queue`] holds it by letter.
fn keep_log_order(queue: &mut Value, raw: &Value) {
    let (Value::Obj(queue), Some(Value::Obj(before))) = (queue, raw.get("log")) else { return };
    if let Some((_, Value::Obj(log))) = queue.iter_mut().find(|(k, _)| k == "log") {
        log.sort_by_key(|(k, _)| before.iter().position(|(b, _)| b == k));
    }
}

/// The last `max` strings of a list.
fn last_strings(v: Option<&Value>, max: usize) -> Value {
    let Some(Value::Arr(items)) = v else { return Value::Arr(Vec::new()) };
    let strings: Vec<Value> = items.iter().filter(|v| matches!(v, Value::Str(_))).cloned().collect();
    Value::Arr(strings[strings.len().saturating_sub(max)..].to_vec())
}

/// The state of a saved file laid over the defaults.
fn merged(raw: &Value) -> Obj {
    let mut saved = fresh();
    if let Value::Obj(members) = raw {
        for (k, v) in members {
            set(&mut saved, k, v.clone());
        }
    }
    set(&mut saved, "settings", settings_value(&clean_settings(raw.get("settings").unwrap_or(&Value::Null), &Settings::from(READER_DEFAULTS))));
    for key in ["chats", "requests", "probed"] {
        let v = raw.get(key).filter(|v| matches!(v, Value::Obj(_) | Value::Arr(_))).cloned();
        set(&mut saved, key, v.unwrap_or_else(|| Value::Obj(Vec::new())));
    }
    let counter = raw.get("counter").map_or(f64::NAN, js_coerce::number);
    set(&mut saved, "counter", Value::number(if counter.is_nan() { 0.0 } else { counter }));
    let results = match raw.get("results") {
        Some(Value::Arr(r)) => r[r.len().saturating_sub(10)..].to_vec(),
        _ => Vec::new(),
    };
    set(&mut saved, "results", Value::Arr(results));
    set(&mut saved, "submitted", last_strings(raw.get("submitted"), 100));
    set(&mut saved, "reportHashes", last_strings(raw.get("reportHashes"), 20));
    if let Some(q) = raw.get("queue").filter(|v| truthy(v)) {
        let mut clean = queue_value(&research_queue::clean(q));
        keep_log_order(&mut clean, q);
        set(&mut saved, "queue", clean);
    }
    if let Some(r) = raw.get("refill").filter(|v| truthy(v)) {
        set(&mut saved, "refill", clean_refill(r).to_value(false));
    }
    saved
}

fn open_request(r: &Value) -> OpenRequest {
    let text = |k: &str| r.get(k).and_then(Value::as_str).unwrap_or_default().to_owned();
    OpenRequest { id: r.get("id").and_then(Value::as_f64).unwrap_or_default() as u64, kind: text("kind"), title: text("title"), topic: text("topic"), status: text("status") }
}

impl<S: ReaderStore> GeminiReader<S> {
    pub fn new(store: S, file: PathBuf, data_dir: PathBuf) -> Self {
        GeminiReader { store, file, data_dir, saved: fresh(), seen: Vec::new(), running: false, plain_opens: 0, run_hashes: Vec::new(), run_reports: Vec::new(), ticking: false, sidebar: "sidebar open=yes".to_owned(), loaded: false }
    }

    /// Reads the state file once.
    pub(crate) fn load(&mut self) {
        if std::mem::replace(&mut self.loaded, true) {
            return;
        }
        // No file yet, or a damaged one: the defaults.
        if let Some(raw) = self.store.read(&self.file).and_then(|t| Value::parse(&t)).filter(|v| *v != Value::Null) {
            self.saved = merged(&as_parsed(raw));
        }
        let mut requests = field(&self.saved, "requests").cloned();
        if let Some(Value::Obj(requests)) = &mut requests {
            for id in DEEP_BACKFILL_IDS {
                if let Some((_, Value::Obj(r))) = requests.iter_mut().find(|(k, _)| *k == id.to_string()) {
                    if field(r, "kind").and_then(Value::as_str) == Some("research") && field(r, "deep").is_none() {
                        set(r, "deep", Value::Bool(true));
                    }
                }
            }
        }
        if let Some(requests) = requests {
            set(&mut self.saved, "requests", requests);
        }
        self.store.repair(&mut self.saved);
        if let Err(e) = self.close_answered() {
            self.store.log(&format!("answered clean-up failed: {e}"));
        }
    }

    /// Closes the requests whose report was already saved but that stayed open.
    fn close_answered(&mut self) -> Result<(), String> {
        let (dir, repo) = self.target();
        let log = if repo { dir.join("docs").join("RESEARCH_LOG.md") } else { dir.join("RESEARCH_LOG.md") };
        let log = self.store.read(&log).unwrap_or_default();
        let Some(Value::Obj(mut requests)) = field(&self.saved, "requests").cloned() else { return Ok(()) };
        let results = match field(&self.saved, "results") {
            Some(Value::Arr(r)) => r.clone(),
            _ => Vec::new(),
        };
        let req_id = |r: &Value| r.get("reqId").and_then(Value::as_f64).map(|x| x as u64);
        let open: Vec<(String, OpenRequest)> = requests.iter().map(|(k, r)| (k.clone(), open_request(r))).collect();
        let named: Vec<(Option<u64>, String)> = results.iter().map(|r| (req_id(r), r.get("title").and_then(Value::as_str).unwrap_or_default().to_owned())).collect();
        let ids = answered_ids(&open, &named, &log);
        if ids.is_empty() {
            return Ok(());
        }
        for &id in &ids {
            let Some((_, Value::Obj(r))) = requests.iter_mut().find(|(k, _)| *k == id.to_string()) else { return Err(format!("request {id} is not there")) };
            let file = results.iter().find(|x| req_id(x) == Some(id)).and_then(|x| x.get("file")).filter(|f| truthy(f));
            set(r, "status", Value::text("done"));
            let done_at = field(r, "doneAt").filter(|v| **v != Value::Null).cloned().unwrap_or_else(|| Value::number(self.store.now()));
            set(r, "doneAt", done_at);
            if let Some(file) = file {
                set(r, "file", file.clone());
            }
            if let Some(q) = field(&self.saved, "queue").filter(|v| truthy(v)) {
                let next = queue_value(&close_in_queue(&research_queue::clean(q), id));
                set(&mut self.saved, "queue", next);
            }
        }
        set(&mut self.saved, "requests", Value::Obj(requests));
        self.save()?;
        self.store.log(&format!("research: closed {} answered request(s)", ids.len()));
        Ok(())
    }

    pub(crate) fn save(&mut self) -> Result<(), String> {
        let text = as_parsed(Value::Obj(self.saved.clone())).write();
        self.store.write(&self.file, &text)
    }

    /// The saved settings, held.
    pub(crate) fn settings(&self) -> Settings {
        clean_settings(field(&self.saved, "settings").unwrap_or(&Value::Null), &Settings::from(READER_DEFAULTS))
    }

    /// Where the files go now, and whether that is a project's folder.
    pub(crate) fn target(&self) -> (PathBuf, bool) {
        let dir = self.settings().target_dir;
        if !dir.is_empty() && self.store.is_dir(&Path::new(&dir).join("docs")) {
            return (PathBuf::from(dir), true);
        }
        (self.data_dir.join("gemini-research"), false)
    }

    /// Sets one member of the state, for a test's stand-in of a method that is not ported yet.
    #[doc(hidden)]
    pub fn put_for_test(&mut self, key: &str, value: Value) {
        set(&mut self.saved, key, value);
    }

    /// Makes the reader look as it does during a run, for a test.
    #[doc(hidden)]
    pub fn set_running_for_test(&mut self, running: bool) {
        self.running = running;
    }

    /// What the card and the chat page show.
    pub fn view(&mut self) -> Value {
        self.load();
        let dir = self.target().0;
        let name = dir.file_name().map_or_else(|| dir.to_string_lossy().into_owned(), |n| n.to_string_lossy().into_owned());
        let mut view = self.saved.clone();
        set(&mut view, "seen", Value::Arr(self.seen.clone()));
        set(&mut view, "running", Value::Bool(self.running));
        set(&mut view, "pane", Value::Bool(self.store.pane()));
        set(&mut view, "targetName", Value::text(name));
        as_parsed(Value::Obj(view))
    }

    /// Changes the settings (checked). The timer is R264.
    pub fn configure(&mut self, raw: &Value) -> Result<Value, String> {
        self.load();
        let next = settings_value(&clean_settings(raw, &self.settings()));
        set(&mut self.saved, "settings", next);
        self.save()?;
        Ok(self.view())
    }
}
