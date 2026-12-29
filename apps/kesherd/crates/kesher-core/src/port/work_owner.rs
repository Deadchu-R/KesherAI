//! `GET /api/work/owner` and `POST /api/work/release` (UA-28): the app asks which work loops kesherd can run and hands
//! them over ([`crate::work::owner`]). Only the app on this computer may: it names itself as `pc` in [`BY`], a header it
//! writes itself. With nothing seated ([`crate::work::seat`]) both decline, and the app keeps every loop.

use crate::api::{Host, Json, Request, Response};
use crate::work::now_ms;
use crate::work::seat::seated;

use super::task_engine::BY;
use super::{header_text, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/work/owner", handle: offer },
    Route { method: "POST", pattern: "/api/work/release", handle: release },
];

const NOT_HERE: &str = "Only the app on this computer calls this.";

fn here(req: &Request<'_>) -> bool {
    header_text(req.head, BY).as_deref() == Some("pc")
}

fn names(key: &str, list: Vec<&str>) -> Response {
    Response::ok(&Json::Obj(vec![(key.into(), Json::Arr(list.into_iter().map(Json::text).collect()))]))
}

/// The loops kesherd can run now. Declined while nothing is seated, so the app keeps them all.
fn offer_answer() -> Response {
    seated().as_mut().map_or_else(Response::declined, |owner| names("loops", owner.offer()))
}

/// `{"loops": [...]}`: hands them over or renews them; answers `{"taken": [...]}`.
fn release_answer(body: &[u8]) -> Response {
    let asked = std::str::from_utf8(body).ok().and_then(Json::parse);
    let Some(Json::Arr(loops)) = asked.as_ref().and_then(|b| b.get("loops")) else { return Response::error(400, "loops is a list") };
    let loops: Vec<&str> = loops.iter().filter_map(Json::as_str).collect();
    seated().as_mut().map_or_else(Response::declined, |owner| names("taken", owner.release(&loops, now_ms())))
}

/// The handler of `GET /api/work/owner`.
fn offer(req: &Request<'_>, _: &dyn Host) -> Response {
    if here(req) { offer_answer() } else { Response::error(403, NOT_HERE) }
}

/// The handler of `POST /api/work/release`.
fn release(req: &Request<'_>, _: &dyn Host) -> Response {
    if here(req) { release_answer(&req.body) } else { Response::error(403, NOT_HERE) }
}
