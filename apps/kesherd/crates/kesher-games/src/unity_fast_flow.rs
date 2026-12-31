//! Running-editor orchestration for Unity's fast path.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

use kesher_base::json::Value;

use crate::{
    unity_edit::{fold, project_path},
    unity_fast::{checked_scripts, format_errors, scene_actions},
    unity_hub::{
        Editor, add_to_manifest, compare_versions, compiler_messages, parse_package_ref,
        project_editor_version, warm_editor_args,
    },
};

pub const LINK_IN_PROJECT: &str = "Assets/Editor/KesherLink.cs";
pub const ENDPOINT_FILE: &str = "Temp/kesher_link.json";
pub const START_TIMEOUT_MS: u64 = 600_000;
pub const REFRESH_TIMEOUT_MS: u64 = 300_000;
const IDLE_MS: u64 = 15 * 60_000;
const SCENE_TIMEOUT_MS: u64 = 120_000;
const NO_EDITOR: &str =
    "No Unity editor was found (Unity Hub's editor folders). Install one with Unity Hub.";

/// Copies the bridge source only when its contents differ.
pub fn install_link(project: &Path, source: &str) -> Result<bool, String> {
    let project = absolute_project(project)?;
    let file = contained_file(&project, LINK_IN_PROJECT, "Assets")?;
    let current = fs::read(&file).unwrap_or_default();
    if String::from_utf8_lossy(&current) == source {
        return Ok(false);
    }
    write_project_file(&file, source)?;
    Ok(true)
}

fn contained_file(project: &Path, relative: &str, root: &str) -> Result<PathBuf, String> {
    let (file, _) = project_path(project, relative, &[root])?;
    // project_path checks the closest existing ancestor. A dangling link can
    // look absent to exists() while a later write would still follow it.
    for part in file.ancestors().take_while(|part| *part != project) {
        if !part.exists() && part.symlink_metadata().is_ok() {
            return Err(format!("{relative} leads outside the Unity project."));
        }
    }
    Ok(file)
}

fn write_project_file(file: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    fs::write(file, text).map_err(|error| error.to_string())
}

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.map(|(key, value)| (key.to_owned(), value)).into())
}

fn absolute_project(project: &Path) -> Result<PathBuf, String> {
    let project = if project.as_os_str().is_empty() { Path::new(".") } else { project };
    std::path::absolute(project).map(|path| fold(&path)).map_err(|error| error.to_string())
}

fn project_key(project: &Path) -> String {
    let key = project.to_string_lossy();
    if cfg!(windows) { key.to_lowercase() } else { key.into_owned() }
}

/// The ready push or fallback result returned by the link.
#[derive(Debug, PartialEq)]
pub struct ReadyResult {
    pub state: String,
    pub errors: Vec<Value>,
    pub via: String,
}

/// The command surface of KesherLink. A host supplies the transport and ready-file fallback.
pub trait EditorLink {
    fn start(&mut self) -> Result<u16, String>;
    fn token(&self) -> &str;
    fn connected(&self, project: &Path) -> bool;
    fn readies(&self, project: &Path) -> u64;
    fn wait_ready(&mut self, project: &Path, after: Option<u64>, timeout_ms: u64) -> ReadyResult;
    fn send(&mut self, project: &Path, command: &str, args: Value, timeout_ms: u64) -> Result<String, String>;
}

/// A warm editor process owned by this flow.
pub trait WarmChild {
    fn has_exited(&mut self) -> bool;
    fn kill(&mut self);
}

/// Project authorization, editor discovery, spawning and time supplied by the host.
pub trait EditorHost {
    type Child: WarmChild;

    fn allowed(&self, project: &Path) -> bool;
    fn bridge_source(&self) -> Result<String, String>;
    fn editors(&mut self) -> Vec<Editor>;
    fn spawn(&mut self, exe: &str, args: &[String]) -> Result<Self::Child, String>;
    fn now_ms(&self) -> u64;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Connection {
    Connected,
    OpenEditor,
    Started,
}

#[derive(Debug, PartialEq)]
pub struct Boot {
    pub how: Connection,
    pub ready: ReadyResult,
}

#[derive(Default)]
pub struct PreviewOptions<'a> {
    pub scripts: &'a [Value],
    pub scene: Option<&'a Value>,
    pub screenshot: Option<bool>,
    pub width: Option<f64>,
    pub height: Option<f64>,
}

#[derive(Debug, PartialEq)]
pub struct PreviewResult {
    pub success: bool,
    pub errors: Vec<Value>,
    pub steps: Vec<String>,
    pub screenshot: Option<Vec<u8>>,
    pub seconds: f64,
}

struct WarmEditor<C> {
    project: PathBuf,
    child: C,
    idle_until: u64,
}

/// One flow owns the warm editors it starts. The host calls [`Self::reap_idle`] on its timer.
pub struct UnityFastFlow<L, H: EditorHost> {
    link: L,
    host: H,
    warm: HashMap<String, WarmEditor<H::Child>>,
}

impl<L: EditorLink, H: EditorHost> UnityFastFlow<L, H> {
    pub fn new(link: L, host: H) -> Self {
        Self { link, host, warm: HashMap::new() }
    }

    fn check_project(&self, project: &Path) -> Result<PathBuf, String> {
        let project = absolute_project(project)?;
        if !self.host.allowed(&project) {
            return Err("That folder is not one of your Unity projects (add it first, or make it with unity_create_project).".to_owned());
        }
        if !project.join("Assets").exists() {
            return Err("That is not a Unity project folder (no Assets/).".to_owned());
        }
        Ok(project)
    }

    fn touch(&mut self, key: &str) {
        if let Some(editor) = self.warm.get_mut(key) {
            editor.idle_until = self.host.now_ms().saturating_add(IDLE_MS);
        }
    }

    /// Removes exited children and quits editors whose fifteen minutes of inactivity have elapsed.
    pub fn reap_idle(&mut self) {
        self.warm.retain(|_, editor| !editor.child.has_exited());
        let now = self.host.now_ms();
        let expired: Vec<_> = self.warm.iter()
            .filter(|(_, editor)| editor.idle_until <= now)
            .map(|(key, _)| key.clone())
            .collect();
        for key in expired {
            self.stop_warm(&key);
        }
    }

    /// Starts the link, installs the bridge, and waits for the appropriate editor.
    pub fn ensure(&mut self, project: &Path, timeout_ms: u64) -> Result<Boot, String> {
        let project = self.check_project(project)?;
        let key = project_key(&project);
        if self.warm.get_mut(&key).is_some_and(|editor| editor.child.has_exited()) {
            self.warm.remove(&key);
        }
        let port = self.link.start()?;
        install_link(&project, &self.host.bridge_source()?)?;
        if self.link.connected(&project) {
            self.touch(&key);
            let ready = self.link.wait_ready(&project, None, timeout_ms);
            return Ok(Boot { how: Connection::Connected, ready });
        }

        if !self.warm.contains_key(&key) && project.join("Temp/UnityLockfile").exists() {
            let endpoint = contained_file(&project, ENDPOINT_FILE, "Temp")?;
            let info = object([
                ("port", Value::number(f64::from(port))),
                ("token", Value::text(self.link.token())),
            ]);
            write_project_file(&endpoint, &info.write())?;
            let ready = self.link.wait_ready(&project, None, timeout_ms.min(60_000));
            if ready.state == "ready" || self.link.connected(&project) {
                return Ok(Boot { how: Connection::OpenEditor, ready });
            }
            return Err("The project looks open in Unity, but its KesherLink did not connect within a minute. Let Unity finish compiling (KesherLink.cs is in Assets/Editor), or close Unity so KesherAI can start its own.".to_owned());
        }

        if let std::collections::hash_map::Entry::Vacant(entry) = self.warm.entry(key.clone()) {
            let version = project_editor_version(&project);
            let mut editors = self.host.editors();
            editors.sort_by(|a, b| compare_versions(&b.version, &a.version));
            let editor = editors.iter().find(|editor| Some(&editor.version) == version.as_ref())
                .or_else(|| editors.first())
                .ok_or(NO_EDITOR)?;
            let args = warm_editor_args(&project.to_string_lossy(), port, self.link.token());
            let child = self.host.spawn(&editor.exe, &args)?;
            entry.insert(WarmEditor { project: project.clone(), child, idle_until: 0 });
        }
        self.touch(&key);
        let mut ready = self.link.wait_ready(&project, None, timeout_ms);
        if ready.state != "ready" && ready.errors.is_empty() {
            let log = contained_file(&project, "Logs/kesher-warm.log", "Logs")
                .ok().and_then(|file| fs::read(file).ok()).unwrap_or_default();
            ready.errors = compiler_messages(&String::from_utf8_lossy(&log), 20);
        }
        Ok(Boot { how: Connection::Started, ready })
    }

    /// Stops an editor started by this flow, falling back to killing its child if quit fails.
    pub fn stop(&mut self, project: &Path) -> Result<bool, String> {
        Ok(self.stop_warm(&project_key(&absolute_project(project)?)))
    }

    fn stop_warm(&mut self, key: &str) -> bool {
        let Some(mut editor) = self.warm.remove(key) else { return false };
        if editor.child.has_exited() {
            return false;
        }
        if self.link.send(&editor.project, "quit", object([]), 10_000).is_err() {
            editor.child.kill();
        }
        true
    }

    /// Imports changed files and waits for a new ready push after the refresh.
    pub fn refresh(&mut self, project: &Path, timeout_ms: u64) -> Result<ReadyResult, String> {
        let before = self.link.readies(project);
        self.link.send(project, "refresh", object([]), timeout_ms)?;
        Ok(self.link.wait_ready(project, Some(before), timeout_ms))
    }

    /// Adds a package through the connected editor or through the project's manifest.
    pub fn add_package(&mut self, project: &Path, reference: &str) -> Result<String, String> {
        let project = self.check_project(project)?;
        let (id, version) = parse_package_ref(reference).ok_or_else(|| {
            format!("\"{reference}\" is not a package id (e.g. com.unity.cinemachine or com.unity.cinemachine@3.1.2).")
        })?;
        let package = if version.is_empty() { id.clone() } else { format!("{id}@{version}") };
        if self.link.connected(&project) {
            let before = self.link.readies(&project);
            let said = self.link.send(&project, "add_package", object([("package", Value::text(package))]), START_TIMEOUT_MS)?;
            let ready = self.link.wait_ready(&project, Some(before), START_TIMEOUT_MS);
            let status = if ready.state != "ready" {
                "Unity did not say ready within 10 minutes.".to_owned()
            } else if ready.errors.is_empty() {
                "Unity is ready.".to_owned()
            } else {
                format!("Unity is ready with {} compile errors:\n{}", ready.errors.len(), format_errors(&ready.errors))
            };
            return Ok(format!("{said}\n{status}"));
        }
        let manifest = contained_file(&project, "Packages/manifest.json", "Packages")?;
        let current = fs::read(&manifest).map_err(|error| error.to_string())?;
        write_project_file(&manifest, &add_to_manifest(&String::from_utf8_lossy(&current), &id, &version)?)?;
        Ok(format!("Added {package} to Packages/manifest.json; Unity resolves it when the project opens."))
    }

    /// Writes checked scripts, waits for a clean compile, sets up the scene and optionally captures it.
    pub fn build_and_preview(&mut self, project: &Path, options: PreviewOptions<'_>) -> Result<PreviewResult, String> {
        let started = self.host.now_ms();
        let project = self.check_project(project)?;
        let files = checked_scripts(&project, options.scripts)?;
        let actions = scene_actions(options.scene)?;
        for (_, relative, _) in &files {
            contained_file(&project, relative, "Assets")?;
        }
        for (file, _, code) in &files {
            write_project_file(file, code)?;
        }
        let wrote = !files.is_empty();
        let mut steps = Vec::new();
        if wrote {
            let names: Vec<_> = files.iter().map(|(_, relative, _)| relative.as_str()).collect();
            steps.push(format!("Wrote {}.", names.join(", ")));
        }

        let Boot { how, mut ready } = self.ensure(&project, START_TIMEOUT_MS)?;
        steps.push(match how {
            Connection::Started => "Started Unity in the background (batch mode).",
            Connection::OpenEditor => "Connected to the open Unity Editor.",
            Connection::Connected => "Unity was already connected.",
        }.to_owned());
        if ready.state == "ready" && how != Connection::Started && wrote {
            ready = self.refresh(&project, REFRESH_TIMEOUT_MS)?;
        }
        let mut result = PreviewResult {
            success: false, errors: ready.errors, steps, screenshot: None, seconds: 0.0,
        };
        if ready.state != "ready" {
            result.steps.push("Unity did not become ready in time.".to_owned());
        } else {
            result.errors.retain(|error| error.get("severity").and_then(Value::as_str) == Some("error"));
            if result.errors.is_empty() {
                if wrote {
                    result.steps.push("Compiled with no errors.".to_owned());
                }
                result.screenshot = self.preview_scene(&project, &actions, &options, &mut result.steps)?;
                self.touch(&project_key(&project));
                result.success = true;
            } else {
                result.steps.push(format!("Compile failed with {} error(s); nothing else was done.", result.errors.len()));
            }
        }
        result.seconds = (self.host.now_ms().saturating_sub(started) as f64 / 100.0).round() / 10.0;
        Ok(result)
    }

    fn preview_scene(&mut self, project: &Path, actions: &[Value], options: &PreviewOptions<'_>, steps: &mut Vec<String>) -> Result<Option<Vec<u8>>, String> {
        let screenshot = options.screenshot != Some(false);
        let kind = |action: &Value, name| action.get("type").and_then(Value::as_str) == Some(name);
        let opened = actions.iter().find(|action| kind(action, "open_scene"));
        if !actions.is_empty() || screenshot {
            let args = opened.and_then(|action| action.get("path"))
                .map_or_else(|| object([]), |path| object([("path", path.clone())]));
            steps.push(self.link.send(project, "ensure_scene", args, SCENE_TIMEOUT_MS)?);
        }

        let mut created = false;
        let mut saved = false;
        for action in actions {
            let field = |name, default| action.get(name).cloned().unwrap_or(default);
            if kind(action, "create_primitive") {
                let zero = || Value::Arr(vec![Value::number(0.0); 3]);
                let args = object([
                    ("primitive", field("primitive", Value::text("Cube"))),
                    ("name", field("name", Value::text(""))),
                    ("components", field("components", Value::Arr(vec![]))),
                    ("position", field("position", zero())),
                    ("rotation", field("rotation", zero())),
                ]);
                steps.push(self.link.send(project, "create_primitive", args, SCENE_TIMEOUT_MS)?);
                created = true;
            } else if kind(action, "save_scene") {
                let args = object([("path", field("path", Value::text("")))]);
                steps.push(self.link.send(project, "save_scene", args, SCENE_TIMEOUT_MS)?);
                saved = true;
            }
        }
        if created && !saved {
            steps.push(self.link.send(project, "save_scene", object([("path", Value::text(""))]), SCENE_TIMEOUT_MS)?);
        }

        if !screenshot {
            return Ok(None);
        }
        let relative = format!("Temp/kesher-shot-{}.png", self.host.now_ms());
        contained_file(project, &relative, "Temp")?;
        let args = object([
            ("path", Value::text(&relative)),
            ("width", Value::number(options.width.unwrap_or(1280.0))),
            ("height", Value::number(options.height.unwrap_or(720.0))),
        ]);
        self.link.send(project, "screenshot", args, SCENE_TIMEOUT_MS)?;
        let file = contained_file(project, &relative, "Temp")?;
        let bytes = fs::read(file).map_err(|error| error.to_string())?;
        steps.push("Took a picture.".to_owned());
        Ok(Some(bytes))
    }
}
