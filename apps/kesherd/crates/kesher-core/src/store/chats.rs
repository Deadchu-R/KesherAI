//! The chat files, `<data>/conversations/<id>.json`, as `Library` of packages/core/src/library.ts lists and writes them:
//! `JSON.stringify`'s text, gzipped above 64 Ki UTF-16 units, written beside the file and renamed over it. Library only
//! (no endpoint). Change both sides together.
//!
//! An `Err` means "leave it to the TypeScript".
//!
//! Where it differs: the gzip bytes are not zlib's (both sides read both), and `list` leaves out a file it cannot read.

use std::collections::HashMap;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::gzip::{gunzip, gzip};
use crate::json::Value;
use crate::store::api::{ChatFiles, ChatRecord, ChatStore};

/// `COMPRESS_ABOVE`.
const COMPRESS_ABOVE: usize = 64 * 1024;
/// The most a chat file may unpack to.
pub(crate) const MAX_CHAT: usize = 256 * 1024 * 1024;

/// The chats of one data folder.
#[derive(Debug, Clone)]
pub struct FileChatStore {
    folder: PathBuf,
}

/// An id that builds no path: `^[\w-]+$`.
pub(crate) fn safe(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `JSON.stringify` writes half a surrogate pair as `\udxxx`; reading it here would turn it into U+FFFD.
fn has_half_pair(text: &str) -> bool {
    let b = text.as_bytes();
    let mut at = 0;
    while at + 3 < b.len() {
        if b[at] != b'\\' {
            at += 1;
        } else if b[at + 1] == b'u' && b[at + 2].eq_ignore_ascii_case(&b'd') && matches!(b[at + 3].to_ascii_lowercase(), b'8'..=b'9' | b'a'..=b'f') {
            return true;
        } else {
            at += 2;
        }
    }
    false
}

/// What the app's `encodeJson` makes of a text.
fn encode(text: String) -> Vec<u8> {
    // Never more UTF-16 units than bytes.
    if text.len() > COMPRESS_ABOVE && text.encode_utf16().count() > COMPRESS_ABOVE {
        gzip(text.as_bytes())
    } else {
        text.into_bytes()
    }
}

/// [`encode`] for the chat owner, which is the only writer: a compressed text is read back before it may replace a file.
pub(crate) fn encode_checked(text: &str) -> Result<Vec<u8>, String> {
    let bytes = encode(text.to_string());
    if bytes.starts_with(&[0x1f, 0x8b]) && gunzip(&bytes, MAX_CHAT).as_deref() != Some(text.as_bytes()) {
        return Err("a chat file: the compressed text does not read back".to_string());
    }
    Ok(bytes)
}

/// Windows: a reader or a virus scanner holding the file makes a call fail for a moment; try again.
pub(crate) fn patiently<T>(mut call: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    let mut tries = 0;
    loop {
        match call() {
            Err(e) if tries < 8 && matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::ResourceBusy) => {
                tries += 1;
                thread::sleep(Duration::from_millis(25 * tries));
            }
            done => return done,
        }
    }
}

/// Writes beside `path` and renames over it, so a reader sees the old file or the new one.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let time = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let mut name = path.as_os_str().to_owned();
    name.push(format!(".{}-{time}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let tmp = PathBuf::from(name);
    let written = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .and_then(|mut file| file.write_all(bytes).and_then(|()| file.sync_all()))
        .and_then(|()| patiently(|| fs::rename(&tmp, path)));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

impl FileChatStore {
    /// The chats under a data folder.
    pub fn new(data: &Path) -> Self {
        FileChatStore { folder: data.join("conversations") }
    }

    fn path(&self, id: &str) -> Result<PathBuf, String> {
        if safe(id) {
            Ok(self.folder.join(format!("{id}.json")))
        } else {
            Err(format!("Invalid id \"{id}\""))
        }
    }

    /// A chat file's text; `None` for no file.
    pub(crate) fn text(&self, id: &str) -> Result<Option<String>, String> {
        Self::unpacked(&self.path(id)?)
    }

    fn unpacked(path: &Path) -> Result<Option<String>, String> {
        let bytes = match patiently(|| fs::read(path)) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("a chat file: {e}")),
        };
        let bytes = if bytes.starts_with(&[0x1f, 0x8b]) { gunzip(&bytes, MAX_CHAT).ok_or("a chat file: damaged gzip")? } else { bytes };
        String::from_utf8(bytes).map(Some).map_err(|_| "a chat file: not UTF-8".to_string())
    }

    fn read(path: &Path) -> Result<Option<ChatRecord>, String> {
        let Some(text) = Self::unpacked(path)? else { return Ok(None) };
        if has_half_pair(&text) {
            return Err("a chat file: half a surrogate pair".to_string());
        }
        Value::parse(&text).map(|v| Some(ChatRecord(v))).ok_or_else(|| "a chat file: not JSON".to_string())
    }
}

/// A chat file as the app's `readJson` reads it, half a surrogate pair as U+FFFD (for sums and counts, where the
/// caller refuses that character in what it answers). `None` for no file or one that cannot be read or parsed.
pub(crate) fn read_loosely(data: &Path, id: &str) -> Option<Value> {
    let path = FileChatStore::new(data).path(id).ok()?;
    let bytes = patiently(|| fs::read(&path)).ok()?;
    let bytes = if bytes.starts_with(&[0x1f, 0x8b]) { gunzip(&bytes, MAX_CHAT)? } else { bytes };
    Value::parse(&String::from_utf8(bytes).ok()?)
}

impl ChatFiles for FileChatStore {
    fn write(&self, id: &str, bytes: &[u8]) -> Result<(), String> {
        let path = self.path(id)?;
        fs::create_dir_all(&self.folder).and_then(|()| write_atomic(&path, bytes)).map_err(|e| format!("a chat file: {e}"))
    }

    fn remove(&self, id: &str) -> Result<bool, String> {
        let path = self.path(id)?;
        match patiently(|| fs::remove_file(&path)) {
            Ok(()) => Ok(true),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
            Err(e) => Err(format!("a chat file: {e}")),
        }
    }
}

impl ChatStore for FileChatStore {
    /// `listConversations` after `load`: every chat without its `messages` and `events`, newest first, equal times by
    /// id. `project` is the list's filter: `Some(None)` keeps the chats whose `projectId` is `null`.
    /// A file that cannot be read leaves the whole list to the TypeScript, so no chat goes missing without a word.
    fn summaries(&self, project: Option<Option<&str>>) -> Result<Vec<Value>, String> {
        let entries = match fs::read_dir(&self.folder) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("the chats: {e}")),
        };
        let mut files: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.to_string_lossy().ends_with(".json")).collect();
        files.sort();
        let mut chats: Vec<(String, Value)> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        for file in files {
            let Some(ChatRecord(Value::Obj(mut members))) = Self::read(&file)? else { continue };
            members.retain(|(key, _)| key != "messages" && key != "events");
            let chat = ChatRecord(Value::Obj(members));
            let (id, updated) = (chat.id().to_string(), chat.updated_at().to_string());
            if id.is_empty() {
                continue;
            }
            // As a `Map`: a later file with the same id takes the earlier one's place.
            match at.get(&id) {
                Some(&i) => chats[i] = (updated, chat.0),
                None => {
                    at.insert(id, chats.len());
                    chats.push((updated, chat.0));
                }
            }
        }
        chats.retain(|(_, chat)| match project {
            None => true,
            Some(None) => chat.get("projectId") == Some(&Value::Null),
            Some(Some(id)) => chat.get("projectId").and_then(Value::as_str) == Some(id),
        });
        let id = |chat: &Value| chat.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        chats.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| id(&a.1).cmp(&id(&b.1))));
        Ok(chats.into_iter().map(|(_, chat)| chat).collect())
    }

    fn list(&self) -> Result<Vec<ChatRecord>, String> {
        let entries = match fs::read_dir(&self.folder) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("the chats: {e}")),
        };
        let mut chats: Vec<ChatRecord> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "json"))
            .filter_map(|p| Self::read(&p).ok().flatten())
            .collect();
        chats.sort_by(|a, b| b.updated_at().cmp(a.updated_at()).then_with(|| a.id().cmp(b.id())));
        Ok(chats)
    }

    fn get(&self, id: &str) -> Result<Option<ChatRecord>, String> {
        Self::read(&self.path(id)?)
    }

    fn save(&mut self, chat: ChatRecord) -> Result<(), String> {
        let path = self.path(chat.id())?;
        fs::create_dir_all(&self.folder).and_then(|()| write_atomic(&path, &encode(chat.0.write()))).map_err(|e| format!("a chat file: {e}"))
    }

    fn delete(&mut self, id: &str) -> Result<bool, String> {
        let path = self.path(id)?;
        match patiently(|| fs::remove_file(&path)) {
            Ok(()) => Ok(true),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
            Err(e) => Err(format!("a chat file: {e}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_half_pairs() {
        assert!(safe("c-1_A") && !safe("") && !safe("../x") && !safe("a.b") && !safe("א"));
        assert!(has_half_pair(r#""a\ud800b""#) && has_half_pair(r#""\\\udfff""#));
        assert!(!has_half_pair(r#""\\ud800 \u001f \n""#));
    }
}
