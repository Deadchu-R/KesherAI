//! Finding game projects and their scripts (K146), as game-projects.ts does: Unity, Godot and Unreal projects from
//! the known lists and the usual folders, a chat's scripts and a Unity project's C# files. The index is in
//! `index.rs`, checkpoints in `checkpoints.rs`. The C# list and the projects found are moved routes
//! (`port/unity_projects.rs`).

use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use super::unreal_install::read_project;
use crate::agent::code_intel::compare;
use crate::json::Value;
use crate::store_files::list_folder;

/// A project found on this computer.
#[derive(Debug, Clone, PartialEq)]
pub struct GameProject {
    /// `unity`, `unreal` or `godot`.
    pub kind: &'static str,
    /// Its name.
    pub name: String,
    /// Its folder.
    pub path: PathBuf,
    /// The engine version.
    pub engine: Option<String>,
}

/// What KesherAI already knows.
#[derive(Debug, Default)]
pub struct Known {
    /// Unity projects added to KesherAI.
    pub unity: Vec<PathBuf>,
    /// The `.uproject` of the connected editor.
    pub unreal_file: Option<PathBuf>,
    /// The connected Godot project.
    pub godot: Vec<PathBuf>,
}

fn is_unity(dir: &Path) -> bool {
    dir.join("Assets").exists() && dir.join("ProjectSettings").exists()
}

fn is_godot(dir: &Path) -> bool {
    dir.join("project.godot").exists()
}

fn read(path: &Path) -> String {
    fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()
}

/// The names and kinds in a folder, by name.
fn entries(dir: &Path) -> Vec<(String, fs::FileType)> {
    let Ok(list) = fs::read_dir(dir) else { return Vec::new() };
    let mut list: Vec<_> = list.flatten().filter_map(|e| Some((e.file_name().into_string().ok()?, e.file_type().ok()?))).collect();
    list.sort_by(|a, b| a.0.cmp(&b.0));
    list
}

/// `path.resolve` for a path that is already absolute or relative to the current folder.
fn resolved(path: &Path) -> PathBuf {
    let full = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let mut out = PathBuf::new();
    for part in full.components() {
        match part {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            part => out.push(part),
        }
    }
    out
}

fn base_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// The editor version a Unity project was made with (ProjectSettings/ProjectVersion.txt).
pub fn unity_version(dir: &Path) -> Option<String> {
    let raw = fs::read(dir.join("ProjectSettings/ProjectVersion.txt")).ok()?;
    let utf16 = raw.starts_with(&[0xff, 0xfe]) || (raw.len() > 1 && raw[1] == 0 && raw[0] != 0);
    let text = if utf16 {
        String::from_utf16_lossy(&raw.as_chunks::<2>().0.iter().map(|p| u16::from_le_bytes([p[0], p[1]])).collect::<Vec<_>>())
    } else {
        String::from_utf8_lossy(&raw).into_owned()
    };
    text.match_indices("m_EditorVersion:").find_map(|(at, m)| {
        let rest = text[at + m.len()..].trim_start();
        let n = rest.bytes().take_while(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'.').count();
        rest.starts_with(|c: char| c.is_ascii_digit()).then(|| rest[..n].to_string())
    })
}

/// The Godot version a project was saved with.
fn godot_version(dir: &Path) -> Option<String> {
    let text = read(&dir.join("project.godot"));
    text.match_indices("config/features=PackedStringArray(\"").find_map(|(at, m)| {
        let rest = &text[at + m.len()..];
        let major = rest.bytes().take_while(u8::is_ascii_digit).count();
        let after = rest[major..].strip_prefix('.')?;
        let minor = after.bytes().take_while(u8::is_ascii_digit).count();
        (major > 0 && minor > 0).then(|| format!("Godot {}", &rest[..major + 1 + minor]))
    })
}

/// The Godot project manager's lists, on Windows, macOS and Linux.
fn godot_files(home: &Path, app_data: Option<&Path>) -> [PathBuf; 3] {
    let roaming = app_data.map_or_else(|| home.join("AppData/Roaming"), Path::to_path_buf);
    [roaming.join("Godot/projects.cfg"), home.join("Library/Application Support/Godot/projects.cfg"), home.join(".local/share/godot/projects.cfg")]
}

/// The paths a `projects.cfg` names, as written.
fn godot_sections(text: &str) -> impl Iterator<Item = &str> {
    text.split(['\n', '\r']).filter_map(|line| line.trim_end().strip_prefix('[').and_then(|r| r.strip_suffix(']')).filter(|p| !p.is_empty()))
}

/// Unity Hub's lists, on Windows, macOS and Linux.
fn hub_files(home: &Path, app_data: Option<&Path>) -> [PathBuf; 3] {
    let roaming = app_data.map_or_else(|| home.join("AppData/Roaming"), Path::to_path_buf);
    [roaming.join("UnityHub/projects-v1.json"), home.join("Library/Application Support/UnityHub/projects-v1.json"), home.join(".config/UnityHub/projects-v1.json")]
}

/// Whether Unity Hub's or Godot's list holds something this module may read otherwise than the app: a path that is not
/// a full one, a name or version that is not text, a shape the Hub does not write.
pub fn unusual_lists(home: &Path, app_data: Option<&Path>) -> bool {
    let full = |p: &str| Path::new(p).is_absolute();
    if godot_files(home, app_data).iter().any(|f| godot_sections(&read(f)).any(|p| !full(p))) {
        return true;
    }
    let Some(raw) = hub_files(home, app_data).iter().map(|f| read(f)).find(|raw| !raw.is_empty()) else { return false };
    if raw.starts_with('\u{feff}') {
        return true;
    }
    let Some(j) = Value::parse(&raw) else { return false };
    let text = |p: &Value, k: &str| matches!(p.get(k), None | Some(Value::Null | Value::Str(_)));
    match j.get("data") {
        None | Some(Value::Null) => false,
        Some(Value::Obj(data)) => data.iter().any(|(_, p)| matches!(p, Value::Null) || p.get("path").and_then(Value::as_str).is_some_and(|path| !full(path) || !text(p, "title") || !text(p, "version"))),
        Some(_) => true,
    }
}

/// The Godot project manager's list.
pub fn godot_manager_projects(home: &Path, app_data: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for file in godot_files(home, app_data) {
        out.extend(godot_sections(&read(&file)).map(|p| resolved(Path::new(p))));
    }
    out
}

fn unity_hub_projects(home: &Path, app_data: Option<&Path>) -> Vec<GameProject> {
    for file in hub_files(home, app_data) {
        let raw = read(&file);
        if raw.is_empty() {
            continue;
        }
        let Some(j) = Value::parse(&raw) else { return Vec::new() };
        let Some(Value::Obj(data)) = j.get("data") else { return Vec::new() };
        return data
            .iter()
            .filter_map(|(_, p)| {
                let path = Path::new(p.get("path")?.as_str()?);
                let word = |k: &str| p.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
                Some(GameProject { kind: "unity", name: word("title").unwrap_or_else(|| base_name(path)), path: resolved(path), engine: word("version") })
            })
            .collect();
    }
    Vec::new()
}

/// Where people keep Unity and Godot projects (checked two levels deep).
const ROOTS: [&str; 13] = ["Unity Projects", "UnityProjects", "Documents", "Documents/Unity Projects", "source/repos", "repos", "Projects", "Desktop", "dev", "Dev", "GitHub", "Documents/GitHub", "OneDrive/Documents"];

fn look(dir: &Path, depth: u32, is: fn(&Path) -> bool, seen: &mut usize, out: &mut Vec<PathBuf>) {
    for (name, kind) in entries(dir) {
        let skip = ["node_modules", "library", "temp", "logs", "obj", "build", "builds", "appdata"].contains(&name.to_ascii_lowercase().as_str());
        if !kind.is_dir() || name.starts_with('.') || skip {
            continue;
        }
        *seen += 1;
        if *seen > 3000 {
            continue;
        }
        let full = dir.join(name);
        if is(&full) {
            out.push(full);
        } else if depth > 1 {
            look(&full, depth - 1, is, seen, out);
        }
    }
}

fn project_folders(home: &Path, is: fn(&Path) -> bool) -> Vec<PathBuf> {
    let (mut out, mut seen) = (Vec::new(), 0);
    for root in ROOTS {
        look(&home.join(root), 2, is, &mut seen, &mut out);
    }
    out
}

fn millis(path: &Path) -> Option<(bool, f64)> {
    let meta = fs::metadata(path).ok()?;
    let at = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH).duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_nanos() as f64 / 1e6);
    Some((meta.is_dir(), at))
}

/// The projects a chat can be given, newest first, at most 60.
pub fn find_game_projects(known: &Known, home: &Path, app_data: Option<&Path>) -> Vec<GameProject> {
    let mut found: Vec<(GameProject, f64)> = Vec::new();
    let mut keys = HashSet::new();
    let mut add = |p: GameProject| {
        let key = if cfg!(windows) { p.path.to_string_lossy().to_lowercase() } else { p.path.to_string_lossy().into_owned() };
        if let Some((true, at)) = millis(&p.path) {
            if keys.insert(key) {
                found.push((p, at));
            }
        }
    };
    let unity = |dir: &Path| GameProject { kind: "unity", name: base_name(dir), path: resolved(dir), engine: unity_version(dir) };
    for dir in known.unity.iter().filter(|d| is_unity(d)) {
        add(unity(dir));
    }
    for mut p in unity_hub_projects(home, app_data).into_iter().filter(|p| is_unity(&p.path)) {
        p.engine = p.engine.or_else(|| unity_version(&p.path));
        add(p);
    }
    for dir in project_folders(home, is_unity) {
        add(unity(&dir));
    }
    let godot = known.godot.iter().cloned().chain(godot_manager_projects(home, app_data)).chain(project_folders(home, is_godot));
    for dir in godot.filter(|d| is_godot(d)) {
        add(GameProject { kind: "godot", name: base_name(&dir), path: resolved(&dir), engine: godot_version(&dir) });
    }
    let mut unreal: Vec<PathBuf> = known.unreal_file.iter().filter_map(|f| f.parent().map(Path::to_path_buf)).collect();
    for root in ["Documents/Unreal Projects", "Unreal Projects", "OneDrive/Documents/Unreal Projects"] {
        let root = home.join(root);
        for (name, kind) in entries(&root) {
            if !kind.is_dir() {
                continue;
            }
            let dir = root.join(name);
            let inside = entries(&dir);
            unreal.push(dir.clone());
            // A git clone often keeps the project one folder down.
            if !inside.iter().any(|(n, _)| n.to_lowercase().ends_with(".uproject")) {
                unreal.extend(inside.iter().filter(|(n, k)| k.is_dir() && !n.starts_with('.')).map(|(n, _)| dir.join(n)));
            }
        }
    }
    let mut looked = HashSet::new();
    for dir in unreal.into_iter().filter(|d| looked.insert(d.clone())) {
        if let Ok(p) = read_project(&dir) {
            let file = base_name(&p.file);
            let name = file.strip_suffix(".uproject").unwrap_or(&file).to_string();
            add(GameProject { kind: "unreal", name, path: resolved(&p.dir), engine: Some(p.engine).filter(|e| !e.is_empty()) });
        }
    }
    found.sort_by(|a, b| b.1.total_cmp(&a.1));
    found.truncate(60);
    found.into_iter().map(|(p, _)| p).collect()
}

fn script(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.rsplit_once('.').is_some_and(|(_, e)| {
        ["cs", "cpp", "cc", "h", "hpp", "inl", "py", "js", "ts", "lua", "shader", "hlsl", "cginc", "compute", "usf", "ush", "uxml", "uss", "ini", "json", "asmdef", "uplugin", "uproject", "verse", "md"].contains(&e)
    })
}

const SKIP: [&str; 16] = ["library", "temp", "obj", "logs", "intermediate", "binaries", "saved", "deriveddatacache", "node_modules", ".git", ".vs", ".idea", "build", "builds", "packagecache", "usersettings"];

/// A script a chat can attach.
#[derive(Debug, Clone, PartialEq)]
pub struct Script {
    /// The absolute path.
    pub path: PathBuf,
    /// The path inside its root.
    pub rel: String,
    /// The root it was found in.
    pub root: PathBuf,
}

/// Scripts in a chat's folders by part of the name or path; empty words list the most recently changed.
pub fn find_scripts(roots: &[PathBuf], query: &str, max: usize) -> Vec<Script> {
    let q = query.trim().to_lowercase().replace('\\', "/");
    let mut hits: Vec<(Script, u8, f64)> = Vec::new();
    let mut seen = 0;
    for root in roots {
        let Some((is_dir, at)) = millis(root) else { continue };
        if !is_dir {
            let full = root.to_string_lossy();
            if script(&full) && (q.is_empty() || full.to_lowercase().contains(&q)) {
                let parent = root.parent().map(Path::to_path_buf).unwrap_or_default();
                hits.push((Script { path: root.clone(), rel: base_name(root), root: parent }, 1, at));
            }
            continue;
        }
        let mut stack = vec![(root.clone(), String::new())];
        while seen < 30_000 {
            let Some((dir, inside)) = stack.pop() else { break };
            for (name, kind) in entries(&dir) {
                seen += 1;
                let rel = if inside.is_empty() { name.clone() } else { format!("{inside}/{name}") };
                if kind.is_dir() {
                    if !SKIP.contains(&name.to_lowercase().as_str()) && !name.starts_with('.') {
                        stack.push((dir.join(&name), rel));
                    }
                    continue;
                }
                if !kind.is_file() || !script(&name) {
                    continue;
                }
                let lower = name.to_lowercase();
                let score = match () {
                    () if q.is_empty() => 1,
                    () if lower == q => 4,
                    () if lower.starts_with(&q) => 3,
                    () if lower.contains(&q) => 2,
                    () => u8::from(rel.to_lowercase().contains(&q)),
                };
                if score > 0 {
                    hits.push((Script { path: dir.join(&name), rel, root: root.clone() }, score, 0.0));
                }
            }
        }
    }
    if q.is_empty() {
        for hit in hits.iter_mut().take(3000) {
            hit.2 = millis(&hit.0.path).map_or(0.0, |m| m.1);
        }
        hits.sort_by(|a, b| b.2.total_cmp(&a.2));
    } else {
        hits.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.rel.encode_utf16().count().cmp(&b.0.rel.encode_utf16().count())));
    }
    hits.truncate(max);
    hits.into_iter().map(|h| h.0).collect()
}

fn likely(name: &str) -> bool {
    // `_?` belongs to scripts and project only.
    let n = name.to_ascii_lowercase();
    ["script", "scripts", "_script", "_scripts", "code", "source", "src", "project", "_project", "game", "gameplay", "runtime", "editor"].contains(&n.as_str())
}

/// A Unity project's C# scripts under Assets: the paths, the folders looked at and whether it stopped early. `None`
/// when a folder cannot be listed, a name is not UTF-8 or `deadline` passed: the list would not be the app's.
pub fn list_unity_scripts(project: &Path, deadline: Instant) -> Option<(Vec<String>, usize, bool)> {
    let mut out: Vec<String> = Vec::new();
    let mut queue = VecDeque::from([(project.join("Assets"), "Assets".to_string())]);
    let (mut folders, mut seen) = (0, 0);
    while out.len() < 3000 && seen < 400_000 {
        let Some((dir, rel)) = queue.pop_front() else { break };
        if Instant::now() > deadline {
            return None;
        }
        folders += 1;
        let mut subs = Vec::new();
        for (name, kind) in list_folder(&dir)? {
            seen += 1;
            if kind.is_dir() {
                let lower = name.to_ascii_lowercase();
                if !name.starts_with('.') && !["streamingassets", "addressableassetsdata", "gizmos"].contains(&lower.as_str()) {
                    subs.push(name);
                }
            } else if name.ends_with(".cs") {
                out.push(format!("{rel}/{name}"));
            }
        }
        let child = |n: &String| (dir.join(n), format!("{rel}/{n}"));
        // Likely code folders go to the front of the queue.
        for name in subs.iter().rev().filter(|n| likely(n)) {
            queue.push_front(child(name));
        }
        queue.extend(subs.iter().filter(|n| !likely(n)).map(child));
    }
    out.sort_by_key(|p| p.encode_utf16().collect::<Vec<_>>());
    Some((out, folders, !queue.is_empty()))
}

/// One entry of the Unity page's project menu.
#[derive(Debug, Clone)]
pub struct MenuItem {
    /// Its name.
    pub name: String,
    /// Its folder.
    pub path: PathBuf,
    /// The Unity version, when known.
    pub engine: Option<String>,
    /// Added to KesherAI.
    pub added: bool,
    /// The project the page works on now.
    pub active: bool,
    /// The two folders above it, only when another project has the same name.
    pub parent: Option<String>,
}

/// Every Unity project once (found and added), added ones first, then by name.
pub fn unity_project_menu(found: &[GameProject], added: &[PathBuf], active: Option<&Path>) -> Vec<MenuItem> {
    let norm = |p: &Path| {
        let full = resolved(p).to_string_lossy().into_owned();
        if cfg!(windows) { full.to_lowercase() } else { full }
    };
    let added_set: HashSet<String> = added.iter().map(|p| norm(p)).collect();
    let is_active = |key: &str| active.is_some_and(|a| norm(a) == key);
    let mut seen = HashSet::new();
    let mut list = Vec::new();
    for p in found.iter().filter(|p| p.kind == "unity") {
        let key = norm(&p.path);
        if seen.insert(key.clone()) {
            list.push(MenuItem { name: p.name.clone(), path: p.path.clone(), engine: p.engine.clone(), added: added_set.contains(&key), active: is_active(&key), parent: None });
        }
    }
    for a in added {
        let key = norm(a);
        if seen.insert(key.clone()) {
            list.push(MenuItem { name: base_name(a), path: a.clone(), engine: None, added: true, active: is_active(&key), parent: None });
        }
    }
    let names: Vec<String> = list.iter().map(|i| i.name.to_lowercase()).collect();
    for item in &mut list {
        if names.iter().filter(|n| **n == item.name.to_lowercase()).count() < 2 {
            continue;
        }
        let above = item.path.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
        let parts: Vec<&str> = above.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
        item.parent = Some(parts[parts.len().saturating_sub(2)..].join(" › "));
    }
    list.sort_by(|a, b| b.added.cmp(&a.added).then_with(|| compare(&a.name, &b.name)));
    list
}
