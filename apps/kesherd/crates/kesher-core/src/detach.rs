//! kesherd outlives the app (TR7; docs/KESHERD.md, "In the background"): the background mode of `--detach-dir`.
//!
//! The app makes a key in a folder only its user can read; kesherd reads it from there (never from the command line),
//! holds an owner lock, and writes where it listens ([`RECORD`], without the key). A new copy of the app reads both,
//! asks kesherd to **prove** it holds the key (an HMAC over the app's nonce, this port and this build) and only then
//! sends the key as the bearer token: a stranger's program on a port left by a dead kesherd never gets it.
//!
//! - `GET /v1/detach/proof?nonce=…` (no token; browser requests refused): the proof, how many runs are active, and
//!   whether a drain was asked.
//! - `POST /v1/detach/stop?mode=now|drain` (token): `now` kills the programs kesherd started and ends; `drain` takes no
//!   new run and ends when none is left.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use crate::appauth::guards::local_host;
use crate::auth::{read_token, token_ok};
use crate::hash::Sha256;
use crate::json::Value as Json;
use crate::protocol::{error_body, Request, RPC, VERSION};

/// The key file in the background folder (written by the app).
pub const KEY: &str = "kesherd.key";
/// Where a running background kesherd says it listens (no secret in it).
pub const RECORD: &str = "kesherd.run.json";
/// The owner lock.
const LOCK: &str = "kesherd.lock";

const RUNNING: u8 = 0;
const DRAIN: u8 = 1;
const NOW: u8 = 2;

/// The key, only from a file that nobody but this user can read or replace. On Windows the folder's access list is set
/// by the app before it writes the key.
pub fn read_key(dir: &Path) -> Result<String, String> {
    let path = dir.join(KEY);
    own_only(dir, true)?;
    own_only(&path, false)?;
    let raw = fs::read_to_string(&path).map_err(|_| "the key file could not be read".to_string())?;
    read_token(Some(raw))
}

/// A real folder or file (not a link) of this user that no one else can open.
fn own_only(path: &Path, folder: bool) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|_| format!("{} is missing", path.display()))?;
    if (folder && !meta.is_dir()) || (!folder && !meta.is_file()) {
        return Err(format!("{} is not a plain {}", path.display(), if folder { "folder" } else { "file" }));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        extern "C" {
            fn geteuid() -> u32;
        }
        // SAFETY: takes nothing, cannot fail.
        if meta.uid() != unsafe { geteuid() } || meta.mode() & 0o077 != 0 {
            return Err(format!("{} is open to other users", path.display()));
        }
    }
    Ok(())
}

/// Takes the owner lock of `dir`; it is held while the returned file is open.
pub fn lock(dir: &Path) -> Result<File, String> {
    let file = File::options().create(true).truncate(false).write(true).open(dir.join(LOCK)).map_err(|_| "the lock file could not be opened".to_string())?;
    file.try_lock().map_err(|_| "another kesherd is already running in the background".to_string())?;
    Ok(file)
}

/// HMAC-SHA256 (RFC 2104) of `message`, as 64 hex characters.
fn hmac_hex(key: &[u8], message: &[u8]) -> String {
    let digest = |parts: &[&[u8]]| {
        let mut hash = Sha256::new();
        parts.iter().for_each(|p| hash.update(p));
        hash.hex()
    };
    let mut block = [0u8; 64];
    if key.len() > 64 {
        block[..32].copy_from_slice(&unhex(&digest(&[key])));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let inner = unhex(&digest(&[&block.map(|b| b ^ 0x36), message]));
    digest(&[&block.map(|b| b ^ 0x5c), &inner])
}

fn unhex(hex: &str) -> Vec<u8> {
    (0..hex.len() / 2).map(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap_or(0)).collect()
}

/// What kesherd answers to show it holds `key`: the port and the build are inside, so an answer cannot be passed on
/// from another kesherd. The app computes the same (apps/desktop/src/kesherd-background.ts).
pub fn proof(key: &str, port: u16, build: &str, nonce: &str) -> String {
    hmac_hex(key.as_bytes(), format!("kesherd-proof:v1:{port}:{build}:{nonce}").as_bytes())
}

/// The background mode's state.
#[derive(Debug)]
pub struct Detached {
    dir: PathBuf,
    key: String,
    port: u16,
    build: String,
    stop: AtomicU8,
    runs: AtomicUsize,
}

/// One run in progress: a drain waits until every guard is dropped.
pub struct RunGuard(Arc<Detached>);

impl Drop for RunGuard {
    fn drop(&mut self) {
        self.0.runs.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Detached {
    /// The state of a background kesherd that listens on `port`.
    pub fn new(dir: &Path, key: &str, port: u16, build: &str) -> Self {
        Detached { dir: dir.to_path_buf(), key: key.to_string(), port, build: build.to_string(), stop: AtomicU8::new(RUNNING), runs: AtomicUsize::new(0) }
    }

    /// Counts a run; `None` once a stop was asked, so no new work starts.
    pub fn begin_run(self: &Arc<Self>) -> Option<RunGuard> {
        self.runs.fetch_add(1, Ordering::SeqCst);
        let guard = RunGuard(Arc::clone(self));
        (self.stop.load(Ordering::SeqCst) == RUNNING).then_some(guard)
    }

    /// The runs counted now, or the programs kesherd tracks when those are more.
    fn busy(&self) -> usize {
        self.runs.load(Ordering::SeqCst).max(crate::pty::tracked_count())
    }

    /// Writes [`RECORD`], readable by this user only.
    pub fn write_record(&self) -> Result<(), String> {
        const FAILED: &str = "the run record could not be written";
        let text = Json::Obj(vec![
            ("port".into(), Json::Num(self.port.to_string())),
            ("pid".into(), Json::Num(std::process::id().to_string())),
            ("rpc".into(), Json::text(RPC)),
            ("version".into(), Json::text(VERSION)),
            ("build".into(), Json::text(&self.build)),
        ])
        .write();
        let temp = self.dir.join(format!("{RECORD}.{}", std::process::id()));
        let mut options = File::options();
        options.create(true).truncate(true).write(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.open(&temp).and_then(|mut f| f.write_all(text.as_bytes()).and_then(|()| f.sync_all())).map_err(|_| FAILED)?;
        fs::rename(&temp, self.dir.join(RECORD)).map_err(|_| FAILED.to_string())
    }

    fn remove_record(&self) {
        let _ = fs::remove_file(self.dir.join(RECORD));
    }

    /// Answers the two `/v1/detach/` paths; `None` for any other path.
    pub fn answer(&self, req: &Request) -> Option<(u16, String)> {
        let path = req.path.strip_prefix("/v1/detach/")?;
        if req.header("origin").is_some() {
            return Some((403, error_body("browser requests are refused")));
        }
        // The app asks under this computer's own address; a web page that renamed itself to it does not.
        if !local_host(req.header("host"), "") {
            return Some((403, error_body("this computer's own address only")));
        }
        Some(match (path, req.method.as_str()) {
            ("proof", "GET") => match req.query_value("nonce").filter(|n| nonce_ok(n)) {
                Some(nonce) => {
                    let body = Json::Obj(vec![
                        ("proof".into(), Json::text(proof(&self.key, self.port, &self.build, &nonce))),
                        ("busy".into(), Json::Num(self.busy().to_string())),
                        ("draining".into(), Json::Bool(self.stop.load(Ordering::SeqCst) != RUNNING)),
                    ]);
                    (200, body.write())
                }
                None => (400, error_body("a nonce of 16-128 letters, digits, - or _ is required")),
            },
            ("stop", "POST") => {
                if !token_ok(req.header("authorization"), &self.key) {
                    return Some((401, error_body("a valid bearer token is required")));
                }
                match req.query_value("mode").as_deref() {
                    Some("now") => self.stop.store(NOW, Ordering::SeqCst),
                    // A drain never takes back a "stop now".
                    Some("drain") => {
                        let _ = self.stop.compare_exchange(RUNNING, DRAIN, Ordering::SeqCst, Ordering::SeqCst);
                    }
                    _ => return Some((400, error_body("mode is now or drain"))),
                }
                (200, "{\"ok\":true}".to_string())
            }
            _ => (404, error_body("no such endpoint")),
        })
    }

    /// Whether it is time to end: asked to stop now, or draining with nothing left.
    pub fn should_end(&self) -> bool {
        match self.stop.load(Ordering::SeqCst) {
            NOW => true,
            DRAIN => self.busy() == 0,
            _ => false,
        }
    }
}

fn nonce_ok(nonce: &str) -> bool {
    (16..=128).contains(&nonce.len()) && nonce.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Ends the process once [`Detached::should_end`] says so, killing only what kesherd itself started.
pub fn watch_stop(state: Arc<Detached>) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(100));
        if state.should_end() {
            // Time for the answer to the stop request to leave.
            std::thread::sleep(Duration::from_millis(200));
            crate::pty::kill_all_tracked();
            state.remove_record();
            std::process::exit(0);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY_TEXT: &str = "test-key-0123456789abcdef";

    fn request(method: &str, path: &str, query: &str, headers: &[(&str, &str)]) -> Request {
        Request { method: method.into(), path: path.into(), query: query.into(), headers: headers.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect() }
    }

    #[test]
    fn hmac_matches_the_rfc_vectors() {
        assert_eq!(hmac_hex(b"Jefe", b"what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
        assert_eq!(hmac_hex(&[0xaa; 131], b"Test Using Larger Than Block-Size Key - Hash Key First"), "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54");
        // The same vector as the app's test: both sides must agree.
        assert_eq!(proof(KEY_TEXT, 4321, "abcd", "nonce-nonce-nonce"), "3f66d8e18c8ec67d041955e4a32464d4e690c23b315b2f64c38e0eec345a9ede");
    }

    #[test]
    fn answers_prove_without_the_key_and_stop_only_with_it() {
        let state = Arc::new(Detached::new(Path::new("/nowhere"), KEY_TEXT, 4321, "abcd"));
        assert_eq!(state.answer(&request("GET", "/v1/health", "", &[])), None);
        let q = "nonce=nonce-nonce-nonce";
        let (code, body) = state.answer(&request("GET", "/v1/detach/proof", q, &[])).unwrap();
        assert_eq!(code, 200);
        assert!(body.contains(&proof(KEY_TEXT, 4321, "abcd", "nonce-nonce-nonce")) && !body.contains(KEY_TEXT), "{body}");
        assert_eq!(state.answer(&request("GET", "/v1/detach/proof", q, &[("origin", "http://x")])).unwrap().0, 403);
        for (host, code) in [("127.0.0.1:4321", 200), ("localhost:4321", 200), ("[::1]:4321", 200), ("attacker.example:4321", 403), (".local", 403), ("", 403)] {
            assert_eq!(state.answer(&request("GET", "/v1/detach/proof", q, &[("host", host)])).unwrap().0, code, "{host:?}");
        }
        for bad in ["nonce=short", "", "nonce=has%20space-and-more-of-it"] {
            assert_eq!(state.answer(&request("GET", "/v1/detach/proof", bad, &[])).unwrap().0, 400, "{bad}");
        }
        for headers in [&[][..], &[("authorization", "Bearer wrong-wrong-wrong-wrong")][..]] {
            assert_eq!(state.answer(&request("POST", "/v1/detach/stop", "mode=now", headers)).unwrap().0, 401);
        }
        assert!(!state.should_end());
    }

    #[test]
    fn drain_waits_for_runs_and_takes_no_new_one() {
        let state = Arc::new(Detached::new(Path::new("/nowhere"), KEY_TEXT, 1, "a"));
        let bearer = format!("Bearer {KEY_TEXT}");
        let stop = |mode: &str| state.answer(&request("POST", "/v1/detach/stop", mode, &[("authorization", &bearer)])).unwrap().0;
        let run = state.begin_run().unwrap();
        assert_eq!(stop("mode=drain"), 200);
        assert!(state.begin_run().is_none());
        assert!(!state.should_end());
        drop(run);
        assert!(state.should_end());
        assert_eq!(stop("mode=later"), 400);
    }
}
