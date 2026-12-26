//! The chats' summaries held in memory (docs/KESHERD.md, "Step 3: the slices"): each chat's file without its `messages`
//! and `events`, as the app's `Library` keeps it. Built from the files at the first ask and kept by the chat owner's
//! writes ([`Indexed`]). The app writes files itself at times; it then asks with another token, and the files are read
//! again. A summary is the file's own text with two members cut out: a scan, not a parse, so no character changes.

use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use crate::gzip::gunzip;
use crate::store::api::ChatFiles;
use crate::store::chats::{patiently, safe, FileChatStore, MAX_CHAT};

/// One chat's summary: what the list sorts by, and its JSON text.
#[derive(Debug, Clone, PartialEq)]
pub struct Summary {
    id: String,
    updated_at: String,
    text: String,
}

/// The end (past the closing quote) of the string that starts at `from`.
pub(crate) fn string_end(b: &[u8], from: usize) -> Option<usize> {
    let mut at = from + 1;
    while at < b.len() {
        match b[at] {
            b'\\' => at += 2,
            b'"' => return Some(at + 1),
            _ => at += 1,
        }
    }
    None
}

/// The end of the value that starts at `from`: the next `,` or `}` outside every string, object and array.
fn value_end(b: &[u8], from: usize) -> Option<usize> {
    let (mut at, mut depth) = (from, 0usize);
    while at < b.len() {
        match b[at] {
            b'"' => {
                at = string_end(b, at)?;
                continue;
            }
            b'{' | b'[' => depth += 1,
            b',' if depth == 0 => return Some(at),
            b'}' | b']' if depth == 0 => return Some(at),
            b'}' | b']' => depth -= 1,
            _ => {}
        }
        at += 1;
    }
    None
}

/// The top members of an object's text as `JSON.stringify` writes it (no space between members): each name and value
/// as it is written. `None` for anything else.
pub(crate) fn members(text: &str) -> Option<Vec<(&str, &str)>> {
    let b = text.as_bytes();
    if b.first() != Some(&b'{') || b.last() != Some(&b'}') {
        return None;
    }
    let mut all = Vec::new();
    let mut at = 1;
    while at + 1 < b.len() {
        if b[at] != b'"' {
            return None;
        }
        let key_end = string_end(b, at)?;
        if b.get(key_end) != Some(&b':') {
            return None;
        }
        let end = value_end(b, key_end + 1)?;
        all.push((text.get(at + 1..key_end - 1)?, text.get(key_end + 1..end)?));
        match b[end] {
            b',' => at = end + 1,
            b'}' if end + 1 == b.len() => break,
            _ => return None,
        }
    }
    Some(all)
}

/// The summary of a chat's text as `JSON.stringify` writes it; `None` for anything else, and for a chat with no id.
pub fn summary_of(text: &str) -> Option<Summary> {
    let (mut id, mut updated_at, mut kept) = ("", "", String::from("{"));
    for (key, value) in members(text)? {
        let string = value.strip_prefix('"').and_then(|v| v.strip_suffix('"')).unwrap_or_default();
        match key {
            "id" => id = string,
            "updatedAt" => updated_at = string,
            _ => {}
        }
        if key != "messages" && key != "events" {
            if kept.len() > 1 {
                kept.push(',');
            }
            kept.extend(["\"", key, "\":", value]);
        }
    }
    kept.push('}');
    (!id.is_empty()).then(|| Summary { id: id.to_string(), updated_at: updated_at.to_string(), text: kept })
}

impl Summary {
    /// The summary's JSON text.
    pub fn text(&self) -> &str {
        &self.text
    }
}

/// The summary of a chat file's bytes, plain or gzip.
fn summary_of_file(bytes: &[u8]) -> Option<Summary> {
    let unpacked;
    let bytes = if bytes.starts_with(&[0x1f, 0x8b]) {
        unpacked = gunzip(bytes, MAX_CHAT)?;
        &unpacked[..]
    } else {
        bytes
    };
    summary_of(std::str::from_utf8(bytes).ok()?)
}

/// Every chat file of a folder. A file that cannot be read or parsed is left out, as the app leaves it out.
fn read_folder(folder: &Path) -> Option<HashMap<String, Summary>> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(e) => return (e.kind() == ErrorKind::NotFound).then(HashMap::new),
    };
    let mut found = HashMap::new();
    for entry in entries {
        let path = entry.ok()?.path();
        if !path.to_string_lossy().ends_with(".json") {
            continue;
        }
        if let Some(chat) = patiently(|| fs::read(&path)).ok().and_then(|bytes| summary_of_file(&bytes)) {
            found.insert(chat.id.clone(), chat);
        }
    }
    Some(found)
}

#[derive(Debug, Default)]
enum State {
    /// Nobody asked yet.
    #[default]
    Idle,
    /// The files are being read; the writes done meanwhile, by id (`None`: removed).
    Building(HashMap<String, Option<Summary>>),
    /// The chats, for the token they were read for.
    Ready(String, HashMap<String, Summary>),
}

fn put(chats: &mut HashMap<String, Summary>, id: &str, chat: Option<Summary>) {
    match chat {
        Some(chat) => chats.insert(id.to_string(), chat),
        None => chats.remove(id),
    };
}

/// Takes in the chat files nobody told the index about: a `<id>.json` put into the folder by hand or by another
/// program is listed at once. Only new names are read.
fn add_new(chats: &mut HashMap<String, Summary>, folder: &Path) {
    let Ok(entries) = fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_suffix(".json")) else { continue };
        if chats.contains_key(id) || !safe(id) {
            continue;
        }
        let read = fs::read(entry.path()).ok().and_then(|bytes| summary_of_file(&bytes));
        if let Some(chat) = read.filter(|chat| chat.id == id) {
            chats.insert(chat.id.clone(), chat);
        }
    }
}

/// The summaries of one folder's chats.
#[derive(Debug, Default)]
pub struct SummaryIndex {
    state: Mutex<State>,
}

impl SummaryIndex {
    /// A poisoned lock may hold half a change: start over.
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| {
            self.state.clear_poison();
            let mut state = poisoned.into_inner();
            *state = State::Idle;
            state
        })
    }

    /// A chat's file changed (`None`: it is gone). `chat` runs only when somebody holds or reads the summaries.
    pub fn changed(&self, id: &str, chat: impl FnOnce() -> Option<Summary>) {
        if matches!(*self.state(), State::Idle) {
            return;
        }
        let chat = chat();
        match &mut *self.state() {
            State::Idle => {}
            State::Building(since) => {
                since.insert(id.to_string(), chat);
            }
            State::Ready(_, chats) => put(chats, id, chat),
        }
    }

    /// The list as JSON text, newest first, equal times by id. `None` while the files are being read for another caller,
    /// or when the folder cannot be read.
    pub fn list(&self, token: &str, folder: &Path) -> Option<String> {
        {
            let mut state = self.state();
            match &mut *state {
                State::Ready(held, chats) if held == token => {
                    // Under the lock: a removal done meanwhile tells the index after this and takes the chat out.
                    add_new(chats, folder);
                    return Some(json(chats));
                }
                State::Building(_) => return None,
                _ => *state = State::Building(HashMap::new()),
            }
        }
        // Read without the lock, so no write waits. One done meanwhile is in `Building` and goes over what was read.
        let read = read_folder(folder);
        let mut state = self.state();
        let (Some(mut chats), State::Building(since)) = (read, std::mem::take(&mut *state)) else { return None };
        for (id, chat) in since {
            put(&mut chats, &id, chat);
        }
        let list = json(&chats);
        *state = State::Ready(token.to_string(), chats);
        Some(list)
    }
}

fn json(chats: &HashMap<String, Summary>) -> String {
    let mut chats: Vec<&Summary> = chats.values().collect();
    chats.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
    let mut out = String::from("[");
    for (i, chat) in chats.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&chat.text);
    }
    out.push(']');
    out
}

/// The chat files with their summaries kept: each write or removal that succeeded is told to the index.
pub struct Indexed<'a> {
    /// The files.
    pub files: &'a FileChatStore,
    /// Their summaries.
    pub index: &'a SummaryIndex,
}

impl ChatFiles for Indexed<'_> {
    fn write(&self, id: &str, bytes: &[u8]) -> Result<(), String> {
        self.files.write(id, bytes)?;
        self.index.changed(id, || summary_of_file(bytes));
        Ok(())
    }

    fn remove(&self, id: &str) -> Result<bool, String> {
        let removed = self.files.remove(id)?;
        self.index.changed(id, || None);
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHAT: &str = r#"{"id":"c","messages":[{"t":"\ud800 ]},\""}],"title":"}\\","updatedAt":"2","events":[],"run":{"id":"in","n":[1,{}]}}"#;

    #[test]
    fn a_summary_is_the_text_without_messages_and_events() {
        let chat = summary_of(CHAT).unwrap();
        assert_eq!((chat.id.as_str(), chat.updated_at.as_str()), ("c", "2"));
        assert_eq!(chat.text, r#"{"id":"c","title":"}\\","updatedAt":"2","run":{"id":"in","n":[1,{}]}}"#);
        for bad in ["", "{}", "[]", r#"{"title":"x"}"#, r#"{"id": "c"}"#, r#"{"id":"c"}{}"#, r#"{"id":"c","messages":["#, &CHAT[..30]] {
            assert_eq!(summary_of(bad), None, "{bad}");
        }
    }

    #[test]
    fn writes_keep_the_list_and_another_token_reads_again() {
        let data = std::env::temp_dir().join(format!("kesher-summaries-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        let (files, index) = (FileChatStore::new(&data), SummaryIndex::default());
        let folder = data.join("conversations");
        let kept = Indexed { files: &files, index: &index };
        let chat = |id: &str, at: &str| format!(r#"{{"id":"{id}","updatedAt":"{at}","events":[1]}}"#);
        assert_eq!(index.list("one", &folder).unwrap(), "[]");
        for (id, at) in [("b", "1"), ("a-x", "1"), ("a", "1"), ("new", "2")] {
            kept.write(id, chat(id, at).as_bytes()).unwrap();
        }
        let ids = |list: String| list.split("\"id\":\"").skip(1).map(|p| p.split('"').next().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(ids(index.list("one", &folder).unwrap()), ["new", "a", "a-x", "b"]);
        kept.remove("new").unwrap();
        // A file added by hand is listed at once; a change past the owner is seen only once the token changes.
        files.write("outside", chat("outside", "3").as_bytes()).unwrap();
        fs::write(folder.join("copy of b.json"), chat("b", "9")).unwrap();
        assert_eq!(ids(index.list("one", &folder).unwrap()), ["outside", "a", "a-x", "b"]);
        files.write("b", chat("b", "4").as_bytes()).unwrap();
        assert_eq!(ids(index.list("one", &folder).unwrap()), ["outside", "a", "a-x", "b"]);
        fs::remove_file(folder.join("copy of b.json")).unwrap();
        assert_eq!(ids(index.list("two", &folder).unwrap()), ["b", "outside", "a", "a-x"]);
        fs::remove_dir_all(&data).unwrap();
    }
}
