//! The file fallback of the history store (`FileHistoryStore` of packages/core/src/history-db.ts): one JSON file per
//! item under `<dir>/<kind>/`, the tombstones of removed items in `<dir>/deleted.json`, and a small index kept in
//! memory. Library only (no endpoint). Change both sides together.
//!
//! Where it differs: the gzip bytes are not zlib's (both sides read both), and the index is a `Vec` in insertion
//! order, as the TypeScript's `Map` is. A delete never leaves the folder it was given: an id with a path in it is
//! hex-escaped into the file name, as `fileNameOf` does.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::gzip::{gunzip, gzip};
use crate::json::{Value, Wire};
use crate::store::api::{HistoryChange, HistoryChangesPage, HistoryChangesQuery, HistoryItem, HistoryKind, HistoryQuery, HistoryStore, HistorySummary};
use crate::store::history::SqliteHistory;

/// `COMPRESS_ABOVE` of library.ts: a JSON text above this many UTF-16 units is gzip-compressed.
const COMPRESS_ABOVE: usize = 64 * 1024;
/// The most a file may unpack to.
const MAX_FILE: usize = 256 * 1024 * 1024;
/// The first 4 KB of text kept in the index for search.
const SEARCH_HEAD: usize = 4096;
/// The passage length of `snippetOf`.
const SNIPPET: usize = 160;

/// JavaScript's `\s`, which `trim` uses too.
fn js_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn trim_js(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// The number of UTF-16 units of a string, as JavaScript's `.length`.
fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `snippetOf`: the passage around the words, or the start. Positions count UTF-16 units, as JavaScript does.
pub fn snippet_of(text: &str, q: Option<&str>) -> String {
    let flat = text.split(js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let units: Vec<u16> = flat.encode_utf16().collect();
    let at = q.filter(|q| !q.is_empty()).and_then(|q| {
        let lower = flat.to_lowercase();
        lower.find(&q.to_lowercase()).map(|byte| lower[..byte].encode_utf16().count())
    });
    let start = at.map_or(0, |at| at.saturating_sub(50)).min(units.len());
    let end = (start + SNIPPET).min(units.len());
    let cut: String = char::decode_utf16(units[start..end].iter().copied()).filter_map(Result::ok).collect();
    if start > 0 {
        format!("…{cut}")
    } else {
        cut
    }
}

/// `clampLimit`: at most 200, at least 1, default 50 (a 0 counts as absent).
fn clamp_limit(limit: Option<usize>) -> usize {
    match limit {
        None | Some(0) => 50,
        Some(n) => n.clamp(1, 200),
    }
}

/// `pickPage`: oldest first, at most `limit`, stopping before the byte cap (one always goes).
fn pick_page(heads: Vec<ChangeHead>, query: &HistoryChangesQuery) -> (Vec<ChangeHead>, bool) {
    let limit = match query.limit {
        None | Some(0) => 200,
        Some(n) => n.clamp(1, 500),
    };
    let cap = match query.max_bytes {
        None | Some(0) => 1024 * 1024,
        Some(n) => n.clamp(64 * 1024, 4 * 1024 * 1024),
    };
    let mut picked = Vec::new();
    let mut bytes = 0usize;
    for head in heads {
        if picked.len() >= limit || (!picked.is_empty() && bytes + head.size > cap) {
            return (picked, true);
        }
        bytes += head.size + 64;
        picked.push(head);
    }
    (picked, false)
}

/// The head of a change before its text is read.
#[derive(Debug, Clone)]
struct ChangeHead {
    seq: u64,
    kind: HistoryKind,
    id: String,
    deleted: bool,
    size: usize,
}

/// One indexed item: the summary plus what search needs.
#[derive(Debug, Clone)]
struct Indexed {
    kind: HistoryKind,
    id: String,
    title: String,
    updated_at: String,
    snippet: String,
    meta: Option<Value>,
    search: String,
    seq: u64,
    size: usize,
}

/// A removed item, kept so its change travels.
#[derive(Debug, Clone)]
struct Tombstone {
    kind: HistoryKind,
    id: String,
    seq: u64,
}

/// A file name for an id: letters, digits, `.`, `_` and `-` kept, anything else hex-escaped (no path can be built).
pub fn file_name_of(id: &str) -> String {
    let mut units = Vec::new();
    for (i, unit) in id.encode_utf16().enumerate() {
        let keep = (unit < 128 && (unit as u8).is_ascii_alphanumeric()) || unit == b'_' as u16 || unit == b'-' as u16 || unit == b'.' as u16;
        if keep && !(i == 0 && unit == b'.' as u16) {
            units.push(unit);
        } else {
            units.push(b'%' as u16);
            for digit in format!("{:x}", unit).chars() {
                units.push(digit as u16);
            }
        }
    }
    format!("{}.json", String::from_utf16_lossy(&units))
}

/// The Node 20 backend: one JSON file per item under `<dir>/<kind>/` (with its change number), the tombstones of
/// removed items in `<dir>/deleted.json`, and a small index kept in memory.
#[derive(Debug)]
pub struct FileHistoryStore {
    dir: PathBuf,
    index: RefCell<Vec<Indexed>>,
    tombstones: RefCell<Vec<Tombstone>>,
    seq: Cell<u64>,
    loaded: Cell<bool>,
}

impl FileHistoryStore {
    /// The folder (`<data>/history`).
    pub fn new(dir: PathBuf) -> Self {
        FileHistoryStore { dir, index: RefCell::new(Vec::new()), tombstones: RefCell::new(Vec::new()), seq: Cell::new(0), loaded: Cell::new(false) }
    }

    /// The backend name, as the TypeScript's `backend` property.
    pub fn backend(&self) -> &'static str {
        "files"
    }

    fn path(&self, kind: HistoryKind, id: &str) -> PathBuf {
        self.dir.join(kind.as_str()).join(file_name_of(id))
    }

    /// Reads one item file, plain or gzip-compressed; `None` for anything unreadable or of another shape.
    fn read(path: &Path) -> Option<(HistoryItem, Option<u64>)> {
        let bytes = fs::read(path).ok()?;
        let bytes = if bytes.starts_with(&[0x1f, 0x8b]) { gunzip(&bytes, MAX_FILE)? } else { bytes };
        let value = Value::parse(std::str::from_utf8(&bytes).ok()?)?;
        let Value::Obj(members) = value else { return None };
        let kind = HistoryKind::from_value(members.iter().find(|(k, _)| k == "kind").map(|(_, v)| v)?)?;
        let id = members.iter().find(|(k, _)| k == "id").and_then(|(_, v)| v.as_str())?.to_string();
        let text = |key: &str| members.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_str()).unwrap_or_default().to_string();
        let seq = members.iter().find(|(k, _)| k == "seq").and_then(|(_, v)| v.as_f64()).map(|n| n as u64);
        Some((
            HistoryItem {
                kind,
                id,
                title: text("title"),
                updated_at: text("updatedAt"),
                text: text("text"),
                meta: members.iter().find(|(k, _)| k == "meta").map(|(_, v)| v.clone()),
            },
            seq,
        ))
    }

    fn write(&self, item: &HistoryItem, seq: u64) -> Result<(), String> {
        let mut members: Vec<(String, Value)> = match item.to_value() {
            Value::Obj(m) => m,
            _ => unreachable!("a record is an object"),
        };
        members.push(("seq".to_string(), Value::number(seq as f64)));
        let text = Value::Obj(members).write();
        let bytes = if utf16_len(&text) > COMPRESS_ABOVE { gzip(text.as_bytes()) } else { text.into_bytes() };
        fs::create_dir_all(self.dir.join(item.kind.as_str())).map_err(|e| format!("history: {e}"))?;
        fs::write(self.path(item.kind, &item.id), bytes).map_err(|e| format!("history: {e}"))
    }

    fn save_tombstones(&self) -> Result<(), String> {
        let value = Value::Arr(
            self.tombstones
                .borrow()
                .iter()
                .map(|t| {
                    Value::Obj(vec![
                        ("kind".to_string(), Value::text(t.kind.as_str())),
                        ("id".to_string(), Value::text(&t.id)),
                        ("seq".to_string(), Value::number(t.seq as f64)),
                    ])
                })
                .collect(),
        );
        fs::create_dir_all(&self.dir).map_err(|e| format!("history: {e}"))?;
        fs::write(self.dir.join("deleted.json"), value.write()).map_err(|e| format!("history: {e}"))
    }

    fn remember(&self, item: &HistoryItem, seq: u64) {
        // The index keeps the title and the first 4 KB of text for search; a full search reads nothing from disk.
        // The 4 KB is counted in UTF-16 units, as JavaScript's `slice` does.
        let head: String = char::decode_utf16(item.text.encode_utf16().take(SEARCH_HEAD).collect::<Vec<_>>()).filter_map(Result::ok).collect();
        let entry = Indexed {
            kind: item.kind,
            id: item.id.clone(),
            title: item.title.clone(),
            updated_at: item.updated_at.clone(),
            snippet: snippet_of(&item.text, None),
            meta: item.meta.clone(),
            search: format!("{}\n{}", item.title, head).to_lowercase(),
            seq,
            size: utf16_len(&item.text) + utf16_len(&item.title) + item.meta.as_ref().map_or(0, |m| utf16_len(&m.write())),
        };
        let mut index = self.index.borrow_mut();
        match index.iter_mut().find(|e| e.kind == item.kind && e.id == item.id) {
            Some(slot) => *slot = entry,
            None => index.push(entry),
        }
    }

    fn load(&self) -> Result<(), String> {
        if self.loaded.get() {
            return Ok(());
        }
        self.loaded.set(true);
        if let Ok(text) = fs::read_to_string(self.dir.join("deleted.json")) {
            if let Some(Value::Arr(dead)) = Value::parse(&text) {
                for t in dead {
                    if let (Some(kind), Some(id), Some(seq)) = (
                        t.get("kind").and_then(HistoryKind::from_value),
                        t.get("id").and_then(Value::as_str),
                        t.get("seq").and_then(Value::as_f64),
                    ) {
                        let mut tombstones = self.tombstones.borrow_mut();
                        tombstones.retain(|x| !(x.kind == kind && x.id == id));
                        tombstones.push(Tombstone { kind, id: id.to_string(), seq: seq as u64 });
                        drop(tombstones);
                        self.seq.set(self.seq.get().max(seq as u64));
                    }
                }
            }
        }
        let mut legacy: Vec<HistoryItem> = Vec::new();
        for kind in [HistoryKind::Chat, HistoryKind::Task, HistoryKind::Research] {
            let Ok(entries) = fs::read_dir(self.dir.join(kind.as_str())) else { continue };
            for entry in entries.flatten() {
                if entry.file_name().to_string_lossy().ends_with(".json") {
                    if let Some((item, seq)) = Self::read(&entry.path()) {
                        match seq {
                            Some(seq) => {
                                self.remember(&item, seq);
                                self.seq.set(self.seq.get().max(seq));
                            }
                            None => legacy.push(item),
                        }
                    }
                }
            }
        }
        // Items from before the change feed get numbers in the order they changed, written once into their files.
        legacy.sort_by(|a, b| a.updated_at.cmp(&b.updated_at));
        for item in legacy {
            let seq = self.seq.get() + 1;
            self.seq.set(seq);
            self.remember(&item, seq);
            let _ = self.write(&item, seq);
        }
        Ok(())
    }
}

impl HistoryStore for FileHistoryStore {
    fn put(&mut self, item: HistoryItem) -> Result<(), String> {
        self.load()?;
        let seq = self.seq.get() + 1;
        self.seq.set(seq);
        self.write(&item, seq)?;
        self.remember(&item, seq);
        if self.tombstones.borrow().iter().any(|t| t.kind == item.kind && t.id == item.id) {
            self.tombstones.borrow_mut().retain(|t| !(t.kind == item.kind && t.id == item.id));
            self.save_tombstones()?;
        }
        Ok(())
    }

    fn remove(&mut self, kind: HistoryKind, id: &str) -> Result<(), String> {
        self.load()?;
        if self.index.borrow().iter().position(|e| e.kind == kind && e.id == id).is_none() {
            return Ok(());
        }
        self.index.borrow_mut().retain(|e| !(e.kind == kind && e.id == id));
        let seq = self.seq.get() + 1;
        self.seq.set(seq);
        let mut tombstones = self.tombstones.borrow_mut();
        tombstones.retain(|t| !(t.kind == kind && t.id == id));
        tombstones.push(Tombstone { kind, id: id.to_string(), seq });
        drop(tombstones);
        let _ = fs::remove_file(self.path(kind, id));
        self.save_tombstones()
    }

    fn get(&self, kind: HistoryKind, id: &str) -> Result<Option<HistoryItem>, String> {
        self.load()?;
        // The index is checked first, as in the TypeScript; the file is read fresh.
        if !self.index.borrow().iter().any(|e| e.kind == kind && e.id == id) {
            return Ok(None);
        }
        Ok(Self::read(&self.path(kind, id)).map(|(item, _)| item))
    }

    fn list(&self, query: &HistoryQuery) -> Result<Vec<HistorySummary>, String> {
        self.load()?;
        let q = query.q.as_deref().map(|s| trim_js(s).to_lowercase()).filter(|s| !s.is_empty());
        let mut found: Vec<Indexed> = self
            .index
            .borrow()
            .iter()
            .filter(|s| query.kind.is_none_or(|k| k == s.kind))
            .filter(|s| query.before.as_ref().is_none_or(|b| s.updated_at.as_str() < b.as_str()))
            .filter(|s| q.as_ref().is_none_or(|q| s.search.contains(q.as_str())))
            .cloned()
            .collect();
        found.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(found
            .into_iter()
            .take(clamp_limit(query.limit))
            .map(|s| HistorySummary {
                kind: s.kind,
                id: s.id,
                title: s.title,
                updated_at: s.updated_at,
                snippet: q.as_deref().map_or_else(|| s.snippet, |q| snippet_of(&s.search, Some(q))),
                meta: s.meta,
            })
            .collect())
    }

    fn stamps(&self, kind: HistoryKind) -> Result<BTreeMap<String, String>, String> {
        self.load()?;
        Ok(self.index.borrow().iter().filter(|s| s.kind == kind).map(|s| (s.id.clone(), s.updated_at.clone())).collect())
    }

    fn changes(&self, query: &HistoryChangesQuery) -> Result<HistoryChangesPage, String> {
        self.load()?;
        let since = query.since;
        let mut heads: Vec<ChangeHead> = self
            .index
            .borrow()
            .iter()
            .filter(|s| s.seq > since)
            .map(|s| ChangeHead { seq: s.seq, kind: s.kind, id: s.id.clone(), deleted: false, size: s.size })
            .chain(
                self.tombstones
                    .borrow()
                    .iter()
                    .filter(|t| t.seq > since)
                    .map(|t| ChangeHead { seq: t.seq, kind: t.kind, id: t.id.clone(), deleted: true, size: 0 }),
            )
            .collect();
        heads.sort_by_key(|h| h.seq);
        let (picked, more) = pick_page(heads.into_iter().take(501).collect(), query);
        let mut out = Vec::new();
        for h in &picked {
            if h.deleted {
                out.push(HistoryChange { seq: h.seq as f64, kind: h.kind, id: h.id.clone(), deleted: Some(true), item: None });
            } else if let Some(item) = Self::read(&self.path(h.kind, &h.id)).map(|(item, _)| item) {
                out.push(HistoryChange { seq: h.seq as f64, kind: h.kind, id: h.id.clone(), deleted: None, item: Some(item) });
            }
        }
        Ok(HistoryChangesPage {
            changes: out,
            next: picked.last().map_or(since as f64, |h| h.seq as f64),
            more,
            last: self.seq.get() as f64,
        })
    }
}

/// Which store `openHistoryStore` picks: `history.db` when the runtime has SQLite, else the `history/` folder.
pub enum HistoryStoreChoice {
    /// The SQLite store.
    Sqlite(SqliteHistory),
    /// The file fallback.
    Files(FileHistoryStore),
}

impl HistoryStoreChoice {
    /// The backend name, as the TypeScript's `backend` property.
    pub fn backend(&self) -> &'static str {
        match self {
            HistoryStoreChoice::Sqlite(_) => "sqlite",
            HistoryStoreChoice::Files(_) => "files",
        }
    }
}

/// Opens the PC's history: `history.db` when `sqlite` says the runtime has it, else the `history/` folder.
pub fn open_history_store(root: &Path, sqlite: bool) -> Result<HistoryStoreChoice, String> {
    if sqlite {
        SqliteHistory::open(&root.join("history.db")).map(HistoryStoreChoice::Sqlite)
    } else {
        Ok(HistoryStoreChoice::Files(FileHistoryStore::new(root.join("history"))))
    }
}
