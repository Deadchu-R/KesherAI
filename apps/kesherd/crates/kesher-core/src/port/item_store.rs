//! The writes of the stores with one file an item (docs/KESHERD.md, "D2"): `GET`, `POST` and `DELETE /store/<kind>/:id`
//! for documents, sheets, decks and pages (K49), idea sessions (K52) and study courses (K55, K56). As `port/canvas.rs`: the app keeps every rule of an item and sends the
//! new text; this writes or deletes `<folder>/<id>.json` under its lock (`port/store_file.rs`).

use std::path::PathBuf;

use crate::api::{Host, Request, Response};
use crate::store_files::is_id;

use super::store_file::{read_at, remove_at, write_at, MAX_ITEM};
use super::Route;

/// One kind of item: its folder, its longest id, and whether only its user may read the files.
struct Kind {
    folder: &'static str,
    max_id: usize,
    private: bool,
}

const DOC: Kind = Kind { folder: "docs", max_id: 80, private: true };
const SHEET: Kind = Kind { folder: "sheets", max_id: 80, private: true };
const DECK: Kind = Kind { folder: "decks", max_id: 80, private: true };
const PAGE: Kind = Kind { folder: "pages", max_id: 64, private: false };
const IDEA: Kind = Kind { folder: "ideas", max_id: 64, private: false };
/// `study/<id>.json`. The other files of that folder (`_grades.json`, `plans.json`) are no course ids: see `file`.
const COURSE: Kind = Kind { folder: "study", max_id: 40, private: false };

macro_rules! routes {
    ($($kind:ident $pattern:literal),*) => {
        &[$(
            Route { method: "GET", pattern: $pattern, handle: |req, host| file(&$kind, req, host).map_or_else(Response::declined, |f| read_at(&f, MAX_ITEM)) },
            Route { method: "POST", pattern: $pattern, handle: |req, host| file(&$kind, req, host).map_or_else(Response::declined, |f| write_at(req, &f, $kind.private, MAX_ITEM)) },
            Route { method: "DELETE", pattern: $pattern, handle: |req, host| file(&$kind, req, host).map_or_else(Response::declined, |f| remove_at(&f)) },
        )*]
    };
}

pub(super) static ROUTES: &[Route] = routes!(DOC "/store/doc/:id", SHEET "/store/sheet/:id", DECK "/store/deck/:id", PAGE "/store/page/:id", IDEA "/store/idea/:id", COURSE "/store/course/:id");

/// An item's file, for an id its store allows.
fn file(kind: &Kind, req: &Request<'_>, host: &dyn Host) -> Option<PathBuf> {
    let id = req.param("id").filter(|id| is_id(id, kind.max_id))?;
    // The app's own rule for a course id (study.ts).
    if kind.folder == "study" && !(id.len() >= 8 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')) {
        return None;
    }
    Some(host.data_dir().filter(|d| d.is_dir())?.join(kind.folder).join(format!("{id}.json")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use crate::protocol;

    fn call(host: &FakeHost, method: &str, pattern: &str, id: &str, body: &str) -> Response {
        let head = protocol::parse_request(format!("{method} /x HTTP/1.1").as_bytes()).unwrap();
        let request = Request { head: &head, params: vec![("id", id.to_string())], body: body.into() };
        let route = ROUTES.iter().find(|r| r.method == method && r.pattern == pattern).unwrap();
        (route.handle)(&request, host)
    }

    #[test]
    fn a_course_route_reaches_no_plan_file() {
        let dir = std::env::temp_dir().join(format!("kesherd-course-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("study")).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        std::fs::write(dir.join("study/_grades.json"), "{}").unwrap();
        for id in ["_grades", "_removed", "plans", "..", "ABCDEFGH", "a_bcdefgh", "short", &"a".repeat(41)] {
            for method in ["GET", "POST", "DELETE"] {
                assert_eq!(call(&host, method, "/store/course/:id", id, r#"{"was":null,"text":"{}"}"#).status, 503, "{method} {id}");
            }
        }
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        assert_eq!(call(&host, "POST", "/store/course/:id", id, r#"{"was":null,"text":"{}"}"#).status, 200);
        assert_eq!(call(&host, "GET", "/store/course/:id", id, "").body, r#"{"text":"{}"}"#);
        assert_eq!(call(&host, "DELETE", "/store/course/:id", id, "").status, 200);
        assert_eq!(std::fs::read_dir(dir.join("study")).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn each_kind_writes_only_in_its_own_folder_by_a_plain_id() {
        let dir = std::env::temp_dir().join(format!("kesherd-item-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        let new = r#"{"was":null,"text":"{}"}"#;
        for (pattern, folder, max) in [("/store/doc/:id", "docs", 80), ("/store/sheet/:id", "sheets", 80), ("/store/deck/:id", "decks", 80), ("/store/page/:id", "pages", 64), ("/store/idea/:id", "ideas", 64)] {
            assert_eq!(call(&host, "POST", pattern, "a", new).status, 503, "no folder: the app makes it");
            std::fs::create_dir_all(dir.join(folder)).unwrap();
            assert_eq!(call(&host, "POST", pattern, "a", new).status, 200);
            assert_eq!(call(&host, "POST", pattern, "a", new).status, 409);
            assert_eq!(call(&host, "GET", pattern, "a", "").body, r#"{"text":"{}"}"#);
            for id in ["..", "a.json", "a/b", "", &"x".repeat(max + 1)] {
                for method in ["GET", "POST", "DELETE"] {
                    assert_eq!(call(&host, method, pattern, id, new).status, 503, "{method} {id}");
                }
            }
            assert_eq!(call(&host, "DELETE", pattern, "a", "").status, 200);
            assert_eq!(std::fs::read_dir(dir.join(folder)).unwrap().count(), 0, "no lock or temporary file left");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
