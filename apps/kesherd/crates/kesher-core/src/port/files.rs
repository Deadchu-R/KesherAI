//! `GET /api/conversations/:id/files`, `/files/download` and `/files/preview` (K43), as packages/core/src/routes/files.ts
//! lists, sends and shows the files of a chat's folder; read-only. Change both sides together. Which folder belongs to
//! the chat is the app's knowledge: it names it in `x-kesher-folder` once it has found the chat. Errors are left to the
//! app, and so are the previews of PDF and Word files, ZIP files and folders.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use crate::agent::documents::{csv_rows, document_text, pptx_slides, xlsx_sheets};
use crate::api::{Host, Json, Request, Response};
use crate::games::unreal_bridge::iso;
use crate::store_files::{list_folder, mtime_ms};

use super::{header_path, inside_file, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/conversations/:id/files", handle: |req, host| list(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/conversations/:id/files/download", handle: |req, host| download(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/conversations/:id/files/preview", handle: |req, host| preview(req, host).unwrap_or_else(Response::declined) },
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

/// The first `max` UTF-16 units, as `slice(0, max)`; `None` when that would cut a character in two.
fn cut(text: &str, max: usize) -> Option<&str> {
    let mut units = 0;
    for (at, c) in text.char_indices() {
        if units >= max {
            return Some(&text[..at]);
        }
        units += c.len_utf16();
        if units > max {
            return None;
        }
    }
    Some(text)
}

fn table(name: &str, rows: Vec<Vec<String>>, more: usize) -> Json {
    let rows = rows.into_iter().map(|r| Json::Arr(r.into_iter().map(Json::text).collect())).collect();
    Json::Obj(vec![("name".into(), Json::text(name)), ("rows".into(), Json::Arr(rows)), ("more".into(), Json::number(more as f64))])
}

/// The largest file shown; a bigger one is the app's to refuse.
const MAX_PREVIEW: u64 = 50 * 1024 * 1024;

fn preview(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = folder(req)?;
    // The app answers with a path relative to the folder as it names it: only for a folder named by its real path.
    let real_root = std::fs::canonicalize(&root).ok()?;
    let real_root = real_root.to_str()?;
    if Path::new(real_root.strip_prefix(r"\\?\").unwrap_or(real_root)) != root {
        return None;
    }
    let rel = req.query("path").ok()??;
    // An attachment's label around the path, or spaces: the app takes those off first.
    let lower = rel.to_lowercase();
    if rel.trim() != rel || rel.starts_with('[') || rel.ends_with(']') || ["attached", "קובץ", "מצורף", "\u{feff}"].iter().any(|w| lower.starts_with(w)) {
        return None;
    }
    let (real, meta) = inside_file(&root, &rel)?;
    if meta.len() > MAX_PREVIEW {
        return None;
    }
    let name = rel.rsplit('/').next()?;
    let ext = name.rfind('.').filter(|&at| at > 0).map_or(String::new(), |at| name[at..].to_lowercase());
    let answer = |kind: &str, field: &str, value: Json| Response::ok(&Json::Obj(vec![("kind".into(), Json::text(kind)), ("name".into(), Json::text(name)), (field.into(), value)]));
    match ext.as_str() {
        ".png" | ".jpg" | ".jpeg" | ".webp" | ".gif" | ".bmp" => return Some(answer("image", "path", Json::text(rel.as_str()))),
        ".glb" | ".gltf" => return Some(answer("model", "path", Json::text(rel.as_str()))),
        ".docx" | ".pdf" | ".zip" => return None,
        _ => {}
    }
    let data = std::fs::read(real).ok()?;
    if data.len() as u64 > MAX_PREVIEW {
        return None;
    }
    Some(match ext.as_str() {
        ".xlsx" => {
            let sheets = xlsx_sheets(&data, 300).ok()?;
            answer("table", "sheets", Json::Arr(sheets.into_iter().map(|s| table(&s.name, s.rows, s.more)).collect()))
        }
        ".csv" | ".tsv" => {
            let (rows, more) = csv_rows(std::str::from_utf8(&data).ok()?, 300, (ext == ".tsv").then_some('\t'));
            answer("table", "sheets", Json::Arr(vec![table(name, rows, more)]))
        }
        ".pptx" => answer("slides", "slides", Json::Arr(pptx_slides(&data).ok()?.into_iter().map(Json::text).collect())),
        ".html" | ".htm" => answer("html", "html", Json::text(cut(std::str::from_utf8(&data).ok()?, 2_000_000)?)),
        ".epub" | ".odt" | ".odp" => {
            let text = document_text(&data, name).ok()??.pages.join("\n\n");
            answer("text", "text", Json::text(cut(&text, 300_000)?))
        }
        _ if data.iter().take(8000).any(|&b| b == 0) => answer("none", "path", Json::text(rel.as_str())),
        // Bytes that are not UTF-8 are replaced by JavaScript in its own way.
        _ => answer("text", "text", Json::text(cut(std::str::from_utf8(&data).ok()?, 300_000)?)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cut_counts_as_javascript_counts() {
        assert_eq!(cut("abc", 2), Some("ab"));
        assert_eq!(cut("a😀b", 3), Some("a😀"));
        assert_eq!(cut("a😀b", 2), None);
    }

    #[test]
    fn a_download_name_never_breaks_the_header() {
        assert_eq!(attachment("a \"b\"\r\nש.txt"), "attachment; filename=\"a b___.txt\"; filename*=UTF-8''a%20%22b%22%0D%0A%D7%A9.txt");
    }
}
