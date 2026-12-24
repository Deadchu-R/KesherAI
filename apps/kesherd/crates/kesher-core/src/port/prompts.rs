//! The saved prompts, `prompts.json` (docs/KESHERD.md, "D2", the first owned store): `GET` and `POST /store/prompts`,
//! `DELETE /store/prompts/:id`. The app checks and builds a prompt (packages/core/src/prompts.ts); this reads, changes and
//! writes the file under its lock. Every answer but 200 and 409 means nothing was written. A file that is missing is an
//! empty list; one that cannot be read exactly (damaged, a link, what JavaScript would write otherwise) is declined.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Request, Response};
use crate::owned::FileLock;
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/store/prompts", handle: |_, host| list(host) },
    Route { method: "POST", pattern: "/store/prompts", handle: save },
    Route { method: "DELETE", pattern: "/store/prompts/:id", handle: remove },
];

/// The file, when the data folder is there.
fn file(host: &dyn Host) -> Option<PathBuf> {
    host.data_dir().filter(|d| d.is_dir()).map(|d| d.join("prompts.json"))
}

/// The entries as they are, the unknown ones too.
fn read(file: &Path) -> Option<Vec<Json>> {
    match std::fs::symlink_metadata(file) {
        Err(e) if e.kind() == ErrorKind::NotFound => Some(Vec::new()),
        Ok(meta) if meta.is_file() => match parse_json(file)? {
            Json::Arr(items) if items.iter().all(|p| matches!(p, Json::Obj(_))) => Some(items),
            _ => None,
        },
        _ => None,
    }
}

fn list(host: &dyn Host) -> Response {
    match file(host).and_then(|f| read(&f)) {
        Some(items) => Response::ok(&Json::Obj(vec![("items".into(), Json::Arr(items))])),
        None => Response::declined(),
    }
}

/// Runs a change on the entries under the lock. `change` answers `Err` to write nothing.
fn update(host: &dyn Host, change: impl FnOnce(&mut Vec<Json>) -> Result<Json, Response>) -> Response {
    let Some(file) = file(host) else { return Response::declined() };
    let Some(lock) = FileLock::take(&file) else { return Response::declined() };
    let Some(mut items) = read(&file) else { return Response::declined() };
    let answer = match change(&mut items) {
        Ok(answer) => answer,
        Err(refusal) => return refusal,
    };
    match lock.replace(Json::Arr(items).write().as_bytes()) {
        Ok(()) => Response::ok(&answer),
        Err(_) => Response::declined(),
    }
}

fn text<'a>(v: &'a Json, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Json::as_str)
}

/// `{"id"?: the prompt being changed, "prompt": {id, command, title, text, updatedAt}}`: `id` is kept when it is there,
/// else the prompt's own (new) id is used. 409 when another prompt has the command.
fn save(request: &Request<'_>, host: &dyn Host) -> Response {
    let body = request.json();
    let Some(Json::Obj(mut prompt)) = body.as_ref().and_then(|b| b.get("prompt")).cloned() else { return Response::declined() };
    let fields = ["id", "command", "title", "text", "updatedAt"];
    // U+FFFD may stand for half a surrogate pair: the app writes that one itself.
    if prompt.len() != fields.len() || !prompt.iter().zip(fields).all(|((k, v), want)| k == want && v.as_str().is_some_and(|s| !s.is_empty() && !s.contains('\u{fffd}'))) {
        return Response::declined();
    }
    let old = body.as_ref().and_then(|b| text(b, "id"));
    update(host, |items| {
        let command = prompt[1].1.as_str().map(str::to_string).unwrap_or_default();
        if items.iter().any(|p| text(p, "command") == Some(&command) && text(p, "id") != old) {
            return Err(Response::error(409, "taken"));
        }
        let at = old.and_then(|id| items.iter().position(|p| text(p, "id") == Some(id)));
        if let (Some(_), Some(id)) = (at, old) {
            prompt[0].1 = Json::text(id);
        }
        let saved = Json::Obj(prompt);
        match at {
            Some(at) => items[at] = saved.clone(),
            None => items.push(saved.clone()),
        }
        Ok(saved)
    })
}

fn remove(request: &Request<'_>, host: &dyn Host) -> Response {
    let Some(id) = request.param("id") else { return Response::declined() };
    update(host, |items| {
        items.retain(|p| text(p, "id") != Some(id));
        Ok(Json::Obj(vec![("ok".into(), Json::Bool(true))]))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use crate::protocol;

    fn call(host: &FakeHost, method: &str, id: Option<&str>, body: &str) -> Response {
        let head = protocol::parse_request(format!("{method} /store/prompts HTTP/1.1").as_bytes()).unwrap();
        let request = Request { head: &head, params: id.map(|id| ("id", id.to_string())).into_iter().collect(), body: body.into() };
        match method {
            "GET" => list(host),
            "POST" => save(&request, host),
            _ => remove(&request, host),
        }
    }

    fn prompt(id: &str, command: &str, old: Option<&str>) -> String {
        let old = old.map(|o| format!(r#""id":"{o}","#)).unwrap_or_default();
        format!(r#"{{{old}"prompt":{{"id":"{id}","command":"{command}","title":"t","text":"שלום","updatedAt":"2026-01-01T00:00:00.000Z"}}}}"#)
    }

    fn folder(name: &str) -> (PathBuf, FakeHost) {
        let dir = std::env::temp_dir().join(format!("kesherd-prompts-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        (dir, host)
    }

    #[test]
    fn saves_at_once_all_stay() {
        let (dir, host) = folder("many");
        std::fs::write(dir.join("prompts.json"), r#"[{"id":"old","command":"old","extra":1}]"#).unwrap();
        std::thread::scope(|scope| {
            for i in 0..24 {
                let host = &host;
                scope.spawn(move || {
                    let body = prompt(&format!("i{i}"), &format!("c{i}"), None);
                    // On a slow disk the lock wait can end first: the save is then left to the app, so ask again.
                    let mut status = call(host, "POST", None, &body).status;
                    for _ in 0..20 {
                        if status != 503 {
                            break;
                        }
                        status = call(host, "POST", None, &body).status;
                    }
                    assert_eq!(status, 200);
                });
            }
        });
        let items = read(&dir.join("prompts.json")).unwrap();
        assert_eq!(items.len(), 25);
        assert_eq!(items[0].write(), r#"{"id":"old","command":"old","extra":1}"#, "what it does not know stays");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn change_refuse_and_delete() {
        let (dir, host) = folder("change");
        assert_eq!(call(&host, "GET", None, "").body, r#"{"items":[]}"#);
        assert_eq!(call(&host, "POST", None, &prompt("a", "fix", None)).status, 200);
        assert_eq!(call(&host, "POST", None, &prompt("b", "fix", None)).status, 409);
        let changed = call(&host, "POST", None, &prompt("new", "fix2", Some("a")));
        assert!(changed.body.starts_with(r#"{"id":"a","command":"fix2""#), "{}", changed.body);
        assert!(call(&host, "POST", None, &prompt("c", "x", Some("gone"))).body.starts_with(r#"{"id":"c""#));
        assert_eq!(call(&host, "DELETE", Some("a"), "").status, 200);
        assert_eq!(read(&dir.join("prompts.json")).unwrap().len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_it_cannot_read_is_never_written() {
        let (dir, host) = folder("damaged");
        for damaged in ["", "[{\"id\":", "{}", "[null]", r#"[{"title":"\ud800"}]"#] {
            std::fs::write(dir.join("prompts.json"), damaged).unwrap();
            for (method, id) in [("GET", None), ("POST", None), ("DELETE", Some("a"))] {
                assert_eq!(call(&host, method, id, &prompt("a", "fix", None)).status, 503, "{damaged}");
            }
            assert_eq!(std::fs::read_to_string(dir.join("prompts.json")).unwrap(), damaged);
        }
        assert!(!dir.join("prompts.json.lock").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
