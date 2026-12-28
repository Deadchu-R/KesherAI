//! `GET /api/games/inspect` (K67): the objects, components and values of one Unity or Godot file, read as
//! `readUnityInspector` / `readGodotInspector` of packages/core/src/game-inspector.ts read it; read-only. Change both
//! sides together. The app has found the project and checked the path before it asks
//! (packages/core/src/kesherd-game-inspect.ts); it adds the names of scripts and prefab sources, whether the editor is
//! open and the changes waiting. Anything read otherwise here is declined, so the app reads the file itself.

use std::fs::{self, File};
use std::io::Read;

use crate::api::{Host, Json, Request, Response};
use crate::game_inspect::{json, read_godot_inspector, read_unity_inspector};

use super::{inside_file, Route};

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/games/inspect", handle: |req, host| inspect(req, host).unwrap_or_else(Response::declined) }];

/// `MAX_BYTES` and `MAX_OBJECTS` of the app's route.
const MAX_BYTES: u64 = 30 * 1024 * 1024;
const MAX_OBJECTS: usize = 3000;

fn inspect(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = super::folder(req)?;
    let engine = req.query("engine").ok()??;
    let rel = req.query("path").ok()??;
    let read = match engine.as_str() {
        "unity" if rel.starts_with("Assets/") => read_unity_inspector,
        "godot" => read_godot_inspector,
        _ => return None,
    };
    // An inspectable kind, not hidden, and the file itself not a link (`inspectPath` and `realInside`).
    let kinds = super::games::kinds(&engine)?;
    let kind = rel.rsplit_once('.')?.1.to_ascii_lowercase();
    if !kinds.contains(&kind.as_str()) || rel.split('/').any(|part| part.starts_with('.')) || fs::symlink_metadata(root.join(&rel)).ok()?.is_symlink() {
        return None;
    }
    let (real, meta) = inside_file(&root, &rel)?;
    if meta.len() > MAX_BYTES {
        return None;
    }
    // Capped again while reading: the file may grow. Text that is not UTF-8 is the app's to read.
    let mut bytes = Vec::new();
    File::open(real).ok()?.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_BYTES {
        return None;
    }
    let mut objects = read(std::str::from_utf8(&bytes).ok()?).ok()?;
    let truncated = objects.len() > MAX_OBJECTS;
    objects.truncate(MAX_OBJECTS);
    let mut answer = vec![("objects".to_string(), json(objects))];
    if truncated {
        answer.push(("truncated".to_string(), Json::Bool(true)));
    }
    Some(Response::ok(&Json::Obj(answer)))
}
