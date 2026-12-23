//! `GET /api/canvases` and `/api/canvases/:id` (K50), as packages/core/src/routes/canvas.ts answers them from the
//! canvases folder (canvas.ts `CanvasStore`); read-only. Change both sides together. Anything else is declined.

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{is_id, newest_first, read_folder, read_json};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/canvases", handle: |_, host| list(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/canvases/:id", handle: |req, host| item(req, host).unwrap_or_else(Response::declined) },
];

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
