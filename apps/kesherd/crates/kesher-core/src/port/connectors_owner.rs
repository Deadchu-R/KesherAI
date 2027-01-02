//! The `connectors.owner` lock (CX-38, in part; docs/RUST_SPLIT.md, "Release in stages"): `GET` and `POST
//! /api/connectors/owner`, over the owner lock of [`crate::group_lock`] (RS-02). The app's side is
//! packages/core/src/kesherd-connectors.ts: while kesherd holds the lock the app must not write the group's files.
//!
//! Nothing takes it yet: the group's work is not all here, so every answer names what is missing in `closed` and the app
//! keeps the group while that list is not empty. Of the other routes `connectors_sign_ins` and `connectors_plugins`
//! look at the lock; giving it back ends the plugins.
//!
//! The owner record is `connectors.engine.<n>` in the app's data folder. The folder is the request's `x-kesher-data`,
//! which the guard has matched with kesherd's own app folder; nothing else of a request names a path.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::api::{Host, Json, Request, Response};
use crate::group_lock::{GroupLock, Owner, Refused};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/connectors/owner", handle: state },
    Route { method: "POST", pattern: "/api/connectors/owner", handle: set },
];

/// The lock's store in the app's data folder: the name its records start with. No file of this name is made.
const STORE: &str = "connectors";

/// The group's work kesherd does not do. The switch must leave the group with the app while this is not empty.
const CLOSED: [&str; 7] = [
    "install and remove",
    "update",
    "run plugins",
    "start connector programs",
    "sign in",
    "sync",
    "save settings",
];

/// The locks this process holds, by data folder; dropping one gives it up.
static HELD: Mutex<Option<HashMap<PathBuf, GroupLock>>> = Mutex::new(None);

fn held() -> MutexGuard<'static, Option<HashMap<PathBuf, GroupLock>>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The request's data folder, one spelling per folder: the locks are told apart by it.
pub(super) fn folder(host: &dyn Host) -> Option<PathBuf> {
    host.data_dir().filter(|d| d.is_dir()).and_then(|d| fs::canonicalize(d).ok())
}

/// Whether this process holds the lock of this data folder now.
pub(super) fn holds(data: &Path) -> bool {
    held().as_ref().and_then(|all| all.get(data)).is_some_and(GroupLock::held)
}

/// `{ owner, closed }`: who holds the group as far as this kesherd knows, and the work it does not do.
fn answer(owned: bool) -> Response {
    let owner = if owned { "kesherd" } else { "app" };
    Response::ok(&Json::Obj(vec![("owner".into(), Json::text(owner)), ("closed".into(), Json::Arr(CLOSED.map(Json::text).to_vec()))]))
}

fn state(_: &Request<'_>, host: &dyn Host) -> Response {
    let Some(data) = folder(host) else { return Response::declined() };
    answer(holds(&data))
}

/// `{"owner":"kesherd"}` takes the lock, `{"owner":"app"}` gives it back.
fn set(request: &Request<'_>, host: &dyn Host) -> Response {
    let Some(data) = folder(host) else { return Response::declined() };
    let body = request.json();
    let owned = match body.as_ref().and_then(|b| b.get("owner")).and_then(Json::as_str) {
        Some("kesherd") => true,
        Some("app") => false,
        _ => return Response::error(400, "owner is \"kesherd\" or \"app\""),
    };
    let mut all = held();
    let all = all.get_or_insert_with(HashMap::new);
    // A lock that is no longer this process's is dropped and asked for again.
    let kept = all.remove(&data).filter(GroupLock::held);
    if !owned {
        // Dropping it marks the record free.
        drop(kept);
        super::connectors_plugins::stop_all(&data);
        return answer(false);
    }
    let lock = match kept.map_or_else(|| GroupLock::claim(&data.join(STORE), Owner::Kesherd), Ok) {
        Ok(lock) => lock,
        Err(Refused::Held(_)) => return Response::error(409, "Another KesherAI process holds the connectors."),
        Err(Refused::Failed(_)) => return Response::declined(),
    };
    all.insert(data, lock);
    answer(true)
}
