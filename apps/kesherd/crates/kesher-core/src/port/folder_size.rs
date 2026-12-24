//! `POST /api/checkpoints` (K92): the bytes the chat checkpoints take on disk, the walk behind `GET /api/checkpoints`
//! (`sizeOf` in packages/core/src/checkpoints.ts); read-only. The app names its checkpoint folder and counts the
//! stores and checkpoints itself. A link, or anything that cannot be read, leaves the count to the app.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::api::{Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/checkpoints", handle: |req, _| size(req).unwrap_or_else(Response::declined) }];

const MAX_TIME: Duration = Duration::from_secs(10);

fn bytes(dir: &Path, until: Instant, depth: usize) -> Option<u64> {
    if Instant::now() > until || depth > 64 {
        return None;
    }
    let mut sum = 0;
    for entry in std::fs::read_dir(dir).ok()? {
        let entry = entry.ok()?;
        let kind = entry.file_type().ok()?;
        if kind.is_symlink() {
            return None;
        }
        sum += if kind.is_dir() { bytes(&entry.path(), until, depth + 1)? } else { entry.metadata().ok()?.len() };
    }
    Some(sum)
}

fn size(req: &Request<'_>) -> Option<Response> {
    let dir = PathBuf::from(req.json()?.get("dir")?.as_str()?);
    if !dir.is_absolute() {
        return None;
    }
    let total = match std::fs::metadata(&dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
        _ => bytes(&dir, Instant::now() + MAX_TIME, 0)?,
    };
    Some(Response::ok(&Json::Obj(vec![("bytes".into(), Json::number(total as f64))])))
}
