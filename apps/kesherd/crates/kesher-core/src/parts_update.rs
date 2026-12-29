//! "Update in parts", the client side's files and state (`packages/core/src/parts-update.ts`): the pointer file
//! (`parts/active.json`), pruning old part folders, unpacking a verified zip, and the updater's state after a restart.
//! Every disk call goes through [`PartsDisk`]; nothing here touches the disk or the network itself.
//!
//! Not ported yet (they need the signed manifest's vetting, `parts-manifest.ts`, and the network): `check`, `apply`,
//! the download and `run` of the TypeScript `PartsUpdater`.

use std::collections::HashSet;

use kesher_base::js;
use kesher_base::json::Value;

use crate::zip::{read_zip, Limits};

/// The names of the parts, in the order the pointer lists them.
pub const PART_NAMES: [&str; 2] = ["core", "ui"];

/// The limits for one part's zip: the server's dist is a few thousand small files.
pub const PART_ZIP_LIMITS: Limits = Limits { archive: 600 * 1024 * 1024, files: 30_000, file: 100 * 1024 * 1024, total: 900 * 1024 * 1024 };

/// The disk, as the parts code needs it. Paths use `/`. A fake gives the tests a disk in memory.
pub trait PartsDisk {
    /// The file's text, or `None` when it is missing or unreadable.
    fn read_text(&self, path: &str) -> Option<String>;
    /// Writes a file (its folders are made).
    fn write_file(&mut self, path: &str, bytes: &[u8]) -> Result<(), String>;
    /// Moves a file or a folder over `to`.
    fn replace(&mut self, from: &str, to: &str) -> Result<(), String>;
    /// The names inside a folder (empty when it is missing).
    fn list(&self, dir: &str) -> Vec<String>;
    /// Deletes a file or a folder with what is in it; nothing when it is missing. Only called with a path inside a
    /// folder the caller was given, built from a plain name.
    fn remove_all(&mut self, path: &str);
    /// Whether the path exists.
    fn exists(&self, path: &str) -> bool;
    /// A new temporary name beside `file`.
    fn unique_tmp(&mut self, file: &str) -> String;
}

/// One installed part in the pointer.
#[derive(Clone, Debug, PartialEq)]
pub struct PointerPart {
    /// The folder's name inside `parts/`, e.g. `core-0123456789ab`.
    pub dir: String,
    /// The sha256 of the zip it came from.
    pub sha256: String,
}

/// A set of parts that run together; `parts` follows [`PART_NAMES`].
#[derive(Clone, Debug, PartialEq)]
pub struct PartsSet {
    pub version: String,
    pub min_shell: String,
    pub parts: [PointerPart; 2],
}

/// Set while the new set has not been healthy once.
#[derive(Clone, Debug, PartialEq)]
pub struct Trial {
    pub tries: f64,
    pub at: String,
}

/// The pointer file: the set to run, the one before it, and whether the new one is on trial.
#[derive(Clone, Debug, PartialEq)]
pub struct PartsPointer {
    pub set: PartsSet,
    pub previous: Option<PartsSet>,
    pub trial: Option<Trial>,
}

/// One part of a release, as the manifest lists it.
#[derive(Clone, Debug)]
pub struct ManifestPart {
    pub name: String,
    pub file: String,
    pub sha256: String,
    pub size: u64,
}

fn join(a: &str, b: &str) -> String {
    if a.is_empty() { b.to_string() } else { format!("{a}/{b}") }
}

fn all_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// `/^\d+\.\d+\.\d+$/`.
fn is_version(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| all_digits(p))
}

fn is_lower_hex(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `/^(core|ui)-[0-9a-f]{12}$/`.
fn is_part_dir(s: &str) -> bool {
    PART_NAMES.iter().any(|n| s.strip_prefix(n).and_then(|r| r.strip_prefix('-')).is_some_and(|h| is_lower_hex(h, 12)))
}

/// A name that is one folder entry, never a path.
fn plain_name(s: &str) -> bool {
    !s.is_empty() && s != "." && s != ".." && !s.contains(['/', '\\'])
}

/// The folder that holds the parts, the pointer and the last result.
pub fn parts_root(data_dir: &str) -> String {
    join(data_dir, "parts")
}

/// The pointer file's path.
pub fn pointer_file(data_dir: &str) -> String {
    join(&parts_root(data_dir), "active.json")
}

fn last_file(data_dir: &str) -> String {
    join(&parts_root(data_dir), "last.json")
}

/// The folder name of a part unpacked from a zip with this sha256.
pub fn part_dir(name: &str, sha256: &str) -> String {
    format!("{name}-{}", js::head(sha256, 12))
}

fn v_str(s: &str) -> Value {
    Value::text(s)
}

impl PartsSet {
    /// The set as the TypeScript's object, key order included.
    pub fn to_value(&self) -> Value {
        let parts = PART_NAMES.iter().zip(&self.parts).map(|(n, p)| ((*n).to_string(), Value::Obj(vec![("dir".into(), v_str(&p.dir)), ("sha256".into(), v_str(&p.sha256))]))).collect();
        Value::Obj(vec![("format".into(), Value::number(1.0)), ("version".into(), v_str(&self.version)), ("minShell".into(), v_str(&self.min_shell)), ("parts".into(), Value::Obj(parts))])
    }
}

impl PartsPointer {
    /// The pointer as the TypeScript's object, key order included.
    pub fn to_value(&self) -> Value {
        let Value::Obj(mut members) = self.set.to_value() else { unreachable!() };
        members.push(("previous".into(), self.previous.as_ref().map_or(Value::Null, PartsSet::to_value)));
        if let Some(t) = &self.trial {
            members.push(("trial".into(), Value::Obj(vec![("tries".into(), Value::number(t.tries)), ("at".into(), v_str(&t.at))])));
        }
        Value::Obj(members)
    }

    /// What `readPointer` makes of a parsed file: `None` when it is not well formed.
    pub fn from_value(raw: &Value) -> Option<PartsPointer> {
        let set = clean_set(raw)?;
        let previous = raw.get("previous").filter(|p| truthy(p)).and_then(clean_set);
        let trial = raw.get("trial").and_then(|t| {
            let tries = t.get("tries").and_then(Value::as_f64).filter(|x| x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_991.0)?;
            let at = match t.get("at") {
                None | Some(Value::Null) => String::new(),
                Some(v) => js_string(v),
            };
            Some(Trial { tries, at })
        });
        Some(PartsPointer { set, previous, trial })
    }
}

/// JavaScript's truthiness of a parsed JSON value.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(n) => n.parse::<f64>().is_ok_and(|x| x != 0.0 && !x.is_nan()),
        Value::Str(s) => !s.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

/// `String(value)`.
fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Num(n) => match n.parse::<f64>() {
            Ok(x) if x.is_infinite() => if x > 0.0 { "Infinity".into() } else { "-Infinity".into() },
            Ok(x) => Value::number(x).write(),
            Err(_) => n.clone(),
        },
        Value::Str(s) => s.clone(),
        Value::Arr(items) => items.iter().map(|i| if matches!(i, Value::Null) { String::new() } else { js_string(i) }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
    }
}

/// The set when it is well formed (every part, plain folder names), otherwise `None`.
pub fn clean_set(x: &Value) -> Option<PartsSet> {
    if x.get("format").and_then(Value::as_f64) != Some(1.0) {
        return None;
    }
    let version = x.get("version").and_then(Value::as_str).filter(|v| is_version(v))?;
    let min_shell = x.get("minShell").and_then(Value::as_str).filter(|v| is_version(v))?;
    let parts_in = x.get("parts");
    let mut parts = Vec::new();
    for name in PART_NAMES {
        let p = parts_in?.get(name)?;
        let dir = p.get("dir").and_then(Value::as_str).filter(|d| is_part_dir(d) && d.starts_with(&format!("{name}-")))?;
        let sha256 = p.get("sha256").and_then(Value::as_str).filter(|s| is_lower_hex(s, 64))?;
        parts.push(PointerPart { dir: dir.to_string(), sha256: sha256.to_string() });
    }
    let [core, ui]: [PointerPart; 2] = parts.try_into().ok()?;
    Some(PartsSet { version: version.to_string(), min_shell: min_shell.to_string(), parts: [core, ui] })
}

/// Reads the pointer: `None` when there is none or it is not well formed.
pub fn read_pointer(disk: &dyn PartsDisk, data_dir: &str) -> Option<PartsPointer> {
    let text = disk.read_text(&pointer_file(data_dir))?;
    PartsPointer::from_value(&Value::parse(&text)?)
}

/// `JSON.stringify(value, null, 1)`.
fn pretty(v: &Value, depth: usize, out: &mut String) {
    let pad = |out: &mut String, d: usize| {
        out.push('\n');
        out.push_str(&" ".repeat(d));
    };
    match v {
        Value::Arr(items) if !items.is_empty() => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                pad(out, depth + 1);
                pretty(item, depth + 1, out);
            }
            pad(out, depth);
            out.push(']');
        }
        Value::Obj(members) if !members.is_empty() => {
            out.push('{');
            for (i, (k, item)) in members.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                pad(out, depth + 1);
                out.push_str(&Value::Str(k.clone()).write());
                out.push_str(": ");
                pretty(item, depth + 1, out);
            }
            pad(out, depth);
            out.push('}');
        }
        other => out.push_str(&other.write()),
    }
}

/// Writes the pointer: a temporary file moved over the old one, so a crash leaves the old pointer, never half a file.
pub fn write_pointer(disk: &mut dyn PartsDisk, data_dir: &str, p: &PartsPointer) -> Result<(), String> {
    let file = pointer_file(data_dir);
    let tmp = disk.unique_tmp(&file);
    let mut text = String::new();
    pretty(&p.to_value(), 0, &mut text);
    disk.write_file(&tmp, text.as_bytes())?;
    disk.replace(&tmp, &file)
}

/// Deletes part folders, staging folders and old downloads that neither the pointer's set nor its previous set uses.
///
/// @returns The names deleted.
pub fn prune_parts(disk: &mut dyn PartsDisk, data_dir: &str) -> Vec<String> {
    let p = read_pointer(disk, data_dir);
    let mut keep: HashSet<String> = HashSet::new();
    if let Some(p) = &p {
        for set in std::iter::once(&p.set).chain(p.previous.iter()) {
            keep.extend(set.parts.iter().map(|x| x.dir.clone()));
        }
    }
    let root = parts_root(data_dir);
    let mut gone = Vec::new();
    for f in disk.list(&root) {
        let keep_it = if is_part_dir(&f) { keep.contains(&f) } else { !f.starts_with("staging-") && f != "downloads" };
        // A delete never leaves the folder it was given.
        if keep_it || !plain_name(&f) {
            continue;
        }
        disk.remove_all(&join(&root, &f));
        gone.push(f);
    }
    gone
}

/// Unpacks a verified zip into `parts/<name>-<sha12>`: first into a staging folder, then one move, so a folder with
/// that name is always complete. A folder already there (the same zip unpacked before) is kept.
///
/// @param stamp - The process id and the time, for the staging folder's name (`<pid>-<ms>`).
/// @returns The folder's name.
pub fn unpack_part(disk: &mut dyn PartsDisk, data_dir: &str, part: &ManifestPart, zip: &[u8], stamp: &str) -> Result<String, String> {
    let root = parts_root(data_dir);
    let name = part_dir(&part.name, &part.sha256);
    let target = join(&root, &name);
    if disk.exists(&join(&target, ".complete")) {
        return Ok(name);
    }
    let files = read_zip(zip, &PART_ZIP_LIMITS)?;
    if files.is_empty() {
        return Err(format!("{} is empty", part.file));
    }
    let staging = join(&root, &format!("staging-{name}-{stamp}"));
    let result = (|| {
        for (rel, bytes) in &files {
            if rel.split('/').any(|c| c.is_empty() || c == "." || c == "..") {
                return Err(format!("{} has an unsafe path", part.file));
            }
            disk.write_file(&join(&staging, rel), bytes)?;
        }
        disk.write_file(&join(&staging, ".complete"), part.sha256.as_bytes())?;
        disk.remove_all(&target);
        disk.replace(&staging, &target)
    })();
    match result {
        Ok(()) => Ok(name),
        Err(e) => {
            disk.remove_all(&staging);
            Err(e)
        }
    }
}

/// The bulky-data drive's folders, as far as the download folder needs them.
pub struct DataLayout {
    pub installers: String,
    pub on_system_drive: bool,
}

/// Where the zips are downloaded: the bulky-data drive's installers folder when there is one, else `parts/downloads`.
pub fn parts_download_dir(data_dir: &str, layout: Option<&DataLayout>) -> String {
    match layout {
        Some(l) if !l.on_system_drive => join(&l.installers, "kesher-parts"),
        _ => join(&parts_root(data_dir), "downloads"),
    }
}

/// The parts the shell started this server with.
#[derive(Clone, Debug)]
pub struct ActiveParts {
    pub version: String,
}

/// The last finished update; the members the file did not have stay absent.
#[derive(Clone, Debug, PartialEq)]
pub struct LastUpdate {
    pub version: String,
    pub parts: Option<Value>,
    pub bytes: Option<Value>,
    pub at: Option<Value>,
    pub ok: Option<Value>,
}

impl LastUpdate {
    /// The object as `JSON.stringify` would write it (undefined members left out).
    pub fn to_value(&self) -> Value {
        let mut m = vec![("version".to_string(), v_str(&self.version))];
        for (k, v) in [("parts", &self.parts), ("bytes", &self.bytes), ("at", &self.at), ("ok", &self.ok)] {
            if let Some(v) = v {
                m.push((k.to_string(), v.clone()));
            }
        }
        Value::Obj(m)
    }
}

/// The updater's state after a start (`phase`, `running`, `last`, `error`, `fallback`).
#[derive(Clone, Debug, PartialEq)]
pub struct PartsState {
    pub phase: String,
    pub running_version: String,
    pub from_parts: bool,
    pub last: Option<LastUpdate>,
    pub error: Option<String>,
    pub fallback: bool,
}

impl PartsState {
    /// The state as the TypeScript's object, key order included.
    pub fn to_value(&self) -> Value {
        let mut m = vec![
            ("phase".to_string(), v_str(&self.phase)),
            ("running".to_string(), Value::Obj(vec![("version".into(), v_str(&self.running_version)), ("fromParts".into(), Value::Bool(self.from_parts))])),
        ];
        if let Some(l) = &self.last {
            m.push(("last".into(), l.to_value()));
        }
        if let Some(e) = &self.error {
            m.push(("error".into(), v_str(e)));
        }
        if self.fallback {
            m.push(("fallback".into(), Value::Bool(true)));
        }
        Value::Obj(m)
    }
}

/// What the updater needs from outside (this part of it).
#[derive(Clone, Debug)]
pub struct PartsUpdaterDeps {
    pub data_dir: String,
    pub repo: String,
    pub shell_version: String,
    pub active: Option<ActiveParts>,
    pub base: Option<String>,
}

/// `compareVersions` of `@kesher/shared/update-helpers`: positive when `a` is newer.
fn compare_versions(a: &str, b: &str) -> f64 {
    let parse = |s: &str| -> Vec<f64> {
        s.strip_prefix('v').unwrap_or(s).split(['.', '-']).map(|x| {
            let t = x.trim_start_matches(js::js_space);
            let (sign, rest) = match t.strip_prefix('-') { Some(r) => (-1.0, r), None => (1.0, t.strip_prefix('+').unwrap_or(t)) };
            let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
            digits.parse::<f64>().map_or(0.0, |n| sign * n)
        }).collect()
    };
    let (pa, pb) = (parse(a), parse(b));
    for i in 0..pa.len().max(pb.len()) {
        let (x, y) = (pa.get(i).copied().unwrap_or(0.0), pb.get(i).copied().unwrap_or(0.0));
        if x != y {
            return x - y;
        }
    }
    0.0
}

/// The parts updater's state and its start-up reading of the last result.
pub struct PartsUpdater {
    deps: PartsUpdaterDeps,
    st: PartsState,
}

impl PartsUpdater {
    /// A new updater in the `idle` phase.
    pub fn new(deps: PartsUpdaterDeps) -> PartsUpdater {
        let mut u = PartsUpdater { st: PartsState { phase: "idle".into(), running_version: String::new(), from_parts: false, last: None, error: None, fallback: false }, deps };
        u.st.running_version = u.running_version();
        u.st.from_parts = u.active_live().is_some();
        u
    }

    /// The shell's parts when they are newer than the shell itself.
    fn active_live(&self) -> Option<&ActiveParts> {
        self.deps.active.as_ref().filter(|a| compare_versions(&a.version, &self.deps.shell_version) > 0.0)
    }

    fn running_version(&self) -> String {
        self.active_live().map_or_else(|| self.deps.shell_version.clone(), |a| a.version.clone())
    }

    /// The release download base.
    pub fn base(&self) -> String {
        self.deps.base.clone().unwrap_or_else(|| format!("https://github.com/{}/releases/latest/download", self.deps.repo))
    }

    /// A copy of the state.
    pub fn state(&self) -> PartsState {
        self.st.clone()
    }

    /// Called once at start: reads the last update's result. When it asked for a version that is not the one running
    /// now, the new server did not start and the shell rolled back: shown as a failure.
    pub fn load(&mut self, disk: &mut dyn PartsDisk) {
        let Some(raw) = disk.read_text(&last_file(&self.deps.data_dir)).and_then(|t| Value::parse(&t)) else { return };
        let Some(version) = raw.get("version").and_then(Value::as_str) else { return };
        let field = |k: &str| raw.get(k).map(normalize);
        let mut last = LastUpdate { version: version.to_string(), parts: field("parts"), bytes: field("bytes"), at: field("at"), ok: field("ok") };
        if raw.get("pending").is_some_and(truthy) {
            let ok = version == self.running_version();
            last.ok = Some(Value::Bool(ok));
            self.save_last(disk, &last);
            self.st.last = Some(last.clone());
            if ok {
                self.st.phase = "done".into();
                prune_parts(disk, &self.deps.data_dir);
            } else {
                self.st.phase = "failed".into();
                self.st.error = Some(format!("version {version} did not start; the previous version runs again"));
                self.st.fallback = true;
            }
            return;
        }
        self.st.last = Some(last);
    }

    fn save_last(&self, disk: &mut dyn PartsDisk, last: &LastUpdate) {
        let file = last_file(&self.deps.data_dir);
        let tmp = disk.unique_tmp(&file);
        if disk.write_file(&tmp, last.to_value().write().as_bytes()).is_ok() {
            let _ = disk.replace(&tmp, &file);
        }
    }
}

/// The value as `JSON.parse` then `JSON.stringify` gives it: numbers in JavaScript's form.
fn normalize(v: &Value) -> Value {
    match v {
        Value::Num(n) => n.parse::<f64>().map_or_else(|_| v.clone(), Value::number),
        Value::Arr(items) => Value::Arr(items.iter().map(normalize).collect()),
        Value::Obj(m) => Value::Obj(m.iter().map(|(k, x)| (k.clone(), normalize(x))).collect()),
        other => other.clone(),
    }
}
