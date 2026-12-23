//! What the Blueprint page asks of the bridge (K141), as `list`, `graph`, `savedGraph`, `createBlueprint` and
//! `closeEditor` of unreal-bridge.ts: change them together. `tests/games_unreal_pages.rs` replays what the TypeScript
//! writes. The waiting changes are put on a graph by the caller's `apply` (the shared graph operations of unreal-bp.ts
//! are not ported). Not here: playing. Library only, no endpoint.

use super::unreal_bridge::{file_for, slug, UnrealBridge};
use super::unreal_tools::Bridge;
use crate::agent::code_intel::compare;
use crate::json::Value;

/// The plugin version that can close the editor.
const CLOSE_PLUGIN: &str = "0.1.33";

/// Puts one graph's waiting operations on a saved copy: `(graph, graph name, operations, parents) -> graph`.
pub type Apply<'a> = &'a dyn Fn(&Value, &str, &Value, &[(String, String)]) -> Value;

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

impl UnrealBridge {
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
    pub fn graph(&mut self, path: &str, apply: Apply<'_>) -> Result<Value, String> {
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
        let saved = self.read(&file).or_else(|| {
            let made = self.created(&project, path)?;
            let parent = made.get("parent").and_then(Value::as_str).unwrap_or("Actor");
            Some(object(vec![("graph", starter(path, short(path), parent)), ("savedAt", made.get("at").cloned().unwrap_or(Value::Null))]))
        });
        if let Some(saved) = saved {
            let mut graph = saved.get("graph").cloned().unwrap_or(Value::Null);
            let mine: Vec<Value> = self.queue().into_iter().filter(|q| word(q, "kind").is_empty() && word(q, "project") == project && word(q, "path") == path).collect();
            if !mine.is_empty() {
                let list = self.read(&self.dir().join(slug(&project)).join("list.json"));
                let parents: Vec<(String, String)> = list.as_ref().map_or_else(Vec::new, blueprints).iter().filter(|b| !word(b, "parent").is_empty()).map(|b| (word(b, "name").to_string(), word(b, "parent").to_string())).collect();
                for q in &mine {
                    graph = apply(&graph, word(q, "graph"), q.get("ops").unwrap_or(&Value::Null), &parents);
                }
            }
            let mut fields = vec![("graph", graph)];
            if !mine.is_empty() {
                fields.push(("pending", Value::number(mine.len() as f64)));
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
