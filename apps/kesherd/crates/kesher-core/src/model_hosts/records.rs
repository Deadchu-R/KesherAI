//! Where a hosted run records the files it changed: the app's `<data>/undo/<chat>/<run>.json`, as `fileUndoStore`
//! (packages/core/src/undo-store.ts) writes them, so the app's "Undo all" reads them. **A library only.**

use std::fs;
use std::path::{Path, PathBuf};

use crate::agent::api::{RunFiles, UndoStore};
use crate::json::Wire;
use crate::port::{delete_run_record as delete, write_run_record as write, RunRecord as Record};
use crate::store::undo_files::{is_run, FileUndoStore};

/// The run records of one chat.
#[derive(Debug, Clone)]
pub struct RunRecords {
    data: PathBuf,
    chat: String,
    folder: PathBuf,
    read: FileUndoStore,
}

impl RunRecords {
    /// The records of `chat` in the app's data folder; `None` when the id is not a plain one or the data folder is not
    /// a full path to a folder that is there.
    pub fn new(data: &Path, chat: &str) -> Option<RunRecords> {
        if !data.is_absolute() || !data.is_dir() {
            return None;
        }
        Some(RunRecords { data: data.to_path_buf(), chat: chat.to_string(), folder: data.join("undo").join(chat), read: FileUndoStore::new(data, chat)? })
    }

    /// Notes one write with the file's text before it, for the chat's "undo the last write".
    pub fn note_write(&self, file: &Path, before: Option<&str>) {
        crate::port::remember(&self.data, &self.chat, file.to_path_buf(), before.map(str::to_string));
    }

    /// Makes the records' folder, so that a run does not change files it then cannot record.
    ///
    /// # Errors
    /// The folder cannot be made.
    pub fn prepare(&self) -> Result<(), String> {
        fs::create_dir_all(&self.folder).map_err(|e| e.to_string())
    }

    fn record(&self, run: &str) -> Result<Record, String> {
        if !is_run(run) {
            return Err("Not a run id.".to_string());
        }
        Ok(Record { folder: self.folder.clone(), file: self.folder.join(format!("{run}.json")) })
    }
}

impl UndoStore for RunRecords {
    fn save(&mut self, run: &str, files: &RunFiles) -> Result<(), String> {
        write(&self.record(run)?, files.to_value().write().as_bytes()).map_err(|e| e.to_string())
    }

    fn load(&self, run: &str) -> Result<Option<RunFiles>, String> {
        self.read.load(run)
    }

    fn remove(&mut self, run: &str) -> Result<(), String> {
        delete(&self.record(run)?).map_err(|e| e.to_string())
    }
}
