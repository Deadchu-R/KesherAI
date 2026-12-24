//! The link to the Unreal Editor (K141), the part of unreal-bridge.ts that speaks: the messages to and from the
//! KesherAI Bridge plugin, the headless editor when Unreal is closed, the stand-in's kept reads and the queue of
//! waiting changes, in the same files; the queue's sync is in [`super::unreal_sync`]. Blueprint lists and graphs
//! for the page, new Blueprints, the page's changes with the editor closed and closing are in [`super::unreal_pages`];
//! not here yet: playing (a headless test run). The socket is the caller's: it gives a transport
//! that sends one message and returns the reply. Library only, no endpoint.

use std::fs;
use std::path::{Path, PathBuf};

use crate::agent::tools_write::sha256;
use super::unreal_tools::Bridge;
use crate::engines::js::head;
use crate::json::Value;

/// Commands the headless editor (the editor closed) can run.
const OFFLINE: [&str; 20] = ["list", "graph", "apply", "vars", "compile", "save", "actions", "widget", "create", "import_texture", "widget_apply", "levels", "level", "level_mesh", "level_move", "level_material", "level_spawn", "vfx_create", "asset_export", "asset_import"];
/// Commands that only read: no "changed" after them.
const READ_ONLY: [&str; 8] = ["list", "graph", "actions", "widget", "levels", "level", "level_mesh", "asset_export"];

/// What the editor sent on its own.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// The editor said hello.
    Connected,
    /// Play In Editor started or ended.
    Play,
    /// A Blueprint compiled.
    Changed,
    /// The reply to a command.
    Answer,
    /// Not a message.
    Ignored,
}

/// Sends one command message to the editor and returns its reply message.
pub type Socket = Box<dyn FnMut(&str) -> Result<String, String>>;
/// Runs commands in one headless editor start on a project and returns their answers.
pub type Headless = Box<dyn FnMut(&Path, &[Value]) -> Result<Vec<Value>, String>>;

/// The bridge: one per server.
pub struct UnrealBridge {
    dir: PathBuf,
    editor: &'static str,
    /// The connection, while one is open.
    pub socket: Option<Socket>,
    /// The headless editor, when the server can start one.
    pub headless: Option<Headless>,
    /// A new unique id.
    pub id: Box<dyn Fn() -> String>,
    /// The time now: ISO 8601 and milliseconds since 1970.
    pub now: Box<dyn Fn() -> (String, f64)>,
    info: Option<Value>,
    /// Whether the editor is in Play now.
    pub playing: bool,
    last_project: Option<String>,
    last_file: Option<PathBuf>,
    /// When a Blueprint last changed (ms), 0 before that.
    pub changed_at: f64,
    /// Changes taken back with Undo while the editor was closed, per project and Blueprint.
    pub(crate) redo: Vec<(String, Vec<Value>)>,
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn object(fields: &[(&str, Value)]) -> Value {
    Value::Obj(fields.iter().map(|(k, v)| ((*k).to_string(), v.clone())).collect())
}

fn text(s: &str) -> Value {
    Value::Str(s.to_string())
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

/// `new Date(ms).toISOString()` for years 1970 to 9999.
pub(crate) fn iso(ms: f64) -> String {
    let ms = ms.max(0.0) as u64;
    let (days, rest) = (ms / 86_400_000, ms % 86_400_000);
    // Civil date from days since 1970 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60, rest % 1000)
}

/// A project's folder name in the store.
pub fn slug(project: &str) -> String {
    let mut out = String::new();
    let mut run = false;
    for c in project.chars() {
        let keep = c.is_ascii_alphanumeric() || "_.-".contains(c);
        if keep {
            out.push(c);
        } else if !run {
            out.push('_');
        }
        run = !keep;
    }
    out.truncate(80);
    if out.is_empty() {
        "project".to_string()
    } else {
        out
    }
}

/// The file a read of `path` is kept in.
pub fn file_for(path: &str) -> String {
    format!("{}.json", &sha256(path.as_bytes())[..24])
}

/// The bridge command of a queued material, placement or effect.
pub fn queued_command(edit: &Value) -> Value {
    let (path, ops) = (word(edit, "path"), items(edit.get("ops")));
    match word(edit, "kind") {
        "spawn" => object(&[("cmd", text("level_spawn")), ("path", text(path)), ("actors", Value::Arr(ops.to_vec()))]),
        "vfx" => {
            let mut fields = match ops.first() {
                Some(Value::Obj(f)) => f.clone(),
                _ => Vec::new(),
            };
            for (key, value) in [("cmd", "vfx_create"), ("path", path)] {
                match fields.iter_mut().find(|f| f.0 == key) {
                    Some(f) => f.1 = text(value),
                    None => fields.push((key.to_string(), text(value))),
                }
            }
            Value::Obj(fields)
        }
        _ => {
            let op = ops.first().cloned().unwrap_or(Value::Obj(Vec::new()));
            let arg = |key: &str, or: &str| match op.get(key) {
                None | Some(Value::Null) => text(or),
                v => text(&super::unity_edit::text(v)),
            };
            object(&[("cmd", text("level_material")), ("path", text(path)), ("actor", arg("actor", "")), ("component", arg("component", "")), ("slot", arg("slot", "0")), ("material", arg("material", ""))])
        }
    }
}

/// A graph's nodes (id → title), at most 400, to show what the engine changed.
pub fn node_sig(graph: Option<&Value>) -> Value {
    let mut out: Vec<(String, Value)> = Vec::new();
    let mut n = 0;
    for g in items(graph.and_then(|g| g.get("graphs"))) {
        for node in items(g.get("nodes")) {
            if n >= 400 {
                return Value::Obj(out);
            }
            n += 1;
            let title = match node.get("title") {
                None | Some(Value::Null) => word(node, "class"),
                _ => word(node, "title"),
            };
            let (id, title) = (word(node, "id"), text(head(title, 80)));
            match out.iter_mut().find(|f| f.0 == id) {
                Some(f) => f.1 = title,
                None => out.push((id.to_string(), title)),
            }
        }
    }
    Value::Obj(out)
}

/// An empty level list is not kept: a scan that was not ready would stick.
fn empty_levels(command: &str, answer: &Value) -> bool {
    command == "levels" && items(answer.get("levels")).is_empty()
}

fn read_json(file: &Path) -> Option<Value> {
    Value::parse(&String::from_utf8_lossy(&fs::read(file).ok()?))
}

fn write_json(file: &Path, value: &Value) -> Result<(), String> {
    let run = || -> std::io::Result<()> {
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(file, value.write())
    };
    run().map_err(|e| e.to_string())
}

fn same_path(a: &Path, b: &Path) -> bool {
    a == b || fs::canonicalize(a).ok().is_some_and(|a| fs::canonicalize(b).is_ok_and(|b| a == b))
}

impl UnrealBridge {
    /// `dir` keeps saved reads and the queue; `editor` is its name in messages.
    pub fn new(dir: PathBuf, editor: &'static str, id: Box<dyn Fn() -> String>, now: Box<dyn Fn() -> (String, f64)>) -> Self {
        Self { dir, editor, socket: None, headless: None, id, now, info: None, playing: false, last_project: None, last_file: None, changed_at: 0.0, redo: Vec::new() }
    }

    /// The editor's name in messages.
    pub(crate) fn editor_name(&self) -> &'static str {
        self.editor
    }

    /// The open editor's process id, when it said it.
    pub(crate) fn pid(&self) -> Option<u32> {
        self.info.as_ref().and_then(|i| i.get("pid")).and_then(Value::as_f64).map(|p| p as u32)
    }

    /// The store folder.
    pub(crate) fn dir(&self) -> &Path {
        &self.dir
    }

    /// The folder of the project's `.uproject`, when known.
    pub(crate) fn project_folder(&self) -> Option<PathBuf> {
        self.last_file.as_deref().and_then(Path::parent).map(Path::to_path_buf)
    }

    /// Reads a kept file.
    pub(crate) fn read(&self, file: &Path) -> Option<Value> {
        read_json(file)
    }

    /// Writes a kept file.
    pub(crate) fn write(&self, file: &Path, value: &Value) -> Result<(), String> {
        write_json(file, value)
    }

    /// Milliseconds since 1970 as `toISOString` writes them.
    pub(crate) fn iso(&self, ms: f64) -> String {
        iso(ms)
    }

    /// Whether an editor said hello on the open connection.
    pub fn is_connected(&self) -> bool {
        self.socket.is_some() && self.info.is_some()
    }

    /// The connection closed.
    pub fn disconnected(&mut self) {
        self.socket = None;
        self.info = None;
        self.playing = false;
    }

    /// Reads a message the editor sent.
    pub fn on_message(&mut self, message: &str) -> Event {
        let Some(msg) = Value::parse(message) else { return Event::Ignored };
        match msg.get("event").and_then(Value::as_str) {
            Some("hello") => {
                let file = msg.get("projectFile").and_then(Value::as_str).filter(|f| f.to_ascii_lowercase().ends_with(".uproject") && Path::new(f).exists());
                let pid = msg.get("pid").and_then(Value::as_f64).filter(|p| *p > 0.0 && p.fract() == 0.0);
                let or = |k: &str, d: &str| match msg.get(k) {
                    None | Some(Value::Null) => d.to_string(),
                    v => super::unity_edit::text(v),
                };
                let project = or("project", "Project");
                let mut info = vec![("project", text(&project)), ("engine", text(&or("engine", ""))), ("bridge", text(&or("bridge", "")))];
                if let Some(f) = file {
                    info.push(("projectFile", text(f)));
                    self.last_file = Some(PathBuf::from(f));
                }
                if let Some(p) = pid {
                    info.push(("pid", Value::number(p)));
                }
                info.push(("connectedAt", text(&(self.now)().0)));
                self.info = Some(object(&info));
                self.last_project = Some(project.clone());
                let mut last = vec![("last", text(&project))];
                if let Some(f) = &self.last_file {
                    last.push(("projectFile", text(&f.to_string_lossy())));
                }
                let _ = write_json(&self.dir.join("last.json"), &object(&last));
                Event::Connected
            }
            Some("play") => {
                self.playing = msg.get("on") == Some(&Value::Bool(true));
                Event::Play
            }
            Some("changed") => {
                self.changed_at = (self.now)().1;
                Event::Changed
            }
            _ => Event::Ignored,
        }
    }

    /// Asks the connected editor for its Blueprints and keeps the list, as it does after a hello.
    pub fn save_list(&mut self) -> Result<(), String> {
        let list = self.request("list", &[])?;
        let Some(project) = self.last_project() else { return Ok(()) };
        write_json(&self.dir.join(slug(&project)).join("list.json"), &list)
    }

    /// The project to show: the connected one, else the last one.
    pub fn last_project(&mut self) -> Option<String> {
        if let Some(info) = &self.info {
            return Some(word(info, "project").to_string());
        }
        if self.last_project.is_none() {
            let meta = read_json(&self.dir.join("last.json"))?;
            if let Some(f) = meta.get("projectFile").and_then(Value::as_str).filter(|f| f.to_ascii_lowercase().ends_with(".uproject")) {
                self.last_file = Some(PathBuf::from(f));
            }
            self.last_project = meta.get("last").and_then(Value::as_str).map(str::to_string);
        }
        self.last_project.clone().filter(|p| !p.is_empty())
    }

    fn not_known(&self) -> String {
        format!("The {} is closed and KesherAI does not know the project yet: open it once with the KesherAI Bridge plugin.", self.editor)
    }

    fn could_not(&self, answer: Option<&Value>) -> String {
        answer.and_then(|a| a.get("error")).and_then(Value::as_str).map_or_else(|| format!("The {} could not do that.", self.editor), str::to_string)
    }

    /// Runs commands in one headless editor start, the editor being closed.
    pub fn offline(&mut self, commands: &[Value], project_file: Option<&Path>) -> Result<Vec<Value>, String> {
        self.last_project();
        let file = project_file.map(Path::to_path_buf).or_else(|| self.last_file.clone()).filter(|f| f.exists());
        let not_known = self.not_known();
        let (Some(run), Some(file)) = (&mut self.headless, file) else { return Err(not_known) };
        let answers = run(&file, commands)?;
        if commands.iter().any(|c| !READ_ONLY.contains(&word(c, "cmd"))) {
            self.changed_at = (self.now)().1;
        }
        Ok(answers)
    }

    fn offline_one(&mut self, command: Value, project_file: Option<&Path>) -> Result<Value, String> {
        let answers = self.offline(&[command], project_file)?;
        match answers.first().filter(|a| a.get("ok") == Some(&Value::Bool(true))) {
            Some(a) => Ok(a.get("result").cloned().unwrap_or(Value::Null)),
            None => Err(self.could_not(answers.first())),
        }
    }

    /// Sends a command to the editor, or to a headless one when it is closed.
    pub fn request(&mut self, command: &str, args: &[(&str, Value)]) -> Result<Value, String> {
        let connected = self.is_connected();
        let id = connected.then(|| (self.id)());
        let mut fields: Vec<(&str, Value)> = id.iter().map(|id| ("id", text(id))).collect();
        fields.push(("cmd", text(command)));
        fields.extend(args.iter().cloned());
        if let (true, Some(socket)) = (connected, &mut self.socket) {
            let reply = Value::parse(&socket(&object(&fields).write())?);
            return match reply.as_ref().filter(|r| r.get("ok") == Some(&Value::Bool(true))) {
                Some(r) => Ok(r.get("result").cloned().unwrap_or(Value::Null)),
                None => Err(self.could_not(reply.as_ref())),
            };
        }
        if self.headless.is_some() && OFFLINE.contains(&command) {
            return self.offline_one(object(&fields), None);
        }
        Err(format!("The {} is not connected. Open your project with the KesherAI Bridge plugin.", self.editor))
    }

    fn standin(&self, project: &str, command: &str, path: &str) -> PathBuf {
        self.dir.join(slug(project)).join("standin").join(format!("{command}-{}", file_for(path)))
    }

    /// The copy of a read kept here, without asking any editor.
    pub fn kept_stand_in(&mut self, command: &str, path: &str) -> Option<Value> {
        let project = self.last_project()?;
        read_json(&self.standin(&project, command, path)).filter(|v| !empty_levels(command, v))
    }

    /// A level, its levels or a mesh: from the open editor (and kept), else the copy kept, else a headless editor.
    pub fn read_stand_in(&mut self, command: &str, path: &str, project_file: Option<&Path>) -> Result<Value, String> {
        let other = project_file.is_some_and(|f| !(self.is_connected() && self.last_file.as_deref().is_some_and(|l| same_path(l, f))));
        let project = match project_file.filter(|_| other) {
            Some(f) => Some(f.file_name().map(|n| n.to_string_lossy().trim_end_matches(".uproject").to_string()).unwrap_or_default()),
            None => self.last_project(),
        };
        let project = project.filter(|p| !p.is_empty()).ok_or_else(|| format!("KesherAI does not know the project yet: open it once in the {} with the KesherAI Bridge plugin.", self.editor))?;
        let file = self.standin(&project, command, path);
        let kept = || {
            read_json(&file).filter(|v| !empty_levels(command, v)).map(|v| {
                let mut fields = match v {
                    Value::Obj(f) => f,
                    _ => Vec::new(),
                };
                fields.retain(|f| f.0 != "cached");
                fields.push(("cached".to_string(), Value::Bool(true)));
                Value::Obj(fields)
            })
        };
        let live = !other && self.is_connected();
        if !live {
            if let Some(kept) = kept() {
                return Ok(kept);
            }
        }
        let answer = if other {
            self.offline_one(object(&[("cmd", text(command)), ("path", text(path))]), project_file)
        } else {
            self.request(command, &[("path", text(path))])
        };
        let answer = match answer {
            Ok(answer) => answer,
            Err(e) => return kept().filter(|_| live).ok_or(e),
        };
        if !empty_levels(command, &answer) {
            write_json(&file, &answer)?;
        }
        Ok(answer)
    }

    /// The kept copy of a level is old now.
    fn forget_level(&mut self, project: Option<String>, path: &str) {
        if let Some(project) = project.or_else(|| self.last_project()) {
            let _ = fs::remove_file(self.standin(&project, "level", path));
        }
    }

    /// A material in one slot of a level actor's mesh.
    pub fn material(&mut self, path: &str, args: &Value) -> Result<Value, String> {
        let mut all = vec![("path", text(path))];
        if let Value::Obj(f) = args {
            all.extend(f.iter().map(|(k, v)| (k.as_str(), v.clone())));
        }
        let answer = self.request("level_material", &all)?;
        self.forget_level(None, path);
        Ok(answer)
    }

    /// The stand-in's moves into the level.
    pub fn move_actors(&mut self, path: &str, moves: &[Value], project_file: Option<&Path>) -> Result<Value, String> {
        let other = project_file.is_some_and(|f| !(self.is_connected() && self.last_file.as_deref().is_some_and(|l| same_path(l, f))));
        let args = [("path", text(path)), ("moves", Value::Arr(moves.to_vec()))];
        let answer = if other {
            self.offline_one(object(&[("cmd", text("level_move")), args[0].clone(), args[1].clone()]), project_file)?
        } else {
            self.request("level_move", &args)?
        };
        let project = project_file.filter(|_| other).and_then(Path::file_name).map(|n| n.to_string_lossy().trim_end_matches(".uproject").to_string());
        self.forget_level(project, path);
        Ok(answer)
    }

    /// The changes waiting for the editor.
    pub fn queue(&self) -> Vec<Value> {
        match read_json(&self.dir.join("queue.json")) {
            Some(Value::Arr(q)) => q,
            _ => Vec::new(),
        }
    }

    pub(crate) fn save_queue(&self, queue: Vec<Value>) -> Result<(), String> {
        write_json(&self.dir.join("queue.json"), &Value::Arr(queue))
    }

    /// Keeps a change for when the editor connects; the answer is it, with its id and time.
    pub fn add(&mut self, edit: &Value) -> Result<Value, String> {
        let fields = match edit {
            Value::Obj(f) => f.clone(),
            _ => return Err("A change is an object.".to_string()),
        };
        let mut item: Vec<(String, Value)> = Vec::new();
        if word(edit, "kind") != "create" && word(edit, "baseAt").is_empty() {
            let saved = read_json(&self.dir.join(slug(word(edit, "project"))).join("graphs").join(file_for(word(edit, "path"))));
            if let Some(saved) = saved {
                if let Some(at) = saved.get("savedAt") {
                    item.push(("baseAt".to_string(), at.clone()));
                }
                item.push(("baseSig".to_string(), node_sig(saved.get("graph"))));
            }
        }
        for (key, value) in fields.into_iter().chain([("id".to_string(), text(&(self.id)())), ("at".to_string(), text(&(self.now)().0))]) {
            match item.iter_mut().find(|f| f.0 == key) {
                Some(f) => f.1 = value,
                None => item.push((key, value)),
            }
        }
        let item = Value::Obj(item);
        let mut queue = self.queue();
        queue.push(item.clone());
        self.save_queue(queue)?;
        Ok(item)
    }

    /// Removes a waiting change; whether it was there.
    pub fn unqueue(&mut self, id: &str) -> Result<bool, String> {
        let mut queue = self.queue();
        let before = queue.len();
        queue.retain(|q| word(q, "id") != id);
        let changed = queue.len() != before;
        self.save_queue(queue)?;
        Ok(changed)
    }
}

impl Bridge for UnrealBridge {
    fn connected(&self) -> bool {
        self.is_connected()
    }

    fn available(&self) -> bool {
        self.is_connected() || (self.headless.is_some() && self.last_file.as_ref().is_some_and(|f| f.exists()))
    }

    fn stand_in(&mut self, command: &str, level: Option<&str>) -> Result<Value, String> {
        self.read_stand_in(command, level.unwrap_or(""), None)
    }

    fn kept(&mut self, level: &str) -> Option<Value> {
        self.kept_stand_in("level", level)
    }

    fn project(&mut self) -> Option<String> {
        self.last_project()
    }

    fn apply_material(&mut self, level: &str, change: &Value) -> Result<Value, String> {
        self.material(level, change)
    }

    fn request(&mut self, command: &str, payload: &Value) -> Result<Value, String> {
        let args: Vec<(&str, Value)> = match payload {
            Value::Obj(fields) => fields.iter().map(|(k, v)| (k.as_str(), v.clone())).collect(),
            _ => Vec::new(),
        };
        UnrealBridge::request(self, command, &args)
    }

    fn enqueue(&mut self, edit: Value) -> Result<(), String> {
        self.add(&edit).map(|_| ())
    }
}
