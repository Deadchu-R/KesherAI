//! `GET /api/games/inspect/files` (K67): the scenes, prefabs and assets of a Unity or Godot project that the inspector
//! can open, as `inspectableFiles` of packages/core/src/routes/game-inspector.ts lists them; read-only. Change both
//! sides together. The app has found the project before it asks and names its folder in `x-kesher-folder`; it adds
//! `readOnly` and orders the files by name itself. A list cut at its cap, a walk cut by time and Unreal (whose
//! packages are read from their headers) are declined, so the app answers them as before.
//!
//! What is not here, and why: the Game Helper's routes (`/api/game-helper/…`) keep a picture waiting in the app's
//! memory and ask the window in front; `/api/games`, `/console`, `/screenshot*`, `/sync` and `/conflicts` read live
//! editors, a capture or write queues; `/inspect/value` queues a change in the app's memory. (`/api/games/inspect`
//! is in `game_inspect.rs`.) Nothing here starts, stops or closes a game.

use std::path::Path;
use std::time::{Duration, Instant};

use crate::api::{Host, Json, Request, Response};
use crate::store_files::list_folder;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/games/inspect/files", handle: |req, host| inspect_files(req, host).unwrap_or_else(Response::declined) }];

/// The most files listed.
const MAX_FILES: usize = 3000;
/// The deepest folder walked (`depth < 12`).
const MAX_DEPTH: usize = 12;
const MAX_TIME: Duration = Duration::from_secs(8);
/// `SKIP`: engine caches and builds, in any letter case.
const SKIP: [&str; 8] = ["library", "temp", "logs", "obj", "build", "builds", "usersettings", "node_modules"];

/// The extensions the inspector reads, per engine (`FILES`).
pub(super) fn kinds(engine: &str) -> Option<&'static [&'static str]> {
    match engine {
        "unity" => Some(&["unity", "prefab", "asset", "mat", "anim", "controller"]),
        "godot" => Some(&["tscn", "tres"]),
        _ => None,
    }
}

struct Walk<'a> {
    root: &'a Path,
    kinds: &'static [&'static str],
    deadline: Instant,
    out: Vec<(String, u64)>,
}

impl Walk<'_> {
    /// Walks one folder; `None` when the list or the time ran out.
    fn go(&mut self, rel: &str, depth: usize) -> Option<()> {
        if Instant::now() > self.deadline {
            return None;
        }
        // An unreadable folder is an empty one, as `readdir(...).catch(() => [])`.
        for (name, kind) in list_folder(&self.root.join(rel)).unwrap_or_default() {
            if self.out.len() >= MAX_FILES {
                return None;
            }
            if name.starts_with('.') {
                continue;
            }
            let at = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if kind.is_dir() {
                if depth < MAX_DEPTH && !SKIP.iter().any(|s| name.eq_ignore_ascii_case(s)) {
                    self.go(&at, depth + 1)?;
                }
            } else if kind.is_file() && name.rsplit_once('.').is_some_and(|(_, e)| self.kinds.contains(&e.to_ascii_lowercase().as_str())) {
                if let Ok(meta) = std::fs::metadata(self.root.join(&at)) {
                    self.out.push((at, meta.len()));
                }
            }
        }
        Some(())
    }
}

/// The files of `inspectableFiles`, in the order the folders are read (the app sorts them).
fn inspect_files(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = super::folder(req)?;
    let engine = req.query("engine").ok()??;
    let mut walk = Walk { root: &root, kinds: kinds(&engine)?, deadline: Instant::now() + MAX_TIME, out: Vec::new() };
    walk.go(if engine == "unity" { "Assets" } else { "" }, 0)?;
    // Exactly the cap may hide more files: only a shorter list is certain.
    if walk.out.len() >= MAX_FILES {
        return None;
    }
    let files = walk.out.into_iter().map(|(path, size)| Json::Obj(vec![("path".into(), Json::text(path)), ("size".into(), Json::number(size as f64))]));
    Some(Response::ok(&Json::Obj(vec![("files".into(), Json::Arr(files.collect()))])))
}

#[cfg(test)]
mod tests {
    use super::kinds;

    #[test]
    fn unity_kinds() {
        assert_eq!(kinds("unity"), Some(&["unity", "prefab", "asset", "mat", "anim", "controller"][..]));
    }

    #[test]
    fn godot_kinds() {
        assert_eq!(kinds("godot"), Some(&["tscn", "tres"][..]));
    }

    #[test]
    fn unknown_engine_has_no_kinds() {
        assert_eq!(kinds("unreal"), None);
    }
}
