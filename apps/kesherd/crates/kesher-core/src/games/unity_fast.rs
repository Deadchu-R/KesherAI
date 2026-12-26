//! The parts of Unity's fast path that need no running editor (K139), as unity-fast.ts and unity-fast-tools.ts do
//! them: change them together (`tests/games_unity_fast.rs`). What a new project needs before Unity is started, the
//! checks of the scripts and scene actions a model sends, and the words of the answers. The warm editor and its link
//! are a running program the app holds (D5 in docs/KESHERD.md). Asked through `POST /v1/unity-fast`
//! (`endpoints/unity_fast.rs`): a new project, the scripts and the scene actions.

use std::path::{Path, PathBuf};

use super::unity_edit::{js, length, project_path, text};
use super::unity_hub::{create_project_args, groups, pattern, pick_template, Editor};
use crate::chat_search::is_letter;
use crate::json::Value;

const MAX_SCRIPT: usize = 300_000;

/// A new project, ready to be made.
#[derive(Debug, Clone, PartialEq)]
pub struct NewProject {
    /// Its folder, not yet there.
    pub path: PathBuf,
    /// The editor program and its arguments.
    pub exe: String,
    pub args: Vec<String>,
    /// The editor's version and the template's id.
    pub version: String,
    pub template: String,
}

/// What `createProject` checks before it starts Unity. An empty `parent` is `Unity Projects` under `home` (made
/// here); `editors` are newest first.
pub fn new_project(name: &str, parent: &str, template: &str, editor: &str, home: &Path, editors: &[Editor]) -> Result<NewProject, String> {
    let name = name.trim();
    let part = |c: char| is_letter(c) || c == ' ' || c == '_' || c == '-';
    if !(1..=60).contains(&name.chars().count()) || !name.chars().all(part) || !name.starts_with(is_letter) {
        return Err("Use a name with letters, numbers, spaces, - or _ (up to 60).".to_string());
    }
    let parent = parent.trim();
    let given = if parent.is_empty() { home.join("Unity Projects") } else { PathBuf::from(parent) };
    if parent.is_empty() {
        std::fs::create_dir_all(&given).map_err(|e| e.to_string())?;
    }
    if !given.is_absolute() || !given.is_dir() {
        return Err("Choose a folder that exists for the new project (a full path).".to_string());
    }
    let path = given.components().collect::<PathBuf>().join(name);
    if path.exists() {
        return Err(format!("There is already a folder named {name} there."));
    }
    let found = if editor.is_empty() { editors.first() } else { editors.iter().find(|e| e.version == editor) };
    let Some(found) = found else {
        return Err(if editors.is_empty() {
            "No Unity editor was found (Unity Hub's editor folders). Install one with Unity Hub.".to_string()
        } else {
            format!("Unity {editor} is not installed; installed: {}.", editors.iter().map(|e| e.version.as_str()).collect::<Vec<_>>().join(", "))
        });
    };
    let want = if template.is_empty() { "urp" } else { template };
    let Some(picked) = pick_template(&found.templates, want) else {
        let mut ids: Vec<&str> = Vec::new();
        for t in &found.templates {
            if !ids.contains(&t.id.as_str()) {
                ids.push(&t.id);
            }
        }
        let has = if ids.is_empty() { "none".to_string() } else { ids.join(", ") };
        let asked = if template.is_empty() { "URP" } else { template };
        return Err(format!("Unity {} has no {asked} template; it has: {has}.", found.version));
    };
    let args = create_project_args(&path.to_string_lossy(), &picked.file);
    Ok(NewProject { path, exe: found.exe.clone(), args, version: found.version.clone(), template: picked.id.clone() })
}

/// The scripts of `buildAndPreview`, all checked before any is written: `(file, path in the project, code)`.
pub fn checked_scripts(project: &Path, scripts: &[Value]) -> Result<Vec<(PathBuf, String, String)>, String> {
    let mut out = Vec::new();
    for s in scripts {
        let (abs, rel) = project_path(project, &text(s.get("path")), &["Assets"])?;
        if groups(pattern!(r"(?i)\.(cs|shader|hlsl|cginc|uss|uxml|asmdef|asmref)$"), &rel).is_none() {
            return Err(format!("{rel}: only code files (.cs, .shader, .uss, .uxml, .asmdef…) can be written here."));
        }
        let code = s.get("code").and_then(Value::as_str).filter(|c| length(c) <= MAX_SCRIPT);
        let Some(code) = code else { return Err(format!("{rel}: give the whole file as text (up to {MAX_SCRIPT} characters).")) };
        out.push((abs, rel, code.to_string()));
    }
    if out.len() > 20 {
        return Err("Up to 20 files in one call.".to_string());
    }
    Ok(out)
}

/// Checks the scene actions a model sent (`sceneActions`); `None` is no list.
pub fn scene_actions(list: Option<&Value>) -> Result<Vec<Value>, String> {
    let list = match list {
        None => return Ok(Vec::new()),
        Some(Value::Arr(a)) if a.len() <= 30 => a,
        _ => return Err("sceneSetup is a list of up to 30 actions.".to_string()),
    };
    let scene = |v: Option<&Value>| v.and_then(Value::as_str).filter(|p| groups(pattern!(r"^Assets/[A-Za-z0-9_ ./-]{1,200}\.unity$"), p).is_some() && !p.contains("..")).map(str::to_string);
    let vector = |v: Option<&Value>| match v {
        Some(Value::Arr(a)) if a.len() == 3 && a.iter().all(|x| x.as_f64().is_some_and(f64::is_finite)) => v.cloned(),
        _ => None,
    };
    let action = |i: usize, a: &Value| -> Result<Value, String> {
        let n = i + 1;
        let kind = a.get("type").and_then(Value::as_str).unwrap_or("");
        let mut out = vec![("type", Value::text(kind))];
        match kind {
            "open_scene" => {
                let path = scene(a.get("path")).ok_or_else(|| format!("Action {n}: open_scene needs a path like Assets/Scenes/Main.unity."))?;
                out.push(("path", Value::text(path)));
            }
            "save_scene" => {
                if a.get("path").is_some() {
                    let path = scene(a.get("path")).ok_or_else(|| format!("Action {n}: save_scene path is like Assets/Scenes/Main.unity."))?;
                    out.push(("path", Value::text(path)));
                }
            }
            "create_primitive" => {
                let primitive = match a.get("primitive") {
                    None => Some("Cube"),
                    Some(v) => v.as_str().filter(|p| ["Cube", "Sphere", "Capsule", "Cylinder", "Plane", "Quad"].iter().any(|k| k.eq_ignore_ascii_case(p))),
                };
                let primitive = primitive.ok_or_else(|| format!("Action {n}: primitive is Cube, Sphere, Capsule, Cylinder, Plane or Quad."))?;
                let components: Vec<String> = match a.get("components") {
                    Some(Value::Arr(all)) => all.iter().map(|c| if *c == Value::Null { "null".to_string() } else { text(Some(c)) }).collect(),
                    _ => Vec::new(),
                };
                if components.len() > 10 || components.iter().any(|c| groups(pattern!(r"^[A-Za-z_][A-Za-z0-9_.]{0,120}$"), c).is_none()) {
                    return Err(format!("Action {n}: components are up to 10 type names."));
                }
                out.push(("primitive", Value::text(primitive)));
                out.push(("components", Value::Arr(components.into_iter().map(Value::text).collect())));
                let plain = |s: &&str| (1..=80).contains(&s.chars().count()) && s.chars().all(|c| is_letter(c) || " _().-".contains(c));
                if let Some(name) = a.get("name").and_then(Value::as_str).filter(plain) {
                    out.push(("name", Value::text(name)));
                }
                out.extend(vector(a.get("position")).map(|v| ("position", v)));
                out.extend(vector(a.get("rotation")).map(|v| ("rotation", v)));
            }
            _ => return Err(format!("Action {n}: type is open_scene, create_primitive or save_scene.")),
        }
        Ok(Value::Obj(out.into_iter().map(|(k, v)| (k.to_string(), v)).collect()))
    };
    list.iter().enumerate().map(|(i, a)| action(i, a)).collect()
}

/// Compile errors as short lines for the model.
pub fn format_errors(errors: &[Value]) -> String {
    let line = |e: &Value| {
        let [file, line, column, severity, code, message] = ["file", "line", "column", "severity", "code", "message"].map(|k| text(e.get(k)));
        format!("{file}({line},{column}): {severity} {code}: {message}")
    };
    errors.iter().map(line).collect::<Vec<_>>().join("\n")
}

/// The words of `unity_wait_ready`: `how` is `connected`, `open-editor` or `started`.
pub fn ready_text(how: &str, state: &str, seconds: f64, errors: &[Value]) -> String {
    let who = match how {
        "started" => "a background editor KesherAI started",
        "open-editor" => "your open Unity Editor",
        _ => "the connected editor",
    };
    if state != "ready" {
        let more = if errors.is_empty() { String::new() } else { format!("\n{}", format_errors(errors)) };
        return format!("Unity ({who}) did not become ready within {} s (state: {state}).{more}", js(seconds));
    }
    let said = if errors.is_empty() { " No compile errors.".to_string() } else { format!(" Compile errors:\n{}", format_errors(errors)) };
    format!("Unity is ready ({who}).{said}")
}

/// The words of `unity_build_and_preview`.
pub fn preview_text(success: bool, seconds: f64, steps: &[String], errors: &[Value]) -> String {
    let mut lines = vec![format!("{} in {} s.", if success { "Success" } else { "Failed" }, js(seconds))];
    lines.extend(steps.iter().map(|s| format!("- {s}")));
    if !errors.is_empty() {
        lines.push("Compile errors (fix and call again):".to_string());
        lines.push(format_errors(errors));
    }
    lines.join("\n")
}
