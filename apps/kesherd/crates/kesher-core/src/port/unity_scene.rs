//! `GET /api/unity/scene` and `/api/unity/asset` (K69), and `/api/project-assets/prefab` (K99), as `unitySceneOf` and `unityAssetOf`
//! (packages/core/src/routes/unity-scene.ts, with [`crate::unity`]) read a project; read-only. Change both sides together.
//! Errors and unusual paths are left to the app, which says why.

use std::path::PathBuf;

use crate::api::{Request, Response};
use crate::unity;

use super::project_facts::normal;
use super::{inside_file, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/unity/scene", handle: |req, _| scene(req).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/unity/asset", handle: |req, _| asset(req).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/project-assets/prefab", handle: |req, _| prefab(req).unwrap_or_else(Response::declined) },
];

const KINDS: [&str; 8] = [".fbx", ".obj", ".glb", ".gltf", ".png", ".jpg", ".jpeg", ".webp"];
const MAX: u64 = 150 * 1024 * 1024;

/// The `project` query, when it is a Unity project's folder.
fn project(req: &Request<'_>) -> Option<PathBuf> {
    let dir = PathBuf::from(normal(&req.query("project").ok()??)?);
    (dir.is_absolute() && dir.join("Assets").exists() && dir.join("ProjectSettings").exists()).then_some(dir)
}

pub(super) fn scene(req: &Request<'_>) -> Option<Response> {
    let dir = project(req)?;
    let rel = req.query("scene").ok()??.replace('\\', "/");
    let lower = rel.to_ascii_lowercase();
    if !(lower.starts_with("assets/") || lower.starts_with("packages/")) || !lower.ends_with(".unity") {
        return None;
    }
    unity::project::scene_of(&dir, &rel).map(|answer| Response::ok(&answer))
}

/// `GET /api/project-assets/prefab`: a prefab read as a scene is. The app has found the project (named in
/// `x-kesher-folder`) and checked the path.
fn prefab(req: &Request<'_>) -> Option<Response> {
    let dir = super::folder(req).filter(|dir| dir.join("Assets").exists() && dir.join("ProjectSettings").exists())?;
    let rel = req.query("path").ok()??.replace('\\', "/");
    if !rel.starts_with("Assets/") || !rel.to_ascii_lowercase().ends_with(".prefab") {
        return None;
    }
    unity::project::scene_of(&dir, &rel).map(|answer| Response::ok(&answer))
}

pub(super) fn asset(req: &Request<'_>) -> Option<Response> {
    let dir = project(req)?;
    let rel = req.query("path").ok()??;
    let lower = rel.to_ascii_lowercase();
    if !rel.starts_with("Assets/") || !KINDS.iter().any(|kind| lower.ends_with(kind)) {
        return None;
    }
    let (real, meta) = inside_file(&dir, &rel)?;
    (meta.len() <= MAX).then(|| Response::file(real, "application/octet-stream", None))
}
