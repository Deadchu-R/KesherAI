//! `GET /api/unity/scripts` (K66), as `listUnityScripts` of packages/core/src/game-projects.ts answers it; read-only.
//! Change both sides together. The app names the project it works on in `x-kesher-folder`.

use std::time::{Duration, Instant};

use crate::api::{Host, Json, Request, Response};
use crate::games::projects::list_unity_scripts;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/unity/scripts", handle: |req, host| scripts(req, host).unwrap_or_else(Response::declined) }];

/// Less than the app waits, so a walk the app gave up on does not go on.
const MAX_TIME: Duration = Duration::from_secs(4);

fn scripts(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let project = super::folder(req)?;
    let (scripts, folders, partial) = list_unity_scripts(&project, Instant::now() + MAX_TIME)?;
    Some(Response::ok(&Json::Obj(vec![
        ("scripts".into(), Json::Arr(scripts.into_iter().map(Json::text).collect())),
        ("folders".into(), Json::number(folders as f64)),
        ("partial".into(), Json::Bool(partial)),
    ])))
}
