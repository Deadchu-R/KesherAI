//! The `turns.owner` lock (CP9.1, switch a; docs/RUST_SPLIT.md, "CP: what is missing before CP9.1"): `GET` and `POST
//! /api/turns/owner`, for the group "chat turns and approvals" (not chat storage, which has its own switch). The app's
//! switch (`hosted-turns.ts`) asks kesherd to take the chat turns or to give them back; while kesherd holds the lock the app
//! must not run a turn, answer an approval or save a rule. Nothing asks yet. The routes that change a chat
//! (`turn_routes.rs`, `turn_upkeep.rs`, `turn_chats.rs`) work only while the lock is held ([`holding`]). The app takes
//! the lock only when the group is ready, which it is not, so behaviour does not change.
//!
//! The lock is the operating system's, on `turns.owner.lock` in the app's data folder: it is free again when kesherd
//! ends however it ends, so there is no stale lock to clear, and the file is never deleted. The folder is the request's
//! `x-kesher-data`, which the guard has matched with kesherd's own app folder; nothing else of a request names a path.

use std::collections::HashMap;
use std::fs::{self, File, TryLockError};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError, RwLock, RwLockReadGuard};

use crate::api::{Host, Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/turns/owner", handle: state },
    Route { method: "POST", pattern: "/api/turns/owner", handle: set },
];

/// The lock's file in the app's data folder.
const LOCK_FILE: &str = "turns.owner.lock";
/// The group's parts kesherd does not run. The switch must leave the group with the app while this is not empty.
const CLOSED: [&str; 3] = ["model", "tools", "approvals"];

/// The locks this process holds, by data folder; a lock is held while its file is open.
fn held() -> Option<MutexGuard<'static, HashMap<PathBuf, File>>> {
    static HELD: OnceLock<Mutex<HashMap<PathBuf, File>>> = OnceLock::new();
    HELD.get_or_init(Mutex::default).lock().ok()
}

/// Read by each piece of work of the group, written while the lock is given back: the answer "the app has it" is only
/// said when nothing of kesherd's is still writing.
static WORK: RwLock<()> = RwLock::new(());
/// The lock is being given back: long work stops where it may.
static LEAVING: AtomicBool = AtomicBool::new(false);

/// What runs of a data folder's chats, closed before its lock is given back.
type Leaver = Box<dyn FnOnce() + Send>;

fn leavers() -> MutexGuard<'static, HashMap<PathBuf, Vec<Leaver>>> {
    static LEAVERS: OnceLock<Mutex<HashMap<PathBuf, Vec<Leaver>>>> = OnceLock::new();
    LEAVERS.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner)
}

/// `leaver` runs once, before the lock of `data` is next given back, while it is still held: it stops what runs and
/// writes what it holds.
pub(crate) fn on_give_back(data: &Path, leaver: Box<dyn FnOnce() + Send>) {
    leavers().entry(data.to_path_buf()).or_default().push(leaver);
}

/// While this lives, kesherd holds the chat turns of `data` and the lock is not given back; `None` when the app has
/// them.
pub(crate) fn holding(data: &Path) -> Option<RwLockReadGuard<'static, ()>> {
    let work = WORK.read().unwrap_or_else(PoisonError::into_inner);
    held()?.contains_key(data).then_some(work)
}

/// Whether the lock is being given back.
pub(super) fn leaving() -> bool {
    LEAVING.load(Ordering::Relaxed)
}

/// Takes the lock of `data`; already holding it is fine. `Err` says who has it, or that it cannot be taken.
fn take(locks: &mut HashMap<PathBuf, File>, data: &Path) -> Result<(), Response> {
    if locks.contains_key(data) {
        return Ok(());
    }
    let path = data.join(LOCK_FILE);
    // A link or a folder under this name is not the lock: never opened, so nothing is made or locked elsewhere.
    match fs::symlink_metadata(&path) {
        Ok(meta) if !meta.is_file() => return Err(Response::declined()),
        Err(e) if e.kind() != ErrorKind::NotFound => return Err(Response::declined()),
        _ => {}
    }
    let file = File::options().write(true).create(true).truncate(false).open(&path).map_err(|_| Response::declined())?;
    match file.try_lock() {
        Ok(()) => {
            locks.insert(data.to_path_buf(), file);
            Ok(())
        }
        Err(TryLockError::WouldBlock) => Err(Response::error(409, "Another KesherAI engine holds the chat turns.")),
        Err(TryLockError::Error(_)) => Err(Response::declined()),
    }
}

/// `{ owner, closed }`: who holds the group as far as this kesherd knows, and the parts it does not run.
fn answer(owned: bool) -> Response {
    let owner = if owned { "kesherd" } else { "app" };
    Response::ok(&Json::Obj(vec![("owner".into(), Json::text(owner)), ("closed".into(), Json::Arr(CLOSED.map(Json::text).to_vec()))]))
}

fn state(_: &Request<'_>, host: &dyn Host) -> Response {
    let (Some(data), Some(locks)) = (host.data_dir().filter(|d| d.is_dir()), held()) else {
        return Response::declined();
    };
    answer(locks.contains_key(data))
}

/// `{"owner":"kesherd"}` takes the lock, `{"owner":"app"}` gives it back.
fn set(request: &Request<'_>, host: &dyn Host) -> Response {
    let Some(data) = host.data_dir().filter(|d| d.is_dir()) else { return Response::declined() };
    let body = request.json();
    let owned = match body.as_ref().and_then(|b| b.get("owner")).and_then(Json::as_str) {
        Some("kesherd") => true,
        Some("app") => false,
        _ => return Response::error(400, "owner is \"kesherd\" or \"app\""),
    };
    if !owned {
        let due = leavers().remove(data).unwrap_or_default();
        due.into_iter().for_each(|leave| leave());
        LEAVING.store(true, Ordering::Relaxed);
        let _no_work = WORK.write().unwrap_or_else(PoisonError::into_inner);
        LEAVING.store(false, Ordering::Relaxed);
        let Some(mut locks) = held() else { return Response::declined() };
        // Closing the file gives the lock back.
        locks.remove(data);
        return answer(false);
    }
    {
        let Some(mut locks) = held() else { return Response::declined() };
        if let Err(refused) = take(&mut locks, data) {
            return refused;
        }
    }
    super::turn_upkeep::start_ticker(data);
    answer(true)
}
