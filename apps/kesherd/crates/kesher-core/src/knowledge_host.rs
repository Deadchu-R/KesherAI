//! The real index host (W-7): what keeps the knowledge bases' indexes while kesherd owns them, over
//! [`knowledge_index`](crate::knowledge_index). It holds the knowledge folder, saves and removes bases, watches their
//! folders and indexes what is due, one pass at a time. It does what `Knowledge` in packages/core/src/knowledge.ts does
//! between its routes and its indexer.
//!
//! **Not wired: nothing makes one yet**, and the app stays the one indexer. Before a switch uses it, the app must have
//! stopped indexing: [`IndexHost::open`] deletes generations no manifest names.
//!
//! It opens no connection: web pages are read only through a [`WebPages`] the caller gives, and without one a base's
//! pages stay as they are. It starts no thread: the caller calls [`IndexHost::tick`] every few seconds.
//!
//! Left to the app, as in the indexer: checkpoints (`<id>.part.json`; such a base and its files are left alone),
//! indexes in an old format, PDF and Word files.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::json::Value;
use crate::knowledge_index::bases::{self, Input, Refused, Watcher};
use crate::knowledge_index::{read_bases, store, Base, Embedder, Hit, Knowledge, Reindexed, Status, WebPages};
use crate::tools_api::DocumentReader;

/// Reads documents, from any thread.
pub type Documents = Arc<dyn DocumentReader + Send + Sync>;
/// An embedding model, from any thread.
pub type Model = Arc<dyn Embedder + Send + Sync>;
/// A reader of web pages, from any thread.
pub type Pages = Arc<dyn WebPages + Send + Sync>;

/// A base and how its index is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    /// The base.
    pub base: Base,
    /// Its counts.
    pub status: Status,
    /// A pass over it is running.
    pub indexing: bool,
}

#[derive(Default)]
struct State {
    watcher: Watcher,
    /// Bases to index, in the order they were asked for.
    queue: Vec<String>,
    indexing: HashSet<String>,
    /// Every base is brought up to date at the first search, not at the start: no model loads before it is used.
    searched: bool,
}

impl State {
    fn ask(&mut self, id: &str) {
        if !self.queue.iter().any(|q| q == id) {
            self.queue.push(id.to_string());
        }
    }
}

/// The knowledge bases kesherd keeps.
pub struct IndexHost {
    dir: PathBuf,
    documents: Documents,
    model: Option<Model>,
    web: Option<Pages>,
    state: Mutex<State>,
    /// One pass at a time, so two never write the same generation.
    pass: Mutex<()>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl IndexHost {
    /// Opens the knowledge folder in the app's data folder: removes the generations a stopped pass left and watches the
    /// bases' folders. Nothing is indexed and nothing is created.
    pub fn open(data: &Path, documents: Documents, model: Option<Model>, web: Option<Pages>) -> IndexHost {
        let dir = data.join("knowledge");
        let mut state = State::default();
        for base in read_bases(&dir) {
            // A checkpoint names a generation the app can resume: nothing of that base is removed.
            if !dir.join(format!("{}.part.json", base.id)).exists() {
                if let Some(m) = store::read_manifest(&dir, &base.id) {
                    store::remove_other_generations(&dir, &base.id, m.gen);
                }
            }
            state.watcher.watch(&base);
        }
        IndexHost { dir, documents, model, web, state: Mutex::new(state), pass: Mutex::new(()) }
    }

    /// The knowledge folder.
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn knowledge(&self) -> Knowledge<'_> {
        Knowledge {
            dir: &self.dir,
            documents: self.documents.as_ref(),
            embedder: self.model.as_deref().map(|m| m as &dyn Embedder),
            web: self.web.as_deref().map(|w| w as &dyn WebPages),
        }
    }

    fn base(&self, id: &str) -> Option<Base> {
        read_bases(&self.dir).into_iter().find(|b| b.id == id)
    }

    /// The bases with their status.
    pub fn list(&self) -> Vec<Listed> {
        let indexing = lock(&self.state).indexing.clone();
        let knowledge = self.knowledge();
        read_bases(&self.dir).into_iter().map(|base| Listed { status: knowledge.status(&base), indexing: indexing.contains(&base.id), base }).collect()
    }

    /// Creates or changes a base, watches its folders and asks for a pass over it. Gives the base as saved.
    ///
    /// `now` is the time in milliseconds.
    pub fn save(&self, input: &Input, now: f64) -> Result<Value, Refused> {
        let saved = bases::save(&self.dir, input, bases::new_id, now)?;
        if let Some(base) = saved.get("id").and_then(Value::as_str).and_then(|id| self.base(id)) {
            let mut state = lock(&self.state);
            state.watcher.watch(&base);
            state.ask(&base.id);
        }
        Ok(saved)
    }

    /// Deletes a base and its index (never the documents). An id that is no base's changes nothing.
    pub fn remove(&self, id: &str) -> Result<(), Refused> {
        if self.base(id).is_none() {
            return Ok(());
        }
        {
            let mut state = lock(&self.state);
            state.watcher.unwatch(id);
            state.queue.retain(|q| q != id);
        }
        bases::remove(&self.dir, id)
    }

    /// Asks for a pass over a base at the next [`tick`](IndexHost::tick).
    pub fn ask(&self, id: &str) {
        lock(&self.state).ask(id);
    }

    /// Brings a base's index up to date now; `None` when there is no such base.
    pub fn reindex(&self, id: &str) -> Option<Reindexed> {
        let _one = lock(&self.pass);
        let base = self.base(id)?;
        lock(&self.state).indexing.insert(base.id.clone());
        let done = bases::reindex_kept(&self.knowledge(), &base);
        lock(&self.state).indexing.remove(&base.id);
        Some(done)
    }

    /// Indexes the bases asked for and those whose folders changed and then settled, one at a time. Gives what each
    /// pass did.
    pub fn tick(&self, now: f64) -> Vec<(String, Reindexed)> {
        let due = {
            let mut state = lock(&self.state);
            for id in state.watcher.poll(now) {
                state.ask(&id);
            }
            std::mem::take(&mut state.queue)
        };
        due.into_iter().filter_map(|id| self.reindex(&id).map(|done| (id, done))).collect()
    }

    /// Searches one base (by name or id), or all. The first search asks for a pass over every base; it does not wait
    /// for it.
    pub fn search(&self, query: &str, base: Option<&str>, k: usize) -> Vec<Hit> {
        {
            let mut state = lock(&self.state);
            if !state.searched {
                state.searched = true;
                for b in read_bases(&self.dir) {
                    state.ask(&b.id);
                }
            }
        }
        self.knowledge().search(query, base, k)
    }
}
