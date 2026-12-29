//! The saved states of a chat's project folder (packages/core/src/checkpoints.ts: `snapshot`, `has`, `restore`,
//! `forget`), in the same files: `<dir>/conv/<key>.json` lists a chat's checkpoints and `<dir>/shared/<folder>.git`
//! holds them, outside the project. A library; nothing calls it yet, and the app stays the one writer. Retention, the
//! size cap, packing and the usage numbers are the app's. Change both sides together;
//! `tests/fixtures/chat-worktree.jsonl` holds them.
//!
//! Guards: a restore happens only after the folder's present state was saved; a checkpoint
//! is restored only into the folder it was taken from; a list that cannot be read is an error, never written over; the
//! store and the project may not hold one another.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::agent::js::head;
use crate::agent::undo::fingerprint;
use crate::engines::run::run;
use crate::json::Value;
use crate::sessions_usage::iso_ms;
use crate::tasks::worktree::{FAST, NO_HOOKS};

const GIT_LIMIT: Duration = Duration::from_secs(600);
const NONE: &str = "No such checkpoint.";
const MARK: &str = "# KesherAI checkpoints: skipped names and files over the size limit";
const EXCLUDES: [&str; 22] = [
    ".git/", "node_modules/", "Library/", "Temp/", "Logs/", "obj/", "Obj/", "Build/", "Builds/", "UserSettings/", "Binaries/", "Intermediate/",
    "DerivedDataCache/", "Saved/", ".vs/", "dist/", "*.tmp", "*.pak", "*.vhdx", "*.vmdk", "*.iso", "",
];
/// The most a chat's list keeps.
const KEEP: usize = 200;

/// One saved state, as the list writes it.
#[derive(Debug, Clone, PartialEq)]
pub struct Checkpoint {
    /// The commit.
    pub id: String,
    /// What was about to happen.
    pub label: String,
    /// When, ISO 8601.
    pub at: String,
    /// Files changed since the one before.
    pub files: usize,
    /// The folder's store; absent for a checkpoint of the old per-chat store.
    pub store: Option<String>,
}

impl Checkpoint {
    fn read(v: &Value) -> Option<Checkpoint> {
        let text = |k| v.get(k).and_then(Value::as_str).map(str::to_string);
        Some(Checkpoint { id: text("id")?, label: text("label")?, at: text("at")?, files: v.get("files").and_then(Value::as_f64).unwrap_or_default() as usize, store: text("store") })
    }

    fn value(&self) -> Value {
        let mut all = vec![("id", Value::text(&self.id)), ("label", Value::text(&self.label)), ("at", Value::text(&self.at)), ("files", Value::number(self.files as f64))];
        all.extend(self.store.as_ref().map(|s| ("store", Value::text(s))));
        Value::Obj(all.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }
}

/// The free bytes of the drive holding a folder, when known.
pub type FreeBytes = Box<dyn Fn(&Path) -> Option<f64> + Send>;

/// The checkpoints under one data folder, and the limits they keep.
pub struct FolderStore {
    dir: PathBuf,
    /// Below this much free space nothing is taken.
    pub min_free_bytes: f64,
    /// Files over this stay out.
    pub big_file_bytes: u64,
    /// A second one this soon points at the same state.
    pub min_gap_ms: f64,
    /// The time, in milliseconds since 1970.
    pub now: Box<dyn Fn() -> f64 + Send>,
    /// The free bytes of the drive holding a folder, when known.
    pub free: FreeBytes,
}

fn safe(key: &str) -> bool {
    !key.is_empty() && key.len() <= 200 && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn commit_id(id: &str) -> bool {
    id.len() == 40 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// A chat's id without a further folder's `-g<10 hex>`.
fn base_of(key: &str) -> &str {
    match key.len().checked_sub(12).and_then(|at| key.split_at_checked(at)) {
        Some((base, tail)) if tail.starts_with("-g") && tail[2..].bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) => base,
        _ => key,
    }
}

/// The store's name of a project folder (`storeIdFor`).
pub fn store_id_for(workspace: &Path) -> String {
    let plain: PathBuf = workspace.components().collect();
    let mut text = plain.to_string_lossy().into_owned();
    if cfg!(windows) {
        text = text.to_lowercase();
    }
    fingerprint(Some(&text))[..16].to_string()
}

impl FolderStore {
    /// The store in `dir` (`<data>/checkpoints`), with the app's limits.
    pub fn new(dir: PathBuf) -> FolderStore {
        FolderStore {
            dir,
            min_free_bytes: 20.0 * (1u64 << 30) as f64,
            big_file_bytes: 50 * 1024 * 1024,
            min_gap_ms: 10_000.0,
            now: Box::new(|| SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)),
            free: Box::new(crate::drive_guard::free_bytes_of),
        }
    }

    fn list_file(&self, key: &str) -> PathBuf {
        self.dir.join("conv").join(format!("{key}.json"))
    }

    fn store_dir(&self, store: &str) -> PathBuf {
        self.dir.join("shared").join(format!("{store}.git"))
    }

    fn legacy_dir(&self, key: &str) -> PathBuf {
        self.dir.join(format!("{key}.git"))
    }

    fn parse_list(value: Option<&Value>) -> Option<Vec<Checkpoint>> {
        match value {
            Some(Value::Arr(items)) => items.iter().map(Checkpoint::read).collect(),
            _ => None,
        }
    }

    fn record(&self, key: &str) -> Result<Vec<Checkpoint>, String> {
        match fs::read_to_string(self.list_file(key)) {
            Ok(text) => Value::parse(&text).and_then(|v| Self::parse_list(v.get("list"))).ok_or_else(|| "The chat's checkpoint list cannot be read.".to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(e.to_string()),
        }
    }

    fn legacy(&self, key: &str) -> Vec<Checkpoint> {
        let text = fs::read_to_string(self.legacy_dir(key).join("kesher-checkpoints.json")).ok();
        Self::parse_list(text.and_then(|t| Value::parse(&t)).as_ref()).unwrap_or_default()
    }

    fn save_record(&self, key: &str, workspace: &Path, list: &[Checkpoint]) -> Result<(), String> {
        let kept = list[list.len().saturating_sub(KEEP)..].iter().map(Checkpoint::value).collect();
        let record = Value::Obj(vec![("workspace".into(), Value::text(workspace.to_string_lossy())), ("list".into(), Value::Arr(kept))]);
        let file = self.list_file(key);
        let next = file.with_extension("json.tmp");
        fs::create_dir_all(self.dir.join("conv")).map_err(|e| e.to_string())?;
        fs::write(&next, record.write()).and_then(|()| fs::rename(&next, &file)).map_err(|e| e.to_string())
    }

    /// Whether the chat has this checkpoint.
    pub fn has(&self, key: &str, id: &str) -> bool {
        safe(key) && self.record(key).unwrap_or_default().iter().chain(&self.legacy(key)).any(|c| c.id == id)
    }

    /// The folder must be a full, plain, existing one that neither holds the store nor lies in it.
    fn check(&self, key: &str, workspace: &Path) -> Result<(), String> {
        if !safe(key) {
            return Err("Bad checkpoint key.".to_string());
        }
        if !workspace.is_absolute() || workspace.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
            return Err("Not a full plain folder path.".to_string());
        }
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let real = |p: &Path| fs::canonicalize(p).map_err(|e| format!("{}: {e}", p.display()));
        let (store, project) = (real(&self.dir)?, real(workspace)?);
        if store.starts_with(&project) || project.starts_with(&store) {
            return Err("The project folder and the checkpoint folder may not hold one another.".to_string());
        }
        Ok(())
    }

    fn git(&self, git_dir: &Path, work: Option<(&Path, Option<&Path>)>, args: &[&str]) -> Result<String, String> {
        let mut command = Command::new("git");
        command.args(FAST).args(["-c", NO_HOOKS]).args(args);
        for name in ["GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", crate::protocol::TOKEN_ENV] {
            command.env_remove(name);
        }
        // git does not take the `\\?\` form `canonicalize` gives on Windows.
        let plain = |p: &Path| crate::worktrees::plain_path(p.to_path_buf());
        command.env("GIT_DIR", plain(git_dir));
        for (name, value) in [("NAME", "KesherAI"), ("EMAIL", "checkpoints@kesher.local")] {
            command.env(format!("GIT_AUTHOR_{name}"), value).env(format!("GIT_COMMITTER_{name}"), value);
        }
        if let Some((tree, index)) = work {
            command.env("GIT_WORK_TREE", plain(tree)).current_dir(plain(tree));
            command.envs(index.map(|i| ("GIT_INDEX_FILE", plain(i))));
        }
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000 | 0x0000_4000);
        let done = run(&mut command, Some(GIT_LIMIT), &AtomicBool::new(false), &mut |_| {})?;
        if done.code == Some(0) {
            Ok(done.stdout.trim().to_string())
        } else {
            let lines: Vec<&str> = done.stderr.trim().lines().collect();
            Err(lines[lines.len().saturating_sub(2)..].join(" "))
        }
    }

    /// The folder's store, made when missing, with its excluded names and big files up to date.
    fn ensure(&self, store: &str, key: &str, workspace: &Path) -> Result<(PathBuf, PathBuf), String> {
        let dir = self.store_dir(store);
        let index = dir.join(format!("index-{key}"));
        let work = Some((workspace, Some(index.as_path())));
        if !dir.join("HEAD").exists() {
            fs::create_dir_all(self.dir.join("shared")).map_err(|e| e.to_string())?;
            self.git(&dir, work, &["init", "--quiet"])?;
            for (name, value) in [("core.autocrlf", "false"), ("core.quotepath", "false"), ("core.logAllRefUpdates", "false"), ("gc.auto", "500"), ("gc.autoPackLimit", "8"), ("gc.autoDetach", "false"), ("gc.pruneExpire", "10.minutes.ago")] {
                self.git(&dir, work, &["config", name, value])?;
            }
            fs::create_dir_all(dir.join("info")).map_err(|e| e.to_string())?;
        }
        self.refresh_excludes(&dir, work, workspace)?;
        Ok((dir, index))
    }

    fn refresh_excludes(&self, store: &Path, work: Option<(&Path, Option<&Path>)>, workspace: &Path) -> Result<(), String> {
        let file = store.join("info").join("exclude");
        let text = fs::read_to_string(&file).unwrap_or_default();
        let age = fs::metadata(&file).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
        if text.starts_with(MARK) && age.is_some_and(|a| a < Duration::from_secs(3600)) {
            return Ok(());
        }
        let big = big_files(workspace, self.big_file_bytes);
        let lines: Vec<&str> = std::iter::once(MARK).chain(EXCLUDES.iter().copied().filter(|e| !e.is_empty())).chain(big.iter().map(String::as_str)).collect();
        fs::write(&file, lines.join("\n") + "\n").map_err(|e| e.to_string())?;
        let before: std::collections::HashSet<&str> = text.split('\n').collect();
        let grown: Vec<String> = big.iter().filter(|b| !before.contains(b.as_str())).map(|b| format!(":(literal){}", &b[1..])).collect();
        for some in grown.chunks(50) {
            let mut args = vec!["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--"];
            args.extend(some.iter().map(String::as_str));
            let _ = self.git(store, work, &args);
        }
        Ok(())
    }

    /// Saves the folder as it is. `None`: there is no folder, or no room for it. `fresh` looks even when one was taken
    /// a moment ago.
    pub fn snapshot(&self, key: &str, workspace: &Path, label: &str, fresh: bool) -> Result<Option<Checkpoint>, String> {
        if !workspace.exists() {
            return Ok(None);
        }
        // The check makes the store's folder, so the free space asked for is its drive's.
        self.check(key, workspace)?;
        if (self.free)(&self.dir).is_some_and(|free| free < self.min_free_bytes) {
            return Ok(None);
        }
        let sid = store_id_for(workspace);
        let now = (self.now)();
        let label = head(label, 200).to_string();
        let mut list = self.record(key)?;
        let at = kesher_base::date::iso(now);
        let recent = list.last().filter(|l| !fresh && l.store.as_deref() == Some(&sid) && iso_ms(l.at.as_bytes()).is_some_and(|t| now - t < self.min_gap_ms));
        if let Some(recent) = recent {
            let cp = Checkpoint { id: recent.id.clone(), label, at, files: 0, store: Some(sid) };
            list.push(cp.clone());
            self.save_record(key, workspace, &list)?;
            return Ok(Some(cp));
        }
        let (store, index) = self.ensure(&sid, key, workspace)?;
        let git = |args: &[&str]| self.git(&store, Some((workspace, Some(&index))), args);
        git(&["add", "-A", "."])?;
        let tree = git(&["write-tree"])?;
        let last = list.last().filter(|l| l.store.as_deref() == Some(&sid) && commit_id(&l.id));
        let prev = last.and_then(|l| git(&["rev-parse", "--verify", "--quiet", &format!("{}^{{tree}}", l.id)]).ok()).unwrap_or_default();
        let cp = match last {
            Some(last) if prev == tree => Checkpoint { id: last.id.clone(), label, at, files: 0, store: Some(sid) },
            _ => {
                let files = if prev.is_empty() { 0 } else { git(&["diff-tree", "-r", "--name-only", &prev, &tree])?.lines().filter(|l| !l.is_empty()).count() };
                let id = git(&["commit-tree", &tree, "-m", if label.is_empty() { "checkpoint" } else { &label }])?;
                git(&["update-ref", &format!("refs/kesher/{key}/{id}"), &id])?;
                Checkpoint { id, label, at, files, store: Some(sid) }
            }
        };
        list.push(cp.clone());
        self.save_record(key, workspace, &list)?;
        Ok(Some(cp))
    }

    /// Puts the folder back to a checkpoint of this chat, after saving how it is now; answers that saved state.
    pub fn restore(&self, key: &str, workspace: &Path, id: &str) -> Result<Checkpoint, String> {
        self.check(key, workspace)?;
        if !commit_id(id) {
            return Err(NONE.to_string());
        }
        let list = self.record(key)?;
        let target = list.iter().find(|c| c.id == id).cloned();
        let old = self.legacy(key).into_iter().find(|c| c.id == id);
        let label = target.as_ref().or(old.as_ref()).map(|c| c.label.clone()).ok_or(NONE)?;
        let sid = target.as_ref().and_then(|t| t.store.clone());
        if let Some(sid) = &sid {
            if *sid != store_id_for(workspace) {
                return Err("This checkpoint is of another folder, so nothing was restored.".to_string());
            }
            let store = self.store_dir(sid);
            if !store.join("HEAD").exists() || self.git(&store, None, &["cat-file", "-e", &format!("{id}^{{commit}}")]).is_err() {
                return Err(NONE.to_string());
            }
        }
        let before = self
            .snapshot(key, workspace, &format!("Before restoring to: {label}"), true)?
            .ok_or("The current state could not be saved (no room), so nothing was restored.")?;
        match sid {
            Some(sid) => {
                let store = self.store_dir(&sid);
                let index = store.join(format!("index-{key}"));
                let git = |args: &[&str]| self.git(&store, Some((workspace, Some(&index))), args);
                // The index first matches the folder as it is, then becomes the checkpoint: files made since are
                // removed, the rest put back. Excluded and ignored files are not in either.
                git(&["add", "-A", "."])?;
                git(&["read-tree", "-u", "--reset", id])?;
            }
            None => {
                let store = self.legacy_dir(key);
                self.git(&store, Some((workspace, None)), &["add", "-A", "."])?;
                self.git(&store, Some((workspace, None)), &["reset", "--hard", "--quiet", id])?;
            }
        }
        Ok(before)
    }

    /// Drops a deleted chat's lists and old stores (the shared stores are cleaned by the app).
    pub fn forget(&self, chat: &str) -> Result<(), String> {
        if !safe(chat) {
            return Err("Bad checkpoint key.".to_string());
        }
        for (folder, extension) in [(self.dir.join("conv"), ".json"), (self.dir.clone(), ".git")] {
            for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
                let name = entry.file_name();
                if name.to_str().and_then(|n| n.strip_suffix(extension)).is_some_and(|key| base_of(key) == chat) {
                    let gone = if extension == ".git" { fs::remove_dir_all(entry.path()) } else { fs::remove_file(entry.path()) };
                    gone.map_err(|e| e.to_string())?;
                }
            }
        }
        Ok(())
    }
}

impl crate::port::FolderCheckpoints for FolderStore {
    fn has(&self, key: &str, commit: &str) -> bool {
        FolderStore::has(self, key, commit)
    }

    fn restore(&mut self, key: &str, folder: &str, commit: &str) -> Result<(), String> {
        FolderStore::restore(self, key, Path::new(folder), commit).map(|_| ())
    }
}

/// Files over `min` bytes, as git's exclude lines; skipped folders are not entered, links not followed.
fn big_files(root: &Path, min: u64) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), String::new())];
    let mut seen = 0;
    while let Some((dir, at)) = stack.pop() {
        if seen >= 200_000 {
            break;
        }
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            seen += 1;
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                if !EXCLUDES.iter().any(|e| e.strip_suffix('/').is_some_and(|e| e.eq_ignore_ascii_case(&name))) {
                    stack.push((entry.path(), format!("{at}/{name}")));
                }
            } else if kind.is_file() && entry.metadata().is_ok_and(|m| m.len() > min) {
                out.push(format!("{at}/{name}"));
            }
        }
    }
    out.truncate(5000);
    out
}
