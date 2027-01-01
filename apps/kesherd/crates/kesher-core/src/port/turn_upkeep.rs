//! CP9-f: the checkpoint upkeep of [`crate::checkpoint_upkeep`] (R241) wired: `POST /api/checkpoints/clean`
//! (routes/checkpoints.ts) and the daily tidy (checkpoint-tidy.ts), on the data folder's `checkpoints` only, and only
//! while kesherd holds the chat turns: the app takes the checkpoints of its turns, and two writers would lose some.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::api::{Host, Json, Request, Response};
use crate::checkpoint_upkeep::{tidy_checkpoints_if_due, CheckpointGit, CheckpointUpkeep, CleanupResult, TidyHost, TIDY_TICK_MS};
use crate::engines::run::run;
use crate::json::Value;
use crate::store::api::ChatStore;
use crate::store::chats::FileChatStore;
use crate::tasks::worktree::remove::drive_stopped;
use crate::tasks::worktree::NO_HOOKS;

use super::chat_engine::{holding, leaving};
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/checkpoints/clean", handle: |req, host| clean(req, host).unwrap_or_else(Response::declined) }];

const GIT_LIMIT: Duration = Duration::from_secs(900);

/// git on one shared store, as checkpoints.ts runs it. A store outside `shared` of the checkpoints folder is refused.
struct StoreGit {
    shared: PathBuf,
}

impl StoreGit {
    fn git(&self, store: &Path, args: &[&str]) -> io::Result<String> {
        if store.parent() != Some(self.shared.as_path()) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a checkpoint store"));
        }
        let mut command = Command::new("git");
        command.args(["-c", "core.fsmonitor=false", "-c", NO_HOOKS]).args(args);
        for name in ["GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", crate::protocol::TOKEN_ENV] {
            command.env_remove(name);
        }
        command.env("GIT_DIR", crate::worktrees::plain_path(store.to_path_buf()));
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000 | 0x0000_4000);
        let done = run(&mut command, Some(GIT_LIMIT), &AtomicBool::new(false), &mut |_| {}).map_err(io::Error::other)?;
        if done.code == Some(0) {
            Ok(done.stdout)
        } else {
            Err(io::Error::other("git failed"))
        }
    }
}

impl CheckpointGit for StoreGit {
    fn refs(&mut self, store: &Path) -> io::Result<Vec<String>> {
        Ok(self.git(store, &["for-each-ref", "--format=%(refname)", "refs/kesher/"])?.lines().map(str::to_string).collect())
    }
    fn delete_ref(&mut self, store: &Path, name: &str) -> io::Result<()> {
        self.git(store, &["update-ref", "-d", name]).map(drop)
    }
    fn repack(&mut self, store: &Path) -> io::Result<()> {
        self.git(store, &["repack", "-a", "-d", "-q"]).map(drop)
    }
    fn prune(&mut self, store: &Path, expire: &str) -> io::Result<()> {
        self.git(store, &["prune", &format!("--expire={expire}")]).map(drop)
    }
    fn gc_auto(&mut self, store: &Path) -> io::Result<()> {
        self.git(store, &["gc", "--auto", "--quiet"]).map(drop)
    }
}

/// `config.json`; `None` when it is there and cannot be read, and then nothing is removed.
fn config(data: &Path) -> Option<Value> {
    match fs::read_to_string(data.join("config.json")) {
        Ok(text) => Value::parse(&text),
        Err(e) => (e.kind() == io::ErrorKind::NotFound).then(|| Value::Obj(Vec::new())),
    }
}

/// The store with the limits the settings give (the app's 7 days and 5 GB without them).
fn upkeep(data: &Path, config: &Value) -> CheckpointUpkeep {
    let mut upkeep = CheckpointUpkeep::new(data.join("checkpoints"));
    let limit = |key: &str| config.get("checkpoints").and_then(|c| c.get(key)).and_then(Value::as_f64).filter(|n| *n > 0.0);
    upkeep.retention_days = limit("retentionDays").unwrap_or(upkeep.retention_days);
    upkeep.max_bytes = limit("maxGb").map_or(upkeep.max_bytes, |gb| gb * (1u64 << 30) as f64);
    upkeep
}

/// The chats there are; `None` (none counts as deleted) when they cannot all be read.
fn live(data: &Path) -> Option<HashSet<String>> {
    let library = data.join("library");
    if !library.join("conversations").is_dir() {
        return None;
    }
    let list = FileChatStore::new(&library).summaries(None).ok()?;
    list.iter().map(|c| c.get("id").and_then(Value::as_str).map(str::to_string)).collect()
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

/// One cleanup at a time. The caller holds the chat turns.
fn cleanup(data: &Path, upkeep: &mut CheckpointUpkeep, may_pack: &dyn Fn() -> bool) -> io::Result<CleanupResult> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
    let mut git = StoreGit { shared: data.join("checkpoints").join("shared") };
    upkeep.cleanup(now_ms(), live(data).as_ref(), || !leaving() && may_pack(), &mut git)
}

fn clean(_: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let data = host.data_dir().filter(|d| d.is_dir())?;
    let _work = holding(data)?;
    let mut upkeep = upkeep(data, &config(data)?);
    let done = match cleanup(data, &mut upkeep, &|| true) {
        Ok(done) => done,
        Err(e) => return Some(Response::error(500, &e.to_string())),
    };
    let usage = upkeep.usage(None);
    let number = |name: &str, n: f64| (name.to_string(), Json::number(n));
    Some(Response::ok(&Json::Obj(vec![
        number("freed", done.freed as f64),
        number("removed", done.removed as f64),
        number("bytes", usage.bytes as f64),
        number("stores", (usage.shared + usage.legacy) as f64),
        number("checkpoints", usage.checkpoints as f64),
        number("retentionDays", usage.retention_days),
        number("maxGb", usage.max_bytes / (1u64 << 30) as f64),
    ])))
}

/// The daily tidy of one data folder.
struct Tidy<'a> {
    data: &'a Path,
}

impl TidyHost for Tidy<'_> {
    fn ready(&self) -> bool {
        let paused = config(self.data).is_none_or(|c| c.get("taskInbox").and_then(|t| t.get("paused")) == Some(&Value::Bool(true)));
        !paused && drive_stopped().is_none()
    }
    fn read_stamp(&self) -> io::Result<String> {
        fs::read_to_string(self.data.join("checkpoints-tidy.txt"))
    }
    fn write_stamp(&self, stamp: &str) -> io::Result<()> {
        fs::write(self.data.join("checkpoints-tidy.txt"), stamp)
    }
}

/// One look: the daily cleanup when kesherd holds the chat turns and it is due and allowed.
fn tidy(data: &Path) -> bool {
    let Some(_work) = holding(data) else { return false };
    let Some(config) = config(data) else { return false };
    let mut upkeep = upkeep(data, &config);
    tidy_checkpoints_if_due(&Tidy { data }, now_ms(), |may_pack| cleanup(data, &mut upkeep, &may_pack).map(drop)).unwrap_or(false)
}

/// Looks every hour, the first time an hour after kesherd first took the chat turns of `data`.
pub(super) fn start_ticker(data: &Path) {
    static STARTED: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);
    let mut started = STARTED.lock().unwrap_or_else(PoisonError::into_inner);
    if !started.get_or_insert_default().insert(data.to_path_buf()) {
        return;
    }
    let data = data.to_path_buf();
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(TIDY_TICK_MS));
        tidy(&data);
    });
}

#[cfg(test)]
#[path = "../turn_upkeep_tests.rs"]
mod tests;
