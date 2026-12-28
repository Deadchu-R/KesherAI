//! Outlines of an attached folder or archive: `core/attach-outline.ts`. Library only: nothing calls it. Nothing is
//! unpacked and links are not followed. Names are ordered as `localeCompare` orders plain ASCII ones.

use std::collections::HashSet;
use std::path::Path;
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_files::name_order;
use crate::helper_model::to_fixed1;
use crate::json::Value;
use kesher_base::js;

/// Build and dependency folders: `IGNORED_DIRS` in packages/agent/src/workspace.ts; change both together.
const IGNORED_DIRS: [&str; 17] = [".git", "node_modules", "dist", "build", "out", ".next", ".venv", "venv", "__pycache__", ".cache", "target", "Library", "Temp", "Binaries", "Intermediate", "DerivedDataCache", "Saved"];
/// The most entries of an archive's directory that are read (`MAX_ENTRIES` in packages/agent/src/office.ts).
const MAX_ENTRIES: u16 = 4000;

/// A folder's or archive's outline.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Outline {
    /// One line per entry, indented two spaces per level; folders end with `/`.
    pub lines: Vec<String>,
    /// Entries left out (past the limit).
    pub more: usize,
    /// How many files were seen (in an archive: all of them).
    pub files: usize,
    /// Paths (relative, `/`) of files worth reading first.
    pub key: Vec<String>,
}

impl Outline {
    /// The object the TypeScript returns.
    pub fn to_value(&self) -> Value {
        let list = |items: &[String]| Value::Arr(items.iter().map(|s| Value::text(s.as_str())).collect());
        Value::Obj(vec![
            ("lines".to_string(), list(&self.lines)),
            ("more".to_string(), Value::number(self.more as f64)),
            ("files".to_string(), Value::number(self.files as f64)),
            ("key".to_string(), list(&self.key)),
        ])
    }
}

/// `KEY_FILE`: files that say what a project is.
fn is_key_file(path: &str) -> bool {
    static KEY: OnceLock<RegexMatcher> = OnceLock::new();
    let key = KEY.get_or_init(|| {
        js::pattern(r"^(?i-u:readme(\.(md|txt|rst))?|package\.json|pyproject\.toml|cargo\.toml|go\.mod|(?u:[^/])+\.(uproject|csproj|sln)|projectsettings/projectversion\.txt)$", false)
    });
    js::found(key, path)
}

/// `sizeText`: a size in short words.
pub fn size_text(bytes: u64) -> String {
    let n = bytes as f64;
    let step = |power: i32| 1024f64.powi(power);
    if n < step(1) {
        format!("{bytes} B")
    } else if n < step(2) {
        format!("{} KB", (n / step(1) + 0.5).floor())
    } else if n < step(3) {
        format!("{} MB", to_fixed1(n / step(2)))
    } else {
        format!("{} GB", to_fixed1(n / step(3)))
    }
}

/// `folderOutline`: a short tree, folders before files at each level. `depth` 0 is the folder's own entries.
pub fn folder_outline(dir: &Path, max: usize, depth: usize) -> Outline {
    let mut out = Outline::default();
    walk(dir, "", 0, (max, depth), &mut out);
    out
}

fn walk(path: &Path, rel: &str, level: usize, limits: (usize, usize), out: &mut Outline) {
    let (max, depth) = limits;
    let Ok(entries) = std::fs::read_dir(path) else { return };
    let mut entries: Vec<(bool, bool, String, std::fs::DirEntry)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            // The entry's own type: a link is neither a folder nor a file here.
            let kind = e.file_type().ok()?;
            Some((kind.is_dir(), kind.is_file(), e.file_name().to_string_lossy().into_owned(), e))
        })
        .collect();
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| name_order(&a.2, &b.2)));
    let indent = "  ".repeat(level);
    for (is_dir, is_file, name, entry) in entries {
        let sub = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        if is_dir {
            if IGNORED_DIRS.contains(&name.as_str()) || name.starts_with('.') {
                continue;
            }
            if out.lines.len() >= max {
                out.more += 1;
                continue;
            }
            out.lines.push(format!("{indent}{name}/"));
            if level < depth {
                walk(&entry.path(), &sub, level + 1, limits, out);
            }
        } else if is_file {
            out.files += 1;
            if out.key.len() < 3 && is_key_file(&sub) {
                out.key.push(sub);
            }
            if out.lines.len() >= max {
                out.more += 1;
                continue;
            }
            let size = entry.metadata().map_or(0, |m| m.len());
            out.lines.push(format!("{indent}{name} ({})", size_text(size)));
        }
    }
}

/// The names of an archive's central directory, in order, each once.
fn zip_names(data: &[u8]) -> Option<Vec<String>> {
    let u16_at = |at: usize| Some(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?));
    let u32_at = |at: usize| Some(u32::from_le_bytes(data.get(at..at.checked_add(4)?)?.try_into().ok()?));
    // The end record: 22 bytes, followed by a comment of up to 64 KB.
    let last = data.len().checked_sub(22)?;
    let end = (data.len().saturating_sub(65_557)..=last).rev().find(|&at| u32_at(at) == Some(0x0605_4b50))?;
    let count = u16_at(end + 10)?.min(MAX_ENTRIES);
    let mut at = u32_at(end + 16)? as usize;
    let (mut names, mut seen) = (Vec::new(), HashSet::new());
    for _ in 0..count {
        if at.checked_add(46).is_none_or(|head| head > data.len()) || u32_at(at) != Some(0x0201_4b50) {
            break;
        }
        let part = |offset: usize| u16_at(at + offset).map_or(0, usize::from);
        let length = part(28);
        let name = String::from_utf8_lossy(&data[at + 46..(at + 46 + length).min(data.len())]).into_owned();
        if seen.insert(name.clone()) {
            names.push(name);
        }
        at += 46 + length + part(30) + part(32);
    }
    Some(names)
}

/// `zipOutline`: a ZIP's paths from its directory (nothing is unpacked), or why it is not one.
pub fn zip_outline(data: &[u8], max: usize) -> Result<Outline, &'static str> {
    static SKIPPED: OnceLock<RegexMatcher> = OnceLock::new();
    let skipped = SKIPPED.get_or_init(|| js::pattern(r"(^|/)(__MACOSX|\.git|node_modules)/", false));
    let names = zip_names(data).ok_or("This is not a valid Office file (no zip directory).")?;
    let names: Vec<String> = names.into_iter().filter(|n| !n.ends_with('/') && !js::found(skipped, n)).collect();
    let key = names.iter().filter(|n| is_key_file(n.rsplit('/').next().unwrap_or("")) && n.split('/').count() <= 2).take(3).cloned().collect();
    Ok(Outline { lines: names.iter().take(max).cloned().collect(), more: names.len().saturating_sub(max), files: names.len(), key })
}
