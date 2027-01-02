//! The Godot editor link of godot-bridge.ts, routes/godot.ts and the `godot_screenshot` tool: the editor's state, its
//! commands, adding the addon to a project, opening it, run and stop, and screenshots. The messages' words are
//! [`super::godot`]'s, the socket [`super::editor_link`]'s. Change it with the TypeScript.
//! `tests/games_godot_link.rs` replays the recording. [`super::editor_host`] holds the one of the server.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use super::editor_link::{EditorLink, Note};
use super::godot::{connect_project, editor_command, editor_message, Editor, Incoming};
use kesher_core::json::Value;

/// The addon version this kesherd ships (`GODOT_BRIDGE_VERSION`).
pub const BRIDGE_VERSION: &str = "0.1.4";
const ADDON: [(&str, &str); 2] = [
    ("kesher_bridge.gd", include_str!("../../../../../integrations/godot/addons/kesher_bridge/kesher_bridge.gd")),
    ("plugin.cfg", include_str!("../../../../../integrations/godot/addons/kesher_bridge/plugin.cfg")),
];
/// How long a command may take.
pub const TIMEOUT: Duration = Duration::from_secs(30);
/// How long a picture of the view may take.
pub const SCREENSHOT_TIMEOUT: Duration = Duration::from_secs(20);
const NOT_CONNECTED: &str = "The Godot editor is not connected. Open the project in Godot with the KesherAI Bridge addon (godot_connect adds it).";

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The link to the Godot editor: one per server.
pub struct GodotLink {
    link: Arc<EditorLink>,
    generation: u64,
    editor: Option<Value>,
    id: Box<dyn Fn() -> String + Send>,
    now: Box<dyn Fn() -> String + Send>,
}

impl GodotLink {
    /// `id` gives a new unique id, `now` the ISO time.
    pub fn new(id: Box<dyn Fn() -> String + Send>, now: Box<dyn Fn() -> String + Send>) -> Self {
        Self { link: EditorLink::new("Godot editor", &["hello"]), generation: 0, editor: None, id, now }
    }

    /// Where new connections go.
    pub fn link(&self) -> Arc<EditorLink> {
        self.link.clone()
    }

    /// Takes in what happened on the socket.
    pub fn pump(&mut self) {
        while let Some(note) = self.link.next_note() {
            match note {
                Note::Attached(generation) => (self.generation, self.editor) = (generation, None),
                Note::Message(generation, text) if generation == self.generation => {
                    if let Some(Incoming::Hello(editor)) = editor_message(&text, &(self.now)()) {
                        self.editor = Some(editor);
                    }
                }
                Note::Closed(generation) if generation == self.generation => self.editor = None,
                _ => {}
            }
        }
    }

    fn connected(&self) -> bool {
        self.editor.is_some() && self.link.is_open(self.generation)
    }

    /// `{ connected, editor?, latest }`.
    pub fn status(&mut self) -> Value {
        self.pump();
        let mut out = vec![("connected", Value::Bool(self.connected()))];
        if let Some(editor) = self.editor.as_ref().filter(|_| self.link.is_open(self.generation)) {
            out.push(("editor", editor.clone()));
        }
        out.push(("latest", Value::text(BRIDGE_VERSION)));
        object(out)
    }

    /// A command for the editor connected now, as the work that sends it and waits. The work does not borrow this
    /// link, so a server can run it without holding its lock: other requests are not held up by a slow answer.
    pub fn ask(&mut self, command: &str, args: &Value, timeout: Duration) -> impl FnOnce() -> Result<Value, String> + Send + 'static {
        self.pump();
        let prepared = if self.connected() { Ok((self.link(), self.generation, editor_command(&(self.id)(), command, args))) } else { Err(NOT_CONNECTED.to_string()) };
        move || {
            let (link, generation, message) = prepared?;
            let reply = link.call(generation, &message, timeout)?;
            match editor_message(&reply, "") {
                Some(Incoming::Answer { result, .. }) => result,
                _ => Err("The Godot editor could not do that.".to_string()),
            }
        }
    }

    /// Sends a command to the editor.
    pub fn request_within(&mut self, command: &str, args: &Value, timeout: Duration) -> Result<Value, String> {
        self.ask(command, args, timeout)()
    }

    /// [`Self::request_within`] with the usual time limit (what [`super::godot::editor_tool`] asks through).
    pub fn request(&mut self, command: &str, args: &Value) -> Result<Value, String> {
        self.request_within(command, args, TIMEOUT)
    }

    /// Adds the addon to a project and turns it on.
    pub fn connect(&self, project: &Path) -> Result<Value, String> {
        let files: Vec<(&str, String)> = ADDON.iter().map(|(name, text)| (*name, text.replace("\r\n", "\n"))).collect();
        connect_project(project, &files.iter().map(|(name, text)| (*name, text.as_str())).collect::<Vec<_>>())?;
        Ok(object(vec![("added", Value::Bool(true)), ("enabled", Value::Bool(true))]))
    }

    /// `POST /api/godot/connect`: adds the addon and opens the project in the editor of the wanted kind (else the
    /// first found). `spawn` starts a program (its path, arguments and folder) and leaves it running.
    pub fn open_project(&self, project: &str, csharp: bool, editors: &[Editor], spawn: &mut dyn FnMut(&Path, &[String], &Path)) -> Result<Value, String> {
        let dir = strip_project_file(project);
        self.connect(Path::new(dir))?;
        let editor = editors.iter().find(|e| e.csharp == csharp).or_else(|| editors.first());
        if let Some(editor) = editor {
            let args = ["--editor", "--path", dir].map(str::to_string);
            spawn(&editor.path, &args, &editor.path.parent().map(PathBuf::from).unwrap_or_default());
        }
        let opened = editor.map_or(Value::Null, |e| Value::text(e.path.to_string_lossy()));
        Ok(object(vec![("ok", Value::Bool(true)), ("opened", opened)]))
    }

    /// `POST /api/godot/play`: `stop` stops the game, anything else runs it.
    pub fn play(&mut self, action: &str) -> Result<(), String> {
        self.request(play_command(action), &Value::Obj(Vec::new())).map(|_| ())
    }

    /// The editor view as PNG bytes; `view` is `2d` or `3d`, `None` for the one shown.
    pub fn screenshot(&mut self, view: Option<&str>) -> Result<Vec<u8>, String> {
        let args = Value::Obj(view.iter().map(|v| ("view".to_string(), Value::text(*v))).collect());
        picture(&self.request_within("screenshot", &args, SCREENSHOT_TIMEOUT)?)
    }

    /// The `godot_screenshot` tool: `keep` saves the picture as a chat asset and returns its id.
    pub fn screenshot_tool(&mut self, input: &Value, keep: &mut dyn FnMut(&[u8]) -> Result<String, String>) -> Result<Value, String> {
        let view = if input.get("view").and_then(Value::as_str) == Some("3d") { "3d" } else { "2d" };
        let id = keep(&self.screenshot(Some(view))?)?;
        Ok(object(vec![("output", Value::text("The editor view is shown to the user.")), ("assetIds", Value::Arr(vec![Value::text(id)]))]))
    }
}

/// The command of `POST /api/godot/play`'s `action`.
pub(super) fn play_command(action: &str) -> &'static str {
    if action == "stop" {
        "stop"
    } else {
        "run"
    }
}

/// The PNG bytes of a `screenshot` command's answer.
pub(super) fn picture(answer: &Value) -> Result<Vec<u8>, String> {
    let png = answer.get("png").and_then(Value::as_str).ok_or("The Godot editor gave no picture.")?;
    Ok(super::unity_edit::unbase64(png))
}

/// The project folder, when the path given is its `project.godot`.
fn strip_project_file(path: &str) -> &str {
    let cut = path.len().saturating_sub("/project.godot".len());
    match path.get(cut..) {
        Some(end) if end.len() > 1 && end[1..].eq_ignore_ascii_case("project.godot") && end.starts_with(['/', '\\']) => &path[..cut],
        _ => path,
    }
}
