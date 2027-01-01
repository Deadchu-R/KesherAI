//! The real file store for the Gemini batch state (card R329): `gemini-batch-asked.json`, as
//! `packages/core/src/server.ts` wires it into `GeminiBatches` (`load` / `save` in `packages/core/src/gemini-batch.ts`).
//! Library only: nothing calls it yet. The path comes from the constructor; nothing is read from the environment or
//! the user's home.

use std::io::Write;
use std::path::{Path, PathBuf};

use kesher_base::json::Value;
use crate::gemini_batch_2::BatchStore;

/// The file's name in the data folder (the one `server.ts` joins onto `paths.root`).
pub const FILE_NAME: &str = "gemini-batch-asked.json";

/// The saved state in one file: the marks and the owner's limits, order, mode, published copies and Gem mark.
pub struct FileBatchStore {
    file: PathBuf,
    counter: u64,
}

impl FileBatchStore {
    /// The store of one file.
    pub fn new(file: PathBuf) -> Self {
        FileBatchStore { file, counter: 0 }
    }

    /// The store of a data folder: `gemini-batch-asked.json` in it.
    pub fn in_folder(folder: &Path) -> Self {
        FileBatchStore::new(folder.join(FILE_NAME))
    }

    /// The file's path.
    pub fn file(&self) -> &Path {
        &self.file
    }

    /// A temporary name beside the file that no other write picks (the process id plus a counter), as
    /// `uniqueTmp` in `packages/shared/src/replace-file.ts` does.
    fn unique_tmp(&mut self) -> PathBuf {
        self.counter = self.counter.wrapping_add(1);
        let n = self.counter;
        let mut name = self.file.as_os_str().to_os_string();
        name.push(format!(".{}-{n}.tmp", std::process::id()));
        PathBuf::from(name)
    }
}

impl BatchStore for FileBatchStore {
    /// `{ marks: {}, ...parsed }` (the `load` in `server.ts`): a missing, unreadable or broken file is `{}`.
    fn load(&mut self) -> Value {
        let mut state = Value::Obj(vec![("marks".to_owned(), Value::Obj(Vec::new()))]);
        let Some(text) = std::fs::read_to_string(&self.file).ok() else { return state };
        let Some(parsed) = Value::parse(&text) else { return state };
        if let Value::Obj(members) = parsed {
            if let Value::Obj(out) = &mut state {
                for (key, value) in members {
                    match out.iter_mut().find(|(k, _)| *k == key) {
                        Some(member) => member.1 = value,
                        None => out.push((key, value)),
                    }
                }
            }
        }
        // A non-object file spreads to nothing, as `{ marks: {}, ...parsed }` does.
        state
    }

    /// The safe save of `writeFileSafe`: a temporary file in the same folder, flushed to the drive, then renamed
    /// over the old one. A crash or a failed write leaves the old file whole, never half a file. The folder must
    /// exist. A failure leaves the old file as it was and writes nothing else.
    fn save(&mut self, state: Value) {
        let tmp = self.unique_tmp();
        let written = (|| -> std::io::Result<()> {
            let mut handle = std::fs::File::create(&tmp)?;
            handle.write_all(state.write().as_bytes())?;
            handle.sync_all()?;
            drop(handle);
            for i in 0..20 {
                match std::fs::rename(&tmp, &self.file) {
                    Ok(()) => return Ok(()),
                    Err(e) if i < 19 && matches!(e.kind(), std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::AlreadyExists) => {
                        std::thread::sleep(std::time::Duration::from_millis(25 + i * 25));
                    }
                    Err(e) => return Err(e),
                }
            }
            Ok(())
        })();
        if written.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}
