//! The Unity tools that write (K138): `unity_asset_write`, `unity_probuilder`, `unity_inspect_object`,
//! `unity_modify_scene`, `unity_import_sprite` and `unity_create_pbr_material`, as unity-asset-write.ts,
//! unity-probuilder-tool.ts and unity-edit-tools.ts run them. The C# sent to the Editor (`unity_cs/`) is byte for byte
//! the TypeScript's. The approval cards' scene previews stay in TypeScript. Library only, no endpoint.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write as _;
use std::path::{Component, Path, PathBuf};

use super::mesh::skin::to_number;
use super::mesh::maths::round;
use kesher_core::hash::sha256;
use kesher_core::chat_search::is_letter;
use kesher_core::json::Value;

const PRELUDE: &str = include_str!("unity_cs/prelude.cs");
const HIERARCHY: &str = include_str!("unity_cs/hierarchy.cs");
const SERIALIZED_VAL: &str = include_str!("unity_cs/serialized_val.cs");
const INSPECT: &str = include_str!("unity_cs/inspect.cs");
const SETTERS: &str = include_str!("unity_cs/setters.cs");
const MODIFY: &str = include_str!("unity_cs/modify.cs");
const BEFORE: &str = include_str!("unity_cs/before.cs");
const KNOW_FOLDERS: &str = include_str!("unity_cs/know_folders.cs");
const SPRITE: &str = include_str!("unity_cs/sprite.cs");
const PBR: &str = include_str!("unity_cs/pbr.cs");
const PB_SHAPE: &str = include_str!("unity_cs/pb_shape.cs");
const PB_CREATE: &str = include_str!("unity_cs/pb_create.cs");
const PB_EXTRUDE: &str = include_str!("unity_cs/pb_extrude.cs");
const PB_DESCRIBE: &str = include_str!("unity_cs/pb_describe.cs");

/// The biggest file `unity_asset_write` writes.
pub const MAX_ASSET_BYTES: usize = 16 * 1024 * 1024;
const MAX_IMAGE: u64 = 64 * 1024 * 1024;
/// Where imported pictures go inside the project.
pub const GENERATED: &str = "Assets/Generated";
const PB: &str = "UnityEngine.ProBuilder";

/// Fills `@@name@@` places once; what is put in is not looked at again. A name not given stays.
fn fill(template: &str, values: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len());
    for (i, part) in template.split("@@").enumerate() {
        if i % 2 == 0 {
            out.push_str(part);
        } else {
            let value = values.iter().find(|v| v.0 == part).map(|v| v.1);
            match value {
                Some(v) => out.push_str(v),
                None => out.push_str(&format!("@@{part}@@")),
            }
        }
    }
    out
}

/// A C# string literal of the text, control characters left out.
pub fn cs_string(text: &str) -> String {
    let clean: String = text.chars().filter(|&c| u32::from(c) >= 32).collect();
    format!("\"{}\"", clean.replace('\\', "\\\\").replace('"', "\\\""))
}

/// A number as JavaScript writes it.
pub(crate) fn js(n: f64) -> String {
    Value::number(n).write()
}

/// `String(value)`.
fn string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_string(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(items)) => items.iter().map(|v| if matches!(v, Value::Null) { String::new() } else { string(Some(v)) }).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".to_string(),
        Some(v) => v.write(),
    }
}

/// `String(value ?? "")`.
pub(crate) fn text(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        v => string(v),
    }
}

/// A string's length as JavaScript counts it.
pub(crate) fn length(s: &str) -> usize {
    s.encode_utf16().count()
}

fn truthy(value: Option<&Value>) -> bool {
    value.is_some_and(kesher_core::engines::js::truthy)
}

fn hex(data: &[u8]) -> String {
    sha256(data)[..32].to_string()
}

/// The GUID of an asset's `.meta`, from its project path.
pub fn asset_guid(asset_path: &str) -> String {
    hex(format!("kesherai:{}", asset_path.to_lowercase()).as_bytes())
}

/// The text of a `.meta` file.
pub fn meta_text(asset_path: &str, folder: bool) -> String {
    let head = format!("fileFormatVersion: 2\nguid: {}\n", asset_guid(asset_path));
    let tail = "  userData: \n  assetBundleName: \n  assetBundleVariant: \n";
    if folder {
        return format!("{head}folderAsset: yes\nDefaultImporter:\n  externalObjects: {{}}\n{tail}");
    }
    match asset_path.rsplit('.').next().unwrap_or("").to_lowercase().as_str() {
        "cs" => format!("{head}MonoImporter:\n  externalObjects: {{}}\n  serializedVersion: 2\n  defaultReferences: []\n  executionOrder: 0\n  icon: {{instanceID: 0}}\n{tail}"),
        "png" | "jpg" | "jpeg" | "tga" => format!("{head}TextureImporter:\n  internalIDToNameTable: []\n  externalObjects: {{}}\n  serializedVersion: 12\n{tail}"),
        _ => format!("{head}DefaultImporter:\n  externalObjects: {{}}\n{tail}"),
    }
}

fn starts_with_drive(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// `path.resolve`: `.` and `..` folded without looking at the disk.
pub(crate) fn fold(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// The project-relative and full path of an asset to write, or why it is refused.
pub fn asset_target(project: &Path, file: &str) -> Result<(String, PathBuf), &'static str> {
    let rel = file.trim().replace('\\', "/");
    if rel.starts_with('/') || starts_with_drive(&rel) || rel.split('/').any(|p| p == "..") {
        return Err("Give the path inside the project (Assets/...), not an outside path.");
    }
    if !rel.strip_prefix("Assets/").is_some_and(|r| !r.is_empty() && !r.starts_with('/')) || rel.ends_with('/') {
        return Err("Give a file path under Assets/, such as Assets/Art/wall.png.");
    }
    if rel.to_ascii_lowercase().ends_with(".meta") {
        return Err("The .meta is written by this tool; give the asset itself.");
    }
    if rel.chars().any(|c| "<>:\"|?*".contains(c) || u32::from(c) < 32) {
        return Err("That path has characters Unity or Windows do not accept.");
    }
    let full = fold(&project.join(&rel));
    Ok((rel, full))
}

fn write_new(path: &Path, data: &[u8]) -> std::io::Result<()> {
    OpenOptions::new().write(true).create_new(true).open(path)?.write_all(data)
}

fn beside_meta(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(".meta");
    PathBuf::from(name)
}

/// Writes the file and the `.meta` files that are missing; the answer is for the model.
pub fn write_unity_asset(project: &Path, file: &str, data: &[u8]) -> std::io::Result<String> {
    let (rel, full) = match asset_target(project, file) {
        Ok(t) => t,
        Err(why) => return Ok(why.to_string()),
    };
    if data.len() > MAX_ASSET_BYTES {
        return Ok(format!("That file is {} MB; only files up to {} MB are written.", js(round(data.len() as f64 / 1_048_576.0)), MAX_ASSET_BYTES / 1_048_576));
    }
    if full.symlink_metadata().is_ok() {
        return Ok(format!("{rel} already exists; give a new name so nothing is overwritten."));
    }
    let parts: Vec<&str> = rel.split('/').collect();
    let mut dir = fold(project);
    let mut rel_dir = String::new();
    for part in &parts[..parts.len() - 1] {
        dir = fold(&dir.join(part));
        rel_dir = if rel_dir.is_empty() { (*part).to_string() } else { format!("{rel_dir}/{part}") };
        match dir.symlink_metadata() {
            Ok(m) if !m.is_dir() => return Ok(format!("{rel_dir} is a link or a file, not a folder; nothing was written.")),
            Ok(_) => {}
            Err(_) => {
                fs::create_dir(&dir)?;
                if rel_dir != "Assets" {
                    let _ = write_new(&beside_meta(&dir), meta_text(&rel_dir, true).as_bytes());
                }
            }
        }
    }
    write_new(&full, data)?;
    let _ = write_new(&beside_meta(&full), meta_text(&rel, false).as_bytes());
    Ok(format!("Wrote {rel} ({} bytes) with a .meta, guid {}. Unity imports it the next time it is open.", data.len(), asset_guid(&rel)))
}

/// Base64 as `Buffer.from` reads it: white space skipped, the first `=` ends it.
pub(crate) fn unbase64(s: &str) -> Vec<u8> {
    let (mut out, mut acc, mut bits) = (Vec::new(), 0u32, 0);
    for c in s.bytes().take_while(|&c| c != b'=') {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    out
}

/// What the tools need from their host.
pub struct Deps<'a> {
    /// The chosen Unity project.
    pub project: Option<&'a Path>,
    /// Runs C# in the open Editor and returns what it returns (or a plain-words failure).
    pub eval: &'a mut dyn FnMut(&str) -> String,
    /// A library picture's bytes by its id.
    pub asset: &'a dyn Fn(&str) -> Option<Vec<u8>>,
    /// Told of each new file before it is written, for Undo.
    pub changed: &'a mut dyn FnMut(&Path),
}

const NO_PROJECT: &str = "No Unity project is chosen yet. Tell the user to press + → Project in the message box and pick the Unity project folder (or Create → Unity → Add a project), or make a new one there (New project).";

fn asset_write(d: &Deps<'_>, input: &Value) -> Result<String, String> {
    let project = d.project.ok_or(NO_PROJECT)?;
    let file = input.get("file").and_then(Value::as_str).unwrap_or("");
    let text = input.get("text").and_then(Value::as_str);
    let b64 = input.get("base64").and_then(Value::as_str);
    let data = match (text, b64) {
        (Some(t), None) => t.as_bytes().to_vec(),
        (None, Some(b)) => {
            let fine = b.chars().all(|c| c.is_ascii_alphanumeric() || "+/=".contains(c) || c.is_whitespace());
            if length(b) as f64 > MAX_ASSET_BYTES as f64 * 1.4 || !fine {
                return Ok("That is not valid base64 or it is too big.".to_string());
            }
            unbase64(b)
        }
        _ => return Ok("Give either text or base64, not both and not neither.".to_string()),
    };
    write_unity_asset(project, file, &data).map_err(|e| e.to_string())
}

/// A number kept in a range, or the default.
fn number(value: Option<&Value>, default: f64, min: f64, max: f64) -> f64 {
    let n = to_number(value);
    if n.is_finite() {
        n.clamp(min, max)
    } else {
        default
    }
}

fn r3(n: f64) -> f64 {
    round(n * 1000.0) / 1000.0 + 0.0
}

/// A C# float.
fn float(n: f64) -> String {
    format!("{}f", js(r3(n)))
}

fn triple(value: Option<&Value>, default: [f64; 3], min: f64, max: f64) -> [f64; 3] {
    match value {
        Some(Value::Arr(v)) if v.len() == 3 => std::array::from_fn(|i| number(Some(&v[i]), default[i], min, max)),
        _ => default,
    }
}

fn name_or(value: Option<&Value>, default: String) -> String {
    match value.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
        None => default,
        Some(s) => {
            let clean: String = s.chars().map(|c| if is_letter(c) || " _().-".contains(c) { c } else { '_' }).collect();
            kesher_core::engines::js::head(&clean, 80).to_string()
        }
    }
}

const SHAPES: [&str; 4] = ["cube", "stair", "cylinder", "prism"];
const FACINGS: [(&str, [f64; 3]); 6] = [("up", [0.0, 1.0, 0.0]), ("down", [0.0, -1.0, 0.0]), ("left", [-1.0, 0.0, 0.0]), ("right", [1.0, 0.0, 0.0]), ("front", [0.0, 0.0, 1.0]), ("back", [0.0, 0.0, -1.0])];

/// The C# of a checked `unity_probuilder` call, or what is wrong with it.
pub fn probuilder_cs(input: &Value) -> Result<String, String> {
    let action = input.get("action").and_then(Value::as_str);
    if action == Some("describe") {
        return Ok(fill(PB_DESCRIBE, &[("prelude", PRELUDE), ("pb", PB)]));
    }
    if action == Some("extrude") {
        let target = input.get("target").and_then(Value::as_str).map(str::trim).unwrap_or("");
        if target.is_empty() {
            return Err("extrude: target is the object's path or #id (unity_scene lists them).".to_string());
        }
        let names: Vec<&str> = FACINGS.iter().map(|f| f.0).collect();
        let Some(&(facing, [x, y, z])) = FACINGS.iter().find(|f| input.get("facing").and_then(Value::as_str) == Some(f.0)) else {
            return Err(format!("extrude: facing is one of {} (the object's own axes).", names.join(", ")));
        };
        let distance = r3(number(input.get("distance"), 1.0, -50.0, 50.0));
        if distance == 0.0 {
            return Err("extrude: distance is not 0 (meters; negative cuts inward).".to_string());
        }
        let values = [("prelude", PRELUDE), ("target", &cs_string(target)), ("pb", PB), ("x", &float(x)), ("y", &float(y)), ("z", &float(z)), ("facing", facing), ("fdistance", &float(distance)), ("distance", &js(distance))];
        return Ok(fill(PB_EXTRUDE, &values));
    }
    if action != Some("create") {
        return Err("action is create, extrude or describe.".to_string());
    }
    let list = match input.get("shapes") {
        Some(Value::Arr(v)) => v.as_slice(),
        _ => &[],
    };
    if list.is_empty() {
        return Err("create: give shapes to make.".to_string());
    }
    if list.len() > 50 {
        return Err("At most 50 shapes in one call.".to_string());
    }
    let mut shapes = Vec::new();
    for (i, o) in list.iter().enumerate() {
        let Some(&shape) = SHAPES.iter().find(|s| o.get("shape").and_then(Value::as_str) == Some(**s)) else {
            return Err(format!("Shape {}: shape is one of {}.", i + 1, SHAPES.join(", ")));
        };
        let name = name_or(o.get("name"), format!("{shape}_{}", i + 1));
        let p = triple(o.get("position"), [0.0; 3], -1000.0, 1000.0);
        let size = triple(o.get("size"), [1.0; 3], 0.05, 200.0);
        let steps = round(number(o.get("steps"), 5.0, 2.0, 40.0));
        let yaw = number(o.get("yaw"), 0.0, -360.0, 360.0);
        let vector = format!("new UnityEngine.Vector3({})", size.map(float).join(", "));
        let pivot = format!("{PB}.PivotLocation.Center");
        let make = match shape {
            "stair" => format!("pb = {PB}.ShapeGenerator.GenerateStair({pivot}, {vector}, {}, true);", js(steps)),
            "cylinder" => format!("pb = {PB}.ShapeGenerator.GenerateCylinder({pivot}, 16, {}, {}, 0, -1);", float(size[0].min(size[2]) / 2.0), float(size[1])),
            "prism" => format!("pb = {PB}.ShapeGenerator.GeneratePrism({pivot}, {vector});"),
            _ => format!("pb = {PB}.ShapeGenerator.GenerateCube({pivot}, {vector});"),
        };
        let values = [("pb", PB), ("make", &make), ("name", &cs_string(&name)), ("x", &float(p[0])), ("y", &float(p[1] + size[1] / 2.0)), ("z", &float(p[2])), ("yaw", &float(yaw))];
        shapes.push(fill(PB_SHAPE, &values));
    }
    let parent = cs_string(&name_or(input.get("parent"), "ProBuilder".to_string()));
    Ok(fill(PB_CREATE, &[("prelude", PRELUDE), ("parent", &parent), ("shapes", &shapes.join("\n"))]))
}

fn probuilder(d: &mut Deps<'_>, input: &Value) -> Result<String, String> {
    d.project.ok_or(NO_PROJECT)?;
    let cs = probuilder_cs(input)?;
    let probe = (d.eval)(r#"return System.Type.GetType("UnityEngine.ProBuilder.ProBuilderMesh, Unity.ProBuilder") != null ? "installed" : "missing";"#);
    Ok(match probe.trim() {
        "missing" => "ProBuilder is not installed in this Unity project: add the package com.unity.probuilder (Window > Package Manager), then run again. Until then unity_blockout makes plain boxes.".to_string(),
        "installed" => (d.eval)(&cs),
        _ => probe,
    })
}

/// A whole number in a range, or the default when none is given.
pub fn clamp_int(value: Option<&Value>, min: f64, max: f64, default: f64) -> f64 {
    let n = round(to_number(value));
    let absent = matches!(value, None | Some(Value::Null)) || value.and_then(Value::as_str) == Some("");
    if n.is_finite() && !absent {
        n.clamp(min, max)
    } else {
        default
    }
}

/// C# for the compact hierarchy.
pub fn hierarchy_cs(depth: f64, filter: &str, root: &str, limit: f64) -> String {
    fill(HIERARCHY, &[("prelude", PRELUDE), ("depth", &js(depth)), ("limit", &js(limit)), ("filter", &cs_string(&filter.to_lowercase())), ("root", &cs_string(root))])
}

/// `[A-Za-z_][A-Za-z0-9_.]{0,max}`, and `[]` when `brackets`.
fn identifier(s: &str, max: usize, brackets: bool) -> bool {
    let mut chars = s.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && s.len() <= max + 1
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || (brackets && (c == '[' || c == ']')))
}

fn inspect(d: &mut Deps<'_>, input: &Value) -> Result<String, String> {
    d.project.ok_or(NO_PROJECT)?;
    let key = text(input.get("object"));
    let key = kesher_core::engines::js::head(key.trim(), 300);
    if key.is_empty() {
        return Ok("Give the object's #id (from unity_scene hierarchy) or its path.".to_string());
    }
    let component = text(input.get("component"));
    let component = component.trim();
    if !component.is_empty() && !identifier(component, 120, false) {
        return Ok(format!("\"{component}\" is not a component type name."));
    }
    let limit = clamp_int(input.get("limit"), 1.0, 300.0, if component.is_empty() { 25.0 } else { 100.0 });
    let cs = fill(INSPECT, &[("prelude", PRELUDE), ("key", &cs_string(key)), ("component", &cs_string(component)), ("limit", &js(limit)), ("val", SERIALIZED_VAL)]);
    Ok((d.eval)(&cs))
}

const ACTIONS: [&str; 8] = ["move", "rotate", "scale", "rename", "reparent", "delete", "set_active", "set_property"];

/// One checked change of `unity_modify_scene`.
pub struct Change {
    /// The object's id or path.
    pub object: String,
    /// One of the actions.
    pub action: &'static str,
    /// The action's value (names and parents trimmed).
    pub value: Value,
    /// Move and rotate in the world's space.
    pub world: bool,
    /// For `set_property`.
    pub component: String,
    /// For `set_property`.
    pub property: String,
}

/// The numbers of a list of one of the lengths.
fn vector(value: Option<&Value>, lengths: &[usize]) -> Option<Vec<f64>> {
    let Some(Value::Arr(v)) = value else { return None };
    let numbers: Vec<f64> = v.iter().filter_map(Value::as_f64).filter(|n| n.is_finite()).collect();
    (lengths.contains(&v.len()) && numbers.len() == v.len()).then_some(numbers)
}

/// Checks the `changes` list; nothing is sent to Unity when one is refused.
pub fn parse_changes(list: Option<&Value>) -> Result<Vec<Change>, String> {
    let Some(Value::Arr(list)) = list else { return Err("changes is a list of { object, action, value }.".to_string()) };
    if list.is_empty() {
        return Err("changes is a list of { object, action, value }.".to_string());
    }
    if list.len() > 50 {
        return Err("At most 50 changes in one call.".to_string());
    }
    let mut out = Vec::new();
    for (i, c) in list.iter().enumerate() {
        let at = format!("Change {}", i + 1);
        let object = text(c.get("object")).trim().to_string();
        if object.is_empty() || length(&object) > 300 {
            return Err(format!("{at}: give the object's #id (from unity_scene hierarchy) or its path."));
        }
        let Some(&action) = ACTIONS.iter().find(|a| c.get("action").and_then(Value::as_str) == Some(**a)) else {
            return Err(format!("{at}: action is one of {}.", ACTIONS.join(", ")));
        };
        let value = c.get("value");
        let mut change = Change { object, action, value: Value::Null, world: false, component: String::new(), property: String::new() };
        match action {
            "move" | "rotate" | "scale" => {
                if vector(value, &[3]).is_none() {
                    return Err(format!("{at}: value is [x, y, z] numbers."));
                }
                change.value = value.cloned().unwrap_or(Value::Null);
                change.world = action != "scale" && c.get("space").and_then(Value::as_str) == Some("world");
            }
            "rename" => {
                let name = value.and_then(Value::as_str).map(str::trim).unwrap_or("");
                if name.is_empty() || length(name) > 120 {
                    return Err(format!("{at}: value is the new name (up to 120 characters)."));
                }
                change.value = Value::Str(name.to_string());
            }
            "reparent" => match value.and_then(Value::as_str) {
                Some(v) if length(v) <= 300 => change.value = Value::Str(v.trim().to_string()),
                _ => return Err(format!("{at}: value is the new parent's #id or path (\"\" for the scene's top).")),
            },
            "set_active" => match value {
                Some(v @ Value::Bool(_)) => change.value = v.clone(),
                _ => return Err(format!("{at}: value is true or false.")),
            },
            "set_property" => {
                change.component = text(c.get("component")).trim().to_string();
                change.property = text(c.get("property")).trim().to_string();
                if !identifier(&change.component, 120, false) {
                    return Err(format!("{at}: component is a type name (e.g. Rigidbody, or GameObject for the object itself)."));
                }
                if !identifier(&change.property, 200, true) {
                    return Err(format!("{at}: property is a path from unity_inspect_object (e.g. m_Mass)."));
                }
                let fine = match value {
                    Some(Value::Num(_)) => value.and_then(Value::as_f64).is_some_and(f64::is_finite),
                    Some(Value::Bool(_)) => true,
                    Some(Value::Str(s)) => length(s) <= 2000,
                    v => vector(v, &[2, 3, 4]).is_some(),
                };
                if !fine {
                    return Err(format!("{at}: value is a number, true/false, text (an enum name, an asset path or an object's #id for a reference) or a list of 2-4 numbers."));
                }
                change.value = value.cloned().unwrap_or(Value::Null);
            }
            _ => {}
        }
        out.push(change);
    }
    Ok(out)
}

/// Why a change list is asked first, or `None`.
pub fn scene_ask_reason(objects: usize, deletes: usize) -> Option<String> {
    if deletes == 0 && objects <= 1 {
        return None;
    }
    let s = if objects == 1 { "" } else { "s" };
    let deleting = if deletes > 0 { format!(", deleting {deletes}") } else { String::new() };
    Some(format!("Changes {objects} object{s} in the Unity scene{deleting}."))
}

/// The reason a whole `unity_modify_scene` call is asked first.
pub fn modify_ask_reason(input: &Value) -> Option<String> {
    let changes = parse_changes(input.get("changes")).ok()?;
    let objects: HashSet<&str> = changes.iter().map(|c| c.object.as_str()).collect();
    scene_ask_reason(objects.len(), changes.iter().filter(|c| c.action == "delete").count())
}

fn floats(value: &Value) -> String {
    match value {
        Value::Arr(v) => v.iter().map(|n| format!("{}f", js(n.as_f64().unwrap_or(0.0)))).collect::<Vec<_>>().join(", "),
        _ => String::new(),
    }
}

/// The C# of one change.
fn change_cs(c: &Change, parent: Option<usize>) -> String {
    let v = || format!("new UnityEngine.Vector3({})", floats(&c.value));
    match c.action {
        "move" => {
            let p = if c.world { "position" } else { "localPosition" };
            format!("UnityEditor.Undo.RecordObject(go.transform, \"KesherAI: move\"); go.transform.{p} = {}; log.AppendLine(\"moved \" + name + \" to \" + go.transform.{p});", v())
        }
        "rotate" => {
            let p = if c.world { "eulerAngles" } else { "localEulerAngles" };
            format!("UnityEditor.Undo.RecordObject(go.transform, \"KesherAI: rotate\"); go.transform.{p} = {}; log.AppendLine(\"rotated \" + name);", v())
        }
        "scale" => format!("UnityEditor.Undo.RecordObject(go.transform, \"KesherAI: scale\"); go.transform.localScale = {}; log.AppendLine(\"scaled \" + name + \" to \" + go.transform.localScale);", v()),
        "rename" => format!("UnityEditor.Undo.RecordObject(go, \"KesherAI: rename\"); go.name = {}; log.AppendLine(\"renamed \" + name + \" to \" + go.name);", cs_string(&string(Some(&c.value)))),
        "reparent" => match parent {
            None => "UnityEditor.Undo.SetTransformParent(go.transform, null, \"KesherAI: parent\"); log.AppendLine(\"moved \" + name + \" to the scene's top\");".to_string(),
            Some(i) => format!("{{ var np = objs[{i}].transform;\n  if (np == go.transform || np.IsChildOf(go.transform)) log.AppendLine(\"skipped: \" + name + \" cannot go under itself or its own child\");\n  else {{ UnityEditor.Undo.SetTransformParent(go.transform, np, \"KesherAI: parent\"); log.AppendLine(\"moved \" + name + \" under \" + PathOf(np)); }} }}"),
        },
        "delete" => "UnityEditor.Undo.DestroyObjectImmediate(go); log.AppendLine(\"deleted \" + name);".to_string(),
        "set_active" => format!("UnityEditor.Undo.RecordObject(go, \"KesherAI: active\"); go.SetActive({}); log.AppendLine(\"turned \" + name + (go.activeSelf ? \" on\" : \" off\"));", c.value == Value::Bool(true)),
        _ => {
            let setter = match &c.value {
                Value::Num(_) => format!("SetNum(p, {})", js(c.value.as_f64().unwrap_or(0.0))),
                Value::Bool(b) => format!("SetBool(p, {b})"),
                Value::Str(s) => format!("SetStr(p, {})", cs_string(s)),
                v => format!("SetVec(p, new float[] {{ {} }})", floats(v)),
            };
            let (component, property) = (&c.component, &c.property);
            format!("{{ var cn = {}; UnityEngine.Object target = cn == \"GameObject\" ? (UnityEngine.Object)go : null;\n  if (target == null) foreach (var cc in go.GetComponents<UnityEngine.Component>()) if (cc != null && (cc.GetType().Name == cn || cc.GetType().FullName == cn)) {{ target = cc; break; }}\n  if (target == null) log.AppendLine(\"skipped: \" + name + \" has no component \" + cn);\n  else {{ var so = new UnityEditor.SerializedObject(target); var p = so.FindProperty({});\n    if (p == null) log.AppendLine(\"skipped: \" + cn + \" on \" + name + \" has no property {property} (see unity_inspect_object)\");\n    else {{ var err = {setter}; if (err == \"\") {{ so.ApplyModifiedProperties(); log.AppendLine(\"set \" + name + \" \" + cn + \".{property}\"); }} else log.AppendLine(\"skipped: \" + err); }} }} }}", cs_string(component), cs_string(property))
        }
    }
}

/// C# for a change list: every object is found first, and the changes run as one Undo step.
pub fn modify_cs(changes: &[Change]) -> String {
    let mut keys: Vec<String> = Vec::new();
    let mut index = |k: &str| {
        keys.iter().position(|x| x == k).unwrap_or_else(|| {
            keys.push(k.to_string());
            keys.len() - 1
        })
    };
    let blocks: Vec<String> = changes
        .iter()
        .map(|c| {
            let i = index(&c.object);
            let parent = c.value.as_str().filter(|v| c.action == "reparent" && !v.is_empty()).map(&mut index);
            format!("{{ var go = objs[{i}];\n  if (go == null) log.AppendLine(\"skipped (deleted above): \" + keys[{i}]);\n  else {{ var name = PathOf(go.transform);\n  {} }} }}", change_cs(c, parent))
        })
        .collect();
    let setters = if changes.iter().any(|c| c.action == "set_property") { SETTERS } else { "" };
    let keys = keys.iter().map(|k| cs_string(k)).collect::<Vec<_>>().join(", ");
    fill(MODIFY, &[("prelude", PRELUDE), ("setters", setters), ("keys", &keys), ("blocks", &blocks.join("\n"))])
}

/// C# that reads what each change replaces (for the approval card).
pub fn before_cs(changes: &[Change]) -> String {
    let read = |c: &Change| match c.action {
        "move" => if c.world { "tr.position.ToString()" } else { "tr.localPosition.ToString()" }.to_string(),
        "rotate" => if c.world { "tr.eulerAngles.ToString()" } else { "tr.localEulerAngles.ToString()" }.to_string(),
        "scale" => "tr.localScale.ToString()".to_string(),
        "rename" => "go.name".to_string(),
        "reparent" => "(tr.parent == null ? \"(top)\" : PathOf(tr.parent))".to_string(),
        "set_active" => "(go.activeSelf ? \"true\" : \"false\")".to_string(),
        "delete" => "\"\"".to_string(),
        _ => format!("Prop(go, {}, {})", cs_string(&c.component), cs_string(&c.property)),
    };
    let reads: Vec<String> = changes
        .iter()
        .map(|c| format!("go = Resolve({});\nif (go == null) sb.AppendLine(\"(not found)\"); else {{ tr = go.transform; sb.AppendLine(PathOf(tr) + \" #\" + go.GetInstanceID() + \"\\t\" + ({}).Replace(\"\\n\", \" \").Replace(\"\\t\", \" \")); }}", cs_string(&c.object), read(c)))
        .collect();
    fill(BEFORE, &[("prelude", PRELUDE), ("val", SERIALIZED_VAL), ("reads", &reads.join("\n"))])
}

/// The picture type from its first bytes (TGA by its name).
pub fn sniff_image(data: &[u8], name: &str) -> Option<&'static str> {
    let starts = |s: &[u8]| data.starts_with(s);
    Some(if data.first() == Some(&0x89) && data.get(1..4) == Some(b"PNG") {
        "png"
    } else if starts(&[0xff, 0xd8, 0xff]) {
        "jpg"
    } else if starts(b"GIF8") {
        "gif"
    } else if starts(b"BM") {
        "bmp"
    } else if starts(b"8BPS") {
        "psd"
    } else if starts(b"II*\0") || starts(b"MM\0*") {
        "tif"
    } else if starts(&[0x76, 0x2f, 0x31, 0x01]) {
        "exr"
    } else if starts(b"#?RADIANCE") || starts(b"#?RGBE") {
        "hdr"
    } else if starts(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        "webp"
    } else if name.to_ascii_lowercase().ends_with(".tga") && data.len() > 18 {
        "tga"
    } else {
        return None;
    })
}

/// A file name part from any text.
pub fn safe_name(text: &str, default: &str) -> String {
    let stem = match text.rfind('.') {
        Some(i) if (2..=4).contains(&(text.len() - i - 1)) && text[i + 1..].chars().all(|c| c.is_ascii_alphanumeric()) => &text[..i],
        _ => text,
    };
    let clean: String = stem.chars().map(|c| if is_letter(c) || " _-".contains(c) { c } else { '_' }).collect();
    let cut = kesher_core::engines::js::head(clean.trim(), 60);
    if cut.is_empty() {
        default.to_string()
    } else {
        cut.to_string()
    }
}

const PICTURES: &str = "png, jpg, tga, psd, tif, bmp, exr, hdr, gif";

/// A path under one of `roots`, checked as unity-tools.ts `projectPath` checks it: the full and project paths.
pub(crate) fn project_path(project: &Path, given: &str, roots: &[&str]) -> Result<(PathBuf, String), String> {
    let raw = given.trim().replace('\\', "/");
    if raw.is_empty() || length(&raw) > 400 || raw.contains('\0') {
        return Err("Give a path inside the Unity project, like Assets/Scripts/Player.cs.".to_string());
    }
    let project = fold(project);
    let abs = fold(&project.join(&raw));
    let outside = || format!("{given} is outside the Unity project.");
    let rel = abs.strip_prefix(&project).map_err(|_| outside())?.to_string_lossy().replace('\\', "/");
    if rel.is_empty() || rel.starts_with("..") {
        return Err(outside());
    }
    if !roots.iter().any(|r| rel.strip_prefix(r).is_some_and(|x| x.is_empty() || x.starts_with('/'))) {
        return Err(format!("Only {} can be used here (got {rel}).", roots.join(", ")));
    }
    let mut probe = abs.as_path();
    while !probe.exists() {
        match probe.parent() {
            Some(p) => probe = p,
            None => break,
        }
    }
    let real = |p: &Path| fs::canonicalize(p).map_err(|e| e.to_string());
    if !real(probe)?.starts_with(real(&project)?) {
        return Err(format!("{given} leads outside the Unity project."));
    }
    Ok((abs, rel))
}

fn is_asset_id(s: &str) -> bool {
    s.len() == 36 && s.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn base_name(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or(path)
}

/// Brings a picture into the project; the project-relative path and whether it was copied.
pub fn bring_image(d: &mut Deps<'_>, given: &str, folder: &str, name: Option<&str>) -> Result<(String, bool), String> {
    let project = d.project.ok_or(NO_PROJECT)?;
    let src = given.trim().replace('\\', "/");
    if src.get(..7).is_some_and(|p| p.eq_ignore_ascii_case("Assets/")) {
        let (abs, rel) = project_path(project, &src, &["Assets"])?;
        let lower = rel.to_ascii_lowercase();
        let picture = lower.rsplit_once('.').is_some_and(|(_, e)| ["png", "jpg", "jpeg", "tga", "psd", "tif", "tiff", "bmp", "exr", "hdr", "gif"].contains(&e));
        if !picture {
            return Err(format!("{rel} is not a picture Unity imports ({PICTURES})."));
        }
        if !abs.is_file() {
            return Err(format!("There is no file {rel} in the project."));
        }
        return Ok((rel, false));
    }
    let (data, from) = if is_asset_id(&src) {
        let data = (d.asset)(&src.to_lowercase()).ok_or_else(|| format!("There is no picture {src} in KesherAI's library."))?;
        (data, format!("picture-{}", &src[..8]))
    } else if Path::new(&src).is_absolute() || (starts_with_drive(&src) && src.as_bytes().get(2) == Some(&b'/')) {
        let info = fs::metadata(&src).ok().filter(fs::Metadata::is_file).ok_or_else(|| format!("There is no file {src}."))?;
        if info.len() > MAX_IMAGE {
            return Err(format!("{} is too big (over 64 MB).", base_name(&src)));
        }
        (fs::read(&src).map_err(|e| e.to_string())?, base_name(&src).to_string())
    } else {
        return Err("Give a picture: a path under Assets/, a library picture's id, or the full path of a picture file on this computer.".to_string());
    };
    if data.len() as u64 > MAX_IMAGE {
        return Err("That picture is too big (over 64 MB).".to_string());
    }
    let ext = match sniff_image(&data, &from) {
        Some("webp") => return Err("Unity cannot import WebP pictures: save it as PNG first.".to_string()),
        Some(ext) => ext,
        None => return Err(format!("{from} is not a picture Unity imports ({PICTURES}).")),
    };
    let base = safe_name(name.unwrap_or(""), &safe_name(&from, "Picture"));
    let mut rel = None;
    for i in 1..1000 {
        let again = if i == 1 { String::new() } else { format!("-{i}") };
        let candidate = format!("{folder}/{base}{again}.{ext}");
        if !project_path(project, &candidate, &["Assets"])?.0.exists() {
            rel = Some(candidate);
            break;
        }
    }
    let rel = rel.ok_or_else(|| format!("Too many pictures named {base} in {folder}."))?;
    let (abs, _) = project_path(project, &rel, &["Assets"])?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    (d.changed)(&abs);
    fs::write(&abs, data).map_err(|e| e.to_string())?;
    Ok((rel, true))
}

const FILTERS: [(&str, &str); 3] = [("point", "Point"), ("bilinear", "Bilinear"), ("trilinear", "Trilinear")];
const COMPRESSIONS: [(&str, &str); 4] = [("none", "Uncompressed"), ("low", "CompressedLQ"), ("normal", "Compressed"), ("high", "CompressedHQ")];

/// The C# that imports a picture as a sprite with the call's settings.
pub fn import_sprite_cs(rel: &str, input: &Value) -> String {
    let pick = |all: &[(&'static str, &'static str)], key: &str, default: usize| all.iter().copied().find(|x| input.get(key).and_then(Value::as_str) == Some(x.0)).unwrap_or(all[default]);
    let (filter, filter_mode) = pick(&FILTERS, "filter", 1);
    let (compression, compression_mode) = pick(&COMPRESSIONS, "compression", 2);
    let ppu = js(clamp_int(input.get("pixels_per_unit"), 1.0, 10_000.0, 100.0));
    let folders = fill(KNOW_FOLDERS, &[("var", "path")]);
    fill(SPRITE, &[("path", &cs_string(rel)), ("folders", &folders), ("ppu", &ppu), ("filter_mode", filter_mode), ("compression_mode", compression_mode), ("filter", filter), ("compression", compression)])
}

fn import_sprite(d: &mut Deps<'_>, input: &Value) -> Result<String, String> {
    d.project.ok_or(NO_PROJECT)?;
    let name = input.get("name").filter(|v| truthy(Some(v))).map(|v| string(Some(v)));
    let (rel, copied) = bring_image(d, &text(input.get("file")), GENERATED, name.as_deref())?;
    let head = if copied { format!("Copied the picture to {rel}.") } else { String::new() };
    let said = (d.eval)(&import_sprite_cs(&rel, input));
    let line = if head.is_empty() { "" } else { "\n" };
    let failed = said.starts_with("Unity did not run it") || said.starts_with("C# failed");
    let body = if failed { format!("{said}\nThe file is in the project; run unity_import_sprite again on {rel} once the Editor is ready (unity_status).") } else { said };
    Ok(format!("{head}{line}{body}"))
}

const PBR_MAPS: [&str; 6] = ["albedo", "normal", "metallic", "roughness", "smoothness", "ao"];

fn apply_list(input: &Value) -> Option<Vec<String>> {
    match input.get("apply_to") {
        None => Some(Vec::new()),
        Some(Value::Arr(v)) => Some(v.iter().map(|x| string(Some(x))).collect()),
        Some(_) => None,
    }
}

/// The reason a material call is asked first.
pub fn pbr_ask_reason(input: &Value) -> Option<String> {
    let list = apply_list(input).unwrap_or_default();
    if list.iter().any(|x| x == "selection") {
        return Some("Changes the selected objects in the Unity scene.".to_string());
    }
    scene_ask_reason(list.iter().collect::<HashSet<_>>().len(), 0)
}

fn pbr(d: &mut Deps<'_>, input: &Value) -> Result<String, String> {
    d.project.ok_or(NO_PROJECT)?;
    let name = safe_name(&text(input.get("name")), "Material");
    let empty = Value::Obj(Vec::new());
    let given = input.get("maps").filter(|m| matches!(m, Value::Obj(_) | Value::Arr(_))).unwrap_or(&empty);
    let unknown: Vec<&str> = kesher_core::engines::js::entries(given).into_iter().map(|e| e.0).filter(|k| !PBR_MAPS.contains(k)).collect();
    if !unknown.is_empty() {
        return Ok(format!("Unknown map {}: use {}.", unknown.join(", "), PBR_MAPS.join(", ")));
    }
    if truthy(given.get("roughness")) && truthy(given.get("smoothness")) {
        return Ok("Give roughness OR smoothness, not both.".to_string());
    }
    let list = apply_list(input).map(|l| l.iter().map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect::<Vec<_>>());
    let Some(list) = list.filter(|l| l.len() <= 50 && l.iter().all(|k| length(k) <= 300)) else {
        return Ok("apply_to is a list of up to 50 objects (#id or path), or 'selection'.".to_string());
    };
    let folder = format!("{GENERATED}/{name}");
    let mut maps = Vec::new();
    let mut copied: Vec<String> = Vec::new();
    for k in PBR_MAPS {
        if !truthy(given.get(k)) {
            continue;
        }
        match bring_image(d, &string(given.get(k)), &folder, Some(&format!("{name}_{k}"))) {
            Ok((rel, was_copied)) => {
                if was_copied {
                    copied.push(rel.clone());
                }
                maps.push((k, rel));
            }
            Err(why) => {
                let already = if copied.is_empty() { String::new() } else { format!(" (already copied: {})", copied.join(", ")) };
                return Ok(format!("{k}: {why}{already}"));
            }
        }
    }
    if maps.is_empty() {
        return Ok(format!("Give at least one map: {}.", PBR_MAPS.join(", ")));
    }
    let map = PBR_MAPS.map(|k| cs_string(maps.iter().find(|m| m.0 == k).map_or("", |m| m.1.as_str())));
    let folders = fill(KNOW_FOLDERS, &[("var", "folder")]);
    let apply = list.iter().filter(|k| *k != "selection").map(|k| cs_string(k)).collect::<Vec<_>>().join(", ");
    let selection = if list.iter().any(|k| k == "selection") { "foreach (var g in UnityEditor.Selection.gameObjects) if (g.scene.IsValid() && !targets.Contains(g)) targets.Add(g);" } else { "" };
    let mut values = vec![("prelude", PRELUDE), ("folders", folders.as_str()), ("apply", apply.as_str()), ("selection", selection)];
    let (name, folder) = (cs_string(&name), cs_string(&folder));
    values.extend([("name", name.as_str()), ("folder", folder.as_str())]);
    values.extend(PBR_MAPS.iter().copied().zip(map.iter().map(String::as_str)));
    let said = (d.eval)(&fill(PBR, &values));
    let head = if copied.is_empty() { String::new() } else { format!("Copied {}.\n", copied.join(", ")) };
    Ok(format!("{head}{said}"))
}

/// Runs one of the tools; the answer is what the model reads.
pub fn run(d: &mut Deps<'_>, tool: &str, input: &Value) -> String {
    let answer = match tool {
        "unity_asset_write" => asset_write(d, input),
        "unity_probuilder" => probuilder(d, input),
        "unity_inspect_object" => inspect(d, input),
        "unity_modify_scene" => d.project.ok_or_else(|| NO_PROJECT.to_string()).and_then(|_| {
            let changes = parse_changes(input.get("changes"))?;
            Ok((d.eval)(&modify_cs(&changes)))
        }),
        "unity_import_sprite" => import_sprite(d, input),
        "unity_create_pbr_material" => pbr(d, input),
        _ => Err(format!("unknown tool {tool}")),
    };
    answer.unwrap_or_else(|why| why)
}
