//! The Visual Scripting page with Unity closed (K137), as unity-cli.ts does it: the saved copy of a graph with the
//! waiting changes on top, the queue of changes and their undo and redo, and whether Unity saved the graph's file
//! since the copy was read: change them together (`tests/games_vs_ops.rs`). The same files. Not here: asking Unity,
//! and syncing the queue when it opens. Library only, no endpoint.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use super::bp_ops::{items, object, set, str_of, text};
use super::unity_cli::same_folder;
use super::unreal_bridge::{file_for, node_sig, slug};
use kesher_base::date::iso;
use super::vs_ops::apply_vs_ops;
use kesher_core::hash::sha256;
use kesher_core::json::Value;
use kesher_core::sessions_usage::iso_ms;

/// The engine's save counts when it is this much after the copy.
const SLACK_MS: f64 = 2000.0;

fn read_json(file: &Path) -> Option<Value> {
    Value::parse(&String::from_utf8_lossy(&fs::read(file).ok()?))
}

/// The project file a graph is saved in.
fn asset_file(folder: &str, path: &str) -> Option<PathBuf> {
    let file = path.split('#').next().unwrap_or(path);
    (file.starts_with("Assets/") && !file.split('/').any(|p| p == "..")).then(|| Path::new(folder).join(file))
}

/// Whether Unity saved the graph's file after a copy read at `saved_at`.
fn changed_since(folder: &str, path: &str, saved_at: &str) -> bool {
    let Some(base) = iso_ms(saved_at.as_bytes()) else { return false };
    let at = asset_file(folder, path).and_then(|f| fs::metadata(f).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok());
    at.is_some_and(|at| at.as_secs_f64() * 1000.0 > base + SLACK_MS)
}

/// Changes taken back with Undo, per `folder|path`: what Redo puts back.
pub type Redo = Vec<(String, Vec<Value>)>;

/// The saved graphs and the queue of one data folder.
pub struct UnityGraphs {
    dir: PathBuf,
    /// A new unique id.
    pub id: Box<dyn Fn() -> String>,
    /// The time now, milliseconds since 1970.
    pub now: Box<dyn Fn() -> f64>,
    /// Changes taken back with Undo, per project and graph.
    redo: Redo,
}

impl UnityGraphs {
    /// `dir` is `<data>/unity`.
    pub fn new(dir: PathBuf, id: Box<dyn Fn() -> String>, now: Box<dyn Fn() -> f64>) -> Self {
        Self { dir, id, now, redo: Vec::new() }
    }

    /// Starts with the changes taken back before (an endpoint makes one of these per request and keeps the stack).
    pub fn with_redo(mut self, redo: Redo) -> Self {
        self.redo = redo;
        self
    }

    /// The changes taken back, to keep for the next request.
    pub fn into_redo(self) -> Redo {
        self.redo
    }

    /// Where a project's copies are kept. `folder` is its full path.
    pub fn cache_dir(&self, folder: &str) -> PathBuf {
        let full: PathBuf = Path::new(folder).components().collect();
        let mut key = full.to_string_lossy().into_owned();
        if cfg!(windows) {
            key = key.to_lowercase();
        }
        let name = full.file_name().map_or_else(String::new, |n| n.to_string_lossy().into_owned());
        let mut name = slug(&name);
        name.truncate(60);
        self.dir.join(format!("{name}-{}", &sha256(key.as_bytes())[..12]))
    }

    fn saved(&self, folder: &str, path: &str) -> Option<Value> {
        read_json(&self.cache_dir(folder).join("graphs").join(file_for(path))).filter(|s| *s != Value::Null)
    }

    pub fn queue(&self) -> Vec<Value> {
        items(read_json(&self.dir.join("queue.json")).as_ref()).to_vec()
    }

    fn write_queue(&self, queue: Vec<Value>) -> Result<(), String> {
        fs::create_dir_all(&self.dir).and_then(|()| fs::write(self.dir.join("queue.json"), Value::Arr(queue).write())).map_err(|e| e.to_string())
    }

    fn mine(folder: &str, path: &str, q: &Value) -> bool {
        str_of(q, "kind").is_empty() && str_of(q, "path") == path && same_folder(str_of(q, "project"), folder)
    }

    fn waiting(&self, folder: &str, path: &str) -> Vec<Value> {
        self.queue().into_iter().filter(|q| Self::mine(folder, path, q)).collect()
    }

    /// The graph with the waiting changes applied, and how many there are.
    fn with_pending(&self, folder: &str, path: &str, mut graph: Value) -> (Value, usize) {
        let mine = self.waiting(folder, path);
        for q in &mine {
            graph = apply_vs_ops(&graph, str_of(q, "graph"), items(q.get("ops"))).0;
        }
        (graph, mine.len())
    }

    /// The saved copy of a graph to show without Unity; `None` when there is none, or Unity saved the file since.
    pub fn offline_graph(&self, folder: &str, path: &str) -> Option<Value> {
        let saved = self.saved(folder, path)?;
        let at = str_of(&saved, "savedAt");
        if changed_since(folder, path, at) {
            return None;
        }
        let (graph, pending) = self.with_pending(folder, path, saved.get("graph").cloned().unwrap_or(Value::Null));
        let mut out = vec![("graph", graph)];
        if pending > 0 {
            out.push(("pending", Value::number(pending as f64)));
        }
        out.extend([("offline", Value::Bool(true)), ("savedAt", text(at)), ("cached", Value::Bool(true))]);
        Some(object(out))
    }

    /// `checkSaved` with Unity closed: whether it saved the graph's file since the copy was read.
    pub fn check_saved(&self, folder: &str, path: &str) -> Value {
        let pending = Value::number(self.waiting(folder, path).len() as f64);
        let Some(saved) = self.saved(folder, path) else {
            return object(vec![("editor", Value::Bool(false)), ("same", Value::Bool(true)), ("pending", pending)]);
        };
        let at = str_of(&saved, "savedAt");
        let changed = changed_since(folder, path, at);
        let mut out = vec![("editor", Value::Bool(false)), ("same", Value::Bool(!changed))];
        if changed {
            out.push(("stale", Value::Bool(true)));
        }
        out.extend([("savedAt", text(at)), ("pending", pending)]);
        object(out)
    }

    /// The page's operations with an id on every node they add (`withTempIds`).
    fn with_temp_ids(&self, ops: &[Value]) -> Vec<Value> {
        super::unreal_pages::with_temp_ids(ops, &*self.id)
    }

    /// A change made on the page with Unity closed: tried on the copy shown; the operations that work are queued.
    pub fn enqueue_edit(&mut self, folder: &str, path: &str, graph: &str, ops: &[Value]) -> Result<Value, String> {
        let saved = self.saved(folder, path).ok_or("Open this graph once with Unity open (or press Sync now) so KesherAI has a copy to change.")?;
        let named = self.with_temp_ids(ops);
        let shown = self.with_pending(folder, path, saved.get("graph").cloned().unwrap_or(Value::Null)).0;
        let results = apply_vs_ops(&shown, graph, &named).1;
        let ok: Vec<Value> = named.into_iter().zip(&results).filter(|(_, r)| r.get("ok") == Some(&Value::Bool(true))).map(|(op, _)| op).collect();
        let (queued, failed) = (!ok.is_empty(), results.len() - ok.len());
        if queued {
            let mut item = object(Vec::new());
            if let Some(at) = saved.get("savedAt") {
                set(&mut item, "baseAt", at.clone());
            }
            set(&mut item, "baseSig", node_sig(saved.get("graph")));
            for (key, value) in [("project", text(folder)), ("path", text(path)), ("graph", text(graph)), ("ops", Value::Arr(ok)), ("request", text("Changed on the Visual Scripting page")), ("id", text((self.id)())), ("at", text(iso((self.now)())))] {
                set(&mut item, key, value);
            }
            let mut queue = self.queue();
            queue.push(item);
            self.write_queue(queue)?;
            let key = format!("{folder}|{path}");
            self.redo.retain(|r| r.0 != key);
        }
        Ok(object(vec![("queued", Value::Bool(queued)), ("results", Value::Arr(results)), ("failed", Value::number(failed as f64))]))
    }

    /// Undo (or redo) with Unity closed: takes back the graph's last waiting change, or puts the last one taken back
    /// again. Whether there was one.
    pub fn undo_queued(&mut self, folder: &str, path: &str, redo: bool) -> Result<bool, String> {
        let key = format!("{folder}|{path}");
        let at = self.redo.iter().position(|r| r.0 == key);
        let mut all = self.queue();
        if redo {
            let Some(back) = at.and_then(|i| self.redo[i].1.pop()) else { return Ok(false) };
            all.push(back);
        } else {
            let free = |q: &Value| matches!(q.get("clash"), None | Some(Value::Null)) && Self::mine(folder, path, q);
            let Some(i) = all.iter().rposition(free) else { return Ok(false) };
            let taken = all.remove(i);
            let i = at.unwrap_or_else(|| {
                self.redo.push((key, Vec::new()));
                self.redo.len() - 1
            });
            let stack = &mut self.redo[i].1;
            stack.push(taken);
            stack.drain(..stack.len().saturating_sub(50));
        }
        self.write_queue(all)?;
        Ok(true)
    }
}
