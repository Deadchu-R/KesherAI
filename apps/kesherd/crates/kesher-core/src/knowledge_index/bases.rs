//! Saving and removing bases, and watching their folders (SD1.2): that part of the TypeScript's `knowledge.ts`.
//! Library only: nothing calls it yet.
//!
//! Removing deletes only files that are directly in the knowledge folder, never the documents.
//!
//! The TypeScript watches with `fs.watch`; kesherd has no such library, so [`Watcher::poll`] compares the files the
//! index would read (names, times, sizes) with what was there before. The caller polls every few seconds and indexes
//! the bases it gives.

use std::collections::hash_map::RandomState;
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, Hasher};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use kesher_base::{date, js};

use super::{read_bases, times, walk, Base, Knowledge, Reindexed};
use crate::json::Value;

/// The refusal of a base with no name (`POST /api/knowledge`, status 400).
pub const NO_NAME: &str = "Give the knowledge base a name.";

/// How long after the last change a watched base is due.
pub const SETTLE_MS: f64 = 5000.0;

/// One change of `bases.json` at a time.
static LIST: Mutex<()> = Mutex::new(());

/// What a save asks for.
#[derive(Debug, Clone, Default)]
pub struct Input {
    /// The base to change; a new one when absent or unknown.
    pub id: Option<String>,
    /// Its name.
    pub name: String,
    /// What it is for.
    pub description: Option<String>,
    /// Its folders; absent keeps the old ones.
    pub folders: Option<Vec<String>>,
    /// Its web pages; absent keeps the old ones.
    pub urls: Option<Vec<String>>,
}

/// Why a save or a removal did not happen.
#[derive(Debug)]
pub enum Refused {
    /// The base has no name ([`NO_NAME`]).
    NoName,
    /// `bases.json` is JSON but not a list; it is left as it is.
    NotAList,
    /// The disk.
    Io(io::Error),
}

impl From<io::Error> for Refused {
    fn from(e: io::Error) -> Refused {
        Refused::Io(e)
    }
}

/// A new base's id, in the form of a UUID. Not a secret: it only has to differ from the others.
pub fn new_id() -> String {
    let random = || RandomState::new().build_hasher().finish();
    let (a, b) = (random(), random());
    format!("{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}", a >> 32, (a >> 16) & 0xffff, a & 0xfff, 0x8000 | ((b >> 48) & 0x3fff), b & 0xffff_ffff_ffff)
}

/// The list as saved, with every member kept; empty when there is none or it is not JSON.
fn list(dir: &Path) -> Result<Vec<Value>, Refused> {
    match std::fs::read_to_string(dir.join("bases.json")).ok().and_then(|t| Value::parse(&t)) {
        Some(Value::Arr(items)) => Ok(items),
        Some(_) => Err(Refused::NotAList),
        None => Ok(Vec::new()),
    }
}

/// `JSON.stringify(value, null, 2)`.
fn pretty(value: &Value, indent: usize, out: &mut String) {
    let (open, close, members): (char, char, Vec<(Option<&str>, &Value)>) = match value {
        Value::Arr(a) if !a.is_empty() => ('[', ']', a.iter().map(|v| (None, v)).collect()),
        Value::Obj(o) if !o.is_empty() => ('{', '}', o.iter().map(|(k, v)| (Some(k.as_str()), v)).collect()),
        _ => return out.push_str(&value.write()),
    };
    out.push(open);
    for (i, (key, v)) in members.into_iter().enumerate() {
        out.push_str(if i == 0 { "\n" } else { ",\n" });
        out.push_str(&" ".repeat(indent + 2));
        if let Some(k) = key {
            out.push_str(&Value::text(k).write());
            out.push_str(": ");
        }
        pretty(v, indent + 2, out);
    }
    out.push('\n');
    out.push_str(&" ".repeat(indent));
    out.push(close);
}

fn write_list(dir: &Path, items: Vec<Value>) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let mut text = String::new();
    pretty(&Value::Arr(items), 0, &mut text);
    let tmp = dir.join(format!("bases.json.{}.tmp", std::process::id()));
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, dir.join("bases.json"))
}

fn id_of(base: &Value) -> Option<&str> {
    base.get("id").and_then(Value::as_str)
}

/// The values trimmed, the empty and repeated ones left out.
fn unique(values: impl IntoIterator<Item = String>) -> Vec<Value> {
    let mut seen = HashSet::new();
    values.into_iter().map(|v| js::trim(&v).to_string()).filter(|v| !v.is_empty() && seen.insert(v.clone())).map(Value::text).collect()
}

/// Creates or changes a base and gives it as saved. The caller then watches and indexes it.
///
/// `id` names a new base ([`new_id`]); `now` is the time in milliseconds.
pub fn save(dir: &Path, input: &Input, id: impl FnOnce() -> String, now: f64) -> Result<Value, Refused> {
    let name = js::trim(&input.name);
    if name.is_empty() {
        return Err(Refused::NoName);
    }
    let _one = LIST.lock().unwrap_or_else(PoisonError::into_inner);
    let mut items = list(dir)?;
    let at = input.id.as_deref().filter(|i| !i.is_empty()).and_then(|i| items.iter().position(|b| id_of(b) == Some(i)));
    let old = at.map(|at| &items[at]);
    let texts = |given: &Option<Vec<String>>, key: &str| match (given, old.and_then(|b| b.get(key))) {
        (Some(v), _) => v.clone(),
        (None, Some(Value::Arr(a))) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        _ => Vec::new(),
    };
    let kept = |key: &str| old.and_then(|b| b.get(key)).and_then(Value::as_str).map(str::to_string);
    let mut urls = unique(texts(&input.urls, "urls"));
    urls.retain(|u| u.as_str().is_some_and(|u| u.starts_with("http://") || u.starts_with("https://")));
    let mut base = vec![("id".to_string(), Value::text(kept("id").unwrap_or_else(id))), ("name".to_string(), Value::text(js::head(name, 80)))];
    if let Some(d) = input.description.as_deref().map(js::trim).filter(|d| !d.is_empty()) {
        base.push(("description".to_string(), Value::text(js::head(d, 300))));
    }
    base.push(("folders".to_string(), Value::Arr(unique(texts(&input.folders, "folders")))));
    base.push(("urls".to_string(), Value::Arr(urls)));
    base.push(("createdAt".to_string(), Value::text(kept("createdAt").unwrap_or_else(|| date::iso(now)))));
    let base = Value::Obj(base);
    match at {
        Some(at) => items[at] = base.clone(),
        None => items.push(base.clone()),
    }
    write_list(dir, items)?;
    Ok(base)
}

/// Deletes a base and its index (never the documents).
pub fn remove(dir: &Path, id: &str) -> Result<(), Refused> {
    let _one = LIST.lock().unwrap_or_else(PoisonError::into_inner);
    let mut items = list(dir)?;
    items.retain(|b| id_of(b) != Some(id));
    write_list(dir, items)?;
    remove_files(dir, id);
    Ok(())
}

/// Deletes `<id>.*` in the knowledge folder itself. An id that could name anything else deletes nothing, and the list
/// of bases stays even for an id `bases`.
fn remove_files(dir: &Path, id: &str) {
    if id.is_empty() || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') {
        return;
    }
    let prefix = format!("{id}.");
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let Ok(name) = e.file_name().into_string() else { continue };
        if name.starts_with(&prefix) && name != "bases.json" {
            // Not recursive: a folder stays, and a link goes without what it points to. One still open is left.
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// [`Knowledge::reindex`]; of a base removed while it was indexing, nothing stays.
pub fn reindex_kept(knowledge: &Knowledge<'_>, base: &Base) -> Reindexed {
    let done = knowledge.reindex(base);
    let _one = LIST.lock().unwrap_or_else(PoisonError::into_inner);
    if !read_bases(knowledge.dir).iter().any(|b| b.id == base.id) {
        remove_files(knowledge.dir, &base.id);
    }
    done
}

type Snapshot = Vec<(String, Option<(f64, u64)>)>;

fn snapshot(folder: &Path) -> Snapshot {
    let mut files = Vec::new();
    walk(folder, 0, &mut files);
    files.into_iter().map(|f| (f.clone(), times(&f))).collect()
}

#[derive(Debug)]
struct Watched {
    folders: Vec<(PathBuf, Snapshot)>,
    due: Option<f64>,
}

/// The watched folders of each base.
#[derive(Debug, Default)]
pub struct Watcher {
    bases: HashMap<String, Watched>,
}

impl Watcher {
    /// Watches a base's folders, in place of what was watched for it. A folder that is not there now is not watched:
    /// the index refreshes when the base is next indexed.
    pub fn watch(&mut self, base: &Base) {
        let folders = base.folders.iter().filter(|f| f.is_dir()).map(|f| (f.clone(), snapshot(f))).collect();
        self.bases.insert(base.id.clone(), Watched { folders, due: None });
    }

    /// Stops watching a base.
    pub fn unwatch(&mut self, id: &str) {
        self.bases.remove(id);
    }

    /// The bases to index now: something in their folders changed, and nothing since for [`SETTLE_MS`].
    pub fn poll(&mut self, now: f64) -> Vec<String> {
        let mut due = Vec::new();
        for (id, watched) in &mut self.bases {
            for (folder, before) in &mut watched.folders {
                let after = snapshot(folder);
                if after != *before {
                    *before = after;
                    watched.due = Some(now + SETTLE_MS);
                }
            }
            if watched.due.is_some_and(|at| at <= now) {
                watched.due = None;
                due.push(id.clone());
            }
        }
        due.sort();
        due
    }
}
