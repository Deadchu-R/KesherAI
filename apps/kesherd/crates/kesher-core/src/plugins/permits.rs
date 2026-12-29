//! JSH-02: what kesherd checks before a plugin's process starts and again on every call. The refusals are those of
//! `plugins.ts` (a taken id or tool name, another plugin API, a plugin that is off) and of `plugin-runner.ts` (a tool or
//! provider it never registered). The permissions themselves are enforced inside the process (runner and sandbox).
//!
//! Plugins carry no signature, so kesherd adds one of its own: when the user turns a plugin on, the app keeps an
//! [`Approval`] (a hash of every file and the permissions shown). A changed file or a new permission is refused.

use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use crate::hash::sha256;
use crate::json::Value;
use crate::plugin_store::parse_manifest;
use crate::plugins::host::Registered;

/// `PLUGIN_API_VERSION`.
pub const API_VERSION: f64 = 1.0;

/// The most files and bytes of one plugin folder.
const MOST_FILES: usize = 20_000;
const MOST_BYTES: u64 = 300 * 1024 * 1024;

/// What a provider may be asked to do (`plugin-runner.ts`).
const PROVIDER_METHODS: [&str; 7] = ["checkHealth", "listModels", "chat", "chatWithTools", "generateImage", "generateVideo", "embed"];

/// A folder's parsed manifest; `None` when it has no `kesher-plugin.json`.
///
/// # Errors
/// `kesher-plugin.json: ...`, as the list of plugins shows it.
pub fn read_manifest(dir: &Path) -> Result<Option<Value>, String> {
    let bad = |why: String| format!("kesher-plugin.json: {why}");
    let text = match fs::read_to_string(dir.join("kesher-plugin.json")) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(bad(e.to_string())),
    };
    let json = Value::parse(&text).ok_or_else(|| bad("not JSON".to_string()))?;
    parse_manifest(&json).map(Some).map_err(bad)
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The strings of a member that is a list.
fn names(v: &Value, key: &str) -> Vec<String> {
    match v.get(key) {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

/// What a found plugin is, before anything of it runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Gate {
    /// Turned off (or an example nobody turned on).
    Off,
    /// No code: only pages and programs.
    Mod,
    /// Code to run: its main file, relative to the folder.
    Run(String),
}

/// `loadOne` up to the process. `seen` collects the ids of the plugins found so far.
///
/// # Errors
/// The text the list of plugins shows.
pub fn gate(manifest: &Value, dir: &Path, enabled: Option<bool>, seen: &mut HashSet<String>) -> Result<Gate, String> {
    let id = text(manifest, "id");
    if !seen.insert(id.to_string()) {
        return Err(format!("Another plugin already uses the id \"{id}\""));
    }
    if enabled == Some(false) || (id.starts_with("example-") && enabled != Some(true)) {
        return Ok(Gate::Off);
    }
    let api = manifest.get("kesher").and_then(|k| k.get("apiVersion")).and_then(Value::as_f64).unwrap_or_default();
    if api != API_VERSION {
        return Err(format!("Built for plugin API v{api}, this app has v{API_VERSION}"));
    }
    let main = match manifest.get("main").and_then(Value::as_str) {
        Some(main) => main,
        None if dir.join("dist").join("index.js").exists() => "dist/index.js",
        None => return Ok(Gate::Mod),
    };
    if main.is_empty() {
        return Ok(Gate::Mod);
    }
    // Code outside the folder would not be covered by the approval.
    if !Path::new(main).components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir)) {
        return Err(format!("The plugin {id} names a main file outside its folder."));
    }
    Ok(Gate::Run(main.to_string()))
}

/// A folder's files: what they hold (`hash`) and a cheap sign that one was touched (`stamp`).
#[derive(Debug, Clone, PartialEq, Eq)]
struct Files {
    hash: String,
    stamp: String,
}

/// Every file of the folder, in order, links as their targets.
fn walk(dir: &Path) -> Result<Vec<(String, PathBuf, fs::Metadata)>, String> {
    let unreadable = |e: std::io::Error| format!("The plugin's files could not be read: {e}");
    let mut all = Vec::new();
    let mut folders = vec![dir.to_path_buf()];
    let mut bytes = 0u64;
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(&folder).map_err(unreadable)? {
            let path = entry.map_err(unreadable)?.path();
            let about = fs::symlink_metadata(&path).map_err(unreadable)?;
            if about.is_dir() {
                folders.push(path);
                continue;
            }
            bytes = bytes.saturating_add(about.len());
            let name = path.strip_prefix(dir).map(|p| p.to_string_lossy().replace('\\', "/")).unwrap_or_default();
            all.push((name, path, about));
            if all.len() > MOST_FILES || bytes > MOST_BYTES {
                return Err("The plugin's folder is too large to check.".to_string());
            }
        }
    }
    all.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(all)
}

fn stamp(files: &[(String, PathBuf, fs::Metadata)]) -> String {
    let mut all = String::new();
    for (name, _, about) in files {
        let when = about.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
        // The change time cannot be set back by a program.
        #[cfg(unix)]
        let changed = {
            use std::os::unix::fs::MetadataExt;
            (about.ctime(), about.ctime_nsec())
        };
        #[cfg(not(unix))]
        let changed = (0, 0);
        all.push_str(&format!("{name}\0{}\0{when}\0{changed:?}\n", about.len()));
    }
    sha256(all.as_bytes())
}

fn files(dir: &Path) -> Result<Files, String> {
    let found = walk(dir)?;
    let stamp = stamp(&found);
    let inside = fs::canonicalize(dir).map_err(|e| format!("The plugin's files could not be read: {e}"))?;
    let mut all = String::new();
    for (name, path, about) in &found {
        let content = if about.is_symlink() {
            // A link out of the folder leads to files the approval does not cover.
            let target = fs::canonicalize(path).ok().filter(|t| t.starts_with(&inside));
            let target = target.ok_or_else(|| format!("The plugin holds a link that leaves its folder: {name}"))?;
            format!("link {}", target.strip_prefix(&inside).unwrap_or(&target).to_string_lossy())
        } else if about.is_file() {
            let mut bytes = Vec::new();
            let read = fs::File::open(path).and_then(|f| f.take(MOST_BYTES).read_to_end(&mut bytes));
            read.map_err(|e| format!("The plugin's files could not be read: {e}"))?;
            sha256(&bytes)
        } else {
            return Err(format!("The plugin holds something that is not a file: {name}"));
        };
        all.push_str(&format!("{name}\0{content}\n"));
    }
    Ok(Files { hash: sha256(all.as_bytes()), stamp })
}

/// What the user agreed to when turning a plugin on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Approval {
    /// The hash of the folder then.
    pub fingerprint: String,
    /// The permissions shown then.
    pub permissions: Vec<String>,
}

impl Approval {
    /// The approval of the folder as it is now.
    ///
    /// # Errors
    /// The folder cannot be checked.
    pub fn of(dir: &Path, manifest: &Value) -> Result<Self, String> {
        Ok(Self { fingerprint: files(dir)?.hash, permissions: names(manifest, "permissions") })
    }
}

/// One plugin's permit to run: made before the start, asked on every call.
#[derive(Debug, Clone)]
pub struct Permit {
    id: String,
    dir: PathBuf,
    files: Files,
    permissions: Vec<String>,
    tools: Vec<String>,
    factories: Vec<String>,
}

fn changed(id: &str) -> String {
    format!("The files of the plugin {id} changed since it was turned on. Turn it on again to use them.")
}

impl Permit {
    /// Checks a plugin that passed [`gate`] against what was approved. No approval, no start.
    ///
    /// # Errors
    /// Not approved, a changed file, or a permission that was not shown.
    pub fn before_start(manifest: &Value, dir: &Path, approval: Option<&Approval>) -> Result<Self, String> {
        let id = text(manifest, "id").to_string();
        let approval = approval.ok_or_else(|| format!("The plugin {id} was not approved. Turn it on again."))?;
        let files = files(dir)?;
        if files.hash != approval.fingerprint {
            return Err(changed(&id));
        }
        let permissions = names(manifest, "permissions");
        if let Some(new) = permissions.iter().find(|p| !approval.permissions.contains(p)) {
            return Err(format!("The plugin {id} now asks for the \"{new}\" permission. Turn it on again to allow it."));
        }
        Ok(Self { id, dir: dir.to_path_buf(), files, permissions, tools: Vec::new(), factories: Vec::new() })
    }

    /// The permissions the process is started with.
    pub fn permissions(&self) -> &[String] {
        &self.permissions
    }

    /// The folder still holds the approved files. On Unix they are hashed again only when something was touched.
    fn unchanged(&mut self) -> Result<(), String> {
        let now = stamp(&walk(&self.dir).map_err(|_| changed(&self.id))?);
        // Without Unix's change time a rewrite of the same size can keep the stamp (two writes in one tick of the clock,
        // or a time set back), so there the contents are compared at every call.
        if cfg!(not(unix)) || now != self.files.stamp {
            let again = files(&self.dir).map_err(|_| changed(&self.id))?;
            if again.hash != self.files.hash {
                return Err(changed(&self.id));
            }
            self.files = again;
        }
        Ok(())
    }

    /// Takes what the plugin registered. `taken` holds every tool name in use and gets this plugin's.
    ///
    /// # Errors
    /// A file changed while the plugin started, or a tool name another one has.
    pub fn registered(&mut self, parts: &Registered, taken: &mut HashSet<String>) -> Result<(), String> {
        self.unchanged()?;
        let tools: Vec<String> = parts.tools.iter().map(|t| text(t, "name").to_string()).collect();
        let mut own = HashSet::new();
        if let Some(name) = tools.iter().find(|n| taken.contains(*n) || !own.insert(n.as_str())) {
            return Err(format!("Tool \"{name}\" is already registered"));
        }
        taken.extend(tools.iter().cloned());
        self.tools = tools;
        self.factories = parts.factories.iter().map(|f| text(f, "type").to_string()).collect();
        Ok(())
    }

    /// Checks one call (the runner's `tool`, `create` or `method` message).
    ///
    /// # Errors
    /// The plugin is off, a file changed, or the call names something it never registered.
    pub fn before_call(&mut self, message: &[(String, Value)], enabled: Option<bool>) -> Result<(), String> {
        if enabled == Some(false) {
            return Err(format!("The plugin {} is turned off.", self.id));
        }
        let field = |key: &str| message.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_str()).unwrap_or_default();
        match field("t") {
            "tool" if self.tools.iter().any(|t| t == field("name")) => {}
            "tool" => return Err(format!("No tool {}", field("name"))),
            "create" if self.factories.iter().any(|t| t == field("type")) => {}
            "create" => return Err(format!("No provider type {}", field("type"))),
            "method" if PROVIDER_METHODS.contains(&field("method")) => {}
            "method" => return Err(format!("The provider has no {}", field("method"))),
            other => return Err(format!("Unknown call {other}")),
        }
        self.unchanged()
    }
}
