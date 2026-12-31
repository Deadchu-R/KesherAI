//! "Open mind" session files: the `get`, `save`, `remove`, `removeRecording` and `cleanupAudio` of `ideas.ts`.
//! One JSON file per session; the recordings, their retention and the live progress of an analysis stay outside it.

use crate::ideas_audio::{audio_until, AudioPolicy, IdeaAudio};
use crate::owned_file::{Answer, FileChange, OwnedFile, OwnedHost};
use crate::{dev_projects::dirname, json::Value};
use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::pattern;
use std::collections::HashSet;
use std::sync::LazyLock;

// JavaScript's \w is ASCII with the flags used here.
static SID: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^(?-u:[\w-]){1,64}$", false));

/// What a call refuses with: the HTTP status, when the TypeScript gives one, and its text.
#[derive(Debug, Clone, PartialEq)]
pub struct Failure {
    /// The status (none: an error without one).
    pub status: Option<u16>,
    /// The text.
    pub message: String,
}

impl Failure {
    fn gone() -> Self {
        Self { status: Some(404), message: "No such session.".into() }
    }
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self { status: None, message }
    }
}

/// The disk and kesherd, and the list of one folder.
pub trait IdeaHost: OwnedHost {
    /// The entry names of a folder.
    ///
    /// # Errors
    /// When it cannot be read.
    fn names(&self, dir: &str) -> Result<Vec<String>, String>;
}

/// The recordings kept for "Transcribe again" (`IdeaAudio`).
pub trait Recordings {
    /// A session's recording: its size and time.
    fn find(&mut self, id: &str) -> Option<(f64, f64)>;
    /// Deletes a session's recordings.
    ///
    /// # Errors
    /// When one cannot be deleted.
    fn remove(&mut self, id: &str) -> Result<(), String>;
    /// Deletes what the settings no longer allow.
    ///
    /// # Errors
    /// When one cannot be deleted.
    fn cleanup(&mut self, policy: &AudioPolicy, sessions: &HashSet<String>) -> Result<(), String>;
}

impl Recordings for IdeaAudio<'_> {
    fn find(&mut self, id: &str) -> Option<(f64, f64)> {
        IdeaAudio::find(self, id).map(|kept| (kept.bytes, kept.t))
    }

    fn remove(&mut self, id: &str) -> Result<(), String> {
        IdeaAudio::remove(self, id).map_err(|e| e.to_string())
    }

    fn cleanup(&mut self, policy: &AudioPolicy, sessions: &HashSet<String>) -> Result<(), String> {
        IdeaAudio::cleanup(self, policy, sessions).map(drop).map_err(|e| e.to_string())
    }
}

struct Borrowed<'a, H: OwnedHost>(&'a H);

impl<H: OwnedHost> OwnedHost for Borrowed<'_, H> {
    fn ask(&self, method: &str, path: &str, body: Option<&str>, data: &str) -> Result<Option<Answer>, String> {
        self.0.ask(method, path, body, data)
    }
    fn read_file(&self, file: &str) -> Result<Option<String>, String> {
        self.0.read_file(file)
    }
    fn make_dir(&self, dir: &str) -> Result<(), String> {
        self.0.make_dir(dir)
    }
    fn lock(&self, file: &str) -> Result<(), String> {
        self.0.lock(file)
    }
    fn unlock(&self, file: &str) {
        self.0.unlock(file);
    }
    fn write_durable(&self, file: &str, text: &str, mode: Option<u32>) -> Result<(), String> {
        self.0.write_durable(file, text, mode)
    }
    fn remove_file(&self, file: &str) -> Result<(), String> {
        self.0.remove_file(file)
    }
    fn copy_file(&self, from: &str, to: &str) -> Result<(), String> {
        self.0.copy_file(from, to)
    }
    fn now_ms(&self) -> u64 {
        self.0.now_ms()
    }
}

/// The sessions of one folder. Calls take `&mut self`, so saves and deletes happen in the order they were asked.
pub struct IdeaStore<'a, H: IdeaHost> {
    /// Where sessions are kept.
    pub dir: String,
    /// The disk and the clock.
    pub host: &'a H,
    /// The kept recordings (none: recordings are not kept).
    pub audio: Option<&'a mut dyn Recordings>,
    /// The retention settings, read each time.
    pub policy: Option<&'a dyn Fn() -> AudioPolicy>,
    /// The progress of the analyses under way, by session id (memory only).
    pub live: Vec<(String, Value)>,
}

/// Sets a member as a JavaScript assignment does: in place, else at the end.
pub fn set(object: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = object {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(member) => member.1 = value,
            None => members.push((key.into(), value)),
        }
    }
}

/// `JSON.stringify(value, null, 1)`.
fn indented(value: &Value, depth: usize, out: &mut String) {
    let (open, close, items): (char, char, Vec<(Option<&String>, &Value)>) = match value {
        Value::Arr(items) if !items.is_empty() => ('[', ']', items.iter().map(|v| (None, v)).collect()),
        Value::Obj(members) if !members.is_empty() => ('{', '}', members.iter().map(|(k, v)| (Some(k), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (key, item)) in items.into_iter().enumerate() {
        out.push_str(if i > 0 { ",\n" } else { "\n" });
        out.push_str(&" ".repeat(depth + 1));
        if let Some(key) = key {
            out.push_str(&Value::text(key.as_str()).write());
            out.push_str(": ");
        }
        indented(item, depth + 1, out);
    }
    out.push('\n');
    out.push_str(&" ".repeat(depth));
    out.push(close);
}

impl<H: IdeaHost> IdeaStore<'_, H> {
    fn file(&self, id: &str) -> Result<String, Failure> {
        if !SID.is_match(id.as_bytes()).expect("fixed session ID pattern") {
            return Err(Failure::gone());
        }
        Ok(format!("{}{}{id}.json", self.dir, if cfg!(windows) { '\\' } else { '/' }))
    }

    fn owned(&self, id: &str) -> Result<OwnedFile<Borrowed<'_, H>>, Failure> {
        let data = dirname(&self.dir, cfg!(windows));
        Ok(OwnedFile::new(Borrowed(self.host), &self.file(id)?, &format!("idea/{id}"), Some(data), None, false))
    }

    /// One session, with what only memory and the recordings know.
    ///
    /// # Errors
    /// 404 when the id is bad or the file cannot be read; without a status when it is not JSON.
    pub fn get(&mut self, id: &str) -> Result<Value, Failure> {
        let file = self.file(id)?;
        let text = self.host.read_file(&file).ok().flatten().ok_or_else(Failure::gone)?;
        let mut s = Value::parse(&text).ok_or_else(|| Failure::from(format!("Unreadable session file: {id}")))?;
        let working = matches!(s.get("status").and_then(Value::as_str), Some("transcribing" | "sorting"));
        if let Some((_, progress)) = self.live.iter().find(|(k, _)| k == id).filter(|_| working) {
            let mut progress = progress.clone();
            set(&mut progress, "now", Value::number(self.host.now_ms() as f64));
            set(&mut s, "progress", progress);
        }
        if let Some((bytes, t)) = self.audio.as_mut().and_then(|a| a.find(id)) {
            let mut recording = Value::Obj(vec![("bytes".into(), Value::number(bytes))]);
            // `until ? { until } : {}`: a zero is left out.
            if let Some(until) = self.policy.and_then(|p| audio_until(&p(), t)).filter(|u| *u != 0.0 && !u.is_nan()) {
                set(&mut recording, "until", Value::number(until));
            }
            set(&mut s, "recording", recording);
        }
        Ok(s)
    }

    /// Writes a session without its progress and recording.
    ///
    /// # Errors
    /// 404 for a bad id; else what the write gives.
    pub fn save(&mut self, s: &Value) -> Result<(), Failure> {
        let id = s.get("id").and_then(Value::as_str).unwrap_or_default();
        let mut on_disk = s.clone();
        if let Value::Obj(members) = &mut on_disk {
            members.retain(|(k, _)| k != "progress" && k != "recording");
        }
        let mut text = String::new();
        indented(&on_disk, 0, &mut text);
        self.owned(id)?.update(|_| Ok(FileChange { text: Some(text.clone()), result: () }))?;
        Ok(())
    }

    /// Deletes a session and its recording (its research chats stay).
    ///
    /// # Errors
    /// 404 for a bad id; else what the delete gives.
    pub fn remove(&mut self, id: &str) -> Result<(), Failure> {
        self.owned(id)?.remove()?;
        if let Some(audio) = self.audio.as_mut() {
            audio.remove(id)?;
        }
        Ok(())
    }

    /// "Delete recording": the kept audio goes; the transcript and ideas stay.
    ///
    /// # Errors
    /// 404 as [`get`](Self::get); 409 while it is being transcribed.
    pub fn remove_recording(&mut self, id: &str) -> Result<Value, Failure> {
        if self.get(id)?.get("status").and_then(Value::as_str) == Some("transcribing") {
            return Err(Failure { status: Some(409), message: "It is being transcribed now.".into() });
        }
        if let Some(audio) = self.audio.as_mut() {
            audio.remove(id)?;
        }
        self.get(id)
    }

    /// Deletes the recordings the retention settings no longer allow. A session with live progress
    /// keeps its own.
    ///
    /// # Errors
    /// When the folder or a recording cannot be read or deleted.
    pub fn cleanup_audio(&mut self) -> Result<(), Failure> {
        let (Some(audio), Some(policy)) = (self.audio.as_mut(), self.policy) else { return Ok(()) };
        self.host.make_dir(&self.dir)?;
        let mut ids: HashSet<String> =
            self.host.names(&self.dir)?.iter().filter_map(|n| n.strip_suffix(".json")).map(String::from).collect();
        ids.extend(self.live.iter().map(|(id, _)| id.clone()));
        audio.cleanup(&policy(), &ids)?;
        Ok(())
    }
}
