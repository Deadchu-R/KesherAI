//! `applyVsOps` of packages/shared/src/unity-vs.ts (K137): the changes to a saved Visual Scripting graph with Unity
//! closed, by the rules of the Unity package: change them together (`tests/games_vs_ops.rs`). Pure: the graph and the
//! operations are [`Value`]s, so members the code does not know keep their place. The common units and their ports
//! are in `vs_common.json`, written by tools/identity/fixtures/vs-ops.ts from the TypeScript.

use std::collections::HashMap;
use std::sync::OnceLock;

use super::bp_ops::{given, items, js_string, key, links, list, number_or, object, pin_at, pin_mut, set, set_links, spaced, str_of, string_or, text, truthy, unlink, At};
use kesher_base::js;
use kesher_core::json::Value;

fn units() -> &'static [Value] {
    static DATA: OnceLock<Value> = OnceLock::new();
    items(Some(DATA.get_or_init(|| Value::parse(include_str!("vs_common.json")).expect("vs_common.json is JSON"))))
}

const NUMBERS: [&str; 14] = ["Single", "Double", "Int32", "Int64", "Int16", "UInt16", "UInt32", "UInt64", "Byte", "SByte", "Decimal", "float", "int", "double"];
const VECTORS: [&str; 3] = ["Vector2", "Vector3", "Vector4"];
const UNITY_OBJECTS: [&str; 33] = [
    "GameObject", "Component", "Transform", "RectTransform", "MonoBehaviour", "Behaviour", "Rigidbody", "Rigidbody2D", "Collider", "Collider2D",
    "BoxCollider", "SphereCollider", "CapsuleCollider", "MeshCollider", "BoxCollider2D", "CircleCollider2D", "Animator", "AudioSource", "Camera",
    "Light", "Renderer", "MeshRenderer", "SpriteRenderer", "SkinnedMeshRenderer", "CharacterController", "NavMeshAgent", "ParticleSystem",
    "Canvas", "Image", "Text", "Button", "TextMeshProUGUI", "ScriptMachine",
];
const MACHINES: [&str; 2] = ["StateMachine", "Variables"];

fn unity_object(t: &str) -> bool {
    UNITY_OBJECTS.contains(&t) || MACHINES.contains(&t)
}

/// Whether a wire from an output port of one type fits an input port of another, and in short why.
pub fn unity_ports_fit(from: &str, to: &str) -> (bool, String) {
    let yes = |why: String| (true, why);
    if (from == "exec") != (to == "exec") {
        return (false, "Control ≠ value".to_string());
    }
    if from == to || to == "object" || (to == "Object" && unity_object(from)) {
        return yes(String::new());
    }
    let both = |all: &[&str]| all.contains(&from) && all.contains(&to);
    if both(&NUMBERS) || both(&VECTORS) || (unity_object(from) && unity_object(to)) {
        return yes(format!("{from} → {to}"));
    }
    let list_type = ["[]", "List`1", "IEnumerable", "IList", "ICollection", "AotList"].iter().any(|s| from.ends_with(s));
    if list_type && ["IEnumerable", "IList", "ICollection"].iter().any(|s| to.contains(s)) {
        return yes(String::new());
    }
    if from == "object" {
        return yes(format!("object → {to}"));
    }
    (false, format!("{from} ≠ {to}"))
}

fn pin(name: &str, dir: &str, kind: &str, default: Option<String>) -> Value {
    let mut members = vec![("name", text(name)), ("dir", text(dir)), ("type", text(kind))];
    members.extend(default.map(|d| ("default", text(d))));
    object(members)
}

/// The title, class and ports of a unit added with Unity closed (`unitTemplate`).
pub fn unit_template(op: &Value) -> (String, String, Vec<Value>) {
    let kind = string_or(op, "type", "unit");
    let named = given(op, "unit").or_else(|| given(op, "event")).map_or_else(String::new, js_string);
    let function = op.get("function").and_then(Value::as_str).unwrap_or("");
    let unit_key = match kind.as_str() {
        "branch" => "If".to_string(),
        "unit" | "event" => named,
        _ => kind.clone(),
    };
    let found = units().iter().find(|t| {
        if function.is_empty() {
            str_of(t, "type") == unit_key && str_of(t, "function").is_empty()
        } else {
            str_of(t, "function") == function
        }
    });
    let mut pins: Vec<Value> = match found {
        Some(t) => items(t.get("pins")).to_vec(),
        None => {
            let trigger = || vec![pin("trigger", "out", "exec", None)];
            let on = unit_key.strip_prefix("On").is_some_and(|r| r.starts_with(|c: char| c.is_ascii_uppercase()));
            // A member that is read: a lower-case name (or `get_`) after a colon, and no upper-case one.
            let after: Vec<&str> = function.split(':').skip(1).collect();
            let getter = after.iter().any(|a| a.strip_prefix("get_").unwrap_or(a).starts_with(|c: char| c.is_ascii_lowercase())) && !after.iter().any(|a| a.starts_with(|c: char| c.is_ascii_uppercase()));
            if kind == "event" || on {
                trigger()
            } else if getter {
                vec![pin("value", "out", "object", None)]
            } else {
                vec![pin("enter", "in", "exec", None), pin("exit", "out", "exec", None)]
            }
        }
    };
    let get_or_set = kind == "get" || kind == "set";
    let variable = op.get("variable").and_then(Value::as_str);
    let named_pin = if get_or_set { variable } else { None };
    let custom = if kind == "custom_event" { op.get("name").and_then(Value::as_str) } else { None };
    for value in [named_pin, custom].into_iter().flatten() {
        if let Some(p) = pins.iter_mut().find(|p| str_of(p, "name") == "name") {
            set(p, "default", text(value));
        }
    }
    if kind == "literal" {
        let value_type = string_or(op, "valueType", "float");
        let mapped = match value_type.to_lowercase().as_str() {
            "float" | "number" => "Single",
            "int" | "integer" => "Int32",
            "bool" | "boolean" => "Boolean",
            "string" => "String",
            "vector2" => "Vector2",
            "vector3" => "Vector3",
            _ => &value_type,
        };
        let out = pin("output", "out", mapped, op.get("value").map(js_string));
        match pins.first_mut() {
            Some(first) => *first = out,
            None => pins.push(out),
        }
    }
    let variable = variable.unwrap_or("");
    let verb = if kind == "get" { "Get" } else { "Set" };
    let title = if get_or_set && !variable.is_empty() {
        format!("{verb} {variable}")
    } else if let Some(t) = found {
        str_of(t, "title").to_string()
    } else if !function.is_empty() {
        function.rsplit('.').next().unwrap_or(function).replacen(':', ": ", 1)
    } else if !variable.is_empty() {
        format!("Set {variable}")
    } else {
        match spaced(&unit_key) {
            s if s.is_empty() => "Node".to_string(),
            s => s,
        }
    };
    let class = match kind.as_str() {
        "call" => "InvokeMember".to_string(),
        "get" => "GetVariable".to_string(),
        "set" => "SetVariable".to_string(),
        "literal" => "Literal".to_string(),
        "custom_event" => "CustomEvent".to_string(),
        _ => found.map_or(unit_key, |t| str_of(t, "type").to_string()),
    };
    (title, class, pins)
}

fn is_note(node: &Value) -> bool {
    ["GraphGroup", "StickyNote"].contains(&str_of(node, "class"))
}

/// One tab being changed.
struct Tab {
    nodes: Vec<Value>,
    states: bool,
    refs: HashMap<String, String>,
    counter: usize,
}

impl Tab {
    fn taken(&self, id: &str) -> bool {
        self.nodes.iter().any(|n| n.get("id").and_then(Value::as_str) == Some(id))
    }

    fn new_id(&mut self, op: &Value) -> String {
        if let Some(want) = op.get("id").and_then(Value::as_str).filter(|w| !w.is_empty() && !self.taken(w)) {
            return want.to_string();
        }
        loop {
            self.counter += 1;
            let id = format!("new-{}", self.nodes.len() + self.counter);
            if !self.taken(&id) {
                return id;
            }
        }
    }

    fn node(&self, id: Option<&Value>) -> Option<usize> {
        let s = id.filter(|v| **v != Value::Null).map_or_else(String::new, js_string);
        let real = self.refs.get(&s).unwrap_or(&s);
        self.nodes.iter().position(|n| n.get("id").and_then(Value::as_str) == Some(real))
    }

    /// The port of this exact name (and direction, when one is asked).
    fn pin(&self, node: Option<usize>, name: Option<&Value>, dir: Option<&str>) -> Option<At> {
        let n = node?;
        let name = name.filter(|v| **v != Value::Null).map_or_else(String::new, js_string);
        let p = items(self.nodes[n].get("pins")).iter().position(|p| str_of(p, "name") == name && dir.is_none_or(|d| str_of(p, "dir") == d))?;
        Some((n, p))
    }

    /// One operation; the node it made. A refusal changes nothing.
    fn apply(&mut self, op: &Value, kind: &str) -> Result<Option<String>, String> {
        let gone = || "Node not found".to_string();
        match kind {
            "add" => return self.add(op).map(Some),
            "delete" => {
                let n = self.node(op.get("node")).ok_or_else(gone)?;
                for p in 0..items(self.nodes[n].get("pins")).len() {
                    unlink(&mut self.nodes, (n, p), None);
                }
                self.nodes.remove(n);
            }
            "move" => {
                let n = self.node(op.get("node")).ok_or_else(gone)?;
                for axis in ["x", "y"] {
                    if let Some(v) = op.get(axis) {
                        set(&mut self.nodes[n], axis, Value::number(number_or(Some(v), 0.0)));
                    }
                }
            }
            "resize" => {
                let n = self.node(op.get("node")).filter(|&n| is_note(&self.nodes[n])).ok_or("Only groups and sticky notes change size")?;
                for (side, least, fallback) in [("width", 40.0_f64, 400.0), ("height", 30.0, 200.0)] {
                    let value = number_or(given(op, side).or_else(|| self.nodes[n].get(side)), fallback);
                    set(&mut self.nodes[n], side, Value::number(value.max(least)));
                }
            }
            "comment" => {
                let n = self.node(op.get("node")).filter(|&n| is_note(&self.nodes[n])).ok_or("Unity units have no comment: put them in a group (C)")?;
                let comment = string_or(op, "text", "");
                let comment = js::head(&comment, 200);
                set(&mut self.nodes[n], "title", text(comment));
                set(&mut self.nodes[n], "comment", text(comment));
            }
            "set" => {
                let n = self.node(op.get("node"));
                let at = self.pin(n, op.get("pin"), Some("in")).filter(|&at| str_of(pin_at(&self.nodes, at), "type") != "exec");
                let at = at.ok_or_else(|| format!("Input not found: {}", string_or(op, "pin", "")))?;
                let value = string_or(op, "value", "");
                set(pin_mut(&mut self.nodes, at), "default", text(value.clone()));
                let class = str_of(&self.nodes[at.0], "class");
                let verb = if class == "GetVariable" { "Get" } else { "Set" };
                if (class == "GetVariable" || class == "SetVariable") && str_of(pin_at(&self.nodes, at), "name") == "name" {
                    set(&mut self.nodes[at.0], "title", text(format!("{verb} {value}")));
                }
            }
            "disconnect" => {
                let n = self.node(op.get("node"));
                let at = self.pin(n, op.get("pin"), None).ok_or_else(|| format!("Port not found: {}.{}", string_or(op, "node", ""), string_or(op, "pin", "")))?;
                unlink(&mut self.nodes, at, None);
            }
            "connect" => self.connect(op)?,
            _ => return Err(format!("Unknown operation {kind}")),
        }
        Ok(None)
    }

    fn add(&mut self, op: &Value) -> Result<String, String> {
        let kind = string_or(op, "type", "");
        let id = self.new_id(op);
        let x = Value::number(number_or(op.get("x"), 0.0));
        let y = Value::number(number_or(op.get("y"), 0.0));
        let mut members = vec![("id", text(id.clone()))];
        if ["group", "comment_box", "sticky"].contains(&kind.as_str()) {
            let sticky = kind == "sticky";
            let label = given(op, "text").or_else(|| given(op, "name")).map_or_else(|| if sticky { "Note" } else { "Group" }.to_string(), js_string);
            let label = js::head(&label, 200);
            let size = |side: &str, least: f64, fallback: f64| Value::number(number_or(given(op, side), fallback).max(least));
            members.extend([("title", text(label)), ("comment", text(label)), ("class", text(if sticky { "StickyNote" } else { "GraphGroup" })), ("x", x), ("y", y)]);
            members.extend([("width", size("width", 40.0, 400.0)), ("height", size("height", 30.0, 200.0)), ("pins", Value::Arr(Vec::new()))]);
        } else if self.states {
            if !["state", "flow_state", "super_state", "any_state"].contains(&kind.as_str()) {
                let what = if kind.is_empty() { "a unit" } else { &kind };
                return Err(format!("In the States tab, add a state (not {what})"));
            }
            let title = match kind.as_str() {
                "any_state" => "Any State".to_string(),
                "super_state" => string_or(op, "name", "Super State"),
                _ => string_or(op, "name", "New State"),
            };
            let class = match kind.as_str() {
                "super_state" => "SuperState",
                "any_state" => "AnyState",
                _ => "FlowState",
            };
            let pins = Value::Arr(vec![pin("in", "in", "exec", None), pin("out", "out", "exec", None)]);
            members.extend([("title", text(title)), ("class", text(class)), ("x", x), ("y", y), ("pins", pins)]);
        } else {
            if kind.is_empty() {
                return Err("Which node?".to_string());
            }
            if kind == "call" && !truthy(op.get("function")) {
                return Err("Which method?".to_string());
            }
            let (title, class, pins) = unit_template(op);
            members.extend([("title", text(title)), ("class", text(class)), ("x", x), ("y", y), ("pins", Value::Arr(pins))]);
            for member in ["function", "variable"] {
                if let Some(v) = op.get(member).and_then(Value::as_str) {
                    members.push((member, text(v)));
                }
            }
        }
        self.nodes.push(object(members));
        if let Some(name) = op.get("ref").and_then(Value::as_str).filter(|r| !r.is_empty()) {
            self.refs.insert(name.to_string(), id.clone());
        }
        Ok(id)
    }

    fn connect(&mut self, op: &Value) -> Result<(), String> {
        let none = Value::Obj(Vec::new());
        let end = |k: &str| given(op, k).unwrap_or(&none);
        let (from, to) = (end("from"), end("to"));
        let (a, b) = (self.node(from.get("node")), self.node(to.get("node")));
        let (Some(pa), Some(pb)) = (self.pin(a, from.get("pin"), Some("out")), self.pin(b, to.get("pin"), Some("in"))) else {
            let part = |end: &Value, key: &str| end.get(key).map_or_else(|| "undefined".to_string(), js_string);
            return Err(format!("Port not found: {}.{} → {}.{}", part(from, "node"), part(from, "pin"), part(to, "node"), part(to, "pin")));
        };
        if pa.0 == pb.0 && !self.states {
            return Err("A node does not connect to itself".to_string());
        }
        let (from_type, to_type) = (str_of(pin_at(&self.nodes, pa), "type").to_string(), str_of(pin_at(&self.nodes, pb), "type").to_string());
        let (ok, why) = unity_ports_fit(&from_type, &to_type);
        if !ok {
            return Err(format!("These ports cannot be connected: {} → {} ({why})", str_of(pin_at(&self.nodes, pa), "name"), str_of(pin_at(&self.nodes, pb), "name")));
        }
        if self.states {
            if str_of(&self.nodes[pb.0], "class") == "AnyState" {
                return Err("Nothing can go into Any State".to_string());
            }
        } else {
            // One wire into a value input and one out of a control output: the new one replaces it.
            if to_type != "exec" {
                unlink(&mut self.nodes, pb, None);
            }
            if from_type == "exec" {
                unlink(&mut self.nodes, pa, None);
            }
        }
        for (end, other) in [(pa, pb), (pb, pa)] {
            let wire = key(str_of(&self.nodes[other.0], "id"), str_of(pin_at(&self.nodes, other), "name"));
            let mut wires = links(pin_at(&self.nodes, end));
            wires.push(wire);
            set_links(pin_mut(&mut self.nodes, end), wires);
        }
        Ok(())
    }
}

/// Applies operations to one tab of a graph (the first when the name is not found): the changed copy and one result
/// per operation; a failed one changes nothing.
pub fn apply_vs_ops(doc: &Value, graph: &str, ops: &[Value]) -> (Value, Vec<Value>) {
    let mut copy = doc.clone();
    let tabs = items(copy.get("graphs"));
    let found = tabs.iter().position(|g| str_of(g, "name") == graph).or_else(|| (!tabs.is_empty()).then_some(0));
    let answer = |kind: &str, outcome: Result<Option<String>, String>| {
        let mut members = vec![("op", text(kind)), ("ok", Value::Bool(outcome.is_ok()))];
        match outcome {
            Ok(Some(node)) => members.push(("node", text(node))),
            Ok(None) => {}
            Err(error) => members.push(("error", text(error))),
        }
        object(members)
    };
    let Some(found) = found else {
        let results = ops.iter().map(|op| answer(&string_or(op, "op", ""), Err("The graph has no tabs".to_string()))).collect();
        return (copy, results);
    };
    let name = str_of(&tabs[found], "name");
    let states = name == "States" || name.ends_with(" · States");
    let nodes = items(tabs[found].get("nodes")).to_vec();
    let mut tab = Tab { nodes, states, refs: HashMap::new(), counter: 0 };
    let results = ops
        .iter()
        .map(|op| {
            let kind = string_or(op, "op", "");
            let outcome = tab.apply(op, &kind);
            answer(&kind, outcome)
        })
        .collect();
    if let Some(all) = list(&mut copy, "graphs") {
        set(&mut all[found], "nodes", Value::Arr(tab.nodes));
    }
    (copy, results)
}
