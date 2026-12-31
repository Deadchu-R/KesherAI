//! The four level-design tools (`level-design-tools.ts`, part 2): which scene a call means, reading it, running and
//! previewing `level_describe`, `level_check`, `level_arrange` and `level_move`, and the files a write touches. The
//! engines are behind [`LevelEngines`]. Nothing calls it yet.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use kesher_base::{js, json::Value};
use kesher_core::chat_schedule::js_string;
use kesher_tools::registry::{Tool, own};

use crate::level_design::{CheckOptions, check_level, describe_level, jn, r2};
use crate::level_design_tools::{
    Edit, LevelActor, LevelPlan, LoadedLevel, box_of, level_diff, matches, num, plan_arrange, plan_move, to_unreal,
    turn_quat, unity_level_objects, unreal_level_objects,
};
use crate::scene_diff_build::{SceneEngine, SceneUndo};
use crate::unity_scene::UnityObject;
use crate::unreal_tools::{Bridge, levels_on_disk};

/// The system-prompt lines for the group.
pub const LEVEL_NOTE: &str = "Level design (level_describe, level_arrange, level_move, level_check) works on Unity scenes and Unreal levels, with the editor open or closed: start with level_describe to see what is there, then level_arrange (N copies of an object along a line, on a grid, on a circle or scattered) or level_move; every change is one approval card with a before/after plan and is kept in a checkpoint (↺). Positions are meters, x right, y up, z forward, in both engines. level_check finds overlaps, objects outside the bounds and floating objects; fix them with level_move. In Unity only objects already in the scene can be arranged (the editor applies the moves); Unreal can also place new copies of a mesh.";

/// The Unreal bridge as these tools use it.
pub trait LevelBridge: Bridge {
    /// Moves actors (and drops the kept copy of the level): `{moved, clashes, missing}`.
    fn move_actors(&mut self, level: &str, moves: &Value) -> Result<Value, String>;
}

/// What the tools need from the engines.
pub trait LevelEngines {
    /// The Unity project in use.
    fn unity_project(&self) -> Option<String>;
    /// The Unreal project folder in use.
    fn unreal_project_dir(&self) -> Option<String>;
    /// A Unity scene's objects; `None` when scenes cannot be read here.
    fn read_unity(&mut self, project: &str, scene: &str) -> Option<Result<Vec<UnityObject>, String>>;
    /// A project's Unity scenes.
    fn unity_scenes(&mut self, project: &str) -> Vec<String>;
    /// Queues Unity moves and gives `(queued, waiting)`; `None` when moves cannot be queued here.
    fn queue_unity(&mut self, project: &str, scene: &str, moves: &Value) -> Option<Result<(usize, usize), String>>;
    /// An Unreal project's levels.
    fn unreal_levels(&mut self, dir: &str) -> Vec<String> {
        levels_on_disk(Path::new(dir))
    }
    /// The KesherAI Bridge, when there is one.
    fn bridge(&mut self) -> Option<&mut dyn LevelBridge>;
    /// The time now, ISO 8601.
    fn now(&self) -> String;
}

/// A level that was read, with what writing back needs.
pub struct Opened {
    /// The level as part 1 plans over it.
    pub level: LoadedLevel,
    /// Unity: the scene's objects by id.
    pub unity: HashMap<String, UnityObject>,
    /// Unreal: read from the open editor.
    pub live: bool,
}

impl Opened {
    fn undo(&self) -> SceneUndo {
        match self.level.engine {
            SceneEngine::Unity => SceneUndo::Checkpoint,
            _ if self.live => SceneUndo::Undo,
            _ => SceneUndo::Queued,
        }
    }
}

fn obj<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn numbers(values: &[f64]) -> Value {
    Value::Arr(values.iter().map(|&n| Value::number(n)).collect())
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn word(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn scaled(scale: &[f64], by: f64) -> Value {
    numbers(&scale.iter().map(|&s| Some(r2(s * by * 1000.0) / 1000.0).filter(|&n| n != 0.0 && !n.is_nan()).unwrap_or(s)).collect::<Vec<_>>())
}

/// The Unity package's moves for the edits (top-level objects only, so local = world).
pub fn unity_moves(opened: &Opened, edits: &[Edit]) -> Vec<Value> {
    edits
        .iter()
        .filter_map(|e| {
            let o = opened.unity.get(&e.object.id)?;
            let from = obj([("position", numbers(&o.position)), ("rotation", numbers(&o.rotation)), ("scale", numbers(&o.scale))]);
            let turned = turn_quat(&o.rotation, e.yaw_delta, 1);
            let to = obj([("position", numbers(&e.pos)), ("rotation", numbers(&turned)), ("scale", scaled(&o.scale, e.scale_mul))]);
            Some(obj([("id", Value::text(&o.id)), ("name", Value::text(&o.name)), ("from", from), ("to", to)]))
        })
        .collect()
}

/// The bridge's moves for the edits (Unreal's centimeters).
pub fn unreal_moves(opened: &Opened, edits: &[Edit]) -> Vec<Value> {
    edits
        .iter()
        .filter_map(|e| {
            let a = opened.level.actors.get(&e.object.id)?;
            let position = a.position.as_ref()?;
            let rotation = a.rotation.clone().unwrap_or_else(|| vec![0.0, 0.0, 0.0, 1.0]);
            let scale = a.scale.clone().unwrap_or_else(|| vec![1.0, 1.0, 1.0]);
            let from = obj([("position", numbers(position)), ("rotation", numbers(&rotation))]);
            let turned = turn_quat(&rotation, e.yaw_delta, 2);
            let to = obj([("position", numbers(&to_unreal(e.pos))), ("rotation", numbers(&turned)), ("scale", scaled(&scale, e.scale_mul))]);
            Some(obj([("id", Value::text(&a.id)), ("from", from), ("to", to)]))
        })
        .collect()
}

fn unity_scene_path(scene: &str) -> bool {
    matches("^(Assets|Packages)/[^\\n\\r\u{2028}\u{2029}]+\\.unity$", true, scene)
}

/// `/Game/` and 1 to 300 path characters, with no `..` segment.
fn level_path(scene: &str) -> bool {
    scene.strip_prefix("/Game/").is_some_and(|rest| {
        (1..=300).contains(&rest.len())
            && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b"_/ .-".contains(&b))
            && !rest.split('/').any(|part| part == "..")
    })
}

/// The scene a call names, and the engine it says or implies.
fn asked(input: &Value) -> (String, Option<SceneEngine>) {
    let present = |key: &str| input.get(key).filter(|v| !matches!(v, Value::Null));
    let given = present("scene").or_else(|| present("level")).map(|v| js_string(Some(v))).unwrap_or_default();
    let given = js::trim(&given);
    let scene = if given.starts_with("/Game/") { given.split('.').next().unwrap_or_default() } else { given };
    let engine = match input.get("engine").and_then(Value::as_str) {
        Some("unity") => Some(SceneEngine::Unity),
        Some("unreal") => Some(SceneEngine::Unreal),
        _ if unity_scene_path(scene) => Some(SceneEngine::Unity),
        _ if scene.starts_with("/Game/") => Some(SceneEngine::Unreal),
        _ => None,
    };
    (scene.to_string(), engine)
}

fn has_parent_part(scene: &str) -> bool {
    scene.split('/').any(|part| part == "..")
}

fn only(mut all: Vec<String>, which: &str, none: &str) -> Result<String, String> {
    match all.len() {
        1 => Ok(all.remove(0)),
        0 => Err(none.to_string()),
        _ => Err(format!("{which} {}", all[..all.len().min(30)].join(", "))),
    }
}

/// Which scene or level a call means, or the sentence saying what is missing.
pub fn resolve_target(d: &mut dyn LevelEngines, input: &Value) -> Result<(SceneEngine, String), String> {
    let (scene, wanted) = asked(input);
    let unity = d.unity_project().filter(|p| !p.is_empty());
    let unreal = d.unreal_project_dir().filter(|p| !p.is_empty());
    let engine = wanted.or(match (&unity, &unreal) {
        (Some(_), None) => Some(SceneEngine::Unity),
        (None, Some(_)) => Some(SceneEngine::Unreal),
        _ => None,
    });
    let Some(engine) = engine else {
        return Err(if unity.is_some() && unreal.is_some() {
            "Both a Unity and an Unreal project are in use: say which with engine (unity or unreal) or give scene.".into()
        } else {
            "No Unity or Unreal project is in use: pick one first (unity_status, unreal_use_project).".into()
        });
    };
    if engine == SceneEngine::Unity {
        let Some(unity) = unity else { return Err("No Unity project is in use.".into()) };
        if !scene.is_empty() {
            if unity_scene_path(&scene) && !has_parent_part(&scene) {
                return Ok((engine, scene));
            }
            return Err("scene is a Unity scene path, e.g. Assets/Scenes/Main.unity.".into());
        }
        return Ok((engine, only(d.unity_scenes(&unity), "Which scene?", "No .unity scenes in this project.")?));
    }
    let Some(unreal) = unreal else { return Err("No Unreal project is in use: unreal_use_project first.".into()) };
    if !scene.is_empty() {
        if level_path(&scene) {
            return Ok((engine, scene));
        }
        return Err("scene is an Unreal level path, e.g. /Game/Maps/Arena.".into());
    }
    Ok((engine, only(d.unreal_levels(&unreal), "Which level?", "No levels (.umap) in this project.")?))
}

fn actor(v: &Value) -> LevelActor {
    let text = |key: &str| v.get(key).and_then(Value::as_str).map(str::to_owned);
    let floats = |key: &str| match v.get(key) {
        Some(Value::Arr(items)) => Some(items.iter().map(|n| n.as_f64().unwrap_or(f64::NAN)).collect()),
        _ => None,
    };
    LevelActor {
        id: word(v, "id"),
        name: word(v, "name"),
        class: word(v, "class"),
        parent: text("parent"),
        position: floats("position"),
        rotation: floats("rotation"),
        scale: floats("scale"),
        mesh: text("mesh"),
    }
}

/// Reads the level a target points at, or gives the sentence saying why it could not be read.
pub fn load_level(d: &mut dyn LevelEngines, engine: SceneEngine, scene: &str) -> Result<Opened, String> {
    if engine == SceneEngine::Unity {
        let project = d.unity_project().unwrap_or_default();
        let read = d.read_unity(&project, scene).ok_or("Unity scenes cannot be read here.")?;
        let read = read.map_err(|e| format!("Could not read {scene}: {e}"))?;
        let level = LoadedLevel { engine, scene: scene.into(), objects: unity_level_objects(&read), actors: HashMap::new() };
        return Ok(Opened { level, unity: read.into_iter().map(|o| (o.id.clone(), o)).collect(), live: false });
    }
    let mut live = false;
    let read = d.bridge().and_then(|b| {
        live = b.connected();
        if live { b.stand_in("level", Some(scene)).ok() } else { b.kept(scene) }
    });
    let Some(read) = read.filter(|r| !matches!(r, Value::Null)) else {
        return Err(format!("{scene} has not been read yet with its places: open it in Unreal once (KesherAI Bridge), or call unreal_inspect_level with full: true (a headless Unreal, 30-90 s), then try again."));
    };
    let actors: Vec<LevelActor> = list(&read, "actors").iter().map(actor).collect();
    let objects = unreal_level_objects(&actors);
    if objects.is_empty() {
        return Err(format!("{scene} was read without places (only names and classes): call unreal_inspect_level with full: true, then try again."));
    }
    let level = LoadedLevel { engine, scene: scene.into(), objects, actors: actors.into_iter().map(|a| (a.id.clone(), a)).collect() };
    Ok(Opened { level, unity: HashMap::new(), live })
}

fn open(d: &mut dyn LevelEngines, input: &Value) -> Result<Opened, String> {
    let (engine, scene) = resolve_target(d, input)?;
    load_level(d, engine, &scene)
}

fn names(v: &Value, key: &str) -> String {
    list(v, key).iter().take(10).map(|n| js_string(Some(n))).collect::<Vec<_>>().join(", ")
}

/// Applies a plan: Unity's pending moves, or the Unreal bridge's moves and spawns.
fn apply(d: &mut dyn LevelEngines, opened: &Opened, plan: &LevelPlan) -> Result<String, String> {
    let scene = opened.level.scene.as_str();
    let mut lines: Vec<String> = Vec::new();
    if opened.level.engine == SceneEngine::Unity {
        let moves = unity_moves(opened, &plan.edits);
        if moves.is_empty() {
            return Ok("Nothing to move.".into());
        }
        let project = d.unity_project().unwrap_or_default();
        let Some(queued) = d.queue_unity(&project, scene, &Value::Arr(moves)) else { return Ok("Unity moves cannot be queued here.".into()) };
        let (queued, waiting) = queued?;
        let s = if queued == 1 { "" } else { "s" };
        lines.push(format!("Queued {queued} move{s} for {scene} ({waiting} waiting in all). The KesherAI Unity package applies them as one Undo step when the scene is open (now, if Unity is open with it; otherwise when it opens). The scene is kept in a checkpoint first (↺ in the chat)."));
        return Ok(lines.join("\n"));
    }
    let now = d.now();
    let Some(b) = d.bridge().filter(|b| b.available()) else {
        return Ok("The KesherAI Bridge plugin is not set up for this project: open the project in Unreal once with it (the Unreal page installs it).".into());
    };
    let moves = unreal_moves(opened, &plan.edits);
    if !moves.is_empty() {
        let r = b.move_actors(scene, &Value::Arr(moves))?;
        let how = if opened.live { " (one undo step in Unreal; not saved yet: save the level there)" } else { " in a headless Unreal, the level saved (a checkpoint of it was kept first)" };
        let mut line = format!("{} moved in {scene}{how}.", js_string(r.get("moved")));
        if !list(&r, "clashes").is_empty() {
            line += &format!(" Left where they are, because they moved in Unreal meanwhile: {}.", names(&r, "clashes"));
        }
        if !list(&r, "missing").is_empty() {
            line += &format!(" Not found: {}.", names(&r, "missing"));
        }
        lines.push(line);
    }
    if !plan.spawns.is_empty() {
        let actors = Value::Arr(plan.spawns.iter().map(|s| s.to_json()).collect());
        if opened.live {
            let r = b.request("level_spawn", &obj([("path", Value::text(scene)), ("actors", actors)]))?;
            let mut line = format!("Placed {} new actors in folder KesherLevel (one undo step; not saved yet).", js_string(r.get("spawned")));
            let missing: Vec<String> = list(&r, "missing").iter().map(|n| js_string(Some(n))).collect();
            if !missing.is_empty() {
                line += &format!(" Not found: {}.", missing.join(", "));
            }
            lines.push(line);
        } else {
            let Some(project) = b.project().filter(|p| !p.is_empty()) else {
                lines.push("KesherAI does not know the project yet: open it once in Unreal with the KesherAI Bridge plugin.".into());
                return Ok(lines.join("\n"));
            };
            let count = plan.spawns.len();
            b.enqueue(obj([
                ("project", Value::text(project)),
                ("path", Value::text(scene)),
                ("graph", Value::text("")),
                ("kind", Value::text("spawn")),
                ("ops", actors),
                ("request", Value::text(format!("Level design: {count} copies"))),
                ("baseAt", Value::text(now)),
            ]))?;
            lines.push(format!("Queued {count} new actors: a headless Unreal places them in a few seconds and saves the level."));
        }
    }
    Ok(lines.join("\n"))
}

/// The approval preview: the readable lines, then the marker line with the diff (`scenePreview` of shared).
fn scene_preview(diff: &Value) -> String {
    let objects = list(diff, "objects");
    let count = |kind: &str| objects.iter().filter(|o| word(o, "kind") == kind).count();
    let counts: Vec<String> = ["added", "removed", "changed"].iter().filter(|k| count(k) > 0).map(|k| format!("{} {k}", count(k))).collect();
    let engine = match word(diff, "engine").as_str() {
        "unity" => "Unity scene",
        "godot" => "Godot scene",
        _ => "Unreal level",
    };
    let counts = if counts.is_empty() { "no objects".to_string() } else { counts.join(", ") };
    let mut lines = vec![format!("{engine} {}: {counts}", word(diff, "scene"))];
    for o in objects {
        let sign = match word(o, "kind").as_str() {
            "added" => "+",
            "removed" => "-",
            _ => "~",
        };
        let kind = word(o, "type");
        let kind = if kind.is_empty() { kind } else { format!(" ({kind})") };
        lines.push(format!("{sign} {}{kind}", word(o, "name")));
        for p in list(o, "props") {
            let from = p.get("from").and_then(Value::as_str).map_or_else(String::new, |f| format!("{f} → "));
            lines.push(format!("    {}: {from}{}", word(p, "name"), word(p, "to")));
        }
    }
    format!("{}\n<!--kesher-scene {}-->", lines.join("\n"), diff.write().replace('>', "\\u003e"))
}

fn notes(plan: &LevelPlan) -> String {
    if plan.notes.is_empty() { String::new() } else { format!("\n{}", plan.notes.join("\n")) }
}

fn planned(d: &mut dyn LevelEngines, name: &str, input: &Value) -> Result<(Opened, LevelPlan), String> {
    let opened = open(d, input)?;
    let plan = if name == "level_arrange" { plan_arrange(&opened.level, input) } else { plan_move(&opened.level, input) }?;
    Ok((opened, plan))
}

/// The four level-design tools, as a chat is offered them.
pub fn level_design_tools() -> Vec<Tool> {
    ["level_describe", "level_check", "level_arrange", "level_move"].into_iter().filter_map(own).collect()
}

/// Why a write tool asks first.
pub fn ask_first(name: &str) -> Option<&'static str> {
    match name {
        "level_arrange" => Some("Moves or adds objects in a Unity scene or an Unreal level."),
        "level_move" => Some("Moves objects in a Unity scene or an Unreal level."),
        _ => None,
    }
}

/// The approval card's text of a write tool: the preview, or the sentence that says why there is none.
pub fn preview(d: &mut dyn LevelEngines, name: &str, input: &Value) -> Option<String> {
    ask_first(name)?;
    Some(match planned(d, name, input) {
        Ok((opened, plan)) => format!("{}{}", scene_preview(&level_diff(&opened.level, &plan, opened.undo())), notes(&plan)),
        Err(sentence) => sentence,
    })
}

fn listed<T>(title: &str, all: &[T], line: impl Fn(&T) -> String) -> String {
    if all.is_empty() {
        return format!("{title}: none.");
    }
    let mut out = format!("{title} ({}):\n{}", all.len(), all.iter().take(25).map(line).collect::<Vec<_>>().join("\n"));
    if all.len() > 25 {
        out += &format!("\n  … {} more", all.len() - 25);
    }
    out
}

fn check(opened: &Opened, input: &Value) -> String {
    let options = CheckOptions { bounds: box_of(input.get("bounds")), tolerance: num(input.get("tolerance")).map(|t| t.max(0.0)), min_overlap: None };
    let r = check_level(&opened.level.objects, &options);
    let against = r.bounds.as_ref().map_or_else(
        || " (no floors or bounds, so no outside check)".to_string(),
        |b| format!(" against x {}..{}, z {}..{}", jn(r2(b.min[0])), jn(r2(b.max[0])), jn(r2(b.min[1])), jn(r2(b.max[1]))),
    );
    [
        format!("{}: {} placed things checked{against}.", opened.level.scene, r.checked),
        listed("Overlapping", &r.overlaps, |o| format!("  {} ↔ {} by {} m", o.a, o.b, jn(o.depth))),
        listed("Outside the bounds", &r.outside, |o| format!("  {} by {} m", o.name, jn(o.by))),
        listed("Floating", &r.floating, |o| format!("  {} {} m above the ground", o.name, jn(o.gap))),
    ]
    .join("\n")
}

/// Runs one of the four tools and gives its output. `Err` is a failure of the engine while writing.
pub fn run(d: &mut dyn LevelEngines, name: &str, input: &Value) -> Result<String, String> {
    if ask_first(name).is_some() {
        let (opened, plan) = match planned(d, name, input) {
            Ok(done) => done,
            Err(sentence) => return Ok(sentence),
        };
        if name == "level_arrange" && plan.edits.is_empty() && plan.spawns.is_empty() {
            return Ok(format!("Nothing to place.{}", notes(&plan)));
        }
        return Ok(format!("{}{}", apply(d, &opened, &plan)?, notes(&plan)));
    }
    let opened = match open(d, input) {
        Ok(opened) => opened,
        Err(sentence) => return Ok(sentence),
    };
    match name {
        "level_describe" => {
            let what = if opened.level.engine == SceneEngine::Unity { "Unity scene" } else { "Unreal level" };
            let filter = input.get("filter").filter(|v| !matches!(v, Value::Null)).map(|v| js_string(Some(v))).unwrap_or_default();
            Ok(describe_level(&opened.level.objects, &format!("{what} {}", opened.level.scene), Some(js::head(&filter, 80))))
        }
        "level_check" => Ok(check(&opened, input)),
        _ => Err(format!("unknown tool {name}")),
    }
}

/// What a level-design write touches, for the chat turn's checkpoint.
#[derive(Debug, Clone, PartialEq)]
pub struct LevelWrites {
    /// Unity or Unreal.
    pub engine: SceneEngine,
    /// The project folder.
    pub project: String,
    /// The files.
    pub files: Vec<PathBuf>,
}

/// The project files a write touches: the Unity scene and its pending moves, or the Unreal level.
pub fn level_writes(input: &Value, unity: Option<&str>, unreal: Option<&str>, level_file: &dyn Fn(&str, &str) -> Option<PathBuf>) -> Option<LevelWrites> {
    let (scene, engine) = asked(input);
    let unity = unity.filter(|p| !p.is_empty());
    let unreal = unreal.filter(|p| !p.is_empty());
    let engine = engine.or(match (unity, unreal) {
        (Some(_), None) => Some(SceneEngine::Unity),
        (None, Some(_)) => Some(SceneEngine::Unreal),
        _ => None,
    })?;
    if engine == SceneEngine::Unity {
        let project = unity?;
        if !scene.is_empty() && (!unity_scene_path(&scene) || has_parent_part(&scene)) {
            return None;
        }
        // Collected part by part: `join` of Node also drops "." and doubled separators.
        let inside = |rest: &str| Path::new(project).join(rest).components().collect::<PathBuf>();
        let mut files: Vec<PathBuf> = if scene.is_empty() { Vec::new() } else { vec![inside(&scene)] };
        files.push(inside("KesherAI/pending-moves.json"));
        return Some(LevelWrites { engine, project: project.into(), files });
    }
    let project = unreal.filter(|_| !scene.is_empty())?;
    let file = level_file(project, &scene)?;
    Some(LevelWrites { engine, project: project.into(), files: vec![file] })
}
