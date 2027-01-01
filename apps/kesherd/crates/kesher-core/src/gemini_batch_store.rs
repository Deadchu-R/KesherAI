//! The real file store for the Gemini batch state (card R329): `gemini-batch-asked.json`, as
//! `packages/core/src/server.ts` wires it into `GeminiBatches`. Library only: nothing calls it yet. The path comes from
//! the constructor; nothing is read from the environment or the user's home.
//!
//! In TypeScript a file that is not JSON makes `load` throw, so nothing is saved over it. [`BatchStore`] cannot answer
//! with an error, so such a file reads as empty and `save` leaves it as it is. Stricter than the TypeScript: the same for a
//! file that is there and cannot be read.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::gemini_batch_2::BatchStore;
use crate::json::Value;
use crate::replace_file::{read_text, text_of, write_file_safe};

/// The file's name in the data folder (the one `server.ts` joins onto `paths.root`).
pub const FILE_NAME: &str = "gemini-batch-asked.json";

/// The saved state in one file: the marks and the owner's limits, order, mode, published copies and Gem mark.
pub struct FileBatchStore {
    file: PathBuf,
}

impl FileBatchStore {
    /// The store of one file.
    pub fn new(file: impl Into<PathBuf>) -> Self {
        FileBatchStore { file: file.into() }
    }

    /// The store of a data folder: `gemini-batch-asked.json` in it.
    pub fn in_folder(folder: &Path) -> Self {
        FileBatchStore::new(folder.join(FILE_NAME))
    }

    /// The file's path.
    pub fn file(&self) -> &Path {
        &self.file
    }

    /// Whether the file is there and cannot be read or is not JSON (the owner's to repair; never written over).
    pub fn damaged(&self) -> bool {
        match text_of(&self.file) {
            Ok(text) => Value::parse(&text).is_none(),
            Err(e) => e.kind() != ErrorKind::NotFound,
        }
    }
}

impl BatchStore for FileBatchStore {
    /// `{ marks: {}, ...parsed }` (the `load` in `server.ts`).
    fn load(&mut self) -> Value {
        let mut state = vec![("marks".to_owned(), Value::Obj(Vec::new()))];
        if let Some(Value::Obj(members)) = read_text(&self.file).and_then(|text| Value::parse(&text)) {
            for (key, value) in members {
                match state.iter_mut().find(|(k, _)| *k == key) {
                    Some(member) => member.1 = value,
                    None => state.push((key, value)),
                }
            }
        }
        Value::Obj(state)
    }

    /// `writeFileSafe`: the folder must exist, and a failure leaves the old file as it was.
    fn save(&mut self, state: Value) {
        if !self.damaged() {
            let _ = write_file_safe(&self.file, state.write().as_bytes(), None);
        }
    }
}
