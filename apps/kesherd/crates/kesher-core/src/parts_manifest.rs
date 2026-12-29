//! `parts-manifest.ts` (the signed manifest of updates in parts), `parts-floor.ts` (the anti-rollback floor) and
//! `versions.ts` (the kept versions of a document). Signatures are Ed25519 with the `aws-lc-rs` already here. Nothing
//! calls it yet (CX6.2).

use std::cmp::Ordering;
use std::fs;
use std::path::{Path, PathBuf};

use aws_lc_rs::signature::{Ed25519KeyPair, UnparsedPublicKey, ED25519};

use crate::json::Value;
use crate::plugin_updates::compare_versions;

/// The parts a release may carry.
pub const PART_NAMES: [&str; 2] = ["core", "ui"];
/// The biggest single part a manifest may name.
pub const MAX_PART_BYTES: f64 = (600u64 << 20) as f64;

/// One part of a release.
#[derive(Debug, Clone, PartialEq)]
pub struct ManifestPart {
    /// `core` or `ui`.
    pub name: String,
    /// File name beside the manifest.
    pub file: String,
    /// Lowercase hex SHA-256 of the file.
    pub sha256: String,
    /// Size in bytes.
    pub size: u64,
}

impl ManifestPart {
    /// The part, its members in the signed order.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("name".into(), Value::text(&self.name)),
            ("file".into(), Value::text(&self.file)),
            ("sha256".into(), Value::text(&self.sha256)),
            ("size".into(), Value::number(self.size as f64)),
        ])
    }
}

/// The signed list of a release's parts (format 1).
#[derive(Debug, Clone, PartialEq)]
pub struct PartsManifest {
    /// The release version.
    pub version: String,
    /// The oldest shell version that can load the parts.
    pub min_shell: String,
    /// The parts.
    pub parts: Vec<ManifestPart>,
}

impl PartsManifest {
    /// The manifest, its members in the signed order.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("format".into(), Value::number(1.0)),
            ("version".into(), Value::text(&self.version)),
            ("minShell".into(), Value::text(&self.min_shell)),
            ("parts".into(), Value::Arr(self.parts.iter().map(ManifestPart::to_value).collect())),
        ])
    }

    /// The exact bytes that are signed.
    pub fn canonical(&self) -> String {
        self.to_value().write()
    }
}

/// `^\d+\.\d+\.\d+$`.
fn version(s: &str) -> bool {
    s.split('.').count() == 3 && s.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

fn sha256_text(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.zip$`.
fn file_name(s: &str) -> bool {
    s.strip_suffix(".zip").is_some_and(|stem| {
        (1..=81).contains(&stem.len()) && stem.as_bytes()[0].is_ascii_alphanumeric() && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    })
}

/// Reads a parsed manifest; the error says why it is not usable.
pub fn read_manifest(m: &Value) -> Result<PartsManifest, String> {
    if !matches!(m, Value::Obj(_) | Value::Arr(_)) {
        return Err("not an object".into());
    }
    if m.get("format").and_then(Value::as_f64) != Some(1.0) {
        return Err("unknown format".into());
    }
    let text = |v: &Value, key: &str, ok: fn(&str) -> bool| v.get(key).and_then(Value::as_str).filter(|s| ok(s)).map(str::to_string);
    let release = text(m, "version", version).ok_or("bad version")?;
    let min_shell = text(m, "minShell", version).ok_or("bad minShell")?;
    let list = match m.get("parts") {
        Some(Value::Arr(list)) if !list.is_empty() => list,
        _ => return Err("no parts".into()),
    };
    let mut parts: Vec<ManifestPart> = Vec::new();
    for p in list {
        let name = text(p, "name", |n| PART_NAMES.contains(&n)).ok_or("unknown part name")?;
        if parts.iter().any(|q| q.name == name) {
            return Err(format!("part {name} twice"));
        }
        let file = text(p, "file", file_name).ok_or_else(|| format!("bad file name for {name}"))?;
        let sha256 = text(p, "sha256", sha256_text).ok_or_else(|| format!("bad sha256 for {name}"))?;
        let size = p.get("size").and_then(Value::as_f64).filter(|s| s.fract() == 0.0 && *s > 0.0 && *s <= MAX_PART_BYTES);
        let size = size.ok_or_else(|| format!("bad size for {name}"))? as u64;
        parts.push(ManifestPart { name, file, sha256, size });
    }
    Ok(PartsManifest { version: release, min_shell, parts })
}

/// Builds the manifest from the packed parts: name, file name, bytes.
pub fn build_manifest(release: &str, min_shell: &str, files: &[(&str, &str, &[u8])]) -> Result<PartsManifest, String> {
    let parts = files.iter().map(|(name, file, bytes)| ManifestPart { name: name.to_string(), file: file.to_string(), sha256: crate::hash::sha256(bytes), size: bytes.len() as u64 });
    let manifest = PartsManifest { version: release.to_string(), min_shell: min_shell.to_string(), parts: parts.collect() };
    read_manifest(&manifest.to_value())
}

/// `Buffer.from(text, "base64")`: what is not of the alphabet (either one) is skipped, `=` ends.
pub(crate) fn base64(text: &str) -> Vec<u8> {
    let (mut out, mut bits, mut have) = (Vec::new(), 0u32, 0);
    for b in text.bytes() {
        let digit = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        };
        bits = (bits << 6) | u32::from(digit);
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
        }
    }
    out
}

fn to_base64(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() { char::from(ABC[(n >> (18 - 6 * i) & 63) as usize]) } else { '=' });
        }
    }
    out
}

/// The detached signature of a manifest, base64; `seed` is the raw 32-byte Ed25519 seed, base64.
pub fn sign_manifest(m: &PartsManifest, seed: &str) -> Result<String, String> {
    let bad = "the signing key must be a 32-byte Ed25519 seed (base64)";
    let key = Ed25519KeyPair::from_seed_unchecked(&base64(seed)).map_err(|_| bad.to_string())?;
    Ok(to_base64(key.sign(m.canonical().as_bytes()).as_ref()))
}

/// The manifest when it is well formed and genuine.
pub fn verify_manifest(json: &str, signature: &str, public_key: &str) -> Option<PartsManifest> {
    let parsed = crate::js_coerce::as_parsed(Value::parse(json)?);
    let manifest = read_manifest(&parsed).ok()?;
    let raw = base64(public_key);
    if raw.len() != 32 {
        return None;
    }
    UnparsedPublicKey::new(&ED25519, raw).verify(manifest.canonical().as_bytes(), &base64(signature)).ok()?;
    Some(manifest)
}

/// Whether downloaded bytes are exactly the part the manifest promised.
pub fn part_matches(part: &ManifestPart, bytes: &[u8]) -> bool {
    bytes.len() as u64 == part.size && crate::hash::sha256(bytes) == part.sha256
}

/// What the updater knows about the running app.
#[derive(Debug, Clone, Default)]
pub struct InstalledParts {
    /// The running release.
    pub version: String,
    /// The desktop shell's version.
    pub shell: String,
    /// The SHA-256 of each installed part, by name.
    pub hashes: Vec<(String, String)>,
}

/// What the updater should do.
#[derive(Debug, Clone, PartialEq)]
pub struct PartsPlan {
    /// `parts`, `installer` or `none`.
    pub action: &'static str,
    /// The parts to download.
    pub changed: Vec<ManifestPart>,
}

/// Decides what to download from a verified manifest.
pub fn plan_parts_update(m: &PartsManifest, installed: &InstalledParts) -> PartsPlan {
    let plan = |action, changed| PartsPlan { action, changed };
    if compare_versions(&m.version, &installed.version) != Ordering::Greater {
        return plan("none", Vec::new());
    }
    if compare_versions(&installed.shell, &m.min_shell) == Ordering::Less {
        return plan("installer", Vec::new());
    }
    let changed: Vec<ManifestPart> = m.parts.iter().filter(|p| !installed.hashes.iter().any(|(n, h)| *n == p.name && *h == p.sha256)).cloned().collect();
    plan(if changed.is_empty() { "none" } else { "parts" }, changed)
}

/// The answer of [`vet_manifest`].
#[derive(Debug, Clone, PartialEq)]
pub enum Verdict {
    /// Genuine and not older.
    Ok {
        /// The manifest.
        manifest: PartsManifest,
        /// What to do with it.
        plan: PartsPlan,
    },
    /// Not well formed or not genuine.
    Unverified,
    /// Genuine but older than the installed or the highest accepted release.
    Rollback {
        /// Its version.
        version: String,
        /// The version it may not go under.
        floor: String,
    },
}

/// The anti-rollback gate.
pub fn vet_manifest(json: &str, signature: &str, public_key: &str, installed: &InstalledParts, floor: Option<&str>) -> Verdict {
    let Some(manifest) = verify_manifest(json, signature, public_key) else { return Verdict::Unverified };
    let high = raised_floor(floor, &installed.version);
    if compare_versions(&manifest.version, &high) == Ordering::Less {
        return Verdict::Rollback { version: manifest.version, floor: high };
    }
    let plan = plan_parts_update(&manifest, installed);
    Verdict::Ok { manifest, plan }
}

/// The floor after a manifest was accepted: it only rises.
pub fn raised_floor(floor: Option<&str>, accepted: &str) -> String {
    match floor {
        Some(f) if version(f) && compare_versions(f, accepted) == Ordering::Greater => f.to_string(),
        _ => accepted.to_string(),
    }
}

/// The floor file inside KesherAI's data folder.
pub fn floor_file(root: &Path) -> PathBuf {
    root.join("parts-floor.json")
}

/// The kept floor; `None` when there is none or the file is not a plain version.
pub fn read_parts_floor(root: &Path) -> Option<String> {
    let text = String::from_utf8_lossy(&fs::read(floor_file(root)).ok()?).into_owned();
    let v = crate::js_coerce::as_parsed(Value::parse(&text)?);
    v.get("version").and_then(Value::as_str).filter(|s| version(s)).map(str::to_string)
}

/// Raises the kept floor to an accepted version (never lowers it); returns the floor now kept.
pub fn remember_parts_floor(root: &Path, accepted: &str) -> Result<String, String> {
    if !version(accepted) {
        return Err("not a version".into());
    }
    let now = raised_floor(read_parts_floor(root).as_deref(), accepted);
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let text = Value::Obj(vec![("version".into(), Value::text(&now))]).write();
    crate::store::chats::write_atomic(&floor_file(root), text.as_bytes()).map_err(|e| e.to_string())?;
    // The TypeScript writes it for this user only.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(floor_file(root), fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    Ok(now)
}

/// How many earlier versions an item keeps.
pub const MAX_VERSIONS: usize = 20;
/// Typing within this long after the last version is merged into it (ms).
pub const MERGE_MS: f64 = 60_000.0;

/// One kept version: the item's revision and time then, its number and its content.
#[derive(Debug, Clone, PartialEq)]
pub struct VersionEntry {
    /// The revision.
    pub rev: f64,
    /// The time, ISO.
    pub at: String,
    /// The content's members.
    pub content: Vec<(String, Value)>,
    /// Its number (older files have none).
    pub ver: Option<u64>,
}

/// The fields of an item that has versions.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Versioned {
    /// The current state's number.
    pub ver: Option<u64>,
    /// The kept versions.
    pub versions: Vec<VersionEntry>,
    /// The current state came from a tool or a restore.
    pub sealed: bool,
}

/// The current state's version number.
pub fn version_number(item: &Versioned) -> u64 {
    item.ver.unwrap_or(item.versions.len() as u64 + 1)
}

/// Keeps the state before a change as a version when the change is a new one; `force` for a tool's edit or a restore.
pub fn keep_version(item: &mut Versioned, before: VersionEntry, force: bool) -> bool {
    let ms = |at: &str| crate::sessions_usage::iso_ms(at.as_bytes());
    let merge = !force && !item.sealed && item.versions.last().is_some_and(|last| matches!((ms(&before.at), ms(&last.at)), (Some(now), Some(then)) if now - then <= MERGE_MS));
    item.sealed = force;
    if merge {
        return false;
    }
    let ver = version_number(item);
    item.versions.push(VersionEntry { ver: Some(ver), ..before });
    let over = item.versions.len().saturating_sub(MAX_VERSIONS);
    item.versions.drain(..over);
    item.ver = Some(ver + 1);
    true
}
