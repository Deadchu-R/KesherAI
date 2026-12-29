//! One download's transfer for [`super`]: the app's own rules (packages/downloads: resume from `<dest>.part`, range
//! parts saved in `<dest>.part.json`, one speed limit for all parts), over [`Https`]. The files are the TypeScript's, so
//! either side can go on from what the other left.

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{Shutdown, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use crate::hash::Sha256;
use crate::net::url::Url;
use crate::download::{redirect, Family};
use crate::json::Value;
use crate::net::https::{without_end, Https};

/// parallel.ts `PARALLEL_MIN_BYTES`.
pub const PARALLEL_MIN_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const PART_TRIES: u32 = 5;
/// How long a connection may stay silent.
const IDLE: Duration = Duration::from_secs(60);

/// What the transfer asks of the queue while it runs.
pub(crate) trait Watch: Sync {
    /// Bytes per second this job may take (0: no limit).
    fn limit(&self) -> u64;
    /// Bytes just written.
    fn count(&self, n: u64);
    /// Where the file stands: bytes on disk and, when known, the whole size.
    fn at(&self, received: u64, total: Option<u64>);
}

/// Stops a transfer from another thread: the flag, and the sockets that are cut so a waiting read ends.
#[derive(Default)]
pub(crate) struct Stop {
    stopped: AtomicBool,
    sockets: Mutex<Vec<TcpStream>>,
}

impl Stop {
    pub(crate) fn stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    pub(crate) fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Ok(sockets) = self.sockets.lock() {
            for socket in sockets.iter() {
                let _ = socket.shutdown(Shutdown::Both);
            }
        }
    }

    fn watch(&self, socket: &TcpStream) {
        if let (Ok(copy), Ok(mut sockets)) = (socket.try_clone(), self.sockets.lock()) {
            sockets.push(copy);
        }
    }

    /// Waits, ending early when stopped.
    fn sleep(&self, time: Duration) {
        let end = Instant::now() + time;
        while !self.stopped() && Instant::now() < end {
            thread::sleep(Duration::from_millis(20).min(end - Instant::now().min(end)));
        }
    }
}

/// One transfer's request.
pub(crate) struct Target<'a> {
    pub https: &'a Https,
    pub url: &'a str,
    pub family: Family,
    /// Sent only to `huggingface.co` itself, never on to another host.
    pub token: Option<&'a str>,
    /// `<dest>.part`.
    pub part: &'a Path,
    pub size: Option<u64>,
    /// Parts for a big file (1: one stream).
    pub parts: usize,
    /// Saved parts that no longer fit start over in one stream (the models group's switch); else in parts again.
    pub single_after_misfit: bool,
    pub parts_min: u64,
    /// The first wait before a try again; it doubles.
    pub backoff: Duration,
}

/// `<part>.json`.
pub(crate) fn parts_file(part: &Path) -> PathBuf {
    let mut name = part.as_os_str().to_os_string();
    name.push(".json");
    PathBuf::from(name)
}

/// Deletes the `.part` file, its saved parts and a half written save.
pub(crate) fn remove_parts(part: &Path) {
    let file = parts_file(part);
    let _ = fs::remove_file(part);
    let _ = fs::remove_file(file.with_extension("json.tmp"));
    let _ = fs::remove_file(file);
}

/// An open answer after its redirects, with the body unread.
type Answer = crate::net::https::Open;

/// `GET` with an optional range, following redirects that stay with the address's family. A briefly unwell server
/// (502, 503, 504) or a failed connection is tried again, as `fetchRetrying` does.
fn get(t: &Target, stop: &Stop, range: Option<&str>) -> Result<Answer, String> {
    for attempt in 1.. {
        let result = get_once(t, stop, range);
        let unwell = match &result {
            Ok((_, response)) => matches!(response.status, 502..=504),
            Err(e) => e.starts_with("network error"),
        };
        if !unwell || attempt >= 4 || stop.stopped() {
            return result;
        }
        stop.sleep(t.backoff * 2u32.pow(attempt));
    }
    unreachable!("the loop returns")
}

fn get_once(t: &Target, stop: &Stop, range: Option<&str>) -> Result<Answer, String> {
    let mut url = t.url.to_string();
    for _ in 0..=MAX_REDIRECTS {
        if stop.stopped() {
            return Err("Stopped.".into());
        }
        let at = Url::parse(&url).filter(|u| u.protocol == "https:").ok_or("not an https address")?;
        let token = t.token.filter(|_| at.host == "huggingface.co").map(|k| format!("Bearer {k}"));
        let mut headers = vec![("User-Agent", "KesherAI")];
        if let Some(token) = &token {
            headers.push(("Authorization", token.as_str()));
        }
        if let Some(range) = range {
            headers.push(("Range", range));
        }
        let mut answer = t
            .https
            .open("GET", &at, &headers, &[], Instant::now() + IDLE, Some(IDLE), &mut |s| stop.watch(s))
            .map_err(|e| format!("network error: {e}"))?;
        let response = &answer.1;
        if !matches!(response.status, 301 | 302 | 303 | 307 | 308) {
            without_end(&mut answer);
            return Ok(answer);
        }
        url = response.header("location").and_then(|to| redirect(&url, to, t.family)).ok_or("redirected to a server that is not on the list")?;
    }
    Err("too many redirects".into())
}

/// A file error in words the app sorts: a full disk reads `ENOSPC` on every system.
fn disk(error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::StorageFull { format!("ENOSPC: {error}") } else { error.to_string() }
}

fn status_error(status: u16) -> String {
    format!("HTTP {status}")
}

/// `bytes 5-9/10` as (5, Some(10)).
fn content_range(value: Option<&str>) -> Option<(u64, Option<u64>)> {
    let (span, total) = value?.strip_prefix("bytes ")?.split_once('/')?;
    Some((span.split_once('-')?.0.trim().parse().ok()?, total.trim().parse().ok()))
}

/// The speed limit shared by one job's streams (parallel.ts `Pacer`).
struct Pacer {
    since: Instant,
    bytes: u64,
}

impl Pacer {
    fn delay(&mut self, n: u64, limit: u64) -> Duration {
        if limit == 0 {
            return Duration::ZERO;
        }
        self.bytes += n;
        let passed = self.since.elapsed().as_secs_f64();
        let ahead = self.bytes as f64 / limit as f64 - passed;
        // A new window every 10 s, so a long pause is not paid back later.
        if passed > 10.0 {
            self.since = Instant::now();
            self.bytes = 0;
        }
        if ahead > 0.005 { Duration::from_secs_f64(ahead.min(5.0)) } else { Duration::ZERO }
    }
}

/// Fetches the whole file into `t.part`. `Ok` only when it is all there; after [`Stop`] it is an `Err` and what arrived
/// stays.
pub(crate) fn transfer(t: &Target, stop: &Stop, watch: &dyn Watch) -> Result<(), String> {
    let pacer = Mutex::new(Pacer { since: Instant::now(), bytes: 0 });
    match in_parts(t, stop, watch, &pacer)? {
        true => Ok(()),
        false => one_stream(t, stop, watch, &pacer),
    }
}

fn one_stream(t: &Target, stop: &Stop, watch: &dyn Watch, pacer: &Mutex<Pacer>) -> Result<(), String> {
    let existing = fs::metadata(t.part).map_or(0, |m| m.len());
    let range = (existing > 0).then(|| format!("bytes={existing}-"));
    let (mut wire, response) = get(t, stop, range.as_deref())?;
    if !matches!(response.status, 200 | 206) {
        return Err(status_error(response.status));
    }
    if response.header("content-encoding").is_some_and(|v| !v.eq_ignore_ascii_case("identity")) {
        return Err("a compressed answer".into());
    }
    // 206 at our own end: the file goes on; anything else starts from zero.
    let resumed = response.status == 206 && existing > 0;
    if response.status == 206 && content_range(response.header("content-range")).is_none_or(|(from, _)| from != existing) {
        return Err("the server answered another range".into());
    }
    let start = if resumed { existing } else { 0 };
    let length = response.header("content-length").and_then(|l| l.parse::<u64>().ok());
    let total = length.map(|l| start + l);
    watch.at(start, total);
    let mut options = File::options();
    options.create(true);
    if resumed { options.append(true) } else { options.write(true).truncate(true) };
    let mut file = options.open(t.part).map_err(disk)?;
    let mut written = start;
    wire.body(&response, &mut |piece| {
        if stop.stopped() {
            return Err("Stopped.".into());
        }
        file.write_all(piece).map_err(disk)?;
        written += piece.len() as u64;
        watch.count(piece.len() as u64);
        let wait = pacer.lock().map_or(Duration::ZERO, |mut p| p.delay(piece.len() as u64, watch.limit()));
        stop.sleep(wait);
        Ok(())
    })
    .map_err(|e| if stop.stopped() { "Stopped.".into() } else { format!("network error: {e}") })?;
    if total.is_some_and(|t| t != written) {
        return Err("network error: the connection closed early".into());
    }
    file.sync_all().map_err(disk)
}

/// One part: bytes `start` to `end`, both included, `done` of them on disk.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Part {
    pub start: u64,
    pub end: u64,
    pub done: u64,
}

/// The saved parts, when they tile a file of `size` bytes and the preallocated file is at that size (parallel.ts
/// `validParts`).
fn load_parts(part: &Path, size: Option<u64>) -> Option<Vec<Part>> {
    let json = Value::parse(&fs::read_to_string(parts_file(part)).ok()?)?;
    let length = fs::metadata(part).ok()?.len();
    let number = |v: &Value, key: &str| v.get(key).and_then(Value::as_f64).filter(|n| *n >= 0.0 && n.fract() == 0.0).map(|n| n as u64);
    let whole = number(&json, "size")?;
    let Some(Value::Arr(items)) = json.get("parts") else { return None };
    if whole != length || size.is_some_and(|s| s != whole) || items.is_empty() || items.len() > 16 {
        return None;
    }
    let mut next = 0;
    let mut parts = Vec::new();
    for item in items {
        let p = Part { start: number(item, "start")?, end: number(item, "end")?, done: number(item, "done")? };
        if p.start != next || p.end < p.start || p.done > p.end - p.start + 1 {
            return None;
        }
        next = p.end + 1;
        parts.push(p);
    }
    (next == whole).then_some(parts)
}

fn save_parts(part: &Path, parts: &[Part]) -> std::io::Result<()> {
    let size = parts.last().map_or(0, |p| p.end + 1);
    let items = parts.iter().map(|p| {
        Value::Obj(vec![("start".into(), Value::number(p.start as f64)), ("end".into(), Value::number(p.end as f64)), ("done".into(), Value::number(p.done as f64))])
    });
    let json = Value::Obj(vec![("size".into(), Value::number(size as f64)), ("parts".into(), Value::Arr(items.collect()))]);
    let file = parts_file(part);
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, json.write())?;
    fs::rename(&tmp, &file)
}

fn plan_parts(size: u64, n: usize) -> Vec<Part> {
    let count = (n as u64).clamp(1, size.max(1));
    let base = size / count;
    (0..count).map(|i| Part { start: i * base, end: if i == count - 1 { size - 1 } else { (i + 1) * base - 1 }, done: 0 }).collect()
}

/// The size, when the server sends ranges.
fn probe(t: &Target, stop: &Stop) -> Option<u64> {
    let (_, response) = get(t, stop, Some("bytes=0-0")).ok()?;
    (response.status == 206).then(|| content_range(response.header("content-range")))??.1
}

/// The server answered a range with the whole file.
pub(crate) const REFUSED: &str = "ranges refused";

/// A big file in parts: `Ok(true)` when it is all there, `Ok(false)` when it is to be taken in one stream.
fn in_parts(t: &Target, stop: &Stop, watch: &dyn Watch, pacer: &Mutex<Pacer>) -> Result<bool, String> {
    let existing = fs::metadata(t.part).map_or(0, |m| m.len());
    let parts = if fs::symlink_metadata(parts_file(t.part)).is_ok() {
        // Saved parts win over the setting: the file on disk is already laid out in them.
        match load_parts(t.part, t.size) {
            Some(parts) => parts,
            None => {
                remove_parts(t.part);
                if fs::symlink_metadata(parts_file(t.part)).is_ok() {
                    return Err("the saved parts cannot be removed".into());
                }
                if !t.single_after_misfit {
                    return in_parts(t, stop, watch, pacer);
                }
                // downloader.ts: they start over in one stream.
                watch.at(0, t.size);
                return Ok(false);
            }
        }
    } else {
        if t.parts < 2 || existing > 0 || t.size.is_some_and(|s| s < t.parts_min) {
            return Ok(false);
        }
        let Some(total) = probe(t, stop).filter(|n| *n >= t.parts_min) else { return Ok(false) };
        let parts = plan_parts(total, t.parts.min(8));
        // The saved parts first, then the file: a crash between leaves no full size empty file that looks finished.
        save_parts(t.part, &parts).map_err(disk)?;
        File::create(t.part).and_then(|f| f.set_len(total)).map_err(disk)?;
        parts
    };
    let total: u64 = parts.last().map_or(0, |p| p.end + 1);
    watch.at(parts.iter().map(|p| p.done).sum(), Some(total));
    match run_parts(t, stop, watch, pacer, &parts, true) {
        Err(error) if error == REFUSED => {
            remove_parts(t.part);
            watch.at(0, Some(total));
            Ok(false)
        }
        result => result.map(|()| true),
    }
}

/// Fetches the unfinished parts at once, each into its own place in `t.part`, which is already at its full length.
/// `save` keeps their progress beside it. [`REFUSED`] when the server does not send ranges.
fn run_parts(t: &Target, stop: &Stop, watch: &dyn Watch, pacer: &Mutex<Pacer>, parts: &[Part], save: bool) -> Result<(), String> {
    let done: Vec<AtomicU64> = parts.iter().map(|p| AtomicU64::new(p.done)).collect();
    let now = || parts.iter().zip(&done).map(|(p, d)| Part { done: d.load(Ordering::SeqCst), ..*p }).collect::<Vec<_>>();
    let keep = || {
        if save {
            let _ = save_parts(t.part, &now());
        }
    };
    // One part that fails for good stops the others.
    let failed: Mutex<Option<String>> = Mutex::new(None);
    let gave_up = || failed.lock().is_ok_and(|f| f.is_some());
    thread::scope(|scope| {
        let running: Vec<_> = parts
            .iter()
            .zip(&done)
            .map(|(p, done)| {
                let (failed, gave_up) = (&failed, &gave_up);
                scope.spawn(move || {
                    if let Err(error) = one_part(t, stop, watch, pacer, *p, done, gave_up) {
                        if let Ok(mut first) = failed.lock() {
                            first.get_or_insert(error);
                        }
                    }
                })
            })
            .collect();
        let mut saved = Instant::now();
        while !running.iter().all(|r| r.is_finished()) {
            thread::sleep(Duration::from_millis(50));
            if saved.elapsed() >= Duration::from_secs(1) {
                keep();
                saved = Instant::now();
            }
        }
    });
    keep();
    if stop.stopped() {
        return Err("Stopped.".into());
    }
    match failed.into_inner().ok().flatten() {
        Some(error) => Err(error),
        None if now().iter().all(|p| p.done == p.end - p.start + 1) => Ok(()),
        None => Err("network error: a part did not finish".into()),
    }
}

/// The ranges a finished file's saved parts were fetched in; empty when it came in one stream.
pub(crate) fn layout(part: &Path) -> Vec<(u64, u64)> {
    load_parts(part, None).unwrap_or_default().iter().map(|p| (p.start, p.end)).collect()
}

/// Repair by ranges: fetches `ranges` into the finished file `t.part`, keeping nothing beside it.
pub(crate) fn ranges(t: &Target, stop: &Stop, watch: &dyn Watch, ranges: &[(u64, u64)]) -> Result<(), String> {
    let pacer = Mutex::new(Pacer { since: Instant::now(), bytes: 0 });
    let parts: Vec<Part> = ranges.iter().map(|&(start, end)| Part { start, end, done: 0 }).collect();
    run_parts(t, stop, watch, &pacer, &parts, false)
}

fn one_part(t: &Target, stop: &Stop, watch: &dyn Watch, pacer: &Mutex<Pacer>, p: Part, done: &AtomicU64, gave_up: &dyn Fn() -> bool) -> Result<(), String> {
    let length = p.end - p.start + 1;
    let mut file = File::options().read(true).write(true).open(t.part).map_err(|e| e.to_string())?;
    let mut attempt = 0;
    while done.load(Ordering::SeqCst) < length && !stop.stopped() && !gave_up() {
        attempt += 1;
        let from = p.start + done.load(Ordering::SeqCst);
        let result = get(t, stop, Some(&format!("bytes={from}-{}", p.end))).and_then(|(mut wire, response)| {
            if response.status == 200 {
                return Err(REFUSED.into());
            }
            if response.status != 206 {
                return Err(status_error(response.status));
            }
            if content_range(response.header("content-range")).is_none_or(|(at, _)| at != from) {
                return Err("the server answered another range".into());
            }
            file.seek(SeekFrom::Start(from)).map_err(|e| e.to_string())?;
            wire.body(&response, &mut |piece| {
                if stop.stopped() || gave_up() {
                    return Err("Stopped.".into());
                }
                // Never more than the part's own bytes, even from a server that sends too much.
                let have = done.load(Ordering::SeqCst);
                let n = (length - have).min(piece.len() as u64);
                file.write_all(&piece[..n as usize]).map_err(disk)?;
                done.fetch_add(n, Ordering::SeqCst);
                watch.count(n);
                let wait = pacer.lock().map_or(Duration::ZERO, |mut q| q.delay(n, watch.limit()));
                stop.sleep(wait);
                Ok(())
            })
            .map_err(|e| format!("network error: {e}"))
        });
        match result {
            Err(e) if e == REFUSED || attempt >= PART_TRIES => return Err(e),
            _ if done.load(Ordering::SeqCst) < length => stop.sleep(t.backoff * 2u32.pow(attempt.min(PART_TRIES) - 1)),
            _ => {}
        }
        if attempt >= PART_TRIES && done.load(Ordering::SeqCst) < length {
            return Err("network error: the connection closed early".into());
        }
    }
    file.sync_all().map_err(disk)
}

/// The SHA-256 of a file, with the bytes read so far; `None` when stopped.
pub(crate) fn hash_file(path: &Path, stop: &Stop, progress: &mut dyn FnMut(u64)) -> Result<Option<String>, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let (mut hash, mut buffer, mut done) = (Sha256::new(), vec![0; 1 << 20], 0u64);
    loop {
        if stop.stopped() {
            return Ok(None);
        }
        let n = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(Some(hash.hex()));
        }
        hash.update(&buffer[..n]);
        done += n as u64;
        progress(done);
    }
}
