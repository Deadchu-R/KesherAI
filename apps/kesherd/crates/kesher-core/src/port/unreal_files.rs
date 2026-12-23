//! `GET /api/unreal/log` and `/api/unreal/source/files`, `/file` (K70), as packages/core/src/unreal-log.ts and
//! routes/unreal-source.ts read a project; read-only. Change both sides together. Which projects may be read is the
//! app's check, made before it asks (only a project found on this computer); here the folder must also hold a
//! `.uproject`, and nothing that leads out of it is read.

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{list_folder, mtime_ms, read_text};

use super::project_facts::normal;
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/unreal/log", handle: |req, host| log(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/unreal/source/files", handle: |req, host| files(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/unreal/source/file", handle: |req, host| file(req, host).unwrap_or_else(Response::declined) },
];

const LOG_READ_BYTES: u64 = 2 * 1024 * 1024;
const EXTENSIONS: [&str; 6] = [".h", ".hpp", ".cpp", ".inl", ".cs", ".ini"];
const MAX_SOURCE: u64 = 400_000;
const MAX_FILES: usize = 2000;

/// The `project` query: a full path to a folder that holds a `.uproject`.
fn project(req: &Request<'_>) -> Option<(String, PathBuf)> {
    let asked = req.query("project").ok()??;
    let dir = PathBuf::from(normal(&asked)?);
    if !dir.is_absolute() {
        return None;
    }
    let has = list_folder(&dir)?.iter().any(|(name, kind)| kind.is_file() && name.to_ascii_lowercase().ends_with(".uproject"));
    has.then_some((asked, dir))
}

/// The file, only when it really is inside the folder.
fn inside(dir: &Path, file: &Path) -> Option<PathBuf> {
    let real = fs::canonicalize(file).ok()?;
    real.starts_with(fs::canonicalize(dir).ok()?).then_some(real)
}

fn source_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    EXTENSIONS.iter().any(|ext| lower.ends_with(ext))
}

fn files(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let (_, dir) = project(req)?;
    let mut out = Vec::new();
    for root in ["Source", "Config"] {
        let at = dir.join(root);
        if !at.exists() {
            continue;
        }
        inside(&dir, &at)?;
        walk(&at, root, 0, &mut out)?;
    }
    Some(Response::ok(&Json::Obj(vec![("files".into(), Json::Arr(out))])))
}

fn walk(dir: &Path, rel: &str, depth: usize, out: &mut Vec<Json>) -> Option<()> {
    for (name, kind) in list_folder(dir)? {
        if out.len() >= MAX_FILES {
            return None;
        }
        let at = format!("{rel}/{name}");
        let skipped = ["intermediate", "binaries", "saved"].contains(&name.to_ascii_lowercase().as_str());
        if kind.is_dir() && depth < 6 && !skipped {
            walk(&dir.join(&name), &at, depth + 1, out)?;
        } else if kind.is_file() && source_name(&name) {
            let size = fs::metadata(dir.join(&name)).ok()?.len();
            out.push(Json::Obj(vec![("path".into(), Json::text(&at)), ("size".into(), Json::number(size as f64))]));
        }
    }
    Some(())
}

/// A path the app's `projectPath` would keep as it is: relative, `/` between plain parts, under `Source` or `Config`.
fn plain_source(path: &str) -> bool {
    let mut parts = path.split('/');
    let rooted = matches!(parts.next(), Some("Source" | "Config"));
    let plain = |part: &str| !matches!(part, "" | "." | "..") && !part.ends_with(['.', ' ']) && !part.contains(['\\', ':', '\0']);
    rooted && path.len() <= 400 && path == path.trim() && path.split('/').skip(1).all(plain) && source_name(path)
}

fn file(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let (_, dir) = project(req)?;
    let rel = req.query("path").ok()??;
    if !plain_source(&rel) {
        return None;
    }
    let real = inside(&dir, &dir.join(&rel))?;
    let text = read_text(&real, MAX_SOURCE)?;
    let mtime = mtime_ms(&fs::metadata(&real).ok()?)?;
    Some(Response::ok(&Json::Obj(vec![("path".into(), Json::text(&rel)), ("text".into(), Json::text(&text)), ("mtime".into(), Json::number(mtime))])))
}

/// JavaScript's white space, as `trim` cuts it.
fn space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

/// The app sends the project's name (`name`), which only picks the log among the project's own.
fn log(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let (_, dir) = project(req)?;
    let name = req.query("name").ok()??;
    let want = match req.query("lines").ok()? {
        None => 400,
        Some(lines) if lines.is_empty() => 400,
        // Other spellings of a number are left to the app.
        Some(lines) if lines.len() <= 9 && lines.bytes().all(|b| b.is_ascii_digit()) => match lines.parse::<usize>().ok()? {
            0 => 400,
            n => n.min(2000),
        },
        Some(_) => return None,
    };
    let grep = req.query("grep").ok()?.unwrap_or_default();
    if grep.encode_utf16().count() > 200 {
        return None;
    }
    let grep = grep.trim_matches(space).to_lowercase();
    let logs = dir.join("Saved").join("Logs");
    let own = format!("{}.log", name.to_lowercase());
    // Name, size and time of a log.
    let mut newest: Option<(String, u64, f64)> = None;
    let mut named = None;
    for (file, _) in list_folder(&logs)? {
        if !file.to_lowercase().ends_with(".log") {
            continue;
        }
        let Ok(meta) = fs::metadata(logs.join(&file)) else { continue };
        if !meta.is_file() {
            continue;
        }
        let found = (file, meta.len(), mtime_ms(&meta)?);
        if named.is_none() && found.0.to_lowercase() == own {
            named = Some(found.clone());
        }
        if newest.as_ref().is_none_or(|n| found.2 > n.2) {
            newest = Some(found);
        }
    }
    // No log yet: the app says so.
    let (file, size, modified) = named.or(newest)?;
    let start = size.saturating_sub(LOG_READ_BYTES);
    let mut handle = fs::File::open(inside(&dir, &logs.join(&file))?).ok()?;
    handle.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    handle.take(size - start).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let mut lines: Vec<&str> = text.split('\n').collect();
    // `split(/\r?\n/)`: a `\r` goes only with the `\n` after it, so the last piece keeps its own.
    let last = lines.len() - 1;
    for line in &mut lines[..last] {
        *line = line.strip_suffix('\r').unwrap_or(line);
    }
    if start > 0 {
        lines.remove(0);
    }
    if lines.last() == Some(&"") {
        lines.pop();
    }
    if !grep.is_empty() {
        lines.retain(|line| line.to_lowercase().contains(&grep));
    }
    let tail = lines.iter().skip(lines.len().saturating_sub(want)).map(|line| Json::text(*line)).collect();
    Some(Response::ok(&Json::Obj(vec![
        ("project".into(), Json::text(&name)),
        ("file".into(), Json::text(&file)),
        ("modified".into(), Json::number(modified)),
        ("size".into(), Json::number(size as f64)),
        ("lines".into(), Json::Arr(tail)),
        ("truncated".into(), Json::Bool(start > 0)),
    ])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_source_path_is_read() {
        assert!(plain_source("Source/Game/A.cpp") && plain_source("Config/DefaultGame.ini"));
        for bad in ["Saved/a.cpp", "Source/../x.cs", "Source//x.cs", "/Source/x.cs", "Source\\x.cs", "Source/x.txt", "source/x.cs", "Source/x.cs ", "Source/a:b.cs"] {
            assert!(!plain_source(bad), "{bad}");
        }
    }
}
