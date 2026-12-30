//! The autonomy loop's review list (`routes/autonomy.ts`) while kesherd runs the loop: `GET /api/autonomy`, Merge or
//! Close, "close all stale" and "plan now". The app checks who asks and only then forwards; here each answers only
//! while the app has handed the loop over, for the app's own data folder. The settings are not written here
//! (`PUT /api/autonomy/settings` stays with the app, the one writer of `config.json`).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use crate::api::{Host, Request, Response};
use crate::json::Value;
use crate::work::autonomy::Desk;

use super::{work_may_run, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/autonomy", handle: view },
    Route { method: "POST", pattern: "/api/autonomy/prs/:n/:action", handle: act },
    Route { method: "POST", pattern: "/api/autonomy/stale/close", handle: close_stale },
    Route { method: "POST", pattern: "/api/autonomy/plan-now", handle: plan_now },
];

type Seat = (PathBuf, Arc<dyn Desk>);

static SEATED: Mutex<Option<Seat>> = Mutex::new(None);

/// Puts the loop of this data folder behind the handlers; `None` takes it away.
pub(crate) fn seat(desk: Option<Seat>) {
    *SEATED.lock().unwrap_or_else(PoisonError::into_inner) = desk;
}

/// The seated loop, when it is this data folder's and kesherd's to run.
fn desk(host: &dyn Host, may: impl Fn(&str) -> bool) -> Result<Arc<dyn Desk>, Response> {
    let seated = SEATED.lock().unwrap_or_else(PoisonError::into_inner);
    match seated.as_ref() {
        Some((data, desk)) if host.data_dir().is_some_and(|asked| same_folder(asked, data)) && may("autonomy") => Ok(Arc::clone(desk)),
        _ => Err(Response::declined()),
    }
}

/// The same folder, however each side spells it.
fn same_folder(a: &Path, b: &Path) -> bool {
    a == b || matches!((std::fs::canonicalize(a), std::fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

fn answer(value: Result<Value, (u16, String)>) -> Response {
    match value {
        Ok(value) => Response { status: 200, body: value.write(), file: None, bytes: None },
        Err((status, why)) => Response::error(status, &why),
    }
}

fn view(_: &Request<'_>, host: &dyn Host) -> Response {
    desk(host, work_may_run).map_or_else(|declined| declined, |d| answer(Ok(d.view())))
}

/// The number and whether it is a merge, checked as the app checks them.
fn asked(req: &Request<'_>) -> Option<(f64, bool)> {
    let number = req.param("n")?.parse::<u32>().ok().filter(|n| *n > 0)?;
    let merge = match req.param("action")? {
        "merge" => true,
        "close" => false,
        _ => return None,
    };
    Some((f64::from(number), merge))
}

fn act(req: &Request<'_>, host: &dyn Host) -> Response {
    let Some((number, merge)) = asked(req) else { return Response::error(400, "Merge or close a PR by its number.") };
    desk(host, work_may_run).map_or_else(|declined| declined, |d| answer(d.act(number, merge)))
}

fn close_stale(_: &Request<'_>, host: &dyn Host) -> Response {
    let counts = |(closed, failed): (usize, usize)| Value::Obj(vec![("closed".into(), Value::number(closed as f64)), ("failed".into(), Value::number(failed as f64))]);
    desk(host, work_may_run).map_or_else(|declined| declined, |d| answer(d.close_stale().map(counts)))
}

fn plan_now(_: &Request<'_>, host: &dyn Host) -> Response {
    desk(host, work_may_run).map_or_else(|declined| declined, |d| answer(d.plan_now()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;

    struct Made;

    impl Desk for Made {
        fn view(&self) -> Value {
            Value::Obj(Vec::new())
        }
        fn act(&self, _: f64, _: bool) -> Result<Value, (u16, String)> {
            Err((404, "none".to_string()))
        }
        fn plan_now(&self) -> Result<Value, (u16, String)> {
            Ok(Value::Null)
        }
        fn close_stale(&self) -> Result<(usize, usize), (u16, String)> {
            Ok((0, 0))
        }
    }

    #[test]
    fn it_answers_only_a_handed_over_loop_for_its_own_data_folder() {
        let at = |dir: &str| FakeHost { data: Some(Path::new(dir).to_path_buf()), ..FakeHost::default() };
        seat(None);
        assert!(desk(&at("data"), |_| true).is_err());
        seat(Some((Path::new("data").to_path_buf(), Arc::new(Made))));
        assert!(desk(&at("data"), |_| true).is_ok());
        assert!(desk(&at("other"), |_| true).is_err() && desk(&at("data"), |_| false).is_err());
        seat(None);
    }
}
