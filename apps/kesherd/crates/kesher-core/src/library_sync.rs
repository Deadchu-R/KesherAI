//! Folder sync for the library. Callers supply the local and sync roots.

use std::cmp::Ordering;
use std::collections::HashSet;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Component, Path, PathBuf};

use kesher_base::json::Value;

use crate::gzip::gunzip;
use crate::store::chats::{encode_checked, patiently, safe, write_atomic, MAX_CHAT};

/// The folder created inside the configured sync folder.
pub const SYNC_SUBFOLDER: &str = "KesherAI";

/// Resolves the optional sync folder to the library's subfolder.
pub fn sync_root(folder: Option<&Path>) -> Option<PathBuf> {
    folder.filter(|path| !path.as_os_str().is_empty()).map(|path| path.join(SYNC_SUBFOLDER))
}

/// A library directory that participates in sync.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Projects,
    Conversations,
}

impl Kind {
    fn folder(self) -> &'static str {
        match self {
            Self::Projects => "projects",
            Self::Conversations => "conversations",
        }
    }
}

/// The outcome of asking the chat owner to apply a synced chat with its existing timestamp.
pub enum OwnerSave {
    Local,
    Confirmed,
    Unconfirmed,
}

/// The two ownership checks and the one write an import can delegate.
pub trait ChatOwner {
    fn elsewhere(&self, id: &str) -> bool;
    fn holds(&self) -> bool;
    fn save_remote(&mut self, id: &str, chat: &Value) -> io::Result<OwnerSave>;
}

/// Syncs one library. Use one instance per library to serialize copies, deletes and imports.
pub struct LibrarySync {
    local: PathBuf,
    folder: Option<PathBuf>,
    replayed: bool,
    doomed: HashSet<String>,
    unsaved: HashSet<String>,
}

impl LibrarySync {
    /// `folder` is the user-selected directory that contains the `KesherAI` subfolder.
    /// Keep these directories in place while an operation is running.
    pub fn new(local: &Path, folder: Option<&Path>) -> Self {
        Self {
            local: local.to_path_buf(),
            folder: folder.filter(|path| !path.as_os_str().is_empty()).map(Path::to_path_buf),
            replayed: false,
            doomed: HashSet::new(),
            unsaved: HashSet::new(),
        }
    }

    /// Copies a successful local save's encoded body to sync. A copy failure leaves the local save in place.
    pub fn copy_save(&mut self, kind: Kind, id: &str, bytes: &[u8]) -> io::Result<()> {
        let name = item_name(id)?;
        if let Some(dir) = self.sync_dir(kind, true)? {
            write_atomic(&file(&dir, &name)?, bytes)?;
        }
        Ok(())
    }

    /// Removes the sync copy after a confirmed delete, tolerating an absent file.
    pub fn delete_copy(&mut self, kind: Kind, id: &str) -> io::Result<()> {
        let name = item_name(id)?;
        if let Some(dir) = self.sync_dir(kind, false)? {
            remove(&file(&dir, &name)?)?;
        }
        Ok(())
    }

    /// Replays side files once, then imports projects and conversations from the sync folder.
    pub fn import_from_sync(&mut self, owner: &mut dyn ChatOwner) -> io::Result<usize> {
        if !self.replayed {
            self.replay_unsaved();
            self.replayed = true;
        }
        if self.folder.is_none() {
            return Ok(0);
        }
        let mut count = 0;
        for kind in [Kind::Projects, Kind::Conversations] {
            self.local_dir(kind.folder(), true)?;
            let Ok(Some(remote)) = self.sync_dir(kind, false) else { continue };
            for name in names(&remote) {
                if !name.ends_with(".json") || self.gone(kind, &name) {
                    continue;
                }
                let local = self.local_dir(kind.folder(), false)?;
                let Ok(Some(remote)) = self.sync_dir(kind, false) else { break };
                let Some((_, value)) = read(&remote, &name) else { continue };
                let Some(id) = value.get("id").filter(|id| valid_remote_id(id)) else { continue };
                if self.local_at_least_as_new(kind, &local, &name, &value) {
                    continue;
                }
                count += usize::from(self.import_one(kind, &name, id, owner)?);
            }
        }
        Ok(count)
    }

    fn import_one(
        &mut self, kind: Kind, name: &str, id: &Value, owner: &mut dyn ChatOwner,
    ) -> io::Result<bool> {
        let chat = kind == Kind::Conversations;
        if self.gone(kind, name) || chat && id.as_str().is_some_and(|id| owner.elsewhere(id)) {
            return Ok(false);
        }
        let owner_holds = chat && owner.holds();
        // Both sides can change after directory enumeration or a check with the owner.
        let local = self.local_dir(kind.folder(), false)?;
        let Ok(Some(remote)) = self.sync_dir(kind, false) else { return Ok(false) };
        let Some((bytes, value)) = read(&remote, name) else { return Ok(false) };
        if !same_id(id, value.get("id")) || self.local_at_least_as_new(kind, &local, name, &value) {
            return Ok(false);
        }
        // A conflict copy keeps the file's name, even if the owner holds the canonical chat.
        if owner_holds {
            let scalar;
            let id = if let Some(text) = id.as_str() {
                text
            } else {
                // A truthy number or boolean becomes text in TypeScript's filename interpolation.
                scalar = id.as_f64().map_or_else(|| id.write(), |n| match n {
                    f64::INFINITY => "Infinity".into(),
                    f64::NEG_INFINITY => "-Infinity".into(),
                    _ => Value::number(n).write(),
                });
                &scalar
            };
            if name.strip_suffix(".json") == Some(id) {
                item_name(id)?;
                match owner.save_remote(id, &value)? {
                    OwnerSave::Unconfirmed => {
                        eprintln!("[library] {}", crate::store::library::NOT_SAVED);
                        return Ok(false);
                    }
                    OwnerSave::Local => {
                        let local = self.local_dir(kind.folder(), true)?;
                        if self.local_at_least_as_new(kind, &local, name, &value) {
                            return Ok(false);
                        }
                        let encoded = encode_checked(&value.write()).map_err(io::Error::other)?;
                        write_atomic(&file(&local, name)?, &encoded)?;
                    }
                    OwnerSave::Confirmed => {}
                }
                if self.unsaved.contains(id) {
                    remove(&file(&self.local_dir("unsaved", false)?, name)?)?;
                    self.unsaved.remove(id);
                }
                return Ok(true);
            }
        }
        write_atomic(&file(&local, name)?, &bytes)?;
        Ok(true)
    }

    fn gone(&self, kind: Kind, name: &str) -> bool {
        kind == Kind::Conversations && name.strip_suffix(".json").is_some_and(|id| self.doomed.contains(id))
    }

    fn local_at_least_as_new(&self, kind: Kind, local: &Path, name: &str, remote: &Value) -> bool {
        let at_least_as_new = |(_, value): (Vec<u8>, Value)| {
            matches!(stamp_cmp(value.get("updatedAt"), remote.get("updatedAt")), Some(Ordering::Greater | Ordering::Equal))
        };
        if read(local, name).is_some_and(at_least_as_new) {
            return true;
        }
        kind == Kind::Conversations
            && name.strip_suffix(".json").is_some_and(|id| self.unsaved.contains(id))
            && self.local_dir("unsaved", false).ok().and_then(|dir| read(&dir, name)).is_some_and(at_least_as_new)
    }

    fn local_dir(&self, kind: &str, create: bool) -> io::Result<PathBuf> {
        if create {
            fs::create_dir_all(&self.local)?;
        }
        check_directory(&self.local)?;
        directory(&self.local, kind, create)
    }

    fn sync_dir(&self, kind: Kind, create: bool) -> io::Result<Option<PathBuf>> {
        let Some(folder) = self.folder.as_deref() else { return Ok(None) };
        if create {
            fs::create_dir_all(folder)?;
        }
        check_directory(folder)?;
        let root = directory(folder, SYNC_SUBFOLDER, create)?;
        directory(&root, kind.folder(), create).map(Some)
    }

    fn replay_unsaved(&mut self) {
        let Ok(side) = self.local_dir("unsaved", false) else { return };
        for name in names(&side) {
            let Some((id, suffix)) = name.split_once('.').filter(|(id, suffix)| safe(id) && matches!(*suffix, "deleted" | "json")) else { continue };
            if let Err(error) = self.restore(&side, &name, id, suffix) {
                eprintln!("[library] could not restore an unsaved chat: {error}");
            }
        }
    }

    fn restore(&mut self, side: &Path, name: &str, id: &str, suffix: &str) -> io::Result<()> {
        let marker = file(side, name)?;
        let canonical = item_name(id)?;
        let kind = Kind::Conversations;
        if suffix == "deleted" {
            self.doomed.insert(id.to_string());
            remove(&file(&self.local_dir(kind.folder(), false)?, &canonical)?)?;
            let _ = self.delete_copy(kind, id);
            remove(&marker)?;
            self.doomed.remove(id);
            return Ok(());
        }

        let Some((_, kept)) = read(side, name).filter(|(_, value)| value.get("id").and_then(Value::as_str) == Some(id)) else {
            return fs::rename(marker, file(side, &format!("{id}.unreadable.json"))?);
        };
        self.unsaved.insert(id.to_string());
        let local = self.local_dir(kind.folder(), true)?;
        let there = read(&local, &canonical);
        let remote = self.sync_dir(kind, false).ok().flatten().and_then(|dir| read(&dir, &canonical));
        let kept_at = kept.get("updatedAt");
        let there_at = there.as_ref().and_then(|(_, value)| value.get("updatedAt"));
        let empty = Value::text("");
        let remote_wins = remote.as_ref().is_some_and(|(_, value)| {
            let remote_at = value.get("updatedAt");
            stamp_cmp(remote_at, kept_at) == Some(Ordering::Greater)
                && stamp_cmp(remote_at, there_at.filter(|value| **value != Value::Null).or(Some(&empty))) == Some(Ordering::Greater)
        });
        if remote_wins || stamp_cmp(there_at, kept_at) == Some(Ordering::Greater) {
            fs::rename(marker, file(side, &format!("{id}.replaced.json"))?)?;
        } else {
            let bytes = encode_checked(&kept.write()).map_err(io::Error::other)?;
            write_atomic(&file(&local, &canonical)?, &bytes)?;
            if let Err(error) = self.copy_save(kind, id, &bytes) {
                eprintln!("[library] could not write to the sync folder: {error}");
            }
            remove(&marker)?;
        }
        self.unsaved.remove(id);
        Ok(())
    }
}

fn item_name(id: &str) -> io::Result<String> {
    if safe(id) {
        Ok(format!("{id}.json"))
    } else {
        Err(io::Error::new(ErrorKind::InvalidInput, format!("Invalid id \"{id}\"")))
    }
}

fn bare_name(name: &str) -> bool {
    !name.contains(['/', '\\', ':', '\0'])
        && matches!(Path::new(name).components().next(), Some(Component::Normal(_)))
}

fn valid_remote_id(id: &Value) -> bool {
    match id {
        Value::Str(id) => bare_name(id),
        Value::Num(_) => id.as_f64().is_some_and(|n| n != 0.0),
        Value::Bool(value) => *value,
        _ => false,
    }
}

fn same_id(id: &Value, other: Option<&Value>) -> bool {
    match (id, other) {
        (Value::Num(_), Some(other @ Value::Num(_))) => id.as_f64() == other.as_f64(),
        (_, Some(other)) => id == other,
        _ => false,
    }
}

fn primitive(value: &Value) -> Value {
    match value {
        Value::Obj(_) => Value::text("[object Object]"),
        Value::Arr(items) => Value::text(items.iter().map(|item| match primitive(item) {
            Value::Null => String::new(),
            Value::Str(text) => text,
            other => other.write(),
        }).collect::<Vec<_>>().join(",")),
        other => other.clone(),
    }
}

// JavaScript compares two strings by UTF-16 code units, otherwise it compares their numeric values.
fn stamp_cmp(a: Option<&Value>, b: Option<&Value>) -> Option<Ordering> {
    let (a, b) = (primitive(a?), primitive(b?));
    if let (Value::Str(a), Value::Str(b)) = (&a, &b) {
        return Some(a.encode_utf16().cmp(b.encode_utf16()));
    }
    let number = |value: &Value| match value {
        Value::Null | Value::Bool(false) => 0.0,
        Value::Bool(true) => 1.0,
        Value::Str(text) => string_number(text),
        _ => value.as_f64().unwrap_or(f64::NAN),
    };
    number(&a).partial_cmp(&number(&b))
}

fn string_number(text: &str) -> f64 {
    let text = kesher_base::js::trim(text);
    if text.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(digits) = text.strip_prefix(prefix).filter(|digits| !digits.is_empty()) {
            return digits.chars().fold(0.0, |value, digit| {
                value * f64::from(radix) + digit.to_digit(radix).map_or(f64::NAN, f64::from)
            });
        }
    }
    match text {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'e' | b'E' | b'+' | b'-' | b'.')) => {
            text.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().into_string().ok()).collect();
    names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    names
}

fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Includes directory junctions, which also redirect paths outside the roots.
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

fn directory(parent: &Path, child: &str, create: bool) -> io::Result<PathBuf> {
    let path = parent.join(child);
    if create {
        match fs::create_dir(&path) {
            Ok(()) => return Ok(path),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    check_directory(&path)?;
    Ok(path)
}

fn check_directory(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if is_link(&meta) || !meta.is_dir() => Err(io::Error::new(ErrorKind::InvalidInput, "not a library directory")),
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

fn file(dir: &Path, name: &str) -> io::Result<PathBuf> {
    if !bare_name(name) {
        return Err(io::Error::new(ErrorKind::InvalidInput, "invalid library file name"));
    }
    let path = dir.join(name);
    match fs::symlink_metadata(&path) {
        Ok(meta) if is_link(&meta) || !meta.is_file() => Err(io::Error::new(ErrorKind::InvalidInput, "not a library file")),
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
        _ => Ok(path),
    }
}

fn read(dir: &Path, name: &str) -> Option<(Vec<u8>, Value)> {
    let path = file(dir, name).ok()?;
    let bytes = patiently(|| fs::read(&path)).ok()?;
    let decoded;
    let body = if bytes.starts_with(&[0x1f, 0x8b]) {
        decoded = gunzip(&bytes, MAX_CHAT)?;
        &decoded
    } else {
        &bytes
    };
    let value = Value::parse(&String::from_utf8_lossy(body))?;
    Some((bytes, value))
}

fn remove(path: &Path) -> io::Result<()> {
    match patiently(|| fs::remove_file(path)) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}
