//! The scene locks of shared projects, `collab-locks.json` (K44), for packages/core/src/collab-lock-store.ts: the rules
//! are `collab.rs`'s lock book, and each change is read, made and written under the file's lock. The app decides who asks
//! (its owner and guest routes) and passes the project, the owner's label and whether to take over; nothing here is a
//! path, and no other file is reached.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::api::{Host, Json, Request, Response};
use crate::owned::FileLock;

use super::collab::{LockStore, Take};
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/store/locks", handle: |req, host| change(req, host).unwrap_or_else(Response::declined) }];

/// 200 projects of 500 locks are well inside this.
const MAX_FILE: u64 = 64 * 1024 * 1024;

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

fn obj(members: Vec<(&str, Json)>) -> Json {
    Json::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The store as the file holds it now, with the lock that keeps it so, and the time.
fn open(dir: &Path, clock: &dyn Fn() -> f64) -> Option<(FileLock, LockStore, f64)> {
    let lock = FileLock::take(&dir.join("collab-locks.json"))?;
    let data = lock.read_json(MAX_FILE)?;
    // The time after the lock: a lock the other writer just took would else look too far ahead, and be dropped.
    let now = clock();
    let store = LockStore::from_value(data.as_ref(), now);
    Some((lock, store, now))
}

/// `{"op": "take"|"release"|"releaseAll", "project", "key", "owner", "holder", "ttlMs", "override"}`; a missing holder
/// is the owner's label.
fn change(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    Some(Response::ok(&command(host.data_dir().filter(|d| d.is_dir())?, &req.json()?, &now_ms)?))
}

/// One change of the file in `data`; `clock` is read once the file's lock is held.
pub(crate) fn command(data: &Path, body: &Json, clock: &dyn Fn() -> f64) -> Option<Json> {
    let text = |k: &str| body.get(k).and_then(Json::as_str).filter(|t| !t.contains('\u{fffd}'));
    let op = text("op")?;
    let holder = text("holder").or_else(|| text("owner"))?;
    let takeover = body.get("override") == Some(&Json::Bool(true));
    let (lock, mut store, now) = open(data, clock)?;
    let (answer, changed) = match op {
        "releaseAll" => {
            let count = store.release_all(holder);
            (obj(vec![("count", Json::number(count as f64))]), count > 0)
        }
        "release" => {
            let released = store.book(text("project")?).release(text("key")?, holder, takeover, now);
            (obj(vec![("released", Json::Bool(released))]), released)
        }
        "take" => {
            let ttl = body.get("ttlMs").and_then(Json::as_f64);
            match store.book(text("project")?).take(text("key")?, text("owner")?, holder, ttl, takeover, now) {
                Take::Ok { lock, renewed } => (obj(vec![("ok", Json::Bool(true)), ("lock", lock.value()), ("renewed", Json::Bool(renewed))]), true),
                Take::Taken { held_by, expires_at } => {
                    let members = vec![("ok", Json::Bool(false)), ("reason", Json::text("taken")), ("heldBy", Json::text(held_by)), ("expiresAt", Json::number(expires_at))];
                    (obj(members), false)
                }
                Take::Invalid(problem) => (obj(vec![("ok", Json::Bool(false)), ("reason", Json::text("invalid")), ("problem", Json::text(problem))]), false),
            }
        }
        _ => return None,
    };
    if changed {
        lock.replace(store.text(now).as_bytes()).ok()?;
    }
    Some(answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use crate::protocol;

    fn call(host: &FakeHost, body: &str) -> Response {
        let head = protocol::parse_request(b"POST /store/locks HTTP/1.1").unwrap();
        change(&Request { head: &head, params: Vec::new(), body: body.into() }, host).unwrap_or_else(Response::declined)
    }

    #[test]
    fn a_lock_is_kept_in_the_file_and_only_its_holder_releases_it() {
        let dir = std::env::temp_dir().join(format!("kesherd-scene-locks-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        let take = |owner: &str, over: bool| call(&host, &format!(r#"{{"op":"take","project":"p1","key":"a.tscn","owner":"{owner}","override":{over}}}"#));
        assert!(take("Dana", false).body.contains(r#""renewed":false"#));
        assert!(take("Dana", false).body.contains(r#""renewed":true"#));
        assert!(take("Noa", false).body.contains(r#""heldBy":"Dana""#));
        assert!(call(&host, r#"{"op":"release","project":"p1","key":"a.tscn","owner":"Noa"}"#).body.contains("false"));
        // Another device under the same name is another holder; the id stays out of what others read.
        let same = call(&host, r#"{"op":"take","project":"p1","key":"a.tscn","owner":"Dana","holder":"d2"}"#);
        assert!(same.body.contains(r#""heldBy":"Dana""#), "{}", same.body);
        assert!(take("Owner", true).body.contains(r#""ok":true"#));
        assert!(call(&host, r#"{"op":"releaseAll","owner":"Owner"}"#).body.contains(r#""count":1"#));
        assert_eq!(std::fs::read_to_string(dir.join("collab-locks.json")).unwrap(), r#"{"v":1,"projects":{}}"#);
        assert_eq!(call(&host, r#"{"op":"drop","owner":"a"}"#).status, 503);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no lock or temporary file left");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
