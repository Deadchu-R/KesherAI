//! The decisions of `packages/core/src/chat-tools-games.ts`: which project files an engine chat tool is about to write
//! ([`engine_writes`]) and the checkpoint kept before such a tool runs ([`before_run`], from `withCheckpoints`).
//! The disk is behind [`CheckpointStore`]; nothing here touches it.
//!
//! [`game_plan`] is `gameTools`' own decisions: which groups of tools a chat gets, in which order, and its notes. The
//! tools of each group and the notes of other modules come from the caller, as do `dirs` (`folderOf` is in
//! `project-path.ts`) and the checkpoint wrap ([`before_run`]).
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

/// What `gameTools` looks at.
#[derive(Debug, Clone, Default)]
pub struct GameFacts {
    /// There is a Unity CLI object here.
    pub unity: bool,
    pub unity_cli_known: bool,
    /// A Unity editor from Unity Hub is on this computer.
    pub unity_editor: bool,
    pub unity_project: Option<String>,
    pub unity_in_chat: bool,
    pub unreal_available: bool,
    pub unreal_connected: bool,
    /// The Unreal project in use in this chat.
    pub unreal_in_use: Option<String>,
    pub unreal_engines: bool,
    /// Godot's editor is connected.
    pub godot_connected: bool,
    pub godot_installed: bool,
    /// The names of the tools of the connected MCP servers.
    pub mcp_tools: Vec<String>,
    /// UEFN's projects folder is there.
    pub fortnite: bool,
    /// The model editor's modules that are there, by file name without `.js`.
    pub plugins: Vec<String>,
    /// How many target phones are chosen.
    pub phones: usize,
}

/// One line of the system prompt.
#[derive(Debug, Clone, PartialEq)]
pub enum Note {
    /// A text of `chat-tools-games.ts`.
    Text(String),
    /// Another module's note, by its TypeScript name (`PHONE_NOTE`: `phoneNote` of the chosen phones).
    From(&'static str),
}

/// The tool groups in order, and the notes.
#[derive(Debug, Default)]
pub struct GamePlan {
    pub groups: Vec<&'static str>,
    pub notes: Vec<Note>,
}

/// `game_dev_team_settings`: its spec, and what a run answers.
pub const TEAM_SETTINGS_SPEC: &str = r#"{"name":"game_dev_team_settings","description":"Shows the Game-Dev Team Mode settings card for this chat so the user can configure rigor, per-system overrides and path prefixes.","inputSchema":{"type":"object","properties":{}}}"#;
pub const TEAM_SETTINGS_RESULT: &str = r#"{"output":"The Game-Dev Team Mode settings card is shown to the user.","surface":{"kind":"game-dev-team","data":{}}}"#;

const INSTALLED_UNITY: &str = "Unity is installed here: for Unity work, make a new project with unity_create_project (seconds, URP by default), or ask the user to pick one (+ → Project, or the Unity page); unity_status shows what is ready.";
const UNITY_GRAPHS: &str = "unity_list_graphs, unity_read_graph and unity_change_graph see and change the project's Visual Scripting graphs (Script Graphs and State Graphs) in words; prefer them for graph logic.";
const PLAY_TEST: &str = "unreal_play_test runs a gameplay test (press input actions or keys for some frames, wait, check values, pictures) and can keep it in the project; prefer it over unreal_test_blueprint when input or a pass/fail check matters.";
const MCP: &str = "Unreal Editor tools (Unreal's own MCP server): first list_toolsets, then describe_toolset on the one you need to read its tools' exact arguments, then call_tool with toolset_name, tool_name and arguments — never guess tool names. Check for project skills with AgentSkillToolset.ListSkills and follow a relevant one. Ask the user to save before a change that touches several assets. Wait for compiles to finish (LiveCodingToolset.CompileLiveCoding for C++). Read every result: anything that is not an explicit success is a stop. If Play-in-Editor is running, asset tools behave differently: stop it first or tell the user.";
const UNREAL_HERE: &str = "Unreal Engine is installed here: for Unreal work start with unreal_status, then unreal_create_project or unreal_use_project (the other Unreal tools and their guide come after that).";
const LEVELS: &str = "unreal_inspect_level lists a level's actors (labels, classes, transforms, mesh slots and materials), also with Unreal closed; unreal_apply_material puts a material in an actor's mesh slot (the user sees the old → new material before it runs); unreal_phone_budget checks a level against the chosen target phones; unreal_niagara_check checks a planned Niagara system's user parameters and scalability against the weakest phone; unreal_project_check finds modules without source and maps without a .umap, with Unreal closed.";

const GRAPHS_TAIL: &str = ": unreal_list_graphs, unreal_read_graph and unreal_change_graph see and change Blueprints in words (one undo step, then compiled); unreal_test_blueprint plays the game in the editor for a few seconds and returns the log and a picture, to check a change works.";

/// Whether a Unity tool stays while no Unity project is in use.
pub fn unity_without_project(name: &str) -> bool {
    name == "unity_status"
}

/// Whether an Unreal tool is one of the entry tools offered while no Unreal project is in use.
pub fn unreal_entry(name: &str) -> bool {
    matches!(name, "unreal_status" | "unreal_create_project" | "unreal_use_project")
}

fn is_mcp_toolset(name: &str) -> bool {
    ["list_toolsets", "describe_toolset"].iter().any(|t| name.strip_suffix(t).is_some_and(|before| before.is_empty() || before.ends_with('_')))
}

/// The tools and notes of one chat, in the order `gameTools` gives them.
pub fn game_plan(f: &GameFacts) -> GamePlan {
    let mut plan = GamePlan::default();
    let GamePlan { groups, notes } = &mut plan;
    let project = f.unity_project.as_deref().filter(|p| !p.is_empty());
    let in_use = f.unreal_in_use.as_deref().is_some_and(|p| !p.is_empty());
    let text = |t: &str| Note::Text(t.to_owned());
    let unity = f.unity && (f.unity_cli_known || project.is_some() || f.unity_editor);
    if unity {
        notes.push(match project {
            _ if f.unity_in_chat => Note::From("UNITY_NOTE"),
            Some(p) => Note::Text(format!("The user's Unity project is {}. For Unity work, load its tools with find_tools (unity_status first); their guide comes with them.", basename(p))),
            None => text(INSTALLED_UNITY),
        });
    }
    if unity && project.is_some() {
        groups.push("unity_graphs");
        notes.push(text(UNITY_GRAPHS));
    }
    if f.unreal_available {
        groups.push("unreal_graphs");
        let editor = if f.unreal_connected {
            "The user's Unreal Editor is connected (KesherAI Bridge)"
        } else {
            "The user's Unreal Editor is closed: graph tools start a headless editor (30-90 s a call, so batch a change into one unreal_change_graph)"
        };
        notes.push(Note::Text(format!("{editor}{GRAPHS_TAIL}")));
        groups.push("play_test");
        notes.push(text(PLAY_TEST));
    }
    if f.mcp_tools.iter().any(|n| is_mcp_toolset(n)) {
        notes.push(text(MCP));
    }
    if f.godot_connected || f.godot_installed {
        groups.extend(["godot", "godot_check"]);
        notes.push(if f.godot_connected { Note::From("GODOT_NOTE") } else { Note::From("GODOT_IDLE_NOTE") });
    }
    groups.push("collab");
    if f.fortnite {
        groups.push("uefn");
        notes.push(Note::From("VERSE_NOTE"));
    }
    groups.extend(["game_find", "texture_audit", "workspace"]);
    notes.push(Note::From("WORKSPACE_NOTE"));
    groups.push("team_settings");
    let has = |file: &str| f.plugins.iter().any(|p| p == file);
    if has("material-doc") {
        groups.push("material_graph");
        notes.push(Note::From("MATERIAL_GRAPH_NOTE"));
    }
    if has("skin") {
        groups.push("model_bones");
        notes.push(Note::From("MODEL_BONES_NOTE"));
        for (file, group, note) in [
            ("subdivide", "model_subdivide", "MODEL_SUBDIVIDE_NOTE"),
            ("origin", "model_origin", "MODEL_ORIGIN_NOTE"),
            ("uv-project", "model_uv", "MODEL_UV_NOTE"),
            ("uv-unwrap", "model_unwrap", "MODEL_UNWRAP_NOTE"),
            ("mesh-clean", "model_clean", "MODEL_CLEAN_NOTE"),
            ("lod", "model_lod", "MODEL_LOD_NOTE"),
            ("solidify", "model_solidify", "MODEL_SOLIDIFY_NOTE"),
            ("collision", "model_collision", "MODEL_COLLISION_NOTE"),
        ] {
            if has(file) {
                groups.push(group);
                notes.push(Note::From(note));
            }
        }
    }
    groups.push("mods");
    notes.push(Note::From("MOD_NOTE"));
    if unity {
        groups.push(if project.is_some() { "unity" } else { "unity_status" });
    }
    if in_use {
        groups.push("unreal");
        notes.push(Note::From("UNREAL_NOTE"));
    } else if f.unreal_engines {
        groups.push("unreal_entry");
        notes.push(text(UNREAL_HERE));
    }
    if in_use || f.unreal_connected {
        groups.extend(["unreal_levels", "unreal_build", "unreal_check"]);
        notes.push(text(LEVELS));
    }
    if project.is_some() || in_use || f.unreal_connected {
        groups.push("level_design");
        notes.push(Note::From("LEVEL_NOTE"));
    }
    if in_use || project.is_some() {
        groups.push("android_phone");
        notes.push(Note::From("BUILD_RESEARCH_NOTE"));
        if f.phones > 0 {
            notes.push(Note::From("PHONE_NOTE"));
        }
    }
    plan
}
