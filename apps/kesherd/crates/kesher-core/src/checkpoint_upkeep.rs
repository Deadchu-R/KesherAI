//! Retention and scheduling for the folder checkpoint store.

use std::collections::{HashMap, HashSet};
use std::fs::{self, Metadata, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_base::{date, js, json::Value};

use crate::folder_checkpoints::Checkpoint;
use crate::sessions_usage::iso_ms;


// The generated table is private to the tasks module, so it is loaded here a second time.
#[allow(clippy::duplicate_mod)]
#[path = "tasks/slug_table.rs"]
mod slug_table;

/// How long to wait before the first tidy check and between checks.
pub const TIDY_TICK_MS: u64 = 3_600_000;
const DAY_MS: f64 = 24.0 * TIDY_TICK_MS as f64;

/// The current use of the checkpoint folder and its configured limits.
#[derive(Debug, PartialEq)]
pub struct CheckpointUsage {
    pub bytes: u64,
    pub shared: usize,
    pub legacy: usize,
    pub checkpoints: usize,
    pub retention_days: f64,
    pub max_bytes: f64,
}

/// The result of one cleanup run.
#[derive(Debug, PartialEq, Eq)]
pub struct CleanupResult {
    pub freed: u64,
    pub removed: usize,
}

/// Where a checkout belongs, given the configured worktrees root, if any.
pub fn worktree_folder(repo: &Path, name: &str, root: Option<&Path>) -> PathBuf {
    match root {
        Some(root) => root.join(repo.file_name().unwrap_or_default()).join(name),
        None => repo.join(".kesher").join("worktrees").join(name),
    }
}

/// A safe worktree name. The suffix is the caller's four hexadecimal digits.
pub fn worktree_name(text: &str, now_ms: f64, suffix: &str) -> String {
    let mut slug = String::new();
    let mut dash = false;
    for c in text.to_lowercase().chars() {
        let code = u32::from(c);
        let table = slug_table::SLUG_TABLE;
        let row = table.partition_point(|&(start, _, _)| start <= code);
        let mapped = row.checked_sub(1).map(|i| table[i]).filter(|&(start, len, _)| code - start < len);
        let plain = c.to_string();
        let (word, shift) = mapped.map_or((plain.as_str(), 0), |(start, len, word)| (word, if len > 1 { code - start } else { 0 }));
        for c in word.chars() {
            let c = char::from_u32(u32::from(c) + shift).unwrap_or('-');
            if c.is_ascii_lowercase() || c.is_ascii_digit() {
                if dash && !slug.is_empty() {
                    slug.push('-');
                }
                slug.push(c);
                dash = false;
            } else {
                dash = true;
            }
        }
    }
    slug.truncate(30);
    let slug = if slug.is_empty() { "session" } else { &slug };
    let iso = date::iso(now_ms);
    let stamp = iso[5..16].replace(['-', 'T', ':'], "");
    format!("{slug}-{stamp}-{suffix}")
}

/// Stamp storage and the current conditions for a tidy run.
pub trait TidyHost {
    /// Cleanup and packing are allowed only when both the inbox and drive allow them.
    fn ready(&self) -> bool;
    fn read_stamp(&self) -> io::Result<String>;
    fn write_stamp(&self, stamp: &str) -> io::Result<()>;
}

/// Runs an allowed daily cleanup. Save the attempt before calling cleanup.
pub fn tidy_checkpoints_if_due(
    host: &impl TidyHost,
    now_ms: f64,
    cleanup: impl FnOnce(&dyn Fn() -> bool) -> io::Result<()>,
) -> io::Result<bool> {
    if !host.ready() {
        return Ok(false);
    }
    let last = host.read_stamp().map_or(0.0, |text| stamp_number(js::trim(&text)));
    if last <= now_ms && now_ms - last < DAY_MS {
        return Ok(false);
    }
    let stamp = Value::number(now_ms).write();
    host.write_stamp(&stamp)?;
    cleanup(&|| host.ready())?;
    Ok(true)
}

fn stamp_number(text: &str) -> f64 {
    if text.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(digits) = text.to_ascii_lowercase().strip_prefix(prefix) {
            return u64::from_str_radix(digits, radix).map_or(f64::NAN, |n| n as f64);
        }
    }
    match text {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if text.bytes().all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b)) => text.parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// Free-space warning state. An unavailable measurement lets checkpointing proceed.
#[derive(Default)]
pub struct LowSpace {
    noticed: bool,
}

impl LowSpace {
    /// Report low space, notifying once until a reading at or above the threshold.
    pub fn low_space(&mut self, free_bytes: Option<f64>, min_free_bytes: f64, notify: impl FnOnce()) -> bool {
        if free_bytes.unwrap_or(f64::INFINITY) >= min_free_bytes {
            self.noticed = false;
            return false;
        }
        if !self.noticed {
            self.noticed = true;
            notify();
        }
        true
    }
}

/// Operations on a shared checkpoint Git store. The host must confine them to that store.
pub trait CheckpointGit {
    /// Lists references in `refs/kesher/` only.
    fn refs(&mut self, store: &Path) -> io::Result<Vec<String>>;
    fn delete_ref(&mut self, store: &Path, name: &str) -> io::Result<()>;
    fn repack(&mut self, store: &Path) -> io::Result<()>;
    fn prune(&mut self, store: &Path, expire: &str) -> io::Result<()>;
    fn gc_auto(&mut self, store: &Path) -> io::Result<()>;
}

/// A checkpoint folder and its retention settings. Cleanup takes exclusive access to this handle.
pub struct CheckpointUpkeep {
    dir: PathBuf,
    pub retention_days: f64,
    pub max_bytes: f64,
    pub prune_expire: String,
}

impl CheckpointUpkeep {
    /// The same default limits as the TypeScript checkpoint store.
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, retention_days: 7.0, max_bytes: 5.0 * (1u64 << 30) as f64, prune_expire: "10.minutes.ago".into() }
    }

    /// Usage, optionally with a measurement supplied by the caller.
    pub fn usage(&self, measured: Option<u64>) -> CheckpointUsage {
        CheckpointUsage {
            bytes: measured.unwrap_or_else(|| tree_size(&self.dir)),
            shared: entries(&self.dir, "shared", ".git").len(),
            legacy: entries(&self.dir, "", ".git").len(),
            checkpoints: self.records().0.iter().map(|record| record.list.len()).sum(),
            retention_days: self.retention_days,
            max_bytes: self.max_bytes,
        }
    }

    /// Apply retention, then drop the oldest eligible entries until the size cap or round limit.
    pub fn cleanup(
        &mut self,
        now_ms: f64,
        live: Option<&HashSet<String>>,
        can_pack: impl Fn() -> bool,
        git: &mut impl CheckpointGit,
    ) -> io::Result<CleanupResult> {
        let start = tree_size(&self.dir);
        let cutoff = now_ms - self.retention_days * DAY_MS;
        let gone = |key: &str| live.is_some_and(|live| !live.contains(base_key(key)));
        let mut removed = 0;
        let mut touched = HashSet::new();
        for mut record in self.records().0 {
            let keep = |c: &Checkpoint| !gone(&record.key) && checkpoint_time(c) >= cutoff;
            let kept = record.list.iter().filter(|c| keep(c)).count();
            if kept == record.list.len() {
                continue;
            }
            removed += record.list.len() - kept;
            touched.extend(record.list.iter().filter_map(|c| c.store.clone()));
            let keep = record.list.iter().map(keep).collect::<Vec<_>>();
            if kept == 0 {
                remove(&record.path)?;
            } else {
                record.save(keep)?;
            }
        }
        for (path, at) in self.legacy() {
            let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
            if at < cutoff || gone(name) {
                remove(&path)?;
                removed += 1;
            }
        }
        self.reconcile(&touched, &can_pack, git)?;
        let mut size = tree_size(&self.dir);
        for _ in 0..8 {
            if !(size as f64 > self.max_bytes && can_pack()) {
                break;
            }
            let dropped = self.trim_round(&mut touched)?;
            if dropped == 0 {
                break;
            }
            removed += dropped;
            self.reconcile(&touched, &can_pack, git)?;
            size = tree_size(&self.dir);
        }
        for (sid, path) in self.shared() {
            if !touched.contains(&sid) && can_pack() && metadata(&path.join("HEAD")).is_ok() {
                let _ = git.gc_auto(&path);
            }
        }
        Ok(CleanupResult { freed: start.saturating_sub(size), removed })
    }

    fn trim_round(&self, touched: &mut HashSet<String>) -> io::Result<usize> {
        enum Candidate<'a> {
            Legacy(PathBuf),
            Saved(usize, &'a str),
        }
        let (mut records, _) = self.records();
        let mut pool: Vec<_> = self.legacy().into_iter().map(|(path, at)| (at, Candidate::Legacy(path))).collect();
        for (index, record) in records.iter().enumerate() {
            for c in record.list.iter().take(record.list.len().saturating_sub(1)) {
                pool.push((checkpoint_time(c), Candidate::Saved(index, &c.id)));
            }
        }
        pool.sort_by(|a, b| a.0.total_cmp(&b.0));
        let count = pool.len().div_ceil(4);
        let mut by_record = Vec::<(usize, HashSet<String>)>::new();
        let mut slots = HashMap::<usize, usize>::new();
        for (_, candidate) in pool.into_iter().take(count) {
            match candidate {
                Candidate::Legacy(path) => remove(&path)?,
                Candidate::Saved(index, id) => {
                    let slot = *slots.entry(index).or_insert_with(|| {
                        by_record.push((index, HashSet::new()));
                        by_record.len() - 1
                    });
                    by_record[slot].1.insert(id.to_owned());
                }
            }
        }
        for (index, ids) in by_record {
            let record = &mut records[index];
            let mut keep = Vec::with_capacity(record.list.len());
            for c in &record.list {
                let drop = ids.contains(&c.id);
                if drop {
                    touched.extend(c.store.clone());
                }
                keep.push(!drop);
            }
            record.save(keep)?;
        }
        Ok(count)
    }

    fn reconcile(&self, touched: &HashSet<String>, can_pack: &impl Fn() -> bool, git: &mut impl CheckpointGit) -> io::Result<()> {
        let (records, complete) = self.records();
        if !complete {
            return Ok(());
        }
        let keys: HashSet<_> = records.iter().map(|r| r.key.as_str()).collect();
        let mut wanted = HashMap::<&str, HashSet<String>>::new();
        for record in &records {
            for c in &record.list {
                if let Some(sid) = c.store.as_deref().filter(|sid| !sid.is_empty()) {
                    wanted.entry(sid).or_default().insert(format!("refs/kesher/{}/{}", record.key, c.id));
                }
            }
        }
        for (sid, path) in self.shared() {
            let Some(refs) = wanted.get(sid.as_str()) else {
                remove(&path)?;
                continue;
            };
            for (name, file) in children(&path).unwrap_or_default() {
                if name.strip_prefix("index-").is_some_and(|key| !keys.contains(key)) && metadata(&file).is_ok_and(|m| !m.is_dir()) {
                    remove(&file)?;
                }
            }
            let mut stale = false;
            for name in git.refs(&path).unwrap_or_default() {
                if name.starts_with("refs/kesher/") && !refs.contains(&name) {
                    stale = true;
                    let _ = git.delete_ref(&path, &name);
                }
            }
            if (stale || touched.contains(&sid)) && can_pack() && metadata(&path.join("HEAD")).is_ok() && git.repack(&path).is_ok() {
                let _ = git.prune(&path, &self.prune_expire);
            }
        }
        Ok(())
    }

    fn records(&self) -> (Vec<Record>, bool) {
        let files = match children_under(&self.dir, "conv") {
            Ok(files) => files,
            Err(e) => return (Vec::new(), e.kind() == io::ErrorKind::NotFound),
        };
        let mut complete = true;
        let records = files.into_iter().filter_map(|(name, path)| {
            let key = name.strip_suffix(".json")?;
            match Record::read(key, path) {
                Some(record) => Some(record),
                None => { complete = false; None }
            }
        }).collect();
        (records, complete)
    }

    fn shared(&self) -> Vec<(String, PathBuf)> {
        entries(&self.dir, "shared", ".git").into_iter().map(|(name, path)| (name[..name.len() - 4].to_owned(), path)).collect()
    }

    fn legacy(&self) -> Vec<(PathBuf, f64)> {
        entries(&self.dir, "", ".git").into_iter().map(|(_, path)| {
            let at = metadata(&path.join("kesher-checkpoints.json")).and_then(|m| m.modified())
                .or_else(|_| metadata(&path).and_then(|m| m.modified())).map_or(0.0, system_ms);
            (path, at)
        }).collect()
    }
}

struct Record {
    key: String,
    path: PathBuf,
    list: Vec<Checkpoint>,
    value: Value,
}

impl Record {
    fn read(key: &str, path: PathBuf) -> Option<Self> {
        if !metadata(&path).ok()?.is_file() {
            return None;
        }
        let value = Value::parse(&fs::read_to_string(&path).ok()?)?;
        let Value::Arr(items) = value.get("list")? else { return None };
        let list = items.iter().map(|item| {
            let text = |key| item.get(key).and_then(Value::as_str).map(str::to_owned);
            let store = match item.get("store") {
                None | Some(Value::Null) => None,
                Some(value) => Some(value.as_str()?.to_owned()),
            };
            Some(Checkpoint { id: text("id")?, label: text("label")?, at: text("at")?, files: item.get("files").and_then(Value::as_f64).unwrap_or_default() as usize, store })
        }).collect::<Option<_>>()?;
        Some(Self { key: key.to_owned(), path, list, value })
    }

    fn save(&mut self, keep: Vec<bool>) -> io::Result<()> {
        let Value::Obj(fields) = &mut self.value else { unreachable!() };
        let Some((_, Value::Arr(items))) = fields.iter_mut().find(|(key, _)| key == "list") else { unreachable!() };
        let mut keep = keep.into_iter();
        items.retain(|_| keep.next().unwrap_or(false));
        items.drain(..items.len().saturating_sub(200));
        let next = self.path.with_extension("json.upkeep.tmp");
        let mut file = OpenOptions::new().write(true).create_new(true).open(&next)?;
        let written = file.write_all(self.value.write().as_bytes());
        drop(file);
        let result = written.and_then(|()| fs::rename(&next, &self.path));
        if result.is_err() {
            let _ = fs::remove_file(next);
        }
        result
    }
}

fn checkpoint_time(c: &Checkpoint) -> f64 {
    iso_ms(c.at.as_bytes()).unwrap_or(f64::NAN)
}

fn base_key(key: &str) -> &str {
    let hex = |suffix: &str| suffix.len() == 10 && suffix.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    key.rsplit_once("-g").filter(|(_, suffix)| hex(suffix)).map_or(key, |(base, _)| base)
}

fn system_ms(time: SystemTime) -> f64 {
    time.duration_since(UNIX_EPOCH).map_or_else(|e| -e.duration().as_secs_f64() * 1000.0, |d| d.as_secs_f64() * 1000.0)
}

fn metadata(path: &Path) -> io::Result<Metadata> {
    let info = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    let reparse = {
        use std::os::windows::fs::MetadataExt;
        info.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let reparse = false;
    if reparse || info.is_symlink() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "Checkpoint upkeep does not follow links"));
    }
    Ok(info)
}

fn children(dir: &Path) -> io::Result<Vec<(String, PathBuf)>> {
    if !metadata(dir)?.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotADirectory, "Expected a checkpoint directory"));
    }
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if let Ok(name) = entry.file_name().into_string() {
            files.push((name, entry.path()));
        }
    }
    files.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    Ok(files)
}

fn children_under(root: &Path, sub: &str) -> io::Result<Vec<(String, PathBuf)>> {
    metadata(root)?;
    if sub.is_empty() { children(root) } else { children(&root.join(sub)) }
}

fn entries(root: &Path, sub: &str, suffix: &str) -> Vec<(String, PathBuf)> {
    children_under(root, sub).unwrap_or_default().into_iter()
        .filter(|(name, path)| name.ends_with(suffix) && metadata(path).is_ok()).collect()
}

fn remove(path: &Path) -> io::Result<()> {
    match metadata(path) {
        Ok(info) if info.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::InvalidData) => Ok(()),
        Err(e) => Err(e),
    }
}

fn tree_size(path: &Path) -> u64 {
    match metadata(path) {
        Ok(info) if info.is_dir() => children(path).unwrap_or_default().iter().map(|(_, path)| tree_size(path)).sum(),
        Ok(info) => info.len(),
        Err(_) => 0,
    }
}
