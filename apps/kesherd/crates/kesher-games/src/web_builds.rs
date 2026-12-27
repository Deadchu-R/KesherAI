//! Play a game's web build (K146), as web-builds.ts and web-build-server.ts do: the registry, path containment,
//! headers, ranges, the player page, the build commands, the phone's route and the game origin's answer to one
//! request. Library only: no socket is opened here, the TypeScript server serves.

use std::fs;
use std::path::{Component, Path, PathBuf};

use super::mesh::skin::to_number;
use kesher_core::json::Value;

/// Most builds kept at once.
const MAX_BUILDS: usize = 20;

/// What to tell about Unreal (Hebrew, English): there is no web target to build.
pub const UNREAL_WEB_NOTE: (&str, &str) = (
    "ל-Unreal Engine אין ייצוא רשמי לדפדפן (תמיכת HTML5 הוסרה בגרסה 4.24). אפשר לשדר את המשחק מהמחשב עם Pixel Streaming, או להשתמש בתוסף צד שלישי (WebGPU); KesherAI לא בונה את זה בשבילך.",
    "Unreal Engine has no official web export (HTML5 support was removed in 4.24). You can stream the game from the PC with Pixel Streaming or use a third-party WebGPU plugin; KesherAI does not build that for you.",
);

/// One registered build folder.
#[derive(Debug, Clone, PartialEq)]
pub struct WebBuild {
    /// The random key in the address.
    pub id: String,
    /// The project it belongs to.
    pub project: PathBuf,
    /// The real build folder.
    pub root: PathBuf,
    /// The build uses threads.
    pub threads: bool,
}

/// Whether `child` is `root` or inside it (both already real paths).
pub fn is_inside(root: &Path, child: &Path) -> bool {
    child.strip_prefix(root).is_ok_and(|r| !r.components().any(|c| c == Component::ParentDir))
}

/// Whether a build folder uses threads (Godot's flag in index.html, or Emscripten worker files).
pub fn detect_threads(root: &Path) -> bool {
    let index = fs::read(root.join("index.html")).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    let flag = index.match_indices("GODOT_THREADS_ENABLED").any(|(at, m)| {
        index[at + m.len()..].trim_start().strip_prefix('=').is_some_and(|r| r.trim_start().starts_with("true"))
    });
    let worker = |dir: PathBuf| {
        fs::read_dir(dir).is_ok_and(|d| {
            d.flatten().any(|e| {
                let n = e.file_name().to_string_lossy().to_ascii_lowercase();
                [".worker.js", ".worker.js.br", ".worker.js.gz"].iter().any(|s| n.ends_with(s))
            })
        })
    };
    flag || worker(root.to_path_buf()) || worker(root.join("Build"))
}

/// The registered builds, oldest first.
#[derive(Debug, Default)]
pub struct WebBuilds {
    all: Vec<WebBuild>,
}

impl WebBuilds {
    /// Registers a build folder of a project; `fresh` is 32 random hex digits, used when the folder is new.
    pub fn register(&mut self, project: &Path, folder: &str, threads: Option<bool>, fresh: &str) -> Result<WebBuild, String> {
        if folder.trim().is_empty() || folder.contains('\0') {
            return Err("Choose the build folder.".to_string());
        }
        let proj = fs::canonicalize(project).ok();
        let root = proj.as_ref().and_then(|_| fs::canonicalize(project.join(folder)).ok());
        let (Some(proj), Some(root)) = (proj, root) else { return Err("The build folder does not exist.".to_string()) };
        if !is_inside(&proj, &root) {
            return Err("The build folder must be inside the project.".to_string());
        }
        if !root.join("index.html").is_file() {
            return Err("The folder has no index.html (not a web build).".to_string());
        }
        let id = self.all.iter().find(|b| b.root == root).map_or_else(|| fresh.to_string(), |b| b.id.clone());
        let threads = threads.unwrap_or_else(|| detect_threads(&root));
        let entry = WebBuild { id, project: proj, root, threads };
        self.all.retain(|b| b.id != entry.id);
        self.all.push(entry.clone());
        if self.all.len() > MAX_BUILDS {
            self.all.remove(0);
        }
        Ok(entry)
    }

    /// The build with this id.
    pub fn get(&self, id: &str) -> Option<&WebBuild> {
        self.all.iter().find(|b| b.id == id)
    }
}

/// The file of a build for a request path, with its size; never outside the folder.
pub fn resolve_build_file(root: &Path, rel: &str) -> Option<(PathBuf, u64)> {
    if rel.contains(['\0', '\\']) || rel.split('/').any(|p| p == ".." || p == ".") {
        return None;
    }
    let base = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    // Node's `join` reads a leading `/` as part of the path, not as the root.
    let mut file = fs::canonicalize(base.join(rel.trim_start_matches('/'))).ok()?;
    if !is_inside(&base, &file) {
        return None;
    }
    if file.is_dir() {
        file = fs::canonicalize(file.join("index.html")).ok()?;
        if !is_inside(&base, &file) {
            return None;
        }
    }
    let meta = fs::metadata(&file).ok()?;
    meta.is_file().then_some((file, meta.len()))
}

/// A file's content type and, for a pre-compressed one, its encoding.
pub fn type_of(file: &str) -> (&'static str, Option<&'static str>) {
    let name = file.to_lowercase();
    let (base, encoding) = match (name.strip_suffix(".br"), name.strip_suffix(".gz")) {
        (Some(b), _) => (b, Some("br")),
        (_, Some(b)) => (b, Some("gzip")),
        _ => (name.as_str(), None),
    };
    let kind = match base.rsplit_once('.').map_or("", |(_, e)| e) {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "wasm" => "application/wasm",
        "txt" => "text/plain; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => "application/octet-stream",
    };
    (kind, encoding)
}

/// A single-range `Range` header.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Range {
    /// The whole file.
    None,
    /// It cannot be met (416).
    Invalid,
    /// Inclusive bytes.
    Bytes(u64, u64),
}

/// Reads a `Range` header for a file of `size` bytes.
pub fn parse_range(header: Option<&str>, size: u64) -> Range {
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let Some((a, b)) = header.unwrap_or("").trim().strip_prefix("bytes=").and_then(|r| r.split_once('-')) else { return Range::None };
    if !digits(a) || !digits(b) || (a.is_empty() && b.is_empty()) {
        return Range::None;
    }
    let number = |s: &str| to_number(Some(&Value::Str(s.to_string())));
    let size = size as f64;
    let (start, end) = if a.is_empty() {
        let n = number(b);
        if n == 0.0 {
            return Range::Invalid;
        }
        ((size - n).max(0.0), size - 1.0)
    } else {
        (number(a), if b.is_empty() { size - 1.0 } else { number(b).min(size - 1.0) })
    };
    if start >= size || start > end {
        Range::Invalid
    } else {
        Range::Bytes(start as u64, end as u64)
    }
}

/// Headers for every answer from a build.
pub fn build_headers(threads: bool) -> Vec<(&'static str, &'static str)> {
    let mut h = vec![("cache-control", "no-cache"), ("x-content-type-options", "nosniff"), ("cross-origin-resource-policy", "same-origin")];
    if threads {
        h.extend([("cross-origin-opener-policy", "same-origin"), ("cross-origin-embedder-policy", "require-corp")]);
    }
    h
}

/// The player page: the game full screen with back and reload; `lang` is `he` or `en`.
pub fn player_page(id: &str, lang: &str) -> String {
    let he = lang == "he";
    let pick = |a: &'static str, b: &'static str| if he { a } else { b };
    include_str!("web_player.html")
        .replace("@@lang@@", lang)
        .replace("@@dir@@", pick("rtl", "ltr"))
        .replace("@@title@@", pick("משחק", "Game"))
        .replace("@@back@@", pick("חזרה", "Back"))
        .replace("@@reload@@", pick("טען מחדש", "Reload"))
        .replace("@@id@@", id)
}

/// Unity's command line for a web build.
pub fn unity_web_build_args(project: &str, out: &str) -> Vec<String> {
    ["build", project, "--target", "WebGL", "--output-path", out, "--timeout", "3600", "--format", "json"].map(str::to_string).to_vec()
}

/// Godot's command line for a web export.
pub fn godot_web_export_args(project: &str, out: &str, preset: &str) -> Vec<String> {
    let page = Path::new(out).join("index.html").to_string_lossy().into_owned();
    ["--headless", "--path", project, "--export-release", preset, &page].map(str::to_string).to_vec()
}

/// The name of the Web preset in export_presets.cfg.
pub fn godot_web_preset(text: &str) -> Option<String> {
    let header = |l: &str| {
        l.trim_end().strip_prefix("[preset.").and_then(|r| r.strip_suffix(']')).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    };
    let lines: Vec<&str> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let block = lines.split(|l| header(l)).find(|b| b.iter().any(|l| l.starts_with("platform=\"Web\"")))?;
    block.iter().find_map(|l| l.strip_prefix("name=\"")?.split_once('"').map(|(n, _)| n.to_string()).filter(|n| !n.is_empty()))
}

/// How a phone reaches the game origin.
#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    /// The same host name with the game port.
    Direct(String),
    /// The same `*.ts.net` name on the game's Tailscale port.
    Tailscale(String),
    /// Its own Cloudflare quick tunnel.
    Tunnel,
}

/// The route for the Host header the phone used.
pub fn game_route(host: Option<&str>) -> Option<Route> {
    let host = host.unwrap_or("").trim().to_ascii_lowercase();
    let (name, port) = if host.starts_with('[') {
        let end = host.find(']')?;
        let inner = &host[1..end];
        if inner.is_empty() || !inner.chars().all(|c| c.is_ascii_hexdigit() || c == ':' || c == '.') {
            return None;
        }
        host.split_at(end + 1)
    } else {
        let at = host.find(':').unwrap_or(host.len());
        let (name, rest) = host.split_at(at);
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
            return None;
        }
        (name, rest)
    };
    let has_port = !port.is_empty();
    if has_port && !port.strip_prefix(':').is_some_and(|p| (1..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit())) {
        return None;
    }
    let ip = name.trim_start_matches('[').trim_end_matches(']').parse::<std::net::IpAddr>().is_ok();
    Some(if has_port || ip || name == "localhost" {
        Route::Direct(name.to_string())
    } else if name.ends_with(".ts.net") {
        Route::Tailscale(name.to_string())
    } else {
        Route::Tunnel
    })
}

/// What the game origin answers.
#[derive(Debug, PartialEq)]
pub struct Answer {
    /// The status code.
    pub status: u16,
    /// The headers, by name.
    pub headers: std::collections::BTreeMap<&'static str, String>,
    /// The body.
    pub body: Body,
}

/// An answer's body (nothing is sent for `HEAD`).
#[derive(Debug, PartialEq)]
pub enum Body {
    /// Text.
    Text(String),
    /// A file, or one range of it.
    File(PathBuf, Option<(u64, u64)>),
}

/// The path with its `.` and `..` parts resolved, as `new URL` does.
fn url_path(path: &str) -> String {
    let path = path.replace('\\', "/");
    let mut out: Vec<&str> = Vec::new();
    let parts: Vec<&str> = path.split('/').skip(1).collect();
    for (i, part) in parts.iter().enumerate() {
        let dots = part.to_ascii_lowercase().replace("%2e", ".");
        if dots == ".." {
            out.pop();
        }
        if dots == ".." || dots == "." {
            if i + 1 == parts.len() {
                out.push("");
            }
        } else {
            out.push(part);
        }
    }
    format!("/{}", out.join("/"))
}

/// `decodeURIComponent`: `None` for a broken escape.
fn decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let (mut out, mut i) = (Vec::new(), 0);
    while i < b.len() {
        if b[i] == b'%' {
            let hex = b.get(i + 1..i + 3).filter(|h| h.iter().all(u8::is_ascii_hexdigit))?;
            out.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Answers one request of the game origin: only `GET`/`HEAD` of a registered build's files and its player page.
pub fn answer(builds: &WebBuilds, method: &str, url: &str, range: Option<&str>) -> Answer {
    let base = [("x-content-type-options", "nosniff"), ("referrer-policy", "no-referrer"), ("cache-control", "no-cache")];
    let head = method == "HEAD";
    let headers = |more: &[(&'static str, &str)]| base.iter().copied().chain(more.iter().copied()).map(|(k, v)| (k, v.to_string())).collect();
    let end = |status: u16, extra: &[(&'static str, &str)], body: &str| {
        let all: Vec<(&'static str, &str)> = [("content-type", "text/plain; charset=utf-8")].into_iter().chain(extra.iter().copied()).collect();
        Answer { status, headers: headers(&all), body: Body::Text(if head { String::new() } else { body.to_string() }) }
    };
    if method != "GET" && !head {
        return end(405, &[("allow", "GET, HEAD")], "Method not allowed");
    }
    let url = url.split('#').next().unwrap_or("");
    let (path, query) = url.split_once('?').unwrap_or((url, ""));
    let path = url_path(path);
    let (id, rest) = path[1..].split_once('/').map_or((&path[1..], None), |(a, b)| (a, Some(b)));
    let hex = id.len() == 32 && id.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
    let Some(build) = builds.get(id).filter(|_| hex) else { return end(404, &[], "Not found") };
    let Some(rest) = rest else { return end(302, &[("location", &format!("/{}/", build.id))], "") };
    let Some(rest) = decode(rest) else { return end(404, &[], "Not found") };
    let mut all = base.to_vec();
    all.extend(build_headers(build.threads));
    let mut out: std::collections::BTreeMap<&'static str, String> = all.into_iter().map(|(k, v)| (k, v.to_string())).collect();
    if rest == "__player" {
        let lang = query.split('&').find_map(|p| p.strip_prefix("lang="));
        let page = player_page(&build.id, if lang == Some("en") { "en" } else { "he" });
        out.insert("content-type", "text/html; charset=utf-8".to_string());
        out.insert("content-security-policy", "frame-ancestors 'self'".to_string());
        return Answer { status: 200, headers: out, body: Body::Text(if head { String::new() } else { page }) };
    }
    let Some((file, size)) = resolve_build_file(&build.root, &rest) else { return end(404, &[], "Not found") };
    let (kind, encoding) = type_of(&file.to_string_lossy());
    out.insert("content-type", kind.to_string());
    match encoding {
        Some(e) => out.insert("content-encoding", e.to_string()),
        None => out.insert("accept-ranges", "bytes".to_string()),
    };
    // A pre-compressed file is always sent whole.
    let range = if encoding.is_some() { Range::None } else { parse_range(range, size) };
    match range {
        Range::Invalid => {
            out.insert("content-range", format!("bytes */{size}"));
            out.insert("content-type", "text/plain".to_string());
            let mut a = end(416, &[], "");
            a.headers.extend(out);
            a
        }
        Range::Bytes(start, last) => {
            out.insert("content-range", format!("bytes {start}-{last}/{size}"));
            out.insert("content-length", (last - start + 1).to_string());
            Answer { status: 206, headers: out, body: Body::File(file, Some((start, last))) }
        }
        Range::None => {
            out.insert("content-length", size.to_string());
            Answer { status: 200, headers: out, body: Body::File(file, None) }
        }
    }
}
