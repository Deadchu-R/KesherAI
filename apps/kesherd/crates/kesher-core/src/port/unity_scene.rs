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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn head(target: &str, header: &str) -> crate::protocol::Request {
        crate::protocol::parse_request(format!("GET {target} HTTP/1.1\r\n{header}").trim_end().as_bytes()).unwrap()
    }

    fn request(head: &crate::protocol::Request) -> Request<'_> {
        Request { head, params: Vec::new(), body: Vec::new() }
    }

    /// A fresh folder under the temp dir, named after the test, so parallel tests do not collide.
    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kesherd-unity-scene-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A folder that looks like a Unity project: `Assets` and `ProjectSettings` present.
    fn unity_project(name: &str) -> PathBuf {
        let dir = temp_dir(name);
        fs::create_dir_all(dir.join("Assets")).unwrap();
        fs::create_dir_all(dir.join("ProjectSettings")).unwrap();
        dir
    }

    /// Percent-encode as `encodeURIComponent` writes it, for the `x-kesher-folder` header.
    fn encode(value: &str) -> String {
        let mut out = String::new();
        for b in value.bytes() {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                out.push(b as char);
            } else {
                let _ = std::fmt::write(&mut out, format_args!("%{b:02X}"));
            }
        }
        out
    }

    #[test]
    fn project_missing_or_empty_is_declined() {
        assert!(project(&request(&head("/api/unity/scene", ""))).is_none(), "no project query");
        assert!(project(&request(&head("/api/unity/scene?project=", ""))).is_none(), "empty project");
        assert!(project(&request(&head("/api/unity/scene?project=relative", ""))).is_none(), "relative project");
    }

    #[test]
    fn project_without_unity_markers_is_declined() {
        let dir = temp_dir("project-no-markers");
        assert!(project(&request(&head(&format!("/api/unity/scene?project={}", encode(&dir.to_string_lossy())), ""))).is_none());
        fs::create_dir_all(dir.join("Assets")).unwrap();
        assert!(project(&request(&head(&format!("/api/unity/scene?project={}", encode(&dir.to_string_lossy())), ""))).is_none(), "Assets alone is not a project");
    }

    #[test]
    fn project_of_a_unity_folder_is_found() {
        let dir = unity_project("project-valid");
        assert_eq!(project(&request(&head(&format!("/api/unity/scene?project={}", encode(&dir.to_string_lossy())), ""))), Some(dir));
    }

    #[test]
    fn prefab_missing_or_empty_path_is_declined() {
        let dir = unity_project("prefab-missing");
        let header = format!("x-kesher-folder: {}", encode(&dir.to_string_lossy()));
        assert!(prefab(&request(&head("/api/project-assets/prefab", &header))).is_none(), "no path");
        assert!(prefab(&request(&head("/api/project-assets/prefab?path=", &header))).is_none(), "empty path");
    }

    #[test]
    fn prefab_without_folder_header_is_declined() {
        assert!(prefab(&request(&head("/api/project-assets/prefab?path=Assets/Hero.prefab", ""))).is_none());
    }

    #[test]
    fn prefab_outside_assets_or_not_a_prefab_is_declined() {
        let dir = unity_project("prefab-declined");
        let header = format!("x-kesher-folder: {}", encode(&dir.to_string_lossy()));
        for path in ["Packages/Hero.prefab", "Assets/Hero.unity", "Assets/Hero.txt", "Assets/../Hero.prefab"] {
            assert!(prefab(&request(&head(&format!("/api/project-assets/prefab?path={}", encode(path)), &header))).is_none(), "{path}");
        }
    }

    #[test]
    fn prefab_of_a_valid_request_answers() {
        let dir = unity_project("prefab-valid");
        fs::write(
            dir.join("Assets").join("Hero.prefab"),
            "%YAML 1.1\n--- !u!1 &100\nGameObject:\n  m_Name: Hero\n  m_IsActive: 1\n  m_Component: []\n",
        )
        .unwrap();
        let header = format!("x-kesher-folder: {}", encode(&dir.to_string_lossy()));
        let answer = prefab(&request(&head("/api/project-assets/prefab?path=Assets/Hero.prefab", &header))).expect("a valid prefab answers");
        assert_eq!(answer.status, 200);
        assert!(answer.body.contains("\"objects\":[]"), "{}", answer.body);
    }
}
