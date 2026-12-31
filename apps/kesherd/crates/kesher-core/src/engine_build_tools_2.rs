//! Part 2 of the engine build tools (packages/core/src/engine-build-tools.ts): the effect budget note and diff,
//! the Unity Particle System C# (create and tune), texture import settings, the queued-effect path, the Niagara
//! templates, and the Unity and Unreal tool builders. The block-out and effect parsing lives in
//! `engine_build_tools` (R116); this module reuses it and ports only what is new here. Library only: nothing calls
//! it yet, and the disk, the editor and the bridge sit behind small traits, tested with fakes.

use kesher_base::json::Value;

use crate::engine_build_tools::{blockout_diff, parse_blockout, parse_vfx, unreal_spawn_actors};
use crate::js_coerce::{number as js_number, string as js_string};

/// About the most live particles one effect should keep on a phone.
pub const PHONE_PARTICLES: u32 = 500;

/// `num(v, dflt, min, max)`: `Number(v)` clamped, or `dflt` when it is not finite.
fn num(v: Option<&Value>, dflt: f64, min: f64, max: f64) -> f64 {
    let n = v.map_or(f64::NAN, js_number);
    if n.is_finite() { n.clamp(min, max) } else { dflt }
}

/// `Math.round(n * 1000) / 1000 || 0`, with JavaScript's round (half toward +infinity).
fn r3(n: f64) -> f64 {
    let rounded = (n * 1000.0 + 0.5).floor() / 1000.0;
    if rounded == 0.0 || rounded.is_nan() { 0.0 } else { rounded }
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
    (1..=300).contains(&len)
        && rest.split('/').all(|segment| segment != "..")
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '/' | ' ' | '.' | '-'))
}

/// `fmt(v)`: `[a, b, c]` with JavaScript number text.
fn fmt(values: &[f64]) -> String {
    format!("[{}]", values.iter().map(|&n| Value::number(n).write()).collect::<Vec<_>>().join(", "))
}

/// A C# string literal for any text (quotes and backslashes escaped, control characters dropped).
fn cs_string(text: &str) -> String {
    let clean: String = text.chars().filter(|c| (*c as u32) >= 32).collect();
    format!("\"{}\"", clean.replace('\\', "\\\\").replace('"', "\\\""))
}

/// `${r3(n)}f` for a C# float literal.
fn f(n: f64) -> String {
    format!("{}f", Value::number(r3(n)).write())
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
    // `parseInt(hex.slice(i, i + 2), 16)`: the leading hex digits, `NaN` when there are none.
    [1usize, 3, 5].map(|i| {
        let digits: Vec<u32> = hex.chars().skip(i).take(2).map_while(|c| c.to_digit(16)).collect();
        if digits.is_empty() {
            f64::NAN
        } else {
            f64::from(digits.iter().fold(0, |n, d| n * 16 + d)) / 255.0
        }
    })
}

/// `safeName` (unity-edit-tools.ts): drop a short extension, unsafe characters to `_`, at most 60 characters.
fn safe_name(text: &str, dflt: &str) -> String {
    let mut s = text.to_string();
    // Drop a trailing `.ext` of 2-4 letters or digits.
    if let Some(dot) = s.rfind('.') {
        let ext = &s[dot + 1..];
        if (2..=4).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric()) {
            s.truncate(dot);
        }
    }
    let cleaned: String = s
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, ' ' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        dflt.to_string()
    } else {
        trimmed.chars().take(60).collect()
    }
}

fn get<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    value.get(key)
}

fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

/// A warning when an effect would keep more live particles than a phone should draw.
pub fn vfx_budget_note(s: &Value) -> String {
    let rate = get(s, "rate").and_then(Value::as_f64).unwrap_or(0.0);
    let lifetime = get(s, "lifetime").and_then(Value::as_f64).unwrap_or(0.0);
    let max = get(s, "max").and_then(Value::as_f64).unwrap_or(0.0);
    let burst = get(s, "burst").and_then(Value::as_f64).unwrap_or(0.0);
    let mut live = rate * lifetime;
    if burst > live {
        live = burst;
    }
    let live = max.min(live);
    if live > PHONE_PARTICLES as f64 {
        format!(
            " About {} live particles: more than the ~{PHONE_PARTICLES} a phone should draw per effect.",
            (live + 0.5).floor() as i64
        )
    } else {
        String::new()
    }
}

/// What an effect adds or changes, for the approval card (the TypeScript `vfxDiff`).
pub fn vfx_diff(engine: &str, spec: &Value, target: Option<&str>, undo: &str) -> Value {
    let mut props: Vec<Value> = Vec::new();
    if let Value::Obj(members) = spec {
        for (k, v) in members {
            if k == "name" || k == "preset" {
                continue;
            }
            let to = match v {
                Value::Arr(items) => fmt(&items.iter().map(|item| item.as_f64().unwrap_or(0.0)).collect::<Vec<_>>()),
                _ => js_string(v),
            };
            props.push(Value::Obj(vec![("name".into(), text(k.clone())), ("to".into(), text(to))]));
        }
    }
    let name = match target {
        Some(t) => t.to_string(),
        None => {
            let attach = get(spec, "attachTo").and_then(Value::as_str).unwrap_or("");
            let name = get(spec, "name").and_then(Value::as_str).unwrap_or("effect");
            if attach.is_empty() {
                name.to_string()
            } else {
                format!("{attach}/{name}")
            }
        }
    };
    let mut object_members: Vec<(String, Value)> = vec![
        ("kind".into(), text(if target.is_some_and(|t| !t.is_empty()) { "changed" } else { "added" })),
        ("name".into(), text(name)),
        (
            "type".into(),
            text(if engine == "unreal" { "Niagara System" } else { "Particle System" }),
        ),
    ];
    if let Some(preset) = get(spec, "preset").and_then(Value::as_str) {
        object_members.push((
            "components".into(),
            Value::Obj(vec![("added".into(), Value::Arr(vec![text(preset)]))]),
        ));
    }
    object_members.push(("props".into(), Value::Arr(props)));
    Value::Obj(vec![
        ("engine".into(), text(engine)),
        ("objects".into(), Value::Arr(vec![Value::Obj(object_members)])),
        ("undo".into(), text(undo)),
        ("readBefore".into(), Value::Bool(false)),
    ])
}

/// C# that sets a Particle System from a spec (only the fields given), shared by create and tune.
fn particle_set_cs(s: &Value) -> String {
    let mut lines: Vec<String> = vec!["var main = ps.main;".to_string()];
    let num_field = |key: &str| get(s, key).and_then(Value::as_f64);
    if let Some(n) = num_field("duration") {
        lines.push(format!("main.duration = {};", f(n)));
    }
    if let Some(Value::Bool(looping)) = get(s, "looping") {
        lines.push(format!("main.loop = {looping};"));
    }
    if let Some(n) = num_field("lifetime") {
        lines.push(format!("main.startLifetime = {};", f(n)));
    }
    if let Some(n) = num_field("speed") {
        lines.push(format!("main.startSpeed = {};", f(n)));
    }
    if let Some(n) = num_field("size") {
        lines.push(format!("main.startSize = {};", f(n)));
    }
    if let Some(n) = num_field("gravity") {
        lines.push(format!("main.gravityModifier = {};", f(n)));
    }
    if let Some(n) = num_field("max") {
        lines.push(format!("main.maxParticles = {};", (n + 0.5).floor() as i64));
    }
    if let Some(color) = get(s, "color").and_then(Value::as_str) {
        lines.push(format!(
            "main.startColor = new UnityEngine.Color({});",
            rgb(color).iter().map(|&c| f(c)).collect::<Vec<_>>().join(", ")
        ));
    }
    if let Some(n) = num_field("rate") {
        lines.push(format!("{{ var em = ps.emission; em.rateOverTime = {}; }}", f(n)));
    }
    if let Some(n) = num_field("burst") {
        lines.push(format!(
            "{{ var em = ps.emission; em.SetBursts(new[] {{ new UnityEngine.ParticleSystem.Burst(0f, (short){}) }}); }}",
            (n + 0.5).floor() as i64
        ));
    }
    if let Some(shape) = get(s, "shape").and_then(Value::as_str) {
        let kind = match shape {
            "cone" => "Cone",
            "sphere" => "Sphere",
            "box" => "Box",
            _ => "SingleSidedEdge",
        };
        lines.push(format!(
            "{{ var sh = ps.shape; sh.shapeType = UnityEngine.ParticleSystemShapeType.{kind}; }}"
        ));
    }
    if get(s, "color").is_some() || get(s, "colorEnd").is_some() {
        let a = get(s, "color").and_then(Value::as_str).map(rgb).unwrap_or([1.0, 1.0, 1.0]);
        let b = get(s, "colorEnd").and_then(Value::as_str).map(rgb).unwrap_or(a);
        let a_text = a.iter().map(|&c| f(c)).collect::<Vec<_>>().join(", ");
        let b_text = b.iter().map(|&c| f(c)).collect::<Vec<_>>().join(", ");
        lines.push(format!(
            "{{ var col = ps.colorOverLifetime; col.enabled = true; var g = new UnityEngine.Gradient();\n  g.SetKeys(new[] {{ new UnityEngine.GradientColorKey(new UnityEngine.Color({a_text}), 0f), new UnityEngine.GradientColorKey(new UnityEngine.Color({b_text}), 1f) }},\n    new[] {{ new UnityEngine.GradientAlphaKey(1f, 0f), new UnityEngine.GradientAlphaKey(1f, 0.7f), new UnityEngine.GradientAlphaKey(0f, 1f) }});\n  col.color = g; }}"
        ));
    }
    lines.join("\n")
}

/// C# that makes a Particle System GameObject from a spec, as one Undo step.
pub fn unity_vfx_cs(s: &Value) -> String {
    let name = get(s, "name").and_then(Value::as_str).unwrap_or("");
    let preset = get(s, "preset").and_then(Value::as_str).unwrap_or("");
    let attach = get(s, "attachTo").and_then(Value::as_str);
    let attach_line = match attach {
        Some(attach) => format!(
            "{{ var p = UnityEngine.GameObject.Find({}); if (p == null) return \"No GameObject \" + {} + \" in the open scene; nothing was added.\"; parent = p.transform; }}",
            cs_string(attach),
            cs_string(attach)
        ),
        None => String::new(),
    };
    let position_line = match get(s, "position") {
        Some(Value::Arr(items)) if items.len() == 3 => {
            let values: Vec<f64> = items.iter().map(|item| item.as_f64().unwrap_or(0.0)).collect();
            format!("go.transform.localPosition = {};", v3(&[values[0], values[1], values[2]]))
        }
        _ => String::new(),
    };
    format!(
        "UnityEngine.Transform parent = null;\n{attach_line}\nvar go = new UnityEngine.GameObject({});\nUnityEditor.Undo.RegisterCreatedObjectUndo(go, \"KesherAI: effect \" + go.name);\nif (parent != null) go.transform.SetParent(parent, false);\n{position_line}\nvar ps = go.AddComponent<UnityEngine.ParticleSystem>();\n{}\nvar rend = go.GetComponent<UnityEngine.ParticleSystemRenderer>();\nvar mat = UnityEditor.AssetDatabase.LoadAssetAtPath<UnityEngine.Material>(\"Packages/com.unity.render-pipelines.universal/Runtime/Materials/ParticlesUnlit.mat\")\n  ?? UnityEditor.AssetDatabase.GetBuiltinExtraResource<UnityEngine.Material>(\"Default-ParticleSystem.mat\");\nif (mat != null) rend.sharedMaterial = mat;\nUnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(go.scene);\nUnityEditor.Selection.activeGameObject = go;\nreturn \"Made the effect \" + go.name + \" (\" + {} + \", Particle System; one Undo step, not saved yet: unity_scene save).\";",
        cs_string(name),
        particle_set_cs(s),
        cs_string(preset)
    )
}

/// C# that tunes the Particle System on an object (only the given numbers), as one Undo step.
pub fn unity_vfx_tune_cs(target: &str, s: &Value) -> String {
    format!(
        "var go = UnityEngine.GameObject.Find({});\nif (go == null) return \"No GameObject \" + {} + \" in the open scene.\";\nvar ps = go.GetComponent<UnityEngine.ParticleSystem>();\nif (ps == null) return go.name + \" has no Particle System.\";\nUnityEditor.Undo.RecordObject(ps, \"KesherAI: tune effect\");\n{}\nUnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(go.scene);\nreturn \"Tuned \" + go.name + \" (one Undo step).\";",
        cs_string(target),
        cs_string(target),
        particle_set_cs(s)
    )
}

/// C# that sets texture import settings and reimports.
pub fn texture_settings_cs(
    paths: &[String],
    kind: &str,
    max_size: f64,
    compression: &str,
    mipmaps: bool,
) -> String {
    let type_name = match kind {
        "normal" => "NormalMap",
        "sprite" => "Sprite",
        _ => "Default",
    };
    let compression_name = match compression {
        "none" => "Uncompressed",
        "low" => "CompressedLQ",
        "high" => "CompressedHQ",
        _ => "Compressed",
    };
    let srgb = kind == "color" || kind == "sprite";
    format!(
        "var paths = new string[] {{ {} }}; var log = new System.Text.StringBuilder();\nforeach (var path in paths) {{\n  var ti = UnityEditor.AssetImporter.GetAtPath(path) as UnityEditor.TextureImporter;\n  if (ti == null) {{ log.AppendLine(\"not a texture: \" + path); continue; }}\n  ti.textureType = UnityEditor.TextureImporterType.{type_name};\n  ti.sRGBTexture = {srgb};\n  ti.maxTextureSize = {max_size}; ti.mipmapEnabled = {mipmaps};\n  ti.textureCompression = UnityEditor.TextureImporterCompression.{compression_name};\n  ti.SaveAndReimport(); log.AppendLine(\"set: \" + path);\n}}\nreturn log.ToString() + \"({kind}, max {max_size}, {compression} compression)\";",
        paths.iter().map(|p| cs_string(p)).collect::<Vec<_>>().join(", ")
    )
}

/// The queued spec file of a Unity effect made with Unity closed.
pub fn unity_pending_vfx(project: &str, name: &str) -> String {
    std::path::Path::new(project)
        .join("KesherAI")
        .join("pending-vfx")
        .join(format!("{}.json", safe_name(name, "FX")))
        .to_string_lossy()
        .into_owned()
}

/// Each preset's Niagara template (by asset name under /Niagara).
pub fn niagara_templates() -> Value {
    let pairs: Vec<(&str, &str)> = vec![
        ("fire", "Fountain"),
        ("smoke", "BlowingParticles"),
        ("sparks", "DirectionalBurst"),
        ("magic", "HangingParticulates"),
        ("rain", "BlowingParticles"),
        ("dust", "HangingParticulates"),
        ("explosion", "OmnidirectionalBurst"),
        ("trail", "Fountain"),
    ];
    Value::Obj(pairs.into_iter().map(|(k, v)| (k.to_string(), text(v))).collect())
}

/// The readable text of a scene diff, as `sceneDiffText` writes it.
fn scene_diff_text(diff: &Value) -> String {
    let engine = get(diff, "engine").and_then(Value::as_str).unwrap_or("");
    let engine_name = match engine {
        "unity" => "Unity scene",
        "unreal" => "Unreal level",
        _ => "Godot scene",
    };
    let scene = get(diff, "scene").and_then(Value::as_str).unwrap_or("");
    let objects: &[Value] = match get(diff, "objects") {
        Some(Value::Arr(items)) => items,
        _ => &[],
    };
    let count = |kind: &str| objects.iter().filter(|o| get(o, "kind").and_then(Value::as_str) == Some(kind)).count();
    let mut counts: Vec<String> = Vec::new();
    if count("added") > 0 {
        counts.push(format!("{} added", count("added")));
    }
    if count("removed") > 0 {
        counts.push(format!("{} removed", count("removed")));
    }
    if count("changed") > 0 {
        counts.push(format!("{} changed", count("changed")));
    }
    let mut lines: Vec<String> = vec![format!(
        "{engine_name}{}: {}",
        if scene.is_empty() { String::new() } else { format!(" {scene}") },
        if counts.is_empty() { "no objects".to_string() } else { counts.join(", ") }
    )];
    for object in objects {
        let kind = get(object, "kind").and_then(Value::as_str).unwrap_or("");
        let sign = match kind {
            "added" => "+",
            "removed" => "-",
            _ => "~",
        };
        let name = get(object, "name").and_then(Value::as_str).unwrap_or("");
        let type_name = get(object, "type").and_then(Value::as_str).unwrap_or("");
        let mut comps: Vec<String> = Vec::new();
        if let Some(Value::Arr(added)) = get(object, "components").and_then(|c| get(c, "added")) {
            comps.extend(added.iter().filter_map(Value::as_str).map(|c| format!("+{c}")));
        }
        if let Some(Value::Arr(removed)) = get(object, "components").and_then(|c| get(c, "removed")) {
            comps.extend(removed.iter().filter_map(Value::as_str).map(|c| format!("-{c}")));
        }
        lines.push(format!(
            "{sign} {name}{}{}",
            if type_name.is_empty() { String::new() } else { format!(" ({type_name})") },
            if comps.is_empty() { String::new() } else { format!(" {}", comps.join(" ")) }
        ));
        if let Some(Value::Arr(props)) = get(object, "props") {
            for prop in props {
                let prop_name = get(prop, "name").and_then(Value::as_str).unwrap_or("");
                let to = get(prop, "to").and_then(Value::as_str).unwrap_or("");
                let from = get(prop, "from").and_then(Value::as_str);
                lines.push(format!(
                    "    {prop_name}: {}{}",
                    from.map(|f| format!("{f} → ")).unwrap_or_default(),
                    to
                ));
            }
        }
    }
    lines.join("\n")
}

/// The approval preview for a scene change: the readable text, then the marker line with the diff as JSON.
fn scene_preview(diff: &Value) -> String {
    format!(
        "{}\n<!--kesher-scene {}-->",
        scene_diff_text(diff),
        diff.write().replace('>', "\\u003e")
    )
}

/// A tool's input schema, written as the TypeScript's `JSON.stringify` writes it.
fn schema(json: &str) -> Value {
    Value::parse(json).unwrap_or(Value::Null)
}

/// What the Unity tools need: the project, the "no project" check, C# in the open Editor, and the queue write.
pub trait UnityEditDeps {
    /// The chosen Unity project, when there is one.
    fn project(&self) -> Option<String>;
    /// The "no project" check; returns an error in words when there is none.
    fn need(&self) -> Result<(), String>;
    /// Run C# in the open Editor and return what it said.
    fn eval_cs(&self, code: &str) -> String;
    /// The time now, as JavaScript's `toISOString` writes it.
    fn now_iso(&self) -> String;
    /// Write a queued effect spec (the folder is made first); the default writes nothing.
    fn write_pending(&self, _project: &str, _file: &str, _content: &str) -> Result<(), String> {
        Ok(())
    }
}

/// One Unity tool of the specialists: its spec, and its preview and run.
pub struct UnityTool {
    pub spec: Value,
    pub risk: &'static str,
    pub ask_first: Option<&'static str>,
    kind: UnityToolKind,
}

enum UnityToolKind {
    Blockout,
    Vfx,
    Texture,
}

impl UnityTool {
    /// The approval preview for an input.
    pub fn preview(&self, input: &Value, _deps: &dyn UnityEditDeps) -> String {
        match self.kind {
            UnityToolKind::Blockout => {
                let plan = parse_blockout(input, "unity");
                match plan.as_str() {
                    Some(message) => message.to_string(),
                    None => scene_preview(&blockout_diff("unity", &plan, "undo")),
                }
            }
            UnityToolKind::Vfx => {
                let tune = get(input, "action").and_then(Value::as_str) == Some("tune");
                let spec = parse_vfx(input, tune);
                match spec.as_str() {
                    Some(message) => message.to_string(),
                    None => {
                        // As `String(input.target ?? "")`.
                        let target = match get(input, "target") {
                            Some(value) if tune && !matches!(value, Value::Null) => js_string(value),
                            _ => String::new(),
                        };
                        let target = tune.then_some(target.as_str());
                        scene_preview(&vfx_diff("unity", &spec, target, "undo"))
                    }
                }
            }
            UnityToolKind::Texture => {
                let paths: Vec<String> = match get(input, "paths") {
                    Some(Value::Arr(items)) => items.iter().map(js_string).collect(),
                    _ => Vec::new(),
                };
                let kind = get(input, "kind").and_then(Value::as_str).unwrap_or("");
                format!(
                    "Texture import settings ({kind}) for:\n{}",
                    paths.iter().take(20).map(|p| format!("  {p}")).collect::<Vec<_>>().join("\n")
                )
            }
        }
    }

    /// Run the tool for an input.
    pub fn run(&self, input: &Value, deps: &dyn UnityEditDeps) -> Result<String, String> {
        match self.kind {
            UnityToolKind::Blockout => {
                deps.need()?;
                let plan = parse_blockout(input, "unity");
                if let Some(message) = plan.as_str() {
                    return Ok(message.to_string());
                }
                Ok(deps.eval_cs(&crate::engine_build_tools::unity_blockout_cs(&plan)))
            }
            UnityToolKind::Vfx => {
                deps.need()?;
                let tune = get(input, "action").and_then(Value::as_str) == Some("tune");
                let spec = parse_vfx(input, tune);
                if let Some(message) = spec.as_str() {
                    return Ok(message.to_string());
                }
                if tune {
                    let target = get(input, "target").and_then(Value::as_str).map(|t| t.trim()).unwrap_or("");
                    if target.is_empty() {
                        return Ok("target is the effect's GameObject path.".to_string());
                    }
                    return Ok(deps.eval_cs(&unity_vfx_tune_cs(target, &spec)));
                }
                let said = deps.eval_cs(&unity_vfx_cs(&spec));
                let project = deps.project();
                if said.starts_with("Unity did not run it") {
                    if let Some(project) = project {
                        let name = get(&spec, "name").and_then(Value::as_str).unwrap_or("");
                        let file = unity_pending_vfx(&project, name);
                        let mut members = match &spec {
                            Value::Obj(members) => members.clone(),
                            _ => Vec::new(),
                        };
                        members.push(("queuedAt".into(), text(deps.now_iso())));
                        let content = Value::Obj(members).write();
                        deps.write_pending(&project, &file, &content)?;
                        return Ok(format!(
                            "Unity is not open, so the spec is queued in KesherAI/pending-vfx/: the KesherAI Bridge makes {name} when Unity opens.{}",
                            vfx_budget_note(&spec)
                        ));
                    }
                }
                Ok(format!("{said}{}", vfx_budget_note(&spec)))
            }
            UnityToolKind::Texture => {
                deps.need()?;
                let paths: Vec<String> = match get(input, "paths") {
                    Some(Value::Arr(items)) => items
                        .iter()
                        .map(js_string)
                        .filter(|p| asset_path_ok(p) && p.starts_with("Assets/"))
                        .take(20)
                        .collect(),
                    _ => Vec::new(),
                };
                let kind = ["color", "normal", "mask", "sprite"]
                    .iter()
                    .copied()
                    .find(|k| get(input, "kind").and_then(Value::as_str) == Some(k));
                let Some(kind) = kind else {
                    return Ok("paths are Assets/ texture paths; kind is one of color, normal, mask, sprite.".to_string());
                };
                if paths.is_empty() {
                    return Ok("paths are Assets/ texture paths; kind is one of color, normal, mask, sprite.".to_string());
                }
                let wanted = num(get(input, "max_size"), 2048.0, 32.0, 8192.0);
                let size = [256.0, 512.0, 1024.0, 2048.0, 4096.0]
                    .into_iter()
                    .find(|n| *n >= wanted)
                    .unwrap_or(4096.0);
                let compression = ["none", "low", "normal", "high"]
                    .iter()
                    .copied()
                    .find(|k| get(input, "compression").and_then(Value::as_str) == Some(k))
                    .unwrap_or("normal");
                let mipmaps = !matches!(get(input, "mipmaps"), Some(Value::Bool(false))) && kind != "sprite";
                Ok(deps.eval_cs(&texture_settings_cs(
                    &paths,
                    kind,
                    size,
                    compression,
                    mipmaps,
                )))
            }
        }
    }
}

/// The Unity tools of the specialists: block-out, effects and texture settings.
pub fn unity_build_tools() -> Vec<UnityTool> {
    let blockout = Value::Obj(vec![
        ("name".into(), text("unity_blockout")),
        ("description".into(), text("Block out a level in the open Unity scene from a grid plan in one call: floors, walls, ramps, cubes, cylinders, spheres or prefabs on grid cells, a lighting pass, and a NavMeshSurface built at once; one Undo step, under one parent. The user sees every object added before it runs.")),
        ("inputSchema".into(), schema(r##"{"type":"object","properties":{"cell":{"type":"number","description":"Grid cell size in meters (default 2)."},"parent":{"type":"string","description":"The parent GameObject (default Blockout)."},"items":{"type":"array","description":"Up to 200 things to place.","items":{"type":"object","properties":{"shape":{"type":"string","enum":["floor","wall","cube","ramp","cylinder","sphere","prefab"]},"cell":{"type":"array","items":{"type":"number"},"description":"[x, z]: the first grid cell (x right, z forward)."},"span":{"type":"array","items":{"type":"number"},"description":"[w, d] cells (default [1, 1]); a wall runs along the longer one; a ramp rises along d."},"height":{"type":"number","description":"Meters (wall default 3, ramp rise default 1, floor thickness 0.2)."},"elevation":{"type":"number","description":"Meters: its bottom (a floor's top)."},"yaw":{"type":"number","description":"Degrees."},"name":{"type":"string"},"asset":{"type":"string","description":"shape prefab: an Assets/….prefab path."}},"required":["shape","cell"]}},"lights":{"type":"array","description":"The lighting pass: one directional (sun), a few point or spot lights.","items":{"type":"object","properties":{"type":{"type":"string","enum":["directional","point","spot"]},"cell":{"type":"array","items":{"type":"number"}},"height":{"type":"number"},"intensity":{"type":"number"},"color":{"type":"string","description":"#rrggbb"},"pitch":{"type":"number"},"yaw":{"type":"number"},"name":{"type":"string"}},"required":["type"]}},"navmesh":{"type":"boolean","description":"Add a NavMeshSurface and build it (AI Navigation package)."}}}"##)),
    ]);
    let vfx = Value::Obj(vec![
        ("name".into(), text("unity_vfx")),
        ("description".into(), text("Make or tune a particle effect in the open Unity scene (Particle System). create: a preset and the numbers that differ, at a position or under an object (attach_to); with Unity closed the spec is written to KesherAI/pending-vfx/ and the KesherAI Bridge makes it when Unity opens. tune: only the numbers to change on an existing effect (target). Keep under ~500 live particles for phones.")),
        ("inputSchema".into(), schema(r##"{"type":"object","properties":{"action":{"type":"string","enum":["create","tune"]},"target":{"type":"string","description":"tune: the effect's GameObject path."},"attach_to":{"type":"string","description":"create: a parent GameObject path."},"preset":{"type":"string","enum":["fire","smoke","sparks","magic","rain","dust","explosion","trail"]},"name":{"type":"string"},"rate":{"type":"number","description":"Particles per second."},"lifetime":{"type":"number","description":"Seconds."},"speed":{"type":"number","description":"Meters per second."},"size":{"type":"number","description":"Meters."},"color":{"type":"string","description":"#rrggbb at birth."},"color_end":{"type":"string","description":"#rrggbb at death (it fades out)."},"gravity":{"type":"number","description":"1 = falls like a stone, negative rises."},"looping":{"type":"boolean"},"duration":{"type":"number"},"max":{"type":"number","description":"Max live particles."},"burst":{"type":"number","description":"Particles at once at the start."},"shape":{"type":"string","enum":["cone","sphere","box","edge"]},"position":{"type":"array","items":{"type":"number"},"description":"[x, y, z] meters."}},"required":["action"]}"##)),
    ]);
    let texture = Value::Obj(vec![
        ("name".into(), text("unity_texture_settings")),
        ("description".into(), text("Set texture import settings and reimport: kind color (sRGB, albedo), normal (Normal map), mask (linear: roughness, metallic, AO) or sprite; max size (phones: 1024 or 2048); compression; mipmaps.")),
        ("inputSchema".into(), schema(r##"{"type":"object","properties":{"paths":{"type":"array","items":{"type":"string"},"description":"Assets/ texture paths (up to 20)."},"kind":{"type":"string","enum":["color","normal","mask","sprite"]},"max_size":{"type":"number"},"compression":{"type":"string","enum":["none","low","normal","high"]},"mipmaps":{"type":"boolean"}},"required":["paths","kind"]}"##)),
    ]);
    vec![
        UnityTool { spec: blockout, risk: "write", ask_first: Some("Adds objects to the open Unity scene."), kind: UnityToolKind::Blockout },
        UnityTool { spec: vfx, risk: "write", ask_first: None, kind: UnityToolKind::Vfx },
        UnityTool { spec: texture, risk: "write", ask_first: None, kind: UnityToolKind::Texture },
    ]
}

/// What the Unreal tools need: the KesherAI Bridge.
pub trait UnrealBridge {
    /// Whether the bridge is connected to the open editor.
    fn connected(&self) -> bool;
    /// Whether the bridge is set up for this project.
    fn available(&self) -> bool;
    /// Ask the bridge; the answer as JSON.
    fn request(&self, method: &str, args: &Value) -> Result<Value, String>;
    /// The project the bridge knows, when there is one.
    fn project(&self) -> Option<String>;
    /// Put an entry in the bridge's offline queue.
    fn enqueue(&self, entry: &Value);
    /// Sync the queue when the editor is closed.
    fn schedule_sync(&self);
    /// The time now, as JavaScript's `toISOString` writes it.
    fn now_iso(&self) -> String;
}

/// One Unreal tool of the specialists: its spec, and its preview and run.
pub struct UnrealTool {
    pub spec: Value,
    pub risk: &'static str,
    pub ask_first: Option<&'static str>,
    kind: UnrealToolKind,
}

enum UnrealToolKind {
    Blockout,
    Vfx,
}

impl UnrealTool {
    /// The approval preview for an input.
    pub fn preview(&self, input: &Value, bridge: &dyn UnrealBridge) -> String {
        match self.kind {
            UnrealToolKind::Blockout => {
                let plan = parse_blockout(input, "unreal");
                match plan.as_str() {
                    Some(message) => message.to_string(),
                    None => scene_preview(&blockout_diff("unreal", &plan, if bridge.connected() { "undo" } else { "queued" })),
                }
            }
            UnrealToolKind::Vfx => {
                let spec = parse_vfx(input, false);
                match spec.as_str() {
                    Some(message) => message.to_string(),
                    None => scene_preview(&vfx_diff("unreal", &spec, None, if bridge.connected() { "undo" } else { "queued" })),
                }
            }
        }
    }

    /// Run the tool for an input.
    pub fn run(&self, input: &Value, bridge: &dyn UnrealBridge) -> Result<String, String> {
        const NO_BRIDGE: &str = "The KesherAI Bridge plugin is not set up for this project: open the project in Unreal once with it (the Unreal page installs it).";
        match self.kind {
            UnrealToolKind::Blockout => {
                let plan = parse_blockout(input, "unreal");
                if let Some(message) = plan.as_str() {
                    return Ok(message.to_string());
                }
                if !bridge.available() {
                    return Ok(NO_BRIDGE.to_string());
                }
                let actors = unreal_spawn_actors(&plan);
                if bridge.connected() {
                    let level = get(&plan, "level").and_then(Value::as_str).unwrap_or("");
                    let args = Value::Obj(vec![
                        ("path".into(), text(level)),
                        ("actors".into(), actors.clone()),
                    ]);
                    let r = bridge.request("level_spawn", &args)?;
                    let spawned = get(&r, "spawned").and_then(Value::as_f64).unwrap_or(0.0) as i64;
                    let parent = get(&plan, "parent").and_then(Value::as_str).unwrap_or("");
                    let missing: Vec<String> = match get(&r, "missing") {
                        Some(Value::Arr(items)) => items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
                        _ => Vec::new(),
                    };
                    return Ok(format!(
                        "Placed {spawned} actors in {level} (folder {parent}; one undo step; not saved yet: save the level in Unreal).{}",
                        if missing.is_empty() { String::new() } else { format!(" Not found: {}.", missing.join(", ")) }
                    ));
                }
                let Some(project) = bridge.project() else {
                    return Ok("KesherAI does not know the project yet: open it once in Unreal with the KesherAI Bridge plugin.".to_string());
                };
                let level = get(&plan, "level").and_then(Value::as_str).unwrap_or("");
                let count = match &actors {
                    Value::Arr(items) => items.len(),
                    _ => 0,
                };
                bridge.enqueue(&Value::Obj(vec![
                    ("project".into(), text(project)),
                    ("path".into(), text(level)),
                    ("graph".into(), text("")),
                    ("kind".into(), text("spawn")),
                    ("ops".into(), actors),
                    ("request".into(), text(format!("Block-out: {count} actors"))),
                    ("baseAt".into(), text(bridge.now_iso())),
                ]));
                bridge.schedule_sync();
                Ok(format!(
                    "Queued {count} actors for {level}: Unreal is closed, so a headless Unreal places them in a few seconds and saves the level (a checkpoint of the level first)."
                ))
            }
            UnrealToolKind::Vfx => {
                let spec = parse_vfx(input, false);
                if let Some(message) = spec.as_str() {
                    return Ok(message.to_string());
                }
                if !bridge.available() {
                    return Ok(NO_BRIDGE.to_string());
                }
                let template = match get(input, "template").and_then(Value::as_str) {
                    Some(raw) => {
                        let trimmed = raw.trim();
                        if template_path_ok(trimmed) {
                            trimmed.to_string()
                        } else {
                            niagara_template(get(&spec, "preset").and_then(Value::as_str).unwrap_or(""))
                        }
                    }
                    None => niagara_template(get(&spec, "preset").and_then(Value::as_str).unwrap_or("")),
                };
                let level = get(input, "level").and_then(Value::as_str).and_then(|raw| {
                    let trimmed = raw.trim();
                    level_path_ok(trimmed).then(|| trimmed.to_string())
                });
                let name = get(&spec, "name").and_then(Value::as_str).unwrap_or("");
                let path = format!("/Game/KesherVFX/NS_{}", name.replace(|c: char| !c.is_ascii_alphanumeric() && c != '_', "_").strip_prefix("NS_").unwrap_or(&name.replace(|c: char| !c.is_ascii_alphanumeric() && c != '_', "_")));
                let mut args_members: Vec<(String, Value)> = vec![
                    ("op".into(), text("vfx")),
                    ("preset".into(), get(&spec, "preset").cloned().unwrap_or(Value::Null)),
                    ("template".into(), text(&template)),
                    ("spec".into(), spec.clone()),
                ];
                if let Some(level) = &level {
                    args_members.push(("level".into(), text(level.clone())));
                }
                if let Some(Value::Arr(position)) = get(&spec, "position") {
                    if position.len() == 3 {
                        let values: Vec<f64> = position.iter().map(|v| v.as_f64().unwrap_or(0.0)).collect();
                        args_members.push(("location".into(), Value::Arr(vec![
                            Value::number(r3(values[2] * 100.0)),
                            Value::number(r3(values[0] * 100.0)),
                            Value::number(r3(values[1] * 100.0)),
                        ])));
                    }
                }
                let args = Value::Obj(args_members);
                if bridge.connected() {
                    let mut request_args = match &args {
                        Value::Obj(members) => {
                            let mut members = members.clone();
                            members.push(("path".into(), text(&path)));
                            Value::Obj(members)
                        }
                        _ => args.clone(),
                    };
                    let _ = &mut request_args;
                    let r = bridge.request("vfx_create", &request_args)?;
                    let asset = get(&r, "asset").and_then(Value::as_str).unwrap_or("");
                    let placed = get(&r, "placed").and_then(Value::as_str);
                    let template_out = get(&r, "template").and_then(Value::as_str).unwrap_or("");
                    let num_text = |key: &str| get(&spec, key).and_then(Value::as_f64).map(|n| Value::number(n).write()).unwrap_or_default();
                    let color = get(&spec, "color").and_then(Value::as_str).unwrap_or("");
                    let color_end = get(&spec, "colorEnd").and_then(Value::as_str).unwrap_or("");
                    return Ok(format!(
                        "Made {asset} from {template_out}{} (not saved yet). Tune: rate {}/s, lifetime {} s, speed {} m/s, size {} m, {color} → {color_end}.{}",
                        placed.map(|p| format!(", placed as {p}")).unwrap_or_default(),
                        num_text("rate"),
                        num_text("lifetime"),
                        num_text("speed"),
                        num_text("size"),
                        vfx_budget_note(&spec)
                    ));
                }
                let Some(project) = bridge.project() else {
                    return Ok("KesherAI does not know the project yet: open it once in Unreal with the KesherAI Bridge plugin.".to_string());
                };
                let preset = get(&spec, "preset").and_then(Value::as_str).unwrap_or("");
                bridge.enqueue(&Value::Obj(vec![
                    ("project".into(), text(project)),
                    ("path".into(), text(&path)),
                    ("graph".into(), text("")),
                    ("kind".into(), text("vfx")),
                    ("ops".into(), Value::Arr(vec![args])),
                    ("request".into(), text(format!("Effect: {name} ({preset})"))),
                    ("baseAt".into(), text(bridge.now_iso())),
                ]));
                bridge.schedule_sync();
                Ok(format!(
                    "Queued {path}: Unreal is closed, so a headless Unreal makes it in a few seconds.{}",
                    vfx_budget_note(&spec)
                ))
            }
        }
    }
}

fn niagara_template(preset: &str) -> String {
    match preset {
        "fire" => "Fountain",
        "smoke" => "BlowingParticles",
        "sparks" => "DirectionalBurst",
        "magic" => "HangingParticulates",
        "rain" => "BlowingParticles",
        "dust" => "HangingParticulates",
        "explosion" => "OmnidirectionalBurst",
        _ => "Fountain",
    }
    .to_string()
}

/// `/Game/…` or `/Niagara/…`, never a `..` segment, 1-300 characters after the prefix.
fn template_path_ok(path: &str) -> bool {
    let rest = if let Some(rest) = path.strip_prefix("/Game/") {
        rest
    } else if let Some(rest) = path.strip_prefix("/Niagara/") {
        rest
    } else {
        return false;
    };
    (1..=300).contains(&rest.chars().count())
        && rest.split('/').all(|segment| segment != "..")
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '/' | ' ' | '.' | '-'))
}

/// `/Game/…`, never a `..` segment, 1-300 characters after the prefix.
fn level_path_ok(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/Game/") else { return false };
    (1..=300).contains(&rest.chars().count())
        && rest.split('/').all(|segment| segment != "..")
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '/' | ' ' | '.' | '-'))
}

/// The Unreal tools of the specialists: block-out (`level_spawn`) and Niagara effects (`vfx_create`).
pub fn unreal_build_tools() -> Vec<UnrealTool> {
    let blockout = Value::Obj(vec![
        ("name".into(), text("unreal_blockout")),
        ("description".into(), text("Block out a level in Unreal from a grid plan in one call: floors, walls, ramps and shapes (the engine's basic shapes) or Blueprints / meshes on grid cells, a lighting pass, and a NavMeshBoundsVolume; one undo step in the open editor, or queued and applied by a headless Unreal (the level saved, a checkpoint first) when it is closed. The user sees every actor added before it runs.")),
        ("inputSchema".into(), schema(r##"{"type":"object","properties":{"level":{"type":"string","description":"/Game/Maps/Arena (unreal_inspect_level lists the levels)."},"cell":{"type":"number","description":"Grid cell size in meters (default 2)."},"parent":{"type":"string","description":"The parent outliner folder (default Blockout)."},"items":{"type":"array","description":"Up to 200 things to place.","items":{"type":"object","properties":{"shape":{"type":"string","enum":["floor","wall","cube","ramp","cylinder","sphere","prefab"]},"cell":{"type":"array","items":{"type":"number"},"description":"[x, z]: the first grid cell (x right, z forward)."},"span":{"type":"array","items":{"type":"number"},"description":"[w, d] cells (default [1, 1]); a wall runs along the longer one; a ramp rises along d."},"height":{"type":"number","description":"Meters (wall default 3, ramp rise default 1, floor thickness 0.2)."},"elevation":{"type":"number","description":"Meters: its bottom (a floor's top)."},"yaw":{"type":"number","description":"Degrees."},"name":{"type":"string"},"asset":{"type":"string","description":"shape prefab: a /Game/… Blueprint or static mesh."}},"required":["shape","cell"]}},"lights":{"type":"array","description":"The lighting pass: one directional (sun), a few point or spot lights.","items":{"type":"object","properties":{"type":{"type":"string","enum":["directional","point","spot"]},"cell":{"type":"array","items":{"type":"number"}},"height":{"type":"number"},"intensity":{"type":"number"},"color":{"type":"string","description":"#rrggbb"},"pitch":{"type":"number"},"yaw":{"type":"number"},"name":{"type":"string"}},"required":["type"]}},"navmesh":{"type":"boolean","description":"Add a NavMeshBoundsVolume around the items (the navmesh builds)."}}}"##)),
    ]);
    let vfx = Value::Obj(vec![
        ("name".into(), text("unreal_vfx")),
        ("description".into(), text("Make a Niagara effect from a preset: a copy of the engine's matching template (or of template, a system you name) saved as /Game/KesherVFX/NS_<name>, optionally placed in a level at a position. The spec's numbers go with it: tune them in the Niagara toolset of Unreal's MCP server (user parameters) when it is connected, or tell the user which to set. With Unreal closed it is queued. Keep under ~500 live particles for phones.")),
        ("inputSchema".into(), schema(r##"{"type":"object","properties":{"level":{"type":"string","description":"Optional: place it in this level (/Game/Maps/…)."},"template":{"type":"string","description":"Optional: a Niagara system to copy (/Game/… or /Niagara/…)."},"preset":{"type":"string","enum":["fire","smoke","sparks","magic","rain","dust","explosion","trail"]},"name":{"type":"string"},"rate":{"type":"number","description":"Particles per second."},"lifetime":{"type":"number","description":"Seconds."},"speed":{"type":"number","description":"Meters per second."},"size":{"type":"number","description":"Meters."},"color":{"type":"string","description":"#rrggbb at birth."},"color_end":{"type":"string","description":"#rrggbb at death (it fades out)."},"gravity":{"type":"number","description":"1 = falls like a stone, negative rises."},"looping":{"type":"boolean"},"duration":{"type":"number"},"max":{"type":"number","description":"Max live particles."},"burst":{"type":"number","description":"Particles at once at the start."},"shape":{"type":"string","enum":["cone","sphere","box","edge"]},"position":{"type":"array","items":{"type":"number"},"description":"[x, y, z] meters."}},"required":["preset"]}"##)),
    ]);
    vec![
        UnrealTool { spec: blockout, risk: "write", ask_first: Some("Adds actors to an Unreal level."), kind: UnrealToolKind::Blockout },
        UnrealTool { spec: vfx, risk: "write", ask_first: None, kind: UnrealToolKind::Vfx },
    ]
}
