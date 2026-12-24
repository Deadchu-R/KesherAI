//! `GET /api/games/checkpoints` (K146), as the route in packages/core/src/routes/games.ts lists a game project's
//! checkpoints; read-only, `index.json` of the store is only read. The app checks the project against the ones found on
//! this computer, then names the store's folder in `x-kesher-folder`, the project's path in `x-kesher-project` (none:
//! all projects) and its saved limits in `x-kesher-limits`. Change both sides together. An index entry that is not
//! written the way the app writes it is declined.

use crate::api::{Json, Request, Response};
use crate::games::checkpoints::{Checkpoints, DEFAULT_LIMITS};
use crate::protocol;

use super::{header_path, Route};

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/games/checkpoints", handle: |req, _| list(req).unwrap_or_else(Response::declined) }];

/// The most the app lists.
const LIMIT: usize = 200;

fn text(v: &Json, key: &str) -> Option<String> {
    v.get(key)?.as_str().map(str::to_string)
}

/// A number as JavaScript writes it back.
fn number(v: Option<&Json>) -> Option<Json> {
    match v? {
        Json::Num(_) => Some(Json::number(v?.as_f64()?)),
        _ => None,
    }
}

/// `truthy`: whether a flag is set; `None` for a spelling the app would treat otherwise.
fn flag(v: Option<&Json>, string_flag: bool) -> Option<bool> {
    match v {
        None | Some(Json::Null) | Some(Json::Bool(false)) => Some(false),
        Some(Json::Bool(true)) => Some(true),
        Some(Json::Str(s)) if string_flag => Some(!s.is_empty()),
        _ => None,
    }
}

/// `cpView` of games.ts.
fn view(c: &Json) -> Option<Json> {
    let mut out = Vec::new();
    for key in ["id", "engine", "name", "project", "source", "label", "at"] {
        out.push((key.to_string(), Json::text(text(c, key)?)));
    }
    match c.get("chatId") {
        None | Some(Json::Null) => {}
        Some(Json::Str(s)) => {
            if !s.is_empty() {
                out.push(("chatId".into(), Json::text(s.as_str())));
            }
        }
        Some(_) => return None,
    }
    let Some(Json::Arr(files)) = c.get("files") else { return None };
    let mut list = Vec::new();
    for f in files {
        let mut m = vec![("rel".to_string(), Json::text(text(f, "rel")?)), ("size".to_string(), number(f.get("size"))?)];
        if !flag(f.get("blob"), true)? {
            m.push(("added".into(), Json::Bool(true)));
        }
        if flag(f.get("skipped"), false)? {
            m.push(("skipped".into(), Json::Bool(true)));
        }
        list.push(Json::Obj(m));
    }
    out.push(("files".into(), Json::Arr(list)));
    Some(Json::Obj(out))
}

fn list(req: &Request<'_>) -> Option<Response> {
    let dir = header_path(req.head, "x-kesher-folder")?;
    let limits = protocol::form_decode(&req.head.header("x-kesher-limits")?.replace('+', "%2B")).and_then(|t| Json::parse(&t))?;
    if !matches!(limits, Json::Obj(_)) {
        return None;
    }
    let project = match req.head.header("x-kesher-project") {
        Some(_) => {
            let p = header_path(req.head, "x-kesher-project")?;
            // Lower-casing is the app's own (`toLowerCase`); beyond ASCII the two may differ.
            let text = p.to_str().filter(|s| s.is_ascii())?.to_string();
            Some(text)
        }
        None => None,
    };
    let id = String::new;
    let now = || (String::new(), 0.0);
    let store = Checkpoints { dir, limits: DEFAULT_LIMITS, id: &id, now: &now };
    if project.is_some() && !all_ascii(&store) {
        return None;
    }
    let all = store.list(project.as_deref());
    let (count, bytes) = store.usage();
    let shown: Option<Vec<Json>> = all.iter().take(LIMIT).map(view).collect();
    Some(Response::ok(&Json::Obj(vec![
        ("checkpoints".into(), Json::Arr(shown?)),
        ("bytes".into(), Json::number(bytes)),
        ("count".into(), Json::number(count as f64)),
        ("limits".into(), limits),
    ])))
}

/// Every project in the index is plain ASCII, so lower-casing agrees with the app's.
fn all_ascii(store: &Checkpoints<'_>) -> bool {
    store.list(None).iter().all(|c| c.get("project").and_then(Json::as_str).is_some_and(|p| p.is_ascii()))
}
