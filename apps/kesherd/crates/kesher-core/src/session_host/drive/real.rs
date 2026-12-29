//! The hosts that need only this computer's files: the two run lists (conversations.ts `workingFile`,
//! `interruptedFile`) and a code chat's folder checkpoints.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use crate::folder_checkpoints::FolderStore;
use crate::store::chats::write_atomic;

use super::ports::{Checkpoints, RunLists};

/// `working.json` and `interrupted.json` in a data folder. A list that cannot be written is passed over, as in the app.
pub struct FileLists(PathBuf);

impl FileLists {
    /// The lists beside the chats of `data`.
    pub fn new(data: &Path) -> FileLists {
        FileLists(data.to_path_buf())
    }
}

impl RunLists for FileLists {
    fn read(&self, name: &str) -> Option<String> {
        std::fs::read_to_string(self.0.join(format!("{name}.json"))).ok()
    }
    fn write(&self, name: &str, text: &str) {
        let _ = write_atomic(&self.0.join(format!("{name}.json")), text.as_bytes());
    }
}

/// Checkpoints kept by [`FolderStore`], one at a time. A folder that cannot be saved gives no checkpoint and the turn
/// goes on.
pub struct FolderCheckpoints(Mutex<FolderStore>);

impl FolderCheckpoints {
    /// The store in `dir`, with its own limits (among them the free space it asks for).
    pub fn new(dir: PathBuf) -> FolderCheckpoints {
        FolderCheckpoints::of(FolderStore::new(dir))
    }

    /// A store already set up.
    pub fn of(store: FolderStore) -> FolderCheckpoints {
        FolderCheckpoints(Mutex::new(store))
    }
}

impl Checkpoints for FolderCheckpoints {
    fn snapshot(&self, key: &str, folder: &str, label: &str) -> Option<(String, u64)> {
        let store = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let saved = store.snapshot(key, Path::new(folder), label, false).ok().flatten()?;
        Some((saved.id, saved.files as u64))
    }
}
