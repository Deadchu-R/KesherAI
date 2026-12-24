//! The `download` run (docs/KESHERD.md, "The download run"): the one kind that runs a program, approved by the owner on
//! 24.12. The program is the system's own `curl`, at a fixed path, with a fixed argument list and no shell: it is only
//! the TLS pipe. kesherd reads the answer from its output, so it decides about every redirect, counts and hashes the
//! bytes, and writes the file itself. A request names a catalog address, one of the app's folders and a path in it.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use crate::agent::tools_write::Sha256;
use crate::json::Value;
use crate::runs::{Control, Progress};

/// The largest file, and the largest when the request names no size.
const MAX_SIZE: u64 = 200 << 30;
const MAX_UNKNOWN: u64 = 8 << 30;
/// Catalog sizes are not all exact, so a file may be this much over the named one (and 10%).
const SIZE_SLACK: u64 = 64 << 20;
/// The answer's headers, at most.
const MAX_HEADERS: usize = 64 * 1024;
const MAX_REDIRECTS: usize = 5;
/// How often a cancel is looked for while nothing arrives.
const TICK: Duration = Duration::from_millis(100);

/// Whose addresses these are: a redirect stays with the same one.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Family {
    HuggingFace,
    GitHub,
    Npm,
    Node,
}

/// The GitHub files the app downloads: host, the path's start (any letter case).
const GITHUB_SOURCES: &[(&str, &str)] = &[
    ("github.com", "/ggml-org/llama.cpp/releases/download/"),
    ("github.com", "/ggml-org/whisper.cpp/releases/download/"),
    ("github.com", "/leejet/stable-diffusion.cpp/releases/download/"),
    ("github.com", "/astral-sh/uv/releases/download/"),
    ("github.com", "/xinntao/real-esrgan/releases/download/"),
    ("github.com", "/k2-fsa/sherpa-onnx/releases/download/"),
    ("github.com", "/cloudflare/cloudflared/releases/download/"),
    ("github.com", "/cloudflare/cloudflared/releases/latest/download/"),
    ("github.com", "/btbn/ffmpeg-builds/releases/download/"),
    ("codeload.github.com", "/comfyanonymous/comfyui/zip/refs/tags/"),
];

/// The host and path of an `https` address written plainly: no user, no port, no dot segments, nothing curl or a
/// server could read another way than this check does.
pub(crate) fn split_url(url: &str) -> Option<(String, &str)> {
    let rest = url.strip_prefix("https://")?;
    let plain = |b: u8| b.is_ascii_graphic() && !b"\"'\\<>`^{}|".contains(&b);
    if url.len() > 4096 || !url.bytes().all(plain) {
        return None;
    }
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (host, path) = rest.split_at(end);
    let name = |b: u8| b.is_ascii_alphanumeric() || b == b'.' || b == b'-';
    if host.is_empty() || !host.bytes().all(name) || host.ends_with('.') || !path.starts_with('/') {
        return None;
    }
    let before_query = path.split(['?', '#']).next().unwrap_or(path).to_ascii_lowercase().replace("%2e", ".");
    if before_query.split('/').any(|s| s == "." || s == "..") {
        return None;
    }
    Some((host.to_ascii_lowercase(), path))
}

/// Whose a host is; `None` for any host that is not on the list.
fn family(host: &str) -> Option<Family> {
    match host {
        "huggingface.co" => Some(Family::HuggingFace),
        "github.com" | "codeload.github.com" | "objects.githubusercontent.com" | "release-assets.githubusercontent.com" => Some(Family::GitHub),
        "registry.npmjs.org" => Some(Family::Npm),
        "nodejs.org" => Some(Family::Node),
        // Hugging Face's own file servers.
        _ if host.ends_with(".huggingface.co") || host.ends_with(".hf.co") => Some(Family::HuggingFace),
        _ => None,
    }
}

/// Whether the address is one of a catalog's: the only ones a request may name.
pub(crate) fn source(url: &str) -> Option<Family> {
    let (host, path) = split_url(url)?;
    let path = path.to_ascii_lowercase();
    match host.as_str() {
        "huggingface.co" => path.contains("/resolve/").then_some(Family::HuggingFace),
        "github.com" | "codeload.github.com" => GITHUB_SOURCES.iter().any(|(h, p)| *h == host && path.starts_with(p)).then_some(Family::GitHub),
        "registry.npmjs.org" => path.contains("/-/").then_some(Family::Npm),
        "nodejs.org" => path.starts_with("/dist/").then_some(Family::Node),
        _ => None,
    }
}

/// Where a redirect of `from` goes; `None` when it may not be followed.
pub(crate) fn redirect(from: &str, location: &str, keep: Family) -> Option<String> {
    let url = if location.starts_with('/') && !location.starts_with("//") {
        format!("https://{}{location}", split_url(from)?.0)
    } else {
        location.to_string()
    };
    (family(&split_url(&url)?.0) == Some(keep)).then_some(url)
}

/// The app's data folder, from kesherd's own (`<app>/kesherd`, as the desktop app passes it). Never from a request.
pub fn app_folder(data_dir: Option<&Path>) -> Option<PathBuf> {
    let dir = data_dir?;
    (dir.file_name()? == "kesherd").then(|| dir.parent().map(Path::to_path_buf))?
}

/// The folder a request's `root` names: the app's own, or one its `config.json` sets.
pub(crate) fn root_folder(app: &Path, root: &str) -> Option<PathBuf> {
    let config = fs::read_to_string(app.join("config.json")).ok().and_then(|t| Value::parse(&t));
    let set = |keys: &[&str]| {
        let value = keys.iter().try_fold(config.as_ref()?, |v, k| v.get(k))?;
        value.as_str().filter(|s| !s.is_empty()).map(PathBuf::from).filter(|p| p.is_absolute())
    };
    match root {
        "engines" => Some(app.join("engines")),
        "models" => Some(set(&["modelsDir"]).unwrap_or_else(|| app.join("models"))),
        "comfy-models" => set(&["comfyui", "modelsDir"]),
        "heavy-models" => set(&["heavyDir"]).map(|d| d.join("models")),
        _ => None,
    }
}

/// What a download into a model folder may be: model files and the text files beside them.
const MODEL_TYPES: &[&str] = &[".gguf", ".safetensors", ".sft", ".bin", ".onnx", ".onnx_data", ".pt", ".pth", ".ckpt", ".json", ".txt", ".model"];
/// What the engines folder also takes: the archives the app unpacks. A bare program is left to the app.
const ARCHIVE_TYPES: &[&str] = &[".zip", ".tgz", ".tar.gz", ".tar.xz", ".tar.bz2"];

/// Whether a file name is one the root takes.
pub(crate) fn taken_type(root: &str, name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let ends = |types: &[&str]| types.iter().any(|t| name.ends_with(t));
    ends(MODEL_TYPES) || (root == "engines" && ends(ARCHIVE_TYPES))
}

/// Whether Windows reads this file name, whatever its extension, as a device (`nul.wav`, `COM1`).
pub(crate) fn device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).to_ascii_lowercase();
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || (stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.as_bytes()[3].is_ascii_digit())
}

/// The parts of a relative path with `/` between them, each a plain file name on Windows too.
pub(crate) fn parts(path: &str) -> Option<Vec<String>> {
    let plain = |part: &str| {
        !part.is_empty()
            // Also `.` and `..`, and folders such as `.git` that tools read settings from.
            && !part.starts_with('.')
            && part.len() <= 200
            && !part.ends_with(['.', ' '])
            && !part.chars().any(|c| c.is_control() || "\\:*?\"<>|".contains(c))
            && !device_name(part)
    };
    (path.len() <= 1024 && path.split('/').all(plain)).then(|| path.split('/').map(str::to_string).collect())
}

/// One checked request.
#[derive(Debug, Clone, PartialEq)]
pub struct Job {
    url: String,
    family: Family,
    root: PathBuf,
    /// `<app>/engines`, where programs are run from.
    engines: PathBuf,
    path: Vec<String>,
    sha256: Option<String>,
    /// The most bytes taken.
    limit: u64,
}

/// Reads `{"kind": "download", "url", "root", "path", "sha256"?, "size"?}`; any other member is refused, so a request
/// cannot seem to choose a program, an argument or a header. `app` is [`app_folder`].
pub fn parse(body: &Value, app: Option<&Path>) -> Result<Job, &'static str> {
    let Value::Obj(members) = body else { return Err("the body is an object") };
    let known = ["kind", "url", "root", "path", "sha256", "size"];
    if !members.iter().all(|(k, _)| known.contains(&k.as_str())) {
        return Err("a download takes url, root, path, sha256 and size only");
    }
    let app = app.ok_or("downloads need the app's data folder")?;
    let text = |key: &str| body.get(key).and_then(Value::as_str);
    let url = text("url").ok_or("url is required")?;
    let family = source(url).ok_or("not an https address of one of the app's catalogs")?;
    let root_name = text("root").unwrap_or_default();
    let root = root_folder(app, root_name).ok_or("root is not one of the app's folders")?;
    let path = text("path").and_then(parts).ok_or("path is a plain relative path inside the folder")?;
    if !path.last().is_some_and(|name| taken_type(root_name, name)) {
        return Err("not a file type kesherd downloads into this folder");
    }
    let sha256 = match body.get("sha256") {
        None => None,
        Some(v) => Some(v.as_str().filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())).ok_or("sha256 is 64 hex characters")?.to_ascii_lowercase()),
    };
    let size = match body.get("size") {
        None => None,
        Some(v) => Some(v.as_f64().filter(|n| *n >= 1.0 && n.fract() == 0.0 && *n <= MAX_SIZE as f64).ok_or("size is a number of bytes, at most 200 GiB")? as u64),
    };
    let limit = size.map_or(MAX_UNKNOWN, |s| (s + s / 10 + SIZE_SLACK).min(MAX_SIZE));
    Ok(Job { url: url.to_string(), family, root, engines: app.join("engines"), path, sha256, limit })
}

/// The only files a download may put under `<app>/engines`: archives, which nothing runs as they are. The voice and
/// install runs start programs from there ([`crate::jobs`]), so a downloaded program or library must never land in it.
const ARCHIVES: &[&str] = &[".zip", ".tar.gz", ".tgz", ".tar.bz2", ".tar.xz"];

impl Job {
    /// Whether `name` may be written in `dir` (a real folder, links followed).
    fn may_write(&self, dir: &Path, name: &str) -> bool {
        let lower = name.to_ascii_lowercase();
        let Ok(engines) = fs::canonicalize(&self.engines) else { return true };
        !dir.starts_with(engines) || ARCHIVES.iter().any(|a| lower.ends_with(a))
    }
}

/// The program that fetches: the system's curl. `before` is only for the tests' stand-in.
#[derive(Debug, Clone)]
pub struct Curl {
    program: PathBuf,
    before: Vec<String>,
}

impl Curl {
    /// The system's curl at its fixed place; never looked up on `PATH`.
    pub fn system() -> Option<Curl> {
        #[cfg(windows)]
        let program = PathBuf::from(std::env::var_os("SystemRoot")?).join("System32").join("curl.exe");
        #[cfg(not(windows))]
        let program = PathBuf::from("/usr/bin/curl");
        (program.is_absolute() && program.is_file()).then_some(Curl { program, before: Vec::new() })
    }

    /// The whole argument list; the address is the only part that changes. `-q` must be first: no `.curlrc`. No
    /// `--location`: redirects are followed here, after their check.
    fn args(url: &str) -> [&str; 16] {
        [
            "-q", "--silent", "--include", "--globoff", "--path-as-is", "--http1.1", "--proto", "=https", "--connect-timeout", "30",
            // Under 1 byte a second for a minute is a stalled transfer.
            "--speed-limit", "1", "--speed-time", "60", "--url", url,
        ]
    }

    fn command(&self, url: &str) -> Command {
        let mut command = Command::new(&self.program);
        command.args(&self.before).args(Self::args(url));
        // No proxy, certificate or key-log variable reaches it.
        command.env_clear();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            if let Some(root) = std::env::var_os("SystemRoot") {
                command.env("SystemRoot", root);
            }
            // CREATE_NO_WINDOW
            command.creation_flags(0x0800_0000);
        }
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        command
    }
}

/// A started program and its output in pieces; dropping it stops the program.
struct Fetch {
    child: Child,
    output: Receiver<io::Result<Vec<u8>>>,
}

impl Drop for Fetch {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Fetch {
    fn start(curl: &Curl, url: &str) -> Option<Fetch> {
        let mut child = curl.command(url).spawn().ok()?;
        let mut stdout = child.stdout.take()?;
        let (send, output) = mpsc::sync_channel(8);
        // A read blocks, so it has its own thread: the run stays free to see a cancel and stop the program.
        thread::spawn(move || {
            let mut buffer = vec![0; 64 * 1024];
            loop {
                let piece = match stdout.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(n) => Ok(buffer[..n].to_vec()),
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => Err(e),
                };
                let last = piece.is_err();
                if send.send(piece).is_err() || last {
                    break;
                }
            }
        });
        Some(Fetch { child, output })
    }

    /// The next piece; an empty one at the end; `None` on a read error or a cancel.
    fn next(&mut self, control: &Control) -> Option<Vec<u8>> {
        loop {
            if control.cancelled() {
                return None;
            }
            match self.output.recv_timeout(TICK) {
                Ok(piece) => return piece.ok(),
                Err(RecvTimeoutError::Disconnected) => return Some(Vec::new()),
                Err(RecvTimeoutError::Timeout) => {}
            }
        }
    }

    /// The answer's status and headers, and the body's first bytes that came with them.
    fn head(&mut self, control: &Control) -> Option<(Head, Vec<u8>)> {
        let mut got = Vec::new();
        loop {
            if let Some(end) = got.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = Head::parse(std::str::from_utf8(&got[..end]).ok()?)?;
                got.drain(..end + 4);
                if head.status >= 200 {
                    return Some((head, got));
                }
                continue;
            }
            let piece = self.next(control)?;
            if piece.is_empty() || got.len() + piece.len() > MAX_HEADERS {
                return None;
            }
            got.extend_from_slice(&piece);
        }
    }
}

#[derive(Debug, Default)]
struct Head {
    status: u16,
    location: Option<String>,
    length: Option<u64>,
    chunked: bool,
    encoded: bool,
}

impl Head {
    fn parse(text: &str) -> Option<Head> {
        let mut lines = text.split("\r\n");
        let mut first = lines.next()?.split_ascii_whitespace();
        first.next().filter(|v| v.starts_with("HTTP/"))?;
        let mut head = Head { status: first.next()?.parse().ok()?, ..Head::default() };
        for line in lines {
            let Some((name, value)) = line.split_once(':') else { continue };
            let value = value.trim();
            match name.to_ascii_lowercase().as_str() {
                "location" => head.location = Some(value.to_string()),
                "content-length" => head.length = Some(value.parse().ok()?),
                "transfer-encoding" => head.chunked = value.eq_ignore_ascii_case("chunked"),
                "content-encoding" => head.encoded = !value.eq_ignore_ascii_case("identity"),
                _ => {}
            }
        }
        Some(head)
    }
}

/// The destination's folder, made one level at a time, so a link that leads outside the root is never written through.
pub(crate) fn folder_inside(root: &Path, parts: &[String]) -> Option<PathBuf> {
    fs::create_dir_all(root).ok()?;
    let real = fs::canonicalize(root).ok()?;
    let mut dir = real.clone();
    for part in parts {
        dir.push(part);
        match fs::symlink_metadata(&dir) {
            Ok(_) => dir = fs::canonicalize(&dir).ok().filter(|d| d.starts_with(&real) && d.is_dir())?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => fs::create_dir(&dir).ok()?,
            Err(_) => return None,
        }
    }
    Some(dir)
}

/// The destinations being written.
static BUSY: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

pub(crate) struct Claim(PathBuf);

impl Claim {
    pub(crate) fn take(dest: &Path) -> Option<Claim> {
        let mut busy = BUSY.lock().ok()?;
        busy.get_or_insert_with(HashSet::new).insert(dest.to_path_buf()).then(|| Claim(dest.to_path_buf()))
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        if let Ok(mut busy) = BUSY.lock() {
            busy.get_or_insert_with(HashSet::new).remove(&self.0);
        }
    }
}

/// How a transfer ended short of a whole, checked file.
#[derive(Debug, PartialEq)]
enum Stop {
    /// What arrived is the file's beginning: the app can go on from it.
    Short,
    /// What arrived is not to be kept.
    Bad,
}

/// Fetches into `file`, following only allowed redirects. Answers the size and the SHA-256.
fn transfer(job: &Job, curl: &Curl, control: &Control, file: &mut File) -> Result<(u64, String), Stop> {
    let mut url = job.url.clone();
    for _ in 0..=MAX_REDIRECTS {
        let mut fetch = Fetch::start(curl, &url).ok_or(Stop::Short)?;
        let (head, mut piece) = fetch.head(control).ok_or(Stop::Short)?;
        if matches!(head.status, 301 | 302 | 303 | 307 | 308) {
            url = head.location.and_then(|l| redirect(&url, &l, job.family)).ok_or(Stop::Short)?;
            continue;
        }
        // A body without a length or chunks could be cut short without a sign.
        if head.status != 200 || head.encoded || (head.length.is_none() && !head.chunked) {
            return Err(Stop::Short);
        }
        if head.length.is_some_and(|l| l > job.limit) {
            return Err(Stop::Bad);
        }
        let (mut size, mut hash) = (0u64, Sha256::new());
        loop {
            size += piece.len() as u64;
            if size > job.limit {
                return Err(Stop::Bad);
            }
            hash.update(&piece);
            file.write_all(&piece).map_err(|_| Stop::Short)?;
            control.progress(Progress { folders: head.length.unwrap_or(0), bytes: size, ..Progress::default() });
            piece = fetch.next(control).ok_or(Stop::Short)?;
            if piece.is_empty() {
                break;
            }
        }
        let ended_well = fetch.child.wait().is_ok_and(|s| s.success());
        if !ended_well || head.length.is_some_and(|l| l != size) {
            return Err(Stop::Short);
        }
        let hash = hash.hex();
        if job.sha256.as_ref().is_some_and(|want| *want != hash) {
            return Err(Stop::Bad);
        }
        return Ok((size, hash));
    }
    Err(Stop::Short)
}

/// Removes `<name>.<digits>.kpart` in `dir`. A writer still on one can then not rename it into place.
fn remove_leftovers(dir: &Path, name: &str) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let file = entry.file_name();
        let id = file.to_str().and_then(|f| f.strip_prefix(name)?.strip_prefix('.')?.strip_suffix(".kpart"));
        if id.is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// The run's work: `{"size", "sha256"}` once the file is in place under its own name. An existing file is never
/// replaced. When it fails or is cancelled, what arrived becomes the app's own `<dest>.part` (unless there is one, or
/// the bytes are wrong), so the app's downloader goes on from there.
pub fn run(job: &Job, curl: &Curl, control: &Control) -> Option<Value> {
    let (name, folders) = job.path.split_last()?;
    let dir = folder_inside(&job.root, folders)?;
    if !job.may_write(&dir, name) {
        return None;
    }
    let dest = dir.join(name);
    let _claim = Claim::take(&dest)?;
    if fs::symlink_metadata(&dest).is_ok() {
        return None;
    }
    let partial = dir.join(format!("{name}.{}.kpart", std::process::id()));
    // Leftovers of this destination (a kesherd that was ended mid-way) are removed, never written through.
    remove_leftovers(&dir, name);
    let mut file = File::options().write(true).create_new(true).open(&partial).ok()?;
    let result = transfer(job, curl, control, &mut file);
    let written = file.sync_all().is_ok();
    let length = file.metadata().map_or(0, |m| m.len());
    drop(file);
    match result {
        Ok((size, hash)) if written && !control.cancelled() && fs::symlink_metadata(&dest).is_err() => {
            fs::rename(&partial, &dest).ok()?;
            Some(Value::Obj(vec![("size".into(), Value::number(size as f64)), ("sha256".into(), Value::text(hash))]))
        }
        other => {
            let part = dir.join(format!("{name}.part"));
            let keep = other != Err(Stop::Bad) && length > 0 && fs::symlink_metadata(&part).is_err();
            if !keep || fs::rename(&partial, &part).is_err() {
                let _ = fs::remove_file(&partial);
            }
            None
        }
    }
}

#[cfg(test)]
#[path = "download_tests.rs"]
mod tests;
