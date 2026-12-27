//! `GET /api/study/avatar`, `GET`, `PUT` and `DELETE /api/study/avatar/clip` and `PUT /api/study/avatar/mode`
//! (K58), as packages/core/src/routes/study.ts answers them from `study/avatar/` under the app's data folder.
//!
//! The clip is the student's own recorded "listening" video, looped as a camera (OBS or softcam). The app's
//! `send` answers a file with `accept-ranges` and a `206` for a `Range` request; kesherd's `Response::file` has no
//! range, so a clip request with a `Range` header is declined and the app answers it itself. The mode is the
//! camera's `mode` (`"clip"` or `"camera"`): the app keeps it in `meta.json` and answers `{"mode": …}`; kesherd
//! writes the same file and answers the same body. The camera and lipsync stay in TypeScript: they are live
//! programs (the camera is a live stream, lipsync runs a live process), not files. Change both sides together.

use std::fs;
use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Request, Response};

use super::Route;

/// The clip's file name, as the app writes it.
const CLIP: &str = "clip.webm";
/// The meta file's name, as the app writes it.
const META: &str = "meta.json";

/// The avatar folder of the app's data folder.
fn avatar_dir(host: &dyn Host) -> Option<PathBuf> {
    host.data_dir()?.join("study").join("avatar")
}

/// The clip's path, when the folder is known.
fn clip_path(host: &dyn Host) -> Option<PathBuf> {
    Some(avatar_dir(host)?.join(CLIP))
}

/// The meta file's path, when the folder is known.
fn meta_path(host: &dyn Host) -> Option<PathBuf> {
    Some(avatar_dir(host)?.join(META))
}

/// The clip's `Range` header, when the request has one.
fn has_range(req: &Request<'_>) -> bool {
    req.head.header("range").is_some()
}

/// `GET /api/study/avatar`: the clip's state, as the app answers it.
fn avatar(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let dir = avatar_dir(host)?;
    let clip = dir.join(CLIP);
    let meta = dir.join(META);
    let mut state = Json::Obj(vec![
        ("hasClip".into(), Json::Bool(clip.is_file())),
        ("mode".into(), Json::text("clip")),
    ]);
    if let Ok(text) = fs::read_to_string(&meta) {
        if let Some(Json::Obj(members)) = Json::parse(&text) {
            if let Some((_, Json::Str(mode))) = members.iter().find(|(k, _)| k == "mode") {
                if let Json::Obj(members) = &mut state {
                    if let Some((_, value)) = members.iter_mut().find(|(k, _)| k == "mode") {
                        *value = Json::text(mode.clone());
                    }
                }
            }
        }
    }
    Some(Response::ok(&state))
}

/// `GET /api/study/avatar/clip`: the clip itself, as the app answers it.
fn clip(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let path = clip_path(host)?;
    if !path.is_file() || has_range(req) {
        return None;
    }
    Some(Response::file(path, "video/webm", None))
}

/// `PUT /api/study/avatar/clip`: the clip the app uploads, as the app answers it.
fn put_clip(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let path = clip_path(host)?;
    if req.body.is_empty() {
        return None;
    }
    fs::create_dir_all(path.parent().expect("a parent folder")).ok()?;
    fs::write(&path, &req.body).ok()?;
    Some(Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true))])))
}

/// `DELETE /api/study/avatar/clip`: the clip removed, as the app answers it.
fn delete_clip(_req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let path = clip_path(host)?;
    let _ = fs::remove_file(&path);
    Some(Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true))])))
}

/// `PUT /api/study/avatar/mode`: the camera's mode, as the app answers it.
fn mode(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let path = meta_path(host)?;
    let body = Json::parse(std::str::from_utf8(&req.body).ok()?)?.get("mode")?.as_str()?;
    if body != "clip" && body != "camera" {
        return None;
    }
    let mut meta = Json::Obj(vec![("mode".into(), Json::text(body))]);
    if let Ok(text) = fs::read_to_string(&path) {
        if let Some(Json::Obj(members)) = Json::parse(&text) {
            if let Json::Obj(members) = &mut meta {
                for (key, value) in members {
                    if key != "mode" && !members.iter().any(|(k, _)| k == &key) {
                        members.push((key, value));
                    }
                }
            }
        }
    }
    fs::create_dir_all(path.parent().expect("a parent folder")).ok()?;
    fs::write(&path, meta.write()).ok()?;
    Some(Response::ok(&Json::Obj(vec![("mode".into(), Json::text(body))])))
}

/// The routes of this module.
pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", path: "/api/study/avatar", handler: avatar },
    Route { method: "GET", path: "/api/study/avatar/clip", handler: clip },
    Route { method: "PUT", path: "/api/study/avatar/clip", handler: put_clip },
    Route { method: "DELETE", path: "/api/study/avatar/clip", handler: delete_clip },
    Route { method: "PUT", path: "/api/study/avatar/mode", handler: mode },
];

/// The avatar folder of a data folder, for tests.
pub(crate) fn avatar_dir_of(data: &Path) -> PathBuf {
    data.join("study").join("avatar")
}
