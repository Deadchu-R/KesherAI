//! [`UndoStore`] over the app's run records, `<data>/undo/<chat>/<run>.json`, as `fileUndoStore`
//! (packages/core/src/undo-store.ts) reads them. Change both sides together.

use std::io::Read;
use std::path::{Path, PathBuf};

use crate::agent::api::{RunFiles, UndoStore};
use crate::json::{Value, Wire};
use crate::store_files::is_id;

/// The most a record file may be: the app keeps at most 20 million UTF-16 units of earlier text, escaped as JSON.
pub(crate) const MAX_RECORD: usize = 128 * 1024 * 1024;

/// One chat's run records.
#[derive(Debug, Clone)]
pub(crate) struct FileUndoStore {
    folder: PathBuf,
}

/// The app's `RUN`: `/^[a-f0-9-]{1,40}$/`.
pub(crate) fn is_run(run: &str) -> bool {
    !run.is_empty() && run.len() <= 40 && run.bytes().all(|b| matches!(b, b'a'..=b'f' | b'0'..=b'9' | b'-'))
}

impl FileUndoStore {
    /// The records of `chat` in the app's data folder; `None` when the id is not a plain one.
    pub(crate) fn new(data: &Path, chat: &str) -> Option<FileUndoStore> {
        is_id(chat, 100).then(|| FileUndoStore { folder: data.join("undo").join(chat) })
    }

    fn file(&self, run: &str) -> Result<PathBuf, String> {
        is_run(run).then(|| self.folder.join(format!("{run}.json"))).ok_or_else(|| "Not a run id.".to_string())
    }
}

impl UndoStore for FileUndoStore {
    fn save(&mut self, _run: &str, _files: &RunFiles) -> Result<(), String> {
        Err("the app writes the run records".to_string())
    }

    fn load(&self, run: &str) -> Result<Option<RunFiles>, String> {
        let mut bytes = Vec::new();
        match std::fs::File::open(self.file(run)?) {
            Ok(file) => file.take(MAX_RECORD as u64 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        if bytes.len() > MAX_RECORD {
            return Err("the record is too big".to_string());
        }
        let value = std::str::from_utf8(&bytes).ok().and_then(Value::parse).ok_or("not a record")?;
        RunFiles::from_value(&value).map(Some).ok_or_else(|| "not a record".to_string())
    }

    fn remove(&mut self, _run: &str) -> Result<(), String> {
        Err("the app writes the run records".to_string())
    }
}
