//! The sync of the Unreal bridge's queue (K141), as unreal-bridge.ts and game-sync.ts do it: changes to one graph go
//! together, an asset saved in Unreal after the change was read is a clash that waits for a choice, and with Unreal
//! closed one headless editor applies, compiles, saves and reads them again. With Unreal open they are sent one by one.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use super::unreal_bridge::{file_for, queued_command, slug, UnrealBridge};
use kesher_core::engines::js::head;
use kesher_core::json::Value;
use kesher_core::sessions_usage::iso_ms;

const SLACK_MS: f64 = 2000.0;

/// What a sync did.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Synced {
    /// Changes applied.
    pub applied: usize,
    /// Changes that failed and stay waiting.
    pub failed: usize,
    /// Changes newly found clashing.
    pub clashes: usize,
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn text(s: &str) -> Value {
    Value::Str(s.to_string())
}

fn object(fields: &[(&str, Value)]) -> Value {
    Value::Obj(fields.iter().map(|(k, v)| ((*k).to_string(), v.clone())).collect())
}

/// Changes applied together: one graph tab's ops, or one change of its own kind.
#[derive(Debug, Clone)]
pub struct Group {
    /// The asset.
    pub path: String,
    /// The graph tab.
    pub graph: String,
    /// The ops, in order.
    pub ops: Vec<Value>,
    /// The changes.
    pub edits: Vec<Value>,
}

/// Puts the changes of one graph tab together.
pub fn merge_edits(edits: &[Value]) -> Vec<Group> {
    let mut out: Vec<Group> = Vec::new();
    for edit in edits {
        let (path, graph, plain) = (word(edit, "path"), word(edit, "graph"), word(edit, "kind").is_empty());
        let group = out.iter_mut().find(|g| plain && g.path == path && g.graph == graph && word(&g.edits[0], "kind").is_empty());
        match group {
            Some(g) => {
                g.ops.extend_from_slice(items(edit.get("ops")));
                g.edits.push(edit.clone());
            }
            None => out.push(Group { path: path.to_string(), graph: graph.to_string(), ops: items(edit.get("ops")).to_vec(), edits: vec![edit.clone()] }),
        }
    }
    out
}

/// The file a queued change writes.
pub fn queued_file(project: &Path, edit: &Value) -> Option<PathBuf> {
    let rest = word(edit, "path").strip_prefix("/Game/")?;
    let (rest, tail) = rest.split_once('.').map_or((rest, ""), |(a, b)| (a, b));
    if rest.split('/').any(|p| p == ".." || p.is_empty()) || tail.contains('/') {
        return None;
    }
    let extension = if ["material", "spawn"].contains(&word(edit, "kind")) { "umap" } else { "uasset" };
    Some(project.join("Content").join(format!("{rest}.{extension}")))
}

/// When the engine saved the file after the copy the change was made on, as milliseconds since 1970.
fn engine_changed_at(edit: &Value, file: Option<PathBuf>) -> Option<f64> {
    let base = iso_ms(word(edit, "baseAt").as_bytes())?;
    if word(edit, "kind") == "create" {
        return None;
    }
    let at = fs::metadata(file?).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos() as f64 / 1e6;
    (at > base + SLACK_MS).then_some(at)
}

/// The last compile's messages, tied to their nodes.
pub fn compile_messages(answer: &Value, doc: Option<&Value>) -> Vec<Value> {
    let severity = |v: &Value| text(if word(v, "severity") == "error" { "error" } else { "warning" });
    let graphs = items(doc.and_then(|d| d.get("graphs")));
    let mut out: Vec<Value> = Vec::new();
    let message = |severity: Value, words: &str, node: Option<(&str, &str)>| {
        let mut fields = vec![("severity", severity), ("text", text(words))];
        if let Some((node, graph)) = node {
            fields.push(("node", text(node)));
            if !graph.is_empty() {
                fields.push(("graph", text(graph)));
            }
        }
        object(&fields)
    };
    for n in items(answer.get("nodes")) {
        let node = word(n, "node");
        if node.is_empty() {
            continue;
        }
        let graph = n.get("graph").and_then(Value::as_str).unwrap_or_else(|| graphs.iter().find(|g| items(g.get("nodes")).iter().any(|x| word(x, "id") == node)).map_or("", |g| word(g, "name")));
        out.push(message(severity(n), head(word(n, "text"), 1000), Some((node, graph))));
    }
    let mut titled: Vec<(&str, &Value)> = graphs
        .iter()
        .flat_map(|g| items(g.get("nodes")).iter().map(move |n| (word(g, "name"), n)))
        .filter(|(_, n)| word(n, "class") != "EdGraphNode_Comment" && word(n, "title").encode_utf16().count() >= 4)
        .collect();
    titled.sort_by_key(|(_, n)| std::cmp::Reverse(word(n, "title").encode_utf16().count()));
    for m in items(answer.get("messages")) {
        let words = head(word(m, "text"), 1000);
        if words.is_empty() || out.iter().any(|o| !word(o, "text").is_empty() && words.contains(word(o, "text"))) {
            continue;
        }
        let hit = titled.iter().find(|(_, n)| words.contains(word(n, "title").split('\n').next().unwrap_or("")));
        out.push(message(severity(m), words, hit.map(|(g, n)| (word(n, "id"), *g))));
    }
    out.truncate(200);
    out
}

impl UnrealBridge {
    fn in_project(&self, project: &str, folder: &str, path: &str) -> PathBuf {
        self.dir().join(slug(project)).join(folder).join(file_for(path))
    }

    /// Keeps a graph as the saved copy.
    pub fn remember(&mut self, path: &str, graph: &Value) -> Result<(), String> {
        let Some(project) = self.last_project() else { return Ok(()) };
        let copy = object(&[("graph", graph.clone()), ("savedAt", text(&(self.now)().0))]);
        self.write(&self.in_project(&project, "graphs", path), &copy)
    }

    /// Keeps a compile's result.
    pub fn record_compile(&mut self, path: &str, answer: &Value, graph: Option<&Value>) -> Result<(), String> {
        let Some(project) = self.last_project() else { return Ok(()) };
        if !matches!(answer, Value::Obj(_)) {
            return Ok(());
        }
        let saved = self.read(&self.in_project(&project, "graphs", path));
        let messages = compile_messages(answer, graph.or_else(|| saved.as_ref().and_then(|s| s.get("graph"))));
        let ok = answer.get("ok") != Some(&Value::Bool(false)) && !messages.iter().any(|m| word(m, "severity") == "error");
        let record = object(&[("ok", Value::Bool(ok)), ("at", text(&(self.now)().0)), ("messages", Value::Arr(messages))]);
        self.write(&self.in_project(&project, "compile", path), &record)
    }

    /// The project's changes to apply now; new clashes are marked in the queue.
    pub(crate) fn sort_mine(&mut self, project: &str) -> Result<(Vec<Value>, usize), String> {
        let mut all = self.queue();
        let dir = self.project_folder();
        let (mut apply, mut clashes) = (Vec::new(), 0);
        for edit in all.iter_mut().filter(|q| word(q, "project") == project) {
            match word(edit, "decision") {
                "mine" => apply.push(edit.clone()),
                "skip" => {}
                _ if edit.get("clash").is_some() => {}
                _ => match engine_changed_at(edit, dir.as_deref().and_then(|d| queued_file(d, edit))) {
                    Some(at) => {
                        if let Value::Obj(fields) = edit {
                            fields.push(("clash".to_string(), object(&[("engineAt", text(&self.iso(at)))])));
                        }
                        clashes += 1;
                    }
                    None => apply.push(edit.clone()),
                },
            }
        }
        if clashes > 0 {
            self.save_queue(all)?;
        }
        Ok((apply, clashes))
    }

    /// The choice for a clashing change: `mine` applies it, `engine` drops it, `skip` keeps it waiting.
    pub fn decide(&mut self, id: &str, choice: &str) -> Result<bool, String> {
        let mut all = self.queue();
        let Some(at) = all.iter().position(|q| word(q, "id") == id) else { return Ok(false) };
        if choice == "engine" {
            self.unqueue(id)?;
            return Ok(true);
        }
        if let Value::Obj(fields) = &mut all[at] {
            match fields.iter_mut().find(|f| f.0 == "decision") {
                Some(f) => f.1 = text(choice),
                None => fields.push(("decision".to_string(), text(choice))),
            }
        }
        self.save_queue(all)?;
        Ok(true)
    }

    fn done(&mut self, edit: &Value) -> Result<(), String> {
        self.unqueue(word(edit, "id")).map(|_| ())
    }

    /// The files a batch will write, each once, for the checkpoint taken before it.
    pub(crate) fn batch_files(&self, edits: &[Value]) -> Vec<PathBuf> {
        let Some(dir) = self.project_folder() else { return Vec::new() };
        let mut files: Vec<PathBuf> = Vec::new();
        for file in edits.iter().filter_map(|q| queued_file(&dir, q)) {
            if !files.contains(&file) {
                files.push(file);
            }
        }
        files
    }

    /// Applies the queued changes: through the open editor, or in one headless editor start. `before` gets the files
    /// about to be written (the checkpoint).
    pub fn sync_now(&mut self, before: &mut dyn FnMut(&[PathBuf])) -> Result<Synced, String> {
        let Some(project) = self.last_project() else { return Ok(Synced::default()) };
        let (mut apply, clashes) = self.sort_mine(&project)?;
        let mut out = Synced { clashes, ..Synced::default() };
        if self.is_connected() {
            let files = self.batch_files(&apply);
            if !files.is_empty() {
                before(&files);
            }
            for group in merge_edits(&apply) {
                let first = group.edits[0].clone();
                let sent = self.send_group(&group);
                match sent {
                    Ok(()) => {
                        for edit in &group.edits {
                            self.done(edit)?;
                        }
                        out.applied += group.edits.len();
                    }
                    Err(_) => out.failed += if word(&first, "kind").is_empty() { group.edits.len() } else { 1 },
                }
            }
            return Ok(out);
        }
        // Collapse to Function needs the open Blueprint editor: that graph's changes wait for it.
        let held: Vec<String> = apply
            .iter()
            .filter(|q| word(q, "kind").is_empty() && items(q.get("ops")).iter().any(|o| word(o, "op") == "collapse"))
            .map(|q| word(q, "path").to_string())
            .collect();
        apply.retain(|q| !word(q, "kind").is_empty() || !held.iter().any(|p| p == word(q, "path")));
        if apply.is_empty() {
            return Ok(out);
        }
        let files = self.batch_files(&apply);
        if !files.is_empty() {
            before(&files);
        }
        let own = |q: &Value| ["material", "spawn", "vfx"].contains(&word(q, "kind"));
        let groups = merge_edits(&apply);
        let mut commands: Vec<Value> = groups
            .iter()
            .map(|g| {
                let q = &g.edits[0];
                if word(q, "kind") == "create" {
                    let parent = q.get("parent").cloned().unwrap_or_else(|| text("Actor"));
                    object(&[("cmd", text("create")), ("path", text(word(q, "path"))), ("parent", parent)])
                } else if own(q) {
                    queued_command(q)
                } else {
                    object(&[("cmd", text("apply")), ("path", text(&g.path)), ("graph", text(&g.graph)), ("ops", Value::Arr(g.ops.clone()))])
                }
            })
            .collect();
        let mut paths: Vec<String> = Vec::new();
        for q in apply.iter().filter(|q| !own(q)) {
            if !paths.iter().any(|p| p == word(q, "path")) {
                paths.push(word(q, "path").to_string());
            }
        }
        let compile_at = commands.len();
        for path in &paths {
            commands.extend(["compile", "save"].map(|c| object(&[("cmd", text(c)), ("path", text(path))])));
        }
        commands.extend(paths.iter().map(|path| object(&[("cmd", text("graph")), ("path", text(path))])));
        let answers = self.offline(&commands, None)?;
        for (i, group) in groups.iter().enumerate() {
            if answers.get(i).is_some_and(|a| a.get("ok") != Some(&Value::Bool(false))) {
                out.applied += group.edits.len();
                for edit in &group.edits {
                    self.done(edit)?;
                    if ["material", "spawn"].contains(&word(edit, "kind")) {
                        let _ = fs::remove_file(self.dir().join(slug(&project)).join("standin").join(format!("level-{}", file_for(word(edit, "path")))));
                    }
                }
            } else {
                out.failed += group.edits.len();
            }
        }
        for (i, path) in paths.iter().enumerate() {
            let read = answers.get(commands.len() - paths.len() + i).filter(|a| a.get("ok") != Some(&Value::Bool(false))).and_then(|a| a.get("result")).filter(|r| **r != Value::Null);
            if let Some(read) = read {
                self.remember(path, read)?;
            }
            if let Some(result) = answers.get(compile_at + i * 2).and_then(|a| a.get("result")) {
                self.record_compile(path, result, read)?;
            }
        }
        Ok(out)
    }

    pub(crate) fn send_group(&mut self, group: &Group) -> Result<(), String> {
        let first = &group.edits[0];
        let path = text(&group.path);
        match word(first, "kind") {
            "" => {
                self.request("apply", &[("path", path.clone()), ("graph", text(&group.graph)), ("ops", Value::Arr(group.ops.clone()))])?;
                let answer = self.request("compile", &[("path", path.clone())]).ok();
                let read = self.request("graph", &[("path", path)]).ok();
                // The change is in the editor now: a copy that cannot be kept must not send it again.
                if let Some(read) = &read {
                    let _ = self.remember(&group.path, read);
                }
                if let Some(answer) = answer {
                    let _ = self.record_compile(&group.path, &answer, read.as_ref());
                }
                Ok(())
            }
            "create" => {
                let parent = first.get("parent").cloned().unwrap_or_else(|| text("Actor"));
                self.request("create", &[("path", path), ("parent", parent)])?;
                let _ = self.save_list();
                Ok(())
            }
            _ => {
                let command = queued_command(first);
                let Value::Obj(fields) = &command else { return Ok(()) };
                let args: Vec<(&str, Value)> = fields.iter().filter(|f| f.0 != "cmd").map(|(k, v)| (k.as_str(), v.clone())).collect();
                self.request(word(&command, "cmd"), &args).map(|_| ())
            }
        }
    }
}
