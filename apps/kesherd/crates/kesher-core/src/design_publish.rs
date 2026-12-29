//! "Publish to folder" for the Designs tab: `core/design-publish.ts`. Library only: nothing calls it. The disk, the
//! random bytes and Google Drive are the host's ([`Disk`], [`DriveTarget`]); the paths are worked out by their letters,
//! as Node's `path.posix` or `path.win32` (`windows`).

use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_files::name_order;
use crate::design_drive_ledger::{ledger_view, new_ledger, rel_path, Design, Ledger, LedgerFile, INDEX_FILE};
use crate::json::Value;
use kesher_base::{date, js};

/// The top folder KesherAI makes in the user's Drive for design batches.
pub const DRIVE_TOP_FOLDER: &str = "KesherAI designs";

const SHOT_NAMES: [&str; 2] = ["desktop.png", "phone.png"];

/// An error with the route's status code, or a file system's code.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Failed {
    pub status: Option<u16>,
    pub code: String,
    pub message: String,
}

fn refused(status: u16, message: &str) -> Failed {
    Failed { status: Some(status), code: String::new(), message: message.to_string() }
}

/// What a path leads to, links followed.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Stat {
    pub is_file: bool,
    pub is_dir: bool,
    pub mtime_ms: f64,
}

/// The file system, as far as this module uses it.
pub trait Disk {
    /// `mkdir` with `recursive`.
    fn mkdir_all(&mut self, dir: &str) -> Result<(), Failed>;
    /// A plain `mkdir`: `false` when the path exists already.
    fn mkdir(&mut self, dir: &str) -> Result<bool, Failed>;
    /// `lstat(path).isSymbolicLink()` (a Windows junction is one).
    fn is_link(&mut self, path: &str) -> Result<bool, Failed>;
    /// `stat`; `None` when it fails.
    fn stat(&mut self, path: &str) -> Option<Stat>;
    /// The names in a folder; none when it cannot be listed.
    fn read_dir(&mut self, dir: &str) -> Vec<String>;
    /// A file's bytes; `None` when it cannot be read.
    fn read(&mut self, file: &str) -> Option<Vec<u8>>;
    fn write(&mut self, file: &str, data: &[u8]) -> Result<(), Failed>;
    /// `replaceFile`: flushes `tmp` and renames it over `file`, trying again while Windows says it is busy.
    fn replace(&mut self, tmp: &str, file: &str) -> Result<(), Failed>;
    /// `rm` with `force`: one file, never a folder's content; a missing file is fine.
    fn remove(&mut self, file: &str) -> Result<(), Failed>;
    /// `access(path, W_OK)`.
    fn writable(&mut self, path: &str) -> Result<(), Failed>;
    /// `randomBytes(bytes).toString("hex")`.
    fn random_hex(&mut self, bytes: usize) -> String;
}

// ---- node:path ----

/// A path cut into its drive or share, whether it starts at a root, and its names with `.` and `..` worked out.
struct Parts {
    device: String,
    rooted: bool,
    names: Vec<String>,
}

fn parts(path: &str, windows: bool) -> Parts {
    let sep = |c: char| c == '/' || (windows && c == '\\');
    let (mut device, mut rest) = (String::new(), path);
    if windows {
        let bytes = path.as_bytes();
        let mut start = path.chars();
        if start.next().is_some_and(sep) && start.next().is_some_and(sep) {
            let after = path.trim_start_matches(sep);
            if let Some((server, tail)) = after.split_once(sep) {
                let tail = tail.trim_start_matches(sep);
                let share = &tail[..tail.find(sep).unwrap_or(tail.len())];
                if !server.is_empty() && !share.is_empty() {
                    device = format!("\\\\{server}\\{share}");
                    rest = &tail[share.len()..];
                    return Parts { device, rooted: true, names: names(rest, true, windows) };
                }
            }
        } else if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            device = path[..2].to_string();
            rest = &path[2..];
        }
    }
    let rooted = rest.starts_with(sep);
    Parts { device, rooted, names: names(rest, rooted, windows) }
}

fn names(rest: &str, rooted: bool, windows: bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for name in rest.split(|c| c == '/' || (windows && c == '\\')) {
        match name {
            "" | "." => {}
            ".." if out.last().is_some_and(|last| last != "..") => {
                out.pop();
            }
            ".." if rooted => {}
            other => out.push(other.to_string()),
        }
    }
    out
}

fn text_of(p: &Parts, windows: bool) -> String {
    let sep = if windows { "\\" } else { "/" };
    let out = format!("{}{}{}", p.device, if p.rooted { sep } else { "" }, p.names.join(sep));
    if out.is_empty() {
        ".".to_string()
    } else {
        out
    }
}

/// `path.isAbsolute`.
pub fn is_absolute(path: &str, windows: bool) -> bool {
    if !windows {
        return path.starts_with('/');
    }
    let b = path.as_bytes();
    path.starts_with(['/', '\\']) || (b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'/' || b[2] == b'\\'))
}

/// `path.join`, without the trailing separator Node would keep.
pub fn join_path(pieces: &[&str], windows: bool) -> String {
    let all: Vec<&str> = pieces.iter().copied().filter(|p| !p.is_empty()).collect();
    text_of(&parts(&all.join("/"), windows), windows)
}

/// `path.resolve` of one path; `cwd` is the absolute working folder, used for what the path does not say.
pub fn resolve_path(path: &str, cwd: &str, windows: bool) -> String {
    let mut p = parts(path, windows);
    if !p.rooted {
        p = parts(&format!("{cwd}/{path}"), windows);
    } else if windows && p.device.is_empty() {
        p.device = parts(cwd, windows).device;
    }
    text_of(&p, windows)
}

fn parent(path: &str, cwd: &str, windows: bool) -> String {
    resolve_path(&format!("{path}/.."), cwd, windows)
}

// ---- JSON ----

/// The array index a member name is, which JavaScript puts before the other members.
fn index_of(key: &str) -> Option<u32> {
    key.parse::<u32>().ok().filter(|n| *n < u32::MAX && n.to_string() == key)
}

/// `object[key] = value`, with JavaScript's order of members.
fn set<T>(members: &mut Vec<(String, T)>, key: &str, value: T) {
    if let Some(at) = members.iter().position(|(k, _)| k == key) {
        members[at].1 = value;
        return;
    }
    let at = index_of(key).and_then(|n| members.iter().position(|(k, _)| index_of(k).is_none_or(|m| m > n)));
    members.insert(at.unwrap_or(members.len()), (key.to_string(), value));
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn texts(list: &[String]) -> Value {
    Value::Arr(list.iter().map(|s| Value::text(s.as_str())).collect())
}

/// `JSON.stringify(value, null, 1)`.
fn pretty(value: &Value, depth: usize, out: &mut String) {
    let (open, close, members): (char, char, Vec<(Option<&str>, &Value)>) = match value {
        Value::Arr(a) if !a.is_empty() => ('[', ']', a.iter().map(|v| (None, v)).collect()),
        Value::Obj(m) if !m.is_empty() => ('{', '}', m.iter().map(|(k, v)| (Some(k.as_str()), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (key, v)) in members.into_iter().enumerate() {
        out.push_str(if i > 0 { ",\n" } else { "\n" });
        out.push_str(&" ".repeat(depth + 1));
        if let Some(key) = key {
            out.push_str(&Value::text(key).write());
            out.push_str(": ");
        }
        pretty(v, depth + 1, out);
    }
    out.push('\n');
    out.push_str(&" ".repeat(depth));
    out.push(close);
}

// ---- the folder ----

/// `defaultPublishDir`, under the user's home folder.
pub fn default_publish_dir(home: &str, windows: bool) -> String {
    join_path(&[home, ".kesher", "design-publish"], windows)
}

/// `cleanPublishDir`: `~` and `~/x` are the home folder, the rest must be absolute and not a root.
pub fn clean_publish_dir(input: &Value, home: &str, cwd: &str, windows: bool) -> Result<String, Failed> {
    let Some(input) = input.as_str() else { return Err(refused(400, "Give a folder path.")) };
    let raw: String = js::trim(input).chars().filter(|c| !matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}')).collect();
    if raw.is_empty() || js::len(&raw) > 400 {
        return Err(refused(400, "Give a folder path (up to 400 characters)."));
    }
    let full = if raw == "~" {
        home.to_string()
    } else if raw.starts_with("~/") || raw.starts_with("~\\") {
        join_path(&[home, &raw[2..]], windows)
    } else {
        raw
    };
    if !is_absolute(&full, windows) {
        return Err(refused(400, "The folder must be an absolute path (or start with ~/)."));
    }
    let dir = resolve_path(&full, cwd, windows);
    if dir == parent(&dir, cwd, windows) {
        return Err(refused(400, "Pick a folder, not the drive's root."));
    }
    Ok(dir)
}

fn folder_name_of(id: &str) -> Result<&str, Failed> {
    static SAFE: OnceLock<RegexMatcher> = OnceLock::new();
    static RESERVED: OnceLock<RegexMatcher> = OnceLock::new();
    let safe = SAFE.get_or_init(|| js::pattern(r"\A[A-Za-z0-9][A-Za-z0-9._-]{0,119}\z", false));
    let reserved = RESERVED.get_or_init(|| js::pattern(r"\A(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|\z)", true));
    if !js::found(safe, id) || id.contains("..") || id.ends_with('.') || js::found(reserved, id) {
        return Err(refused(400, "Not a valid design id."));
    }
    Ok(id)
}

fn write_atomic(disk: &mut dyn Disk, file: &str, data: &[u8]) -> Result<(), Failed> {
    let tmp = format!("{file}.{}.tmp", disk.random_hex(4));
    disk.write(&tmp, data)?;
    disk.replace(&tmp, file)
}

/// The `id` a folder's meta.json names, or `None` (no meta.json, or not ours).
fn owner_of(disk: &mut dyn Disk, dir: &str, windows: bool) -> Option<String> {
    let bytes = disk.read(&join_path(&[dir, "meta.json"], windows))?;
    let Value::Obj(members) = Value::parse(&String::from_utf8_lossy(&bytes))? else { return None };
    // JSON.parse keeps the last of two members with one name.
    members.iter().rev().find(|(k, _)| k == "id")?.1.as_str().map(str::to_string)
}

/// One design to write (`PublishEntry`).
#[derive(Debug, Clone, Default)]
pub struct Entry {
    pub id: String,
    pub title: String,
    pub state: String,
    pub html: String,
    /// By file name, in order; `None` is a screenshot that does not exist.
    pub shots: Vec<(String, Option<Vec<u8>>)>,
    pub name: Option<String>,
    /// More members for meta.json; a `None` (`undefined`) is left out by the caller.
    pub meta: Vec<(String, Value)>,
}

/// What a write did (`PublishResult`).
#[derive(Debug, Clone, PartialEq)]
pub struct Published {
    pub path: String,
    pub name: String,
    pub at: String,
    pub files: Vec<String>,
}

impl Published {
    pub fn to_value(&self) -> Value {
        obj(vec![("path", Value::text(self.path.as_str())), ("name", Value::text(self.name.as_str())), ("at", Value::text(self.at.as_str())), ("files", texts(&self.files))])
    }
}

/// `writeBoardFolder`: writes one design into its own folder, never into another design's; `now` is in milliseconds.
pub fn write_board_folder(disk: &mut dyn Disk, publish_dir: &str, entry: &Entry, now: f64, windows: bool) -> Result<Published, Failed> {
    folder_name_of(&entry.id)?;
    let base = folder_name_of(entry.name.as_deref().unwrap_or(&entry.id))?;
    disk.mkdir_all(publish_dir)?;
    let mut name = base.to_string();
    let mut dir = String::new();
    for n in 1..1000 {
        name = if n == 1 { base.to_string() } else { format!("{base}-{n}") };
        dir = join_path(&[publish_dir, &name], windows);
        // A link (symlink or junction) in the publish folder is never written through, even one that names this id.
        if disk.mkdir(&dir)? || (!disk.is_link(&dir)? && owner_of(disk, &dir, windows).as_deref() == Some(entry.id.as_str())) {
            break;
        }
        if n == 999 {
            return Err(refused(409, "Too many folders with this name."));
        }
    }
    let at = date::iso(now);
    let mut files: Vec<String> = Vec::new();
    write_atomic(disk, &join_path(&[&dir, "board.html"], windows), entry.html.as_bytes())?;
    files.push("board.html".to_string());
    for (file, data) in &entry.shots {
        let Some(data) = data.as_ref().filter(|_| SHOT_NAMES.contains(&file.as_str())) else { continue };
        write_atomic(disk, &join_path(&[&dir, file], windows), data)?;
        files.push(file.clone());
    }
    // A screenshot an earlier publish wrote but that is gone now must not stay beside a newer board.
    for file in SHOT_NAMES {
        if !files.iter().any(|f| f == file) {
            disk.remove(&join_path(&[&dir, file], windows))?;
        }
    }
    let mut meta: Vec<(String, Value)> = Vec::new();
    for (key, value) in &entry.meta {
        set(&mut meta, key, value.clone());
    }
    for (key, value) in [("id", &entry.id), ("title", &entry.title), ("state", &entry.state), ("time", &at)] {
        set(&mut meta, key, Value::text(value.as_str()));
    }
    let mut text = String::new();
    pretty(&Value::Obj(meta), 0, &mut text);
    write_atomic(disk, &join_path(&[&dir, "meta.json"], windows), text.as_bytes())?;
    files.push("meta.json".to_string());
    Ok(Published { path: dir, name, at, files })
}

// ---- the Gemini intake ----

/// A board the Gemini design intake saved (`IncomingBoard`).
#[derive(Debug, Clone, PartialEq)]
pub struct Incoming {
    pub id: String,
    pub file: String,
    pub title: String,
    pub partial: bool,
    pub saved_at: String,
}

impl Incoming {
    pub fn to_value(&self) -> Value {
        obj(vec![
            ("id", Value::text(self.id.as_str())),
            ("file", Value::text(self.file.as_str())),
            ("title", Value::text(self.title.as_str())),
            ("partial", Value::Bool(self.partial)),
            ("savedAt", Value::text(self.saved_at.as_str())),
        ])
    }
}

/// Every run of characters that `drop` picks, as one `with`.
fn squeeze(text: &str, drop: impl Fn(char) -> bool, with: char) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in text.chars() {
        if !drop(c) {
            out.push(c);
        } else if !gap {
            out.push(with);
        }
        gap = drop(c);
    }
    out
}

/// `listIncoming`: the intake's boards, newest first.
pub fn list_incoming(disk: &mut dyn Disk, dirs: &[String], windows: bool) -> Vec<Incoming> {
    let mut out: Vec<Incoming> = Vec::new();
    for dir in dirs {
        for file in disk.read_dir(dir) {
            let Some(stem) = file.strip_suffix(".html") else { continue };
            if out.iter().any(|b| b.file == file) {
                continue;
            }
            let Some(info) = disk.stat(&join_path(&[dir, &file], windows)).filter(|i| i.is_file) else { continue };
            let safe = squeeze(stem, |c| !(c.is_ascii_alphanumeric() || "._-".contains(c)), '-');
            // `gemini-` and at most 100 ASCII characters: always a safe id.
            let id = format!("gemini-{}", &safe[..safe.len().min(100)]);
            let spaced = squeeze(stem.strip_suffix(".PARTIAL").unwrap_or(stem), |c| c == '-' || c == '_', ' ');
            let title = js::trim(&spaced).to_string();
            let partial = file.ends_with(".PARTIAL.html");
            out.push(Incoming { id, title, partial, saved_at: date::iso((info.mtime_ms + 0.5).floor()), file });
        }
    }
    out.sort_by(|a, b| b.saved_at.cmp(&a.saved_at).then_with(|| name_order(&a.file, &b.file)));
    out
}

/// `readIncoming`: one intake board by its bare file name.
pub fn read_incoming(disk: &mut dyn Disk, dirs: &[String], file: &str, windows: bool) -> Option<String> {
    if !file.ends_with(".html") || (windows && file.contains('\\')) || file.contains('/') || file.contains("..") {
        return None;
    }
    dirs.iter().find_map(|dir| disk.read(&join_path(&[dir, file], windows))).map(|b| String::from_utf8_lossy(&b).into_owned())
}

// ---- checking the folder ----

/// What [`check_publish_dir`] found (`PublishDirCheck`).
#[derive(Debug, Clone, PartialEq)]
pub struct DirCheck {
    pub exists: bool,
    pub writable: bool,
    pub reason: &'static str,
    pub looks_like_drive: bool,
}

impl DirCheck {
    pub fn to_value(&self) -> Value {
        obj(vec![
            ("exists", Value::Bool(self.exists)),
            ("writable", Value::Bool(self.writable)),
            ("reason", Value::text(self.reason)),
            ("looksLikeDrive", Value::Bool(self.looks_like_drive)),
        ])
    }
}

fn try_write(disk: &mut dyn Disk, dir: &str, probe: bool, cwd: &str, windows: bool) -> Result<(), Failed> {
    if probe {
        disk.mkdir_all(dir)?;
        let file = join_path(&[dir, &format!(".kesher-probe-{}.tmp", disk.random_hex(4))], windows);
        disk.write(&file, b"ok")?;
        return disk.remove(&file);
    }
    // No write: ask the folder itself, or the nearest parent that exists (the folder is made on the first write).
    let mut at = dir.to_string();
    while !disk.stat(&at).is_some_and(|i| i.is_dir) {
        let up = parent(&at, cwd, windows);
        if up == at {
            break;
        }
        at = up;
    }
    disk.writable(&at)
}

/// `checkPublishDir`: never fails; without `probe` nothing is written.
pub fn check_publish_dir(disk: &mut dyn Disk, dir: &str, probe: bool, cwd: &str, windows: bool) -> DirCheck {
    static DRIVE: OnceLock<RegexMatcher> = OnceLock::new();
    let drive = DRIVE.get_or_init(|| js::pattern(r"(\A|[\\/])(My Drive|Google Drive|GoogleDrive|הכונן שלי)([\\/]|\z)", true));
    let looks_like_drive = js::found(drive, dir);
    let info = disk.stat(dir);
    if info.is_some_and(|i| !i.is_dir) {
        return DirCheck { exists: true, writable: false, reason: "This path is a file, not a folder.", looks_like_drive };
    }
    match try_write(disk, dir, probe, cwd, windows) {
        Ok(()) => DirCheck { exists: probe || info.is_some(), writable: true, reason: "", looks_like_drive },
        Err(e) => {
            let reason = match e.code.as_str() {
                "EACCES" | "EPERM" => "No permission to write in this folder.",
                "ENOSPC" => "The disk is full.",
                "EROFS" => "The folder is read-only.",
                _ => "The folder cannot be written to.",
            };
            DirCheck { exists: info.is_some(), writable: false, reason, looks_like_drive }
        }
    }
}

// ---- a batch ----

/// Letters and digits (ASCII, after NFKD), `-` between runs.
fn slug(text: &str) -> String {
    let mut out = String::new();
    let dash = |out: &mut String, c: char| {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    };
    for c in text.chars() {
        let code = u32::from(c);
        let row = NFKD_ASCII.partition_point(|&(start, _, _)| start <= code).checked_sub(1).map(|i| NFKD_ASCII[i]);
        match row {
            Some((start, len, word)) if code - start < len => {
                // A run of one-character words rises with the code point; a longer word stays the same.
                let step = if word.len() == 1 { code - start } else { 0 };
                for w in word.chars() {
                    dash(&mut out, char::from_u32(u32::from(w) + step).unwrap_or('-'));
                }
            }
            _ => dash(&mut out, c),
        }
    }
    out.trim_matches('-').to_string()
}

fn cut(mut text: String, most: usize) -> String {
    text.truncate(most);
    text
}

/// `batchFolderName`: `<screen>-<task>` and, for a variant, `-variant-<label>`.
pub fn batch_folder_name(screen: &str, task: &str, variant: Option<&str>) -> String {
    let or = |s: String, other: &str| if s.is_empty() { other.to_string() } else { s };
    let screen = or(cut(slug(screen), 40), "design");
    let task = or(cut(slug(task), 50), "task");
    let variant = variant.map(|v| cut(slug(v), 12)).filter(|v| !v.is_empty()).map(|v| format!("-variant-{v}")).unwrap_or_default();
    format!("{screen}-{task}{variant}")
}

/// `newBatchId`: sortable by time.
pub fn new_batch_id(disk: &mut dyn Disk, now: f64) -> String {
    let iso = date::iso(now).replace(['-', ':'], "");
    // Without the milliseconds.
    let seconds = iso.split('.').next().unwrap_or_default();
    format!("b-{seconds}Z-{}", disk.random_hex(2))
}

/// `writeBatchIndex`: `<publishDir>/index.json`; `index` is the `BatchIndex` object. Gives the file.
pub fn write_batch_index(disk: &mut dyn Disk, publish_dir: &str, index: &Value, windows: bool) -> Result<String, Failed> {
    disk.mkdir_all(publish_dir)?;
    let file = join_path(&[publish_dir, INDEX_FILE], windows);
    let mut text = String::new();
    pretty(index, 0, &mut text);
    write_atomic(disk, &file, text.as_bytes())?;
    Ok(file)
}

// ---- Google Drive ----

/// What Drive says of an uploaded file.
#[derive(Debug, Clone, PartialEq)]
pub struct Uploaded {
    pub id: String,
    pub link: String,
    pub size: f64,
}

/// The part of the signed-in Google Drive the batch uses (`DriveTarget`); an error is its message.
pub trait DriveTarget {
    fn ensure_folder(&mut self, name: &str, fresh: bool, parent: Option<&str>) -> Result<String, String>;
    fn upload_file(&mut self, path: &str, folder_id: &str, name: &str) -> Result<Uploaded, String>;
    /// The folder chosen on the Google Drive card; `None` is the top of the Drive.
    fn chosen_folder(&mut self) -> Result<Option<String>, String> {
        Ok(None)
    }
}

/// A written batch: its id, the publish folder and each design's folder and files.
#[derive(Debug, Clone)]
pub struct Batch {
    pub id: String,
    pub dir: String,
    pub folders: Vec<Design>,
}

/// A Drive link for a file: the one Google gave when it is a Drive page, else the file's own page.
fn file_link(id: &str, link: &str) -> String {
    if link.starts_with("https://drive.google.com/") {
        link.to_string()
    } else {
        format!("https://drive.google.com/file/d/{id}/view")
    }
}

struct Upload<'a> {
    drive: &'a mut dyn DriveTarget,
    ledger: &'a mut Ledger,
    dir: &'a str,
    windows: bool,
    uploaded: u32,
    already: u32,
    failed: Vec<Value>,
}

fn failure(file: &str, error: &str) -> Value {
    obj(vec![("file", Value::text(file)), ("error", Value::text(error))])
}

impl Upload<'_> {
    fn fail(&mut self, file: &str, error: &str) {
        self.failed.push(failure(file, error));
        set(&mut self.ledger.errors, file, js::head(error, 200).to_string());
    }

    fn send(&mut self, parent: &str, folder: Option<&str>, file: &str) {
        let key = folder.map_or_else(|| file.to_string(), |f| rel_path(f, file));
        if self.ledger.files.iter().any(|(k, _)| *k == key) {
            self.already += 1;
            return;
        }
        let path = join_path(&[self.dir, folder.unwrap_or_default(), file], self.windows);
        match self.drive.upload_file(&path, parent, file) {
            Ok(r) => {
                let link = file_link(&r.id, &r.link);
                set(&mut self.ledger.files, &key, LedgerFile { id: r.id, link, size: r.size });
                self.ledger.errors.retain(|(k, _)| *k != key);
                self.uploaded += 1;
            }
            Err(e) => self.fail(&key, &e),
        }
    }
}

fn batch_folder(drive: &mut dyn DriveTarget, id: &str) -> Result<String, String> {
    let chosen = drive.chosen_folder()?;
    let top = drive.ensure_folder(DRIVE_TOP_FOLDER, false, chosen.as_deref())?;
    drive.ensure_folder(id, true, Some(&top))
}

/// `uploadBatchToDrive`: gives the `DriveUpload` object; never fails. With a `ledger` the run goes on where an earlier one
/// stopped, and writes into it what it does.
pub fn upload_batch_to_drive(drive: &mut dyn DriveTarget, batch: &Batch, ledger: Option<&mut Ledger>, windows: bool) -> Value {
    let mut spare = new_ledger(&batch.id, "", &batch.folders);
    let ledger = ledger.unwrap_or(&mut spare);
    if ledger.batch_folder.as_deref().is_none_or(str::is_empty) {
        match batch_folder(drive, &batch.id) {
            Ok(folder) => ledger.batch_folder = Some(folder),
            Err(e) => return obj(vec![("uploaded", Value::number(0.0)), ("failed", Value::Arr(vec![failure(DRIVE_TOP_FOLDER, &e)]))]),
        }
    }
    let top = ledger.batch_folder.clone().unwrap_or_default();
    let mut run = Upload { drive, ledger, dir: &batch.dir, windows, uploaded: 0, already: 0, failed: Vec::new() };
    run.send(&top, None, INDEX_FILE);
    for f in &batch.folders {
        let known = run.ledger.folders.iter().find(|(k, v)| *k == f.folder && !v.is_empty()).map(|(_, v)| v.clone());
        let sub = match known {
            Some(sub) => sub,
            None => match run.drive.ensure_folder(&f.folder, true, Some(&top)) {
                Ok(sub) => {
                    set(&mut run.ledger.folders, &f.folder, sub.clone());
                    sub
                }
                Err(e) => {
                    run.fail(&f.folder, &e);
                    continue;
                }
            },
        };
        for file in &f.files {
            run.send(&sub, Some(&f.folder), file);
        }
    }
    let mut out = vec![
        ("uploaded", Value::number(f64::from(run.uploaded))),
        ("failed", Value::Arr(run.failed)),
        ("link", Value::Str(format!("https://drive.google.com/drive/folders/{top}"))),
    ];
    if run.already > 0 {
        out.push(("already", Value::number(f64::from(run.already))));
    }
    if let Some(Value::Arr(designs)) = ledger_view(run.ledger).get("designs") {
        if !designs.is_empty() {
            out.push(("designs", Value::Arr(designs.clone())));
        }
    }
    obj(out)
}

/// What NFKD makes of the characters that hold ASCII letters or digits, case kept: the first code point of a run, its
/// length and the first one's word (every other character is a dash). Made from JavaScript's `normalize("NFKD")`.
#[rustfmt::skip]
const NFKD_ASCII: &[(u32, u32, &str)] = &[
    (0xaa, 1, "a"), (0xb2, 2, "2"), (0xb9, 1, "1"), (0xba, 1, "o"), (0xbc, 1, "1-4"), (0xbd, 1, "1-2"), (0xbe, 1, "3-4"), (0xc0, 6, "A-"),
    (0xc7, 1, "C-"), (0xc8, 4, "E-"), (0xcc, 4, "I-"), (0xd1, 1, "N-"), (0xd2, 5, "O-"), (0xd9, 4, "U-"), (0xdd, 1, "Y-"), (0xe0, 6, "a-"),
    (0xe7, 1, "c-"), (0xe8, 4, "e-"), (0xec, 4, "i-"), (0xf1, 1, "n-"), (0xf2, 5, "o-"), (0xf9, 4, "u-"), (0xfd, 1, "y-"), (0xff, 1, "y-"),
    (0x100, 1, "A-"), (0x101, 1, "a-"), (0x102, 1, "A-"), (0x103, 1, "a-"), (0x104, 1, "A-"), (0x105, 1, "a-"), (0x106, 1, "C-"), (0x107, 1, "c-"),
    (0x108, 1, "C-"), (0x109, 1, "c-"), (0x10a, 1, "C-"), (0x10b, 1, "c-"), (0x10c, 1, "C-"), (0x10d, 1, "c-"), (0x10e, 1, "D-"), (0x10f, 1, "d-"),
    (0x112, 1, "E-"), (0x113, 1, "e-"), (0x114, 1, "E-"), (0x115, 1, "e-"), (0x116, 1, "E-"), (0x117, 1, "e-"), (0x118, 1, "E-"), (0x119, 1, "e-"),
    (0x11a, 1, "E-"), (0x11b, 1, "e-"), (0x11c, 1, "G-"), (0x11d, 1, "g-"), (0x11e, 1, "G-"), (0x11f, 1, "g-"), (0x120, 1, "G-"), (0x121, 1, "g-"),
    (0x122, 1, "G-"), (0x123, 1, "g-"), (0x124, 1, "H-"), (0x125, 1, "h-"), (0x128, 1, "I-"), (0x129, 1, "i-"), (0x12a, 1, "I-"), (0x12b, 1, "i-"),
    (0x12c, 1, "I-"), (0x12d, 1, "i-"), (0x12e, 1, "I-"), (0x12f, 1, "i-"), (0x130, 1, "I-"), (0x132, 1, "IJ"), (0x133, 1, "ij"), (0x134, 1, "J-"),
    (0x135, 1, "j-"), (0x136, 1, "K-"), (0x137, 1, "k-"), (0x139, 1, "L-"), (0x13a, 1, "l-"), (0x13b, 1, "L-"), (0x13c, 1, "l-"), (0x13d, 1, "L-"),
    (0x13e, 1, "l-"), (0x13f, 1, "L-"), (0x140, 1, "l-"), (0x143, 1, "N-"), (0x144, 1, "n-"), (0x145, 1, "N-"), (0x146, 1, "n-"), (0x147, 1, "N-"),
    (0x148, 1, "n-"), (0x149, 1, "-n"), (0x14c, 1, "O-"), (0x14d, 1, "o-"), (0x14e, 1, "O-"), (0x14f, 1, "o-"), (0x150, 1, "O-"), (0x151, 1, "o-"),
    (0x154, 1, "R-"), (0x155, 1, "r-"), (0x156, 1, "R-"), (0x157, 1, "r-"), (0x158, 1, "R-"), (0x159, 1, "r-"), (0x15a, 1, "S-"), (0x15b, 1, "s-"),
    (0x15c, 1, "S-"), (0x15d, 1, "s-"), (0x15e, 1, "S-"), (0x15f, 1, "s-"), (0x160, 1, "S-"), (0x161, 1, "s-"), (0x162, 1, "T-"), (0x163, 1, "t-"),
    (0x164, 1, "T-"), (0x165, 1, "t-"), (0x168, 1, "U-"), (0x169, 1, "u-"), (0x16a, 1, "U-"), (0x16b, 1, "u-"), (0x16c, 1, "U-"), (0x16d, 1, "u-"),
    (0x16e, 1, "U-"), (0x16f, 1, "u-"), (0x170, 1, "U-"), (0x171, 1, "u-"), (0x172, 1, "U-"), (0x173, 1, "u-"), (0x174, 1, "W-"), (0x175, 1, "w-"),
    (0x176, 1, "Y-"), (0x177, 1, "y-"), (0x178, 1, "Y-"), (0x179, 1, "Z-"), (0x17a, 1, "z-"), (0x17b, 1, "Z-"), (0x17c, 1, "z-"), (0x17d, 1, "Z-"),
    (0x17e, 1, "z-"), (0x17f, 1, "s"), (0x1a0, 1, "O-"), (0x1a1, 1, "o-"), (0x1af, 1, "U-"), (0x1b0, 1, "u-"), (0x1c4, 1, "DZ-"), (0x1c5, 1, "Dz-"),
    (0x1c6, 1, "dz-"), (0x1c7, 1, "LJ"), (0x1c8, 1, "Lj"), (0x1c9, 1, "lj"), (0x1ca, 1, "NJ"), (0x1cb, 1, "Nj"), (0x1cc, 1, "nj"), (0x1cd, 1, "A-"),
    (0x1ce, 1, "a-"), (0x1cf, 1, "I-"), (0x1d0, 1, "i-"), (0x1d1, 1, "O-"), (0x1d2, 1, "o-"), (0x1d3, 1, "U-"), (0x1d4, 1, "u-"), (0x1d5, 1, "U-"),
    (0x1d6, 1, "u-"), (0x1d7, 1, "U-"), (0x1d8, 1, "u-"), (0x1d9, 1, "U-"), (0x1da, 1, "u-"), (0x1db, 1, "U-"), (0x1dc, 1, "u-"), (0x1de, 1, "A-"),
    (0x1df, 1, "a-"), (0x1e0, 1, "A-"), (0x1e1, 1, "a-"), (0x1e6, 1, "G-"), (0x1e7, 1, "g-"), (0x1e8, 1, "K-"), (0x1e9, 1, "k-"), (0x1ea, 1, "O-"),
    (0x1eb, 1, "o-"), (0x1ec, 1, "O-"), (0x1ed, 1, "o-"), (0x1f0, 1, "j-"), (0x1f1, 1, "DZ"), (0x1f2, 1, "Dz"), (0x1f3, 1, "dz"), (0x1f4, 1, "G-"),
    (0x1f5, 1, "g-"), (0x1f8, 1, "N-"), (0x1f9, 1, "n-"), (0x1fa, 1, "A-"), (0x1fb, 1, "a-"), (0x200, 1, "A-"), (0x201, 1, "a-"), (0x202, 1, "A-"),
    (0x203, 1, "a-"), (0x204, 1, "E-"), (0x205, 1, "e-"), (0x206, 1, "E-"), (0x207, 1, "e-"), (0x208, 1, "I-"), (0x209, 1, "i-"), (0x20a, 1, "I-"),
    (0x20b, 1, "i-"), (0x20c, 1, "O-"), (0x20d, 1, "o-"), (0x20e, 1, "O-"), (0x20f, 1, "o-"), (0x210, 1, "R-"), (0x211, 1, "r-"), (0x212, 1, "R-"),
    (0x213, 1, "r-"), (0x214, 1, "U-"), (0x215, 1, "u-"), (0x216, 1, "U-"), (0x217, 1, "u-"), (0x218, 1, "S-"), (0x219, 1, "s-"), (0x21a, 1, "T-"),
    (0x21b, 1, "t-"), (0x21e, 1, "H-"), (0x21f, 1, "h-"), (0x226, 1, "A-"), (0x227, 1, "a-"), (0x228, 1, "E-"), (0x229, 1, "e-"), (0x22a, 1, "O-"),
    (0x22b, 1, "o-"), (0x22c, 1, "O-"), (0x22d, 1, "o-"), (0x22e, 1, "O-"), (0x22f, 1, "o-"), (0x230, 1, "O-"), (0x231, 1, "o-"), (0x232, 1, "Y-"),
    (0x233, 1, "y-"), (0x2b0, 1, "h"), (0x2b2, 1, "j"), (0x2b3, 1, "r"), (0x2b7, 1, "w"), (0x2b8, 1, "y"), (0x2e1, 1, "l"), (0x2e2, 1, "s"),
    (0x2e3, 1, "x"), (0x1d2c, 1, "A"), (0x1d2e, 1, "B"), (0x1d30, 2, "D"), (0x1d33, 8, "G"), (0x1d3c, 1, "O"), (0x1d3e, 1, "P"), (0x1d3f, 1, "R"),
    (0x1d40, 2, "T"), (0x1d42, 1, "W"), (0x1d43, 1, "a"), (0x1d47, 1, "b"), (0x1d48, 2, "d"), (0x1d4d, 1, "g"), (0x1d4f, 1, "k"), (0x1d50, 1, "m"),
    (0x1d52, 1, "o"), (0x1d56, 1, "p"), (0x1d57, 2, "t"), (0x1d5b, 1, "v"), (0x1d62, 1, "i"), (0x1d63, 1, "r"), (0x1d64, 2, "u"), (0x1d9c, 1, "c"),
    (0x1da0, 1, "f"), (0x1dbb, 1, "z"), (0x1e00, 1, "A-"), (0x1e01, 1, "a-"), (0x1e02, 1, "B-"), (0x1e03, 1, "b-"), (0x1e04, 1, "B-"),
    (0x1e05, 1, "b-"), (0x1e06, 1, "B-"), (0x1e07, 1, "b-"), (0x1e08, 1, "C-"), (0x1e09, 1, "c-"), (0x1e0a, 1, "D-"), (0x1e0b, 1, "d-"),
    (0x1e0c, 1, "D-"), (0x1e0d, 1, "d-"), (0x1e0e, 1, "D-"), (0x1e0f, 1, "d-"), (0x1e10, 1, "D-"), (0x1e11, 1, "d-"), (0x1e12, 1, "D-"),
    (0x1e13, 1, "d-"), (0x1e14, 1, "E-"), (0x1e15, 1, "e-"), (0x1e16, 1, "E-"), (0x1e17, 1, "e-"), (0x1e18, 1, "E-"), (0x1e19, 1, "e-"),
    (0x1e1a, 1, "E-"), (0x1e1b, 1, "e-"), (0x1e1c, 1, "E-"), (0x1e1d, 1, "e-"), (0x1e1e, 1, "F-"), (0x1e1f, 1, "f-"), (0x1e20, 1, "G-"),
    (0x1e21, 1, "g-"), (0x1e22, 1, "H-"), (0x1e23, 1, "h-"), (0x1e24, 1, "H-"), (0x1e25, 1, "h-"), (0x1e26, 1, "H-"), (0x1e27, 1, "h-"),
    (0x1e28, 1, "H-"), (0x1e29, 1, "h-"), (0x1e2a, 1, "H-"), (0x1e2b, 1, "h-"), (0x1e2c, 1, "I-"), (0x1e2d, 1, "i-"), (0x1e2e, 1, "I-"),
    (0x1e2f, 1, "i-"), (0x1e30, 1, "K-"), (0x1e31, 1, "k-"), (0x1e32, 1, "K-"), (0x1e33, 1, "k-"), (0x1e34, 1, "K-"), (0x1e35, 1, "k-"),
    (0x1e36, 1, "L-"), (0x1e37, 1, "l-"), (0x1e38, 1, "L-"), (0x1e39, 1, "l-"), (0x1e3a, 1, "L-"), (0x1e3b, 1, "l-"), (0x1e3c, 1, "L-"),
    (0x1e3d, 1, "l-"), (0x1e3e, 1, "M-"), (0x1e3f, 1, "m-"), (0x1e40, 1, "M-"), (0x1e41, 1, "m-"), (0x1e42, 1, "M-"), (0x1e43, 1, "m-"),
    (0x1e44, 1, "N-"), (0x1e45, 1, "n-"), (0x1e46, 1, "N-"), (0x1e47, 1, "n-"), (0x1e48, 1, "N-"), (0x1e49, 1, "n-"), (0x1e4a, 1, "N-"),
    (0x1e4b, 1, "n-"), (0x1e4c, 1, "O-"), (0x1e4d, 1, "o-"), (0x1e4e, 1, "O-"), (0x1e4f, 1, "o-"), (0x1e50, 1, "O-"), (0x1e51, 1, "o-"),
    (0x1e52, 1, "O-"), (0x1e53, 1, "o-"), (0x1e54, 1, "P-"), (0x1e55, 1, "p-"), (0x1e56, 1, "P-"), (0x1e57, 1, "p-"), (0x1e58, 1, "R-"),
    (0x1e59, 1, "r-"), (0x1e5a, 1, "R-"), (0x1e5b, 1, "r-"), (0x1e5c, 1, "R-"), (0x1e5d, 1, "r-"), (0x1e5e, 1, "R-"), (0x1e5f, 1, "r-"),
    (0x1e60, 1, "S-"), (0x1e61, 1, "s-"), (0x1e62, 1, "S-"), (0x1e63, 1, "s-"), (0x1e64, 1, "S-"), (0x1e65, 1, "s-"), (0x1e66, 1, "S-"),
    (0x1e67, 1, "s-"), (0x1e68, 1, "S-"), (0x1e69, 1, "s-"), (0x1e6a, 1, "T-"), (0x1e6b, 1, "t-"), (0x1e6c, 1, "T-"), (0x1e6d, 1, "t-"),
    (0x1e6e, 1, "T-"), (0x1e6f, 1, "t-"), (0x1e70, 1, "T-"), (0x1e71, 1, "t-"), (0x1e72, 1, "U-"), (0x1e73, 1, "u-"), (0x1e74, 1, "U-"),
    (0x1e75, 1, "u-"), (0x1e76, 1, "U-"), (0x1e77, 1, "u-"), (0x1e78, 1, "U-"), (0x1e79, 1, "u-"), (0x1e7a, 1, "U-"), (0x1e7b, 1, "u-"),
    (0x1e7c, 1, "V-"), (0x1e7d, 1, "v-"), (0x1e7e, 1, "V-"), (0x1e7f, 1, "v-"), (0x1e80, 1, "W-"), (0x1e81, 1, "w-"), (0x1e82, 1, "W-"),
    (0x1e83, 1, "w-"), (0x1e84, 1, "W-"), (0x1e85, 1, "w-"), (0x1e86, 1, "W-"), (0x1e87, 1, "w-"), (0x1e88, 1, "W-"), (0x1e89, 1, "w-"),
    (0x1e8a, 1, "X-"), (0x1e8b, 1, "x-"), (0x1e8c, 1, "X-"), (0x1e8d, 1, "x-"), (0x1e8e, 1, "Y-"), (0x1e8f, 1, "y-"), (0x1e90, 1, "Z-"),
    (0x1e91, 1, "z-"), (0x1e92, 1, "Z-"), (0x1e93, 1, "z-"), (0x1e94, 1, "Z-"), (0x1e95, 1, "z-"), (0x1e96, 1, "h-"), (0x1e97, 1, "t-"),
    (0x1e98, 1, "w-"), (0x1e99, 1, "y-"), (0x1e9a, 1, "a-"), (0x1e9b, 1, "s-"), (0x1ea0, 1, "A-"), (0x1ea1, 1, "a-"), (0x1ea2, 1, "A-"),
    (0x1ea3, 1, "a-"), (0x1ea4, 1, "A-"), (0x1ea5, 1, "a-"), (0x1ea6, 1, "A-"), (0x1ea7, 1, "a-"), (0x1ea8, 1, "A-"), (0x1ea9, 1, "a-"),
    (0x1eaa, 1, "A-"), (0x1eab, 1, "a-"), (0x1eac, 1, "A-"), (0x1ead, 1, "a-"), (0x1eae, 1, "A-"), (0x1eaf, 1, "a-"), (0x1eb0, 1, "A-"),
    (0x1eb1, 1, "a-"), (0x1eb2, 1, "A-"), (0x1eb3, 1, "a-"), (0x1eb4, 1, "A-"), (0x1eb5, 1, "a-"), (0x1eb6, 1, "A-"), (0x1eb7, 1, "a-"),
    (0x1eb8, 1, "E-"), (0x1eb9, 1, "e-"), (0x1eba, 1, "E-"), (0x1ebb, 1, "e-"), (0x1ebc, 1, "E-"), (0x1ebd, 1, "e-"), (0x1ebe, 1, "E-"),
    (0x1ebf, 1, "e-"), (0x1ec0, 1, "E-"), (0x1ec1, 1, "e-"), (0x1ec2, 1, "E-"), (0x1ec3, 1, "e-"), (0x1ec4, 1, "E-"), (0x1ec5, 1, "e-"),
    (0x1ec6, 1, "E-"), (0x1ec7, 1, "e-"), (0x1ec8, 1, "I-"), (0x1ec9, 1, "i-"), (0x1eca, 1, "I-"), (0x1ecb, 1, "i-"), (0x1ecc, 1, "O-"),
    (0x1ecd, 1, "o-"), (0x1ece, 1, "O-"), (0x1ecf, 1, "o-"), (0x1ed0, 1, "O-"), (0x1ed1, 1, "o-"), (0x1ed2, 1, "O-"), (0x1ed3, 1, "o-"),
    (0x1ed4, 1, "O-"), (0x1ed5, 1, "o-"), (0x1ed6, 1, "O-"), (0x1ed7, 1, "o-"), (0x1ed8, 1, "O-"), (0x1ed9, 1, "o-"), (0x1eda, 1, "O-"),
    (0x1edb, 1, "o-"), (0x1edc, 1, "O-"), (0x1edd, 1, "o-"), (0x1ede, 1, "O-"), (0x1edf, 1, "o-"), (0x1ee0, 1, "O-"), (0x1ee1, 1, "o-"),
    (0x1ee2, 1, "O-"), (0x1ee3, 1, "o-"), (0x1ee4, 1, "U-"), (0x1ee5, 1, "u-"), (0x1ee6, 1, "U-"), (0x1ee7, 1, "u-"), (0x1ee8, 1, "U-"),
    (0x1ee9, 1, "u-"), (0x1eea, 1, "U-"), (0x1eeb, 1, "u-"), (0x1eec, 1, "U-"), (0x1eed, 1, "u-"), (0x1eee, 1, "U-"), (0x1eef, 1, "u-"),
    (0x1ef0, 1, "U-"), (0x1ef1, 1, "u-"), (0x1ef2, 1, "Y-"), (0x1ef3, 1, "y-"), (0x1ef4, 1, "Y-"), (0x1ef5, 1, "y-"), (0x1ef6, 1, "Y-"),
    (0x1ef7, 1, "y-"), (0x1ef8, 1, "Y-"), (0x1ef9, 1, "y-"), (0x2070, 1, "0"), (0x2071, 1, "i"), (0x2074, 6, "4"), (0x207f, 1, "n"),
    (0x2080, 10, "0"), (0x2090, 1, "a"), (0x2091, 1, "e"), (0x2092, 1, "o"), (0x2093, 1, "x"), (0x2095, 1, "h"), (0x2096, 4, "k"), (0x209a, 1, "p"),
    (0x209b, 2, "s"), (0x20a8, 1, "Rs"), (0x2100, 1, "a-c"), (0x2101, 1, "a-s"), (0x2102, 1, "C"), (0x2103, 1, "-C"), (0x2105, 1, "c-o"),
    (0x2106, 1, "c-u"), (0x2109, 1, "-F"), (0x210a, 1, "g"), (0x210b, 1, "H"), (0x210c, 1, "H"), (0x210d, 1, "H"), (0x210e, 1, "h"), (0x2110, 1, "I"),
    (0x2111, 1, "I"), (0x2112, 1, "L"), (0x2113, 1, "l"), (0x2115, 1, "N"), (0x2116, 1, "No"), (0x2119, 3, "P"), (0x211c, 1, "R"), (0x211d, 1, "R"),
    (0x2120, 1, "SM"), (0x2121, 1, "TEL"), (0x2122, 1, "TM"), (0x2124, 1, "Z"), (0x2128, 1, "Z"), (0x212a, 1, "K"), (0x212b, 1, "A-"),
    (0x212c, 2, "B"), (0x212f, 1, "e"), (0x2130, 2, "E"), (0x2133, 1, "M"), (0x2134, 1, "o"), (0x2139, 1, "i"), (0x213b, 1, "FAX"), (0x2145, 1, "D"),
    (0x2146, 2, "d"), (0x2148, 2, "i"), (0x2150, 1, "1-7"), (0x2151, 1, "1-9"), (0x2152, 1, "1-10"), (0x2153, 1, "1-3"), (0x2154, 1, "2-3"),
    (0x2155, 1, "1-5"), (0x2156, 1, "2-5"), (0x2157, 1, "3-5"), (0x2158, 1, "4-5"), (0x2159, 1, "1-6"), (0x215a, 1, "5-6"), (0x215b, 1, "1-8"),
    (0x215c, 1, "3-8"), (0x215d, 1, "5-8"), (0x215e, 1, "7-8"), (0x215f, 1, "1-"), (0x2160, 1, "I"), (0x2161, 1, "II"), (0x2162, 1, "III"),
    (0x2163, 1, "IV"), (0x2164, 1, "V"), (0x2165, 1, "VI"), (0x2166, 1, "VII"), (0x2167, 1, "VIII"), (0x2168, 1, "IX"), (0x2169, 1, "X"),
    (0x216a, 1, "XI"), (0x216b, 1, "XII"), (0x216c, 1, "L"), (0x216d, 2, "C"), (0x216f, 1, "M"), (0x2170, 1, "i"), (0x2171, 1, "ii"),
    (0x2172, 1, "iii"), (0x2173, 1, "iv"), (0x2174, 1, "v"), (0x2175, 1, "vi"), (0x2176, 1, "vii"), (0x2177, 1, "viii"), (0x2178, 1, "ix"),
    (0x2179, 1, "x"), (0x217a, 1, "xi"), (0x217b, 1, "xii"), (0x217c, 1, "l"), (0x217d, 2, "c"), (0x217f, 1, "m"), (0x2189, 1, "0-3"),
    (0x2460, 9, "1"), (0x2469, 1, "10"), (0x246a, 1, "11"), (0x246b, 1, "12"), (0x246c, 1, "13"), (0x246d, 1, "14"), (0x246e, 1, "15"),
    (0x246f, 1, "16"), (0x2470, 1, "17"), (0x2471, 1, "18"), (0x2472, 1, "19"), (0x2473, 1, "20"), (0x2474, 1, "-1-"), (0x2475, 1, "-2-"),
    (0x2476, 1, "-3-"), (0x2477, 1, "-4-"), (0x2478, 1, "-5-"), (0x2479, 1, "-6-"), (0x247a, 1, "-7-"), (0x247b, 1, "-8-"), (0x247c, 1, "-9-"),
    (0x247d, 1, "-10-"), (0x247e, 1, "-11-"), (0x247f, 1, "-12-"), (0x2480, 1, "-13-"), (0x2481, 1, "-14-"), (0x2482, 1, "-15-"), (0x2483, 1, "-16-"),
    (0x2484, 1, "-17-"), (0x2485, 1, "-18-"), (0x2486, 1, "-19-"), (0x2487, 1, "-20-"), (0x2488, 1, "1-"), (0x2489, 1, "2-"), (0x248a, 1, "3-"),
    (0x248b, 1, "4-"), (0x248c, 1, "5-"), (0x248d, 1, "6-"), (0x248e, 1, "7-"), (0x248f, 1, "8-"), (0x2490, 1, "9-"), (0x2491, 1, "10-"),
    (0x2492, 1, "11-"), (0x2493, 1, "12-"), (0x2494, 1, "13-"), (0x2495, 1, "14-"), (0x2496, 1, "15-"), (0x2497, 1, "16-"), (0x2498, 1, "17-"),
    (0x2499, 1, "18-"), (0x249a, 1, "19-"), (0x249b, 1, "20-"), (0x249c, 1, "-a-"), (0x249d, 1, "-b-"), (0x249e, 1, "-c-"), (0x249f, 1, "-d-"),
    (0x24a0, 1, "-e-"), (0x24a1, 1, "-f-"), (0x24a2, 1, "-g-"), (0x24a3, 1, "-h-"), (0x24a4, 1, "-i-"), (0x24a5, 1, "-j-"), (0x24a6, 1, "-k-"),
    (0x24a7, 1, "-l-"), (0x24a8, 1, "-m-"), (0x24a9, 1, "-n-"), (0x24aa, 1, "-o-"), (0x24ab, 1, "-p-"), (0x24ac, 1, "-q-"), (0x24ad, 1, "-r-"),
    (0x24ae, 1, "-s-"), (0x24af, 1, "-t-"), (0x24b0, 1, "-u-"), (0x24b1, 1, "-v-"), (0x24b2, 1, "-w-"), (0x24b3, 1, "-x-"), (0x24b4, 1, "-y-"),
    (0x24b5, 1, "-z-"), (0x24b6, 26, "A"), (0x24d0, 26, "a"), (0x24ea, 1, "0"), (0x2c7c, 1, "j"), (0x2c7d, 1, "V"), (0x3250, 1, "PTE"),
    (0x3251, 1, "21"), (0x3252, 1, "22"), (0x3253, 1, "23"), (0x3254, 1, "24"), (0x3255, 1, "25"), (0x3256, 1, "26"), (0x3257, 1, "27"),
    (0x3258, 1, "28"), (0x3259, 1, "29"), (0x325a, 1, "30"), (0x325b, 1, "31"), (0x325c, 1, "32"), (0x325d, 1, "33"), (0x325e, 1, "34"),
    (0x325f, 1, "35"), (0x32b1, 1, "36"), (0x32b2, 1, "37"), (0x32b3, 1, "38"), (0x32b4, 1, "39"), (0x32b5, 1, "40"), (0x32b6, 1, "41"),
    (0x32b7, 1, "42"), (0x32b8, 1, "43"), (0x32b9, 1, "44"), (0x32ba, 1, "45"), (0x32bb, 1, "46"), (0x32bc, 1, "47"), (0x32bd, 1, "48"),
    (0x32be, 1, "49"), (0x32bf, 1, "50"), (0x32c0, 1, "1-"), (0x32c1, 1, "2-"), (0x32c2, 1, "3-"), (0x32c3, 1, "4-"), (0x32c4, 1, "5-"),
    (0x32c5, 1, "6-"), (0x32c6, 1, "7-"), (0x32c7, 1, "8-"), (0x32c8, 1, "9-"), (0x32c9, 1, "10-"), (0x32ca, 1, "11-"), (0x32cb, 1, "12-"),
    (0x32cc, 1, "Hg"), (0x32cd, 1, "erg"), (0x32ce, 1, "eV"), (0x32cf, 1, "LTD"), (0x3358, 1, "0-"), (0x3359, 1, "1-"), (0x335a, 1, "2-"),
    (0x335b, 1, "3-"), (0x335c, 1, "4-"), (0x335d, 1, "5-"), (0x335e, 1, "6-"), (0x335f, 1, "7-"), (0x3360, 1, "8-"), (0x3361, 1, "9-"),
    (0x3362, 1, "10-"), (0x3363, 1, "11-"), (0x3364, 1, "12-"), (0x3365, 1, "13-"), (0x3366, 1, "14-"), (0x3367, 1, "15-"), (0x3368, 1, "16-"),
    (0x3369, 1, "17-"), (0x336a, 1, "18-"), (0x336b, 1, "19-"), (0x336c, 1, "20-"), (0x336d, 1, "21-"), (0x336e, 1, "22-"), (0x336f, 1, "23-"),
    (0x3370, 1, "24-"), (0x3371, 1, "hPa"), (0x3372, 1, "da"), (0x3373, 1, "AU"), (0x3374, 1, "bar"), (0x3375, 1, "oV"), (0x3376, 1, "pc"),
    (0x3377, 1, "dm"), (0x3378, 1, "dm2"), (0x3379, 1, "dm3"), (0x337a, 1, "IU"), (0x3380, 1, "pA"), (0x3381, 1, "nA"), (0x3382, 1, "-A"),
    (0x3383, 1, "mA"), (0x3384, 1, "kA"), (0x3385, 1, "KB"), (0x3386, 1, "MB"), (0x3387, 1, "GB"), (0x3388, 1, "cal"), (0x3389, 1, "kcal"),
    (0x338a, 1, "pF"), (0x338b, 1, "nF"), (0x338c, 1, "-F"), (0x338d, 1, "-g"), (0x338e, 1, "mg"), (0x338f, 1, "kg"), (0x3390, 1, "Hz"),
    (0x3391, 1, "kHz"), (0x3392, 1, "MHz"), (0x3393, 1, "GHz"), (0x3394, 1, "THz"), (0x3395, 1, "-l"), (0x3396, 1, "ml"), (0x3397, 1, "dl"),
    (0x3398, 1, "kl"), (0x3399, 1, "fm"), (0x339a, 1, "nm"), (0x339b, 1, "-m"), (0x339c, 1, "mm"), (0x339d, 1, "cm"), (0x339e, 1, "km"),
    (0x339f, 1, "mm2"), (0x33a0, 1, "cm2"), (0x33a1, 1, "m2"), (0x33a2, 1, "km2"), (0x33a3, 1, "mm3"), (0x33a4, 1, "cm3"), (0x33a5, 1, "m3"),
    (0x33a6, 1, "km3"), (0x33a7, 1, "m-s"), (0x33a8, 1, "m-s2"), (0x33a9, 1, "Pa"), (0x33aa, 1, "kPa"), (0x33ab, 1, "MPa"), (0x33ac, 1, "GPa"),
    (0x33ad, 1, "rad"), (0x33ae, 1, "rad-s"), (0x33af, 1, "rad-s2"), (0x33b0, 1, "ps"), (0x33b1, 1, "ns"), (0x33b2, 1, "-s"), (0x33b3, 1, "ms"),
    (0x33b4, 1, "pV"), (0x33b5, 1, "nV"), (0x33b6, 1, "-V"), (0x33b7, 1, "mV"), (0x33b8, 1, "kV"), (0x33b9, 1, "MV"), (0x33ba, 1, "pW"),
    (0x33bb, 1, "nW"), (0x33bc, 1, "-W"), (0x33bd, 1, "mW"), (0x33be, 1, "kW"), (0x33bf, 1, "MW"), (0x33c0, 1, "k-"), (0x33c1, 1, "M-"),
    (0x33c2, 1, "a-m-"), (0x33c3, 1, "Bq"), (0x33c4, 1, "cc"), (0x33c5, 1, "cd"), (0x33c6, 1, "C-kg"), (0x33c7, 1, "Co-"), (0x33c8, 1, "dB"),
    (0x33c9, 1, "Gy"), (0x33ca, 1, "ha"), (0x33cb, 1, "HP"), (0x33cc, 1, "in"), (0x33cd, 1, "KK"), (0x33ce, 1, "KM"), (0x33cf, 1, "kt"),
    (0x33d0, 1, "lm"), (0x33d1, 1, "ln"), (0x33d2, 1, "log"), (0x33d3, 1, "lx"), (0x33d4, 1, "mb"), (0x33d5, 1, "mil"), (0x33d6, 1, "mol"),
    (0x33d7, 1, "PH"), (0x33d8, 1, "p-m-"), (0x33d9, 1, "PPM"), (0x33da, 1, "PR"), (0x33db, 1, "sr"), (0x33dc, 1, "Sv"), (0x33dd, 1, "Wb"),
    (0x33de, 1, "V-m"), (0x33df, 1, "A-m"), (0x33e0, 1, "1-"), (0x33e1, 1, "2-"), (0x33e2, 1, "3-"), (0x33e3, 1, "4-"), (0x33e4, 1, "5-"),
    (0x33e5, 1, "6-"), (0x33e6, 1, "7-"), (0x33e7, 1, "8-"), (0x33e8, 1, "9-"), (0x33e9, 1, "10-"), (0x33ea, 1, "11-"), (0x33eb, 1, "12-"),
    (0x33ec, 1, "13-"), (0x33ed, 1, "14-"), (0x33ee, 1, "15-"), (0x33ef, 1, "16-"), (0x33f0, 1, "17-"), (0x33f1, 1, "18-"), (0x33f2, 1, "19-"),
    (0x33f3, 1, "20-"), (0x33f4, 1, "21-"), (0x33f5, 1, "22-"), (0x33f6, 1, "23-"), (0x33f7, 1, "24-"), (0x33f8, 1, "25-"), (0x33f9, 1, "26-"),
    (0x33fa, 1, "27-"), (0x33fb, 1, "28-"), (0x33fc, 1, "29-"), (0x33fd, 1, "30-"), (0x33fe, 1, "31-"), (0x33ff, 1, "gal"), (0xa7f1, 1, "S"),
    (0xa7f2, 1, "C"), (0xa7f3, 1, "F"), (0xa7f4, 1, "Q"), (0xfb00, 1, "ff"), (0xfb01, 1, "fi"), (0xfb02, 1, "fl"), (0xfb03, 1, "ffi"),
    (0xfb04, 1, "ffl"), (0xfb05, 2, "st"), (0xff10, 10, "0"), (0xff21, 26, "A"), (0xff41, 26, "a"), (0x107a5, 1, "q"), (0x1ccd6, 26, "A"),
    (0x1ccf0, 10, "0"), (0x1d400, 26, "A"), (0x1d41a, 26, "a"), (0x1d434, 26, "A"), (0x1d44e, 7, "a"), (0x1d456, 18, "i"), (0x1d468, 26, "A"),
    (0x1d482, 26, "a"), (0x1d49c, 1, "A"), (0x1d49e, 2, "C"), (0x1d4a2, 1, "G"), (0x1d4a5, 2, "J"), (0x1d4a9, 4, "N"), (0x1d4ae, 8, "S"),
    (0x1d4b6, 4, "a"), (0x1d4bb, 1, "f"), (0x1d4bd, 7, "h"), (0x1d4c5, 11, "p"), (0x1d4d0, 26, "A"), (0x1d4ea, 26, "a"), (0x1d504, 2, "A"),
    (0x1d507, 4, "D"), (0x1d50d, 8, "J"), (0x1d516, 7, "S"), (0x1d51e, 26, "a"), (0x1d538, 2, "A"), (0x1d53b, 4, "D"), (0x1d540, 5, "I"),
    (0x1d546, 1, "O"), (0x1d54a, 7, "S"), (0x1d552, 26, "a"), (0x1d56c, 26, "A"), (0x1d586, 26, "a"), (0x1d5a0, 26, "A"), (0x1d5ba, 26, "a"),
    (0x1d5d4, 26, "A"), (0x1d5ee, 26, "a"), (0x1d608, 26, "A"), (0x1d622, 26, "a"), (0x1d63c, 26, "A"), (0x1d656, 26, "a"), (0x1d670, 26, "A"),
    (0x1d68a, 26, "a"), (0x1d7ce, 10, "0"), (0x1d7d8, 10, "0"), (0x1d7e2, 10, "0"), (0x1d7ec, 10, "0"), (0x1d7f6, 10, "0"), (0x1f100, 2, "0-"),
    (0x1f102, 1, "1-"), (0x1f103, 1, "2-"), (0x1f104, 1, "3-"), (0x1f105, 1, "4-"), (0x1f106, 1, "5-"), (0x1f107, 1, "6-"), (0x1f108, 1, "7-"),
    (0x1f109, 1, "8-"), (0x1f10a, 1, "9-"), (0x1f110, 1, "-A-"), (0x1f111, 1, "-B-"), (0x1f112, 1, "-C-"), (0x1f113, 1, "-D-"), (0x1f114, 1, "-E-"),
    (0x1f115, 1, "-F-"), (0x1f116, 1, "-G-"), (0x1f117, 1, "-H-"), (0x1f118, 1, "-I-"), (0x1f119, 1, "-J-"), (0x1f11a, 1, "-K-"), (0x1f11b, 1, "-L-"),
    (0x1f11c, 1, "-M-"), (0x1f11d, 1, "-N-"), (0x1f11e, 1, "-O-"), (0x1f11f, 1, "-P-"), (0x1f120, 1, "-Q-"), (0x1f121, 1, "-R-"), (0x1f122, 1, "-S-"),
    (0x1f123, 1, "-T-"), (0x1f124, 1, "-U-"), (0x1f125, 1, "-V-"), (0x1f126, 1, "-W-"), (0x1f127, 1, "-X-"), (0x1f128, 1, "-Y-"), (0x1f129, 1, "-Z-"),
    (0x1f12a, 1, "-S-"), (0x1f12b, 1, "C"), (0x1f12c, 1, "R"), (0x1f12d, 1, "CD"), (0x1f12e, 1, "WZ"), (0x1f130, 26, "A"), (0x1f14a, 1, "HV"),
    (0x1f14b, 1, "MV"), (0x1f14c, 1, "SD"), (0x1f14d, 1, "SS"), (0x1f14e, 1, "PPV"), (0x1f14f, 1, "WC"), (0x1f16a, 1, "MC"), (0x1f16b, 1, "MD"),
    (0x1f16c, 1, "MR"), (0x1f190, 1, "DJ"), (0x1fbf0, 10, "0"),
];
