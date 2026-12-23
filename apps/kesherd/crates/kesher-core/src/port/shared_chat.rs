//! `GET /api/shares` and `/api/conversations/:id/share` (K44), as packages/core/src/routes/shares.ts answers them from
//! `shares.json` (shares.ts `ShareStore`); read-only. Change both sides together. The public page `/s/:token` counts
//! its views and stays in the app. Anything else is declined.

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{newest_first, read_json};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/shares", handle: |_, host| list(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/conversations/:id/share", handle: |req, host| of_chat(req, host).unwrap_or_else(Response::declined) },
];

/// The shares, newest first. A missing file is none.
fn shares(host: &dyn Host) -> Option<Vec<Json>> {
    let file = host.data_dir()?.join("shares.json");
    if matches!(std::fs::metadata(&file), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
        return Some(Vec::new());
    }
    let Json::Arr(mut all) = read_json(&file)? else { return None };
    newest_first(&mut all)?;
    Some(all)
}

/// A share as the owner sees it: the messages counted, the token only in the link.
fn shown(share: &Json) -> Option<Json> {
    let Json::Obj(members) = share else { return None };
    let token = share.get("token")?.as_str()?;
    let Json::Arr(messages) = share.get("messages")? else { return None };
    share.get("convId")?.as_str()?;
    if share.get("path").is_some() {
        return None;
    }
    let mut out: Vec<_> = members
        .iter()
        .filter(|(k, _)| k != "token")
        .map(|(k, v)| (k.clone(), if k == "messages" { Json::number(messages.len() as f64) } else { v.clone() }))
        .collect();
    out.push(("path".into(), Json::text(format!("/s/{token}"))));
    Some(Json::Obj(out))
}

fn list(host: &dyn Host) -> Option<Response> {
    let all = shares(host)?.iter().map(shown).collect::<Option<_>>()?;
    Some(Response::ok(&Json::Obj(vec![("shares".into(), Json::Arr(all))])))
}

fn of_chat(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let id = req.param("id")?;
    let share = match shares(host)?.iter().find(|s| s.get("convId").and_then(Json::as_str) == Some(id)) {
        Some(share) => shown(share)?,
        None => Json::Null,
    };
    Some(Response::ok(&Json::Obj(vec![("share".into(), share)])))
}
