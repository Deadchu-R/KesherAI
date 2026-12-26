//! `GET /api/personas` (K54): the saved personas, as `Personas.load` in packages/core/src/personas.ts reads
//! `personas.json`. Change both sides together. The answer is `{"personas": [...]}` in the file's order: the app sorts
//! them by name (its locale rules) and adds the ready-made templates, which stay in TypeScript. Saving and deleting
//! already go through `/store/file/personas` (`port/store_file.rs`), so the file keeps the app's format. A file that
//! cannot be read exactly, or an entry the app would read differently, is declined.

use crate::api::{Host, Json, Response};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/personas", handle: |_, host| list(host).unwrap_or_else(Response::declined) }];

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
}
