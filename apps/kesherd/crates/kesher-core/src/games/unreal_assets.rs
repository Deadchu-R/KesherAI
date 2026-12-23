//! Unreal assets in the project index (K146), as packages/core's unreal-assets.ts and uasset.ts's `readUassetFile` do
//! it: each package's class, parent and the /Game packages it uses, read from its header with no engine and kept by
//! file time and size. Change them together; `tests/games_index.rs` replays what the TypeScript writes.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use crate::games::index::Asset;
use crate::games::uasset::{header_bytes_needed, package_file_of, package_name_of, parse_uasset_header, uasset_summary, UassetHeader};

const FIRST_READ: u64 = 16 * 1024;
/// The index reads at most this much of each header (most are a few KB).
const INDEX_BYTES: u64 = 2 * 1024 * 1024;
const MAX_CACHE: usize = 200_000;
/// A file found only in the cloud is looked at again after this long.
const CLOUD_RECHECK: Duration = Duration::from_secs(10 * 60);

/// What the index keeps of one package.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AssetInfo {
    pub class_name: Option<String>,
    pub kind: Option<String>,
    pub parent: Option<String>,
    /// /Game packages it imports.
    pub uses: Vec<String>,
    /// /Game packages it references softly.
    pub soft: Vec<String>,
    /// Only in OneDrive (not downloaded): not read.
    pub cloud_only: bool,
}

struct Kept {
    modified: Option<SystemTime>,
    size: u64,
    at: Instant,
    info: AssetInfo,
}

fn cache() -> std::sync::MutexGuard<'static, HashMap<PathBuf, Kept>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Kept>>> = OnceLock::new();
    CACHE.get_or_init(Mutex::default).lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// A OneDrive placeholder on Windows (reading it would start a download): by its attributes, as std gives no blocks.
#[cfg(windows)]
fn cloud_only(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    // OFFLINE, RECALL_ON_OPEN, RECALL_ON_DATA_ACCESS.
    meta.len() >= 4096 && meta.file_attributes() & (0x1000 | 0x0004_0000 | 0x0040_0000) != 0
}

#[cfg(not(windows))]
fn cloud_only(_: &std::fs::Metadata) -> bool {
    false
}

/// The header of a package file: a first piece, then as much as it says it needs, up to the index's limit.
fn read_header(path: &Path, size: u64) -> Option<UassetHeader> {
    let file = File::open(path).ok()?;
    let mut bytes = Vec::new();
    (&file).take(FIRST_READ.min(size)).read_to_end(&mut bytes).ok()?;
    let want = header_bytes_needed(&bytes).map_or(0, |n| n.max(0) as u64).min(size).min(INDEX_BYTES);
    let have = bytes.len() as u64;
    if want > have {
        (&file).take(want - have).read_to_end(&mut bytes).ok()?;
    }
    Some(parse_uasset_header(&bytes))
}

/// One package's info, from the cache while its time and size are the same; `None` when it is not there or cannot
/// be read.
pub fn asset_info(path: &Path) -> Option<AssetInfo> {
    let meta = std::fs::metadata(path).ok().filter(|m| m.is_file())?;
    let (modified, size, placeholder) = (meta.modified().ok(), meta.len(), cloud_only(&meta));
    if let Some(hit) = cache().get(path) {
        let fresh = if hit.info.cloud_only { placeholder || hit.at.elapsed() < CLOUD_RECHECK } else { !placeholder };
        if hit.modified == modified && hit.size == size && fresh {
            return Some(hit.info.clone());
        }
    }
    let info = if placeholder {
        AssetInfo { cloud_only: true, ..AssetInfo::default() }
    } else {
        let header = read_header(path, size)?;
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        let stem = name.rfind('.').filter(|at| at + 1 < name.len()).map_or(name, |at| &name[..at]);
        let summary = uasset_summary(&header, Some(stem));
        let game = |list: &[String]| list.iter().filter(|p| p.starts_with("/Game/")).cloned().collect();
        AssetInfo { class_name: summary.class_name, kind: summary.kind, parent: summary.parent, uses: game(&header.hard_packages), soft: game(&header.soft_packages), cloud_only: false }
    };
    let mut kept = cache();
    if kept.len() >= MAX_CACHE {
        kept.clear();
    }
    kept.insert(path.to_path_buf(), Kept { modified, size, at: Instant::now(), info: info.clone() });
    Some(info)
}

fn unreal(path: &str) -> bool {
    let low = path.to_ascii_lowercase();
    low.ends_with(".uasset") || low.ends_with(".umap")
}

/// Gives Unreal packages their kind and parent from their headers, for as long as the budget lasts. Returns whether
/// every package was read, and how many are only in the cloud.
pub fn with_unreal_kinds(root: &Path, assets: &mut [Asset], budget: Duration) -> (bool, usize) {
    let until = Instant::now() + budget;
    let mut only_cloud = 0;
    for asset in assets.iter_mut().filter(|a| unreal(&a.path)) {
        if Instant::now() > until {
            return (false, only_cloud);
        }
        let Some(info) = asset_info(&root.join(&asset.path)) else { continue };
        only_cloud += usize::from(info.cloud_only);
        if info.class_name.is_some() {
            if let Some(kind) = info.kind {
                asset.kind = kind;
            }
            asset.parent = info.parent;
        }
    }
    (true, only_cloud)
}

/// The packages that use `package`, from the headers read so far (at most 200), and whether all of them were known.
pub fn users_of<'a>(root: &Path, assets: &'a [Asset], package: &str) -> (Vec<(&'a str, bool)>, bool) {
    let mut users = Vec::new();
    let mut complete = true;
    let kept = cache();
    for asset in assets.iter().filter(|a| unreal(&a.path) && package_name_of(&a.path).as_deref() != Some(package)) {
        let Some(hit) = kept.get(&root.join(&asset.path)).filter(|h| !h.info.cloud_only) else {
            complete = false;
            continue;
        };
        if hit.info.uses.iter().any(|u| u == package) {
            users.push((asset.path.as_str(), false));
        } else if hit.info.soft.iter().any(|u| u == package) {
            users.push((asset.path.as_str(), true));
        }
        if users.len() >= 200 {
            break;
        }
    }
    (users, complete)
}

/// A package's references for the model: its class and parent, what it uses and what uses it; "" for a file that is
/// not an Unreal package.
pub fn asset_text(root: &Path, assets: &mut [Asset], rel: &str) -> String {
    let Some(package) = package_name_of(rel) else { return String::new() };
    let Some(info) = asset_info(&root.join(rel)) else { return String::new() };
    if info.cloud_only {
        return format!("{package}: only in OneDrive (not downloaded on this computer), so it was not read.");
    }
    let Some(class_name) = &info.class_name else { return String::new() };
    with_unreal_kinds(root, assets, Duration::from_secs(4));
    let (users, complete) = users_of(root, assets, &package);
    let list = |items: &[String]| {
        if items.is_empty() {
            return "none".to_string();
        }
        let shown = items.iter().take(15).map(|x| package_file_of(x).unwrap_or_else(|| x.clone())).collect::<Vec<_>>().join(", ");
        if items.len() > 15 {
            format!("{shown} (+{})", items.len() - 15)
        } else {
            shown
        }
    };
    let used_by: Vec<String> = users.iter().map(|(path, _)| path.rfind('.').map_or(*path, |at| &path[..at]).to_string()).collect();
    let parent = info.parent.as_ref().map_or_else(String::new, |p| format!(", parent {p}"));
    let soft = if info.soft.is_empty() { String::new() } else { format!("; soft: {}", list(&info.soft)) };
    let partial = if complete { "" } else { " (not all files read yet)" };
    format!("{package}: {class_name}{parent}\n  uses: {}{soft}\n  used by: {}{partial}", list(&info.uses), list(&used_by))
}
