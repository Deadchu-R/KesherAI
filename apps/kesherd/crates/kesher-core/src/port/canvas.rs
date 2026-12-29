//! `GET /api/canvases` and `/api/canvases/:id` (K50), as packages/core/src/routes/canvas.ts answers them from the
//! canvases folder (canvas.ts `CanvasStore`). Change both sides together. Anything else is declined.
//!
//! The writes are `/store/canvas/:id` (docs/KESHERD.md, "D2"): the app keeps every rule of a canvas and sends the new
//! text; kesherd writes or deletes `canvases/<id>.json` under its lock, as `port/store_file.rs` does.

use std::path::PathBuf;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{is_id, newest_first, read_folder, read_json};

use super::store_file::{read_at, remove_at, write_at, MAX_ITEM};
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/canvases", handle: |_, host| list(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/canvases/:id", handle: |req, host| item(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/store/canvas/:id", handle: |req, host| file(req, host).map_or_else(Response::declined, |f| read_at(&f, MAX_ITEM)) },
    Route { method: "POST", pattern: "/store/canvas/:id", handle: |req, host| file(req, host).map_or_else(Response::declined, |f| write_at(req, &f, true, MAX_ITEM)) },
    Route { method: "DELETE", pattern: "/store/canvas/:id", handle: |req, host| file(req, host).map_or_else(Response::declined, |f| remove_at(&f)) },
];

/// A canvas's file, for an id the store allows.
fn file(req: &Request<'_>, host: &dyn Host) -> Option<PathBuf> {
    let id = req.param("id").filter(|id| is_id(id, 80))?;
    Some(host.data_dir().filter(|d| d.is_dir())?.join("canvases").join(format!("{id}.json")))
}

/// A canvas with all three members the store would otherwise fill in (`elements`, `pending`, `rev`).
fn whole(d: &Json) -> bool {
    matches!((d.get("elements"), d.get("pending"), d.get("rev")), (Some(Json::Arr(_)), Some(Json::Arr(_)), Some(Json::Num(_))))
}

/// The shapes the list counts: not the deleted ones, texts or arrows, and the waiting ones but arrows.
fn shapes(d: &Json) -> Option<usize> {
    let of = |name: &str| match d.get(name) {
        Some(Json::Arr(items)) if items.iter().all(|e| matches!(e, Json::Obj(_))) => Some(items),
        _ => None,
    };
    let mut n = 0;
    for e in of("elements")? {
        let deleted = match e.get("isDeleted") {
            None | Some(Json::Null) => false,
            Some(Json::Bool(b)) => *b,
            Some(_) => return None,
        };
        let kind = e.get("type").and_then(Json::as_str);
        n += usize::from(!deleted && kind != Some("text") && kind != Some("arrow"));
    }
    Some(n + of("pending")?.iter().filter(|p| p.get("type").and_then(Json::as_str) != Some("arrow")).count())
}

fn summary(d: &Json) -> Option<Json> {
    let text = |name: &str| d.get(name)?.as_str().map(|s| (name.to_string(), Json::text(s)));
    if !whole(d) {
        return None;
    }
    let mut out = vec![text("id")?, text("title")?];
    match d.get("convId") {
        None => {}
        Some(Json::Str(s)) if s.is_empty() => {}
        Some(Json::Str(_)) => out.push(text("convId")?),
        Some(_) => return None,
    }
    out.push(("shapes".into(), Json::number(shapes(d)? as f64)));
    out.push(text("updatedAt")?);
    Some(Json::Obj(out))
}

fn list(host: &dyn Host) -> Option<Response> {
    let mut items = read_folder(&host.data_dir()?.join("canvases"), 80)?;
    newest_first(&mut items)?;
    let shown = items.iter().map(summary).collect::<Option<_>>()?;
    Some(Response::ok(&Json::Obj(vec![("canvases".into(), Json::Arr(shown))])))
}

fn item(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let id = req.param("id").filter(|id| is_id(id, 80))?;
    let canvas = read_json(&host.data_dir()?.join("canvases").join(format!("{id}.json")))?;
    whole(&canvas).then(|| Response::ok(&canvas))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use crate::protocol;

    fn call(host: &FakeHost, method: &str, id: &str, body: &str) -> Response {
        let head = protocol::parse_request(format!("{method} /store/canvas/{id} HTTP/1.1").as_bytes()).unwrap();
        let request = Request { head: &head, params: vec![("id", id.to_string())], body: body.into() };
        let route = ROUTES.iter().find(|r| r.method == method && r.pattern == "/store/canvas/:id").unwrap();
        (route.handle)(&request, host)
    }

    #[test]
    fn a_canvas_is_written_read_and_deleted_only_by_a_plain_id() {
        let dir = std::env::temp_dir().join(format!("kesherd-canvas-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        let new = r#"{"was":null,"text":"{\"id\":\"a\"}"}"#;
        assert_eq!(call(&host, "POST", "a", new).status, 503, "no canvases folder: the app makes it");
        std::fs::create_dir_all(dir.join("canvases")).unwrap();
        assert_eq!(call(&host, "POST", "a", new).status, 200);
        assert_eq!(call(&host, "POST", "a", new).status, 409);
        assert_eq!(call(&host, "GET", "a", "").body, r#"{"text":"{\"id\":\"a\"}"}"#);
        for id in ["..", "a.json", "a/b", ""] {
            for method in ["GET", "POST", "DELETE"] {
                assert_eq!(call(&host, method, id, new).status, 503, "{method} {id}");
            }
        }
        std::fs::create_dir_all(dir.join("canvases").join("folder.json")).unwrap();
        assert_eq!(call(&host, "DELETE", "folder", "").status, 503);
        assert_eq!(call(&host, "DELETE", "a", "").status, 200);
        assert_eq!(call(&host, "DELETE", "a", "").status, 200, "already gone");
        assert_eq!(std::fs::read_dir(dir.join("canvases")).unwrap().count(), 1, "no lock or temporary file left");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
