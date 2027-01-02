//! `POST /api/connectors/sign-ins` (CX3.2, RUST_DECISIONS 8): the app hands over its connector sign-ins, asks for a
//! renewal, takes back what changed and says Stop (`oauth/link.rs`; the app's side is packages/core/src/
//! kesherd-signins.ts). Tokens are in memory only.
//!
//! For the app alone: kesherd's own token over loopback, never a browser (`server.rs` refuses an `Origin`), never a
//! request that says it was forwarded, and the app must not forward it (`RUST_FORWARDS`). Handing over, renewing and
//! taking back (the only answer with tokens) also need this process to hold `connectors.owner`, which the app takes only
//! when kesherd does all of the group's work. `signOut` and `stop` only drop what is held, so they need no lock.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use crate::api::{Host, Json, Request, Response};
use crate::oauth::flow::PublicWeb;
use crate::oauth::link;
use crate::oauth::refresh::{system_now, Refresher};
use crate::oauth::tokens::Holder;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/connectors/sign-ins", handle: command }];

/// What a relay or a proxy adds: the app asks directly and sends none.
const FORWARDED: [&str; 4] = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip"];

type Refreshers = HashMap<PathBuf, Arc<Refresher<PublicWeb>>>;

/// The sign-ins this process holds, by data folder.
static HELD: Mutex<Option<Refreshers>> = Mutex::new(None);

fn refresher(data: PathBuf) -> Arc<Refresher<PublicWeb>> {
    let mut all = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    let entry = all.get_or_insert_with(HashMap::new).entry(data);
    Arc::clone(entry.or_insert_with(|| Arc::new(Refresher::new(Arc::new(Holder::default()), PublicWeb, system_now))))
}

fn command(request: &Request<'_>, host: &dyn Host) -> Response {
    if FORWARDED.iter().any(|h| request.head.header(h).is_some()) {
        return Response::error(403, "only KesherAI on this computer");
    }
    let Some(data) = super::connectors_owner::folder(host) else { return Response::declined() };
    let bad = || Response::error(400, "not a sign-in command");
    let Some((text, body)) = std::str::from_utf8(&request.body).ok().and_then(|t| Some((t, Json::parse(t)?))) else { return bad() };
    let Some(op) = body.get("op").and_then(Json::as_str) else { return bad() };
    if !matches!(op, "signOut" | "stop") && !super::connectors_owner::holds(&data) {
        return Response::declined();
    }
    let refresher = refresher(data);
    if op == "renew" {
        let text = |key: &str| body.get(key).and_then(Json::as_str).filter(|v| !v.is_empty());
        let Some(id) = text("id") else { return bad() };
        // Waits for the sign-in service; no lock is held meanwhile.
        let renewed = refresher.renew(id, text("stale"));
        let held = refresher.holder().get(id).is_some();
        return Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true)), ("held".into(), Json::Bool(held)), ("renewed".into(), Json::Bool(renewed))]));
    }
    match link::handle(refresher.holder(), text) {
        Ok(answer) => Json::parse(&answer).map_or_else(Response::declined, |a| Response::ok(&a)),
        Err(why) => Response::error(400, why),
    }
}
