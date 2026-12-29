//! The saved projects and chats (packages/core/src/library.ts): one JSON file each, listed from memory, with the
//! marks of [`super::unsaved`]. Change both sides together.
//!
//! Nothing calls it yet: the app is the one writer of its library (the cloud sync port, `crate::sync`, reads and writes
//! through it). Not here: the sync folder (its copies, imports and the delete of a copy), chats held by another owner,
//! and the listeners; a switch needs them first.
#![allow(dead_code)]

use std::fs;
use std::path::{Path, PathBuf};

use super::unsaved::{remove_file, Unsaved};
use crate::json::Value;
use crate::store::chats::{encode_checked, read_json, safe, write_atomic};

/// `ChatSaveError`'s words.
pub(crate) const NOT_SAVED: &str = "kesherd did not save the chat. If this goes on, turn kesherd off in Settings.";

/// What the chats' owner did with a write or a delete.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Answer {
    /// The library writes the file itself.
    Local,
    /// The owner wrote it, with this `updatedAt` for a save (empty: none).
    Confirmed(String),
    /// Nobody knows whether it was done.
    Unconfirmed,
}

/// The chats' owner as the library needs it (`ChatOwnerClient`).
pub(crate) trait Owner {
    /// Whether another process writes the chat files now.
    fn holds(&self) -> bool;
    fn save(&mut self, id: &str, text: &str) -> Answer;
    fn remove(&mut self, id: &str) -> Answer;
}

/// No owner: the library writes every file.
pub(crate) struct Alone;

impl Owner for Alone {
    fn holds(&self) -> bool {
        false
    }
    fn save(&mut self, _: &str, _: &str) -> Answer {
        Answer::Local
    }
    fn remove(&mut self, _: &str) -> Answer {
        Answer::Local
    }
}

fn text<'a>(item: &'a Value, key: &str) -> &'a str {
    item.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// `{ ...item, key: value }`: a member keeps its place.
pub(crate) fn with(item: &Value, key: &str, value: Value) -> Value {
    let mut members = match item {
        Value::Obj(m) => m.clone(),
        _ => Vec::new(),
    };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(member) => member.1 = value,
        None => members.push((key.to_string(), value)),
    }
    Value::Obj(members)
}

/// A chat without its `messages` and `events`.
fn summarize(chat: &Value) -> Value {
    match chat {
        Value::Obj(m) => Value::Obj(m.iter().filter(|(k, _)| k != "messages" && k != "events").cloned().collect()),
        other => other.clone(),
    }
}

/// As a `Map` by id: the same id keeps its place.
fn put(items: &mut Vec<Value>, item: Value) {
    match items.iter_mut().find(|i| text(i, "id") == text(&item, "id")) {
        Some(held) => *held = item,
        None => items.push(item),
    }
}

/// The names of a folder's `.json` files, in order.
fn json_files(folder: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(folder) else { return Vec::new() };
    let mut names: Vec<String> = entries.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| n.ends_with(".json")).collect();
    names.sort();
    names
}

pub(crate) struct Library<O: Owner> {
    dir: PathBuf,
    owner: O,
    projects: Vec<Value>,
    chats: Vec<Value>,
    unsaved: Unsaved,
}

impl<O: Owner> Library<O> {
    /// `load`: what an earlier run left unsaved first, then every file.
    pub(crate) fn open(dir: &Path, owner: O) -> Result<Self, String> {
        let mut unsaved = Unsaved::new(dir);
        unsaved.replay(&dir.join("conversations"));
        let mut library = Library { dir: dir.to_path_buf(), owner, projects: Vec::new(), chats: Vec::new(), unsaved };
        for kind in ["projects", "conversations"] {
            let folder = dir.join(kind);
            fs::create_dir_all(&folder).map_err(|e| format!("the library: {e}"))?;
            for name in json_files(&folder) {
                let id = name.trim_end_matches(".json");
                let chat = kind == "conversations";
                if chat && library.unsaved.doomed(id) {
                    continue;
                }
                let path = library.unsaved.newest(id).filter(|_| chat).unwrap_or_else(|| folder.join(&name));
                // An id that could build no path is never taken.
                let Some(item) = read_json(&path).filter(|i| safe(text(i, "id"))) else { continue };
                if chat {
                    put(&mut library.chats, summarize(&item));
                } else {
                    put(&mut library.projects, item);
                }
            }
        }
        Ok(library)
    }

    pub(crate) fn owner(&mut self) -> &mut O {
        &mut self.owner
    }

    fn path(&self, kind: &str, id: &str) -> Result<PathBuf, String> {
        safe(id).then(|| self.dir.join(kind).join(format!("{id}.json"))).ok_or_else(|| format!("Invalid id \"{id}\""))
    }

    fn write(&self, kind: &str, id: &str, item: &Value) -> Result<(), String> {
        let path = self.path(kind, id)?;
        let bytes = encode_checked(&item.write())?;
        fs::create_dir_all(self.dir.join(kind)).and_then(|()| write_atomic(&path, &bytes)).map_err(|e| format!("a library file: {e}"))
    }

    /// The chats' summaries, newest first, equal times by id.
    pub(crate) fn chats(&self) -> Vec<Value> {
        let mut chats = self.chats.clone();
        chats.sort_by(|a, b| text(b, "updatedAt").cmp(text(a, "updatedAt")).then_with(|| text(a, "id").cmp(text(b, "id"))));
        chats
    }

    pub(crate) fn summary(&self, id: &str) -> Option<&Value> {
        self.chats.iter().find(|c| text(c, "id") == id)
    }

    /// A whole chat, from where its newest content is.
    pub(crate) fn chat(&self, id: &str) -> Option<Value> {
        self.summary(id)?;
        let path = self.unsaved.newest(id).map_or_else(|| self.path("conversations", id).ok(), Some)?;
        crate::store::chats::FileChatStore::read(&path).ok().flatten().map(|c| c.0)
    }

    pub(crate) fn has_unsaved(&self, id: &str) -> bool {
        self.unsaved.has(id)
    }

    /// `saveConversation`; the saved chat.
    pub(crate) fn save_chat(&mut self, chat: &Value, now: &str) -> Result<Value, String> {
        let id = text(chat, "id").to_string();
        self.path("conversations", &id)?;
        let mut saved = with(chat, "updatedAt", Value::text(now));
        put(&mut self.chats, summarize(&saved));
        match self.owner.save(&id, &saved.write()) {
            Answer::Local => self.write("conversations", &id, &saved)?,
            Answer::Confirmed(at) => {
                if !at.is_empty() {
                    saved = with(&saved, "updatedAt", Value::Str(at));
                    put(&mut self.chats, summarize(&saved));
                }
            }
            Answer::Unconfirmed => {
                self.unsaved.keep(&id, &saved)?;
                return Err(NOT_SAVED.to_string());
            }
        }
        self.unsaved.settled(&id)?;
        self.unsaved.spare(&id)?;
        Ok(saved)
    }

    /// `keep`: puts a chat aside while closing; nothing to do while the library is the writer.
    pub(crate) fn keep(&mut self, chat: &Value, now: &str) -> Result<(), String> {
        if self.owner.holds() {
            self.keep_aside(chat, now)?;
        }
        Ok(())
    }

    /// `keepAside`.
    pub(crate) fn keep_aside(&mut self, chat: &Value, now: &str) -> Result<(), String> {
        self.unsaved.keep(text(chat, "id"), &with(chat, "updatedAt", Value::text(now)))
    }

    /// `deleteConversation`. The id is checked before anything is removed.
    pub(crate) fn delete_chat(&mut self, id: &str) -> Result<(), String> {
        let path = self.path("conversations", id)?;
        self.chats.retain(|c| text(c, "id") != id);
        // The deleted chat's side file must not bring it back.
        self.unsaved.settled(id)?;
        match self.owner.remove(id) {
            Answer::Local => remove_file(&path)?,
            Answer::Confirmed(_) => {}
            Answer::Unconfirmed => {
                self.unsaved.mark_deleted(id)?;
                return Err(NOT_SAVED.to_string());
            }
        }
        self.unsaved.spare(id)
    }

    /// Another writer wrote or removed an item's file: the list in memory follows it.
    pub(crate) fn reread(&mut self, kind: &str, id: &str) -> Result<(), String> {
        let chat = kind == "conversations";
        let file = self.path(kind, id)?;
        let path = self.unsaved.newest(id).filter(|_| chat).unwrap_or(file);
        let item = read_json(&path).filter(|i| text(i, "id") == id);
        let items = if chat { &mut self.chats } else { &mut self.projects };
        match item {
            Some(item) => put(items, if chat { summarize(&item) } else { item }),
            None => items.retain(|i| text(i, "id") != id),
        }
        Ok(())
    }

    /// The projects, in no particular order: the route sorts them by name.
    pub(crate) fn projects(&self) -> &[Value] {
        &self.projects
    }

    pub(crate) fn project(&self, id: &str) -> Option<&Value> {
        self.projects.iter().find(|p| text(p, "id") == id)
    }

    /// The chats' summaries in the order they came in (`items()` walks them so).
    pub(crate) fn summaries(&self) -> &[Value] {
        &self.chats
    }

    /// `applyRemote`: an item from another computer, kept with its own `updatedAt`. Whether it was stored: not an item
    /// without an id, and not a chat whose delete is still unconfirmed.
    pub(crate) fn apply_remote(&mut self, kind: &str, value: &Value) -> Result<bool, String> {
        let id = text(value, "id").to_string();
        let chat = kind == "conversations";
        if id.is_empty() || chat && self.unsaved.doomed(&id) {
            return Ok(false);
        }
        self.path(kind, &id)?;
        if !chat {
            self.write(kind, &id, value)?;
            put(&mut self.projects, value.clone());
            return Ok(true);
        }
        match self.owner.save(&id, &value.write()) {
            Answer::Local => self.write(kind, &id, value)?,
            Answer::Confirmed(_) => {}
            Answer::Unconfirmed => {
                self.unsaved.keep(&id, value)?;
                return Err(NOT_SAVED.to_string());
            }
        }
        put(&mut self.chats, summarize(value));
        self.unsaved.settled(&id)?;
        self.unsaved.spare(&id)?;
        Ok(true)
    }

    /// `saveProject`.
    pub(crate) fn save_project(&mut self, project: &Value, now: &str) -> Result<Value, String> {
        let saved = with(project, "updatedAt", Value::text(now));
        self.write("projects", text(&saved, "id"), &saved)?;
        put(&mut self.projects, saved.clone());
        Ok(saved)
    }

    /// `deleteProject`: its chats stay, moved out of it. One chat that is not confirmed does not stop the others.
    pub(crate) fn delete_project(&mut self, id: &str, now: &str) -> Result<(), String> {
        let path = self.path("projects", id)?;
        self.projects.retain(|p| text(p, "id") != id);
        remove_file(&path)?;
        let of_it: Vec<String> = self.chats.iter().filter(|c| text(c, "projectId") == id).map(|c| text(c, "id").to_string()).collect();
        for chat in of_it {
            if let Some(chat) = self.chat(&chat) {
                match self.save_chat(&with(&chat, "projectId", Value::Null), now) {
                    Err(why) if why != NOT_SAVED => return Err(why),
                    _ => {}
                }
            }
        }
        Ok(())
    }
}
