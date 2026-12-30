//! "Update in parts", the files and folders side (`packages/core/src/parts-update.ts`): the pointer file
//! `parts/active.json`, the part folders `parts/<name>-<sha12>`, unpacking a verified zip, and pruning what the pointer no
//! longer uses. The pointer format is shared with `apps/desktop/src/parts-active.ts`.
//!
//! No network and no download happen here, and no program is started: the manifest check, the download and the restart
//! (`PartsUpdater.check` / `apply` / `run`) stay in the TypeScript and are listed in docs/RUST_SPLIT.md.
//!
//! Switch: this part is off by default. [`enabled`] is true only when `KESHER_RUST_PARTS_UPDATE=1`; the app keeps its
//! own TypeScript path otherwise.

use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::json::Value;
use crate::zip::{read_zip, Limits};

/// The name of the environment variable that turns this part on.
pub const SWITCH: &str = "KESHER_RUST_PARTS_UPDATE";

/// Whether this Rust part is on (off by default).
pub fn enabled() -> bool {
    enabled_for(std::env::var(SWITCH).ok().as_deref())
}

/// The switch's rule for a value: only `1` turns it on.
pub fn enabled_for(value: Option<&str>) -> bool {
    value == Some("1")
}

/// The parts, in the order the pointer writes them.
pub const PART_NAMES: [&str; 2] = ["core", "ui"];

/// The limits for one part's zip: the server's dist is a few thousand small files.
pub const PART_ZIP_LIMITS: Limits = Limits { archive: 600 << 20, files: 30_000, file: 100 << 20, total: 900 << 20 };

/// One installed part in the pointer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PointerPart {
    /// The folder's name inside `parts/`, e.g. `core-0123456789ab`.
    pub dir: String,
    /// The sha256 of the zip it came from.
    pub sha256: String,
}

/// A set of parts that run together (`parts` is in [`PART_NAMES`] order).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartsSet {
    pub version: String,
    pub min_shell: String,
    pub parts: [PointerPart; 2],
}

/// The pointer file: the set to run, the one before it (for rollback), and whether the new one is still on trial.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartsPointer {
    pub set: PartsSet,
    pub previous: Option<PartsSet>,
    /// `(tries, at)`, set while the new set has not been healthy once.
    pub trial: Option<(i64, String)>,
}

/// A part from the manifest, as far as unpacking needs it.
#[derive(Clone, Debug)]
pub struct ManifestPart {
    pub name: String,
    pub file: String,
    pub sha256: String,
}

fn is_version(s: &str) -> bool {
    let p: Vec<&str> = s.split('.').collect();
    p.len() == 3 && p.iter().all(|x| !x.is_empty() && x.bytes().all(|b| b.is_ascii_digit()))
}

fn is_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// `(core|ui)-[0-9a-f]{12}`.
fn is_dir(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("core-").or_else(|| s.strip_prefix("ui-")) else { return false };
    rest.len() == 12 && rest.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The folder that holds the parts, the pointer and the last result, inside KesherAI's data folder.
pub fn parts_root(data_dir: &Path) -> PathBuf {
    data_dir.join("parts")
}

/// The pointer file's path.
pub fn pointer_file(data_dir: &Path) -> PathBuf {
    parts_root(data_dir).join("active.json")
}

/// The file that keeps the last update's result across the server restart.
fn last_file(data_dir: &Path) -> PathBuf {
    parts_root(data_dir).join("last.json")
}

/// The folder name of a part unpacked from a zip with this sha256.
pub fn part_dir(name: &str, sha256: &str) -> String {
    format!("{name}-{}", sha256.chars().take(12).collect::<String>())
}

/// The set when it is well formed (every part, plain folder names), otherwise `None`.
pub fn clean_set(x: &Value) -> Option<PartsSet> {
    if !matches!(x, Value::Obj(_)) || x.get("format").and_then(Value::as_f64) != Some(1.0) {
        return None;
    }
    let version = x.get("version").and_then(Value::as_str).filter(|v| is_version(v))?;
    let min_shell = x.get("minShell").and_then(Value::as_str).filter(|v| is_version(v))?;
    let parts = x.get("parts");
    let mut out: Vec<PointerPart> = Vec::new();
    for name in PART_NAMES {
        let p = parts.and_then(|p| p.get(name))?;
        let dir = p.get("dir").and_then(Value::as_str).filter(|d| is_dir(d) && d.starts_with(&format!("{name}-")))?;
        let sha256 = p.get("sha256").and_then(Value::as_str).filter(|s| is_sha(s))?;
        out.push(PointerPart { dir: dir.to_string(), sha256: sha256.to_string() });
    }
    let ui = out.pop()?;
    let core = out.pop()?;
    Some(PartsSet { version: version.to_string(), min_shell: min_shell.to_string(), parts: [core, ui] })
}

/// JavaScript's `String(x)` for the values a pointer's `trial.at` can hold.
fn js_string(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Num(n)) => n.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Arr(_)) => String::new(),
        Some(Value::Obj(_)) => "[object Object]".to_string(),
    }
}

/// The pointer from its JSON text; `None` when it is not well formed.
pub fn parse_pointer(text: &str) -> Option<PartsPointer> {
    let raw = Value::parse(text)?;
    let set = clean_set(&raw)?;
    let previous = raw.get("previous").and_then(clean_set);
    let trial = raw.get("trial").and_then(|t| {
        let n = t.get("tries").and_then(Value::as_f64)?;
        (n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0).then(|| (n as i64, js_string(t.get("at"))))
    });
    Some(PartsPointer { set, previous, trial })
}

/// Reads the pointer: `None` when there is none or it is not well formed.
pub fn read_pointer(data_dir: &Path) -> Option<PartsPointer> {
    parse_pointer(&fs::read_to_string(pointer_file(data_dir)).ok()?)
}

fn set_value(s: &PartsSet) -> Value {
    let part = |p: &PointerPart| Value::Obj(vec![("dir".into(), Value::text(&p.dir)), ("sha256".into(), Value::text(&p.sha256))]);
    let parts = PART_NAMES.iter().zip(&s.parts).map(|(n, p)| (n.to_string(), part(p))).collect();
    Value::Obj(vec![("format".into(), Value::Num("1".into())), ("version".into(), Value::text(&s.version)), ("minShell".into(), Value::text(&s.min_shell)), ("parts".into(), Value::Obj(parts))])
}

/// The pointer as a JSON value, members in the TypeScript's order.
pub fn pointer_value(p: &PartsPointer) -> Value {
    let Value::Obj(mut members) = set_value(&p.set) else { unreachable!() };
    members.push(("previous".into(), p.previous.as_ref().map_or(Value::Null, set_value)));
    if let Some((tries, at)) = &p.trial {
        members.push(("trial".into(), Value::Obj(vec![("tries".into(), Value::Num(tries.to_string())), ("at".into(), Value::text(at))])));
    }
    Value::Obj(members)
}

/// `JSON.stringify(value, null, 1)`.
pub fn pretty(v: &Value) -> String {
    fn go(v: &Value, depth: usize, out: &mut String) {
        let pad = |n: usize| " ".repeat(n);
        match v {
            Value::Arr(a) if !a.is_empty() => {
                out.push_str("[\n");
                for (i, x) in a.iter().enumerate() {
                    out.push_str(&pad(depth + 1));
                    go(x, depth + 1, out);
                    out.push_str(if i + 1 < a.len() { ",\n" } else { "\n" });
                }
                out.push_str(&pad(depth));
                out.push(']');
            }
            Value::Obj(m) if !m.is_empty() => {
                out.push_str("{\n");
                for (i, (k, x)) in m.iter().enumerate() {
                    out.push_str(&pad(depth + 1));
                    out.push_str(&Value::text(k).write());
                    out.push_str(": ");
                    go(x, depth + 1, out);
                    out.push_str(if i + 1 < m.len() { ",\n" } else { "\n" });
                }
                out.push_str(&pad(depth));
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

/// A temporary name beside `file` that no other write can pick: the process id plus a counter.
pub fn unique_tmp(file: &Path) -> PathBuf {
    let n = TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    let mut name = file.as_os_str().to_os_string();
    name.push(format!(".{}-{n}.tmp", std::process::id()));
    PathBuf::from(name)
}

/// Puts a finished temporary file (or folder) in place of the real one. Windows refuses to replace what another reader
/// has open at that moment, so it tries again a few times before giving up.
pub fn replace_file(tmp: &Path, file: &Path) -> std::io::Result<()> {
    for i in 0..=20u64 {
        match fs::rename(tmp, file) {
            Ok(()) => return Ok(()),
            Err(e) if i < 20 && e.kind() == ErrorKind::PermissionDenied => std::thread::sleep(Duration::from_millis(25 + i * 25)),
            Err(e) => return Err(e),
        }
    }
    unreachable!()
}

/// Writes the pointer: a temporary file renamed over the old one, so a crash leaves the old pointer, never half a file.
pub fn write_pointer(data_dir: &Path, p: &PartsPointer) -> Result<(), String> {
    write_atomic(&pointer_file(data_dir), &pretty(&pointer_value(p)))
}

fn write_atomic(file: &Path, text: &str) -> Result<(), String> {
    let io = |e: std::io::Error| e.to_string();
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir).map_err(io)?;
    }
    let tmp = unique_tmp(file);
    fs::write(&tmp, text).map_err(io)?;
    replace_file(&tmp, file).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Removes one entry of the parts folder (a folder, a file, or a link itself, never what a link points to).
fn remove_entry(path: &Path) {
    let Ok(meta) = fs::symlink_metadata(path) else { return };
    let _ = if meta.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) };
}

/// Deletes part folders, staging folders and old downloads that neither the pointer's set nor its previous set uses.
/// Only direct entries of `parts/` are touched. Returns the names deleted (sorted).
pub fn prune_parts(data_dir: &Path) -> Vec<String> {
    let p = read_pointer(data_dir);
    let mut keep: HashSet<String> = HashSet::new();
    if let Some(p) = &p {
        for set in std::iter::once(&p.set).chain(p.previous.iter()) {
            keep.extend(set.parts.iter().map(|x| x.dir.clone()));
        }
    }
    let root = parts_root(data_dir);
    let mut names: Vec<String> = fs::read_dir(&root).map(|d| d.flatten().filter_map(|e| e.file_name().into_string().ok()).collect()).unwrap_or_default();
    names.sort();
    let mut gone = Vec::new();
    for f in names {
        let skip = if is_dir(&f) { keep.contains(&f) } else { !f.starts_with("staging-") && f != "downloads" };
        if skip {
            continue;
        }
        remove_entry(&root.join(&f));
        gone.push(f);
    }
    gone
}

/// Unpacks a verified zip into `parts/<name>-<sha12>`: first into a staging folder, then one rename, so a folder with that
/// name is always complete. A folder already there (the same zip unpacked before) is kept. Returns the folder's name.
pub fn unpack_part(data_dir: &Path, part: &ManifestPart, zip: &[u8]) -> Result<String, String> {
    let root = parts_root(data_dir);
    let name = part_dir(&part.name, &part.sha256);
    let target = root.join(&name);
    if target.join(".complete").exists() {
        return Ok(name);
    }
    let files = read_zip(zip, &PART_ZIP_LIMITS)?;
    if files.is_empty() {
        return Err(format!("{} is empty", part.file));
    }
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let staging = root.join(format!("staging-{name}-{}-{millis}", std::process::id()));
    let work = || -> Result<(), String> {
        let io = |e: std::io::Error| e.to_string();
        for (rel, bytes) in &files {
            let mut out = staging.clone();
            for seg in rel.split('/') {
                if seg.is_empty() || seg == "." || seg == ".." || seg.contains(['\\', ':']) {
                    return Err(format!("{} has an unsafe path", part.file));
                }
                out.push(seg);
            }
            fs::create_dir_all(out.parent().unwrap_or(&staging)).map_err(io)?;
            fs::write(&out, bytes).map_err(io)?;
        }
        fs::write(staging.join(".complete"), &part.sha256).map_err(io)?;
        remove_entry(&target);
        replace_file(&staging, &target).map_err(io)
    };
    if let Err(e) = work() {
        remove_entry(&staging);
        return Err(e);
    }
    Ok(name)
}

/// Where the zips are downloaded: the bulky-data drive's installers folder (`installers`, only when that drive is not the
/// system drive) as `kesher-parts`, else `parts/downloads`.
pub fn parts_download_dir(data_dir: &Path, installers_off_system: Option<&Path>) -> PathBuf {
    match installers_off_system {
        Some(dir) => dir.join("kesher-parts"),
        None => parts_root(data_dir).join("downloads"),
    }
}

/// The version order of `compareVersions` in `packages/shared/src/update-helpers.ts`.
pub fn compare_versions(a: &str, b: &str) -> i64 {
    let parts = |v: &str| -> Vec<i64> {
        let v = v.strip_prefix('v').unwrap_or(v);
        v.split(['.', '-']).map(|x| x.chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap_or(0)).collect()
    };
    let (pa, pb) = (parts(a), parts(b));
    for i in 0..pa.len().max(pb.len()) {
        let (x, y) = (pa.get(i).copied().unwrap_or(0), pb.get(i).copied().unwrap_or(0));
        if x != y {
            return x - y;
        }
    }
    0
}

/// What the updater needs from outside for its state (the full list is `PartsUpdaterDeps` in the TypeScript).
#[derive(Clone, Debug)]
pub struct PartsUpdaterDeps {
    pub data_dir: PathBuf,
    pub shell_version: String,
    /// The version the shell started this server's parts with (absent: the shell's own built-in code).
    pub active_version: Option<String>,
}

/// The step the updater is on, as the page shows it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartsState {
    pub phase: &'static str,
    pub running_version: String,
    pub from_parts: bool,
    pub error: Option<String>,
    pub fallback: bool,
    /// `(version, ok)` of the last finished update.
    pub last: Option<(String, bool)>,
}

/// The parts updater's state and its start-up read of the last result. The check, the download and the swap stay in the
/// TypeScript.
pub struct PartsUpdater {
    deps: PartsUpdaterDeps,
    st: PartsState,
}

impl PartsUpdater {
    /// A new updater, idle.
    pub fn new(deps: PartsUpdaterDeps) -> PartsUpdater {
        let live = Self::live_version(&deps);
        let st = PartsState { phase: "idle", running_version: live.clone().unwrap_or_else(|| deps.shell_version.clone()), from_parts: live.is_some(), error: None, fallback: false, last: None };
        PartsUpdater { deps, st }
    }

    /// The shell's parts when they are newer than the shell itself (a newer installer makes old parts unused).
    fn live_version(deps: &PartsUpdaterDeps) -> Option<String> {
        deps.active_version.clone().filter(|v| compare_versions(v, &deps.shell_version) > 0)
    }

    /// A copy of the state.
    pub fn state(&self) -> PartsState {
        self.st.clone()
    }

    /// Called once at start: reads the last update's result. When it asked for a version that is not the one running now,
    /// the new server did not start and the shell rolled back: shown as a failure, and that version goes to the installer.
    pub fn load(&mut self) {
        let Some(last) = fs::read_to_string(last_file(&self.deps.data_dir)).ok().and_then(|t| Value::parse(&t)) else { return };
        let Some(version) = last.get("version").and_then(Value::as_str).map(str::to_string) else { return };
        let pending = matches!(last.get("pending"), Some(Value::Bool(true)));
        if !pending {
            let ok = matches!(last.get("ok"), Some(Value::Bool(true)));
            self.st.last = Some((version, ok));
            return;
        }
        let ok = version == self.st.running_version;
        let Value::Obj(mut members) = last else { return };
        members.retain(|(k, _)| k != "pending" && k != "ok");
        members.push(("ok".into(), Value::Bool(ok)));
        let _ = write_atomic(&last_file(&self.deps.data_dir), &Value::Obj(members).write());
        if ok {
            self.st.phase = "done";
            prune_parts(&self.deps.data_dir);
        } else {
            self.st.phase = "failed";
            self.st.error = Some(format!("version {version} did not start; the previous version runs again"));
            self.st.fallback = true;
        }
        self.st.last = Some((version, ok));
    }
}
