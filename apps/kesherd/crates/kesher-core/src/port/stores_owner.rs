//! `GET` and `POST /store/owners` (SD-43, switch a): who writes each store of the data group. A store is kesherd's when
//! `config.json` has `kesherd.enabled` on and `kesherd.owners.<id>` is `kesherd`; while it is, kesherd holds the lock
//! `<data>/owners/<id>.lock`, which the system frees when kesherd stops. Off by default, and then nothing is created.
//!
//! `POST` is the app's start: a new owner counts from then. `GET` only tells, and lets go of what was turned off since.
//! Neither reads nor writes a store: the files are the same under either owner, and the `/store/…` writes answer as
//! before.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::api::{Host, Json, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/store/owners", handle: |_, host| answer(host, false) },
    Route { method: "POST", pattern: "/store/owners", handle: |_, host| answer(host, true) },
];

/// The stores and what each still waits for (`None`: can move). A store can move when every write the app makes to its
/// files goes through a `/store/…` route here.
const STORES: [(&str, Option<&str>); 12] = [
    ("sd-prompts", None),
    ("sd-canvases", None),
    ("sd-design-proposals", None),
    ("sd-sheets", None),
    ("sd-decks", None),
    ("sd-pages", None),
    ("sd-ideas", None),
    ("sd-docs", Some("SD-44: bringing old pages in writes documents without kesherd")),
    // The course and plan files. Recordings and pictures stay written by the app, so the data switch leaves it out.
    ("sd-study", None),
    ("sd-journal", Some("no write route for captures, frames, meetings and removal")),
    ("sd-knowledge", Some("no write route for the index and vector files, checkpoints and removal")),
    ("sd-travel", None),
];

/// The locks held, by their file.
static HELD: Mutex<BTreeMap<PathBuf, File>> = Mutex::new(BTreeMap::new());

fn held() -> MutexGuard<'static, BTreeMap<PathBuf, File>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The stores the settings give to kesherd. No `config.json` gives none; one that cannot be read says nothing (`None`).
fn wanted(host: &dyn Host) -> Option<(PathBuf, Vec<&'static str>)> {
    let data = host.data_dir().filter(|d| d.is_dir())?;
    let config = match fs::read_to_string(data.join("config.json")) {
        Ok(text) => Json::parse(&text)?,
        Err(e) if e.kind() == ErrorKind::NotFound => Json::Obj(Vec::new()),
        Err(_) => return None,
    };
    let kesherd = config.get("kesherd");
    let on = matches!(kesherd.and_then(|k| k.get("enabled")), Some(Json::Bool(true)));
    let owners = kesherd.and_then(|k| k.get("owners")).filter(|_| on);
    let ids = STORES.iter().filter(|(id, waits)| waits.is_none() && owners.and_then(|o| o.get(id)).and_then(Json::as_str) == Some("kesherd")).map(|(id, _)| *id);
    // One key per folder, however the request spells it.
    Some((fs::canonicalize(data).ok()?, ids.collect()))
}

/// Takes a lock file, in a real folder and never through a link; `None` when another process holds it.
fn lock(file: &PathBuf) -> Option<File> {
    let folder = file.parent()?;
    match fs::create_dir(folder) {
        Err(e) if e.kind() != ErrorKind::AlreadyExists => return None,
        _ => {}
    }
    if !fs::symlink_metadata(folder).ok()?.is_dir() {
        return None;
    }
    match fs::symlink_metadata(file) {
        Ok(meta) if !meta.is_file() => return None,
        Err(e) if e.kind() != ErrorKind::NotFound => return None,
        _ => {}
    }
    let open = File::options().create(true).truncate(false).write(true).open(file).ok()?;
    open.try_lock().ok()?;
    Some(open)
}

fn answer(host: &dyn Host, take: bool) -> Response {
    let Some((data, wanted)) = wanted(host) else { return Response::declined() };
    let mut held = held();
    let stores = STORES.iter().map(|(id, waits)| {
        let file = data.join("owners").join(format!("{id}.lock"));
        let owned = wanted.contains(id);
        if !owned {
            held.remove(&file);
        } else if take && !held.contains_key(&file) {
            if let Some(open) = lock(&file) {
                held.insert(file.clone(), open);
            }
        }
        Json::Obj(vec![
            ("id".into(), Json::text(*id)),
            ("owner".into(), Json::text(if owned { "kesherd" } else { "app" })),
            ("ready".into(), Json::Bool(waits.is_none())),
            ("held".into(), Json::Bool(held.contains_key(&file))),
        ])
    });
    Response::ok(&Json::Obj(vec![("stores".into(), Json::Arr(stores.collect()))]))
}

#[cfg(test)]
#[path = "../stores_owner_tests.rs"]
mod tests;
