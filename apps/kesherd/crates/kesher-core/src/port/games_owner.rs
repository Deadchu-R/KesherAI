//! The `games.owner` lock (GE5.1, switch a; docs/RUST_SPLIT.md, "Release in stages"): `GET` and `POST
//! /api/games/owner`. The app's switch (switch b, not built) asks kesherd to take the game engine links or to give
//! them back; while kesherd holds the lock the app must not write the group's files. Nothing asks yet.
//!
//! The lock is the operating system's, on `games.owner.lock` in the app's data folder: it is free again when kesherd
//! ends however it ends, so there is no stale lock to clear, and the file is never deleted. The folder is the request's
//! `x-kesher-data`, which the guard has matched with kesherd's own app folder; nothing else of a request names a path.
//!
//! Only while the lock is held does kesherd let an editor onto `/api/godot/ws` or `/api/unreal/ws` ([`admit`]): from
//! this computer, and with the token of [`crate::editor_token`]. Without the lock those paths are as any other
//! (docs/security/rust-games.md).

use std::collections::HashMap;
use std::fs::{self, File, TryLockError};
use std::io::ErrorKind;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

use crate::api::{Host, Json, Request, Response};
use crate::editor_token;
use crate::games_api::Games;
use crate::protocol::Request as Head;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/games/owner", handle: state },
    Route { method: "POST", pattern: "/api/games/owner", handle: set },
];

/// The lock's file in the app's data folder.
const LOCK_FILE: &str = "games.owner.lock";
/// The group's paths kesherd does not serve. The switch must leave the group with the app while this is not empty.
const CLOSED: [&str; 4] = ["/api/godot/connect", "/api/unreal", "/api/unity", "/api/games"];
/// The editors' paths.
const SOCKETS: [&str; 2] = ["/api/godot/ws", "/api/unreal/ws"];

/// The locks this process holds, by data folder; a lock is held while its file is open.
fn held() -> Option<MutexGuard<'static, HashMap<PathBuf, File>>> {
    static HELD: OnceLock<Mutex<HashMap<PathBuf, File>>> = OnceLock::new();
    HELD.get_or_init(Mutex::default).lock().ok()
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
        Err(TryLockError::WouldBlock) => Err(Response::error(409, "Another KesherAI engine holds the game links.")),
        Err(TryLockError::Error(_)) => Err(Response::declined()),
    }
}

/// The request's data folder, one spelling per folder: the locks are told apart by it.
fn folder(host: &dyn Host) -> Option<PathBuf> {
    host.data_dir().filter(|d| d.is_dir()).and_then(|d| fs::canonicalize(d).ok())
}

/// Whether this process holds the lock of the app folder `data`.
pub(super) fn holds(data: &Path) -> bool {
    fs::canonicalize(data).ok().zip(held()).is_some_and(|(data, locks)| locks.contains_key(&data))
}

/// Hands an editor's upgrade to the game tools when this process holds the lock of `data` and has the editors' token;
/// `false` leaves the request to the usual checks. The lock stays held meanwhile, so a give back cannot pass between
/// the check and the attach and leave an editor connected.
pub(crate) fn admit(head: &Head, data: &Path, games: &dyn Games, stream: &TcpStream, received: &[u8]) -> bool {
    if !SOCKETS.contains(&head.path.as_str()) {
        return false;
    }
    let (Ok(data), Some(locks)) = (fs::canonicalize(data), held()) else { return false };
    if !locks.contains_key(&data) {
        return false;
    }
    let (Some(token), Ok(stream)) = (editor_token::ensure(&data), stream.try_clone()) else { return false };
    games.editor_socket(head, stream, received, &token);
    true
}

/// `{ owner, closed }`: who holds the group as far as this kesherd knows, and the paths it does not serve.
fn answer(owned: bool) -> Response {
    let owner = if owned { "kesherd" } else { "app" };
    Response::ok(&Json::Obj(vec![("owner".into(), Json::text(owner)), ("closed".into(), Json::Arr(CLOSED.map(Json::text).to_vec()))]))
}

fn state(_: &Request<'_>, host: &dyn Host) -> Response {
    let (Some(data), Some(locks)) = (folder(host), held()) else {
        return Response::declined();
    };
    answer(locks.contains_key(&data))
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
    let Some(mut locks) = held() else { return Response::declined() };
    let was_held = locks.contains_key(&data);
    if !owned {
        if was_held {
            give_back(&mut locks, host, &data);
        }
    } else if let Err(refused) = take(&mut locks, &data) {
        return refused;
    } else {
        // A new take has a new token: one an addon sent to anything else before this is of no use.
        let token = if was_held { editor_token::ensure(&data) } else { editor_token::renew(&data) };
        if token.is_none() {
            // Without a token no editor could connect: the group stays with the app.
            give_back(&mut locks, host, &data);
            return Response::declined();
        }
    }
    answer(owned)
}

/// Closes the editors' connections, removes their token and then gives the lock back (by closing its file).
fn give_back(locks: &mut HashMap<PathBuf, File>, host: &dyn Host, data: &Path) {
    if let Some(games) = host.games() {
        games.close_editors();
    }
    let _ = editor_token::remove(data);
    locks.remove(data);
}
