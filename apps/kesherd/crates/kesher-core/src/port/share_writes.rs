//! Changes of `shares.json` (K44), for packages/core/src/shares.ts `ShareStore` (`applyChange`); change both sides
//! together. The app decides who asks and makes each record (the snapshot's cleaning stays there); this changes the list
//! under the file's lock. The reads are in `shared_chat.rs`.

use std::path::Path;

use crate::api::{Host, Json, Request, Response};
use crate::owned::FileLock;
use crate::store_files::as_javascript;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/store/shares", handle: |req, host| change(req, host).unwrap_or_else(Response::declined) }];

/// The most the file may be; a bigger one is the app's.
const MAX_FILE: u64 = 64 * 1024 * 1024;

fn text<'a>(value: &'a Json, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Json::as_str)
}

fn set(share: &mut Json, key: &str, value: Json) -> Option<()> {
    let Json::Obj(members) = share else { return None };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, old)) => *old = value,
        None => members.push((key.to_string(), value)),
    }
    Some(())
}

/// A share the app could have made.
fn record(share: &Json) -> bool {
    let token = |t: &str| t.len() == 22 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    ["id", "convId", "title", "createdAt", "updatedAt"].iter().all(|k| text(share, k).is_some())
        && text(share, "token").is_some_and(token)
        && matches!(share.get("messages"), Some(Json::Arr(_)))
        && matches!(share.get("views"), Some(Json::Num(_)))
}

/// Makes one change; `false` when there is nothing to write. `None` for a change or a list of another shape.
fn apply(list: &mut Vec<Json>, body: &Json) -> Option<bool> {
    let op = text(body, "op")?;
    if op == "put" {
        let share = body.get("share").filter(|s| record(s))?;
        let chat = text(share, "convId")?;
        match list.iter_mut().find(|s| text(s, "convId") == Some(chat)) {
            Some(old) => *old = share.clone(),
            None => list.push(share.clone()),
        }
        return Some(true);
    }
    let id = text(body, if op == "replies" { "convId" } else { "id" })?;
    let of = |s: &Json| match op {
        "replies" => text(s, "convId") == Some(id),
        "revoke" => text(s, "id") == Some(id) || text(s, "convId") == Some(id),
        _ => text(s, "id") == Some(id),
    };
    let Some(at) = list.iter().position(of) else { return Some(false) };
    match op {
        "revoke" => {
            list.remove(at);
        }
        "view" => {
            let views = list[at].get("views")?.as_f64()?;
            set(&mut list[at], "views", Json::number(views + 1.0))?;
        }
        "replies" => {
            let replies = body.get("replies").filter(|r| matches!(r, Json::Obj(_)))?.clone();
            set(&mut list[at], "replies", replies)?;
        }
        _ => return None,
    }
    Some(true)
}

/// `{"op": "put", "share"}`, `{"op": "replies", "convId", "replies"}`, `{"op": "revoke", "id"}` or `{"op": "view", "id"}`.
fn change(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    // Half a surrogate pair, or a number JavaScript writes otherwise: the app writes that one itself.
    let body = req.json().filter(as_javascript)?;
    command(host.data_dir().filter(|d| d.is_dir())?, &body)?;
    Some(Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true))])))
}

/// One change of `shares.json` in `data`, under its lock.
pub(crate) fn command(data: &Path, body: &Json) -> Option<()> {
    let lock = FileLock::take(&data.join("shares.json"))?;
    let mut list = match lock.read_json(MAX_FILE)? {
        Some(Json::Arr(list)) => list,
        _ => Vec::new(),
    };
    if apply(&mut list, body)? {
        lock.replace_as(Json::Arr(list).write().as_bytes(), true).ok()?;
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(text: &str) -> Json {
        Json::parse(text).expect(text)
    }

    #[test]
    fn a_change_touches_only_its_share() {
        let mut list = Vec::new();
        let put = |chat: &str, title: &str| {
            json(&format!(r#"{{"op":"put","share":{{"id":"i{chat}","token":"0123456789012345678901","convId":"{chat}","title":"{title}","messages":[],"createdAt":"a","updatedAt":"b","views":0}}}}"#))
        };
        for body in [put("a", "one"), put("b", "two"), put("a", "new")] {
            assert_eq!(apply(&mut list, &body), Some(true));
        }
        assert_eq!(apply(&mut list, &json(r#"{"op":"view","id":"ia"}"#)), Some(true));
        assert_eq!(apply(&mut list, &json(r#"{"op":"replies","convId":"a","replies":{"on":true}}"#)), Some(true));
        assert_eq!((list.len(), text(&list[0], "title"), list[0].get("views").and_then(Json::as_f64)), (2, Some("new"), Some(1.0)));
        assert!(list[0].get("replies").is_some() && list[1].get("replies").is_none());
        assert_eq!(apply(&mut list, &json(r#"{"op":"revoke","id":"b"}"#)), Some(true));
        assert_eq!(apply(&mut list, &json(r#"{"op":"revoke","id":"b"}"#)), Some(false));
        assert_eq!(apply(&mut list, &json(r#"{"op":"put","share":{"id":"x"}}"#)), None);
        assert_eq!(list.len(), 1);
    }
}
