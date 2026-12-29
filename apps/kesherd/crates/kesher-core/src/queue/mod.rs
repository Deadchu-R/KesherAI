//! The app's download list, owned by kesherd while `kesherd.enabled` is on (docs/KESHERD.md, "The download list"): the
//! order, the states, `downloads.json`, pause, resume, parts and the speed limit. The app is its client: it adds and
//! changes through `POST /v1/downloads` and follows.
//!
//! - **One owner.** `take` holds a system lock beside the list and loads it; nothing else writes it until `release`, or
//!   until the app has not followed for [`LEASE`], when kesherd stops every transfer and lets go.
//! - **What kesherd fetches itself:** a catalog address into one of the app's model folders, where the guard lets the
//!   `download` run write, and no file is there yet. Every other entry (engines, other folders, other addresses) keeps
//!   its place in this list and the app fetches it, telling how it goes.

use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use crate::download::{self, Claim, Family};
use crate::guard;
use crate::json::Value;
use crate::net::https::Https;

mod fetch;
#[cfg(test)]
mod replay;
#[cfg(test)]
mod tests;
mod verify;

pub use fetch::PARALLEL_MIN_BYTES;
pub(crate) use verify::SCAN_BLOCK;
use fetch::{Stop, Target, Watch};

/// How long the list stays kesherd's after the app's last follow.
pub const LEASE: Duration = Duration::from_secs(20);
const MAX_JOBS: usize = 2000;
const GIB: u64 = 1024 * 1024 * 1024;
/// busy.ts `MIN_SLOWED_BPS` and `FALLBACK_BPS`.
const MIN_SLOWED: f64 = 256.0 * 1024.0;
const FALLBACK: f64 = 8.0 * 1024.0 * 1024.0;

/// The app's download settings, sent with every follow.
#[derive(Debug, Clone)]
pub(crate) struct Settings {
    limit: f64,
    parts: usize,
    concurrency: usize,
    slow_when_busy: bool,
    busy_share: f64,
    verify_big: bool,
    chat: bool,
    playing: bool,
    /// The Hugging Face token: kept in memory only.
    token: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { limit: 0.0, parts: 4, concurrency: 1, slow_when_busy: true, busy_share: 0.5, verify_big: true, chat: false, playing: false, token: None }
    }
}

impl Settings {
    /// The members `body` has; the rest stay.
    fn update(&mut self, body: &Value) {
        let number = |key: &str| body.get(key).and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0);
        let flag = |key: &str, now: &mut bool| {
            if let Some(Value::Bool(b)) = body.get(key) {
                *now = *b;
            }
        };
        self.limit = number("limit").unwrap_or(self.limit);
        self.parts = number("parts").map_or(self.parts, |n| (n as usize).clamp(1, 8));
        self.concurrency = number("concurrency").map_or(self.concurrency, |n| (n as usize).clamp(1, 16));
        self.busy_share = number("busyShare").map_or(self.busy_share, |n| n.clamp(0.1, 1.0));
        flag("slowWhenBusy", &mut self.slow_when_busy);
        flag("verifyBig", &mut self.verify_big);
        flag("chat", &mut self.chat);
        flag("playing", &mut self.playing);
        if let Some(token) = body.get("hfToken") {
            self.token = token.as_str().filter(|t| !t.is_empty() && t.bytes().all(|b| b.is_ascii_graphic())).map(str::to_string);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Status {
    Queued,
    Downloading,
    Paused,
    Verifying,
    Done,
    Failed,
    Cancelled,
}

impl Status {
    fn as_str(self) -> &'static str {
        match self {
            Status::Queued => "queued",
            Status::Downloading => "downloading",
            Status::Paused => "paused",
            Status::Verifying => "verifying",
            Status::Done => "done",
            Status::Failed => "failed",
            Status::Cancelled => "cancelled",
        }
    }

    fn parse(text: &str) -> Option<Status> {
        use Status::*;
        [Queued, Downloading, Paused, Verifying, Done, Failed, Cancelled].into_iter().find(|s| s.as_str() == text)
    }

    fn running(self) -> bool {
        matches!(self, Status::Downloading | Status::Verifying)
    }

    fn stopped(self) -> bool {
        matches!(self, Status::Paused | Status::Failed | Status::Cancelled)
    }
}

/// Where kesherd writes a job it fetches itself.
#[derive(Debug, Clone)]
struct Place {
    root: PathBuf,
    parts: Vec<String>,
    family: Family,
}

struct Job {
    id: String,
    url: String,
    dest: String,
    label: Option<String>,
    size: Option<u64>,
    sha256: Option<String>,
    hub: Option<(String, String)>,
    /// `None`: the app fetches it.
    place: Option<Place>,
    status: Status,
    received: u64,
    total: Option<u64>,
    speed: f64,
    eta: Option<u64>,
    verified: Option<u64>,
    error: Option<String>,
    /// `slowed` or `paused`.
    busy: Option<&'static str>,
    dont_slow: bool,
    /// `ok` or `bad`.
    integrity: Option<&'static str>,
    verify_next: bool,
    /// The check of a finished file (not of a download) is running.
    checking: bool,
    /// The ranges a file kesherd fetched in parts was laid out in.
    layout: Vec<verify::Range>,
    /// What Repair of a `bad` file fetches again; `None`: the whole file.
    plan: Option<Vec<verify::Range>>,
    /// A Repair by ranges is at work: the fetch, then the check.
    repairing: bool,
    /// Kesherd's thread at work on it.
    work: Option<Arc<Stop>>,
    meter: (Instant, u64),
}

impl Job {
    fn mode(&self, s: &Settings) -> Option<&'static str> {
        if !s.slow_when_busy || self.dont_slow {
            None
        } else if s.playing {
            Some("paused")
        } else if s.chat {
            Some("slowed")
        } else {
            None
        }
    }

    /// Stops kesherd's thread, if one is at work.
    fn halt(&self) {
        if let Some(work) = &self.work {
            work.stop();
        }
    }

    fn set(&mut self, status: Status) {
        self.status = status;
        if status != Status::Downloading {
            self.speed = 0.0;
            self.eta = None;
        }
        if status != Status::Verifying {
            self.verified = None;
            self.checking = false;
        }
    }

    /// The app's `DownloadRequest`, without headers.
    fn request(&self) -> Value {
        let mut req = vec![("url".into(), Value::text(&self.url)), ("dest".into(), Value::text(&self.dest))];
        if let Some(size) = self.size {
            req.push(("size".into(), Value::number(size as f64)));
        }
        if let Some(hash) = &self.sha256 {
            req.push(("sha256".into(), Value::text(hash)));
        }
        if let Some(label) = &self.label {
            req.push(("label".into(), Value::text(label)));
        }
        if let Some((repo, path)) = &self.hub {
            req.push(("hub".into(), Value::Obj(vec![("repo".into(), Value::text(repo)), ("path".into(), Value::text(path))])));
        }
        Value::Obj(req)
    }

    fn view(&self, position: Option<usize>) -> Value {
        let number = |n: u64| Value::number(n as f64);
        let mut out: Vec<(String, Value)> = vec![
            ("id".into(), Value::text(&self.id)),
            ("req".into(), self.request()),
            ("by".into(), Value::text(if self.place.is_some() { "kesherd" } else { "app" })),
            ("status".into(), Value::text(self.status.as_str())),
            ("received".into(), number(self.received)),
            ("speed".into(), Value::number(self.speed)),
        ];
        let mut put = |key: &str, value: Option<Value>| out.extend(value.map(|v| (key.to_string(), v)));
        put("total", self.total.map(number));
        put("etaSeconds", self.eta.map(number));
        put("verified", self.verified.map(number));
        put("error", self.error.as_deref().map(Value::text));
        put("position", position.map(|p| number(p as u64)));
        put("busy", self.busy.map(Value::text));
        put("dontSlow", self.dont_slow.then_some(Value::Bool(true)));
        put("integrity", self.integrity.map(Value::text));
        let ranges = self.repairing || (self.integrity == Some("bad") && self.plan.is_some());
        put("repair", (self.repairing || self.integrity == Some("bad")).then(|| Value::text(if ranges { "ranges" } else { "whole" })));
        put("repairing", (self.repairing && self.status == Status::Downloading).then_some(Value::Bool(true)));
        Value::Obj(out)
    }
}

struct State {
    jobs: Vec<Job>,
    settings: Settings,
    /// Held while the list is kesherd's.
    lock: Option<File>,
    file: PathBuf,
    app: PathBuf,
    /// [`models_owned`], as last read: md16's Repair by ranges and what goes with it.
    owned: bool,
    version: u64,
    followed: Instant,
    /// The best combined speed seen while nothing slowed the downloads.
    peak: f64,
    /// Being released: nothing starts and nothing more is taken from the app.
    closing: bool,
    /// Each `take` starts a new one, so an old ticker ends.
    term: u64,
    /// What `downloads.json` last got.
    saved: String,
}

/// How the queue reaches the web and how long it waits; only tests change it.
#[derive(Clone)]
pub(crate) struct Net {
    pub https: &'static Https,
    pub parts_min: u64,
    /// The block a check looks for holes in.
    pub scan_block: u64,
    pub backoff: Duration,
    pub lease: Duration,
}

struct Inner {
    state: Mutex<Option<State>>,
    changed: Condvar,
    threads: AtomicU64,
}

/// The download list.
#[derive(Clone)]
pub(crate) struct Queue {
    inner: Arc<Inner>,
    net: Net,
}

/// A refused request: status and reason.
pub(crate) type Refusal = (u16, &'static str);

const NOT_OWNER: Refusal = (409, "the download list is not kesherd's now");

/// The file name and place of `dest` when kesherd may fetch it itself.
fn place(app: &Path, url: &str, dest: &str) -> Option<Place> {
    let family = download::source(url)?;
    let dest = Path::new(dest);
    for root in ["models", "comfy-models", "heavy-models"] {
        let Some(folder) = download::root_folder(app, root) else { continue };
        let Ok(rest) = dest.strip_prefix(&folder) else { continue };
        let names: Option<Vec<&str>> = rest.components().map(|c| match c { Component::Normal(n) => n.to_str(), _ => None }).collect();
        let path = names?.join("/");
        let parts = download::parts(&path)?;
        if !parts.last().is_some_and(|name| download::taken_type(root, name)) || !guard::may_queue(app, root, &path) {
            return None;
        }
        return Some(Place { root: folder, parts, family });
    }
    None
}

/// downloader.ts `cleanRestoredRequest`, for a request of the app or of the list file.
fn job(app: &Path, id: &str, req: &Value, paused: bool) -> Option<Job> {
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::to_string);
    let (url, dest) = (text(req, "url")?, text(req, "dest")?);
    let loopback = ["http://127.0.0.1", "http://localhost", "http://[::1]"].iter().any(|p| url.strip_prefix(p).is_some_and(|r| r.starts_with([':', '/'])));
    let id_ok = !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if !id_ok || !(url.starts_with("https://") || loopback) || url.len() > 4096 || dest.len() > 1024 || dest.contains('\0') {
        return None;
    }
    if !Path::new(&dest).is_absolute() || dest.split(['/', '\\']).any(|p| p == "..") {
        return None;
    }
    let size = req.get("size").and_then(Value::as_f64).filter(|n| *n >= 0.0 && n.fract() == 0.0).map(|n| n as u64);
    let sha256 = text(req, "sha256").filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()));
    let hub = req.get("hub").and_then(|h| Some((text(h, "repo")?, text(h, "path")?)));
    // A request with headers of its own (only the token is sent, and only to Hugging Face) is the app's.
    let own_headers = matches!(req.get("headers"), Some(Value::Obj(h)) if h.iter().any(|(k, _)| !k.eq_ignore_ascii_case("authorization")));
    let place = place(app, &url, &dest).filter(|p| !own_headers && (req.get("headers").is_none() || p.family == Family::HuggingFace));
    Some(Job {
        id: id.to_string(),
        label: text(req, "label"),
        place,
        url,
        dest,
        size,
        sha256,
        hub,
        status: if paused { Status::Paused } else { Status::Queued },
        received: 0,
        total: size,
        speed: 0.0,
        eta: None,
        verified: None,
        error: None,
        busy: None,
        dont_slow: false,
        integrity: None,
        verify_next: false,
        checking: false,
        layout: Vec::new(),
        plan: None,
        repairing: false,
        work: None,
        meter: (Instant::now(), 0),
    })
}

/// The jobs `downloads.json` holds. `Err` when the file is there and cannot be read, so it is never written over.
fn load(app: &Path, file: &Path) -> Result<Vec<Job>, Refusal> {
    let text = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err((503, "the download list cannot be read")),
    };
    let json = Value::parse(&text);
    let Some(Value::Arr(rows)) = json.as_ref().and_then(|j| j.get("jobs")) else { return Ok(Vec::new()) };
    let mut jobs: Vec<Job> = Vec::new();
    for (n, row) in rows.iter().take(MAX_JOBS).enumerate() {
        let status = row.get("status").and_then(Value::as_str);
        let id = row.get("id").and_then(Value::as_str).map_or_else(|| format!("saved-{n}"), str::to_string);
        let Some(job) = row.get("req").and_then(|req| job(app, &id, req, matches!(status, Some("paused" | "cancelled")))) else { continue };
        if !jobs.iter().any(|j| j.dest == job.dest || j.id == job.id) {
            jobs.push(job);
        }
    }
    Ok(jobs)
}

impl State {
    /// Writes the unfinished downloads when they changed (the app's `writeStore`).
    fn save(&mut self) {
        // A finished file being checked or repaired is not an unfinished download.
        let unfinished = |j: &&Job| !j.repairing && (matches!(j.status, Status::Queued | Status::Downloading | Status::Paused | Status::Cancelled) || (j.status == Status::Verifying && !j.checking));
        let rows = self.jobs.iter().filter(unfinished).map(|j| {
            let status = if j.status.running() { Status::Queued } else { j.status };
            Value::Obj(vec![("id".into(), Value::text(&j.id)), ("req".into(), j.request()), ("status".into(), Value::text(status.as_str()))])
        });
        let text = Value::Obj(vec![("version".into(), Value::number(1.0)), ("jobs".into(), Value::Arr(rows.collect()))]).write();
        if text == self.saved || self.lock.is_none() {
            return;
        }
        let tmp = self.file.with_extension("json.kesherd.tmp");
        if fs::write(&tmp, &text).and_then(|()| fs::rename(&tmp, &self.file)).is_ok() {
            self.saved = text;
        }
    }

    fn view(&self) -> Value {
        let mut place = 0;
        let jobs = self.jobs.iter().map(|j| {
            let position = (j.status == Status::Queued).then(|| {
                place += 1;
                place
            });
            j.view(position)
        });
        let share = self.share();
        let fetch = self.jobs.iter().filter(|j| j.place.is_none() && j.status.running()).map(|j| {
            Value::Obj(vec![("id".into(), Value::text(&j.id)), ("limit".into(), Value::number(self.limit_of(j, share).floor()))])
        });
        let out = vec![("version".into(), Value::number(self.version as f64)), ("jobs".into(), Value::Arr(jobs.collect())), ("fetch".into(), Value::Arr(fetch.collect()))];
        Value::Obj(out)
    }

    fn active(&self) -> usize {
        // With the models group's switch on, a check or a Repair by ranges takes no download's place (downloader.ts `pump`).
        self.jobs.iter().filter(|j| (j.work.is_some() && !(self.owned && (j.checking || j.repairing))) || (j.place.is_none() && j.status.running())).count()
    }

    /// Reads the models group's switch again; off, no Repair by ranges is offered.
    fn read_owner(&mut self) {
        self.owned = models_owned(&self.app);
        if !self.owned {
            for job in &mut self.jobs {
                job.plan = None;
            }
        }
    }

    fn share(&self) -> f64 {
        self.active().max(1) as f64
    }

    /// busy.ts `slowedLimit` and downloader.ts `jobLimit`.
    fn limit_of(&self, job: &Job, share: f64) -> f64 {
        let limit = self.settings.limit;
        let total = if job.mode(&self.settings) == Some("slowed") {
            let full = if limit > 0.0 { limit } else if self.peak > 0.0 { self.peak } else { FALLBACK };
            MIN_SLOWED.max((full * self.settings.busy_share).floor())
        } else {
            limit
        };
        total / share
    }

    /// downloader.ts `refreshBusy`.
    fn refresh_busy(&mut self) {
        // A Repair by ranges is not paused for a game (downloader.ts skips `checking` entries).
        for job in self.jobs.iter_mut().filter(|j| !j.repairing) {
            let mode = job.mode(&self.settings);
            match job.status {
                Status::Downloading if mode == Some("paused") => {
                    job.set(Status::Paused);
                    job.busy = Some("paused");
                    job.halt();
                }
                Status::Downloading => job.busy = mode,
                Status::Paused if job.busy == Some("paused") => {
                    if mode != Some("paused") {
                        job.busy = None;
                        job.set(Status::Queued);
                    }
                }
                Status::Queued => job.busy = mode.filter(|m| *m == "paused"),
                _ => job.busy = None,
            }
        }
    }

    fn measure(&mut self, at: usize, received: u64) {
        let slowed = self.jobs[at].mode(&self.settings).is_some();
        let job = &mut self.jobs[at];
        let added = received.saturating_sub(job.received);
        job.received = received;
        job.meter.1 += added;
        let passed = job.meter.0.elapsed().as_secs_f64();
        if passed < 1.0 {
            return;
        }
        // progress.ts `RateMeter`.
        let sample = job.meter.1 as f64 / passed;
        job.speed = if job.speed > 0.0 { job.speed + 0.3 * (sample - job.speed) } else { sample };
        job.eta = job.total.filter(|t| *t > job.received && job.speed > 0.0).map(|t| ((t - job.received) as f64 / job.speed).ceil() as u64);
        job.meter = (Instant::now(), 0);
        if !slowed {
            let all: f64 = self.jobs.iter().filter(|j| j.status == Status::Downloading).map(|j| j.speed).sum();
            self.peak = self.peak.max(all);
        }
    }
}

impl Queue {
    pub(crate) fn new(net: Net) -> Queue {
        Queue { inner: Arc::new(Inner { state: Mutex::new(None), changed: Condvar::new(), threads: AtomicU64::new(0) }), net }
    }

    fn state(&self) -> MutexGuard<'_, Option<State>> {
        self.inner.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Runs `change` on the owned list, then saves it, starts what may start and wakes the followers.
    fn change<T>(&self, change: impl FnOnce(&mut State) -> Result<T, Refusal>) -> Result<T, Refusal> {
        let mut guard = self.state();
        let state = guard.as_mut().ok_or(NOT_OWNER)?;
        let result = change(state)?;
        self.settle(state);
        Ok(result)
    }

    fn settle(&self, state: &mut State) {
        self.pump(state);
        state.save();
        state.version += 1;
        self.inner.changed.notify_all();
    }

    fn pump(&self, state: &mut State) {
        if state.lock.is_none() || state.closing {
            return;
        }
        for at in 0..state.jobs.len() {
            if state.active() >= state.settings.concurrency {
                return;
            }
            let job = &mut state.jobs[at];
            // A thread that is still ending holds the file.
            if job.status != Status::Queued || job.work.is_some() || job.mode(&state.settings) == Some("paused") {
                continue;
            }
            job.set(Status::Downloading);
            job.busy = job.mode(&state.settings);
            if job.place.is_some() {
                let stop = Arc::new(Stop::default());
                job.work = Some(stop.clone());
                job.meter = (Instant::now(), 0);
                let (queue, id) = (self.clone(), job.id.clone());
                self.inner.threads.fetch_add(1, Ordering::SeqCst);
                thread::spawn(move || queue.work(&id, &stop));
            }
        }
    }

    /// Becomes the owner of the app's list (`app` is its data folder, from kesherd's own start, and `data` kesherd's).
    pub(crate) fn take(&self, app: &Path, data: &Path, body: &Value) -> Result<Value, Refusal> {
        let mut guard = self.state();
        if guard.is_none() {
            fs::create_dir_all(data).map_err(|_| (503, "no data folder"))?;
            let lock = File::options().create(true).truncate(false).write(true).open(data.join("downloads.lock")).map_err(|_| (503, "no lock file"))?;
            lock.try_lock().map_err(|_| (409, "another kesherd still holds the download list"))?;
            let file = app.join("downloads.json");
            let jobs = load(app, &file)?;
            let mut settings = Settings::default();
            settings.update(body);
            let term = self.inner.threads.fetch_add(0, Ordering::SeqCst) + 1;
            *guard = Some(State { jobs, settings, lock: Some(lock), file, app: app.to_path_buf(), owned: false, version: 1, followed: Instant::now(), peak: 0.0, closing: false, term, saved: String::new() });
            let queue = self.clone();
            thread::spawn(move || queue.watch_lease(term));
        }
        let state = guard.as_mut().filter(|s| !s.closing).ok_or(NOT_OWNER)?;
        state.settings.update(body);
        state.followed = Instant::now();
        state.read_owner();
        state.refresh_busy();
        self.settle(state);
        Ok(state.view())
    }

    fn watch_lease(&self, term: u64) {
        loop {
            thread::sleep(Duration::from_millis(100).max(self.net.lease / 40).min(Duration::from_secs(1)));
            match self.state().as_ref() {
                Some(state) if state.term == term => {
                    if state.followed.elapsed() < self.net.lease {
                        continue;
                    }
                }
                _ => return,
            }
            self.release();
            return;
        }
    }

    /// Stops every transfer (what arrived stays), saves the list and lets go of it.
    pub(crate) fn release(&self) {
        {
            let mut guard = self.state();
            let Some(state) = guard.as_mut() else { return };
            state.closing = true;
            for job in &mut state.jobs {
                job.halt();
                if job.repairing {
                    stop_repair(job);
                } else if job.status.running() && job.place.is_some() {
                    job.set(if job.checking { Status::Done } else { Status::Queued });
                }
            }
            state.save();
        }
        // The app takes over the files only once no thread of ours holds one.
        let end = Instant::now() + Duration::from_secs(5);
        while Instant::now() < end && self.state().as_ref().is_some_and(|s| s.jobs.iter().any(|j| j.work.is_some())) {
            thread::sleep(Duration::from_millis(20));
        }
        *self.state() = None;
        self.inner.changed.notify_all();
    }

    /// The app's settings and reports, then the list; waits up to `wait` for a change after `since`.
    pub(crate) fn follow(&self, body: &Value) -> Result<Value, Refusal> {
        let since = body.get("since").and_then(Value::as_f64).map(|n| n as u64);
        let wait = body.get("wait").and_then(Value::as_f64).map_or(0.0, |n| n.clamp(0.0, 5.0));
        let reported = matches!(body.get("reports"), Some(Value::Arr(r)) if !r.is_empty());
        {
            let mut guard = self.state();
            let state = guard.as_mut().filter(|s| !s.closing).ok_or(NOT_OWNER)?;
            state.followed = Instant::now();
            state.read_owner();
            let before = state.settings.concurrency;
            if let Some(settings) = body.get("settings") {
                let busy = (state.settings.chat, state.settings.playing, state.settings.slow_when_busy);
                state.settings.update(settings);
                if busy != (state.settings.chat, state.settings.playing, state.settings.slow_when_busy) {
                    state.refresh_busy();
                    self.settle(state);
                }
            }
            if let Some(Value::Arr(reports)) = body.get("reports") {
                for report in reports {
                    apply_report(state, report);
                }
            }
            if reported || before != state.settings.concurrency {
                self.settle(state);
            }
        }
        let end = Instant::now() + Duration::from_secs_f64(wait);
        let mut guard = self.state();
        loop {
            let state = guard.as_mut().ok_or(NOT_OWNER)?;
            let left = end.saturating_duration_since(Instant::now());
            if since != Some(state.version) || left.is_zero() {
                state.followed = Instant::now();
                return Ok(state.view());
            }
            guard = self.inner.changed.wait_timeout(guard, left).map_or_else(|e| e.into_inner().0, |r| r.0);
        }
    }

    /// Adds a download (the app's `enqueue`); the app names its id.
    pub(crate) fn add(&self, body: &Value) -> Result<Value, Refusal> {
        let paused = matches!(body.get("paused"), Some(Value::Bool(true)));
        self.change(|state| {
            if state.closing {
                return Err(NOT_OWNER);
            }
            let id = body.get("id").and_then(Value::as_str).unwrap_or_default();
            let job = body.get("req").and_then(|req| job(&state.app, id, req, paused)).ok_or((400, "not a download"))?;
            if state.jobs.iter().any(|j| j.id == job.id) {
                return Err((400, "that id is in the list"));
            }
            if state.jobs.len() >= MAX_JOBS {
                return Err((429, "the download list is full"));
            }
            state.jobs.push(job);
            Ok(())
        })?;
        Ok(Value::Obj(Vec::new()))
    }

    /// Pause, resume, cancel, restart, move, dismiss and check.
    pub(crate) fn act(&self, body: &Value) -> Result<Value, Refusal> {
        let act = body.get("act").and_then(Value::as_str).unwrap_or_default();
        let id = body.get("id").and_then(Value::as_str).unwrap_or_default();
        self.change(|state| {
            if state.closing {
                return Err(NOT_OWNER);
            }
            if act == "pauseAll" || act == "resumeAll" {
                for job in &mut state.jobs {
                    if act == "pauseAll" && job.repairing {
                        stop_repair(job);
                    } else if act == "pauseAll" && matches!(job.status, Status::Queued | Status::Downloading) {
                        pause(job);
                    } else if act == "resumeAll" && job.status == Status::Paused {
                        requeue(job);
                    }
                }
                return Ok(());
            }
            let at = state.jobs.iter().position(|j| j.id == id).ok_or((404, "no such download"))?;
            let job = &mut state.jobs[at];
            match act {
                // The finished file stays as it is, still bad.
                "cancel" | "pause" if job.repairing => stop_repair(job),
                // Cancel of a check stops the check only.
                "cancel" if job.checking => {
                    job.halt();
                    job.set(Status::Done);
                }
                "cancel" if !matches!(job.status, Status::Done | Status::Failed | Status::Cancelled) => {
                    job.set(Status::Cancelled);
                    job.halt();
                }
                "pause" if matches!(job.status, Status::Queued | Status::Downloading) => pause(job),
                "retry" if job.status.stopped() => requeue(job),
                "restart" if job.status.stopped() => {
                    // The app's own jobs have their `.part` removed by the app.
                    if let Some(part) = job.place.as_ref().and_then(part_of) {
                        if job.work.is_some() {
                            return Err((409, "it is still stopping"));
                        }
                        fetch::remove_parts(&part);
                    }
                    job.received = 0;
                    requeue(job);
                }
                "dontSlow" => {
                    job.dont_slow = matches!(body.get("on"), Some(Value::Bool(true)));
                    state.refresh_busy();
                }
                "dismiss" if !matches!(job.status, Status::Downloading | Status::Verifying | Status::Queued) => {
                    state.jobs.remove(at);
                }
                "move" => {
                    let to = body.get("to");
                    move_in_line(&mut state.jobs, at, to.and_then(Value::as_str), to.and_then(Value::as_f64))?;
                }
                "fail" if job.status == Status::Downloading && !job.repairing => {
                    job.error = body.get("message").and_then(Value::as_str).map(|m| m.chars().take(500).collect());
                    job.set(Status::Failed);
                    job.halt();
                }
                "verify" if job.status == Status::Done && job.work.is_none() => {
                    let hash = body.get("sha256").and_then(Value::as_str).filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()));
                    job.sha256 = job.sha256.take().or(hash.map(str::to_string));
                    if job.sha256.is_none() {
                        return Err((409, "no hash"));
                    }
                    job.set(Status::Verifying);
                    job.checking = true;
                    job.integrity = None;
                    job.plan = None;
                    job.verified = Some(0);
                    if job.place.is_some() {
                        let stop = Arc::new(Stop::default());
                        job.work = Some(stop.clone());
                        let (queue, id) = (self.clone(), job.id.clone());
                        thread::spawn(move || queue.check(&id, &stop));
                    }
                }
                // The user pressed Repair on a file that differs: only its holes when the check found some, else the whole.
                "repair" if job.status == Status::Done && job.integrity == Some("bad") && job.work.is_none() && job.place.is_some() && job.plan.is_some() => {
                    job.received = job.total.unwrap_or(0).saturating_sub(job.plan.as_deref().map_or(0, verify::length));
                    job.integrity = None;
                    job.repairing = true;
                    job.set(Status::Downloading);
                    job.meter = (Instant::now(), 0);
                    let stop = Arc::new(Stop::default());
                    job.work = Some(stop.clone());
                    let (queue, id) = (self.clone(), job.id.clone());
                    thread::spawn(move || queue.mend(&id, &stop));
                }
                "repair" if job.status == Status::Done && job.integrity == Some("bad") && job.work.is_none() => {
                    if let Some(place) = &job.place {
                        let dest = inside(place).ok_or((409, "the folder is not there"))?;
                        fs::remove_file(&dest).or_else(|e| if e.kind() == ErrorKind::NotFound { Ok(()) } else { Err((503, "the file could not be removed")) })?;
                        fetch::remove_parts(&with_part(&dest));
                    }
                    job.integrity = None;
                    job.plan = None;
                    job.layout.clear();
                    job.verify_next = true;
                    job.received = 0;
                    requeue(job);
                }
                "cancel" | "pause" | "retry" | "restart" | "dismiss" | "fail" | "verify" | "repair" => return Err((409, "not in a state for that")),
                _ => return Err((400, "no such action")),
            }
            Ok(())
        })?;
        Ok(Value::Obj(Vec::new()))
    }

    /// The thread of a job kesherd fetches.
    fn work(&self, id: &str, stop: &Arc<Stop>) {
        let result = self.fetch(id, stop);
        let _ = self.change(|state| {
            let Some(job) = state.jobs.iter_mut().find(|j| j.id == id && j.work.as_ref().is_some_and(|w| Arc::ptr_eq(w, stop))) else { return Ok(()) };
            job.work = None;
            // Stopped on purpose: the state says what it is now.
            if stop.stopped() && result.is_err() {
                return Ok(());
            }
            match result {
                Ok(Fetched::Whole(size, checked, layout)) => {
                    job.layout = layout;
                    job.plan = None;
                    job.received = size;
                    job.total = Some(size);
                    job.integrity = checked.then_some("ok");
                    job.verify_next = false;
                    job.busy = None;
                    job.set(Status::Done);
                }
                // The app does it its way; it keeps its place.
                Ok(Fetched::LeftToApp) => {
                    job.place = None;
                    job.set(Status::Queued);
                }
                Err(error) => {
                    job.error = Some(error);
                    job.busy = None;
                    job.set(Status::Failed);
                }
            }
            Ok(())
        });
    }

    /// The checked destination, then the transfer, the hash and the rename. An existing file is never replaced.
    fn fetch(&self, id: &str, stop: &Arc<Stop>) -> Result<Fetched, String> {
        let (app, place, url, size, sha256, verify, parts, token, owned) = {
            let guard = self.state();
            let state = guard.as_ref().ok_or("Stopped.")?;
            let job = state.jobs.iter().find(|j| j.id == id).ok_or("Stopped.")?;
            let place = job.place.clone().ok_or("Stopped.")?;
            let verify = job.verify_next || state.settings.verify_big;
            (state.app.clone(), place, job.url.clone(), job.size, job.sha256.clone(), verify, state.settings.parts, state.settings.token.clone().filter(|_| job.hub.is_some()), state.owned)
        };
        let (name, folders) = place.parts.split_last().ok_or("no file name")?;
        let Some(dir) = download::folder_inside(&place.root, folders) else { return Ok(Fetched::LeftToApp) };
        // Checked again now that the folders are there: a link made since the job was added leads nowhere else.
        let root = ["models", "comfy-models", "heavy-models"].into_iter().find(|r| download::root_folder(&app, r).as_ref() == Some(&place.root));
        let dest = dir.join(name);
        let part = with_part(&dest);
        let link = |p: &Path| fs::symlink_metadata(p).is_ok_and(|m| !m.is_file());
        if !root.is_some_and(|r| guard::may_queue(&app, r, &place.parts.join("/"))) || fs::symlink_metadata(&dest).is_ok() || link(&part) || link(&fetch::parts_file(&part)) {
            return Ok(Fetched::LeftToApp);
        }
        let _claim = Claim::take(&dest).ok_or("this file is already being downloaded")?;
        let target = Target { https: self.net.https, url: &url, family: place.family, token: token.as_deref(), part: &part, size, parts, single_after_misfit: owned, parts_min: self.net.parts_min, backoff: self.net.backoff };
        let watch = Reporting { queue: self, id, stop };
        fetch::transfer(&target, stop, &watch)?;
        let length = fs::metadata(&part).map_err(|e| e.to_string())?.len();
        let mut checked = false;
        if let Some(want) = sha256.filter(|_| length <= GIB || verify) {
            let _ = self.change(|state| {
                if let Some(job) = state.jobs.iter_mut().find(|j| j.id == id && j.status == Status::Downloading) {
                    job.set(Status::Verifying);
                    job.verified = Some(0);
                }
                Ok(())
            });
            let got = fetch::hash_file(&part, stop, &mut |done| self.hashed(id, done))?.ok_or("Stopped.")?;
            if !got.eq_ignore_ascii_case(&want) {
                fetch::remove_parts(&part);
                return Err(format!("SHA-256 mismatch: expected {want}, got {got}"));
            }
            checked = true;
        }
        if stop.stopped() {
            return Err("Stopped.".into());
        }
        if fs::symlink_metadata(&dest).is_ok() {
            return Err("a file appeared at the destination; it is not replaced".into());
        }
        let layout = fetch::layout(&part);
        fs::rename(&part, &dest).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(fetch::parts_file(&part));
        Ok(Fetched::Whole(length, checked, layout))
    }

    fn hashed(&self, id: &str, done: u64) {
        let mut guard = self.state();
        let Some(state) = guard.as_mut() else { return };
        let Some(job) = state.jobs.iter_mut().find(|j| j.id == id) else { return };
        let step = done / (256 << 20) != job.verified.unwrap_or(0) / (256 << 20);
        job.verified = Some(done);
        if step {
            state.version += 1;
            self.inner.changed.notify_all();
        }
    }

    /// The check of a finished file kesherd fetched: `ok`, or `bad` with the plan for Repair.
    fn check(&self, id: &str, stop: &Arc<Stop>) {
        let wanted = self.state().as_ref().and_then(|s| s.jobs.iter().find(|j| j.id == id)).and_then(|j| Some((inside(j.place.as_ref()?)?, j.sha256.clone()?)));
        let result = wanted.ok_or_else(|| "the file is not there".to_string()).and_then(|(dest, want)| {
            let scan = verify::scan(&dest, self.net.scan_block, stop, &mut |done| self.hashed(id, done))?;
            Ok(scan.map(|scan| (scan.sha256.eq_ignore_ascii_case(&want), scan)))
        });
        let _ = self.change(|state| {
            let state_owned = state.owned;
            let Some(job) = state.jobs.iter_mut().find(|j| j.id == id && j.work.as_ref().is_some_and(|w| Arc::ptr_eq(w, stop))) else { return Ok(()) };
            job.work = None;
            if stop.stopped() {
                return Ok(());
            }
            match result {
                Ok(Some((same, scan))) => {
                    job.integrity = Some(if same { "ok" } else { "bad" });
                    // A file of the wrong length has no holes to find.
                    job.plan = verify::plan(&scan, &job.layout, self.net.scan_block).filter(|_| state_owned && !same && job.total.is_none_or(|t| t == scan.size));
                    job.set(Status::Done);
                }
                Ok(None) => job.set(Status::Done),
                Err(error) => {
                    job.error = Some(error);
                    job.set(Status::Failed);
                }
            }
            Ok(())
        });
    }

    /// The thread of a Repair by ranges.
    fn mend(&self, id: &str, stop: &Arc<Stop>) {
        let result = self.patch(id, stop);
        let _ = self.change(|state| {
            let Some(job) = state.jobs.iter_mut().find(|j| j.id == id && j.work.as_ref().is_some_and(|w| Arc::ptr_eq(w, stop))) else { return Ok(()) };
            job.work = None;
            // Stopped on purpose: `stop_repair` said what it is now.
            if stop.stopped() {
                return Ok(());
            }
            job.repairing = false;
            match result {
                Ok(same) => {
                    // Ranges that did not fix it, or were refused: the next Repair fetches the whole file.
                    job.plan = None;
                    job.integrity = Some(if same { "ok" } else { "bad" });
                    if same {
                        job.received = job.total.unwrap_or(job.received);
                    }
                    job.set(Status::Done);
                }
                Err(error) => {
                    job.error = Some(error);
                    job.set(Status::Failed);
                }
            }
            Ok(())
        });
    }

    /// Fetches the planned ranges into the finished file and checks it again: whether it is the right file now.
    fn patch(&self, id: &str, stop: &Arc<Stop>) -> Result<bool, String> {
        let (app, place, url, total, ranges, want, token) = {
            let guard = self.state();
            let state = guard.as_ref().ok_or("Stopped.")?;
            let job = state.jobs.iter().find(|j| j.id == id).ok_or("Stopped.")?;
            let place = job.place.clone().ok_or("Stopped.")?;
            let token = state.settings.token.clone().filter(|_| job.hub.is_some());
            (state.app.clone(), place, job.url.clone(), job.total, job.plan.clone().ok_or("Stopped.")?, job.sha256.clone().ok_or("no hash")?, token)
        };
        let dest = inside(&place).ok_or("the folder is not there")?;
        let root = ["models", "comfy-models", "heavy-models"].into_iter().find(|r| download::root_folder(&app, r).as_ref() == Some(&place.root));
        // Written into, so it must still be a plain file of the checked size where kesherd may write.
        let same_file = fs::symlink_metadata(&dest).is_ok_and(|m| m.is_file() && total == Some(m.len()));
        if !same_file || !root.is_some_and(|r| guard::may_queue(&app, r, &place.parts.join("/"))) {
            return Ok(false);
        }
        let _claim = Claim::take(&dest).ok_or("this file is already being downloaded")?;
        let target = Target { https: self.net.https, url: &url, family: place.family, token: token.as_deref(), part: &dest, size: total, parts: ranges.len(), single_after_misfit: true, parts_min: self.net.parts_min, backoff: self.net.backoff };
        match fetch::ranges(&target, stop, &Reporting { queue: self, id, stop }, &ranges) {
            Err(e) if e == fetch::REFUSED => return Ok(false),
            result => result?,
        }
        let _ = self.change(|state| {
            if let Some(job) = state.jobs.iter_mut().find(|j| j.id == id && j.work.as_ref().is_some_and(|w| Arc::ptr_eq(w, stop))) {
                job.set(Status::Verifying);
                job.checking = true;
                job.verified = Some(0);
            }
            Ok(())
        });
        let got = fetch::hash_file(&dest, stop, &mut |done| self.hashed(id, done))?.ok_or("Stopped.")?;
        Ok(got.eq_ignore_ascii_case(&want))
    }
}

enum Fetched {
    /// The size, whether its hash was checked, and the parts it came in.
    Whole(u64, bool, Vec<verify::Range>),
    LeftToApp,
}

/// Whether `config.json` gives the models group to kesherd (`kesherd.owners.models`, under `kesherd.enabled`). Absent
/// or unreadable: no.
fn models_owned(app: &Path) -> bool {
    let config = fs::read_to_string(app.join("config.json")).ok().and_then(|t| Value::parse(&t));
    config.as_ref().and_then(|c| c.get("kesherd")).is_some_and(|k| {
        matches!(k.get("enabled"), Some(Value::Bool(true))) && k.get("owners").and_then(|o| o.get("models")).and_then(Value::as_str) == Some("kesherd")
    })
}

/// `<dest>.part`.
fn with_part(dest: &Path) -> PathBuf {
    let mut name = dest.as_os_str().to_os_string();
    name.push(".part");
    PathBuf::from(name)
}

/// The destination of a job kesherd fetches, when its folder is there and still inside the root.
fn inside(place: &Place) -> Option<PathBuf> {
    let (name, folders) = place.parts.split_last()?;
    let root = fs::canonicalize(&place.root).ok()?;
    let dir = fs::canonicalize(folders.iter().fold(root.clone(), |d, f| d.join(f))).ok().filter(|d| d.starts_with(&root))?;
    Some(dir.join(name))
}

fn part_of(place: &Place) -> Option<PathBuf> {
    inside(place).map(|dest| with_part(&dest))
}

fn pause(job: &mut Job) {
    // The user's own pause: a game ending must not start it again.
    job.busy = None;
    job.set(Status::Paused);
    job.halt();
}

/// A Repair by ranges that is stopped: the finished file is still bad, and Repair can run again.
fn stop_repair(job: &mut Job) {
    job.halt();
    job.repairing = false;
    job.integrity = Some("bad");
    job.set(Status::Done);
}

fn requeue(job: &mut Job) {
    job.error = None;
    job.set(Status::Queued);
}

/// downloader.ts `move`: only the queued jobs swap places among the slots they hold.
fn move_in_line(jobs: &mut [Job], at: usize, word: Option<&str>, place: Option<f64>) -> Result<(), Refusal> {
    let slots: Vec<usize> = (0..jobs.len()).filter(|&i| jobs[i].status == Status::Queued).collect();
    let from = slots.iter().position(|&i| i == at).ok_or((404, "not waiting"))? as i64;
    let target = match (word, place) {
        (Some("top"), _) => 0,
        (Some("up"), _) => from - 1,
        (Some("down"), _) => from + 1,
        (None, Some(n)) if n.fract() == 0.0 => n as i64,
        _ => return Err((400, "no such place")),
    };
    let target = target.clamp(0, slots.len() as i64 - 1);
    let step = if target > from { 1 } else { -1 };
    let mut now = from;
    while now != target {
        jobs.swap(slots[now as usize], slots[(now + step) as usize]);
        now += step;
    }
    Ok(())
}

/// What the app says of a download it fetches.
fn apply_report(state: &mut State, report: &Value) {
    let Some(id) = report.get("id").and_then(Value::as_str) else { return };
    let Some(at) = state.jobs.iter().position(|j| j.id == id && j.place.is_none()) else { return };
    let number = |key: &str| report.get(key).and_then(Value::as_f64).filter(|n| *n >= 0.0).map(|n| n as u64);
    let job = &mut state.jobs[at];
    // A report that crossed a pause or a cancel says nothing.
    if !job.status.running() {
        return;
    }
    job.total = number("total").or(job.total);
    job.received = number("received").unwrap_or(job.received);
    job.speed = number("speed").map_or(job.speed, |n| n as f64);
    job.eta = number("etaSeconds");
    job.verified = number("verified");
    job.integrity = match report.get("integrity").and_then(Value::as_str) {
        Some("ok") => Some("ok"),
        Some("bad") => Some("bad"),
        _ => job.integrity,
    };
    match report.get("status").and_then(Value::as_str).and_then(Status::parse) {
        Some(Status::Done) => job.set(Status::Done),
        Some(Status::Verifying) => job.status = Status::Verifying,
        Some(Status::Downloading) => job.status = Status::Downloading,
        Some(Status::Failed) => {
            job.error = report.get("error").and_then(Value::as_str).map(|m| m.chars().take(500).collect());
            job.set(Status::Failed);
        }
        _ => {}
    }
    if state.jobs[at].status == Status::Done {
        state.jobs[at].busy = None;
    }
}

/// What a running transfer tells the list.
struct Reporting<'a> {
    queue: &'a Queue,
    id: &'a str,
    stop: &'a Arc<Stop>,
}

impl Reporting<'_> {
    fn job<T>(&self, then: impl FnOnce(&mut State, usize) -> T) -> Option<T> {
        let mut guard = self.queue.state();
        let state = guard.as_mut()?;
        let at = state.jobs.iter().position(|j| j.id == self.id && j.work.as_ref().is_some_and(|w| Arc::ptr_eq(w, self.stop)))?;
        Some(then(state, at))
    }
}

impl Watch for Reporting<'_> {
    fn limit(&self) -> u64 {
        self.job(|state, at| state.limit_of(&state.jobs[at], state.share()) as u64).unwrap_or(0)
    }

    fn count(&self, n: u64) {
        self.job(|state, at| {
            let before = state.jobs[at].meter.0;
            let received = state.jobs[at].received + n;
            state.measure(at, received);
            if state.jobs[at].meter.0 != before {
                state.version += 1;
                self.queue.inner.changed.notify_all();
            }
        });
    }

    fn at(&self, received: u64, total: Option<u64>) {
        self.job(|state, at| {
            state.jobs[at].received = received;
            state.jobs[at].total = total.or(state.jobs[at].total);
        });
    }
}
