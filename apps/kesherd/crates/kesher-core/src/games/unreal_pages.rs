//! What the Blueprint page asks of the bridge (K141), as `list`, `graph`, `savedGraph`, `createBlueprint` and
//! `closeEditor` of unreal-bridge.ts: change them together. `tests/games_unreal_pages.rs` replays what the TypeScript
//! writes. Changes made with the editor closed are put on the saved copy ([`super::bp_ops`]), kept in the queue and
//! taken back with undo and redo, as `enqueueEdit` and `undoQueued` do (queue, undo and redo are `POST /v1/unreal-pages`).

use super::bp_ops::apply_bp_ops;
use super::unreal_bridge::{file_for, slug, UnrealBridge};
use super::unreal_tools::Bridge;
use crate::agent::code_intel::compare;
use crate::json::Value;

/// The plugin version that can close the editor.
const CLOSE_PLUGIN: &str = "0.1.33";

fn text(s: &str) -> Value {
    Value::Str(s.to_string())
}

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn blueprints(list: &Value) -> Vec<Value> {
    match list.get("blueprints") {
        Some(Value::Arr(all)) => all.clone(),
        _ => Vec::new(),
    }
}

/// The last part of an object path (`/Game/BP.BP` is `BP`).
fn short(path: &str) -> &str {
    path.rsplit('.').next().unwrap_or(path)
}

/// An empty event graph of a Blueprint that waits to be made.
fn starter(path: &str, name: &str, parent: &str) -> Value {
    let events = object(vec![("name", text("EventGraph")), ("kind", text("event")), ("nodes", Value::Arr(Vec::new()))]);
    object(vec![("path", text(path)), ("name", text(name)), ("parent", text(parent)), ("variables", Value::Arr(Vec::new())), ("graphs", Value::Arr(vec![events]))])
}

/// Sets a member of an object, keeping its place when it is there.
fn set(v: &mut Value, key: &str, value: Value) {
    if let Value::Obj(fields) = v {
        match fields.iter_mut().find(|f| f.0 == key) {
            Some(f) => f.1 = value,
            None => fields.push((key.to_string(), value)),
        }
    }
}

/// The page's operations with an id on every node they add, later references to it rewritten (`withTempIds`).
pub(super) fn with_temp_ids(ops: &[Value], id: &dyn Fn() -> String) -> Vec<Value> {
    let mut map: Vec<(String, String)> = Vec::new();
    let swap = |map: &[(String, String)], v: &Value| v.as_str().and_then(|s| map.iter().rev().find(|m| m.0 == s)).map_or_else(|| v.clone(), |m| text(&m.1));
    ops.iter()
        .map(|raw| {
            let mut op = if *raw == Value::Null { object(Vec::new()) } else { raw.clone() };
            if word(&op, "op") == "add" {
                let new = format!("new-{}", id().chars().take(8).collect::<String>());
                if !word(&op, "ref").is_empty() {
                    map.push((word(&op, "ref").to_string(), new.clone()));
                }
                set(&mut op, "ref", text(&new));
                set(&mut op, "id", text(&new));
            }
            if let Some(node) = op.get("node").map(|n| swap(&map, n)) {
                set(&mut op, "node", node);
            }
            for end in ["from", "to"] {
                let Some(mut e) = op.get(end).cloned() else { continue };
                if let Some(node) = e.get("node").map(|n| swap(&map, n)) {
                    set(&mut e, "node", node);
                    set(&mut op, end, e);
                }
            }
            op
        })
        .collect()
}

impl UnrealBridge {
    /// Blueprint classes' parents in the project, from the saved list, for object pin checks.
    fn parents_of(&self, project: &str) -> Value {
        let list = self.read(&self.dir().join(slug(project)).join("list.json"));
        let mut parents = object(Vec::new());
        for b in list.as_ref().map_or_else(Vec::new, blueprints).iter().filter(|b| !word(b, "parent").is_empty()) {
            set(&mut parents, word(b, "name"), text(word(b, "parent")));
        }
        parents
    }

    /// The project's waiting graph changes for one Blueprint.
    fn waiting(&self, project: &str, path: &str) -> Vec<Value> {
        self.queue().into_iter().filter(|q| word(q, "kind").is_empty() && word(q, "project") == project && word(q, "path") == path).collect()
    }

    /// The graph with the waiting changes for it applied on top, and how many there are.
    fn with_pending(&self, project: &str, path: &str, mut graph: Value) -> (Value, usize) {
        let mine = self.waiting(project, path);
        if !mine.is_empty() {
            let parents = self.parents_of(project);
            for q in &mine {
                let ops = match q.get("ops") {
                    Some(Value::Arr(ops)) => ops.as_slice(),
                    _ => &[],
                };
                graph = apply_bp_ops(&graph, word(q, "graph"), ops, &parents).0;
            }
        }
        (graph, mine.len())
    }

    /// The copy of a Blueprint that still waits to be made: an empty event graph, saved when it was asked for.
    fn starter_copy(&self, project: &str, path: &str) -> Option<Value> {
        let made = self.created(project, path)?;
        let parent = made.get("parent").and_then(Value::as_str).unwrap_or("Actor");
        Some(object(vec![("graph", starter(path, short(path), parent)), ("savedAt", made.get("at").cloned().unwrap_or(Value::Null))]))
    }

    /// A change made on the Blueprint page with Unreal closed: tried on the copy shown (with what waits); the
    /// operations that work are queued. The answer has one result per operation.
    pub fn enqueue_edit(&mut self, path: &str, graph: &str, ops: &[Value]) -> Result<Value, String> {
        let project = self.last_project().filter(|p| !p.is_empty()).ok_or("Open the project in Unreal once (with the KesherAI Bridge plugin) so KesherAI knows it; after that it works with Unreal closed.")?;
        let saved = self.read(&self.kept_file(&project, "graphs", path)).filter(|s| *s != Value::Null).or_else(|| self.starter_copy(&project, path));
        let saved = saved.ok_or("Open this Blueprint once with Unreal open (or press Sync now) so KesherAI has a copy to change.")?;
        let kept = match self.read(&self.dir().join(slug(&project)).join("actions.json")) {
            Some(Value::Arr(all)) => all,
            _ => Vec::new(),
        };
        let mut named = with_temp_ids(ops, &*self.id);
        for op in &mut named {
            if word(op, "op") != "add" || word(op, "type") != "call" || matches!(op.get("pins"), Some(Value::Arr(_))) {
                continue;
            }
            let has_pins = |a: &&Value| matches!(a.get("pins"), Some(Value::Arr(p)) if !p.is_empty());
            let known = kept.iter().filter(has_pins).find(|a| word(a, "type") == "call" && a.get("function") == op.get("function"));
            if let Some(pins) = known.and_then(|a| a.get("pins")).cloned() {
                set(op, "pins", pins);
            }
        }
        let shown = self.with_pending(&project, path, saved.get("graph").cloned().unwrap_or(Value::Null)).0;
        let results = apply_bp_ops(&shown, graph, &named, &self.parents_of(&project)).1;
        let ok: Vec<Value> = named.into_iter().zip(&results).filter(|(_, r)| r.get("ok") == Some(&Value::Bool(true))).map(|(op, _)| op).collect();
        let (queued, failed) = (!ok.is_empty(), results.len() - ok.len());
        if queued {
            self.add(&object(vec![("project", text(&project)), ("path", text(path)), ("graph", text(graph)), ("ops", Value::Arr(ok)), ("request", text("Changed on the Blueprint page"))]))?;
            let key = format!("{project}|{path}");
            self.redo.retain(|r| r.0 != key);
        }
        Ok(object(vec![("queued", Value::Bool(queued)), ("results", Value::Arr(results)), ("failed", Value::number(failed as f64))]))
    }

    /// Undo (or redo) with Unreal closed: takes back the Blueprint's last waiting change, or puts the last one taken
    /// back again. Whether there was one.
    pub fn undo_queued(&mut self, path: &str, redo: bool) -> Result<bool, String> {
        let Some(project) = self.last_project().filter(|p| !p.is_empty()) else { return Ok(false) };
        let key = format!("{project}|{path}");
        let at = self.redo.iter().position(|r| r.0 == key);
        let mut all = self.queue();
        if redo {
            let Some(back) = at.and_then(|i| self.redo[i].1.pop()) else { return Ok(false) };
            all.push(back);
        } else {
            let mine = |q: &Value| word(q, "kind").is_empty() && matches!(q.get("clash"), None | Some(Value::Null)) && word(q, "project") == project && word(q, "path") == path;
            let Some(i) = all.iter().rposition(mine) else { return Ok(false) };
            let taken = all.remove(i);
            let i = at.unwrap_or_else(|| {
                self.redo.push((key, Vec::new()));
                self.redo.len() - 1
            });
            let stack = &mut self.redo[i].1;
            stack.push(taken);
            stack.drain(..stack.len().saturating_sub(50));
        }
        self.save_queue(all)?;
        Ok(true)
    }

    fn kept_file(&self, project: &str, folder: &str, path: &str) -> std::path::PathBuf {
        self.dir().join(slug(project)).join(folder).join(file_for(path))
    }

    fn created(&self, project: &str, path: &str) -> Option<Value> {
        self.queue().into_iter().find(|q| word(q, "kind") == "create" && word(q, "project") == project && word(q, "path") == path)
    }

    /// The project's Blueprints: from the editor (and saved), else the saved list, with those waiting to be made.
    pub fn list(&mut self) -> Result<Value, String> {
        let Some(project) = self.last_project().filter(|p| !p.is_empty()) else {
            return Ok(object(vec![("blueprints", Value::Arr(Vec::new())), ("offline", Value::Bool(true))]));
        };
        let file = self.dir().join(slug(&project)).join("list.json");
        let mut offline = !self.is_connected();
        let mut list = None;
        if !offline {
            match self.request("list", &[]).and_then(|l| self.write(&file, &l).map(|()| l)) {
                Ok(l) => list = Some(l),
                Err(_) => offline = true,
            }
        }
        let mut list = list.filter(|l| *l != Value::Null).or_else(|| self.read(&file));
        if list.is_none() && self.available() {
            if let Ok(l) = self.request("list", &[]) {
                if self.write(&file, &l).is_ok() {
                    list = Some(l);
                }
            }
        }
        let mut all = list.as_ref().map_or_else(Vec::new, blueprints);
        for q in self.queue() {
            let path = word(&q, "path");
            if word(&q, "kind") == "create" && word(&q, "project") == project && !all.iter().any(|b| word(b, "path") == path) {
                let parent = q.get("parent").and_then(Value::as_str).unwrap_or("Actor");
                all.push(object(vec![("path", text(path)), ("name", text(short(path))), ("parent", text(parent)), ("pending", Value::Bool(true))]));
            }
        }
        for b in &mut all {
            let saved = self.read(&self.kept_file(&project, "graphs", word(b, "path"))).is_some();
            if let Value::Obj(fields) = b {
                fields.retain(|f| f.0 != "saved");
                fields.push(("saved".to_string(), Value::Bool(saved)));
            }
        }
        all.sort_by(|a, b| compare(word(a, "name"), word(b, "name")));
        Ok(object(vec![("blueprints", Value::Arr(all)), ("offline", Value::Bool(offline)), ("project", text(&project))]))
    }

    /// A Blueprint's saved copy only; never asks an editor.
    pub fn saved_graph(&mut self, path: &str) -> Option<Value> {
        let project = self.last_project()?;
        self.read(&self.kept_file(&project, "graphs", path))
    }

    /// One Blueprint's graphs: from the editor when connected (and saved), else the saved copy with the waiting
    /// changes on top.
    pub fn graph(&mut self, path: &str) -> Result<Value, String> {
        let project = self.last_project().filter(|p| !p.is_empty()).ok_or_else(|| format!("Connect the {} once first.", self.editor_name()))?;
        let file = self.kept_file(&project, "graphs", path);
        let compile = self.read(&self.kept_file(&project, "compile", path)).filter(|c| *c != Value::Null);
        let answer = |mut fields: Vec<(&str, Value)>| {
            fields.extend(compile.clone().map(|c| ("compile", c)));
            object(fields)
        };
        if self.is_connected() {
            let graph = self.request("graph", &[("path", text(path))])?;
            let at = self.iso((self.now)().1);
            self.write(&file, &object(vec![("graph", graph.clone()), ("savedAt", text(&at))]))?;
            return Ok(answer(vec![("graph", graph), ("offline", Value::Bool(false)), ("savedAt", text(&at))]));
        }
        let saved = self.read(&file).or_else(|| self.starter_copy(&project, path));
        if let Some(saved) = saved {
            let (graph, pending) = self.with_pending(&project, path, saved.get("graph").cloned().unwrap_or(Value::Null));
            let mut fields = vec![("graph", graph)];
            if pending > 0 {
                fields.push(("pending", Value::number(pending as f64)));
            }
            fields.extend([("offline", Value::Bool(true)), ("savedAt", saved.get("savedAt").cloned().unwrap_or(Value::Null))]);
            return Ok(answer(fields));
        }
        if self.available() {
            let graph = self.request("graph", &[("path", text(path))])?;
            let at = self.iso((self.now)().1);
            self.write(&file, &object(vec![("graph", graph.clone()), ("savedAt", text(&at))]))?;
            return Ok(answer(vec![("graph", graph), ("offline", Value::Bool(true)), ("savedAt", text(&at))]));
        }
        Err(format!("This graph was not opened while the {} was connected, so there is no copy of it here yet.", self.editor_name()))
    }

    /// A new Blueprint: made now by the editor (open or headless), else kept to be made when it opens.
    pub fn create_blueprint(&mut self, name: &str, folder: &str, parent: &str) -> Result<Value, String> {
        let plain = |s: &str, least: usize| (least..=64).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !s.starts_with(|c: char| c.is_ascii_digit());
        if !plain(name, 2) {
            return Err("A name of letters, digits and _ (e.g. BP_Door).".to_string());
        }
        let dir = format!("/{}", folder.replace('\\', "/").trim_matches('/'));
        let under = dir.strip_prefix("/Game").is_some_and(|rest| rest.is_empty() || rest.strip_prefix('/').is_some_and(|r| r.split('/').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))));
        if !under {
            return Err("The folder must be under /Game (e.g. /Game/Blueprints).".to_string());
        }
        if !plain(parent, 1) {
            return Err("Choose a parent class.".to_string());
        }
        let path = format!("{dir}/{name}.{name}");
        let done = |queued: bool| Ok(object(vec![("path", text(&path)), ("queued", Value::Bool(queued))]));
        if self.is_connected() {
            self.request("create", &[("path", text(&path)), ("parent", text(parent))])?;
            let _ = self.list();
            return done(false);
        }
        let project = self.last_project().filter(|p| !p.is_empty()).ok_or_else(|| format!("Connect the {} once first, so KesherAI knows the project.", self.editor_name()))?;
        if self.available() {
            let commands = [object(vec![("cmd", text("create")), ("path", text(&path)), ("parent", text(parent))]), object(vec![("cmd", text("list"))])];
            if let Ok(answers) = self.offline(&commands, None) {
                let ok = |a: &&Value| a.get("ok") == Some(&Value::Bool(true));
                if answers.first().filter(ok).is_none() {
                    return Err(answers.first().and_then(|a| a.get("error")).and_then(Value::as_str).unwrap_or("Unreal could not make it.").to_string());
                }
                if let Some(listed) = answers.get(1).filter(ok).and_then(|a| a.get("result")) {
                    self.write(&self.dir().join(slug(&project)).join("list.json"), listed)?;
                }
                return done(false);
            }
        }
        if self.queue().iter().any(|q| word(q, "kind") == "create" && word(q, "path") == path) {
            return Err("That Blueprint is already waiting to be made.".to_string());
        }
        let request = if parent == "UserWidget" { "New Widget Blueprint".to_string() } else { format!("New Blueprint ({parent})") };
        self.add(&object(vec![("project", text(&project)), ("path", text(&path)), ("graph", text("EventGraph")), ("ops", Value::Arr(Vec::new())), ("kind", text("create")), ("parent", text(parent)), ("request", text(&request))]))?;
        let at = self.iso((self.now)().1);
        self.write(&self.kept_file(&project, "graphs", &path), &object(vec![("graph", starter(&path, name, parent)), ("savedAt", text(&at))]))?;
        done(true)
    }

    /// Closes the open editor, saving first or not, and waits (up to a minute) until its process is gone. `alive` says
    /// whether the process of this id runs; `sleep` waits, in milliseconds.
    pub fn close_editor(&mut self, save: bool, alive: &mut dyn FnMut(u32) -> bool, sleep: &mut dyn FnMut(u64)) -> Result<Value, String> {
        if !self.is_connected() {
            return Err("Unreal is not open (or its KesherAI plugin is not connected).".to_string());
        }
        let pid = self.pid();
        if let Err(e) = self.request("close_editor", &[("save", Value::Bool(save))]) {
            return Err(if e.contains("Unknown command") { format!("Closing from KesherAI needs the KesherAI plugin {CLOSE_PLUGIN}. Update it on this page, or close Unreal yourself.") } else { e });
        }
        for _ in 0..120 {
            if !pid.map_or_else(|| self.is_connected(), &mut *alive) {
                return Ok(object(vec![("closed", Value::Bool(true)), ("saved", Value::Bool(save))]));
            }
            sleep(500);
        }
        Err("Unreal was asked to close but is still open. Look at its window.".to_string())
    }
}
