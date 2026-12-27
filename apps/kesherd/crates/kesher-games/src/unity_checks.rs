//! The checks of a Unity project with Unity closed (K140), as packages/core/src/unity-project-check.ts,
//! unity-meta-check.ts and unity-build-scenes-check.ts have them: change them together. `tests/unity_checks.rs` runs
//! them on made-up projects the TypeScript also read. The agent tools around them are not here.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use kesher_core::agent_rules::js_space;
use kesher_core::record;

/// The most `.meta` files read for guids.
pub const MAX_METAS: usize = 60_000;
/// The most scenes and prefabs looked at.
pub const MAX_FILES: usize = 3000;
/// The largest scene or prefab read.
pub const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
/// The most files and folders the `.meta` check looks at.
pub const MAX_ENTRIES: usize = 200_000;
/// The largest build settings file.
pub const MAX_BYTES: u64 = 1024 * 1024;
/// The most scenes counted.
pub const MAX_SCENES: usize = 5000;

record! {
    /// A reference to a guid no `.meta` owns.
    MissingRef { from: String => "from", guid: String => "guid", kind: String => "kind", count: f64 => "count", }
}

record! {
    /// What the references check found.
    UnityCheck { scanned: f64 => "scanned", skipped: f64 => "skipped", missing: Vec<MissingRef> => "missing", truncated: bool => "truncated", }
}

record! {
    /// Two or more `.meta` files with one guid.
    Duplicate { guid: String => "guid", files: Vec<String> => "files", }
}

record! {
    /// What the `.meta` check found.
    MetaCheck {
        scanned: f64 => "scanned",
        no_meta: Vec<String> => "noMeta",
        orphans: Vec<String> => "orphans",
        duplicates: Vec<Duplicate> => "duplicates",
        truncated: bool => "truncated",
    }
}

record! {
    /// A scene of the build list.
    BuildScene { path: String => "path", enabled: bool => "enabled", }
}

record! {
    /// What the build list check found.
    BuildScenesCheck {
        listed: Vec<BuildScene> => "listed",
        missing: Vec<String> => "missing",
        duplicates: Vec<String> => "duplicates",
        unlisted: Vec<String> => "unlisted",
        has_settings: bool => "hasSettings",
    }
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// The places a line begins, as `^` finds them with the `m` flag.
fn line_starts(text: &str) -> impl Iterator<Item = usize> + '_ {
    std::iter::once(0).chain(text.char_indices().filter(|(_, c)| terminator(*c)).map(|(i, c)| i + c.len_utf8()))
}

/// 32 hex digits and then no word character.
fn hex32(text: &str) -> Option<String> {
    let head = text.get(..32).filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()))?;
    (!text[32..].starts_with(word)).then(|| head.to_ascii_lowercase())
}

/// The guid of a `.meta` file.
pub fn meta_guid(text: &str) -> Option<String> {
    line_starts(text).find_map(|at| hex32(text[at..].strip_prefix("guid:")?.trim_start_matches(js_space)))
}

/// Unity's own assets have no `.meta` in a project.
pub fn is_builtin_guid(guid: &str) -> bool {
    let b = guid.as_bytes();
    let zeros = |r: &[u8]| r.iter().all(|&c| c == b'0');
    b.len() == 32 && (zeros(b) || (zeros(&b[..16]) && matches!(b[16], b'e' | b'f') && zeros(&b[17..])))
}

const BLANK: [char; 2] = [' ', '\t'];

/// One `{… guid: … }` at the start of a line: whether it is a script, the guid, and where it ends.
fn guid_ref(text: &str) -> Option<(bool, String, usize)> {
    let mut rest = text.trim_start_matches(BLANK);
    if let Some(after) = rest.strip_prefix('-') {
        rest = after.trim_start_matches(BLANK);
    }
    let mut script = false;
    let name = rest.len() - rest.trim_start_matches(word).len();
    if name > 0 {
        if let Some(after) = rest[name..].strip_prefix(':') {
            script = &rest[..name] == "m_Script";
            rest = after.trim_start_matches(BLANK);
        }
    }
    let inner = rest.strip_prefix('{')?;
    let open = inner.find(['}', '\n']).unwrap_or(inner.len());
    // The last `guid:` before the line or the braces end, as a greedy match finds it.
    inner[..open].rmatch_indices("guid:").find_map(|(at, _)| {
        if inner[..at].ends_with(word) {
            return None;
        }
        let value = inner[at + 5..].trim_start_matches(js_space);
        let guid = hex32(value)?;
        let tail = &value[32..];
        let end = tail.find(['}', '\n']).filter(|&i| tail.as_bytes()[i] == b'}')?;
        Some((script, guid, text.len() - tail.len() + end + 1))
    })
}

/// The guids a scene or prefab points at: (guid, kind, how often), in the order first seen.
pub fn guid_refs(text: &str) -> Vec<(String, &'static str, u64)> {
    let mut found: Vec<(String, &'static str, u64)> = Vec::new();
    let mut at: BTreeMap<(&str, String), usize> = BTreeMap::new();
    let mut after = 0;
    for start in line_starts(text) {
        if start < after {
            continue;
        }
        let Some((script, guid, len)) = guid_ref(&text[start..]) else { continue };
        after = start + len;
        let kind = if script { "script" } else { "asset" };
        match at.get(&(kind, guid.clone())) {
            Some(&i) => found[i].2 += 1,
            None => {
                at.insert((kind, guid.clone()), found.len());
                found.push((guid, kind, 1));
            }
        }
    }
    found
}

/// The entries of a folder by name, links left out: (name, path, is a folder).
fn entries(dir: &Path) -> Vec<(String, PathBuf, bool)> {
    let mut list: Vec<_> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let kind = e.file_type().ok()?;
            (kind.is_dir() || kind.is_file()).then(|| (e.file_name().to_string_lossy().into_owned(), e.path(), kind.is_dir()))
        })
        .collect();
    list.sort();
    list
}

fn js_order(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// The path from the root with `/`.
fn rel(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/")
}

/// Collects files until `max`; answers whether there were more.
fn walk(dir: &Path, wanted: &dyn Fn(&str) -> bool, max: usize, out: &mut Vec<PathBuf>, depth: u32) -> bool {
    if depth > 20 {
        return false;
    }
    for (name, path, folder) in entries(dir) {
        if folder {
            if walk(&path, wanted, max, out, depth + 1) {
                return true;
            }
        } else if wanted(&name) {
            if out.len() >= max {
                return true;
            }
            out.push(path);
        }
    }
    false
}

/// The first `max` bytes of a file as text.
fn head(path: &Path, max: u64) -> Option<String> {
    let mut bytes = Vec::new();
    fs::File::open(path).ok()?.take(max).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Scenes and prefabs that point at a guid no `.meta` owns.
pub fn check_unity_project(root: &Path) -> std::io::Result<UnityCheck> {
    let mut result = UnityCheck { scanned: 0.0, skipped: 0.0, missing: Vec::new(), truncated: false };
    let mut metas = Vec::new();
    for sub in ["Assets", "Packages", "Library/PackageCache"] {
        result.truncated |= walk(&root.join(sub), &|n| n.ends_with(".meta"), MAX_METAS, &mut metas, 0);
    }
    let known: HashSet<String> = metas
        .iter()
        .filter(|f| fs::symlink_metadata(f).is_ok_and(|m| m.len() <= 64 * 1024))
        .filter_map(|f| meta_guid(&head(f, 64 * 1024)?))
        .collect();
    let mut files = Vec::new();
    let scene = |n: &str| {
        let n = n.to_ascii_lowercase();
        n.ends_with(".unity") || n.ends_with(".prefab")
    };
    result.truncated |= walk(&root.join("Assets"), &scene, MAX_FILES, &mut files, 0);
    files.sort_by(|a, b| js_order(&a.to_string_lossy(), &b.to_string_lossy()));
    for f in files {
        if !fs::symlink_metadata(&f).is_ok_and(|m| m.len() <= MAX_FILE_BYTES) {
            result.skipped += 1.0;
            continue;
        }
        let text = String::from_utf8_lossy(&fs::read(&f)?).into_owned();
        // Binary-serialized scenes do not start with the YAML header.
        if !text.starts_with("%YAML") {
            result.skipped += 1.0;
            continue;
        }
        result.scanned += 1.0;
        let from = rel(root, &f);
        for (guid, kind, count) in guid_refs(&text) {
            if !is_builtin_guid(&guid) && !known.contains(&guid) {
                result.missing.push(MissingRef { from: from.clone(), guid, kind: kind.to_string(), count: count as f64 });
            }
        }
    }
    Ok(result)
}

/// `count` lines of a list and how many more there are.
fn listed(title: &str, items: &[String], out: &mut Vec<String>) {
    if items.is_empty() {
        return;
    }
    out.push(format!("{title} ({}):", items.len()));
    out.extend(items.iter().take(15).map(|i| format!("- {i}")));
    if items.len() > 15 {
        out.push(format!("…and {} more", items.len() - 15));
    }
}

/// The references check in words.
pub fn describe_unity_check(c: &UnityCheck) -> String {
    let skipped = if c.skipped > 0.0 { format!(", {} not read (binary or too big)", c.skipped) } else { String::new() };
    let truncated = if c.truncated { ", stopped at a size limit" } else { "" };
    let head = format!("Checked {} scene/prefab file(s){skipped}{truncated}.", c.scanned);
    if c.missing.is_empty() {
        return format!("{head} No references to missing assets.");
    }
    let scripts = c.missing.iter().filter(|m| m.kind == "script").count();
    let mut out = vec![format!("{head} {} missing reference(s), {scripts} of them scripts:", c.missing.len())];
    out.extend(c.missing.iter().take(40).map(|m| {
        let what = if m.kind == "script" { "missing script" } else { "missing asset" };
        let times = if m.count > 1.0 { format!(" (x{})", m.count) } else { String::new() };
        format!("- {}: {what} {}{times}", m.from, m.guid)
    }));
    if c.missing.len() > 40 {
        out.push(format!("…and {} more", c.missing.len() - 40));
    }
    out.join("\n")
}

/// Names Unity does not import.
pub fn unity_ignores(name: &str) -> bool {
    let n = name.to_lowercase();
    n.starts_with('.') || n.ends_with('~') || n.ends_with(".tmp") || n == "cvs"
}

struct MetaWalk<'a> {
    root: &'a Path,
    out: MetaCheck,
    guids: BTreeMap<String, Vec<String>>,
}

impl MetaWalk<'_> {
    fn walk(&mut self, dir: &Path, depth: u32) {
        if depth > 30 || self.out.truncated {
            return;
        }
        let list = entries(dir);
        let names: HashSet<&str> = list.iter().map(|e| e.0.as_str()).collect();
        for (name, path, folder) in &list {
            if self.out.scanned >= MAX_ENTRIES as f64 {
                self.out.truncated = true;
                return;
            }
            self.out.scanned += 1.0;
            if let Some(owner) = name.strip_suffix(".meta") {
                if *folder {
                    continue;
                }
                if !names.contains(owner) && !unity_ignores(owner) {
                    self.out.orphans.push(rel(self.root, path));
                }
                if let Some(guid) = head(path, 512).as_deref().and_then(meta_guid) {
                    self.guids.entry(guid).or_default().push(rel(self.root, path));
                }
                continue;
            }
            if unity_ignores(name) {
                continue;
            }
            if !names.contains(format!("{name}.meta").as_str()) {
                self.out.no_meta.push(rel(self.root, path));
            }
            if *folder {
                self.walk(path, depth + 1);
            }
        }
    }
}

/// Assets with no `.meta`, left-over `.meta` files and guids used twice.
pub fn check_meta_files(root: &Path) -> Result<MetaCheck, String> {
    if !root.join("Assets").is_dir() {
        return Err("No Assets folder: that is not a Unity project.".to_string());
    }
    let out = MetaCheck { scanned: 0.0, no_meta: Vec::new(), orphans: Vec::new(), duplicates: Vec::new(), truncated: false };
    let mut walk = MetaWalk { root, out, guids: BTreeMap::new() };
    walk.walk(&root.join("Assets"), 0);
    // Embedded packages: the contents of each folder under Packages/ need .meta files, its own root does not.
    for (name, path, folder) in entries(&root.join("Packages")) {
        if folder && !unity_ignores(&name) {
            walk.walk(&path, 1);
        }
    }
    let MetaWalk { mut out, guids, .. } = walk;
    for (guid, mut files) in guids {
        if files.len() > 1 {
            files.sort_by(|a, b| js_order(a, b));
            out.duplicates.push(Duplicate { guid, files });
        }
    }
    out.no_meta.sort_by(|a, b| js_order(a, b));
    out.orphans.sort_by(|a, b| js_order(a, b));
    Ok(out)
}

/// The `.meta` check in words.
pub fn describe_meta_check(c: &MetaCheck) -> String {
    let truncated = if c.truncated { format!(", stopped at {MAX_ENTRIES}") } else { String::new() };
    let head = format!("Looked at {} file(s) and folder(s){truncated}.", c.scanned);
    if c.no_meta.is_empty() && c.orphans.is_empty() && c.duplicates.is_empty() {
        return format!("{head} Every asset has its .meta, no .meta is left over, and no GUID is used twice.");
    }
    let mut out = vec![head];
    listed("No .meta (Unity will invent a new GUID on import, so scenes lose the asset; add the .meta to version control or let the editor make it before anything uses the file)", &c.no_meta, &mut out);
    listed("Left-over .meta (its asset is gone)", &c.orphans, &mut out);
    let twice: Vec<String> = c.duplicates.iter().map(|d| format!("{}: {}", d.guid, d.files.join(", "))).collect();
    listed("Same GUID in two .meta files (Unity keeps one; change the GUID of the copy)", &twice, &mut out);
    out.join("\n")
}

/// `^\s{2}` and what follows it.
fn two_spaces(text: &str) -> Option<&str> {
    let mut chars = text.chars();
    (chars.next().is_some_and(js_space) && chars.next().is_some_and(js_space)).then_some(chars.as_str())
}

/// The lines under `m_Scenes:`.
fn scenes_block(text: &str) -> &str {
    let from = line_starts(text).find_map(|at| {
        let after = two_spaces(&text[at..])?.strip_prefix("m_Scenes:")?;
        let space = after.len() - after.trim_start_matches(js_space).len();
        let newline = after[..space].rfind('\n')?;
        Some(text.len() - after.len() + newline + 1)
    });
    let Some(from) = from else { return "" };
    let mut rest = &text[from..];
    while let Some(line) = two_spaces(rest).and_then(|r| r.strip_prefix(|c| c == '-' || js_space(c))) {
        let line = &line[line.find(terminator).unwrap_or(line.len())..];
        rest = line.strip_prefix('\n').unwrap_or(line);
    }
    &text[from..text.len() - rest.len()]
}

/// What follows each `key` that starts a word, spaces skipped.
fn values<'a>(entry: &'a str, key: &'a str) -> impl Iterator<Item = &'a str> + 'a {
    entry.match_indices(key).filter(|(at, _)| !entry[..*at].ends_with(word)).map(move |(at, _)| entry[at + key.len()..].trim_start_matches(js_space))
}

/// The scenes of an `EditorBuildSettings.asset`.
pub fn parse_build_scenes(text: &str) -> Vec<BuildScene> {
    let block = scenes_block(text);
    // The entries begin with two spaces and `- ` at the start of a line.
    let mut marks: Vec<(usize, usize)> = Vec::new();
    for at in line_starts(block) {
        if marks.last().is_some_and(|m| at < m.1) {
            continue;
        }
        if let Some(after) = two_spaces(&block[at..]).and_then(|r| r.strip_prefix("- ")) {
            marks.push((at, block.len() - after.len()));
        }
    }
    let mut out = Vec::new();
    for (n, &(_, from)) in marks.iter().enumerate() {
        let entry = &block[from..marks.get(n + 1).map_or(block.len(), |m| m.0)];
        let path = values(entry, "path:").next().map(|v| v[..v.find(terminator).unwrap_or(v.len())].trim_matches(js_space));
        let enabled = values(entry, "enabled:").find_map(|v| v.chars().next().filter(char::is_ascii_digit));
        if let Some(path) = path.filter(|p| !p.is_empty()) {
            let path = path.strip_prefix(['"', '\'']).unwrap_or(path);
            let path = path.strip_suffix(['"', '\'']).unwrap_or(path);
            out.push(BuildScene { path: path.to_string(), enabled: enabled != Some('0') });
        }
    }
    out
}

/// Resolves dot components lexically, including parents of folders that don't exist.
fn normalize_path(path: &Path) -> PathBuf {
    let mut full = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                full.pop();
            }
            other => full.push(other),
        }
    }
    full
}

#[cfg(windows)]
fn join_build_path(root: &Path, path: &Path) -> PathBuf {
    use std::path::Prefix;

    // Node resolves a drive-relative path against the supplied root on the same drive.
    let mut parts = path.components();
    if !path.has_root() {
        if let (Some(Component::Prefix(drive)), Some(Component::Prefix(base))) =
            (parts.next(), root.components().next())
        {
            if matches!((drive.kind(), base.kind()), (Prefix::Disk(a), Prefix::Disk(b) | Prefix::VerbatimDisk(b)) if a == b) {
                return root.join(parts.as_path());
            }
        }
    }
    root.join(path)
}

/// `path` under `root` with `.` and `..` worked out, or `None` when it leaves the root.
fn inside(root: &Path, path: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    let full = normalize_path(&join_build_path(root, Path::new(path)));
    #[cfg(not(windows))]
    let full = normalize_path(&root.join(path));

    // Node's Windows relative-path comparison uses case-insensitive components.
    #[cfg(windows)]
    let inside = {
        let lower_full = full.to_string_lossy().to_lowercase();
        let lower_root = root.to_string_lossy().to_lowercase();
        let back = Path::new(&lower_full).strip_prefix(Path::new(&lower_root)).ok()?;
        !back.to_string_lossy().starts_with("..")
    };
    #[cfg(not(windows))]
    let back = full.strip_prefix(root).ok()?;
    #[cfg(not(windows))]
    let inside = !back.to_string_lossy().starts_with("..");
    inside.then_some(full)
}

/// The build's scene list against the files.
pub fn check_build_scenes(root: &Path) -> Result<BuildScenesCheck, String> {
    let root = normalize_path(&std::path::absolute(root).map_err(|e| e.to_string())?);
    let root = root.as_path();
    if !root.join("ProjectSettings/ProjectVersion.txt").exists() {
        return Err("That folder is not a Unity project (no ProjectSettings/ProjectVersion.txt).".to_string());
    }
    let file = root.join("ProjectSettings/EditorBuildSettings.asset");
    let info = fs::metadata(&file).ok();
    if info.as_ref().is_some_and(|i| i.len() > MAX_BYTES) {
        return Err("EditorBuildSettings.asset is too large to read.".to_string());
    }
    let text = match info {
        Some(_) => String::from_utf8_lossy(&fs::read(&file).map_err(|e| e.to_string())?).into_owned(),
        None => String::new(),
    };
    let listed = parse_build_scenes(&text);
    let mut missing = Vec::new();
    let mut seen = HashSet::new();
    let mut duplicates: Vec<String> = Vec::new();
    for scene in &listed {
        if !inside(root, &scene.path).is_some_and(|f| f.is_file()) {
            missing.push(scene.path.clone());
        }
        if !seen.insert(scene.path.clone()) && !duplicates.contains(&scene.path) {
            duplicates.push(scene.path.clone());
        }
    }
    let mut unlisted = Vec::new();
    let mut counted = 0;
    scenes_on_disk(root, &root.join("Assets"), 0, &mut counted, &seen, &mut unlisted);
    unlisted.sort_by(|a, b| js_order(a, b));
    Ok(BuildScenesCheck { listed, missing, duplicates, unlisted, has_settings: info.is_some() })
}

fn scenes_on_disk(root: &Path, dir: &Path, depth: u32, counted: &mut usize, seen: &HashSet<String>, unlisted: &mut Vec<String>) {
    if depth > 20 || *counted >= MAX_SCENES {
        return;
    }
    for (name, path, folder) in entries(dir) {
        if folder {
            if !name.starts_with('.') && !name.ends_with('~') {
                scenes_on_disk(root, &path, depth + 1, counted, seen, unlisted);
            }
        } else if name.ends_with(".unity") {
            *counted += 1;
            let from = rel(root, &path);
            if !seen.contains(&from) {
                unlisted.push(from);
            }
        }
    }
}

/// The build list check in words.
pub fn describe_build_scenes(c: &BuildScenesCheck) -> String {
    let on = c.listed.iter().filter(|s| s.enabled).count();
    let mut out = vec![if c.has_settings {
        format!("The build lists {} scene(s), {on} enabled.", c.listed.len())
    } else {
        "There is no EditorBuildSettings.asset yet: the build scene list is empty.".to_string()
    }];
    let mut problems = false;
    if on == 0 {
        out.push("Problem: no scene is enabled, so a build would open nothing (add scenes in Build Profiles > Scene List).".to_string());
        problems = true;
    }
    let off: Vec<String> = c.listed.iter().filter(|s| !s.enabled).map(|s| s.path.clone()).collect();
    for (title, items) in [("Problem: listed but the file is missing (the build stops with an error)", &c.missing), ("Listed more than once", &c.duplicates), ("Listed but switched off (left out of the build)", &off)] {
        problems |= !items.is_empty();
        listed(title, items, &mut out);
    }
    if !c.unlisted.is_empty() {
        let shown = c.unlisted.iter().take(15).map(String::as_str).collect::<Vec<_>>().join(", ");
        let more = if c.unlisted.len() > 15 { ", …" } else { "" };
        out.push(format!("Not in the build ({}; tests and samples are normal, a missing game level is not): {shown}{more}", c.unlisted.len()));
    }
    if !problems && c.has_settings {
        out.push("No problems found in the list.".to_string());
    }
    out.join("\n")
}
