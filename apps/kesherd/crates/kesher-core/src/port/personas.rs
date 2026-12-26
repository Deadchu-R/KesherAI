//! `GET /api/personas` and `DELETE /api/personas/:id` (K54): the saved personas, as `Personas.load` and `remove` in
//! packages/core/src/personas.ts read and change `personas.json`. Change both sides together. The answer is
//! `{"personas": [...]}` in the file's order: the app sorts them by name (its locale rules) and adds the ready-made
//! templates, which stay in TypeScript. A save (its field cleaning stays in `Personas.save`) goes through
//! `/store/file/personas` (`port/store_file.rs`). A file that cannot be read exactly, or an entry the app would read
//! differently, is declined.

use crate::api::{Host, Json, Request, Response};
use crate::owned::FileLock;
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/personas", handle: |_, host| list(host).unwrap_or_else(Response::declined) },
    Route { method: "DELETE", pattern: "/api/personas/:id", handle: remove },
];

/// `DELETE /api/personas/:id` as `Personas.remove` does it: every entry but the ones with that id stays (the unknown
/// ones too), and the file is written as `JSON.stringify(list, null, 2)`. Answers `{"ok":true}`, also for an id that is
/// not there. A file that cannot be read exactly is declined and left as it is.
fn remove(request: &Request<'_>, host: &dyn Host) -> Response {
    let Some(id) = request.param("id") else { return Response::declined() };
    let Some(file) = host.data_dir().filter(|d| d.is_dir()).map(|d| d.join("personas.json")) else { return Response::declined() };
    let Some(lock) = FileLock::take(&file) else { return Response::declined() };
    let mut entries = match std::fs::symlink_metadata(&file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Ok(meta) if meta.is_file() => match parse_json(&file) {
            Some(Json::Arr(entries)) if entries.iter().all(|e| matches!(e, Json::Obj(_) | Json::Null)) => entries,
            _ => return Response::declined(),
        },
        _ => return Response::declined(),
    };
    entries.retain(|e| e.get("id").and_then(Json::as_str) != Some(id));
    match lock.replace(Json::Arr(entries).write_pretty().as_bytes()) {
        Ok(()) => Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true))])),
        Err(_) => Response::declined(),
    }
}

/// A non-empty text member (the app keeps an entry only when `id` and `name` are truthy).
fn named(entry: &Json, key: &str) -> Option<bool> {
    match entry.get(key) {
        None | Some(Json::Null) => Some(false),
        Some(Json::Str(s)) => Some(!s.is_empty()),
        Some(_) => None,
    }
}

/// The entries the app keeps; `None` for one whose id or name it would judge otherwise than by being text.
fn kept(entries: Vec<Json>) -> Option<Vec<Json>> {
    let mut out = Vec::new();
    for entry in entries {
        match &entry {
            Json::Null => {}
            Json::Obj(_) => {
                if named(&entry, "id")? && named(&entry, "name")? {
                    out.push(entry);
                }
            }
            _ => return None,
        }
    }
    Some(out)
}

fn list(host: &dyn Host) -> Option<Response> {
    let file = host.data_dir().filter(|d| d.is_dir())?.join("personas.json");
    let personas = match std::fs::symlink_metadata(&file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Ok(_) => match parse_json(&file)? {
            Json::Arr(entries) => kept(entries)?,
            _ => return None,
        },
        Err(_) => return None,
    };
    Some(Response::ok(&Json::Obj(vec![("personas".into(), Json::Arr(personas))])))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{FakeHost, Request};
    use crate::protocol;

    fn get(host: &FakeHost) -> Response {
        let head = protocol::parse_request(b"GET /api/personas HTTP/1.1").unwrap();
        let request = Request { head: &head, params: vec![], body: "".into() };
        (ROUTES[0].handle)(&request, host)
    }

    #[test]
    fn the_file_s_personas_come_without_the_entries_the_app_drops() {
        let dir = std::env::temp_dir().join(format!("kesherd-personas-route-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        assert_eq!(get(&host).body, r#"{"personas":[]}"#, "no file");
        let file = dir.join("personas.json");
        std::fs::write(&file, "[\n  {\"id\": \"b\", \"name\": \"Zed\", \"instructions\": \"x\"},\n  null,\n  {\"id\": \"\", \"name\": \"No id\"},\n  {\"id\": \"a\", \"name\": \"שלום\"}\n]").unwrap();
        assert_eq!(get(&host).body, r#"{"personas":[{"id":"b","name":"Zed","instructions":"x"},{"id":"a","name":"שלום"}]}"#);
        for odd in ["{\"damaged", "{}", "[1]", "[{\"id\": 5, \"name\": \"n\"}]"] {
            std::fs::write(&file, odd).unwrap();
            assert_eq!(get(&host).status, 503, "{odd}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn delete(host: &FakeHost, id: &str) -> Response {
        let head = protocol::parse_request(b"DELETE /api/personas/x HTTP/1.1").unwrap();
        let request = Request { head: &head, params: vec![("id", id.to_string())], body: "".into() };
        (ROUTES[1].handle)(&request, host)
    }

    #[test]
    fn a_delete_keeps_the_other_entries_and_the_app_s_format() {
        let dir = std::env::temp_dir().join(format!("kesherd-personas-delete-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        let file = dir.join("personas.json");
        assert_eq!(delete(&host, "a").body, r#"{"ok":true}"#, "no file");
        std::fs::write(&file, "[{\"id\":\"a\",\"name\":\"A\"},null,{\"id\":\"b\",\"name\":\"שלום\",\"starters\":[\"x\"]}]").unwrap();
        assert_eq!(delete(&host, "a").status, 200);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "[\n  null,\n  {\n    \"id\": \"b\",\n    \"name\": \"שלום\",\n    \"starters\": [\n      \"x\"\n    ]\n  }\n]");
        for odd in ["{\"damaged", "{}", "[1]"] {
            std::fs::write(&file, odd).unwrap();
            assert_eq!(delete(&host, "a").status, 503, "{odd}");
            assert_eq!(std::fs::read_to_string(&file).unwrap(), odd, "left as it was");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
