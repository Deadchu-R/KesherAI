//! A JSON file that kesherd can own as a whole (packages/core/src/owned-file.ts, `OwnedFile`; docs/KESHERD.md, "D2").
//! The app keeps the rules: it reads the text, makes the new text, and whoever writes (kesherd when it runs, else the
//! app) does so under the file's lock and only over the text the change was made from. Library only, nothing calls it
//! yet: kesherd, the lock and the disk are behind [`OwnedHost`].
//!
//! The TypeScript's turn queue (one change or delete at a time) is `&mut self` here.

use crate::dev_projects::dirname;
use crate::hash::sha256;
use crate::json::Value;

/// kesherd's largest request body is 1 MB: a bigger change is written by the app.
pub const MAX_SENT: usize = 1_000_000;

/// How many times a change kesherd refused is made again before the app writes it.
const TRIES: usize = 5;

/// What kesherd said to a store request.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    /// 200 done, 409 refused.
    pub status: u16,
    /// The answer's JSON text.
    pub body: String,
}

/// What an owned file needs of kesherd and of the disk.
pub trait OwnedHost {
    /// A request to a store kesherd owns (`askKesherdStore`); `body` is JSON text, `data` the app's data folder.
    /// `Ok(None)`: kesherd does not run, or nothing was written.
    ///
    /// # Errors
    /// When a write may or may not have happened.
    fn ask(&self, method: &str, path: &str, body: Option<&str>, data: &str) -> Result<Option<Answer>, String>;
    /// The file's text as UTF-8; `Ok(None)` when there is no file.
    ///
    /// # Errors
    /// When it is there but cannot be read.
    fn read_file(&self, file: &str) -> Result<Option<String>, String>;
    /// Makes a folder and the ones above it.
    ///
    /// # Errors
    /// When it cannot be made.
    fn make_dir(&self, dir: &str) -> Result<(), String>;
    /// Takes `<file>.lock` (`withFileLock`).
    ///
    /// # Errors
    /// When it stays taken or cannot be made.
    fn lock(&self, file: &str) -> Result<(), String>;
    /// Releases what [`lock`](Self::lock) took.
    fn unlock(&self, file: &str);
    /// Replaces the file through a synced temporary one (`writeDurable`); `mode` is the new file's.
    ///
    /// # Errors
    /// When it cannot be written; the file is then as it was.
    fn write_durable(&self, file: &str, text: &str, mode: Option<u32>) -> Result<(), String>;
    /// Deletes this one file, never a folder; no file is fine.
    ///
    /// # Errors
    /// When it cannot be deleted.
    fn remove_file(&self, file: &str) -> Result<(), String>;
    /// Copies a file.
    ///
    /// # Errors
    /// When it cannot be copied.
    fn copy_file(&self, from: &str, to: &str) -> Result<(), String>;
    /// The time now, in milliseconds since 1970.
    fn now_ms(&self) -> u64;
}

/// A change: the file's new text (none: leave it) and what the caller gets.
#[derive(Debug, Clone, PartialEq)]
pub struct FileChange<T> {
    /// The new text.
    pub text: Option<String>,
    /// The caller's result.
    pub result: T,
}

/// One owned file.
pub struct OwnedFile<H: OwnedHost> {
    host: H,
    file: String,
    name: String,
    data: String,
    mode: Option<u32>,
    as_is: bool,
}

impl<H: OwnedHost> OwnedFile<H> {
    /// `name` is the file's name at kesherd; `data` KesherAI's data folder, when the file is not directly in it; `mode`
    /// that of a file the app writes; with `as_is` a damaged file is not copied aside: the change gets its text.
    pub fn new(host: H, file: &str, name: &str, data: Option<&str>, mode: Option<u32>, as_is: bool) -> Self {
        let data = data.unwrap_or_else(|| dirname(file, cfg!(windows))).to_string();
        OwnedFile { host, file: file.to_string(), name: name.to_string(), data, mode, as_is }
    }

    fn ask(&self, method: &str, body: Option<&str>) -> Result<Option<Answer>, String> {
        let path = if self.name.contains('/') { format!("/store/{}", self.name) } else { format!("/store/file/{}", self.name) };
        self.host.ask(method, &path, body, &self.data)
    }

    /// What kesherd read: `Some(None)` for no file; `None` when the app must read it itself.
    fn kesherd_read(&self) -> Result<Option<Option<String>>, String> {
        let Some(answer) = self.ask("GET", None)?.filter(|a| a.status == 200) else { return Ok(None) };
        let Some(Value::Obj(members)) = Value::parse(&answer.body) else { return Ok(None) };
        // A repeated key: `JSON.parse` keeps the last.
        Ok(match members.into_iter().rfind(|(k, _)| k == "text") {
            Some((_, Value::Str(text))) => Some(Some(text)),
            Some((_, Value::Null)) => Some(None),
            _ => None,
        })
    }

    /// The file's text; `None` when it is not there or cannot be read.
    ///
    /// # Errors
    /// Only what [`OwnedHost::ask`] gives.
    pub fn read(&self) -> Result<Option<String>, String> {
        if let Some(theirs) = self.kesherd_read()? {
            return Ok(theirs);
        }
        Ok(self.host.read_file(&self.file).ok().flatten())
    }

    /// Read, change and write, one at a time here and against kesherd. `change` makes the new text from the text now
    /// (`None`: no file, or a damaged one, which is kept aside). It may run again, so it changes nothing outside itself.
    ///
    /// # Errors
    /// When the change fails, the file is there but cannot be read, or it is unknown whether it was saved.
    pub fn update<T>(&mut self, mut change: impl FnMut(Option<&str>) -> Result<FileChange<T>, String>) -> Result<T, String> {
        for _ in 0..TRIES {
            let Some(was) = self.kesherd_read()? else { break };
            let made = change(was.as_deref())?;
            let Some(text) = made.text else { return Ok(made.result) };
            let was = was.map_or(Value::Null, |w| Value::Str(sha256(w.as_bytes())));
            let body = Value::Obj(vec![("was".into(), was), ("text".into(), Value::Str(text))]).write();
            if body.len() > MAX_SENT {
                break;
            }
            match self.ask("POST", Some(&body))? {
                Some(answer) if answer.status == 200 => return Ok(made.result),
                Some(_) => {}
                None => break,
            }
        }
        // Nothing was written by kesherd: the app does it.
        self.locked(|| {
            let made = change(self.read_for_write()?.as_deref())?;
            if let Some(text) = &made.text {
                self.host.write_durable(&self.file, text, self.mode)?;
            }
            Ok(made.result)
        })
    }

    /// Deletes the file, one at a time here and against kesherd; no file is fine. Only for the stores kesherd can delete
    /// from (canvases).
    ///
    /// # Errors
    /// When it cannot be deleted, or it is unknown whether it was.
    pub fn remove(&mut self) -> Result<(), String> {
        if self.ask("DELETE", None)?.is_some_and(|a| a.status == 200) {
            return Ok(());
        }
        self.locked(|| self.host.remove_file(&self.file))
    }

    /// Makes the file's folder and runs `run` under the file's lock.
    fn locked<T>(&self, run: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        self.host.make_dir(dirname(&self.file, cfg!(windows)))?;
        self.host.lock(&self.file)?;
        let done = run();
        self.host.unlock(&self.file);
        done
    }

    /// The text as it is. A damaged file is copied aside first, so writing over it loses nothing.
    fn read_for_write(&self) -> Result<Option<String>, String> {
        // A file that is there but cannot be read now must not be written over.
        let Some(text) = self.host.read_file(&self.file)? else { return Ok(None) };
        if self.as_is || Value::parse(&text).is_some() {
            return Ok(Some(text));
        }
        self.host.copy_file(&self.file, &format!("{}.damaged-{}", self.file, self.host.now_ms()))?;
        Ok(None)
    }
}
