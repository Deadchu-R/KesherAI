//! `GET /api/conversations/:id/files` and `/files/download` (K43), as packages/core/src/routes/files.ts lists and sends
//! the files of a chat's folder; read-only. Change both sides together. Which folder belongs to the chat is the app's
//! knowledge: it names it in `x-kesher-folder` once it has found the chat. Errors are left to the app.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Request, Response};
use crate::games::unreal_bridge::iso;
use crate::store_files::{list_folder, mtime_ms};

use super::{header_path, inside_file, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/conversations/:id/files", handle: |req, host| list(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/conversations/:id/files/download", handle: |req, host| download(req, host).unwrap_or_else(Response::declined) },
];

/// The header the app names the chat's folder in.
const FOLDER_HEADER: &str = "x-kesher-folder";
/// Build caches and dependencies, as `SKIP` in files.ts.
const SKIP: [&str; 8] = ["node_modules", ".git", "__pycache__", ".venv", "venv", "build", ".next", ".cache"];
const MAX_FILES: usize = 2000;

/// A file: its path in the folder, its size and its time.
struct Entry {
    path: String,
    size: u64,
    modified: String,
}

fn folder(req: &Request<'_>) -> Option<PathBuf> {
    header_path(req.head, FOLDER_HEADER).filter(|dir| dir.is_dir())
}

fn walk(dir: &Path, rel: &str, depth: usize, out: &mut Vec<Entry>) -> Option<()> {
    for (name, kind) in list_folder(dir)? {
        // Which files the app keeps past its cap depends on the order it walks in.
        if out.len() >= MAX_FILES || depth > 64 {
            return None;
        }
        let path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        if kind.is_dir() {
            if !SKIP.contains(&name.as_str()) {
                walk(&dir.join(&name), &path, depth + 1, out)?;
            }
        } else if kind.is_file() {
            let meta = std::fs::metadata(dir.join(&name)).ok()?;
            // As Node makes `stats.mtime`: the milliseconds rounded.
            out.push(Entry { path, size: meta.len(), modified: iso((mtime_ms(&meta)? + 0.5).floor()) });
        }
    }
    Some(())
}

fn list(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = folder(req)?;
    let mut files = Vec::new();
    walk(&root, "", 0, &mut files)?;
    // Newest first; a stable sort, so equal times keep the walk's order.
    files.sort_by(|a, b| b.modified.cmp(&a.modified));
    let files = files.into_iter().map(|f| Json::Obj(vec![("path".into(), Json::text(f.path)), ("size".into(), Json::number(f.size as f64)), ("modifiedAt".into(), Json::text(f.modified))]));
    Some(Response::ok(&Json::Obj(vec![("folder".into(), Json::text(root.to_str()?)), ("files".into(), Json::Arr(files.collect()))])))
}

/// `encodeURIComponent`.
fn encode(text: &str) -> String {
    let mut out = String::new();
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

/// The download's `Content-Disposition`: a plain name of printable ASCII, and the real one encoded.
fn attachment(name: &str) -> String {
    let plain: String = name.chars().filter(|&c| c != '"').map(|c| if (' '..='~').contains(&c) { c } else { '_' }).collect();
    format!("attachment; filename=\"{plain}\"; filename*=UTF-8''{}", encode(name))
}

fn download(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = folder(req)?;
    let rel = req.query("path").ok()??;
    let (real, _) = inside_file(&root, &rel)?;
    let name = rel.rsplit('/').next()?;
    // The app writes one `_` for each UTF-16 unit of a name beyond the BMP.
    if name.chars().any(|c| c.len_utf16() > 1) {
        return None;
    }
    Some(Response::file(real, "application/octet-stream", Some(attachment(name))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_download_name_never_breaks_the_header() {
        assert_eq!(attachment("a \"b\"\r\nש.txt"), "attachment; filename=\"a b___.txt\"; filename*=UTF-8''a%20%22b%22%0D%0A%D7%A9.txt");
    }
}
