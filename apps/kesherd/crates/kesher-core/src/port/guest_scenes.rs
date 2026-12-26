//! A guest's reads of a scene in a shared project (K45, docs/KESHERD.md step 4.6), for
//! packages/core/src/routes/guests.ts; read-only. The app decides who asks and checks what the guest named (the shared
//! folder, the private files), then names the engine project's real folder and the file inside it. The owner's readers
//! answer, after the private-file rule was applied once more to the file as it resolves here; anything else is declined,
//! and the app, which checked first, answers. `/store` routes take only kesherd's own token.

use std::fs;
use std::path::{Path, PathBuf};

use crate::api::{Host, Request, Response};

use super::guests::{guest_path_private, guest_secret};
use super::project_facts::normal;
use super::{godot_scene, inside_file, unity_scene, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/store/guest/godot/scene", handle: |req, host| guarded(req, host, "scene", godot_scene::scene) },
    Route { method: "GET", pattern: "/store/guest/godot/asset", handle: |req, host| guarded(req, host, "path", godot_scene::asset) },
    Route { method: "GET", pattern: "/store/guest/unity/scene", handle: |req, host| guarded(req, host, "scene", |req, _| unity_scene::scene(req)) },
    Route { method: "GET", pattern: "/store/guest/unity/asset", handle: |req, host| guarded(req, host, "path", |req, _| unity_scene::asset(req)) },
];

/// Whether the file at `real` is one a guest may have: inside `dir`, links followed, and not private by its path there.
fn open_to_guests(dir: &Path, real: &Path) -> bool {
    let Some(back) = fs::canonicalize(dir).ok().and_then(|dir| real.strip_prefix(dir).ok()?.to_str().map(|back| back.replace('\\', "/"))) else {
        return false;
    };
    !guest_secret(&back)
}

/// Whether a guest may read `rel` (with or without `res://`) of the engine project `dir`.
fn may_read(dir: &Path, rel: &str) -> bool {
    let rel = rel.strip_prefix("res://").unwrap_or(rel);
    !guest_path_private(rel) && inside_file(dir, rel).is_some_and(|(real, _)| open_to_guests(dir, &real))
}

/// The owner's reader, for a file a guest may have. A guest's file is always an attachment.
fn guarded(req: &Request<'_>, host: &dyn Host, name: &str, read: fn(&Request<'_>, &dyn Host) -> Option<Response>) -> Response {
    let answer = || {
        let dir = PathBuf::from(normal(&req.query("project").ok()??)?);
        let rel = req.query(name).ok()??;
        if !may_read(&dir, &rel) {
            return None;
        }
        let mut answer = read(req, host)?;
        if let Some(file) = answer.file.as_mut() {
            // The file that is sent, as the reader resolved it.
            if !open_to_guests(&dir, &file.path) {
                return None;
            }
            file.disposition = Some("attachment".into());
        }
        Some(answer)
    };
    answer().unwrap_or_else(Response::declined)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_guest_reads_no_private_or_outside_file_in_any_spelling() {
        let root = std::env::temp_dir().join(format!("kesher-guest-scenes-{}", std::process::id()));
        let dir = root.join("game");
        fs::create_dir_all(dir.join(".ssh")).unwrap();
        for file in ["main.tscn", ".env", ".ssh/a.png"] {
            fs::write(dir.join(file), "x").unwrap();
        }
        fs::write(root.join("outside.tscn"), "x").unwrap();
        assert!(may_read(&dir, "main.tscn"));
        assert!(may_read(&dir, "res://main.tscn"));
        for rel in [".env", ".ssh/a.png", "../outside.tscn", ".ssh/../main.tscn", ".ssh\\a.png", "main.tscn.", "main.tscn ", "main.tscn::$DATA", "/etc/hosts", "C:/x.tscn", "none.tscn", ""] {
            assert!(!may_read(&dir, rel), "{rel:?}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join(".env"), dir.join("plain.tscn")).unwrap();
            std::os::unix::fs::symlink(root.join("outside.tscn"), dir.join("out.tscn")).unwrap();
            assert!(!may_read(&dir, "plain.tscn"), "a plain name that leads to a private file");
            assert!(!may_read(&dir, "out.tscn"), "a plain name that leads outside");
        }
        fs::remove_dir_all(&root).unwrap();
    }
}
