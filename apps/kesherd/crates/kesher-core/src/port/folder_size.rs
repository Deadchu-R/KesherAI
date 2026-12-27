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

#[cfg(test)]
mod tests {
    use super::{bytes, MAX_TIME};
    use std::time::{Duration, Instant};

    fn make_temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("kesher-folder-size-{}-{}", std::process::id(), name));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn cleanup(dir: &std::path::Path) {
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn sums_file_sizes_including_subfolder() {
        let dir = make_temp_dir("sums");
        std::fs::write(dir.join("a.txt"), vec![0u8; 10]).unwrap();
        let sub = dir.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("b.txt"), vec![0u8; 5]).unwrap();

        assert_eq!(bytes(&dir, Instant::now() + MAX_TIME, 0), Some(15));

        cleanup(&dir);
    }

    #[test]
    fn returns_none_when_until_is_past() {
        let dir = make_temp_dir("past");
        std::fs::write(dir.join("a.txt"), vec![0u8; 10]).unwrap();

        let until = Instant::now() - Duration::from_secs(1);
        assert_eq!(bytes(&dir, until, 0), None);

        cleanup(&dir);
    }

    #[test]
    fn stops_at_depth_limit() {
        let dir = make_temp_dir("depth");

        // depth 64 is allowed, 65 exceeds the limit.
        assert_eq!(bytes(&dir, Instant::now() + MAX_TIME, 64), Some(0));
        assert_eq!(bytes(&dir, Instant::now() + MAX_TIME, 65), None);

        cleanup(&dir);
    }

    #[test]
    fn empty_folder_gives_some_zero() {
        let dir = make_temp_dir("empty");

        assert_eq!(bytes(&dir, Instant::now() + MAX_TIME, 0), Some(0));

        cleanup(&dir);
    }
}
