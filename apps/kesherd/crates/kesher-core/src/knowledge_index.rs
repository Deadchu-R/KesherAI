//! The knowledge bases' indexer and search (SD1.2): the TypeScript's `knowledge.ts` and the writing half of
//! `knowledge-store.ts`. It writes the index the app writes (format 2: `<id>.<gen>.idx`, `<id>.<gen>.vec`,
//! `<id>.man.json`), and searches it by words and, with an embedding model, by meaning. Library only: nothing calls it
//! yet, and the app stays the one indexer until the switch.
//!
//! - [`text`]: a page cut into passages, and a web page as text.
//! - [`rank`]: BM25, shared with `/store/knowledge-search`.
//! - [`store`]: the index on disk.
//!
//! **It opens no connection.** A base's web addresses are read only through [`WebPages`], which the caller gives: the
//! app's guarded fetch, where a home-network address is blocked until the owner allows it. kesherd has no
//! implementation of its own.
//!
//! An index in an old format is moved to the new one first, and a long pass saves checkpoints and goes on from the last
//! one ([`resume`]), as the app does.
//!
//! Left to the app (a base that needs one of these is not written, [`Reindexed::LeftToApp`]): PDF and Word files and
//! web pages that are PDFs. Also not here: describing pictures (their entries are kept as they are) and watching the
//! folders ([`bases::Watcher`]).

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};

use kesher_base::{date, js};

use crate::json::Value;
use crate::tools_api::DocumentReader;

pub mod bases;
pub mod rank;
pub mod resume;
pub mod store;
pub mod text;

use store::{Entry, Manifest, Passage, Writer};

/// A knowledge base, as `bases.json` holds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Base {
    /// Its id (also its files' names).
    pub id: String,
    /// Its name.
    pub name: String,
    /// The folders it indexes.
    pub folders: Vec<PathBuf>,
    /// The web pages it indexes.
    pub urls: Vec<String>,
}

/// What a text is embedded as.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A question.
    Query,
    /// A passage.
    Doc,
}

/// An embedding model.
pub trait Embedder {
    /// The model's id (vectors are made again when it changes).
    fn id(&self) -> String;
    /// One vector per text.
    fn embed(&self, texts: &[&str], kind: Kind) -> Result<Vec<Vec<f64>>, String>;
}

/// A page that answered with success.
#[derive(Debug, Clone)]
pub struct WebPage {
    /// Its `content-type`.
    pub content_type: String,
    /// Its bytes.
    pub body: Vec<u8>,
}

/// Reads a base's web address. The one that implements it must refuse home-network addresses the owner has not
/// allowed, on every redirect.
pub trait WebPages {
    /// The page; `None` when it cannot be read now (the old copy stays).
    fn fetch(&self, url: &str) -> Option<WebPage>;
}

/// What a pass over a base did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reindexed {
    /// A new generation was written.
    Written,
    /// Nothing changed.
    Unchanged,
    /// Something here only the app can do; the index is as it was.
    LeftToApp,
    /// The pass failed; the index is as it was, with the error to show.
    Failed(String),
}

/// A base's counts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Status {
    /// Files and pages indexed.
    pub files: usize,
    /// Passages.
    pub passages: usize,
    /// Passages with a vector of the active model.
    pub embedded: usize,
    /// The last pass's error.
    pub error: Option<String>,
}

/// A search result.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    /// The base's name.
    pub base: String,
    /// The file (relative to its folder) or the page's address.
    pub source: String,
    /// The page or part, from 1.
    pub page: f64,
    /// The passage.
    pub text: String,
    /// Higher is better.
    pub score: f64,
}

const DOC_EXT: [&str; 30] = [".pdf", ".docx", ".xlsx", ".pptx", ".md", ".markdown", ".txt", ".csv", ".html", ".htm", ".json", ".rtf", ".cs", ".ts", ".js", ".py", ".cpp", ".h", ".hpp", ".rst", ".mdx", ".gd", ".java", ".go", ".rs", ".yaml", ".yml", ".xml", ".ini", ".log"];
const PIC_EXT: [&str; 4] = [".png", ".jpg", ".jpeg", ".webp"];
const SKIP_DIRS: [&str; 15] = ["node_modules", ".git", "Library", "Temp", "obj", "bin", "Binaries", "Intermediate", "DerivedDataCache", "Saved", "dist", "build", ".venv", "venv", "__pycache__"];
const MAX_FILE: u64 = 60 * 1024 * 1024;
const DAY_MS: f64 = 24.0 * 3_600_000.0;

fn extension(path: &str) -> String {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    name.rfind('.').filter(|&at| at > 0).map_or_else(String::new, |at| name[at..].to_string())
}

/// The files of a folder the index reads, in name order, links left out.
fn walk(dir: &Path, depth: usize, out: &mut Vec<String>) {
    if depth > 15 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(std::fs::DirEntry::file_name);
    for e in entries {
        let Ok(name) = e.file_name().into_string() else { continue };
        let Ok(kind) = e.file_type() else { continue };
        if name.starts_with('.') {
            continue;
        }
        if kind.is_dir() {
            if !SKIP_DIRS.contains(&name.as_str()) {
                walk(&e.path(), depth + 1, out);
            }
        } else if kind.is_file() {
            let ext = extension(&name).to_lowercase();
            if DOC_EXT.contains(&ext.as_str()) || PIC_EXT.contains(&ext.as_str()) {
                out.extend(e.path().into_os_string().into_string());
            }
        }
    }
}

/// A file's time of change in milliseconds and its size, as Node gives them.
fn times(path: &str) -> Option<(f64, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let since = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some((since.as_secs() as f64 * 1e3 + f64::from(since.subsec_nanos()) / 1e6, meta.len()))
}

/// The bases saved in the knowledge folder; none when the list cannot be read.
pub fn read_bases(dir: &Path) -> Vec<Base> {
    let Some(Value::Arr(items)) = std::fs::read_to_string(dir.join("bases.json")).ok().and_then(|t| Value::parse(&t)) else { return Vec::new() };
    let texts = |v: Option<&Value>| match v {
        Some(Value::Arr(a)) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        _ => Vec::<String>::new(),
    };
    items
        .iter()
        .filter_map(|b| {
            let id = b.get("id")?.as_str()?;
            // The id names files: nothing that could leave the folder.
            (!id.is_empty() && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')).then(|| Base { id: id.to_string(), name: b.get("name").and_then(Value::as_str).unwrap_or_default().to_string(), folders: texts(b.get("folders")).into_iter().map(PathBuf::from).collect(), urls: texts(b.get("urls")) })
        })
        .collect()
}

/// The knowledge folder and what reading it takes.
pub struct Knowledge<'a> {
    /// The knowledge folder in KesherAI's data.
    pub dir: &'a Path,
    /// Reads documents.
    pub documents: &'a dyn DocumentReader,
    /// Search by meaning, when a model for it is set.
    pub embedder: Option<&'a dyn Embedder>,
    /// Reads web addresses; `None` keeps the pages as they are.
    pub web: Option<&'a dyn WebPages>,
}

/// Why a pass stopped before its end.
enum Stop {
    LeftToApp,
    Failed(String),
}

impl From<io::Error> for Stop {
    fn from(e: io::Error) -> Stop {
        Stop::Failed(e.to_string())
    }
}

struct Waiting {
    key: String,
    mtime: f64,
    size: u64,
    passages: Vec<Passage>,
}

/// One pass: files wait until enough passages need vectors for full batches of 16.
struct Pass<'a> {
    embedder: Option<&'a dyn Embedder>,
    old: store::Reader,
    writer: Writer,
    queue: Vec<Waiting>,
    missing: usize,
    /// Files and pages a stopped run already wrote, by key, with their time and size then.
    resumed: HashMap<String, (f64, u64)>,
}

impl Pass<'_> {
    fn flush(&mut self) -> Result<(), Stop> {
        if let Some(e) = self.embedder {
            let mut todo: Vec<&mut Passage> = self.queue.iter_mut().flat_map(|f| f.passages.iter_mut()).filter(|p| p.vec.is_none()).collect();
            for batch in todo.chunks_mut(16) {
                let texts: Vec<&str> = batch.iter().map(|p| p.text.as_str()).collect();
                let vectors = e.embed(&texts, Kind::Doc).map_err(Stop::Failed)?;
                for (i, p) in batch.iter_mut().enumerate() {
                    p.vec = Some(rank::normalize(vectors.get(i).map_or(&[][..], Vec::as_slice)));
                }
            }
        }
        for f in self.queue.drain(..) {
            self.writer.add(&f.key, f.mtime, f.size, &f.passages)?;
        }
        self.missing = 0;
        if let Some(e) = self.embedder {
            if self.writer.since_checkpoint() >= resume::CHECKPOINT_VECTORS {
                self.writer.checkpoint(Some(&e.id()))?;
            }
        }
        Ok(())
    }

    fn put(&mut self, key: &str, mtime: f64, size: u64, passages: Vec<Passage>) -> Result<(), Stop> {
        if self.embedder.is_some() {
            self.missing += passages.iter().filter(|p| p.vec.is_none()).count();
        }
        self.queue.push(Waiting { key: key.to_string(), mtime, size, passages });
        if self.missing >= 64 || self.queue.len() >= 64 {
            self.flush()?;
        }
        Ok(())
    }

    /// Copies a file's entry from the current generation, with its vectors when they are still good.
    fn keep(&mut self, key: &str) -> Result<(), Stop> {
        let Some((entry, passages)) = self.old.with_vectors(key) else { return Ok(()) };
        self.put(key, entry.mtime, entry.size, passages)
    }
}

fn passage(source: &str, page: usize, text: String) -> Passage {
    Passage { source: source.to_string(), page: page as f64, text, vec: None }
}

impl Knowledge<'_> {
    fn needs_write(&self, base: &Base, m: &Manifest, same_model: bool) -> bool {
        if m.error.is_some() || !same_model || (self.embedder.is_some() && m.files.iter().any(|(_, f)| f.nvec < f.n)) {
            return true;
        }
        let indexed = m.by_key();
        let mut found = 0;
        let mut seen = HashSet::new();
        for folder in &base.folders {
            let mut files = Vec::new();
            walk(folder, 0, &mut files);
            for file in files {
                if !seen.insert(file.clone()) {
                    continue;
                }
                let old = indexed.get(file.as_str());
                found += usize::from(old.is_some());
                let Some((mtime, size)) = times(&file) else { continue };
                // A picture cannot be described here: it changes nothing.
                if size > MAX_FILE || old.is_some_and(|o| o.mtime == mtime && o.size == size) || PIC_EXT.contains(&extension(&file).to_lowercase().as_str()) {
                    continue;
                }
                return true;
            }
        }
        for url in &base.urls {
            if !seen.insert(url.clone()) {
                continue;
            }
            match indexed.get(url.as_str()) {
                Some(old) if (date_now() - old.mtime) < DAY_MS => found += 1,
                _ => return true,
            }
        }
        found != m.files.len()
    }

    fn read(&self, pass: &mut Pass<'_>, base: &Base, m: &Manifest, now: f64) -> Result<(), Stop> {
        let indexed = m.by_key();
        let mut seen = HashSet::new();
        for folder in &base.folders {
            let mut files = Vec::new();
            walk(folder, 0, &mut files);
            for file in files {
                if !seen.insert(file.clone()) {
                    continue;
                }
                let old = indexed.get(file.as_str());
                let now_on_disk = times(&file);
                if let Some(&done) = pass.resumed.get(&file) {
                    if now_on_disk.is_none_or(|t| t == done) {
                        continue;
                    }
                    // Changed since the stopped run wrote it: written again, once.
                    pass.writer.forget(|k| k != file);
                }
                let changed = now_on_disk.filter(|&(mtime, size)| size <= MAX_FILE && !old.is_some_and(|o| o.mtime == mtime && o.size == size));
                let ext = extension(&file);
                let lower = ext.to_lowercase();
                let Some((mtime, size)) = changed.filter(|_| !PIC_EXT.contains(&lower.as_str())) else {
                    pass.keep(&file)?;
                    continue;
                };
                if matches!(lower.as_str(), ".pdf" | ".docx") {
                    return Err(Stop::LeftToApp);
                }
                let source = Path::new(&file).strip_prefix(folder).ok().and_then(Path::to_str).filter(|r| !r.is_empty()).unwrap_or(&file).to_string();
                // Unreadable: recorded with no passages, so it is not read again until it changes.
                let pages = std::fs::read(&file).ok().and_then(|data| self.documents.pages(&data, &file)).unwrap_or_default();
                let mut passages = Vec::new();
                for (i, page) in pages.iter().enumerate() {
                    let plain = if ext == ".html" || ext == ".htm" { text::html_to_text(page) } else { page.clone() };
                    passages.extend(text::passages_of(&plain, 1000).into_iter().map(|t| passage(&source, i + 1, t)));
                }
                pass.put(&file, mtime, size, passages)?;
            }
        }
        for url in &base.urls {
            if !seen.insert(url.clone()) || pass.resumed.contains_key(url) {
                continue;
            }
            // Web pages: once a day.
            let due = indexed.get(url.as_str()).is_none_or(|o| now - o.mtime >= DAY_MS);
            let Some(page) = self.web.filter(|_| due).and_then(|w| w.fetch(url)) else {
                pass.keep(url)?;
                continue;
            };
            if page.content_type.contains("pdf") {
                return Err(Stop::LeftToApp);
            }
            let body = String::from_utf8_lossy(&page.body);
            let plain = text::html_to_text(body.strip_prefix('\u{feff}').unwrap_or(&body));
            let passages = text::passages_of(&plain, 1000).into_iter().enumerate().map(|(i, t)| passage(url, i + 1, t)).collect();
            pass.put(url, now, js::len(&plain) as u64, passages)?;
        }
        pass.flush()?;
        // What the stopped run wrote and is gone from the base since is left out.
        if !pass.resumed.is_empty() {
            pass.writer.forget(|k| seen.contains(k));
        }
        Ok(())
    }

    /// Brings a base's index up to date in a new generation: unchanged files are copied, new and changed ones read,
    /// gone ones dropped.
    pub fn reindex(&self, base: &Base) -> Reindexed {
        let now = date_now();
        let m = match store::read_manifest(self.dir, &base.id) {
            Some(m) => m,
            None => match resume::migrate_legacy_index(self.dir, &base.id) {
                Ok(m) => m.unwrap_or_default(),
                Err(e) => return Reindexed::Failed(e.to_string()),
            },
        };
        let model = self.embedder.map(Embedder::id);
        // Vectors of another model mean nothing next to this one's: all made again.
        let same_model = model.is_none() || m.vec_model == model;
        if m.gen > 0 && !self.needs_write(base, &m, same_model) {
            return Reindexed::Unchanged;
        }
        // A run that stopped goes on from its last checkpoint instead of starting over.
        let resumed = Writer::resume(self.dir, &base.id, m.gen + 1, model.as_deref());
        let writer = match resumed.map_or_else(|| std::fs::create_dir_all(self.dir).and_then(|()| Writer::create(self.dir, &base.id, m.gen + 1)), Ok) {
            Ok(w) => w,
            Err(e) => return Reindexed::Failed(e.to_string()),
        };
        let resumed = writer.written().iter().map(|(k, e)| (k.clone(), (e.mtime, e.size))).collect();
        let mut pass = Pass { embedder: self.embedder, old: store::Reader::open(self.dir, &base.id, m.clone(), same_model), writer, queue: Vec::new(), missing: 0, resumed };
        let done = self.read(&mut pass, base, &m, now).and_then(|()| Ok(pass.writer.commit(model.or(m.vec_model.clone()), date::iso(now))?));
        match done {
            Ok(next) => {
                store::remove_other_generations(self.dir, &base.id, next.gen);
                Reindexed::Written
            }
            Err(stop) => {
                // With a checkpoint, the work up to it is kept for the next pass; without one, nothing is worth keeping.
                if !pass.writer.checkpointed() {
                    pass.writer.abort();
                }
                let Stop::Failed(error) = stop else { return Reindexed::LeftToApp };
                if m.gen > 0 {
                    // The base keeps its index; a manifest that cannot be written changes nothing.
                    let _ = store::write_manifest(self.dir, &base.id, &Manifest { error: Some(error.clone()), ..m });
                }
                Reindexed::Failed(error)
            }
        }
    }

    /// A base's counts.
    pub fn status(&self, base: &Base) -> Status {
        let m = store::read_manifest(self.dir, &base.id).unwrap_or_default();
        let sum = |f: fn(&Entry) -> usize| m.files.iter().map(|(_, e)| f(e)).sum::<usize>();
        let same = self.embedder.is_some_and(|e| m.vec_model == Some(e.id()));
        Status { files: m.files.len(), passages: sum(|e| e.n), embedded: if same { sum(|e| e.nvec) } else { 0 }, error: m.error }
    }

    /// Searches one base (by name or id), or all: by words and, with an embedding model, by meaning, joined by rank.
    pub fn search(&self, query: &str, base_name: Option<&str>, k: usize) -> Vec<Hit> {
        let pick = base_name.map(|n| js::trim(n).to_lowercase()).filter(|p| !p.is_empty());
        let bases: Vec<(Base, Manifest)> = read_bases(self.dir)
            .into_iter()
            .filter(|b| pick.as_ref().is_none_or(|p| &b.id == p || b.name.to_lowercase().contains(p.as_str())))
            .map(|b| {
                let m = store::read_manifest(self.dir, &b.id).unwrap_or_default();
                (b, m)
            })
            .collect();
        rank::search(self.dir, &bases, self.embedder, query, k)
    }
}

/// What the model is told for these hits (`search_knowledge`).
pub fn tool_text(query: &str, hits: &[Hit]) -> String {
    if hits.is_empty() {
        return format!("Nothing found for \"{query}\". Try other words or a synonym.");
    }
    hits.iter()
        .enumerate()
        .map(|(i, h)| {
            let web = h.source.starts_with("http:") || h.source.starts_with("https:");
            let page = if web { String::new() } else { format!(", p. {}", h.page) };
            format!("[{}] {}{page} ({})\n{}", i + 1, h.source, h.base, h.text)
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn date_now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}
