//! Building the before/after scene diff records for Unity, Godot and Unreal edits
//! (packages/core/src/scene-diff-build.ts). Pure: the tools do the reading.
//! Change it together with the TypeScript.

use kesher_core::engines::js::{head, normal, truthy};
use kesher_core::json::Value;

/// The engine a scene belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SceneEngine {
    Unity,
    Unreal,
    Godot,
}

impl SceneEngine {
    pub fn as_str(self) -> &'static str {
        match self {
            SceneEngine::Unity => "unity",
            SceneEngine::Unreal => "unreal",
            SceneEngine::Godot => "godot",
        }
    }
}

/// How a scene change can be taken back.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SceneUndo {
    Undo,
    Checkpoint,
    Queued,
}

impl SceneUndo {
    pub fn as_str(self) -> &'static str {
        match self {
            SceneUndo::Undo => "undo",
            SceneUndo::Checkpoint => "checkpoint",
            SceneUndo::Queued => "queued",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "undo" => Some(SceneUndo::Undo),
            "checkpoint" => Some(SceneUndo::Checkpoint),
            "queued" => Some(SceneUndo::Queued),
            _ => None,
        }
    }
}

/// Kind of change applied to a scene object.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SceneObjectKind {
    Added,
    Removed,
    Changed,
}

impl SceneObjectKind {
    pub fn as_str(self) -> &'static str {
        match self {
            SceneObjectKind::Added => "added",
            SceneObjectKind::Removed => "removed",
            SceneObjectKind::Changed => "changed",
        }
    }
}

/// One value that changes: `from` is missing when the old value could not be read (or the object is new).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SceneProp {
    pub name: String,
    pub from: Option<String>,
    pub to: String,
}

impl SceneProp {
    pub fn to_json(&self) -> Value {
        let mut fields = vec![("name".to_string(), Value::Str(self.name.clone()))];
        if let Some(from) = &self.from {
            fields.push(("from".to_string(), Value::Str(from.clone())));
        }
        fields.push(("to".to_string(), Value::Str(self.to.clone())));
        Value::Obj(fields)
    }
}

/// Components (Unity), nodes (Godot) or actor components (Unreal) added to or removed from an object.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SceneComponents {
    pub added: Option<Vec<String>>,
    pub removed: Option<Vec<String>>,
}

impl SceneComponents {
    pub fn to_json(&self) -> Value {
        let mut fields = Vec::new();
        if let Some(added) = &self.added {
            fields.push(("added".to_string(), Value::Arr(added.iter().cloned().map(Value::Str).collect())));
        }
        if let Some(removed) = &self.removed {
            fields.push(("removed".to_string(), Value::Arr(removed.iter().cloned().map(Value::Str).collect())));
        }
        Value::Obj(fields)
    }
}

/// One object of the scene the change touches.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SceneObjectChange {
    pub kind: SceneObjectKind,
    pub name: String,
    pub obj_type: Option<String>,
    pub components: Option<SceneComponents>,
    pub props: Option<Vec<SceneProp>>,
}

impl SceneObjectChange {
    pub fn to_json(&self) -> Value {
        let mut fields = vec![
            ("kind".to_string(), Value::Str(self.kind.as_str().to_string())),
            ("name".to_string(), Value::Str(self.name.clone())),
        ];
        if let Some(obj_type) = &self.obj_type {
            fields.push(("type".to_string(), Value::Str(obj_type.clone())));
        }
        if let Some(components) = &self.components {
            fields.push(("components".to_string(), components.to_json()));
        }
        if let Some(props) = &self.props {
            fields.push(("props".to_string(), Value::Arr(props.iter().map(SceneProp::to_json).collect())));
        }
        Value::Obj(fields)
    }
}

/// Everything the approval card shows about a scene change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SceneDiff {
    pub engine: SceneEngine,
    pub scene: Option<String>,
    pub objects: Vec<SceneObjectChange>,
    pub undo: SceneUndo,
    pub read_before: bool,
}

impl SceneDiff {
    pub fn to_json(&self) -> Value {
        let mut fields = vec![("engine".to_string(), Value::Str(self.engine.as_str().to_string()))];
        if let Some(scene) = &self.scene {
            fields.push(("scene".to_string(), Value::Str(scene.clone())));
        }
        fields.push(("objects".to_string(), Value::Arr(self.objects.iter().map(SceneObjectChange::to_json).collect())));
        fields.push(("undo".to_string(), Value::Str(self.undo.as_str().to_string())));
        fields.push(("readBefore".to_string(), Value::Bool(self.read_before)));
        Value::Obj(fields)
    }
}

/// What the Unity Editor read before a change (`beforeCs`): the object's path and id, and the old value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnityBefore {
    pub path: String,
    pub old: Option<String>,
}

/// Action kind for one checked change of `unity_modify_scene`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SceneAction {
    Move,
    Rotate,
    Scale,
    Rename,
    Reparent,
    Delete,
    SetActive,
    SetProperty,
}

impl SceneAction {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "move" => Some(SceneAction::Move),
            "rotate" => Some(SceneAction::Rotate),
            "scale" => Some(SceneAction::Scale),
            "rename" => Some(SceneAction::Rename),
            "reparent" => Some(SceneAction::Reparent),
            "delete" => Some(SceneAction::Delete),
            "set_active" => Some(SceneAction::SetActive),
            "set_property" => Some(SceneAction::SetProperty),
            _ => None,
        }
    }
}

/// Coordinate space for `move` and `rotate` changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SceneSpace {
    Local,
    World,
}

impl SceneSpace {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "local" => Some(SceneSpace::Local),
            "world" => Some(SceneSpace::World),
            _ => None,
        }
    }
}

/// One checked change of `unity_modify_scene`.
#[derive(Debug, Clone, PartialEq)]
pub struct SceneChange {
    pub object: String,
    pub action: SceneAction,
    pub value: Option<Value>,
    pub space: Option<SceneSpace>,
    pub component: Option<String>,
    pub property: Option<String>,
}

/// One material slot of an Unreal mesh component.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnrealSlot {
    pub slot: String,
    pub material: String,
}

/// One mesh component's material slots, as `unreal_inspect_level` reads them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnrealSlots {
    pub component: String,
    pub materials: Vec<UnrealSlot>,
}

/// Input to [`unreal_material_diff`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnrealMaterialDiffInput {
    pub level: String,
    pub actor: String,
    pub actor_class: Option<String>,
    pub component: String,
    pub slot: String,
    pub material: String,
    pub slots: Option<Vec<UnrealSlots>>,
    pub undo: SceneUndo,
}

fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(true) => "true".to_string(),
        Value::Bool(false) => "false".to_string(),
        Value::Num(_) => match Value::number(v.as_f64().unwrap_or(f64::NAN)) {
            Value::Num(n) => n,
            _ => "NaN".to_string(),
        },
        Value::Str(s) => s.clone(),
        Value::Arr(items) => items
            .iter()
            .map(|x| if matches!(x, Value::Null) { String::new() } else { js_string(x) })
            .collect::<Vec<_>>()
            .join(","),
        Value::Obj(_) => "[object Object]".to_string(),
    }
}

fn opt_js_str(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(other) => js_string(other),
    }
}

fn nullish_str(v: Option<&Value>, fallback: &str) -> String {
    match v {
        None | Some(Value::Null) => fallback.to_string(),
        Some(other) => js_string(other),
    }
}

fn vec_text(v: Option<&Value>) -> String {
    match v {
        Some(Value::Arr(items)) => {
            let parts: Vec<String> = items
                .iter()
                .map(|x| if matches!(x, Value::Null) { String::new() } else { js_string(x) })
                .collect();
            format!("({})", parts.join(", "))
        }
        Some(Value::Str(s)) => s.clone(),
        Some(other) => normal(other).write(),
        None => String::new(),
    }
}

fn godot_val_text(v: &Value) -> String {
    match v {
        Value::Str(s) => s.clone(),
        other => normal(other).write(),
    }
}

fn components_list(input: &Value) -> Vec<String> {
    match input.get("components") {
        Some(Value::Arr(items)) => items.iter().map(js_string).filter(|s| !s.is_empty()).collect(),
        _ => Vec::new(),
    }
}

/// The property a Unity change sets, as the card names it.
fn unity_prop(c: &SceneChange) -> String {
    match c.action {
        SceneAction::Move => if c.space == Some(SceneSpace::World) { "world position" } else { "position" }.to_string(),
        SceneAction::Rotate => if c.space == Some(SceneSpace::World) { "world rotation" } else { "rotation" }.to_string(),
        SceneAction::Scale => "scale".to_string(),
        SceneAction::Rename => "name".to_string(),
        SceneAction::Reparent => "parent".to_string(),
        SceneAction::SetActive => "active".to_string(),
        SceneAction::SetProperty => format!("{}.{}", c.component.as_deref().unwrap_or(""), c.property.as_deref().unwrap_or("")),
        SceneAction::Delete => String::new(),
    }
}

/// Finds or makes the entry for one object, keeping the order the objects first appear in.
fn entry<'a>(list: &'a mut Vec<SceneObjectChange>, name: &str) -> &'a mut SceneObjectChange {
    if let Some(idx) = list.iter().position(|x| x.name == name) {
        return &mut list[idx];
    }
    list.push(SceneObjectChange {
        kind: SceneObjectKind::Changed,
        name: name.to_string(),
        obj_type: None,
        components: None,
        props: None,
    });
    list.last_mut().expect("just pushed")
}

/// Reads `beforeCs`'s answer: one entry per change (`None` where the object was not found), or `None` when the answer
/// does not fit.
pub fn parse_unity_before(text: &str, count: usize) -> Option<Vec<Option<UnityBefore>>> {
    let cleaned = text.replace('\r', "");
    let trimmed = cleaned.trim_end_matches('\n');
    let lines: Vec<&str> = trimmed.split('\n').take(count).collect();
    if lines.len() < count {
        return None;
    }
    Some(
        lines
            .into_iter()
            .map(|l| {
                if l.trim() == "(not found)" {
                    return None;
                }
                match l.find('\t') {
                    None => Some(UnityBefore { path: l.trim().to_string(), old: None }),
                    Some(tab) => {
                        let old = &l[tab + 1..];
                        Some(UnityBefore {
                            path: l[..tab].trim().to_string(),
                            old: if old.is_empty() { None } else { Some(old.to_string()) },
                        })
                    }
                }
            })
            .collect(),
    )
}

/// The diff of a `unity_modify_scene` call.
pub fn unity_modify_diff(changes: &[SceneChange], before: Option<&[Option<UnityBefore>]>, scene: Option<&str>) -> SceneDiff {
    let mut objects = Vec::new();
    for (i, c) in changes.iter().enumerate() {
        let b = before.and_then(|arr| arr.get(i)).and_then(Option::as_ref);
        let obj_name = b.map_or(c.object.as_str(), |x| x.path.as_str());
        let o = entry(&mut objects, obj_name);
        if c.action == SceneAction::Delete {
            o.kind = SceneObjectKind::Removed;
            o.props = None;
            continue;
        }
        if o.kind == SceneObjectKind::Removed {
            continue;
        }
        let to = if c.action == SceneAction::Reparent {
            match c.value.as_ref() {
                Some(v) if truthy(v) => js_string(v),
                _ => "(top)".to_string(),
            }
        } else {
            vec_text(c.value.as_ref())
        };
        let props = o.props.get_or_insert_with(Vec::new);
        let name = unity_prop(c);
        // Two changes of one value: the card shows the first old value and the last new one.
        if let Some(same) = props.iter_mut().find(|p| p.name == name) {
            same.to = to;
        } else {
            props.push(SceneProp { name, from: b.and_then(|x| x.old.clone()), to });
        }
    }
    SceneDiff {
        engine: SceneEngine::Unity,
        scene: scene.filter(|s| !s.is_empty()).map(str::to_string),
        objects,
        undo: SceneUndo::Undo,
        read_before: before.is_some(),
    }
}

/// The diff of a `unity_create_gameobject` call (nothing to read: the object is new).
pub fn unity_create_diff(input: &Value) -> SceneDiff {
    let raw_name = opt_js_str(input.get("name"));
    let trimmed_name = head(raw_name.trim(), 120);
    let name = if trimmed_name.is_empty() { "GameObject" } else { trimmed_name };
    let parent = match input.get("parent") {
        Some(Value::Str(s)) if !s.trim().is_empty() => s.trim(),
        _ => "",
    };
    let comps = components_list(input);
    let mut props = Vec::new();
    if !parent.is_empty() {
        props.push(SceneProp { name: "parent".to_string(), from: None, to: parent.to_string() });
    }
    if let Some(pos @ Value::Arr(_)) = input.get("position") {
        props.push(SceneProp { name: "position".to_string(), from: None, to: vec_text(Some(pos)) });
    }
    let obj = SceneObjectChange {
        kind: SceneObjectKind::Added,
        name: if parent.is_empty() { name.to_string() } else { format!("{parent}/{name}") },
        obj_type: input.get("primitive").and_then(Value::as_str).map(str::to_string),
        components: if comps.is_empty() { None } else { Some(SceneComponents { added: Some(comps), removed: None }) },
        props: if props.is_empty() { None } else { Some(props) },
    };
    SceneDiff {
        engine: SceneEngine::Unity,
        scene: None,
        objects: vec![obj],
        undo: SceneUndo::Undo,
        read_before: true,
    }
}

/// The diff of a `unity_add_component` call.
pub fn unity_add_component_diff(input: &Value) -> SceneDiff {
    let comps = components_list(input);
    let raw_obj = opt_js_str(input.get("gameObject"));
    let obj = SceneObjectChange {
        kind: SceneObjectKind::Changed,
        name: head(&raw_obj, 300).to_string(),
        obj_type: None,
        components: Some(SceneComponents { added: Some(comps), removed: None }),
        props: None,
    };
    SceneDiff {
        engine: SceneEngine::Unity,
        scene: None,
        objects: vec![obj],
        undo: SceneUndo::Undo,
        read_before: true,
    }
}

/// The diff of a `godot_edit` call.
pub fn godot_edit_diff(ops: &[Value], current: &Value, scene: Option<&str>) -> SceneDiff {
    let mut objects = Vec::new();
    let node_name = |p: Option<&Value>| {
        let s = opt_js_str(p);
        if s.is_empty() { "(root)".to_string() } else { s }
    };
    for o in ops {
        let Some(op) = o.get("op").and_then(Value::as_str) else { continue };
        match op {
            "add" => {
                let parent = opt_js_str(o.get("parent"));
                let name = o
                    .get("name")
                    .filter(|v| !matches!(v, Value::Null))
                    .or_else(|| o.get("type").filter(|v| !matches!(v, Value::Null)))
                    .map_or_else(|| "Node".to_string(), js_string);
                let obj_type = o.get("type").filter(|v| truthy(v)).map(js_string);
                objects.push(SceneObjectChange {
                    kind: SceneObjectKind::Added,
                    name: if parent.is_empty() { name } else { format!("{parent}/{name}") },
                    obj_type,
                    components: None,
                    props: None,
                });
            }
            "remove" => {
                entry(&mut objects, &node_name(o.get("path"))).kind = SceneObjectKind::Removed;
            }
            "set_cells" => {
                // GridMap cells: one property line with the count, not 2000 lines.
                let e = entry(&mut objects, &node_name(o.get("path")));
                let n = match o.get("cells") {
                    Some(Value::Arr(cells)) => cells.len(),
                    _ => 0,
                };
                e.props.get_or_insert_with(Vec::new).push(SceneProp {
                    name: "cells".to_string(),
                    from: None,
                    to: format!("{n} cell{}", if n == 1 { "" } else { "s" }),
                });
            }
            "new_resource" => {
                let e = entry(&mut objects, &node_name(o.get("path")));
                e.props.get_or_insert_with(Vec::new).push(SceneProp {
                    name: nullish_str(o.get("property"), "resource"),
                    from: None,
                    to: format!("new {}", nullish_str(o.get("type"), "Resource")),
                });
            }
            "bake_navmesh" => {
                entry(&mut objects, &node_name(o.get("path"))).props.get_or_insert_with(Vec::new).push(SceneProp {
                    name: "navigation_mesh".to_string(),
                    from: None,
                    to: "baked".to_string(),
                });
            }
            "set" | "attach_script" => {
                let e = entry(&mut objects, &node_name(o.get("path")));
                if e.kind == SceneObjectKind::Removed {
                    continue;
                }
                let is_set = op == "set";
                let prop = if is_set { opt_js_str(o.get("property")) } else { "script".to_string() };
                let to = if is_set {
                    o.get("value").map_or_else(|| "null".to_string(), godot_val_text)
                } else {
                    opt_js_str(o.get("script"))
                };
                let path_key = opt_js_str(o.get("path"));
                let old = current
                    .get(&path_key)
                    .filter(|v| !matches!(v, Value::Null))
                    .and_then(|node| node.get(&prop))
                    .filter(|v| !matches!(v, Value::Null))
                    .map(godot_val_text);
                let props = e.props.get_or_insert_with(Vec::new);
                if let Some(same) = props.iter_mut().find(|p| p.name == prop) {
                    same.to = to;
                } else {
                    props.push(SceneProp { name: prop, from: old, to });
                }
            }
            _ => {}
        }
    }
    let read_before = ops
        .iter()
        .filter(|o| matches!(o.get("op").and_then(Value::as_str), Some("set" | "attach_script")))
        .all(|o| current.get(&opt_js_str(o.get("path"))).is_some_and(|v| !matches!(v, Value::Null)));
    SceneDiff {
        engine: SceneEngine::Godot,
        scene: scene.filter(|s| !s.is_empty()).map(str::to_string),
        objects,
        undo: SceneUndo::Undo,
        read_before,
    }
}

/// The diff of an `unreal_apply_material` call.
pub fn unreal_material_diff(o: &UnrealMaterialDiffInput) -> SceneDiff {
    let comp = o.slots.as_deref().and_then(|slots| {
        if o.component.is_empty() {
            slots.first()
        } else {
            slots.iter().find(|s| s.component == o.component)
        }
    });
    let slot = comp.and_then(|c| {
        c.materials
            .iter()
            .enumerate()
            .find(|(i, m)| m.slot == o.slot || i.to_string() == o.slot)
            .map(|(_, m)| m)
    });
    let comp_name = comp.map_or(if o.component.is_empty() { "Mesh" } else { o.component.as_str() }, |c| c.component.as_str());
    let label = format!("{comp_name} slot {}", o.slot);
    let prop = SceneProp {
        name: label,
        from: slot.map(|m| if m.material.is_empty() { "None".to_string() } else { m.material.clone() }),
        to: o.material.clone(),
    };
    SceneDiff {
        engine: SceneEngine::Unreal,
        scene: Some(o.level.clone()),
        objects: vec![SceneObjectChange {
            kind: SceneObjectKind::Changed,
            name: o.actor.clone(),
            obj_type: o.actor_class.as_ref().filter(|s| !s.is_empty()).cloned(),
            components: None,
            props: Some(vec![prop]),
        }],
        undo: o.undo,
        read_before: slot.is_some(),
    }
}
