//! `GET /api/unreal/log`, `/api/unreal/source/files`, `/file` and `/api/unreal/levels` (K70), as
//! packages/core/src/unreal-log.ts, routes/unreal-source.ts and routes/unreal-level.ts read a project; read-only. Change both sides together. Which projects may be read is the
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
    Route { method: "GET", pattern: "/api/unreal/levels", handle: |req, host| levels(req, host).unwrap_or_else(Response::declined) },
];

const LOG_READ_BYTES: u64 = 2 * 1024 * 1024;
const EXTENSIONS: [&str; 6] = [".h", ".hpp", ".cpp", ".inl", ".cs", ".ini"];
const MAX_SOURCE: u64 = 400_000;
const MAX_FILES: usize = 2000;

/// The `project` query: a full path to a folder that holds a `.uproject`.
pub(super) fn project(req: &Request<'_>) -> Option<(String, PathBuf)> {
    let asked = req.query("project").ok()??;
    let dir = PathBuf::from(normal(&asked)?);
    if !dir.is_absolute() {
        return None;
    }
    let has = list_folder(&dir)?.iter().any(|(name, kind)| kind.is_file() && name.to_ascii_lowercase().ends_with(".uproject"));
    has.then_some((asked, dir))
}

const MAX_LEVELS: usize = 500;
const MAX_SEEN: usize = 20_000;

/// What `scanContent` finds under `Content`.
#[derive(Default)]
struct Content {
    levels: Vec<String>,
    assets: u64,
    seen: usize,
}

/// A character of the app's level paths (`[\w ./-]`); only these are kept, so their order is certain.
fn level_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || "_ ./-".contains(c)
}

/// The order of `localeCompare` for those characters: space, `_`, `-`, `.`, `/`, digits, letters; case only breaks a tie,
/// the small letter first.
fn level_order(path: &str) -> (Vec<u8>, Vec<bool>) {
    let rank = |b: u8| match b {
        b' ' => 1,
        b'_' => 2,
        b'-' => 3,
        b'.' => 4,
        b'/' => 5,
        other => other.to_ascii_lowercase(),
    };
    (path.bytes().map(rank).collect(), path.bytes().map(|b| b.is_ascii_uppercase()).collect())
}

fn scan_content(dir: &Path, rel: &str, depth: usize, out: &mut Content) -> Option<()> {
    for (name, kind) in list_folder(dir)? {
        out.seen += 1;
        if out.seen > MAX_SEEN {
            break;
        }
        let at = format!("{rel}/{name}");
        let lower = name.to_ascii_lowercase();
        if kind.is_dir() {
            let skipped = ["__externalactors__", "__externalobjects__", "collections", "developers"].contains(&lower.as_str());
            if depth > 0 && !skipped && !name.starts_with('.') {
                scan_content(&dir.join(&name), &at, depth - 1, out)?;
            }
        } else if lower.ends_with(".uasset") {
            out.assets += 1;
        } else if lower.ends_with(".umap") && out.levels.len() < MAX_LEVELS {
            let path = format!("/Game{}", &at[..at.len() - ".umap".len()]);
            let tail = path.strip_prefix("/Game/")?;
            if (1..=300).contains(&tail.len()) && tail.chars().all(level_char) && !path.contains("..") {
                out.levels.push(path);
            }
        }
    }
    Some(())
}

/// The level list of a project without the KesherAI plugin, from its files (with one, the app asks the editor).
fn levels(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let (_, dir) = project(req)?;
    if dir.join("Plugins").join("KesherAIBridge").join("KesherAIBridge.uplugin").exists() {
        return None;
    }
    let content = dir.join("Content");
    let mut found = Content::default();
    if content.exists() {
        inside(&dir, &content)?;
        scan_content(&content, "", 12, &mut found)?;
    }
    found.levels.sort_by_cached_key(|path| level_order(path));
    let mut sizes = Vec::new();
    for level in &found.levels {
        let base = content.join(level.strip_prefix("/Game/")?);
        let mut total = 0;
        for end in [".umap", "_BuiltData.uasset"] {
            let mut file = base.clone().into_os_string();
            file.push(end);
            let file = PathBuf::from(file);
            if file.exists() {
                total += fs::metadata(inside(&dir, &file)?).ok()?.len();
            }
        }
        if total > 0 {
            sizes.push((level.clone(), Json::number(total as f64)));
        }
    }
    let none = found.levels.is_empty();
    let mut out = vec![
        ("levels".into(), Json::Arr(found.levels.into_iter().map(Json::Str).collect())),
        ("fromDisk".into(), Json::Bool(true)),
        ("assets".into(), Json::number(found.assets as f64)),
    ];
    if !none {
        out.push(("sizes".into(), Json::Obj(sizes)));
    }
    Some(Response::ok(&Json::Obj(out)))
}

/// The file, only when it really is inside the folder.
fn inside(dir: &Path, file: &Path) -> Option<PathBuf> {
    let real = fs::canonicalize(file).ok()?;
    (real.starts_with(fs::canonicalize(dir).ok()?) && !crate::guard::secret(&real)).then_some(real)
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
