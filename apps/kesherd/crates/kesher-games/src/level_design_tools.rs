//! The level design tools' reading and planning (`level-design-tools.ts`, part 1): engine objects as level objects, the
//! `level_arrange` and `level_move` plans and the approval card's scene diff. Nothing calls it yet.

use std::collections::{HashMap, HashSet};

use grep_matcher::Matcher;
use kesher_base::{js, json::Value, v8_math};
use kesher_core::chat_schedule::js_string;

use crate::level_design::{
    ArrangeOptions, Bounds, LevelObject, MAX_COPIES, Pattern, Vec3, arrange_points, base_name, footprint, ground_height, jn, js_round, r2,
};
use crate::mesh::skin::to_number;
use crate::scene_diff_build::{SceneDiff, SceneEngine, SceneObjectChange, SceneObjectKind, SceneProp, SceneUndo};
use crate::unity_scene::{Builtin, UnityLook, UnityObject, world_places};
use crate::unreal_tools::quat_to_rotator;

/// Most move requests taken from a single call.
pub const MAX_EDITS: usize = 300;

/// Where spawned copies go in the Outliner.
const FOLDER: &str = "KesherLevel";

/// One Unreal actor, as the bridge gives it.
#[derive(Debug, Clone, Default)]
pub struct LevelActor {
    pub id: String,
    pub name: String,
    pub class: String,
    pub parent: Option<String>,
    pub position: Option<Vec<f64>>,
    /// A quaternion (x, y, z, w).
    pub rotation: Option<Vec<f64>>,
    pub scale: Option<Vec<f64>>,
    pub mesh: Option<String>,
}

/// A level that was read.
pub struct LoadedLevel {
    /// Unity or Unreal.
    pub engine: SceneEngine,
    pub scene: String,
    pub objects: Vec<LevelObject>,
    /// Unreal: the actors by id.
    pub actors: HashMap<String, LevelActor>,
}

/// An object's new place.
#[derive(Debug, Clone)]
pub struct Edit {
    pub object: LevelObject,
    pub pos: Vec3,
    /// Turn about the up axis to add, degrees.
    pub yaw_delta: f64,
    pub scale_mul: f64,
}

/// A new Unreal actor for the bridge. `source` is `("mesh" | "asset", path)`.
#[derive(Debug, Clone)]
pub struct SpawnActor {
    pub name: String,
    pub source: (&'static str, String),
    pub location: [f64; 3],
    pub rotation: [f64; 3],
    pub scale: Vec<f64>,
}

impl SpawnActor {
    /// The bridge's message, in the TypeScript's key order.
    pub fn to_json(&self) -> Value {
        Value::Obj(vec![
            ("op".into(), Value::Str("spawn".into())),
            ("name".into(), Value::Str(self.name.clone())),
            (self.source.0.into(), Value::Str(self.source.1.clone())),
            ("folder".into(), Value::Str(FOLDER.into())),
            ("location".into(), numbers(&self.location)),
            ("rotation".into(), numbers(&self.rotation)),
            ("scale".into(), numbers(&self.scale)),
        ])
    }
}

/// What a call will do, before anyone agrees to it.
#[derive(Debug, Clone)]
pub struct LevelPlan {
    pub edits: Vec<Edit>,
    /// Unreal only.
    pub spawns: Vec<SpawnActor>,
    pub notes: Vec<String>,
}

fn numbers(values: &[f64]) -> Value {
    Value::Arr(values.iter().map(|&n| Value::number(n)).collect())
}

pub(crate) fn matches(source: &str, any_case: bool, text: &str) -> bool {
    js::pattern(source, any_case).is_match(text.as_bytes()).unwrap_or(false)
}

fn ground_name(name: &str) -> bool {
    matches(r"(^|[^a-z])(ground|floor|terrain|landscape)([^a-z]|$)", true, name)
}

/// A Unity scene's objects as level objects. UI and inactive objects are left out.
pub fn unity_level_objects(objects: &[UnityObject]) -> Vec<LevelObject> {
    let world = world_places(objects);
    let mut out = Vec::new();
    for o in objects {
        let Some(w) = world.get(&o.id).filter(|_| o.active && o.ui.is_none()) else { continue };
        let builtin = match &o.look {
            Some(UnityLook::Builtin(b)) => Some(*b),
            _ => None,
        };
        let has = |name: &str| o.components.iter().any(|c| c == name);
        let model = o.model.as_deref().is_some_and(|m| !m.is_empty());
        let kind = match builtin {
            Some(Builtin::Cube) => "Cube",
            Some(Builtin::Sphere) => "Sphere",
            Some(Builtin::Cylinder) => "Cylinder",
            Some(Builtin::Capsule) => "Capsule",
            Some(Builtin::Plane) => "Plane",
            Some(Builtin::Quad) => "Quad",
            None if o.prefab => "Prefab",
            None if model => "Model",
            None if has("Light") => "Light",
            None if has("Camera") => "Camera",
            None if o.components.iter().any(|c| c.ends_with("Renderer") || c.contains("MeshFilter")) => "Mesh",
            None => "Empty",
        };
        let base: Vec3 = match builtin {
            Some(Builtin::Plane) => [10.0, 0.0, 10.0],
            Some(Builtin::Quad) => [1.0, 1.0, 0.01],
            Some(Builtin::Cylinder | Builtin::Capsule) => [1.0, 2.0, 1.0],
            _ => [1.0; 3],
        };
        let shown = o.components.iter().any(|c| c.ends_with("Renderer") || c.ends_with("Collider") || c.contains("MeshFilter"));
        let solid = o.read_only.is_none() && (o.look.is_some() || model || o.prefab || shown);
        out.push(LevelObject {
            id: o.id.clone(),
            name: o.name.clone(),
            kind: kind.into(),
            pos: w.position.map(r2),
            size: std::array::from_fn(|i| (base[i] * w.scale[i]).abs()),
            yaw: r2(w.yaw),
            ground: solid && (builtin == Some(Builtin::Plane) || ground_name(&o.name)),
            solid,
            movable: o.parent == "0" && o.read_only.is_none(),
            parent: (o.parent != "0").then(|| o.parent.clone()),
        });
    }
    out
}

/// Unreal's centimeters (X forward, Y right, Z up) as meters (x right, y up, z forward).
fn from_unreal(p: &[f64]) -> Vec3 {
    [1, 2, 0].map(|i| r2(p.get(i).copied().unwrap_or(0.0) / 100.0))
}

/// Meters as Unreal's centimeters.
pub(crate) fn to_unreal(p: Vec3) -> [f64; 3] {
    [r2(p[2] * 100.0), r2(p[0] * 100.0), r2(p[1] * 100.0)]
}

/// An Unreal level's actors as level objects. Actors without a place are left out.
pub fn unreal_level_objects(actors: &[LevelActor]) -> Vec<LevelObject> {
    let mut out = Vec::new();
    for a in actors {
        let Some(position) = &a.position else { continue };
        let scale = |i: usize| a.scale.as_ref().map_or(1.0, |s| s.get(i).copied().unwrap_or(1.0)).abs();
        let not_solid = "Light|Camera|Volume|PlayerStart|Sky|Fog|Atmosphere|Cloud|Note|Target|Brush|Info|Manager|Controller|Emitter|Niagara|Sound|Audio|Trigger";
        let mesh = a.mesh.as_deref().unwrap_or_default();
        let solid = !matches(not_solid, true, &a.class) && (!mesh.is_empty() || matches("StaticMeshActor|SkeletalMeshActor|Landscape|_C$", false, &a.class));
        let parent = a.parent.clone().filter(|p| !p.is_empty());
        out.push(LevelObject {
            id: a.id.clone(),
            name: a.name.clone(),
            kind: a.class.clone(),
            pos: from_unreal(position),
            size: [scale(1), scale(2), scale(0)],
            yaw: a.rotation.as_ref().map_or(0.0, |q| quat_to_rotator(q)[1]),
            ground: solid && (a.class.contains("Landscape") || ground_name(&format!("{} {mesh}", a.name))),
            solid,
            movable: parent.is_none(),
            parent,
        });
    }
    out
}

/// The exact id, else the same name (with or without its number), case-insensitive.
pub fn find_objects<'a>(objects: &'a [LevelObject], key: &str) -> Vec<&'a LevelObject> {
    let id = js::trim(key);
    let k = id.to_lowercase();
    if k.is_empty() {
        return Vec::new();
    }
    let by_id: Vec<_> = objects.iter().filter(|o| o.id == id).collect();
    if !by_id.is_empty() {
        return by_id;
    }
    objects.iter().filter(|o| o.name.to_lowercase() == k || base_name(&o.name).to_lowercase() == k).collect()
}

pub(crate) fn num(v: Option<&Value>) -> Option<f64> {
    let n = match v? {
        Value::Str(s) if !js::trim(s).is_empty() => {
            let t = js::trim(s).to_ascii_lowercase();
            let radix = [("0x", 16), ("0o", 8), ("0b", 2)].iter().find_map(|&(p, r)| Some((t.strip_prefix(p)?, r)));
            match radix {
                Some((digits, r)) => u64::from_str_radix(digits, r).map_or(f64::NAN, |n| n as f64),
                None => to_number(v),
            }
        }
        Value::Num(_) => to_number(v),
        _ => return None,
    };
    n.is_finite().then_some(n)
}

fn tuple<const N: usize>(v: Option<&Value>) -> Option<[f64; N]> {
    let Some(Value::Arr(items)) = v else { return None };
    let all: Option<Vec<f64>> = items.iter().map(|item| num(Some(item))).collect();
    all?.try_into().ok()
}

pub(crate) fn box_of(v: Option<&Value>) -> Option<Bounds> {
    let min: [f64; 2] = tuple(v?.get("min"))?;
    let max: [f64; 2] = tuple(v?.get("max"))?;
    (max[0] > min[0] && max[1] > min[1]).then_some(Bounds { min, max })
}

/// A path under /Game or /Engine with no `..` segment.
fn asset_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/Game/").or_else(|| path.strip_prefix("/Engine/")) else { return false };
    (1..=300).contains(&rest.len())
        && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b"_/ .-".contains(&b))
        && !rest.split('/').any(|part| part == "..")
}

fn spawn_source(source: &str, actor: Option<&LevelActor>, asset: &str) -> Option<(&'static str, String)> {
    let path = [asset, if asset_path(source) { source } else { "" }, actor.and_then(|a| a.mesh.as_deref()).unwrap_or_default()]
        .into_iter()
        .find(|p| !p.is_empty())?;
    let key = if path.starts_with("/Engine/BasicShapes/") { "mesh" } else { "asset" };
    asset_path(path).then(|| (key, path.to_string()))
}

/// Plans `level_arrange`: the objects named by `source` move into the pattern; in Unreal missing copies are spawned.
pub fn plan_arrange(level: &LoadedLevel, input: &Value) -> Result<LevelPlan, String> {
    let get = |key: &str| input.get(key);
    let number = |key: &str| num(input.get(key));
    let source = js_string(get("source"));
    let source = js::trim(&source);
    if source.is_empty() {
        let rest = if level.engine == SceneEngine::Unreal { ", or an asset path (/Game/…/SM_Crate) to place new copies." } else { "." };
        return Err(format!("source is the name of an object that is already in the level (\"Crate\" finds Crate (1), Crate (2)…){rest}"));
    }
    let count = js_round(number("count").unwrap_or(0.0));
    if count < 1.0 || count > MAX_COPIES as f64 {
        return Err(format!("count is how many copies, 1 to {MAX_COPIES}."));
    }
    let pattern = Pattern::from_name(&js_string(get("pattern"))).unwrap_or(Pattern::Grid);
    let bounds = box_of(get("bounds"));
    if get("bounds").is_some() && bounds.is_none() {
        return Err("bounds is { min: [x, z], max: [x, z] } in meters, with max bigger than min.".into());
    }
    let is_asset = asset_path(source);
    let named = if is_asset { Vec::new() } else { find_objects(&level.objects, source) };
    if !is_asset && named.is_empty() {
        return Err(format!("No object named \"{source}\" in {}. level_describe lists what is there.", level.scene));
    }
    let found: Vec<_> = named.into_iter().filter(|o| o.movable).collect();
    if !is_asset && found.is_empty() {
        return Err(format!("\"{source}\" is part of something else (a UI element, a child of another object, or inside a placed prefab): move its parent instead."));
    }
    let first = found.first().copied();
    let skip: Vec<&str> = found.iter().map(|o| o.id.as_str()).collect();
    let ground = ground_height(&level.objects, &skip);
    let size = first.map_or_else(|| [number("width").unwrap_or(1.0), number("depth").unwrap_or(1.0)], |f| [f.size[0], f.size[2]]);
    let snap = !matches!(get("snap_to_ground"), Some(Value::Bool(false)));
    let lift = first.filter(|_| snap).map_or(0.0, |f| (f.pos[1] - ground(f.pos[0], f.pos[2]).unwrap_or(0.0)).max(0.0));
    let mean = |axis: usize| found.iter().map(|m| m.pos[axis]).sum::<f64>() / found.len() as f64;
    let yaw_given = number("yaw").is_some() || number("yaw_jitter").is_some();
    let ground_y = number("ground_y");
    let flat = move |_: f64, _: f64| ground_y;
    let avoid: Vec<Bounds> = level
        .objects
        .iter()
        .filter(|o| o.solid && !o.ground && !found.iter().any(|m| std::ptr::eq(*m, *o)))
        .map(footprint)
        .collect();
    let mut options = ArrangeOptions::new(pattern, count, size);
    options.bounds = bounds;
    options.center = tuple(get("center")).or_else(|| (!found.is_empty()).then(|| [mean(0), mean(2)]));
    options.from = tuple(get("from"));
    options.to = tuple(get("to"));
    options.columns = number("columns");
    options.spacing = number("spacing");
    options.radius = number("radius");
    options.start_angle = number("start_angle");
    options.yaw = number("yaw");
    options.yaw_jitter = number("yaw_jitter");
    options.pos_jitter = number("pos_jitter");
    options.scale_jitter = number("scale_jitter");
    options.seed = Some(number("seed").unwrap_or(1.0));
    options.avoid = &avoid;
    options.y = Some(ground_y.or_else(|| first.map(|f| f.pos[1])).unwrap_or(0.0));
    if snap {
        options.ground = Some(if ground_y.is_some() { &flat } else { &ground });
    }
    options.lift = Some(lift);
    let arranged = arrange_points(&options);
    let mut notes = arranged.notes;
    let placed = arranged.placements;
    let edits: Vec<Edit> = placed
        .iter()
        .zip(&found)
        .map(|(p, &o)| Edit { object: o.clone(), pos: p.pos, yaw_delta: if yaw_given { r2(p.yaw - o.yaw) } else { 0.0 }, scale_mul: p.scale })
        .collect();
    let rest = placed.get(found.len()..).unwrap_or_default();
    let mut spawns = Vec::new();
    if !rest.is_empty() {
        let actor = first.and_then(|f| level.actors.get(&f.id));
        let asset = js_string(get("asset"));
        let from = if level.engine == SceneEngine::Unreal { spawn_source(source, actor, js::trim(&asset)) } else { None };
        if let Some(from) = from {
            let scale = actor.and_then(|a| a.scale.clone()).unwrap_or_else(|| vec![1.0; 3]);
            let stem = if is_asset { source.rsplit('/').next().and_then(|n| n.split('.').next()).unwrap_or_default() } else { source };
            let stem = base_name(stem);
            for (i, p) in rest.iter().enumerate() {
                spawns.push(SpawnActor {
                    name: format!("{stem}_{}", i + 1),
                    source: from.clone(),
                    location: to_unreal(p.pos),
                    rotation: [0.0, p.yaw, 0.0],
                    scale: scale.iter().map(|x| r2(x * p.scale)).collect(),
                });
            }
        } else if level.engine == SceneEngine::Unity {
            notes.push(format!("{} more copies are needed: only the {} object(s) named \"{source}\" that are already in the scene can be placed from here. Make the others with unity_blockout (a prefab, Unity open) or duplicate them in Unity, then arrange again.", rest.len(), found.len()));
        } else {
            notes.push(format!("{} more copies are needed but there is no mesh to copy: give asset (a /Game/… static mesh or Blueprint).", rest.len()));
        }
    }
    if found.len() > placed.len() && !placed.is_empty() {
        notes.push(format!("{} more object(s) named \"{source}\" were left where they are.", found.len() - placed.len()));
    }
    Ok(LevelPlan { edits, spawns, notes })
}

/// Plans `level_move`: the named objects' new places, turns and scales.
pub fn plan_move(level: &LoadedLevel, input: &Value) -> Result<LevelPlan, String> {
    let list = match input.get("objects") {
        Some(Value::Arr(items)) => &items[..items.len().min(MAX_EDITS)],
        _ => &[],
    };
    if list.is_empty() {
        return Err("objects is a list of { name, position?: [x, y, z], offset?: [dx, dy, dz], rotate?: degrees about the up axis, scale?: a multiplier } (meters; x right, y up, z forward).".into());
    }
    let mut edits = Vec::new();
    let mut notes = Vec::new();
    let mut seen = HashSet::new();
    for m in list {
        let name = js_string(m.get("name"));
        let name = js::trim(&name);
        let found = find_objects(&level.objects, name);
        if found.is_empty() {
            notes.push(format!("No object named \"{name}\"."));
            continue;
        }
        let pos: Option<Vec3> = tuple(m.get("position"));
        let off: Option<Vec3> = tuple(m.get("offset"));
        let (rotate, scale) = (num(m.get("rotate")), num(m.get("scale")));
        if pos.is_none() && off.is_none() && rotate.is_none() && scale.is_none() {
            notes.push(format!("\"{name}\": nothing to change (give position, offset, rotate or scale)."));
            continue;
        }
        if scale.is_some_and(|s| s <= 0.0) {
            notes.push(format!("\"{name}\": scale is a multiplier above 0."));
            continue;
        }
        if found.len() > 1 && (pos.is_some() || !matches!(m.get("all"), Some(Value::Bool(true)))) {
            notes.push(format!("\"{name}\" names {} objects: use an exact name, or offset with all: true.", found.len()));
            continue;
        }
        for o in found {
            if !o.movable {
                notes.push(format!("\"{}\" cannot be moved from here (a UI element, a child of another object or inside a placed prefab): move its parent.", o.name));
                continue;
            }
            if !seen.insert(o.id.as_str()) {
                continue;
            }
            let to = pos.or_else(|| off.map(|d| std::array::from_fn(|i| o.pos[i] + d[i]))).unwrap_or(o.pos);
            edits.push(Edit { object: o.clone(), pos: to.map(r2), yaw_delta: rotate.unwrap_or(0.0), scale_mul: scale.unwrap_or(1.0) });
        }
    }
    if edits.is_empty() {
        let text = notes.join(" ");
        return Err(if text.is_empty() { "Nothing to move.".into() } else { text });
    }
    Ok(LevelPlan { edits, spawns: Vec::new(), notes })
}

fn fmt(p: Vec3) -> String {
    format!("({})", p.map(|n| jn(r2(n))).join(", "))
}

fn prop(name: &str, from: Option<String>, to: String) -> SceneProp {
    SceneProp { name: name.into(), from, to }
}

/// The scene diff for a plan, with the top-down plan picture, as the card's JSON.
pub fn level_diff(level: &LoadedLevel, plan: &LevelPlan, undo: SceneUndo) -> Value {
    let mut objects = Vec::new();
    for e in &plan.edits {
        let mut props = vec![prop("position (m)", Some(fmt(e.object.pos)), fmt(e.pos))];
        if e.yaw_delta != 0.0 && !e.yaw_delta.is_nan() {
            props.push(prop("yaw", Some(format!("{}°", jn(r2(e.object.yaw)))), format!("{}°", jn(r2(e.object.yaw + e.yaw_delta)))));
        }
        if e.scale_mul != 1.0 {
            props.push(prop("scale", Some("×1".into()), format!("×{}", jn(r2(e.scale_mul)))));
        }
        objects.push(SceneObjectChange { kind: SceneObjectKind::Changed, name: e.object.name.clone(), obj_type: Some(e.object.kind.clone()), components: None, props: Some(props) });
    }
    for s in &plan.spawns {
        let file = s.source.1.rsplit('/').next().and_then(|n| n.split('.').next()).unwrap_or_default();
        let props = vec![prop("position (m)", None, fmt(from_unreal(&s.location))), prop("yaw", None, format!("{}°", jn(r2(s.rotation[1]))))];
        objects.push(SceneObjectChange { kind: SceneObjectKind::Added, name: s.name.clone(), obj_type: Some(file.into()), components: None, props: Some(props) });
    }
    let edited: HashSet<&str> = plan.edits.iter().map(|e| e.object.id.as_str()).collect();
    let rest: Vec<[f64; 2]> = level.objects.iter().filter(|o| o.solid && !o.ground && !edited.contains(o.id.as_str())).take(300).map(|o| [o.pos[0], o.pos[2]]).collect();
    let before: Vec<[f64; 2]> = plan.edits.iter().map(|e| [e.object.pos[0], e.object.pos[2]]).collect();
    let moved = plan.edits.iter().map(|e| [e.pos[0], e.pos[2]]);
    let after: Vec<[f64; 2]> = moved.chain(plan.spawns.iter().map(|s| [s.location[1] / 100.0, s.location[0] / 100.0])).collect();
    let all = || rest.iter().chain(&before).chain(&after);
    let min: [f64; 2] = std::array::from_fn(|i| all().map(|p| p[i]).fold(f64::INFINITY, f64::min) - 2.0);
    let max: [f64; 2] = std::array::from_fn(|i| (all().map(|p| p[i]).fold(f64::NEG_INFINITY, f64::max) + 2.0).max(min[i] + 10.0));
    let points = |list: &[[f64; 2]]| Value::Arr(list.iter().map(|p| numbers(p)).collect());
    let picture = Value::Obj(vec![
        ("min".into(), numbers(&min)),
        ("max".into(), numbers(&max)),
        ("rest".into(), points(&rest)),
        ("before".into(), points(&before)),
        ("after".into(), points(&after)),
        ("moved".into(), Value::number(plan.edits.len() as f64)),
    ]);
    let mut diff = SceneDiff { engine: level.engine, scene: Some(level.scene.clone()), objects, undo, read_before: true }.to_json();
    if let Value::Obj(fields) = &mut diff {
        fields.push(("plan".into(), picture));
    }
    diff
}

/// The quaternion (x, y, z, w) after turning `q` by `degrees` about the world's up axis (1: Unity, 2: Unreal).
pub fn turn_quat(q: &[f64], degrees: f64, up: usize) -> Vec<f64> {
    if degrees == 0.0 || degrees.is_nan() {
        return q.to_vec();
    }
    let h = degrees * std::f64::consts::PI / 360.0;
    let mut delta = [0.0, 0.0, 0.0, v8_math::cos(h)];
    delta[up] = v8_math::sin(h);
    let [ax, ay, az, aw] = delta;
    let [bx, by, bz, bw] = std::array::from_fn(|i| q.get(i).copied().unwrap_or(if i == 3 { 1.0 } else { 0.0 }));
    [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]
    .map(|n| js_round(n * 1e6) / 1e6)
    .to_vec()
}
