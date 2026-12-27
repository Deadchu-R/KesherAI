//! `GET /api/study/avatar` (K58), as packages/core/src/routes/study.ts answers it from `study/avatar/meta.json` and the
//! size of `clip.webm`; read-only. The app is the only writer of both files. It declines whatever the app could answer
//! otherwise: a `meta.json` not in the form the app writes, a saved time that is not a whole number, or a clip with no
//! saved time (the app then sends the file's own, with fractions). Change both sides together.
//!
//! The other avatar routes stay in the app: the upload is larger than [`super::MAX_BODY`], so accept and delete stay with
//! it as the writer of these files; the video is played with `Range` requests; the mode is held in the app's memory; the
//! camera and lip sync are live programs; a watched video is added to a file that many study actions write.

use std::io::ErrorKind;

use crate::api::{Host, Json, Response};
use crate::store_files::read_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/study/avatar", handle: |_, host| state(host).unwrap_or_else(Response::declined) }];

/// The largest whole number JavaScript keeps exactly.
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;

/// Whether the warning was accepted and the clip's size and time; `None` to decline.
fn state(host: &dyn Host) -> Option<Response> {
    let dir = host.data_dir()?.join("study").join("avatar");
    let meta_file = dir.join("meta.json");
    let meta = match std::fs::metadata(&meta_file) {
        Err(e) if e.kind() == ErrorKind::NotFound => Json::Obj(Vec::new()),
        _ => read_json(&meta_file).filter(|v| matches!(v, Json::Obj(_)))?,
    };
    let clip = match std::fs::metadata(dir.join("clip.webm")) {
        Err(e) if e.kind() == ErrorKind::NotFound => Json::Null,
        Ok(found) if found.is_file() => {
            let at = meta.get("at").filter(|v| matches!(v, Json::Num(_)) && v.as_f64().is_some_and(|n| n.fract() == 0.0 && n.abs() <= MAX_SAFE))?;
            Json::Obj(vec![("size".into(), Json::number(found.len() as f64)), ("at".into(), at.clone())])
        }
        _ => return None,
    };
    // `!!meta.accepted`
    let accepted = match meta.get("accepted") {
        None | Some(Json::Null) => false,
        Some(Json::Bool(b)) => *b,
        Some(n @ Json::Num(_)) => n.as_f64().is_some_and(|n| n != 0.0),
        Some(Json::Str(s)) => !s.is_empty(),
        Some(Json::Arr(_) | Json::Obj(_)) => true,
    };
    Some(Response::ok(&Json::Obj(vec![("accepted".into(), Json::Bool(accepted)), ("clip".into(), clip)])))
}
