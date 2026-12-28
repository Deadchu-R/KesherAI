//! The chat changes the chats' owner has not confirmed (library.ts, `unsaved/`): `<id>.json`, or `<id>.deleted`. The
//! next start puts them in place, so neither a change nor a delete is lost when the app closes first.

use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::json::Value;
use crate::store::chats::{encode_checked, patiently, read_json, safe, write_atomic};

/// The side files of one library folder.
pub(crate) struct Unsaved {
    folder: PathBuf,
    /// The chats whose newest content is in the side file.
    kept: HashSet<String>,
    /// The chats whose delete is not confirmed.
    doomed: HashSet<String>,
}

/// Removes a file; one that is not there is no error.
pub(crate) fn remove_file(path: &Path) -> Result<(), String> {
    match patiently(|| fs::remove_file(path)) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(format!("a library file: {e}")),
        _ => Ok(()),
    }
}

fn updated_at(chat: &Value) -> &str {
    chat.get("updatedAt").and_then(Value::as_str).unwrap_or_default()
}

impl Unsaved {
    pub(crate) fn new(library: &Path) -> Self {
        Unsaved { folder: library.join("unsaved"), kept: HashSet::new(), doomed: HashSet::new() }
    }

    /// `^[\w-]+$` first: an id builds no path.
    fn path(&self, id: &str, end: &str) -> Result<PathBuf, String> {
        safe(id).then(|| self.folder.join(format!("{id}.{end}"))).ok_or_else(|| format!("Invalid id \"{id}\""))
    }

    pub(crate) fn has(&self, id: &str) -> bool {
        self.kept.contains(id)
    }

    pub(crate) fn doomed(&self, id: &str) -> bool {
        self.doomed.contains(id)
    }

    /// The side file that holds a chat's newest content, if one does.
    pub(crate) fn newest(&self, id: &str) -> Option<PathBuf> {
        self.has(id).then(|| self.path(id, "json").ok()).flatten()
    }

    /// Keeps a chat's change on disk for the next start.
    pub(crate) fn keep(&mut self, id: &str, chat: &Value) -> Result<(), String> {
        let path = self.path(id, "json")?;
        let bytes = encode_checked(&chat.write())?;
        fs::create_dir_all(&self.folder).and_then(|()| write_atomic(&path, &bytes)).map_err(|e| format!("an unsaved chat: {e}"))?;
        self.kept.insert(id.to_string());
        self.spare(id)
    }

    /// Drops a chat's side file once a change at least as new is in its place.
    pub(crate) fn settled(&mut self, id: &str) -> Result<(), String> {
        if self.kept.contains(id) {
            remove_file(&self.path(id, "json")?)?;
            self.kept.remove(id);
        }
        Ok(())
    }

    /// A change newer than a chat's unconfirmed delete takes its place.
    pub(crate) fn spare(&mut self, id: &str) -> Result<(), String> {
        if self.doomed.remove(id) {
            remove_file(&self.path(id, "deleted")?)?;
        }
        Ok(())
    }

    /// Marks a delete its owner did not confirm.
    pub(crate) fn mark_deleted(&mut self, id: &str) -> Result<(), String> {
        let path = self.path(id, "deleted")?;
        self.doomed.insert(id.to_string());
        fs::create_dir_all(&self.folder).and_then(|()| fs::write(path, b"")).map_err(|e| format!("a delete mark: {e}"))
    }

    /// Puts what an earlier run left into `chats` (the library's `conversations/`), before anything else writes. One
    /// that fails stays for the next start.
    pub(crate) fn replay(&mut self, chats: &Path) {
        let Ok(entries) = fs::read_dir(&self.folder) else { return };
        let mut names: Vec<String> = entries.flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
        names.sort();
        for name in names {
            let Some((id, end)) = name.split_once('.').filter(|(id, end)| safe(id) && matches!(*end, "json" | "deleted")) else { continue };
            if let Err(why) = self.restore(chats, id, end) {
                eprintln!("[library] could not restore an unsaved chat: {why}");
            }
        }
    }

    fn restore(&mut self, chats: &Path, id: &str, end: &str) -> Result<(), String> {
        let side = self.path(id, end)?;
        let path = chats.join(format!("{id}.json"));
        if end == "deleted" {
            self.doomed.insert(id.to_string());
            remove_file(&path)?;
            remove_file(&side)?;
            self.doomed.remove(id);
            return Ok(());
        }
        let kept = read_json(&side).filter(|c| c.get("id").and_then(Value::as_str) == Some(id));
        let Some(kept) = kept else {
            // Set aside, so a later start cannot put it over a newer chat.
            return fs::rename(&side, self.path(id, "unreadable.json")?).map_err(|e| format!("an unsaved chat: {e}"));
        };
        // Read from here until it is in place; a later save or delete of the chat drops it.
        self.kept.insert(id.to_string());
        fs::create_dir_all(chats).map_err(|e| format!("a chat file: {e}"))?;
        // A file that looks newer (a late write) is kept beside it, not lost.
        if read_json(&path).is_some_and(|there| updated_at(&there) > updated_at(&kept)) {
            fs::copy(&path, self.path(id, "replaced.json")?).map_err(|e| format!("a chat file: {e}"))?;
        }
        // The side file's own bytes: no character changes on the way.
        let bytes = patiently(|| fs::read(&side)).map_err(|e| format!("an unsaved chat: {e}"))?;
        write_atomic(&path, &bytes).map_err(|e| format!("a chat file: {e}"))?;
        remove_file(&side)?;
        self.kept.remove(id);
        Ok(())
    }
}
