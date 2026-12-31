//! "Update in parts", the client side (`packages/core/src/parts-update.ts`): the pointer file (`parts/active.json`), the
//! part folders (`core-<12 hex>`, `ui-<12 hex>`), pruning, unpacking a verified zip, and the updater's state.
//!
//! The updater reads GitHub only through [`PartsNet`] and restarts the server only through what the caller gives.
//!
//! The pointer's `dir` is only a folder name inside `parts/`, never a path. Every delete here is of a name read from
//! `parts/` itself, or of a path built from one plain name, so nothing outside that folder is touched.

use crate::parts_manifest::{self, InstalledParts as Vetted, PartsManifest, Verdict, part_matches, read_parts_floor, remember_parts_floor, vet_manifest};
use crate::zip::{read_zip, Limits};
use kesher_base::js;
use kesher_base::json::Value;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// The limits for one part's zip: the server's dist is a few thousand small files.
pub const PART_ZIP_LIMITS: Limits = Limits { archive: 600 * 1024 * 1024, files: 30_000, file: 100 * 1024 * 1024, total: 900 * 1024 * 1024 };

/// The two parts a release carries.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartName {
    Core,
    Ui,
}

/// Every part, in the order the TypeScript's `PART_NAMES` has them.
pub const PART_NAMES: [PartName; 2] = [PartName::Core, PartName::Ui];

impl PartName {
    /// `core` or `ui`.
    pub fn as_str(self) -> &'static str {
        match self {
            PartName::Core => "core",
            PartName::Ui => "ui",
        }
    }

    fn index(self) -> usize {
        self as usize
    }
}

/// One installed part in the pointer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PointerPart {
    /// The folder's name inside `parts/`, e.g. `core-0123456789ab`.
    pub dir: String,
    /// The sha256 of the zip it came from.
    pub sha256: String,
}

/// A set of parts that run together (`format` is always 1).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartsSet {
    pub version: String,
    pub min_shell: String,
    /// Indexed like [`PART_NAMES`].
    pub parts: [PointerPart; 2],
}

/// The pointer file: the set to run, the one before it (for rollback), and whether the new one is still on trial.
#[derive(Clone, Debug, PartialEq)]
pub struct PartsPointer {
    pub set: PartsSet,
    pub previous: Option<PartsSet>,
    /// `(tries, at)`.
    pub trial: Option<(f64, String)>,
}

fn is_version(s: &str) -> bool {
    let mut n = 0;
    for part in s.split('.') {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        n += 1;
    }
    n == 3
}

/// `^(core|ui)-[0-9a-f]{12}$`.
fn is_dir_name(s: &str) -> bool {
    let Some(hex) = s.strip_prefix("core-").or_else(|| s.strip_prefix("ui-")) else { return false };
    hex.len() == 12 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `^[0-9a-f]{64}$`.
fn is_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The member of an object; the last one when a key repeats, as `JSON.parse` keeps it.
fn member<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// The folder that holds the parts, the pointer and the last result, inside KesherAI's data folder.
pub fn parts_root(data_dir: &Path) -> PathBuf {
    data_dir.join("parts")
}

/// The pointer file's path.
pub fn pointer_file(data_dir: &Path) -> PathBuf {
    parts_root(data_dir).join("active.json")
}

fn last_file(data_dir: &Path) -> PathBuf {
    parts_root(data_dir).join("last.json")
}

/// The folder name of a part unpacked from a zip with this sha256.
pub fn part_dir(name: PartName, sha256: &str) -> String {
    format!("{}-{}", name.as_str(), js::head(sha256, 12))
}

/// The set when it is well formed (every part, plain folder names), otherwise `None`.
pub fn clean_set(x: &Value) -> Option<PartsSet> {
    if !matches!(x, Value::Obj(_)) || member(x, "format").and_then(Value::as_f64) != Some(1.0) {
        return None;
    }
    let version = member(x, "version")?.as_str().filter(|v| is_version(v))?;
    let min_shell = member(x, "minShell")?.as_str().filter(|v| is_version(v))?;
    let parts = member(x, "parts");
    let mut found: Vec<PointerPart> = Vec::new();
    for name in PART_NAMES {
        let p = parts.and_then(|p| member(p, name.as_str()))?;
        let dir = member(p, "dir")?.as_str()?;
        let sha256 = member(p, "sha256")?.as_str()?;
        if !is_dir_name(dir) || !dir.starts_with(&format!("{}-", name.as_str())) || !is_sha(sha256) {
            return None;
        }
        found.push(PointerPart { dir: dir.to_string(), sha256: sha256.to_string() });
    }
    let ui = found.pop()?;
    let core = found.pop()?;
    Some(PartsSet { version: version.to_string(), min_shell: min_shell.to_string(), parts: [core, ui] })
}

/// JavaScript's `String(x)` of a parsed JSON value.
fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Num(_) => match Value::number(v.as_f64().unwrap_or(f64::NAN)) {
            Value::Num(n) => n,
            _ => "NaN".into(),
        },
        Value::Str(s) => s.clone(),
        Value::Arr(items) => items.iter().map(|i| if matches!(i, Value::Null) { String::new() } else { js_string(i) }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
    }
}

/// The pointer from its parsed JSON (what `readPointer` does after `JSON.parse`).
pub fn pointer_from_value(raw: &Value) -> Option<PartsPointer> {
    let set = clean_set(raw)?;
    let previous = member(raw, "previous").and_then(clean_set);
    let trial = member(raw, "trial").and_then(|t| {
        let tries = member(t, "tries")?.as_f64()?;
        if !tries.is_finite() || tries.fract() != 0.0 || tries.abs() > 9_007_199_254_740_991.0 {
            return None;
        }
        let at = match member(t, "at") {
            None | Some(Value::Null) => String::new(),
            Some(v) => js_string(v),
        };
        Some((tries, at))
    });
    Some(PartsPointer { set, previous, trial })
}

/// Reads the pointer: `None` when there is none or it is not well formed.
pub fn read_pointer(data_dir: &Path) -> Option<PartsPointer> {
    // Lossy, as Node reads "utf8": one bad byte must not lose the pointer, or pruning would remove every part.
    let text = String::from_utf8_lossy(&fs::read(pointer_file(data_dir)).ok()?).into_owned();
    pointer_from_value(&Value::parse(&text)?)
}

fn set_value(s: &PartsSet) -> Value {
    let part = |p: &PointerPart| Value::Obj(vec![("dir".into(), Value::text(&p.dir)), ("sha256".into(), Value::text(&p.sha256))]);
    Value::Obj(vec![
        ("format".into(), Value::number(1.0)),
        ("version".into(), Value::text(&s.version)),
        ("minShell".into(), Value::text(&s.min_shell)),
        ("parts".into(), Value::Obj(PART_NAMES.iter().map(|n| (n.as_str().to_string(), part(&s.parts[n.index()]))).collect())),
    ])
}

/// The pointer as the object `writePointer` writes: the set's members, `previous`, then `trial` when there is one.
pub fn pointer_value(p: &PartsPointer) -> Value {
    let Value::Obj(mut members) = set_value(&p.set) else { unreachable!() };
    members.push(("previous".into(), p.previous.as_ref().map_or(Value::Null, set_value)));
    if let Some((tries, at)) = &p.trial {
        members.push(("trial".into(), Value::Obj(vec![("tries".into(), Value::number(*tries)), ("at".into(), Value::text(at))])));
    }
    Value::Obj(members)
}

/// `JSON.stringify(v, null, 1)`.
pub fn pretty_one(v: &Value) -> String {
    fn go(v: &Value, depth: usize, out: &mut String) {
        let pad = |n: usize, out: &mut String| out.push_str(&" ".repeat(n));
        match v {
            Value::Arr(items) if !items.is_empty() => {
                out.push_str("[\n");
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push_str(",\n");
                    }
                    pad(depth + 1, out);
                    go(item, depth + 1, out);
                }
                out.push('\n');
                pad(depth, out);
                out.push(']');
            }
            Value::Obj(members) if !members.is_empty() => {
                out.push_str("{\n");
                for (i, (k, item)) in members.iter().enumerate() {
                    if i > 0 {
                        out.push_str(",\n");
                    }
                    pad(depth + 1, out);
                    out.push_str(&Value::text(k).write());
                    out.push_str(": ");
                    go(item, depth + 1, out);
                }
                out.push('\n');
                pad(depth, out);
                out.push('}');
            }
            other => out.push_str(&other.write()),
        }
    }
    let mut out = String::new();
    go(v, 0, &mut out);
    out
}

static TMP_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis())
}

/// A temporary file next to `file`, then a rename over it: a crash leaves the old file, never half a file.
fn write_replacing(file: &Path, text: &str) -> Result<(), String> {
    let dir = file.parent().ok_or("no folder")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let n = TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = dir.join(format!(".{}.{}.{}.tmp", file.file_name().and_then(|f| f.to_str()).unwrap_or("file"), std::process::id(), n));
    // Made new with its mode, as Node's writeFile does: never readable by others, never an existing file or link.
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(&tmp).and_then(|mut f| std::io::Write::write_all(&mut f, text.as_bytes())).map_err(|e| e.to_string())?;
    fs::rename(&tmp, file).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Writes the pointer (a temporary file renamed over the old one).
pub fn write_pointer(data_dir: &Path, p: &PartsPointer) -> Result<(), String> {
    write_replacing(&pointer_file(data_dir), &pretty_one(&pointer_value(p)))
}

/// Deletes a file, a folder, or a link itself (never what a link points to). Errors are ignored, like `rm({ force })`.
fn remove_any(path: &Path) {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => {
            let _ = fs::remove_dir_all(path);
        }
        Ok(_) => {
            if fs::remove_file(path).is_err() {
                let _ = fs::remove_dir(path);
            }
        }
        Err(_) => {}
    }
}

/// Deletes part folders, staging folders and old downloads that neither the pointer's set nor its previous set uses.
/// Returns the names deleted.
pub fn prune_parts(data_dir: &Path) -> Vec<String> {
    let p = read_pointer(data_dir);
    let mut keep: Vec<&str> = Vec::new();
    if let Some(p) = &p {
        for set in std::iter::once(&p.set).chain(p.previous.as_ref()) {
            keep.extend(set.parts.iter().map(|part| part.dir.as_str()));
        }
    }
    let root = parts_root(data_dir);
    let mut gone = Vec::new();
    let Ok(entries) = fs::read_dir(&root) else { return gone };
    for entry in entries.flatten() {
        let Ok(f) = entry.file_name().into_string() else { continue };
        let skip = if is_dir_name(&f) { keep.contains(&f.as_str()) } else { !f.starts_with("staging-") && f != "downloads" };
        if skip {
            continue;
        }
        remove_any(&root.join(&f));
        gone.push(f);
    }
    gone
}

/// The manifest's part, as far as unpacking needs it (its bytes were already checked).
#[derive(Clone, Debug)]
pub struct ManifestPart {
    pub name: PartName,
    pub file: String,
    pub sha256: String,
}

/// The path of `rel` (a zip entry's name with `/`) inside `staging`, or `None` when it would leave it.
fn inside(staging: &Path, rel: &str) -> Option<PathBuf> {
    let mut out = staging.to_path_buf();
    let mut depth = 0usize;
    for seg in rel.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if depth == 0 {
                    return None;
                }
                depth -= 1;
                out.pop();
            }
            s if s.contains(['\\', ':']) => return None,
            s => {
                depth += 1;
                out.push(s);
            }
        }
    }
    (depth > 0).then_some(out)
}

fn write_files(staging: &Path, part: &ManifestPart, files: &[(String, Vec<u8>)]) -> Result<(), String> {
    for (rel, bytes) in files {
        let out = inside(staging, rel).ok_or_else(|| format!("{} has an unsafe path", part.file))?;
        fs::create_dir_all(out.parent().unwrap_or(staging)).map_err(|e| e.to_string())?;
        fs::write(&out, bytes).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Unpacks a verified zip into `parts/<name>-<sha12>`: first into a staging folder, then one rename, so a folder with
/// that name is always complete. A folder already there (the same zip unpacked before) is kept. Returns the folder's name.
pub fn unpack_part(data_dir: &Path, part: &ManifestPart, zip: &[u8]) -> Result<String, String> {
    let root = parts_root(data_dir);
    let name = part_dir(part.name, &part.sha256);
    // The name comes from a sha256 that was checked against the signed manifest; a bad one must not reach a delete.
    if name.contains(['/', '\\', ':']) || name.contains("..") {
        return Err(format!("{} has an unsafe folder name", part.file));
    }
    let target = root.join(&name);
    if target.join(".complete").exists() {
        return Ok(name);
    }
    let files = read_zip(zip, &PART_ZIP_LIMITS)?;
    if files.is_empty() {
        return Err(format!("{} is empty", part.file));
    }
    let staging = root.join(format!("staging-{name}-{}-{}", std::process::id(), now_ms()));
    let done = write_files(&staging, part, &files).and_then(|()| {
        fs::write(staging.join(".complete"), &part.sha256).map_err(|e| e.to_string())?;
        remove_any(&target);
        fs::rename(&staging, &target).map_err(|e| e.to_string())
    });
    match done {
        Ok(()) => Ok(name),
        Err(e) => {
            remove_any(&staging);
            Err(e)
        }
    }
}

/// The bulky-data drive's layout, as far as the downloads need it.
#[derive(Clone, Debug)]
pub struct DataLayout {
    pub installers: PathBuf,
    pub on_system_drive: bool,
}

/// Where the zips are downloaded: the bulky-data drive's installers folder when there is one, else `parts/downloads`.
pub fn parts_download_dir(data_dir: &Path, layout: Option<&DataLayout>) -> PathBuf {
    match layout {
        Some(l) if !l.on_system_drive => l.installers.join("kesher-parts"),
        _ => parts_root(data_dir).join("downloads"),
    }
}

/// `compareVersions` of `@kesher/shared/update-helpers`: positive when `a` is newer.
pub fn compare_versions(a: &str, b: &str) -> f64 {
    let parse = |v: &str| -> Vec<f64> { v.strip_prefix('v').unwrap_or(v).split(['.', '-']).map(parse_int).collect() };
    let (pa, pb) = (parse(a), parse(b));
    for i in 0..pa.len().max(pb.len()) {
        let (x, y) = (pa.get(i).copied().unwrap_or(0.0), pb.get(i).copied().unwrap_or(0.0));
        if x != y {
            return x - y;
        }
    }
    0.0
}

/// `Number.parseInt(x, 10) || 0`.
fn parse_int(x: &str) -> f64 {
    let t = x.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let (neg, t) = match t.as_bytes().first() {
        Some(b'-') => (true, &t[1..]),
        Some(b'+') => (false, &t[1..]),
        _ => (false, t),
    };
    let digits: String = t.chars().take_while(char::is_ascii_digit).collect();
    let n: f64 = digits.parse().unwrap_or(0.0);
    if neg {
        -n
    } else {
        n
    }
}

/// What the updater needs to know about the parts the shell started this server with.
#[derive(Clone, Debug)]
pub struct ActiveParts {
    pub version: String,
    pub hashes: Vec<(PartName, String)>,
}

/// What the updater needs from outside (the server and the shell give it; the tests give fakes).
#[derive(Clone, Debug)]
pub struct PartsUpdaterDeps {
    pub data_dir: PathBuf,
    /// `owner/repo` on GitHub.
    pub repo: String,
    /// The raw Ed25519 public keys built into the shell.
    pub keys: Vec<String>,
    /// The desktop shell's version.
    pub shell_version: String,
    pub active: Option<ActiveParts>,
    /// Whether the shell can restart the server process only (the TypeScript's `restartServer` is present).
    pub can_restart: bool,
    /// The release download base. Default `https://github.com/<repo>/releases/latest/download`.
    pub base: Option<String>,
    pub download_dir: Option<PathBuf>,
}

/// Called when the parts cannot be used: run the normal installer. An error is ignored.
pub trait PartsEvents {
    fn on_fallback(&self, reason: &str) -> Result<(), String>;
}

/// What runs now, for the plan.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstalledParts {
    pub version: String,
    pub shell: String,
    pub hashes: Vec<(PartName, String)>,
}

/// The parts updater's state. Its JSON is kept as an ordered object so the keys come out in the TypeScript's order.
pub struct PartsUpdater {
    st: Vec<(String, Value)>,
    deps: PartsUpdaterDeps,
    events: Option<Box<dyn PartsEvents>>,
    /// The last manifest that passed every check.
    manifest: Option<PartsManifest>,
    /// [`PartsUpdater::apply`] started the work [`PartsUpdater::run`] does.
    busy: bool,
}

fn put(obj: &mut Vec<(String, Value)>, key: &str, v: Value) {
    match obj.iter_mut().find(|(k, _)| k == key) {
        Some(slot) => slot.1 = v,
        None => obj.push((key.to_string(), v)),
    }
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(n @ Value::Num(_)) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Some(_) => true,
    }
}

impl PartsUpdater {
    /// A new updater in the `idle` phase.
    pub fn new(deps: PartsUpdaterDeps, events: Option<Box<dyn PartsEvents>>) -> Self {
        let mut u = PartsUpdater { st: Vec::new(), deps, events, manifest: None, busy: false };
        let running = Value::Obj(vec![("version".into(), Value::text(u.running_version())), ("fromParts".into(), Value::Bool(u.active_live().is_some()))]);
        u.st = vec![("phase".into(), Value::text("idle")), ("running".into(), running)];
        u
    }

    /// The shell's parts when they are newer than the shell itself (a newer installer makes old parts unused).
    fn active_live(&self) -> Option<&ActiveParts> {
        self.deps.active.as_ref().filter(|a| compare_versions(&a.version, &self.deps.shell_version) > 0.0)
    }

    fn running_version(&self) -> String {
        self.active_live().map_or_else(|| self.deps.shell_version.clone(), |a| a.version.clone())
    }

    /// A copy of the state.
    pub fn state(&self) -> Value {
        Value::Obj(self.st.clone())
    }

    /// What runs now, for the plan. Unknown hashes (the shell's own code) make every part count as changed.
    pub fn installed(&self) -> InstalledParts {
        InstalledParts { version: self.running_version(), shell: self.deps.shell_version.clone(), hashes: self.active_live().map(|a| a.hashes.clone()).unwrap_or_default() }
    }

    /// The release download base.
    pub fn base(&self) -> String {
        self.deps.base.clone().unwrap_or_else(|| format!("https://github.com/{}/releases/latest/download", self.deps.repo))
    }

    /// Called once at start: reads the last update's result. When it asked for a version that is not the one running now,
    /// the new server did not start and the shell rolled back: shown as a failure. An unreadable file is no result; a file
    /// that is not JSON is an error (as in the TypeScript, where `JSON.parse` throws).
    pub fn load(&mut self) -> Result<(), String> {
        let Ok(text) = fs::read_to_string(last_file(&self.deps.data_dir)) else { return Ok(()) };
        let last = Value::parse(&text).ok_or("last.json is not JSON")?;
        let Some(version) = member(&last, "version").and_then(Value::as_str) else { return Ok(()) };
        let version = version.to_string();
        let copy = |k: &str| member(&last, k).cloned();
        let mut settled: Vec<(String, Value)> = vec![("version".into(), Value::text(&version))];
        if truthy(member(&last, "pending")) {
            let ok = version == self.running_version();
            for k in ["parts", "bytes", "at"] {
                if let Some(v) = copy(k) {
                    settled.push((k.to_string(), v));
                }
            }
            settled.push(("ok".into(), Value::Bool(ok)));
            let settled = Value::Obj(settled);
            self.save_last(&settled)?;
            put(&mut self.st, "phase", Value::text(if ok { "done" } else { "failed" }));
            put(&mut self.st, "last", settled);
            if ok {
                prune_parts(&self.deps.data_dir);
            } else {
                put(&mut self.st, "error", Value::text(format!("version {version} did not start; the previous version runs again")));
                put(&mut self.st, "fallback", Value::Bool(true));
            }
            return Ok(());
        }
        for k in ["parts", "bytes", "at", "ok"] {
            if let Some(v) = copy(k) {
                settled.push((k.to_string(), v));
            }
        }
        put(&mut self.st, "last", Value::Obj(settled));
        Ok(())
    }

    fn save_last(&self, last: &Value) -> Result<(), String> {
        write_replacing(&last_file(&self.deps.data_dir), &last.write())
    }

    /// The updater could not use the parts: the state says so and the full installer is asked for.
    pub fn fallback(&mut self, reason: &str) {
        put(&mut self.st, "phase", Value::text("failed"));
        put(&mut self.st, "error", Value::text(reason));
        put(&mut self.st, "fallback", Value::Bool(true));
        if let Some(e) = &self.events {
            // The installer's own errors show on its own progress.
            let _ = e.on_fallback(reason);
        }
    }
}

/// The release's files over HTTPS. The implementation follows redirects, sends `user-agent: KesherAI` and gives up after
/// 20 seconds for a text and 15 minutes for a download.
pub trait PartsNet {
    /// A GET: the status and, on success, the text. It may stop reading after 1 MiB.
    fn text(&mut self, url: &str) -> Result<(u16, String), String>;
    /// A GET streamed into `sink`, which gets the body of a successful answer only. An error of `sink` stops it.
    fn download(&mut self, url: &str, sink: &mut dyn Write) -> Result<u16, String>;
}

const MANIFEST_MAX: usize = 256 * 1024;

/// A file that takes no more than the signed size.
struct Capped {
    file: fs::File,
    left: u64,
    taken: u64,
    over: bool,
}

impl Write for Capped {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() as u64 > self.left {
            self.over = true;
            return Err(io::Error::other("too big"));
        }
        self.file.write_all(bytes)?;
        self.left -= bytes.len() as u64;
        self.taken += bytes.len() as u64;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

/// Downloads one part into `file` and checks it against the signed manifest. Returns its bytes.
fn download_part(net: &mut dyn PartsNet, url: &str, part: &parts_manifest::ManifestPart, file: &Path, received: &mut u64) -> Result<Vec<u8>, String> {
    let name = &part.file;
    if name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return Err(format!("{name} has an unsafe name"));
    }
    fs::create_dir_all(file.parent().unwrap_or(file)).map_err(|e| e.to_string())?;
    let out = fs::File::create(file).map_err(|e| e.to_string())?;
    let mut sink = Capped { file: out, left: part.size, taken: 0, over: false };
    let answer = net.download(url, &mut sink);
    *received += sink.taken;
    if sink.over {
        return Err(format!("{name} is bigger than the signed manifest says"));
    }
    let status = answer?;
    if !(200..300).contains(&status) {
        return Err(format!("{name}: the download answered {status}"));
    }
    drop(sink);
    let bytes = fs::read(file).map_err(|e| e.to_string())?;
    if !part_matches(part, &bytes) {
        return Err(format!("{name} does not match the signed manifest (size or sha256)"));
    }
    Ok(bytes)
}

fn text_of<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a str> {
    v.and_then(|v| member(v, key)).and_then(Value::as_str)
}

impl PartsUpdater {
    fn get(&self, key: &str) -> Option<&Value> {
        self.st.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    fn set(&mut self, key: &str, value: Value) {
        put(&mut self.st, key, value);
    }

    fn unset(&mut self, key: &str) {
        self.st.retain(|(k, _)| k != key);
    }

    fn read_release(&self, net: &mut dyn PartsNet) -> Result<(PartsManifest, parts_manifest::PartsPlan), String> {
        let mut get = |name: &str| {
            let (status, text) = net.text(&format!("{}/{name}", self.base()))?;
            if !(200..300).contains(&status) {
                return Err(format!("{name}: GitHub answered {status}"));
            }
            if text.encode_utf16().count() > MANIFEST_MAX {
                return Err(format!("{name} is too big"));
            }
            Ok(text)
        };
        let (json, sig) = (get("manifest.json"), get("manifest.sig"));
        let (json, sig) = (json?, sig?);
        let floor = read_parts_floor(&self.deps.data_dir);
        let now = self.installed();
        let installed = Vetted {
            version: now.version,
            shell: now.shell,
            hashes: now.hashes.into_iter().map(|(n, h)| (n.as_str().to_string(), h)).collect(),
        };
        let mut verdict = Verdict::Unverified;
        for key in &self.deps.keys {
            verdict = vet_manifest(&json, js::trim(&sig), key, &installed, floor.as_deref());
            if !matches!(verdict, Verdict::Unverified) {
                break;
            }
        }
        match verdict {
            Verdict::Ok { manifest, plan } => Ok((manifest, plan)),
            Verdict::Rollback { version, floor } => Err(format!("the release manifest is older ({version}) than {floor}")),
            Verdict::Unverified => Err("the release manifest's signature does not verify".to_string()),
        }
    }

    /// Reads and checks the latest release's manifest. A problem is the state's `error`. `now_ms` is `Date.now()`.
    pub fn check(&mut self, net: &mut dyn PartsNet, now_ms: f64) -> Value {
        if self.busy {
            return self.state();
        }
        self.set("phase", Value::text("checking"));
        self.unset("error");
        let at = Value::text(kesher_base::date::iso(now_ms));
        match self.read_release(net) {
            Ok((manifest, plan)) => {
                let changed: Vec<Value> = plan.changed.iter().map(|p| Value::Obj(vec![("name".into(), Value::text(&p.name)), ("size".into(), Value::number(p.size as f64))])).collect();
                let bytes: u64 = plan.changed.iter().map(|p| p.size).sum();
                let failed_before = self.get("last").is_some_and(|last| !truthy(member(last, "ok")) && text_of(Some(last), "version") == Some(manifest.version.as_str()));
                let (action, why) = match plan.action {
                    "installer" => ("installer", Some("shell")),
                    "parts" if failed_before => ("installer", Some("failed-before")),
                    "parts" if !self.deps.can_restart => ("installer", Some("no-restart")),
                    action => (action, None),
                };
                let mut offer: Vec<(String, Value)> = vec![
                    ("version".into(), Value::text(&manifest.version)),
                    ("action".into(), Value::text(action)),
                    ("changed".into(), Value::Arr(changed)),
                    ("bytes".into(), Value::number(bytes as f64)),
                ];
                if let Some(why) = why {
                    offer.push(("why".into(), Value::text(why)));
                }
                self.manifest = Some(manifest);
                self.set("phase", Value::text(if action == "parts" { "ready" } else { "idle" }));
                self.set("offer", Value::Obj(offer));
                self.set("checkedAt", at);
            }
            Err(error) => {
                self.manifest = None;
                self.set("phase", Value::text("failed"));
                self.set("error", Value::text(error));
                self.set("checkedAt", at);
            }
        }
        self.state()
    }

    /// Starts an update of the changed parts: the caller then calls [`PartsUpdater::run`] in the background. A manifest
    /// that needs the full installer calls `on_fallback`.
    pub fn apply(&mut self, net: &mut dyn PartsNet, now_ms: f64) -> Value {
        if self.busy {
            return self.state();
        }
        if self.manifest.is_none() || self.get("offer").is_none() {
            self.check(net, now_ms);
        }
        let offer = self.get("offer").cloned();
        if self.manifest.is_none() {
            return self.state();
        }
        match text_of(offer.as_ref(), "action") {
            Some("parts") => {
                let total = offer.as_ref().and_then(|o| member(o, "bytes")).cloned().unwrap_or(Value::Null);
                self.busy = true;
                self.set("phase", Value::text("downloading"));
                self.set("received", Value::number(0.0));
                self.set("total", total);
                self.unset("error");
                self.unset("fallback");
            }
            Some("installer") => {
                let why = text_of(offer.as_ref(), "why").unwrap_or("shell");
                self.fallback(&format!("the full installer is needed ({why})"));
            }
            _ => {}
        }
        self.state()
    }

    /// The work [`PartsUpdater::apply`] started: download, check, unpack, swap the pointer and restart. Any error leaves
    /// the running parts as they are. It does nothing when `apply` did not start an update.
    pub fn run(&mut self, net: &mut dyn PartsNet, now_ms: f64, restart: &mut dyn FnMut() -> Result<(), String>) -> Value {
        if !self.busy {
            return self.state();
        }
        let data_dir = self.deps.data_dir.clone();
        let downloads = self.deps.download_dir.clone().unwrap_or_else(|| parts_download_dir(&data_dir, None));
        if let Err(error) = self.swap(net, now_ms, restart, &downloads) {
            remove_any(&downloads);
            prune_parts(&data_dir);
            self.fallback(&error);
        }
        self.busy = false;
        self.state()
    }

    fn swap(&mut self, net: &mut dyn PartsNet, now_ms: f64, restart: &mut dyn FnMut() -> Result<(), String>, downloads: &Path) -> Result<(), String> {
        let data_dir = self.deps.data_dir.clone();
        let manifest = self.manifest.clone().ok_or("no manifest")?;
        let offer = self.get("offer").cloned().ok_or("no offer")?;
        let at = kesher_base::date::iso(now_ms);
        prune_parts(&data_dir);
        remove_any(downloads);
        let running = self.running_version();
        let live = read_pointer(&data_dir).filter(|p| self.active_live().is_some() && p.set.version == running);
        let mut parts: [Option<PointerPart>; 2] = [None, None];
        let mut received = 0;
        for p in &manifest.parts {
            let name = PART_NAMES.into_iter().find(|n| n.as_str() == p.name).ok_or("the release carries an unknown part")?;
            if let Some(same) = live.as_ref().map(|l| &l.set.parts[name.index()]).filter(|part| part.sha256 == p.sha256) {
                parts[name.index()] = Some(same.clone());
                continue;
            }
            self.set("phase", Value::text("downloading"));
            self.set("part", Value::text(&p.name));
            let url = format!("{}/{}", self.base(), p.file);
            let bytes = download_part(net, &url, p, &downloads.join(&p.file), &mut received);
            self.set("received", Value::number(received as f64));
            let bytes = bytes?;
            self.set("phase", Value::text("unpacking"));
            let part = ManifestPart { name, file: p.file.clone(), sha256: p.sha256.clone() };
            let dir = unpack_part(&data_dir, &part, &bytes)?;
            parts[name.index()] = Some(PointerPart { dir, sha256: p.sha256.clone() });
        }
        let [Some(core), Some(ui)] = parts else { return Err("the release does not carry every part".to_string()) };
        self.set("phase", Value::text("swapping"));
        self.unset("part");
        let set = PartsSet { version: manifest.version.clone(), min_shell: manifest.min_shell.clone(), parts: [core, ui] };
        write_pointer(&data_dir, &PartsPointer { set, previous: live.map(|l| l.set), trial: Some((0.0, at.clone())) })?;
        remember_parts_floor(&data_dir, &manifest.version)?;
        remove_any(downloads);
        let names: Vec<Value> = match member(&offer, "changed") {
            Some(Value::Arr(changed)) => changed.iter().filter_map(|c| member(c, "name").cloned()).collect(),
            _ => Vec::new(),
        };
        let mut last: Vec<(String, Value)> = vec![
            ("version".into(), Value::text(&manifest.version)),
            ("parts".into(), Value::Arr(names)),
            ("bytes".into(), member(&offer, "bytes").cloned().unwrap_or(Value::Null)),
            ("at".into(), Value::text(at)),
            ("ok".into(), Value::Bool(true)),
        ];
        let shown = Value::Obj(last.clone());
        last.push(("pending".into(), Value::Bool(true)));
        self.save_last(&Value::Obj(last))?;
        self.set("phase", Value::text("restarting"));
        self.set("last", shown);
        restart()
    }
}
