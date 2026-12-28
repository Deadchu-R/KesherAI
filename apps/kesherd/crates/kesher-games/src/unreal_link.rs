//! The open Unreal Editor over its WebSocket (unreal-bridge.ts `attach`, `onMessage`, `afterConnect`, `request`
//! time limits, `status`, `closeForUpdate`): it gives [`UnrealBridge`] its socket, applies the waiting changes when an
//! editor says hello and reports the sync. The messages and files are [`super::unreal_bridge`]'s and
//! [`super::unreal_sync`]'s, the socket [`super::editor_link`]'s. Change it with the TypeScript.
//! `tests/games_unreal_link.rs` replays the recording. Library only, no endpoint.

use std::fs;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use super::editor_link::{EditorLink, Note};
use super::unreal_bridge::{Event, UnrealBridge};
use super::unreal_sync::merge_edits;
use kesher_core::json::Value;

/// How long a command may take (the longest the TypeScript gives it).
pub fn timeout(command: &str) -> Duration {
    Duration::from_secs(match command {
        "quit_for_update" | "close_editor" | "live_coding" => 600,
        "list" | "graph" | "levels" | "level" | "level_mesh" | "level_move" => 900,
        "compile" | "vars" | "level_material" | "level_spawn" | "vfx_create" | "import_texture" => 120,
        "create" => 60,
        "actions" => 20,
        _ => 30,
    })
}

/// What the link tells the server.
pub trait SyncHost {
    /// `connected`, `play`, `changed` or `disconnected`, for the screens; `playing` is the editor's Play state.
    fn event(&mut self, name: &str, playing: bool);
    /// Keeps the files a batch will write (`{ engine, project, name, files, count }`) before it is applied.
    fn checkpoint(&mut self, batch: Value);
    /// A sync ended (`{ engine, project, applied, failed, clashes, error? }`).
    fn report(&mut self, report: Value);
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The bridge with its socket.
pub struct UnrealLink {
    /// The bridge: ask it anything once [`Self::pump`] took in what happened.
    pub bridge: UnrealBridge,
    link: Arc<EditorLink>,
    generation: u64,
    timeouts: Rc<dyn Fn(&str) -> Duration>,
}

impl UnrealLink {
    /// `timeouts` gives a command's time limit ([`timeout`]).
    pub fn new(bridge: UnrealBridge, timeouts: Rc<dyn Fn(&str) -> Duration>) -> Self {
        Self { bridge, link: EditorLink::new("Unreal Editor", &["hello", "play", "changed"]), generation: 0, timeouts }
    }

    /// Where new connections go.
    pub fn link(&self) -> Arc<EditorLink> {
        self.link.clone()
    }

    /// Takes in what happened on the socket; a hello also applies the waiting changes.
    pub fn pump(&mut self, host: &mut dyn SyncHost) {
        while let Some(note) = self.link.next_note() {
            match note {
                Note::Attached(generation) => self.attached(generation),
                Note::Message(generation, text) if generation == self.generation => {
                    let event = self.bridge.on_message(&text);
                    let name = match event {
                        Event::Connected => "connected",
                        Event::Play => "play",
                        Event::Changed => "changed",
                        Event::Answer | Event::Ignored => continue,
                    };
                    host.event(name, self.bridge.playing);
                    if event == Event::Connected {
                        // A failure leaves the changes waiting; the next hello tries again.
                        let _ = self.after_connect(host);
                    }
                }
                Note::Closed(generation) if generation == self.generation => {
                    self.bridge.disconnected();
                    host.event("disconnected", false);
                }
                _ => {}
            }
        }
    }

    fn attached(&mut self, generation: u64) {
        self.generation = generation;
        let (link, open, timeouts) = (self.link.clone(), self.link.clone(), self.timeouts.clone());
        self.bridge.attached(
            Box::new(move |message: &str| {
                let command = Value::parse(message).map(|m| word(&m, "cmd").to_string()).unwrap_or_default();
                link.call(generation, message, timeouts(&command))
            }),
            Box::new(move || open.is_open(generation)),
        );
    }

    /// Saves the list of Blueprints, then applies the changes that waited for the editor.
    fn after_connect(&mut self, host: &mut dyn SyncHost) -> Result<(), String> {
        self.bridge.save_list()?;
        let Some(project) = self.bridge.info().map(|i| word(i, "project").to_string()) else { return Ok(()) };
        let (apply, clashes) = self.bridge.sort_mine(&project)?;
        self.checkpoint(&project, &apply, host);
        let (mut applied, mut failed) = (0, 0);
        for group in merge_edits(&apply) {
            let kind = word(&group.edits[0], "kind");
            if !["", "create", "material", "spawn", "vfx"].contains(&kind) {
                continue;
            }
            let count = if kind.is_empty() { group.edits.len() } else { 1 };
            if self.bridge.send_group(&group).is_err() {
                failed += count;
                continue;
            }
            for edit in &group.edits {
                self.bridge.unqueue(word(edit, "id"))?;
            }
            applied += count;
        }
        if !apply.is_empty() || clashes > 0 {
            report(host, &project, applied, failed, clashes);
        }
        Ok(())
    }

    fn checkpoint(&mut self, project: &str, edits: &[Value], host: &mut dyn SyncHost) {
        let Some(dir) = self.bridge.project_folder().filter(|_| !edits.is_empty()) else { return };
        let files = self.bridge.batch_files(edits);
        if !files.is_empty() {
            host.checkpoint(batch(&dir, project, &files, edits.len()));
        }
    }

    /// `syncNow`: with the editor open as after a hello, else in one headless editor start.
    pub fn sync_now(&mut self, host: &mut dyn SyncHost) -> Result<(), String> {
        self.pump(host);
        if self.bridge.is_connected() {
            return self.after_connect(host);
        }
        let Some(project) = self.bridge.last_project() else { return Ok(()) };
        let dir = self.bridge.project_folder();
        let done = self.bridge.sync_now(&mut |files| {
            if let Some(dir) = &dir {
                host.checkpoint(batch(dir, &project, files, files.len()));
            }
        })?;
        if done.applied + done.failed + done.clashes > 0 {
            report(host, &project, done.applied, done.failed, done.clashes);
        }
        Ok(())
    }

    /// The choice for a clashing change; `schedule` syncs after the given milliseconds when it is now to be applied.
    pub fn decide(&mut self, id: &str, choice: &str, schedule: &mut dyn FnMut(u64)) -> Result<bool, String> {
        let found = self.bridge.decide(id, choice)?;
        if found && choice == "mine" {
            schedule(500);
        }
        Ok(found)
    }

    /// What the page shows: `{ connected, editor?, projects, queued, changedAt?, offline? }`.
    pub fn status(&mut self) -> Value {
        let mut projects: Vec<String> = fs::read_dir(self.bridge.dir())
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| !name.starts_with('_'))
            .collect();
        projects.sort();
        self.bridge.last_project();
        let connected = self.bridge.is_connected();
        let mut out = vec![("connected", Value::Bool(connected))];
        if let Some(info) = self.bridge.info().filter(|_| self.link.is_open(self.generation)) {
            out.push(("editor", info.clone()));
        }
        out.push(("projects", Value::Arr(projects.iter().map(Value::text).collect())));
        out.push(("queued", Value::number(self.bridge.queue().len() as f64)));
        if self.bridge.changed_at > 0.0 {
            out.push(("changedAt", Value::number(self.bridge.changed_at)));
        }
        if !connected && super::unreal_tools::Bridge::available(&self.bridge) {
            out.push(("offline", Value::Bool(true)));
        }
        object(out)
    }

    /// Asks the editor to close for a plugin update and waits until it has. `alive` says whether the process of this
    /// id runs; `sleep` waits, in milliseconds.
    pub fn close_for_update(&mut self, limit_ms: u64, alive: &mut dyn FnMut(u32) -> bool, sleep: &mut dyn FnMut(u64)) -> Result<(), String> {
        let pid = self.bridge.pid();
        let mut limit = limit_ms;
        if self.bridge.is_connected() {
            match self.bridge.request("quit_for_update", &[]) {
                Ok(r) if r.get("ok") == Some(&Value::Bool(false)) => return Err("Unreal stayed open (saving was cancelled). Press Update again when ready.".to_string()),
                // An older plugin cannot close Unreal: wait (up to half a day) for the user to close it.
                Ok(r) if r.get("manual") == Some(&Value::Bool(true)) => limit = limit.max(12 * 3_600_000),
                Ok(_) => {}
                Err(e) if e.contains("Unknown command") => limit = limit.max(12 * 3_600_000),
                Err(e) => return Err(e),
            }
        }
        let mut waited = 0;
        while pid.map_or_else(|| self.bridge.is_connected(), &mut *alive) || self.bridge.is_connected() {
            if waited > limit {
                return Err("Unreal did not close. Close it, then press Update again.".to_string());
            }
            sleep(1000);
            waited += 1000;
        }
        Ok(())
    }
}

fn batch(dir: &std::path::Path, name: &str, files: &[PathBuf], count: usize) -> Value {
    object(vec![
        ("engine", Value::text("unreal")),
        ("project", Value::text(dir.to_string_lossy())),
        ("name", Value::text(name)),
        ("files", Value::Arr(files.iter().map(|f| Value::text(f.to_string_lossy())).collect())),
        ("count", Value::number(count as f64)),
    ])
}

fn report(host: &mut dyn SyncHost, project: &str, applied: usize, failed: usize, clashes: usize) {
    let mut out = vec![("engine", Value::text("unreal")), ("project", Value::text(project)), ("applied", Value::number(applied as f64)), ("failed", Value::number(failed as f64)), ("clashes", Value::number(clashes as f64))];
    if failed > 0 {
        out.push(("error", Value::text(format!("{failed} change(s) could not be applied; they stay waiting."))));
    }
    host.report(object(out));
}
