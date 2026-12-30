//! `GET /api/work/owner` and `POST /api/work/release` (UA-28): the app asks which work loops kesherd can run and hands
//! them over ([`crate::work::owner`]). Until [`crate::work::seated`] puts an [`Owner`] here both are left to the app.
//! Neither names a file or runs a program.

use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::api::{Host, Json, Request, Response};
use crate::work::now_ms;
use crate::work::owner::Owner;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/work/owner", handle: offer },
    Route { method: "POST", pattern: "/api/work/release", handle: release },
];

static SEATED: Mutex<Option<Owner>> = Mutex::new(None);

fn seated() -> MutexGuard<'static, Option<Owner>> {
    SEATED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Puts the owner behind the handlers; `None` takes it away.
pub(crate) fn seat(owner: Option<Owner>) {
    *seated() = owner;
}

/// Whether the seated owner lets kesherd run this loop now.
pub(crate) fn may_run(name: &str) -> bool {
    seated().as_ref().is_some_and(|owner| owner.may_run(name, now_ms()))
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
fn offer(_: &Request<'_>, _: &dyn Host) -> Response {
    offer_answer()
}

/// The handler of `POST /api/work/release`.
fn release(req: &Request<'_>, _: &dyn Host) -> Response {
    release_answer(&req.body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::work::owner::Lock;

    struct Free;

    impl Lock for Free {
        fn hold(&mut self) -> bool {
            true
        }
        fn let_go(&mut self) {}
    }

    fn says(answer: Response) -> (u16, String) {
        (answer.status, answer.body.clone())
    }

    #[test]
    fn nothing_seated_declines_and_a_seated_owner_takes_only_what_it_can() {
        seat(None);
        assert_eq!(says(offer_answer()).0, says(Response::declined()).0);
        assert_eq!(says(release_answer(br#"{"loops":["night-self-check"]}"#)).0, says(Response::declined()).0);
        seat(Some(Owner::new(Box::new(Free), vec!["night-self-check"])));
        assert_eq!(says(offer_answer()), (200, r#"{"loops":["night-self-check"]}"#.to_string()));
        assert_eq!(says(release_answer(br#"{"loops":["feeder","night-self-check"]}"#)), (200, r#"{"taken":["night-self-check"]}"#.to_string()));
        assert_eq!(says(release_answer(b"{}")).0, 400);
        seat(None);
    }
}
