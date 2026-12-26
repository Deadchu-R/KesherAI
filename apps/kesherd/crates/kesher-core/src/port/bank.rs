//! `POST /api/bank` (K53): the media files in the chats' folders, the walk behind `GET /api/bank` (`walk` in
//! packages/core/src/asset-bank.ts); read-only. The app names the folders (it knows the chats), and makes the items,
//! adds its own generated assets and orders them itself. Change both sides together.
//!
//! `POST /api/bank/hash`: one file's SHA-256, for the bank's duplicates (`AssetBank.duplicates`); the app picks the
//! files of equal size, keeps the hashes and makes the groups.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use aws_lc_rs::digest;

use crate::api::{Json, Request, Response};
use crate::store_files::{list_folder, mtime_ms};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/bank", handle: |req, _| bank(req).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/bank/hash", handle: |req, _| hash(req).unwrap_or_else(Response::declined) },
];

/// The longest one file is read (the app waits 60 s).
const HASH_TIME: Duration = Duration::from_secs(50);

/// The most folders, files a folder, files in all, and the time (the app waits 11 s).
const MAX_FOLDERS: usize = 10_000;
const PER_CHAT: usize = 400;
const MAX_FILES: usize = 40_000;
const MAX_TIME: Duration = Duration::from_secs(10);
/// `SKIP` and `KINDS` of asset-bank.ts.
const SKIP: [&str; 6] = ["node_modules", ".git", "__pycache__", ".venv", "venv", ".cache"];
const MEDIA: [&str; 23] = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "mp4", "webm", "mov", "m4v", "mkv", "mp3", "wav", "m4a", "flac", "ogg", "opus", "aac", "glb", "gltf", "fbx", "obj", "stl"];

fn media(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, ext)| MEDIA.iter().any(|m| ext.eq_ignore_ascii_case(m)))
}

struct Walk {
    deadline: Instant,
    total: usize,
}

impl Walk {
    fn go(&mut self, dir: &Path, rel: &str, depth: usize, out: &mut Vec<Json>) -> Option<()> {
        if Instant::now() > self.deadline || depth > 64 {
            return None;
        }
        // The app takes a folder it cannot list for an empty one; so does this, only when it is not there.
        let entries = match fs::metadata(dir) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(()),
            _ => list_folder(dir)?,
        };
        for (name, kind) in entries {
            if out.len() >= PER_CHAT {
                break;
            }
            // Links are neither a file nor a folder to the app.
            if kind.is_dir() {
                if !SKIP.contains(&name.as_str()) {
                    self.go(&dir.join(&name), &format!("{rel}{name}/"), depth + 1, out)?;
                }
            } else if kind.is_file() && media(&name) {
                let Ok(meta) = fs::metadata(dir.join(&name)) else { continue };
                self.total += 1;
                if self.total > MAX_FILES {
                    return None;
                }
                out.push(Json::Obj(vec![
                    ("path".into(), Json::text(format!("{rel}{name}"))),
                    ("size".into(), Json::number(meta.len() as f64)),
                    ("ms".into(), Json::number(mtime_ms(&meta)?)),
                ]));
            }
        }
        Some(())
    }
}

fn bank(req: &Request<'_>) -> Option<Response> {
    let body = req.json()?;
    let Json::Arr(folders) = body.get("folders")? else { return None };
    if folders.len() > MAX_FOLDERS {
        return None;
    }
    let mut walk = Walk { deadline: Instant::now() + MAX_TIME, total: 0 };
    let mut lists = Vec::new();
    for folder in folders {
        let folder = PathBuf::from(folder.as_str()?);
        if !folder.is_absolute() {
            return None;
        }
        let mut out = Vec::new();
        walk.go(&folder, "", 0, &mut out)?;
        lists.push(Json::Arr(out));
    }
    Some(Response::ok(&Json::Obj(vec![("folders".into(), Json::Arr(lists))])))
}

/// The file's SHA-256 as hex; `None` when it is not a plain file, cannot be read, or takes too long.
fn sha256_file(path: &Path, until: Instant) -> Option<String> {
    // Checked before opening: opening a pipe would wait for its writer.
    if !fs::metadata(path).ok()?.is_file() {
        return None;
    }
    let mut file = fs::File::open(path).ok()?;
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut chunk = vec![0; 1 << 20];
    loop {
        if Instant::now() > until {
            return None;
        }
        match file.read(&mut chunk) {
            Ok(0) => return Some(hash.finish().as_ref().iter().map(|byte| format!("{byte:02x}")).collect()),
            Ok(read) => hash.update(&chunk[..read]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
}

fn hash(req: &Request<'_>) -> Option<Response> {
    let body = req.json()?;
    let file = Path::new(body.get("file")?.as_str()?);
    if !file.is_absolute() {
        return None;
    }
    let hex = sha256_file(file, Instant::now() + HASH_TIME)?;
    Some(Response::ok(&Json::Obj(vec![("sha256".into(), Json::text(hex))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_media_names() {
        assert!(media("a.PNG") && media(".glb") && media("x.tar.mp4"));
        assert!(!media("png") && !media("a.png.txt") && !media("a."));
    }
}
