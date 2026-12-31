//! Blockout and particle-effect planning shared by the engine tools: the TypeScript `engine-build-tools.ts`
//! ported to match its golden fixture byte for byte (numbers as JavaScript writes them, key order kept).

use kesher_base::js;
use kesher_base::json::Value;

use crate::js_coerce::number as js_number;

/// Shapes a block-out item can be.
pub const BLOCK_SHAPES: [&str; 7] = ["floor", "wall", "cube", "ramp", "cylinder", "sphere", "prefab"];
/// Light types of the lighting pass.
pub const LIGHT_TYPES: [&str; 3] = ["directional", "point", "spot"];
/// About the most live particles one effect should keep on a phone.
pub const PHONE_PARTICLES: u32 = 500;

const MAX_ITEMS: usize = 200;
const MAX_LIGHTS: usize = 20;
const WALL_THICKNESS: f64 = 0.2;
const FLOOR_THICKNESS: f64 = 0.2;
const SHAPES: [&str; 4] = ["cone", "sphere", "box", "edge"];

/// `num(v, dflt, min, max)`: `Number(v)` clamped, or `dflt` when it is not finite.
fn num(v: Option<&Value>, dflt: f64, min: f64, max: f64) -> f64 {
    let n = v.map_or(f64::NAN, js_number);
    if n.is_finite() { n.clamp(min, max) } else { dflt }
}

/// `Math.round(n * 1000) / 1000 || 0`, with JavaScript's round (half toward +infinity).
fn r3(n: f64) -> f64 {
    let rounded = (n * 1000.0 + 0.5).floor() / 1000.0;
    if rounded == 0.0 { 0.0 } else { rounded }
}

/// A two-number field, or the default when it is not a pair.
fn pair(v: Option<&Value>, dflt: [f64; 2], min: f64, max: f64) -> [f64; 2] {
    match v {
        Some(Value::Arr(items)) if items.len() == 2 => [
            num(Some(&items[0]), dflt[0], min, max),
            num(Some(&items[1]), dflt[1], min, max),
        ],
        _ => dflt,
    }
}

fn is_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

/// Asset paths: Unity `Assets/…`, Unreal `/Game/…` or `/Engine/…`; never a `..` segment.
fn asset_path_ok(path: &str) -> bool {
    let rest = if let Some(rest) = path.strip_prefix("Assets/") {
        rest
    } else if let Some(rest) = path.strip_prefix("/Game/") {
        rest
    } else if let Some(rest) = path.strip_prefix("/Engine/") {
        rest
    } else {
        return false;
    };
    let len = rest.chars().count();
    if !(1..=300).contains(&len) {
        return false;
    }
    rest.split('/').all(|segment| segment != "..")
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '/' | ' ' | '.' | '-'))
}

/// A level path: `/Game/…`, never a `..` segment.
fn level_path_ok(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/Game/") else { return false };
    let len = rest.chars().count();
    (1..=300).contains(&len)
        && rest.split('/').all(|segment| segment != "..")
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '/' | ' ' | '.' | '-'))
}

/// A name: trimmed, unsafe characters to `_`, at most 80 characters; the default when empty.
fn name_of(v: Option<&Value>, dflt: &str) -> String {
    let Some(Value::Str(s)) = v else { return dflt.to_string() };
    let trimmed = js::trim(s);
    if trimmed.is_empty() {
        return dflt.to_string();
    }
    let cleaned: String = trimmed
        .chars()
        .map(|c| {
            if c.is_alphabetic() || c.is_numeric() || matches!(c, ' ' | '_' | '(' | ')' | '.' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    cleaned.chars().take(80).collect()
}

fn get<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    value.get(key)
}

fn arr(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn num_value(n: f64) -> Value {
    Value::number(n)
}

fn vec3(values: [f64; 3]) -> Value {
    Value::Arr(values.iter().map(|&n| num_value(n)).collect())
}

/// `fmt(v)`: `[a, b, c]` with JavaScript number text.
fn fmt(values: &[f64]) -> String {
    format!("[{}]", values.iter().map(|&n| num_value(n).write()).collect::<Vec<_>>().join(", "))
}

/// Set a member, keeping its place when it is already there.
fn set_member(obj: &mut Vec<(String, Value)>, key: &str, value: Value) {
    if let Some(member) = obj.iter_mut().find(|(k, _)| k == key) {
        member.1 = value;
    } else {
        obj.push((key.to_string(), value));
    }
}

fn object(members: Vec<(String, Value)>) -> Value {
    Value::Obj(members)
}

fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

/// Checks a block-out plan and turns its grid cells into placed objects (the TypeScript `parseBlockout`).
pub fn parse_blockout(input: &Value, engine: &str) -> Value {
    let cell = num(get(input, "cell"), 2.0, 0.25, 50.0);
    let items = arr(get(input, "items"));
    let lights_in = arr(get(input, "lights"));
    if items.is_empty() && lights_in.is_empty() && get(input, "navmesh") != Some(&Value::Bool(true)) {
        return text("Give items to place (and lights, or navmesh true).");
    }
    if items.len() > MAX_ITEMS {
        return text(format!("At most {MAX_ITEMS} items in one call: split the level into parts."));
    }
    if lights_in.len() > MAX_LIGHTS {
        return text(format!("At most {MAX_LIGHTS} lights in one call."));
    }
    let mut blocks: Vec<Value> = Vec::new();
    for (i, raw) in items.iter().enumerate() {
        let shape = BLOCK_SHAPES.iter().copied().find(|s| get(raw, "shape").and_then(Value::as_str) == Some(*s));
        let Some(shape) = shape else {
            return text(format!("Item {}: shape is one of {}.", i + 1, BLOCK_SHAPES.join(", ")));
        };
        let [cx, cz] = pair(get(raw, "cell"), [0.0, 0.0], -500.0, 500.0);
        let [w, d] = pair(get(raw, "span"), [1.0, 1.0], 1.0, 200.0);
        let base = num(get(raw, "elevation"), 0.0, -100.0, 500.0);
        let yaw = num(get(raw, "yaw"), 0.0, -360.0, 360.0);
        let name = name_of(get(raw, "name"), &format!("{shape}_{}", i + 1));
        let x = (cx + w / 2.0) * cell;
        let z = (cz + d / 2.0) * cell;
        let mut asset: Option<String> = None;
        if shape == "prefab" {
            let candidate = get(raw, "asset").and_then(Value::as_str).unwrap_or("").trim().to_string();
            if !asset_path_ok(&candidate) || (engine == "unity") != candidate.starts_with("Assets/") {
                return text(format!(
                    "Item {}: asset is {}.",
                    i + 1,
                    if engine == "unity" { "an Assets/….prefab path" } else { "a /Game/… Blueprint or static mesh path" }
                ));
            }
            asset = Some(candidate);
        }
        let h = num(
            get(raw, "height"),
            if shape == "wall" {
                3.0
            } else if shape == "floor" {
                FLOOR_THICKNESS
            } else if shape == "ramp" {
                1.0
            } else {
                cell
            },
            0.05,
            200.0,
        );
        let size: [f64; 3];
        let mut y = base + h / 2.0;
        let mut pitch = 0.0;
        match shape {
            "floor" => {
                size = [w * cell, h, d * cell];
                y = base - h / 2.0;
            }
            "wall" => {
                size = if d > w { [WALL_THICKNESS, h, d * cell] } else { [w * cell, h, WALL_THICKNESS] };
            }
            "ramp" => {
                let run = d * cell;
                pitch = (h.atan2(run) * 180.0) / std::f64::consts::PI;
                size = [w * cell, FLOOR_THICKNESS, run.hypot(h)];
            }
            "prefab" => {
                size = [1.0, 1.0, 1.0];
                y = base;
            }
            _ => {
                size = [w * cell, h, d * cell];
            }
        }
        let mut members: Vec<(String, Value)> = vec![
            ("name".into(), text(name)),
            ("shape".into(), text(shape)),
        ];
        if let Some(asset) = asset {
            members.push(("asset".into(), text(asset)));
        }
        members.push(("center".into(), vec3([r3(x), r3(y), r3(z)])));
        members.push(("size".into(), vec3([r3(size[0]), r3(size[1]), r3(size[2])])));
        members.push(("pitch".into(), num_value(r3(pitch))));
        members.push(("yaw".into(), num_value(r3(yaw))));
        blocks.push(object(members));
    }
    let mut lights: Vec<Value> = Vec::new();
    for (i, raw) in lights_in.iter().enumerate() {
        let light_type = LIGHT_TYPES.iter().copied().find(|t| get(raw, "type").and_then(Value::as_str) == Some(*t));
        let Some(light_type) = light_type else {
            return text(format!("Light {}: type is one of {}.", i + 1, LIGHT_TYPES.join(", ")));
        };
        let [cx, cz] = pair(get(raw, "cell"), [0.0, 0.0], -500.0, 500.0);
        let color = match get(raw, "color").and_then(Value::as_str) {
            Some(color) if is_color(color) => color.to_lowercase(),
            _ => "#ffffff".to_string(),
        };
        let default_name = if light_type == "directional" {
            "Sun".to_string()
        } else {
            format!("{light_type}_light_{}", i + 1)
        };
        let name = name_of(get(raw, "name"), &default_name);
        let center = [
            r3((cx + 0.5) * cell),
            r3(num(get(raw, "height"), if light_type == "directional" { 10.0 } else { 3.0 }, 0.0, 500.0)),
            r3((cz + 0.5) * cell),
        ];
        lights.push(object(vec![
            ("name".into(), text(name)),
            ("type".into(), text(light_type)),
            ("center".into(), vec3(center)),
            ("pitch".into(), num_value(r3(num(get(raw, "pitch"), if light_type == "point" { 0.0 } else { 50.0 }, -90.0, 90.0)))),
            ("yaw".into(), num_value(r3(num(get(raw, "yaw"), 30.0, -360.0, 360.0)))),
            ("intensity".into(), num_value(r3(num(get(raw, "intensity"), if light_type == "directional" { 1.0 } else { 2.0 }, 0.0, 100_000.0)))),
            ("color".into(), text(color)),
        ]));
    }
    let mut members: Vec<(String, Value)> = vec![
        ("cell".into(), num_value(cell)),
        ("parent".into(), text(name_of(get(input, "parent"), "Blockout"))),
        ("blocks".into(), Value::Arr(blocks)),
        ("lights".into(), Value::Arr(lights)),
    ];
    if engine == "unreal" {
        let level = get(input, "level")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .split('.')
            .next()
            .unwrap_or("")
            .to_string();
        if !level_path_ok(&level) {
            return text("level is the level's path, e.g. /Game/Maps/Arena (unreal_inspect_level lists them).");
        }
        members.push(("level".into(), text(level)));
    }
    if get(input, "navmesh") == Some(&Value::Bool(true)) {
        let blocks = match members.iter().find(|(k, _)| k == "blocks") {
            Some((_, Value::Arr(blocks))) => blocks.clone(),
            _ => Vec::new(),
        };
        if blocks.is_empty() {
            return text("navmesh needs placed items to size it (or give items in the same call).");
        }
        let mut lo = [0.0; 3];
        let mut hi = [0.0; 3];
        for k in 0..3 {
            let mut min = f64::INFINITY;
            let mut max = f64::NEG_INFINITY;
            for block in &blocks {
                let center = match get(block, "center") {
                    Some(Value::Arr(items)) => items[k].as_f64().unwrap_or(0.0),
                    _ => 0.0,
                };
                let size = match get(block, "size") {
                    Some(Value::Arr(items)) => items[k].as_f64().unwrap_or(0.0),
                    _ => 0.0,
                };
                min = min.min(center - size / 2.0);
                max = max.max(center + size / 2.0);
            }
            lo[k] = min - if k == 1 { 1.0 } else { 2.0 };
            hi[k] = max + if k == 1 { 3.0 } else { 2.0 };
        }
        members.push((
            "navmesh".into(),
            object(vec![
                ("min".into(), vec3([r3(lo[0]), r3(lo[1]), r3(lo[2])])),
                ("max".into(), vec3([r3(hi[0]), r3(hi[1]), r3(hi[2])])),
            ]),
        ));
    }
    object(members)
}

fn block_center(block: &Value) -> [f64; 3] {
    let mut out = [0.0; 3];
    if let Some(Value::Arr(items)) = get(block, "center") {
        for (k, slot) in out.iter_mut().enumerate() {
            *slot = items.get(k).and_then(Value::as_f64).unwrap_or(0.0);
        }
    }
    out
}

fn block_size(block: &Value) -> [f64; 3] {
    let mut out = [0.0; 3];
    if let Some(Value::Arr(items)) = get(block, "size") {
        for (k, slot) in out.iter_mut().enumerate() {
            *slot = items.get(k).and_then(Value::as_f64).unwrap_or(0.0);
        }
    }
    out
}

fn block_number(block: &Value, key: &str) -> f64 {
    get(block, key).and_then(Value::as_f64).unwrap_or(0.0)
}

/// What a block-out adds, for the approval card (the TypeScript `blockoutDiff`).
pub fn blockout_diff(engine: &str, plan: &Value, undo: &str) -> Value {
    let parent = get(plan, "parent").and_then(Value::as_str).unwrap_or("").to_string();
    let mut objects: Vec<Value> = Vec::new();
    for block in arr(get(plan, "blocks")) {
        let name = get(block, "name").and_then(Value::as_str).unwrap_or("");
        let shape = get(block, "shape").and_then(Value::as_str).unwrap_or("");
        let asset = get(block, "asset").and_then(Value::as_str);
        let mut prop_objects: Vec<Value> = Vec::new();
        prop_objects.push(object(vec![("name".into(), text("position (m)")), ("to".into(), text(fmt(&block_center(block))))]));
        if asset.is_none() {
            prop_objects.push(object(vec![("name".into(), text("size (m)")), ("to".into(), text(fmt(&block_size(block))))]));
        }
        if block_number(block, "yaw") != 0.0 || block_number(block, "pitch") != 0.0 {
            prop_objects.push(object(vec![
                ("name".into(), text("rotation")),
                (
                    "to".into(),
                    text(format!(
                        "pitch {}°, yaw {}°",
                        num_value(block_number(block, "pitch")).write(),
                        num_value(block_number(block, "yaw")).write()
                    )),
                ),
            ]));
        }
        objects.push(object(vec![
            ("kind".into(), text("added")),
            ("name".into(), text(format!("{parent}/{name}"))),
            (
                "type".into(),
                text(asset.map_or_else(|| shape.to_string(), |asset| asset.rsplit('/').next().unwrap_or(asset).to_string())),
            ),
            ("props".into(), Value::Arr(prop_objects)),
        ]));
    }
    for light in arr(get(plan, "lights")) {
        let name = get(light, "name").and_then(Value::as_str).unwrap_or("");
        let light_type = get(light, "type").and_then(Value::as_str).unwrap_or("");
        let color = get(light, "color").and_then(Value::as_str).unwrap_or("");
        objects.push(object(vec![
            ("kind".into(), text("added")),
            ("name".into(), text(format!("{parent}/{name}"))),
            ("type".into(), text(format!("{light_type} light"))),
            (
                "props".into(),
                Value::Arr(vec![
                    object(vec![("name".into(), text("position (m)")), ("to".into(), text(fmt(&block_center(light))))]),
                    object(vec![("name".into(), text("intensity")), ("to".into(), text(num_value(block_number(light, "intensity")).write()))]),
                    object(vec![("name".into(), text("color")), ("to".into(), text(color))]),
                ]),
            ),
        ]));
    }
    if let Some(navmesh) = get(plan, "navmesh") {
        let min = match get(navmesh, "min") {
            Some(Value::Arr(items)) => items.iter().map(|v| v.as_f64().unwrap_or(0.0)).collect::<Vec<_>>(),
            _ => Vec::new(),
        };
        let max = match get(navmesh, "max") {
            Some(Value::Arr(items)) => items.iter().map(|v| v.as_f64().unwrap_or(0.0)).collect::<Vec<_>>(),
            _ => Vec::new(),
        };
        objects.push(object(vec![
            ("kind".into(), text("added")),
            ("name".into(), text(format!("{parent}/NavMesh"))),
            ("type".into(), text(if engine == "unreal" { "NavMeshBoundsVolume" } else { "NavMeshSurface" })),
            (
                "props".into(),
                Value::Arr(vec![object(vec![
                    ("name".into(), text("bounds (m)")),
                    ("to".into(), text(format!("{} → {}", fmt(&min), fmt(&max)))),
                ])]),
            ),
        ]));
    }
    let mut members: Vec<(String, Value)> = vec![("engine".into(), text(engine))];
    if let Some(level) = get(plan, "level").and_then(Value::as_str) {
        members.push(("scene".into(), text(level)));
    }
    members.push(("objects".into(), Value::Arr(objects)));
    members.push(("undo".into(), text(undo)));
    members.push(("readBefore".into(), Value::Bool(false)));
    object(members)
}

/// A C# string literal for any text (quotes and backslashes escaped, control characters dropped).
fn cs_string(text: &str) -> String {
    let clean: String = text.chars().filter(|c| (*c as u32) >= 32).collect();
    format!("\"{}\"", clean.replace('\\', "\\\\").replace('"', "\\\""))
}

/// `${r3(n)}f` for a C# float literal.
fn f(n: f64) -> String {
    format!("{}f", num_value(r3(n)).write())
}

fn v3(values: &[f64; 3]) -> String {
    format!(
        "new UnityEngine.Vector3({}, {}, {})",
        f(values[0]),
        f(values[1]),
        f(values[2])
    )
}

fn rgb(hex: &str) -> [f64; 3] {
    [1usize, 3, 5].map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0) as f64 / 255.0)
}

/// Unity primitive and scale for a shape (Unity's cylinder is 2 m high).
fn unity_shape(shape: &str, size: &[f64; 3]) -> (&'static str, [f64; 3]) {
    match shape {
        "cylinder" => ("Cylinder", [size[0], size[1] / 2.0, size[2]]),
        "sphere" => ("Sphere", *size),
        _ => ("Cube", *size),
    }
}

/// C# that places a block-out in the open Unity scene as one Undo group (the TypeScript `unityBlockoutCs`).
pub fn unity_blockout_cs(plan: &Value) -> String {
    let parent = get(plan, "parent").and_then(Value::as_str).unwrap_or("");
    let mut blocks: Vec<String> = Vec::new();
    for block in arr(get(plan, "blocks")) {
        let name = get(block, "name").and_then(Value::as_str).unwrap_or("");
        let shape = get(block, "shape").and_then(Value::as_str).unwrap_or("");
        let size = block_size(block);
        let (prim, scale) = unity_shape(shape, &size);
        let make = match get(block, "asset").and_then(Value::as_str) {
            Some(asset) => format!(
                "{{ var src = UnityEditor.AssetDatabase.LoadAssetAtPath<UnityEngine.GameObject>({});\n  if (src == null) {{ missing.Add({}); continue_ = true; }} else go = (UnityEngine.GameObject)UnityEditor.PrefabUtility.InstantiatePrefab(src); }}",
                cs_string(asset),
                cs_string(asset)
            ),
            None => format!("go = UnityEngine.GameObject.CreatePrimitive(UnityEngine.PrimitiveType.{prim});"),
        };
        let scale_line = match get(block, "asset") {
            Some(_) => String::new(),
            None => format!("go.transform.localScale = {}; go.isStatic = true;", v3(&scale)),
        };
        blocks.push(format!(
            "{{ UnityEngine.GameObject go = null; var continue_ = false;\n  {make}\n  if (!continue_) {{ go.name = {}; UnityEditor.Undo.RegisterCreatedObjectUndo(go, \"KesherAI: block-out\");\n  go.transform.SetParent(root.transform, false);\n  go.transform.localPosition = {}; go.transform.localRotation = UnityEngine.Quaternion.Euler({}, {}, 0f);\n  {scale_line} placed++; }} }}",
            cs_string(name),
            v3(&block_center(block)),
            f(-block_number(block, "pitch")),
            f(block_number(block, "yaw")),
        ));
    }
    let mut lights: Vec<String> = Vec::new();
    for light in arr(get(plan, "lights")) {
        let name = get(light, "name").and_then(Value::as_str).unwrap_or("");
        let light_type = get(light, "type").and_then(Value::as_str).unwrap_or("");
        let color = get(light, "color").and_then(Value::as_str).unwrap_or("#ffffff");
        let [r, g, b] = rgb(color);
        let prim = match light_type {
            "directional" => "Directional",
            "spot" => "Spot",
            _ => "Point",
        };
        lights.push(format!(
            "{{ var go = new UnityEngine.GameObject({}); UnityEditor.Undo.RegisterCreatedObjectUndo(go, \"KesherAI: light\");\n  go.transform.SetParent(root.transform, false); go.transform.localPosition = {};\n  go.transform.localRotation = UnityEngine.Quaternion.Euler({}, {}, 0f);\n  var li = go.AddComponent<UnityEngine.Light>(); li.type = UnityEngine.LightType.{prim};\n  li.intensity = {}; li.color = new UnityEngine.Color({}, {}, {}); li.shadows = UnityEngine.LightShadows.Soft; lit++; }}",
            cs_string(name),
            v3(&block_center(light)),
            f(block_number(light, "pitch")),
            f(block_number(light, "yaw")),
            f(block_number(light, "intensity")),
            f(r),
            f(g),
            f(b),
        ));
    }
    let nav = if get(plan, "navmesh").is_some() {
        "var navType = System.Type.GetType(\"Unity.AI.Navigation.NavMeshSurface, Unity.AI.Navigation\");\nif (navType == null) nav = \"no navmesh: install the AI Navigation package (com.unity.ai.navigation), then run again with navmesh true\";\nelse { var surf = root.GetComponent(navType) ?? UnityEditor.Undo.AddComponent(root, navType);\n  navType.GetMethod(\"BuildNavMesh\")?.Invoke(surf, null); nav = \"NavMeshSurface on \" + root.name + \" built\"; }"
    } else {
        ""
    };
    format!(
        "UnityEditor.Undo.IncrementCurrentGroup(); var group = UnityEditor.Undo.GetCurrentGroup(); UnityEditor.Undo.SetCurrentGroupName(\"KesherAI: block-out\");\nvar root = UnityEngine.GameObject.Find({});\nif (root == null) {{ root = new UnityEngine.GameObject({}); UnityEditor.Undo.RegisterCreatedObjectUndo(root, \"KesherAI: block-out\"); }}\nvar placed = 0; var lit = 0; var nav = \"\"; var missing = new System.Collections.Generic.List<string>();\n{}\n{}\n{}\nUnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(root.scene);\nUnityEditor.Undo.CollapseUndoOperations(group);\nUnityEditor.Selection.activeGameObject = root;\nreturn \"Placed \" + placed + \" objects and \" + lit + \" lights under \" + root.name + (nav != \"\" ? \"; \" + nav : \"\") + (missing.Count > 0 ? \"; prefabs not found: \" + string.Join(\", \", missing) : \"\") + \" (one Undo step in Unity; not saved yet: unity_scene save).\";",
        cs_string(parent),
        cs_string(parent),
        blocks.join("\n"),
        lights.join("\n"),
        nav,
    )
}

/// Grid meters (x right, y up, z forward) to Unreal cm (X forward = z, Y right = x, Z up = y).
fn ue(p: &[f64; 3]) -> [f64; 3] {
    [r3(p[2] * 100.0), r3(p[0] * 100.0), r3(p[1] * 100.0)]
}

/// A block-out as the bridge's `level_spawn` actors (the TypeScript `unrealSpawnActors`).
pub fn unreal_spawn_actors(plan: &Value) -> Value {
    let folder = get(plan, "parent").and_then(Value::as_str).unwrap_or("").to_string();
    let mut out: Vec<Value> = Vec::new();
    for block in arr(get(plan, "blocks")) {
        let name = get(block, "name").and_then(Value::as_str).unwrap_or("");
        let shape = get(block, "shape").and_then(Value::as_str).unwrap_or("");
        let size = block_size(block);
        let mut members: Vec<(String, Value)> = vec![("op".into(), text("spawn")), ("name".into(), text(name))];
        match get(block, "asset").and_then(Value::as_str) {
            Some(asset) => members.push(("asset".into(), text(asset))),
            None => {
                let mesh = match shape {
                    "cylinder" => "/Engine/BasicShapes/Cylinder.Cylinder",
                    "sphere" => "/Engine/BasicShapes/Sphere.Sphere",
                    _ => "/Engine/BasicShapes/Cube.Cube",
                };
                members.push(("mesh".into(), text(mesh)));
            }
        }
        members.push(("folder".into(), text(folder.clone())));
        members.push(("location".into(), vec3(ue(&block_center(block)))));
        members.push((
            "rotation".into(),
            vec3([block_number(block, "pitch"), block_number(block, "yaw"), 0.0]),
        ));
        members.push((
            "scale".into(),
            if get(block, "asset").is_some() {
                vec3([1.0, 1.0, 1.0])
            } else {
                vec3([size[2], size[0], size[1]])
            },
        ));
        out.push(object(members));
    }
    for light in arr(get(plan, "lights")) {
        let name = get(light, "name").and_then(Value::as_str).unwrap_or("");
        let light_type = get(light, "type").and_then(Value::as_str).unwrap_or("");
        let class = match light_type {
            "directional" => "/Script/Engine.DirectionalLight",
            "spot" => "/Script/Engine.SpotLight",
            _ => "/Script/Engine.PointLight",
        };
        out.push(object(vec![
            ("op".into(), text("spawn")),
            ("name".into(), text(name)),
            ("class".into(), text(class)),
            ("folder".into(), text(folder.clone())),
            ("location".into(), vec3(ue(&block_center(light)))),
            ("rotation".into(), vec3([-block_number(light, "pitch"), block_number(light, "yaw"), 0.0])),
            ("scale".into(), vec3([1.0, 1.0, 1.0])),
            ("intensity".into(), num_value(block_number(light, "intensity"))),
            ("color".into(), text(get(light, "color").and_then(Value::as_str).unwrap_or(""))),
        ]));
    }
    if let Some(navmesh) = get(plan, "navmesh") {
        let min = match get(navmesh, "min") {
            Some(Value::Arr(items)) => items.iter().map(|v| v.as_f64().unwrap_or(0.0)).collect::<Vec<_>>(),
            _ => Vec::new(),
        };
        let max = match get(navmesh, "max") {
            Some(Value::Arr(items)) => items.iter().map(|v| v.as_f64().unwrap_or(0.0)).collect::<Vec<_>>(),
            _ => Vec::new(),
        };
        let mid: [f64; 3] = std::array::from_fn(|k| (min[k] + max[k]) / 2.0);
        let size: [f64; 3] = std::array::from_fn(|k| max[k] - min[k]);
        out.push(object(vec![
            ("op".into(), text("spawn")),
            ("name".into(), text("NavMeshBounds")),
            ("class".into(), text("/Script/NavigationSystem.NavMeshBoundsVolume")),
            ("folder".into(), text(folder)),
            ("location".into(), vec3(ue(&mid))),
            ("rotation".into(), vec3([0.0, 0.0, 0.0])),
            ("scale".into(), vec3([r3(size[2] / 2.0), r3(size[0] / 2.0), r3(size[1] / 2.0)])),
        ]));
    }
    Value::Arr(out)
}

/// The effect presets, in the TypeScript `VFX_PRESETS` order.
pub fn vfx_presets() -> Value {
    let preset = |members: Vec<(&str, Value)>| object(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
    let num = |n: f64| num_value(n);
    let members: Vec<(&str, Value)> = vec![
        ("fire", preset(vec![
            ("rate", num(60.0)), ("lifetime", num(1.2)), ("speed", num(1.5)), ("size", num(0.5)),
            ("color", text("#ffb030")), ("colorEnd", text("#ff3000")), ("gravity", num(-0.2)),
            ("looping", Value::Bool(true)), ("duration", num(5.0)), ("max", num(300.0)), ("shape", text("cone")),
        ])),
        ("smoke", preset(vec![
            ("rate", num(20.0)), ("lifetime", num(4.0)), ("speed", num(0.6)), ("size", num(1.2)),
            ("color", text("#808080")), ("colorEnd", text("#303030")), ("gravity", num(-0.05)),
            ("looping", Value::Bool(true)), ("duration", num(5.0)), ("max", num(200.0)), ("shape", text("cone")),
        ])),
        ("sparks", preset(vec![
            ("rate", num(40.0)), ("lifetime", num(0.6)), ("speed", num(6.0)), ("size", num(0.06)),
            ("color", text("#ffe080")), ("colorEnd", text("#ff6000")), ("gravity", num(1.0)),
            ("looping", Value::Bool(true)), ("duration", num(2.0)), ("max", num(200.0)), ("shape", text("cone")),
        ])),
        ("magic", preset(vec![
            ("rate", num(30.0)), ("lifetime", num(1.5)), ("speed", num(0.8)), ("size", num(0.15)),
            ("color", text("#80a0ff")), ("colorEnd", text("#d040ff")), ("gravity", num(-0.1)),
            ("looping", Value::Bool(true)), ("duration", num(5.0)), ("max", num(200.0)), ("shape", text("sphere")),
        ])),
        ("rain", preset(vec![
            ("rate", num(400.0)), ("lifetime", num(1.5)), ("speed", num(12.0)), ("size", num(0.04)),
            ("color", text("#a0c0e0")), ("colorEnd", text("#a0c0e0")), ("gravity", num(1.0)),
            ("looping", Value::Bool(true)), ("duration", num(5.0)), ("max", num(500.0)), ("shape", text("box")),
        ])),
        ("dust", preset(vec![
            ("rate", num(10.0)), ("lifetime", num(6.0)), ("speed", num(0.1)), ("size", num(0.08)),
            ("color", text("#d8c8a8")), ("colorEnd", text("#d8c8a8")), ("gravity", num(0.0)),
            ("looping", Value::Bool(true)), ("duration", num(10.0)), ("max", num(100.0)), ("shape", text("box")),
        ])),
        ("explosion", preset(vec![
            ("rate", num(0.0)), ("lifetime", num(0.8)), ("speed", num(8.0)), ("size", num(0.6)),
            ("color", text("#fff0a0")), ("colorEnd", text("#ff2000")), ("gravity", num(0.3)),
            ("looping", Value::Bool(false)), ("duration", num(1.0)), ("max", num(150.0)), ("shape", text("sphere")),
            ("burst", num(120.0)),
        ])),
        ("trail", preset(vec![
            ("rate", num(50.0)), ("lifetime", num(0.5)), ("speed", num(0.0)), ("size", num(0.2)),
            ("color", text("#ffffff")), ("colorEnd", text("#40a0ff")), ("gravity", num(0.0)),
            ("looping", Value::Bool(true)), ("duration", num(5.0)), ("max", num(100.0)), ("shape", text("edge")),
        ])),
    ];
    object(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn preset_members(preset: &str) -> Option<Vec<(String, Value)>> {
    match get(&vfx_presets(), preset) {
        Some(Value::Obj(members)) => Some(members.clone()),
        _ => None,
    }
}

/// Checks an effect request: a preset, then the numbers the input gives (the TypeScript `parseVfx`).
pub fn parse_vfx(input: &Value, only: bool) -> Value {
    let preset = ["fire", "smoke", "sparks", "magic", "rain", "dust", "explosion", "trail"]
        .iter()
        .copied()
        .find(|p| get(input, "preset").and_then(Value::as_str) == Some(*p));
    if !only && preset.is_none() {
        return text("preset is one of fire, smoke, sparks, magic, rain, dust, explosion, trail.");
    }
    let mut out: Vec<(String, Value)> = if only {
        Vec::new()
    } else {
        let mut members = preset_members(preset.unwrap()).unwrap_or_default();
        members.push(("preset".into(), text(preset.unwrap())));
        let name = name_of(get(input, "name"), &format!("FX_{}", preset.unwrap()));
        let name: String = name.chars().collect::<String>().split_whitespace().collect::<Vec<_>>().join("_");
        members.push(("name".into(), text(name)));
        members
    };
    for (key, lo, hi) in [
        ("rate", 0.0, 5000.0),
        ("lifetime", 0.05, 60.0),
        ("speed", 0.0, 200.0),
        ("size", 0.005, 50.0),
        ("gravity", -10.0, 10.0),
        ("duration", 0.1, 120.0),
        ("max", 1.0, 20_000.0),
        ("burst", 0.0, 5000.0),
    ] {
        if get(input, key).is_some() {
            set_member(&mut out, key, num_value(num(get(input, key), lo, lo, hi)));
        }
    }
    for (input_key, out_key) in [("color", "color"), ("color_end", "colorEnd")] {
        if get(input, input_key).is_none() {
            continue;
        }
        let Some(color) = get(input, input_key).and_then(Value::as_str) else {
            return text(format!("{input_key} is a #rrggbb color."));
        };
        if !is_color(color) {
            return text(format!("{input_key} is a #rrggbb color."));
        }
        set_member(&mut out, out_key, text(color.to_lowercase()));
    }
    if let Some(Value::Bool(looping)) = get(input, "looping") {
        set_member(&mut out, "looping", Value::Bool(*looping));
    }
    if get(input, "shape").is_some() {
        let Some(shape) = get(input, "shape").and_then(Value::as_str).and_then(|s| SHAPES.iter().copied().find(|x| *x == s)) else {
            return text("shape is one of cone, sphere, box, edge.");
        };
        set_member(&mut out, "shape", text(shape));
    }
    if let Some(Value::Arr(position)) = get(input, "position") {
        let values: Vec<f64> = position.iter().map(js_number).collect();
        if values.len() != 3 || values.iter().any(|n| !n.is_finite()) {
            return text("position is [x, y, z] in meters.");
        }
        set_member(&mut out, "position", vec3([r3(values[0]), r3(values[1]), r3(values[2])]));
    }
    if let Some(attach) = get(input, "attach_to").and_then(Value::as_str) {
        let trimmed = js::trim(attach);
        if !trimmed.is_empty() {
            set_member(&mut out, "attachTo", text(trimmed.chars().take(300).collect::<String>()));
        }
    }
    if only && out.is_empty() {
        return text("Give the numbers to change (rate, lifetime, speed, size, color, …).");
    }
    object(out)
}
