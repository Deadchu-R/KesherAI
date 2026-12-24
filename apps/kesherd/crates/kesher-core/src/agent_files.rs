//! The agent's `read_file` and `list_files` tools (K14), as a library, with the same path roots as
//! `resolveForTool` (packages/agent/src/workspace.ts) and the same answers as tools.ts, which stays the one in use:
//! change both together. `tests/agent_files.rs` replays a fixture that the TypeScript writes and checks. Read-only.
//!
//! Stricter than the TypeScript about where a path really leads: a chain of links, or a link whose target goes
//! through another link, is followed to its end ([`physical`]), and only regular files are read. As there, a path is
//! checked and then opened: a program that swaps a folder for a link between the two is not stopped.
//!
//! Left to the caller: the outline of a long file (code-intel.ts) and the session's memory of repeated reads.

use std::ffi::OsString;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use grep_regex::{RegexMatcher, RegexMatcherBuilder};

use crate::agent_rules::{found, policy_file_ask, Risk};
use crate::code_search::{glob_regex, SKIP};

/// Links followed in one path before it is refused.
const MAX_LINKS: usize = 40;
/// The most files one listing holds.
const MAX_LISTED: usize = 1000;
/// A file this big is marked in a listing.
const BIG_FILE: u64 = 64 * 1024;
/// A file bigger than this is not read.
const MAX_READ_BYTES: u64 = 5 * 1024 * 1024;
const MAX_READ_LINES: usize = 2000;
/// A file longer than this, read whole, gives only its first [`LARGE_FILE_HEAD`] lines.
const LARGE_FILE_LINES: usize = 600;
const LARGE_FILE_HEAD: usize = 200;
/// The smallest window a ranged read returns.
const MIN_READ_LINES: usize = 80;
/// Files at least this long get an outline on a first read.
const OUTLINE_MIN_LINES: usize = 400;
/// The output budget, in UTF-16 units (`MAX_OUTPUT` in shell.ts).
const MAX_OUTPUT: usize = 30_000;

// ---------------------------------------------------------------------------------------------------------------------
// workspace.ts

/// `canonicalize`, without the `\\?\` that Windows puts in front.
fn real(path: &Path) -> std::io::Result<PathBuf> {
    Ok(plain(fs::canonicalize(path)?))
}

/// The path without Windows' `\\?\`.
fn plain(full: PathBuf) -> PathBuf {
    if !cfg!(windows) {
        return full;
    }
    match full.to_str() {
        Some(s) if s.starts_with(r"\\?\UNC\") => PathBuf::from(format!(r"\\{}", &s[8..])),
        Some(s) if s.starts_with(r"\\?\") => PathBuf::from(&s[4..]),
        _ => full,
    }
}

/// `path.resolve`: `.` and `..` folded by the letters alone.
fn lexical(base: &Path, path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in base.join(path).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn same_part(a: &Component, b: &Component) -> bool {
    if cfg!(windows) {
        a.as_os_str().to_string_lossy().to_lowercase() == b.as_os_str().to_string_lossy().to_lowercase()
    } else {
        a == b
    }
}

/// The parts of `target` below `root`, or `None` when it is not inside. Both must be absolute and folded.
fn inside(root: &Path, target: &Path) -> Option<Vec<OsString>> {
    let mut parts = target.components();
    for r in root.components() {
        if !parts.next().is_some_and(|t| same_part(&r, &t)) {
            return None;
        }
    }
    parts
        .map(|p| match p {
            Component::Normal(name) => Some(name.to_os_string()),
            _ => None,
        })
        .collect()
}

/// Where a path really leads: every link on the way followed, also one whose target does not exist yet, and `..` taken
/// after the link before it, as the system does.
pub fn physical(path: &Path) -> Option<PathBuf> {
    let mut todo: Vec<OsString> = path.components().rev().map(|c| c.as_os_str().to_os_string()).collect();
    let mut done = PathBuf::new();
    let mut links = 0;
    while let Some(part) = todo.pop() {
        match Path::new(&part).components().next() {
            Some(Component::CurDir) | None => {}
            Some(Component::ParentDir) => {
                done.pop();
            }
            Some(Component::RootDir | Component::Prefix(_)) => done.push(&part),
            Some(Component::Normal(_)) => {
                let at = done.join(&part);
                match fs::symlink_metadata(&at) {
                    Ok(meta) if meta.file_type().is_symlink() => {
                        links += 1;
                        if links > MAX_LINKS {
                            return None;
                        }
                        let target = plain(fs::read_link(&at).ok()?);
                        todo.extend(target.components().rev().map(|c| c.as_os_str().to_os_string()));
                    }
                    Ok(_) => done = at,
                    Err(e) if e.kind() == ErrorKind::NotFound => done = at,
                    Err(_) => return None,
                }
            }
        }
    }
    Some(done)
}

/// The path with its existing part replaced by that part's real path.
fn real_spelling(path: &Path) -> PathBuf {
    let mut existing = path;
    let mut rest = Vec::new();
    loop {
        if let Ok(mut full) = real(existing) {
            full.extend(rest.iter().rev());
            return full;
        }
        match (existing.parent(), existing.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name);
                existing = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

/// Resolves a path the model gave against one root and refuses anything outside it: `..`, absolute paths elsewhere and
/// links that point out. The error is the text the model sees.
pub fn resolve_in_workspace(root: &Path, path: &str) -> Result<PathBuf, String> {
    let real_root = real(root).map_err(|_| format!("The folder {} cannot be read.", root.display()))?;
    let outside = || format!("\"{path}\" is outside the project folder. Only files inside {} can be used.", real_root.display());
    let refused = || format!("\"{path}\" cannot be used.");
    let given = Path::new(if path.is_empty() { "." } else { path });
    // A NUL ends a path for the system; `C:name` (Windows) means another drive's current folder.
    if path.contains('\0') || (!given.has_root() && matches!(given.components().next(), Some(Component::Prefix(_)))) {
        return Err(refused());
    }
    let mut target = lexical(&real_root, given);
    if given.is_absolute() && inside(&real_root, &target).is_none() {
        target = real_spelling(&target);
    }
    let parts = inside(&real_root, &target).ok_or_else(outside)?;
    // The deepest part that exists, by its real path.
    let mut existing = target.as_path();
    loop {
        match real(existing) {
            Ok(full) => {
                inside(&real_root, &full).ok_or_else(outside)?;
                break;
            }
            Err(e) if e.kind() == ErrorKind::NotFound => match existing.parent() {
                Some(parent) => existing = parent,
                None => break,
            },
            Err(_) => return Err(refused()),
        }
    }
    // A link with no target yet has no real path: each link on the way is checked by where it points.
    let mut at = real_root.clone();
    for part in &parts {
        at.push(part);
        let Ok(meta) = fs::symlink_metadata(&at) else { break };
        if meta.file_type().is_symlink() {
            let to = plain(fs::read_link(&at).map_err(|_| refused())?);
            inside(&real_root, &lexical(at.parent().unwrap_or(&real_root), &to)).ok_or_else(outside)?;
        }
    }
    let end = physical(&target).ok_or_else(refused)?;
    inside(&real_root, &end).ok_or_else(outside)?;
    Ok(target)
}

/// The folders a file tool may use: the project, and the folders or files the user gave.
#[derive(Debug, Clone, Default)]
pub struct Roots {
    pub workspace: Option<PathBuf>,
    pub extra: Vec<PathBuf>,
}

impl Roots {
    /// `resolveForTool`: inside the project, or inside what the user gave.
    pub fn resolve(&self, path: &str) -> Result<PathBuf, String> {
        // A relative path whose first folder is in a given folder and not in the project means that folder.
        if !Path::new(path).is_absolute() && !self.extra.is_empty() {
            let slashed = path.replace('\\', "/");
            let first = slashed.strip_prefix("./").unwrap_or(&slashed).split('/').next().unwrap_or("");
            let here = |root: &Path| lexical(root, Path::new(first)).exists();
            if !first.is_empty() && first != ".." && !self.workspace.as_deref().is_some_and(here) {
                for root in self.extra.iter().filter(|r| here(r)) {
                    if let Ok(target) = resolve_in_workspace(root, path) {
                        return Ok(target);
                    }
                }
            }
        }
        let mut first_error = None;
        if let Some(workspace) = &self.workspace {
            match resolve_in_workspace(workspace, path) {
                Ok(target) => return Ok(target),
                Err(e) => first_error = Some(e),
            }
        }
        if Path::new(path).is_absolute() {
            for root in &self.extra {
                if let Ok(target) = resolve_in_workspace(root, path) {
                    return Ok(target);
                }
            }
        }
        let message = first_error.unwrap_or_else(|| format!("\"{path}\" is outside the folders you can use."));
        let granted = self.extra.iter().map(|r| r.display().to_string()).collect::<Vec<_>>().join(", ");
        let granted = if granted.is_empty() { granted } else { format!(" Folders you were given: {granted}.") };
        Err(format!("{message}{granted} To use another folder, call request_access."))
    }
}

fn slashed(parts: &[OsString]) -> String {
    parts.iter().map(|p| p.to_string_lossy()).collect::<Vec<_>>().join("/")
}

/// A path as messages show it: relative to the project with `/`, or in full when it is outside.
pub fn display_path(root: &Path, absolute: &Path) -> String {
    let parts = inside(root, absolute).or_else(|| real(root).ok().and_then(|r| inside(&r, absolute)));
    match parts {
        Some(parts) if parts.is_empty() => ".".into(),
        // As in the TypeScript, a name that starts with `..` at the top is shown in full too.
        Some(parts) if !parts[0].to_string_lossy().starts_with("..") => slashed(&parts),
        _ => absolute.display().to_string(),
    }
}

/// The question to ask before a file tool changes a policy file, by the path as given and by where it really leads (a
/// link named `notes.txt` to AGENTS.md is AGENTS.md). As `policyFileAsk`; stricter in that the whole resolved path is
/// checked, not only the part below the folder.
pub fn policy_file_ask_resolved(risk: Risk, path: &str, resolved: &Path) -> Option<String> {
    let real_path = physical(resolved);
    policy_file_ask(risk, Some(path))
        .or_else(|| policy_file_ask(risk, resolved.to_str()))
        .or_else(|| policy_file_ask(risk, real_path.as_deref().and_then(Path::to_str)))
}

// ---------------------------------------------------------------------------------------------------------------------
// tools.ts: list_files

/// Why a tool gave no output: the text the model sees.
pub type ToolError = String;

/// A character's place in `localeCompare`'s order, for ASCII; other characters follow, by code point.
fn weight(c: char) -> (u32, u8) {
    const ORDER: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789abcdefghijklmnopqrstuvwxyz";
    let lower = c.to_ascii_lowercase();
    let primary = ORDER.find(lower).filter(|_| lower.is_ascii()).map_or(1000 + u32::from(c), |at| at as u32);
    (primary, u8::from(c.is_ascii_uppercase()))
}

/// Names in the TypeScript's order: letters regardless of case first, then lower case before upper.
pub(crate) fn name_order(a: &str, b: &str) -> std::cmp::Ordering {
    let primary = |s: &str| s.chars().map(|c| weight(c).0).collect::<Vec<_>>();
    let case = |s: &str| s.chars().map(|c| weight(c).1).collect::<Vec<_>>();
    primary(a).cmp(&primary(b)).then_with(|| case(a).cmp(&case(b))).then_with(|| a.cmp(b))
}

/// The files under a folder, in order, until the list is full. Links are neither followed nor listed.
fn walk(dir: &Path, glob: Option<&RegexMatcher>, shown: &dyn Fn(&Path) -> String, files: &mut Vec<(String, PathBuf)>, stop: &AtomicBool) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut entries: Vec<(String, fs::DirEntry)> = entries.filter_map(Result::ok).map(|e| (e.file_name().to_string_lossy().into_owned(), e)).collect();
    entries.sort_by(|a, b| name_order(&a.0, &b.0));
    for (name, entry) in entries {
        if files.len() >= MAX_LISTED || stop.load(Ordering::Relaxed) {
            return;
        }
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            if !SKIP.contains(&name.as_str()) {
                walk(&entry.path(), glob, shown, files, stop);
            }
        } else if kind.is_file() {
            let path = entry.path();
            let rel = shown(&path);
            if glob.is_none_or(|g| found(g, &rel)) {
                files.push((rel, path));
            }
        }
    }
}

/// The size of a big file, as the listing says it.
fn human_bytes(n: u64) -> String {
    if n >= 1024 * 1024 {
        // Half goes up, as `toFixed` does.
        let tenths = (n * 10 + 512 * 1024) / (1024 * 1024);
        format!("{}.{} MB", tenths / 10, tenths % 10)
    } else {
        format!("{} KB", (n + 512) / 1024)
    }
}

/// `list_files`: the files under `path` (default: the project), narrowed by `glob`.
pub fn list_files(roots: &Roots, path: &str, glob: &str, stop: &AtomicBool) -> Result<String, ToolError> {
    let root = roots.workspace.as_deref().ok_or("This conversation has no project folder. Start a code conversation to work with files.")?;
    let dir = roots.resolve(if path.is_empty() { "." } else { path })?;
    let glob = if glob.is_empty() {
        None
    } else {
        let regex = glob_regex(glob);
        let source = format!(r"\A{}\z", regex.strip_prefix('^').and_then(|r| r.strip_suffix('$')).unwrap_or_default());
        Some(RegexMatcherBuilder::new().case_insensitive(true).build(&source).map_err(|_| format!("Invalid glob: {glob}"))?)
    };
    // A given folder outside the project is matched relative to itself and shown in full.
    let real_or = |p: &Path| real(p).unwrap_or_else(|_| p.to_path_buf());
    let in_project = inside(&real_or(root), &real_or(&dir)).is_some();
    let shown = |f: &Path| if in_project { display_path(root, f) } else { inside(&dir, f).map_or_else(|| f.display().to_string(), |p| slashed(&p)) };
    let mut files = Vec::new();
    walk(&dir, glob.as_ref(), &shown, &mut files, stop);
    if stop.load(Ordering::Relaxed) {
        return Err("Stopped.".into());
    }
    if files.is_empty() {
        let grants: Vec<String> = roots.extra.iter().filter(|g| **g != dir).map(|g| g.display().to_string()).collect();
        return Ok(if in_project && !grants.is_empty() {
            format!("No files in your own folder. You can also use: {}. Pass one of them as path (in full), and use full paths inside it with the other tools.", grants.join(", "))
        } else {
            "No files found.".into()
        });
    }
    let full = files.len() >= MAX_LISTED;
    let lines: Vec<String> = files
        .into_iter()
        .map(|(rel, path)| {
            let size = fs::metadata(&path).map_or(0, |m| m.len());
            let name = if in_project { rel } else { path.display().to_string() };
            if size >= BIG_FILE {
                format!("{name}  ({}: big, search it or read it with offset and limit)", human_bytes(size))
            } else {
                name
            }
        })
        .collect();
    Ok(lines.join("\n") + if full { "\n… (stopped at 1000 files; use a glob to narrow)" } else { "" })
}

// ---------------------------------------------------------------------------------------------------------------------
// tools.ts: read_file

/// What `read_file` returns.
#[derive(Debug, PartialEq, Eq)]
pub struct ReadOutput {
    /// The numbered lines and the notes after them.
    pub body: String,
    /// A long file read from its start: the TypeScript puts an outline and an empty line before the body.
    pub wants_outline: bool,
}

fn units(s: &str) -> usize {
    s.encode_utf16().count()
}

/// The longest start of `s` within `max` UTF-16 units (never half a character).
fn cut(s: &str, max: usize) -> &str {
    let mut used = 0;
    for (at, c) in s.char_indices() {
        used += c.len_utf16();
        if used > max {
            return &s[..at];
        }
    }
    s
}

/// `read_file`: numbered lines of a text file. `offset` and `limit` are the tool's, when given.
pub fn read_file(roots: &Roots, path: &str, offset: Option<u64>, limit: Option<u64>) -> Result<ReadOutput, ToolError> {
    let target = roots.resolve(path)?;
    let missing = || format!("{path} does not exist.");
    let info = fs::metadata(&target).map_err(|_| missing())?;
    if info.is_dir() {
        return Err(format!("{path} is a folder. Use list_files."));
    }
    // A pipe or a device would block or never end.
    if !info.is_file() {
        return Err(format!("{path} is not a regular file."));
    }
    let too_big = || "File is larger than 5 MB; read it in parts with a command instead.".to_string();
    if info.len() > MAX_READ_BYTES {
        return Err(too_big());
    }
    let mut bytes = Vec::new();
    fs::File::open(&target).and_then(|f| f.take(MAX_READ_BYTES + 1).read_to_end(&mut bytes)).map_err(|_| format!("{path} cannot be read."))?;
    if bytes.len() as u64 > MAX_READ_BYTES {
        return Err(too_big());
    }
    if bytes.contains(&0) {
        return Err("This looks like a binary file, not text.".into());
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.split('\n').collect();
    let last = lines.len() - 1;
    let lines: Vec<&str> = lines.into_iter().enumerate().map(|(i, l)| if i < last { l.strip_suffix('\r').unwrap_or(l) } else { l }).collect();
    let number = |n: u64| usize::try_from(n).unwrap_or(usize::MAX);
    let start = offset.map_or(1, number).max(1);
    let capped = offset.is_none() && limit.is_none() && lines.len() > LARGE_FILE_LINES;
    let count = if capped { LARGE_FILE_HEAD } else { limit.map(number).filter(|l| *l > 0).unwrap_or(MAX_READ_LINES).max(MIN_READ_LINES) };
    let slice: Vec<&str> = lines.iter().skip(start - 1).take(count).copied().collect();
    let mut out: Vec<String> = Vec::new();
    let mut used = 0;
    for (i, l) in slice.iter().enumerate() {
        let len = units(l);
        let line = if len > 4000 {
            format!("{:>5}  {} … [{} more characters on this line]", start + i, cut(l, 4000), len - 4000)
        } else {
            format!("{:>5}  {l}", start + i)
        };
        let size = units(&line);
        if !out.is_empty() && used + size + 1 > MAX_OUTPUT - 200 {
            break;
        }
        used += size + 1;
        out.push(line);
    }
    let next = start.saturating_add(out.len());
    let left = next - 1 < lines.len() && (out.len() < slice.len() || (start - 1).saturating_add(count) < lines.len());
    let mut body = out.join("\n");
    if left {
        body.push_str(&format!("\n… {} more lines: read on with offset {next}", lines.len() - (next - 1)));
    }
    if capped {
        body.push_str(&format!("\n[This file has {} lines; only the first {} are shown. Read a part with offset and limit, or use search to find what you need.]", lines.len(), out.len()));
    }
    Ok(ReadOutput { body, wants_outline: offset.is_none() && lines.len() >= OUTLINE_MIN_LINES })
}
