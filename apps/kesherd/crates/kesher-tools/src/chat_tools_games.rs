//! The decisions of `packages/core/src/chat-tools-games.ts`: which project files an engine chat tool is about to write
//! ([`engine_writes`]) and the checkpoint kept before such a tool runs ([`before_run`], from `withCheckpoints`).
//! The disk is behind [`CheckpointStore`]; nothing here touches it.
//!
//! Not ported yet: `gameTools` itself (it builds about thirty tools of other modules that are not in Rust: Unity, Unreal,
//! Godot, the model editor, level design, phones). When they are, it can use [`ProjectDirs`] and [`before_run`] as they are.
//!
//! Paths are joined with `/` (Node's `join` on Windows writes `\`); a path with a `\` in it is not special here.
//! Two spots in the TypeScript look odd and are copied: `unreal_play_test` tests `input.plan` as an object, so an array
//! counts (its `name` is then undefined, so no file), and `level_arrange` with a Unity scene and no Unity project gives nothing.

use kesher_base::js;
use kesher_base::json::Value;

/// The folders of the projects a chat's engine tools work on.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ProjectDirs {
    pub unity: Option<String>,
    pub unreal: Option<String>,
    pub godot: Option<String>,
}

/// The engines that have checkpoints.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum GameEngine {
    Unity,
    Unreal,
    Godot,
}

impl GameEngine {
    /// The name the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            GameEngine::Unity => "unity",
            GameEngine::Unreal => "unreal",
            GameEngine::Godot => "godot",
        }
    }
}

/// The files a tool is about to write.
#[derive(Debug, Clone, PartialEq)]
pub struct EngineWrites {
    pub engine: GameEngine,
    pub project: String,
    pub files: Vec<String>,
}

impl EngineWrites {
    /// As the TypeScript's object (`engine`, `project`, `files`), or `null` for none.
    pub fn to_value(found: &Option<EngineWrites>) -> Value {
        match found {
            None => Value::Null,
            Some(w) => Value::Obj(vec![
                ("engine".into(), Value::text(w.engine.as_str())),
                ("project".into(), Value::text(w.project.clone())),
                ("files".into(), Value::Arr(w.files.iter().map(|f| Value::text(f.clone())).collect())),
            ]),
        }
    }
}

/// Node's `path.join` (posix form): the parts with `/`, then `.`, `..` and repeated `/` resolved.
fn join(parts: &[&str]) -> String {
    let joined: Vec<&str> = parts.iter().copied().filter(|p| !p.is_empty()).collect();
    if joined.is_empty() {
        return ".".into();
    }
    let text = joined.join("/");
    let absolute = text.starts_with('/');
    let trailing = text.ends_with('/');
    let mut out: Vec<&str> = Vec::new();
    for seg in text.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if out.last().is_some_and(|l| *l != "..") {
                    out.pop();
                } else if !absolute {
                    out.push("..");
                }
            }
            s => out.push(s),
        }
    }
    let mut path = out.join("/");
    if path.is_empty() && !absolute {
        path = ".".into();
    }
    if trailing && !path.is_empty() && path != "." {
        path.push('/');
    } else if trailing && path == "." {
        path = "./".into();
    }
    if absolute { format!("/{path}") } else { path }
}

/// Node's `path.basename`.
fn basename(path: &str) -> &str {
    let t = path.trim_end_matches('/');
    t.rsplit('/').next().unwrap_or("")
}

/// JavaScript's `String(value)` for a JSON value.
pub(crate) fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Num(_) => v.as_f64().map(|x| match Value::number(x) {
            Value::Num(t) => t,
            _ => "NaN".into(),
        }).unwrap_or_else(|| "NaN".into()),
        Value::Str(s) => s.clone(),
        Value::Arr(items) => items.iter().map(|i| if matches!(i, Value::Null) { String::new() } else { js_string(i) }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
    }
}

fn is_js_line_end(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// `/^(Assets|Packages)\/.+\.unity$/i`.
fn unity_scene(s: &str) -> bool {
    let lower_prefix = |p: &str| s.len() >= p.len() && s.is_char_boundary(p.len()) && s[..p.len()].eq_ignore_ascii_case(p);
    let rest = if lower_prefix("Assets/") {
        &s["Assets/".len()..]
    } else if lower_prefix("Packages/") {
        &s["Packages/".len()..]
    } else {
        return false;
    };
    let cut = rest.len().saturating_sub(".unity".len());
    if rest.len() < ".unity".len() + 1 || !rest.is_char_boundary(cut) || !rest[cut..].eq_ignore_ascii_case(".unity") {
        return false;
    }
    !rest[..cut].chars().any(is_js_line_end)
}

/// `/^\/Game\/([^.]+)(?:\.[^/]*)?$/`: the package path of an Unreal object path.
fn game_package(object_path: &str) -> Option<&str> {
    let rest = object_path.strip_prefix("/Game/")?;
    let (package, tail) = match rest.find('.') {
        Some(i) => (&rest[..i], Some(&rest[i + 1..])),
        None => (rest, None),
    };
    if package.is_empty() || tail.is_some_and(|t| t.contains('/')) {
        return None;
    }
    Some(package)
}

/// `unrealAssetFile` (game-sync.ts): Content/<package>.uasset.
fn unreal_asset_file(project: &str, object_path: &str) -> Option<String> {
    let package = game_package(object_path)?;
    if package.split('/').any(|p| p == ".." || p.is_empty()) {
        return None;
    }
    Some(join(&[project, "Content", &format!("{package}.uasset")]))
}

/// `unrealLevelFile` (game-sync.ts): the same with `.umap`.
pub fn unreal_level_file(project: &str, level: &str) -> Option<String> {
    unreal_asset_file(project, level).map(|f| format!("{}.umap", f.strip_suffix(".uasset").unwrap_or(&f)))
}

/// `unityAssetFile` (game-sync.ts): a file of Assets/ (the part before `#`).
fn unity_asset_file(project: &str, graph_path: &str) -> Option<String> {
    let file = graph_path.split('#').next().unwrap_or("");
    if !file.starts_with("Assets/") || file.split('/').any(|p| p == "..") {
        return None;
    }
    Some(join(&[project, file]))
}

/// `testSlug` (play-test.ts): `/[^\w-]+/g` becomes `_`, edge `_` go, 64 characters, or "PlayTest".
fn test_slug(name: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in js::trim(name).chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            out.push(c);
            gap = false;
        } else if !gap {
            out.push('_');
            gap = true;
        }
    }
    let slug: String = out.trim_matches('_').chars().take(64).collect();
    if slug.is_empty() { "PlayTest".into() } else { slug }
}

/// `planFile` (play-test.ts).
fn plan_file(project: &str, name: &str) -> String {
    join(&[project, "Content", "KesherTests", &format!("{}.json", test_slug(name))])
}

/// `levelWrites` (level-design-tools.ts).
fn level_writes(input: &Value, dirs: &ProjectDirs, level_file: fn(&str, &str) -> Option<String>) -> Option<EngineWrites> {
    let pick = |k: &str| input.get(k).filter(|v| !matches!(v, Value::Null));
    let given = js::trim(&pick("scene").or_else(|| pick("level")).map(js_string).unwrap_or_default()).to_string();
    let scene = if given.starts_with("/Game/") { given.split('.').next().unwrap_or("").to_string() } else { given };
    let unity = dirs.unity.as_deref().filter(|d| !d.is_empty());
    let unreal = dirs.unreal.as_deref().filter(|d| !d.is_empty());
    let engine = match input.get("engine").and_then(Value::as_str) {
        Some("unity") => Some(GameEngine::Unity),
        Some("unreal") => Some(GameEngine::Unreal),
        _ if unity_scene(&scene) => Some(GameEngine::Unity),
        _ if scene.starts_with("/Game/") => Some(GameEngine::Unreal),
        _ if unity.is_some() && unreal.is_none() => Some(GameEngine::Unity),
        _ if unreal.is_some() && unity.is_none() => Some(GameEngine::Unreal),
        _ => None,
    };
    match (engine, unity, unreal) {
        (Some(GameEngine::Unity), Some(dir), _) => {
            if !scene.is_empty() && !(unity_scene(&scene) && !scene.split('/').any(|p| p == "..")) {
                return None;
            }
            let mut files = Vec::new();
            if !scene.is_empty() {
                files.push(join(&[dir, &scene]));
            }
            files.push(join(&[dir, "KesherAI", "pending-moves.json"]));
            Some(EngineWrites { engine: GameEngine::Unity, project: dir.to_string(), files })
        }
        (Some(GameEngine::Unreal), _, Some(dir)) if !scene.is_empty() => {
            level_file(dir, &scene).map(|f| EngineWrites { engine: GameEngine::Unreal, project: dir.to_string(), files: vec![f] })
        }
        _ => None,
    }
}

/// A Godot `res://` path (or a plain relative one) as a path in the project.
fn res_path(dir: &str, v: Option<&Value>) -> Option<String> {
    let s = js::trim(v?.as_str()?);
    if s.is_empty() {
        return None;
    }
    Some(join(&[dir, s.strip_prefix("res://").unwrap_or(s)]))
}

/// `engineWrites`: the project files an engine chat tool is about to write, or `None` for a tool that names no file.
pub fn engine_writes(name: &str, input: &Value, dirs: &ProjectDirs) -> Option<EngineWrites> {
    let path = input.get("path").and_then(Value::as_str).unwrap_or("");
    let text = |k: &str| input.get(k).and_then(Value::as_str);
    let dir = |d: &Option<String>| d.as_deref().filter(|d| !d.is_empty()).map(str::to_string);
    let one = |engine: GameEngine, project: Option<String>, file: Option<String>| match (project, file) {
        (Some(project), Some(file)) if !file.is_empty() => Some(EngineWrites { engine, project, files: vec![file] }),
        _ => None,
    };
    let unity = dir(&dirs.unity);
    let unreal = dir(&dirs.unreal);
    let godot = dir(&dirs.godot);
    let action = text("action");
    match name {
        "unity_write_script" => one(GameEngine::Unity, unity.clone(), unity.as_deref().filter(|_| !path.is_empty()).map(|u| join(&[u, path]))),
        "unity_scene" if action == Some("save") && !path.is_empty() => one(GameEngine::Unity, unity.clone(), unity.as_deref().map(|u| join(&[u, path]))),
        "unity_change_graph" => one(GameEngine::Unity, unity.clone(), unity.as_deref().and_then(|u| unity_asset_file(u, path))),
        "unreal_change_graph" => one(GameEngine::Unreal, unreal.clone(), unreal.as_deref().and_then(|u| unreal_asset_file(u, path))),
        "unreal_play_test" => {
            let keep = action == Some("save") || input.get("save") == Some(&Value::Bool(true));
            let plan_name = match input.get("name") {
                Some(Value::Str(s)) => s.clone(),
                _ => match input.get("plan") {
                    Some(plan @ (Value::Obj(_) | Value::Arr(_))) => match plan.get("name") {
                        Some(Value::Null) | None => String::new(),
                        Some(v) => js_string(v),
                    },
                    _ => String::new(),
                },
            };
            match unreal.as_deref() {
                Some(u) if keep && !plan_name.is_empty() => one(GameEngine::Unreal, unreal.clone(), Some(plan_file(u, &plan_name))),
                _ => None,
            }
        }
        "unreal_apply_material" => one(GameEngine::Unreal, unreal.clone(), unreal.as_deref().zip(text("level")).and_then(|(u, l)| unreal_level_file(u, js::trim(l)))),
        "unreal_blockout" => one(GameEngine::Unreal, unreal.clone(), unreal.as_deref().zip(text("level")).and_then(|(u, l)| unreal_level_file(u, js::trim(l).split('.').next().unwrap_or("")))),
        "level_arrange" | "level_move" => level_writes(input, dirs, unreal_level_file),
        "unreal_write_source" => one(GameEngine::Unreal, unreal.clone(), unreal.as_deref().filter(|_| !path.is_empty()).map(|u| join(&[u, path]))),
        "godot_file" if action == Some("write") => one(GameEngine::Godot, godot.clone(), godot.as_deref().and_then(|g| res_path(g, input.get("file")))),
        "godot_scene" if action == Some("new") || action == Some("save") => one(GameEngine::Godot, godot.clone(), godot.as_deref().and_then(|g| res_path(g, input.get("scene")))),
        _ => None,
    }
}

/// The current chat turn: its id and label.
#[derive(Debug, Clone, PartialEq)]
pub struct Turn {
    pub id: String,
    pub label: String,
}

/// What a checkpoint is kept as (`CaptureMeta`, in the TypeScript's key order).
#[derive(Debug, Clone, PartialEq)]
pub struct CaptureMeta {
    pub engine: GameEngine,
    pub project: String,
    pub name: String,
    pub source: &'static str,
    pub label: String,
    pub group: String,
    pub chat_id: String,
}

impl CaptureMeta {
    /// As the TypeScript's object.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("engine".into(), Value::text(self.engine.as_str())),
            ("project".into(), Value::text(self.project.clone())),
            ("name".into(), Value::text(self.name.clone())),
            ("source".into(), Value::text(self.source)),
            ("label".into(), Value::text(self.label.clone())),
            ("group".into(), Value::text(self.group.clone())),
            ("chatId".into(), Value::text(self.chat_id.clone())),
        ])
    }
}

/// What the store answers for a capture.
#[derive(Debug, Clone, PartialEq)]
pub struct Captured {
    pub created: bool,
    pub checkpoint_id: String,
}

/// The checkpoint store (the disk side of `GameCheckpoints.capture`). `None`: it failed or kept nothing.
pub trait CheckpointStore {
    fn capture(&mut self, meta: &CaptureMeta, files: &[String]) -> Option<Captured>;
}

/// What `withCheckpoints` is given besides the tool.
pub struct CheckpointOptions<'a> {
    pub store: &'a mut dyn CheckpointStore,
    pub chat_id: &'a str,
    pub dirs: ProjectDirs,
    pub turn: Option<Turn>,
    /// `Date.now()`, for a call outside any turn.
    pub now_ms: u64,
}

/// What `withCheckpoints` does before a tool runs: a read tool nothing; any other, a checkpoint of the files it writes
/// (one per turn). A first checkpoint of the turn goes to `on_created`. A failed checkpoint never stops the tool.
pub fn before_run(risk: &str, tool: &str, input: &Value, o: &mut CheckpointOptions<'_>, on_created: &mut dyn FnMut(&str)) {
    if risk == "read" {
        return;
    }
    let Some(w) = engine_writes(tool, input, &o.dirs) else { return };
    let turn = o.turn.clone().unwrap_or_else(|| Turn { id: format!("call-{}", o.now_ms), label: tool.to_string() });
    let meta = CaptureMeta {
        engine: w.engine,
        name: basename(&w.project).to_string(),
        project: w.project,
        source: "chat",
        label: turn.label.clone(),
        group: format!("chat:{}:{}", o.chat_id, turn.id),
        chat_id: o.chat_id.to_string(),
    };
    if let Some(got) = o.store.capture(&meta, &w.files) {
        if got.created {
            on_created(&got.checkpoint_id);
        }
    }
}
