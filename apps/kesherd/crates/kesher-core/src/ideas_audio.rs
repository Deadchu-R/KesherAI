//! Retention for Open mind recordings that can be transcribed again.

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::pattern;
use std::collections::HashSet;
use std::ffi::OsStr;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

// JavaScript's \w is ASCII with the flags used here.
static SID: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^(?-u:[\w-]){1,64}$", false));
static EXT: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^\.(m4a|webm|ogg|wav)$", false));
const DAY: f64 = 86_400_000.0;

/// How long a recording stays in the store.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AudioMode {
    Days,
    Forever,
    Off,
}

/// Retention settings, including the combined size cap.
pub struct AudioPolicy {
    pub mode: AudioMode,
    pub days: f64,
    pub cap_bytes: f64,
}

/// The recording kept for one session.
#[derive(Debug, PartialEq)]
pub struct KeptAudio {
    pub path: PathBuf,
    pub bytes: f64,
    /// Modification time in milliseconds since the Unix epoch.
    pub t: f64,
}

/// File metadata used by the store.
pub struct AudioStat {
    pub is_file: bool,
    pub bytes: f64,
    /// Finite modification time in milliseconds since the Unix epoch.
    pub mtime_ms: f64,
}

/// Filesystem operations used by the recording store.
pub trait AudioFiles {
    fn create_dir_all(&mut self, dir: &Path) -> io::Result<()>;
    /// Return entry names in directory enumeration order.
    fn read_dir(&mut self, dir: &Path) -> io::Result<Vec<String>>;
    /// Follow symlinks, as Node's stat does.
    fn stat(&mut self, path: &Path) -> io::Result<AudioStat>;
    fn rename(&mut self, from: &Path, to: &Path) -> io::Result<()>;
    fn copy_file(&mut self, from: &Path, to: &Path) -> io::Result<()>;
    /// Unlink this direct child of dir. Missing files are success. Never recurse or follow the final symlink.
    fn remove_file(&mut self, dir: &Path, name: &OsStr) -> io::Result<()>;
}

/// A local store with an injected filesystem and millisecond clock.
pub struct IdeaAudio<'a> {
    dir: PathBuf,
    files: &'a mut dyn AudioFiles,
    now: &'a dyn Fn() -> f64,
}

struct Entry {
    id: String,
    name: String,
    audio: KeptAudio,
}

impl<'a> IdeaAudio<'a> {
    /// Open a store rooted at dir without doing any filesystem work.
    pub fn new(dir: impl Into<PathBuf>, files: &'a mut dyn AudioFiles, now: &'a dyn Fn() -> f64) -> Self {
        Self { dir: dir.into(), files, now }
    }

    /// Move a recording into the store, replacing all existing recordings for its session.
    pub fn adopt(&mut self, id: &str, file: &Path) -> io::Result<PathBuf> {
        if !valid_id(id) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "Bad session id."));
        }
        let ext = file
            .file_name()
            .and_then(OsStr::to_str)
            .map_or_else(String::new, |name| extension(name).to_lowercase());
        self.files.create_dir_all(&self.dir)?;
        self.remove(id)?;
        let ext = if valid_extension(&ext) { ext.as_str() } else { ".m4a" };
        let to = self.dir.join(format!("{id}{ext}"));
        if self.files.rename(file, &to).is_err() {
            let (dir, name) = file
                .parent()
                .zip(file.file_name())
                .filter(|(_, name)| {
                    let mut parts = Path::new(name).components();
                    parts.next() == Some(Component::Normal(name))
                        && parts.next().is_none()
                        && file.as_os_str().as_encoded_bytes().ends_with(name.as_encoded_bytes())
                })
                .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid recording path."))?;
            self.files.copy_file(file, &to)?;
            self.files.remove_file(dir, name)?;
        }
        Ok(to)
    }

    /// Return the first kept recording for the session in directory enumeration order.
    pub fn find(&mut self, id: &str) -> Option<KeptAudio> {
        if !valid_id(id) {
            return None;
        }
        self.entries().into_iter().find(|entry| entry.id == id).map(|entry| entry.audio)
    }

    /// Remove all matching recordings inside the store.
    pub fn remove(&mut self, id: &str) -> io::Result<()> {
        if valid_id(id) {
            for entry in self.entries().into_iter().filter(|entry| entry.id == id) {
                self.files.remove_file(&self.dir, OsStr::new(&entry.name))?;
            }
        }
        Ok(())
    }

    /// Drop disallowed recordings, then the oldest remaining recordings until the cap is met.
    pub fn cleanup(&mut self, policy: &AudioPolicy, sessions: &HashSet<String>) -> io::Result<Vec<String>> {
        let mut gone = Vec::new();
        let mut left = Vec::new();
        for entry in self.entries() {
            let old = policy.mode == AudioMode::Days && (self.now)() - entry.audio.t > policy.days * DAY;
            if policy.mode == AudioMode::Off || !sessions.contains(&entry.id) || old {
                self.files.remove_file(&self.dir, OsStr::new(&entry.name))?;
                gone.push(entry.id);
            } else {
                left.push(entry);
            }
        }
        let mut total: f64 = left.iter().fold(0.0, |sum, entry| sum + entry.audio.bytes);
        left.sort_by(|a, b| a.audio.t.partial_cmp(&b.audio.t).expect("finite modification time"));
        for entry in left {
            if total <= policy.cap_bytes {
                break;
            }
            total -= entry.audio.bytes;
            self.files.remove_file(&self.dir, OsStr::new(&entry.name))?;
            gone.push(entry.id);
        }
        Ok(gone)
    }

    fn entries(&mut self) -> Vec<Entry> {
        let mut entries = Vec::new();
        for name in self.files.read_dir(&self.dir).unwrap_or_default() {
            let ext = extension(&name);
            let id = &name[..name.len() - ext.len()];
            if !valid_extension(ext) || !valid_id(id) {
                continue;
            }
            let path = self.dir.join(&name);
            if let Ok(stat) = self.files.stat(&path) {
                if stat.is_file {
                    entries.push(Entry {
                        id: id.to_owned(),
                        name,
                        audio: KeptAudio { path, bytes: stat.bytes, t: stat.mtime_ms },
                    });
                }
            }
        }
        entries
    }
}

/// Return the expiration time in milliseconds for the days policy.
pub fn audio_until(policy: &AudioPolicy, t: f64) -> Option<f64> {
    (policy.mode == AudioMode::Days).then_some(t + policy.days * DAY)
}

fn valid_id(id: &str) -> bool {
    SID.is_match(id.as_bytes()).expect("fixed session ID pattern")
}

fn valid_extension(ext: &str) -> bool {
    EXT.is_match(ext.as_bytes()).expect("fixed extension pattern")
}

fn extension(name: &str) -> &str {
    match name.rfind('.') {
        Some(index) if index > 0 && name != ".." => &name[index..],
        _ => "",
    }
}
