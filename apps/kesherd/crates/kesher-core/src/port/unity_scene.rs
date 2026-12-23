//! `GET /api/unity/asset` (K69), as `unityAssetOf` (packages/core/src/routes/unity-scene.ts) sends a model file or a
//! picture of a project; read-only. Change both sides together. Errors are left to the app, which says why.

use crate::api::{Host, Request, Response};

use super::project_facts::normal;
use super::{inside_file, Route};

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/unity/asset", handle: |req, host| asset(req, host).unwrap_or_else(Response::declined) }];

const KINDS: [&str; 8] = [".fbx", ".obj", ".glb", ".gltf", ".png", ".jpg", ".jpeg", ".webp"];
const MAX: u64 = 150 * 1024 * 1024;

fn asset(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let dir = std::path::PathBuf::from(normal(&req.query("project").ok()??)?);
    if !dir.is_absolute() || !dir.join("Assets").exists() || !dir.join("ProjectSettings").exists() {
        return None;
    }
    let rel = req.query("path").ok()??;
    let lower = rel.to_ascii_lowercase();
    if !rel.starts_with("Assets/") || !KINDS.iter().any(|kind| lower.ends_with(kind)) {
        return None;
    }
    let (real, meta) = inside_file(&dir, &rel)?;
    (meta.len() <= MAX).then(|| Response::file(real, "application/octet-stream", None))
}
