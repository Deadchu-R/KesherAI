//! The writes of the stores with one file an item (docs/KESHERD.md, "D2"): `GET`, `POST` and `DELETE /store/<kind>/:id`
//! for documents, sheets, decks and pages (K49) and idea sessions (K52). As `port/canvas.rs`: the app keeps every rule of an item and sends the
//! new text; this writes or deletes `<folder>/<id>.json` under its lock (`port/store_file.rs`).

use std::path::PathBuf;

use crate::api::{Host, Request, Response};
use crate::store_files::is_id;

use super::store_file::{read_at, remove_at, write_at};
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

macro_rules! routes {
    ($($kind:ident $pattern:literal),*) => {
        &[$(
            Route { method: "GET", pattern: $pattern, handle: |req, host| file(&$kind, req, host).map_or_else(Response::declined, |f| read_at(&f)) },
            Route { method: "POST", pattern: $pattern, handle: |req, host| file(&$kind, req, host).map_or_else(Response::declined, |f| write_at(req, &f, $kind.private)) },
            Route { method: "DELETE", pattern: $pattern, handle: |req, host| file(&$kind, req, host).map_or_else(Response::declined, |f| remove_at(&f)) },
        )*]
    };
}

pub(super) static ROUTES: &[Route] = routes!(DOC "/store/doc/:id", SHEET "/store/sheet/:id", DECK "/store/deck/:id", PAGE "/store/page/:id", IDEA "/store/idea/:id");

/// An item's file, for an id its store allows.
fn file(kind: &Kind, req: &Request<'_>, host: &dyn Host) -> Option<PathBuf> {
    let id = req.param("id").filter(|id| is_id(id, kind.max_id))?;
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
