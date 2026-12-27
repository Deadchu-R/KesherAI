//! `GET /api/games/inspect` for a Unity or Godot file (K67): the objects, components and values of a text scene,
//! prefab or asset, as `readUnityInspector` and `readGodotInspector` (packages/core/src/game-inspector.ts) read them
//! and `gameInspectorRoutes` (routes/game-inspector.ts) cuts them at 3000; read-only. Change both sides together. The
//! app has found the project before it asks and names its folder in `x-kesher-folder`. The answer holds `path`,
//! `objects` and `truncated`; the app adds what lives in its memory or needs the engine (script and prefab names from
//! the `.meta` files, the waiting values, whether the engine is open, `readOnly`). Errors, Unreal, odd spellings and
//! a file that is not UTF-8 or over 30 MB are declined, so the app gives its own status and text.
//!
//! Not here: `POST /api/games/inspect/value` queues a change in the app's memory (the waiting values), so it stays.

use std::collections::{HashMap, HashSet};

use crate::api::{Host, Json, Request, Response};
use crate::store_files::read_text;

use super::games::kinds;
use super::{inside_file, Route};

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/games/inspect", handle: |req, host| inspect(req, host).unwrap_or_else(Response::declined) }];

/// `MAX_BYTES` and `MAX_OBJECTS` of the app.
const MAX_BYTES: u64 = 30 * 1024 * 1024;
const MAX_OBJECTS: usize = 3000;

struct Field {
    name: String,
    value: String,
    editable: bool,
}

struct Comp {
    target: String,
    kind: String,
    script: Option<String>,
    script_path: Option<String>,
    fields: Vec<Field>,
}

struct Prefab {
    source: Option<String>,
    overrides: Vec<(String, String, String)>,
}

struct Obj {
    id: String,
    name: String,
    parent: Option<String>,
    comps: Vec<Comp>,
    prefab: Option<Prefab>,
}

fn pair(key: &str, value: Json) -> (String, Json) {
    (key.to_string(), value)
}

impl Obj {
    fn json(&self) -> Json {
        let comp = |c: &Comp| {
            let mut o = vec![pair("target", Json::text(&c.target)), pair("type", Json::text(&c.kind))];
            if let Some(s) = &c.script {
                o.push(pair("script", Json::text(s)));
            }
            let fields = c.fields.iter().map(|f| Json::Obj(vec![pair("name", Json::text(&f.name)), pair("value", Json::text(&f.value)), pair("editable", Json::Bool(f.editable))]));
            o.push(pair("fields", Json::Arr(fields.collect())));
            if let Some(s) = &c.script_path {
                o.push(pair("scriptPath", Json::text(s)));
            }
            Json::Obj(o)
        };
        let mut o = vec![pair("id", Json::text(&self.id)), pair("name", Json::text(&self.name)), pair("components", Json::Arr(self.comps.iter().map(comp).collect()))];
        if let Some(p) = &self.parent {
            o.push(pair("parent", Json::text(p)));
        }
        if let Some(p) = &self.prefab {
            let mut f = Vec::new();
            if let Some(s) = &p.source {
                f.push(pair("source", Json::text(s)));
            }
            let list = p.overrides.iter().map(|(t, n, v)| Json::Obj(vec![pair("target", Json::text(t)), pair("name", Json::text(n)), pair("value", Json::text(v))]));
            f.push(pair("overrides", Json::Arr(list.collect())));
            o.push(pair("prefab", Json::Obj(f)));
        }
        Json::Obj(o)
    }
}

/// `{kind}` of the file at `rel` is one the inspector opens (`inspectPath`): no hidden part, Unity under `Assets/`.
fn openable(engine: &str, rel: &str) -> bool {
    let kind = kinds(engine).is_some_and(|k| rel.rsplit_once('.').is_some_and(|(_, e)| k.contains(&e.to_ascii_lowercase().as_str())));
    kind && !rel.split('/').any(|part| part.starts_with('.')) && (engine != "unity" || rel.starts_with("Assets/"))
}

fn inspect(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = super::folder(req)?;
    let engine = req.query("engine").ok()??;
    let rel = req.query("path").ok()??;
    if !openable(&engine, &rel) {
        return None;
    }
    let (real, _) = inside_file(&root, &rel)?;
    let text = read_text(&real, MAX_BYTES)?;
    let mut objects = if engine == "unity" { read_unity(&text)? } else { read_godot(&text)? };
    let truncated = objects.len() > MAX_OBJECTS;
    objects.truncate(MAX_OBJECTS);
    let mut body = vec![pair("path", Json::text(&rel)), pair("objects", Json::Arr(objects.iter().map(Obj::json).collect()))];
    if truncated {
        body.push(pair("truncated", Json::Bool(true)));
    }
    Some(Response::ok(&Json::Obj(body)))
}

// ---------- shared ----------

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// The length JavaScript counts.
fn units(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `/^-?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i`.
fn is_number(s: &str) -> bool {
    let digits = |s: &str| -> usize { s.bytes().take_while(u8::is_ascii_digit).count() };
    let s = s.strip_prefix('-').unwrap_or(s);
    let n = digits(s);
    if n == 0 {
        return false;
    }
    let mut s = &s[n..];
    if let Some(rest) = s.strip_prefix('.') {
        let n = digits(rest);
        if n == 0 {
            return false;
        }
        s = &rest[n..];
    }
    if s.is_empty() {
        return true;
    }
    let Some(rest) = s.strip_prefix(['e', 'E']) else { return false };
    let rest = rest.strip_prefix(['-', '+']).unwrap_or(rest);
    let n = digits(rest);
    n > 0 && n == rest.len()
}

/// `-?\d+` at the start of `s`.
fn signed_digits(s: &str) -> Option<&str> {
    let body = s.strip_prefix('-').unwrap_or(s);
    let n = body.bytes().take_while(u8::is_ascii_digit).count();
    (n > 0).then(|| &s[..s.len() - body.len() + n])
}

/// `/\w+/` at the start of `s`.
fn word(s: &str) -> &str {
    &s[..s.find(|c: char| !is_word(c)).unwrap_or(s.len())]
}

fn lines_of(text: &str) -> Vec<&str> {
    text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

// ---------- Unity ----------

fn unity_class(cls: &str) -> String {
    let named = match cls {
        "20" => "Camera",
        "23" => "MeshRenderer",
        "33" => "MeshFilter",
        "50" => "Rigidbody2D",
        "54" => "Rigidbody",
        "58" => "CircleCollider2D",
        "60" => "PolygonCollider2D",
        "61" => "BoxCollider2D",
        "64" => "MeshCollider",
        "65" => "BoxCollider",
        "70" => "CapsuleCollider2D",
        "81" => "AudioListener",
        "82" => "AudioSource",
        "95" => "Animator",
        "108" => "Light",
        "135" => "SphereCollider",
        "136" => "CapsuleCollider",
        "137" => "SkinnedMeshRenderer",
        "143" => "CharacterController",
        "195" => "NavMeshAgent",
        "198" => "ParticleSystem",
        "212" => "SpriteRenderer",
        "222" => "CanvasRenderer",
        "223" => "Canvas",
        "156049354" => "Grid",
        "483693784" => "TilemapRenderer",
        "1839735485" => "Tilemap",
        "1" => "GameObject",
        "4" => "Transform",
        "21" => "Material",
        "114" => "MonoBehaviour",
        "224" => "RectTransform",
        "1001" => "PrefabInstance",
        "1660057539" => "SceneRoots",
        _ => return format!("Class {cls}"),
    };
    named.to_string()
}

const HIDDEN: [&str; 14] = [
    "m_ObjectHideFlags", "m_CorrespondingSourceObject", "m_PrefabInstance", "m_PrefabAsset", "m_GameObject", "serializedVersion", "m_EditorHideFlags",
    "m_EditorClassIdentifier", "m_Script", "m_Children", "m_Father", "m_Component", "m_Modification", "m_SourcePrefab",
];

fn unity_editable(value: &str) -> bool {
    if value.contains("fileID:") {
        return false;
    }
    if value.starts_with('{') && value.ends_with('}') && value.len() >= 2 && !value[1..value.len() - 1].contains(['{', '}', '\n']) {
        return true;
    }
    !value.starts_with(['[', '|', '>']) && units(value) <= 500
}

/// `/^ {2}(\w+):(?: (.*))?$/`: the key, and the text after `: ` when there is some.
fn unity_line(line: &str) -> Option<(&str, Option<&str>)> {
    let rest = line.strip_prefix("  ")?;
    let key = word(rest);
    let after = rest[key.len()..].strip_prefix(':')?;
    if key.is_empty() {
        return None;
    }
    match after {
        "" => Some((key, None)),
        _ => after.strip_prefix(' ').map(|v| (key, Some(v))),
    }
}

fn unity_fields(doc: &str) -> Vec<Field> {
    let lines = lines_of(doc);
    let mut out = Vec::new();
    let mut i = 1;
    while i < lines.len() {
        let Some((key, value)) = unity_line(lines[i]).filter(|(k, _)| !HIDDEN.contains(k)) else {
            i += 1;
            continue;
        };
        let value = value.unwrap_or("").trim();
        if value.is_empty() {
            let mut n = 0;
            while i + 1 < lines.len() && (lines[i + 1].starts_with("   ") || lines[i + 1].starts_with("  - ")) {
                i += 1;
                if lines[i].starts_with("  - ") {
                    n += 1;
                }
            }
            out.push(Field { name: key.to_string(), value: if n > 0 { format!("[{n}]") } else { "{…}".into() }, editable: false });
        } else {
            out.push(Field { name: key.to_string(), value: value.to_string(), editable: unity_editable(value) });
        }
        i += 1;
    }
    out
}

/// `new RegExp("^ {2}key:\\s*(.*)$", "m")`: what follows the colon once the white space (lines too) is skipped, up to the
/// end of that line.
fn unity_field(body: &str, key: &str) -> Option<String> {
    let head = format!("  {key}:");
    let mut at = 0;
    loop {
        if body[at..].starts_with(&head) {
            let rest = body[at + head.len()..].trim_start();
            return Some(rest.split(['\r', '\n']).next().unwrap_or("").to_string());
        }
        at += body[at..].find('\n')? + 1;
    }
}

/// `/fileID:\s*(-?\d+)/`.
fn file_id(s: &str) -> Option<String> {
    let mut from = 0;
    while let Some(at) = s[from..].find("fileID:") {
        if let Some(n) = signed_digits(s[from + at + 7..].trim_start()) {
            return Some(n.to_string());
        }
        from += at + 1;
    }
    None
}

/// `/guid:\s*([0-9a-f]{32})/`.
fn guid(s: &str) -> Option<String> {
    let mut from = 0;
    while let Some(at) = s[from..].find("guid:") {
        let rest = s[from + at + 5..].trim_start();
        if let Some(id) = rest.get(..32).filter(|id| id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))) {
            return Some(id.to_string());
        }
        from += at + 1;
    }
    None
}

/// `/- component:\s*\{fileID:\s*(-?\d+)/g`.
fn component_ids(body: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(at) = body[from..].find("- component:") {
        let start = from + at;
        if let Some(n) = body[start + 12..].trim_start().strip_prefix("{fileID:").and_then(|r| signed_digits(r.trim_start())) {
            out.push(n.to_string());
        }
        from = start + 1;
    }
    out
}

/// `/- target:\s*(\{[^}]*\})\s*\n\s*propertyPath:\s*(\S+)\s*\n\s*value:\s*(.*)/g`: target, property path, value.
fn overrides(body: &str) -> Vec<(String, String, String)> {
    // The white space up to the next word, when it holds a line break.
    fn next_line(s: &str) -> Option<&str> {
        let rest = s.trim_start();
        s[..s.len() - rest.len()].contains('\n').then_some(rest)
    }
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(at) = body[from..].find("- target:") {
        let start = from + at;
        from = start + 1;
        let Some(open) = body[start + 9..].trim_start().strip_prefix('{') else { continue };
        let Some(close) = open.find('}') else { continue };
        let target = format!("{{{}}}", &open[..close]);
        let Some(rest) = next_line(&open[close + 1..]).and_then(|r| r.strip_prefix("propertyPath:")) else { continue };
        let rest = rest.trim_start();
        let n = rest.find(char::is_whitespace).unwrap_or(rest.len());
        if n == 0 {
            continue;
        }
        let Some(value) = next_line(&rest[n..]).and_then(|r| r.strip_prefix("value:")) else { continue };
        let value = value.trim_start().split(['\r', '\n']).next().unwrap_or("").trim();
        out.push((file_id(&target).unwrap_or_else(|| "0".into()), rest[..n].to_string(), value.to_string()));
    }
    out
}

struct Doc {
    cls: String,
    body: String,
    stripped: bool,
}

/// The documents of a Unity file in file order, a repeated id keeping its first place and its last text.
fn unity_docs(text: &str) -> Vec<(String, Doc)> {
    let mut starts = Vec::new();
    let mut at = 0;
    while let Some(found) = text[at..].find("--- !u!") {
        let pos = at + found;
        if pos == 0 || text.as_bytes()[pos - 1] == b'\n' {
            starts.push(pos);
        }
        at = pos + 1;
    }
    let mut docs: Vec<(String, Doc)> = Vec::new();
    for (n, start) in starts.iter().enumerate() {
        let end = starts.get(n + 1).copied().unwrap_or(text.len());
        let body = &text[start + 7..end];
        let cls = body.bytes().take_while(u8::is_ascii_digit).count();
        let Some(rest) = (cls > 0).then(|| body[cls..].strip_prefix(" &")).flatten() else { continue };
        let Some(id) = signed_digits(rest) else { continue };
        let stripped = rest[id.len()..].starts_with(" stripped");
        let doc = Doc { cls: body[..cls].to_string(), body: body.to_string(), stripped };
        match docs.iter_mut().find(|(known, _)| known == id) {
            Some(slot) => slot.1 = doc,
            None => docs.push((id.to_string(), doc)),
        }
    }
    docs
}

/// `readUnityInspector`; `None` when the text is not a Unity text file (the app's error).
fn read_unity(text: &str) -> Option<Vec<Obj>> {
    if !text.starts_with("%YAML") || !text.contains("--- !u!") {
        return None;
    }
    let docs = unity_docs(text);
    let get: HashMap<&str, &Doc> = docs.iter().map(|(id, d)| (id.as_str(), d)).collect();
    let transform = |d: &Doc| (d.cls == "4" || d.cls == "224") && !d.stripped;
    let go_of_transform: HashMap<&str, String> =
        docs.iter().filter(|(_, d)| transform(d)).map(|(id, d)| (id.as_str(), unity_field(&d.body, "m_GameObject").and_then(|f| file_id(&f)).unwrap_or_else(|| "0".into()))).collect();
    let mut parent_of_go: HashMap<&str, &str> = HashMap::new();
    for (id, d) in docs.iter().filter(|(_, d)| transform(d)) {
        let father = unity_field(&d.body, "m_Father").and_then(|f| file_id(&f));
        if let (Some(go), Some(father)) = (go_of_transform.get(id.as_str()), father) {
            if father != "0" {
                if let Some(up) = go_of_transform.get(father.as_str()) {
                    parent_of_go.insert(go, up);
                }
            }
        }
    }
    let script_of = |d: &Doc| if d.cls == "114" { unity_field(&d.body, "m_Script").and_then(|f| guid(&f)) } else { None };
    let mut owned: HashSet<&str> = HashSet::new();
    let mut out = Vec::new();
    for (id, d) in docs.iter().filter(|(_, d)| d.cls == "1" && !d.stripped) {
        let mut comps = vec![Comp {
            target: id.clone(),
            kind: "GameObject".into(),
            script: None,
            script_path: None,
            fields: unity_fields(&d.body).into_iter().filter(|f| f.name != "m_Name").collect(),
        }];
        for c in component_ids(&d.body) {
            let Some((key, cd)) = get.get_key_value(c.as_str()).filter(|(_, cd)| !cd.stripped) else { continue };
            owned.insert(*key);
            comps.push(Comp { target: c.clone(), kind: unity_class(&cd.cls), script: script_of(cd), script_path: None, fields: unity_fields(&cd.body) });
        }
        let name = unity_field(&d.body, "m_Name").map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| format!("Object {id}"));
        owned.insert(id);
        out.push(Obj { id: id.clone(), name, parent: parent_of_go.get(id.as_str()).map(|p| p.to_string()), comps, prefab: None });
    }
    for (id, d) in docs.iter().filter(|(_, d)| d.cls == "1001") {
        owned.insert(id);
        let list = overrides(&d.body);
        let name = list.iter().find(|o| o.1 == "m_Name").map(|o| o.2.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| format!("Prefab {id}"));
        let source = unity_field(&d.body, "m_SourcePrefab").and_then(|f| guid(&f));
        let prefab = Prefab { source, overrides: list.into_iter().take(300).collect() };
        out.push(Obj { id: id.clone(), name, parent: None, comps: Vec::new(), prefab: Some(prefab) });
    }
    for (id, d) in &docs {
        if owned.contains(id.as_str()) || d.stripped || matches!(d.cls.as_str(), "4" | "224" | "1660057539") {
            continue;
        }
        if unity_field(&d.body, "m_GameObject").and_then(|f| file_id(&f)).is_some_and(|go| go != "0") {
            continue;
        }
        let kind = unity_class(&d.cls);
        let name = unity_field(&d.body, "m_Name").map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| kind.clone());
        out.push(Obj { id: id.clone(), name, parent: None, comps: vec![Comp { target: id.clone(), kind, script: script_of(d), script_path: None, fields: unity_fields(&d.body) }], prefab: None });
    }
    Some(out)
}

// ---------- Godot ----------

/// `\bkey="((?:[^"\\]|\\.)*)"`: the first quoted value of `key` in a section head.
fn attr(head: &str, key: &str) -> Option<String> {
    let pattern = format!("{key}=\"");
    let mut from = 0;
    while let Some(at) = head[from..].find(&pattern) {
        let start = from + at;
        from = start + 1;
        if head[..start].chars().next_back().is_some_and(is_word) {
            continue;
        }
        let body = &head[start + pattern.len()..];
        let mut chars = body.char_indices();
        while let Some((i, c)) = chars.next() {
            match c {
                '"' => return Some(body[..i].to_string()),
                '\\' if chars.next().is_none() => break,
                _ => {}
            }
        }
    }
    None
}

/// `ExtResource\("([^"]+)"\)` with `before` in front of it.
fn ext_ref<'a>(s: &'a str, before: &str) -> Option<&'a str> {
    let pattern = format!("{before}ExtResource(\"");
    let mut from = 0;
    while let Some(at) = s[from..].find(&pattern) {
        let rest = &s[from + at + pattern.len()..];
        if let Some(end) = rest.find('"') {
            if end > 0 && rest[end + 1..].starts_with(')') {
                return Some(&rest[..end]);
            }
        }
        from += at + 1;
    }
    None
}

/// `/^\[(\w+)\s*(.*)\]\s*$/`: the section's word and the rest of its head.
fn section(line: &str) -> Option<(&str, &str)> {
    let inner = line.trim_end().strip_suffix(']')?.strip_prefix('[')?;
    let kind = word(inner);
    (!kind.is_empty()).then(|| (kind, inner[kind.len()..].trim_start()))
}

struct Target {
    target: String,
    name: String,
    kind: String,
    parent: Option<String>,
    instance: Option<String>,
}

fn godot_target(kind: &str, head: &str) -> Option<Target> {
    match kind {
        "node" => {
            let name = attr(head, "name").unwrap_or_default();
            let parent = attr(head, "parent");
            let target = match parent.as_deref() {
                None => ".".to_string(),
                Some(".") => name.clone(),
                Some(p) => format!("{p}/{name}"),
            };
            let instance = ext_ref(head, "instance=");
            Some(Target { target, name, kind: attr(head, "type").unwrap_or_else(|| if instance.is_some() { "Instance" } else { "Node" }.into()), parent, instance: instance.map(str::to_string) })
        }
        "resource" => Some(Target { target: "resource".into(), name: "Resource".into(), kind: attr(head, "type").unwrap_or_else(|| "Resource".into()), parent: None, instance: None }),
        "sub_resource" => {
            let id = attr(head, "id").unwrap_or_default();
            let kind = attr(head, "type").unwrap_or_else(|| "SubResource".into());
            Some(Target { target: format!("sub:{id}"), name: format!("{kind} {id}"), kind, parent: None, instance: None })
        }
        _ => None,
    }
}

/// `/^"(?:[^"\\]|\\.)*"$/`.
fn quoted(v: &str) -> bool {
    let Some(inner) = v.strip_prefix('"').and_then(|r| r.strip_suffix('"')) else { return false };
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => return false,
            '\\' if chars.next().is_none() => return false,
            _ => {}
        }
    }
    true
}

/// `GODOT_CTOR`: a vector, colour or other constructor of numbers.
fn constructor(v: &str) -> bool {
    const NAMES: [&str; 16] = [
        "vector2", "vector3", "vector4", "vector2i", "vector3i", "vector4i", "color", "rect2", "rect2i", "quaternion", "plane", "aabb", "basis", "transform2d", "transform3d", "projection",
    ];
    let lower = v.to_lowercase();
    let Some((name, rest)) = lower.split_once('(') else { return false };
    let Some(inner) = rest.strip_suffix(')') else { return false };
    NAMES.contains(&name) && inner.chars().all(|c| c.is_whitespace() || matches!(c, '-' | '.' | ',' | 'e') || c.is_ascii_digit())
}

fn godot_editable(v: &str) -> bool {
    is_number(v) || v == "true" || v == "false" || (quoted(v) && units(v) <= 500) || constructor(v)
}

/// `readGodotInspector`; `None` when the text is not a Godot scene or resource.
fn read_godot(text: &str) -> Option<Vec<Obj>> {
    let is_head = |l: &str| ["[gd_scene", "[gd_resource"].iter().any(|h| l.strip_prefix(h).is_some_and(|r| !r.starts_with(is_word)));
    if !text.split('\n').any(is_head) {
        return None;
    }
    let mut ext: HashMap<String, String> = HashMap::new();
    let mut out: Vec<Obj> = Vec::new();
    let mut open = false;
    for line in lines_of(text) {
        if let Some((kind, head)) = section(line) {
            open = false;
            if kind == "ext_resource" {
                if let (Some(id), Some(path)) = (attr(head, "id").filter(|s| !s.is_empty()), attr(head, "path").filter(|s| !s.is_empty())) {
                    ext.insert(id, path);
                }
                continue;
            }
            let Some(t) = godot_target(kind, head) else { continue };
            let name = if t.target == "." && t.name.is_empty() { ".".to_string() } else { t.name.clone() };
            let prefab = t.instance.as_ref().map(|i| Prefab { source: ext.get(i).cloned(), overrides: Vec::new() });
            out.push(Obj { id: t.target.clone(), name, parent: t.parent, comps: vec![Comp { target: t.target, kind: t.kind, script: None, script_path: None, fields: Vec::new() }], prefab });
            open = true;
            continue;
        }
        let key = line.find(|c: char| !(is_word(c) || c == '/')).map_or(line, |n| &line[..n]);
        let Some(value) = line[key.len()..].trim_start().strip_prefix('=').filter(|_| open && !key.is_empty()) else { continue };
        let value = value.trim();
        let comp = &mut out.last_mut()?.comps[0];
        if key == "script" {
            if let Some(path) = ext_ref(value, "").and_then(|id| ext.get(id)) {
                comp.script_path = Some(path.clone());
            }
            continue;
        }
        let shown = if units(value) > 300 { format!("{}…", String::from_utf16_lossy(&value.encode_utf16().take(300).collect::<Vec<_>>())) } else { value.to_string() };
        comp.fields.push(Field { name: key.to_string(), value: shown, editable: godot_editable(value) });
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const UNITY: &str = "%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!1 &100\nGameObject:\n  m_ObjectHideFlags: 0\n  m_Component:\n  - component: {fileID: 101}\n  - component: {fileID: 102}\n  m_Name: Hero\n--- !u!4 &101\nTransform:\n  m_GameObject: {fileID: 100}\n  m_LocalPosition: {x: 1, y: 2.5, z: -3}\n  m_Father: {fileID: 0}\n  m_Children: []\n--- !u!114 &102\nMonoBehaviour:\n  m_GameObject: {fileID: 100}\n  m_Script: {fileID: 11500000, guid: 0123456789abcdef0123456789abcdef, type: 3}\n  speed: 4\n  label: hi there\n  items:\n  - a\n  - b\n--- !u!1 &200\nGameObject:\n  m_Component:\n  - component: {fileID: 201}\n--- !u!4 &201\nTransform:\n  m_GameObject: {fileID: 200}\n  m_Father: {fileID: 101}\n";

    #[test]
    fn unity_objects_components_and_values() {
        let objs = read_unity(UNITY).unwrap();
        assert_eq!(objs.len(), 2);
        assert_eq!((objs[0].id.as_str(), objs[0].name.as_str()), ("100", "Hero"));
        assert_eq!(objs[0].comps.iter().map(|c| c.kind.as_str()).collect::<Vec<_>>(), ["GameObject", "Transform", "MonoBehaviour"]);
        let pos = &objs[0].comps[1].fields;
        assert_eq!((pos[0].name.as_str(), pos[0].value.as_str(), pos[0].editable), ("m_LocalPosition", "{x: 1, y: 2.5, z: -3}", true));
        assert_eq!(pos.len(), 1, "hidden fields are left out");
        let script = &objs[0].comps[2];
        assert_eq!(script.script.as_deref(), Some("0123456789abcdef0123456789abcdef"));
        let shown: Vec<_> = script.fields.iter().map(|f| (f.name.as_str(), f.value.as_str(), f.editable)).collect();
        assert_eq!(shown, [("speed", "4", true), ("label", "hi there", true), ("items", "[2]", false)]);
        assert_eq!((objs[1].name.as_str(), objs[1].parent.as_deref()), ("Object 200", Some("100")));
    }

    #[test]
    fn unity_prefab_overrides() {
        let text = "%YAML 1.1\n--- !u!1001 &5\nPrefabInstance:\n  m_Modification:\n    m_Modifications:\n    - target: {fileID: 4, guid: abc, type: 3}\n      propertyPath: m_Name\n      value: Door\n      objectReference: {fileID: 0}\n  m_SourcePrefab: {fileID: 100100000, guid: 0123456789abcdef0123456789abcdef, type: 3}\n";
        let objs = read_unity(text).unwrap();
        let prefab = objs[0].prefab.as_ref().unwrap();
        assert_eq!(objs[0].name, "Door");
        assert_eq!(prefab.source.as_deref(), Some("0123456789abcdef0123456789abcdef"));
        assert_eq!(prefab.overrides, [("4".to_string(), "m_Name".to_string(), "Door".to_string())]);
    }

    #[test]
    fn unity_text_that_is_not_yaml_is_refused() {
        assert!(read_unity("hello").is_none());
        assert!(read_unity("%YAML 1.1\nnothing").is_none());
    }

    #[test]
    fn godot_nodes_values_and_instances() {
        let text = "[gd_scene load_steps=2 format=3]\n\n[ext_resource type=\"Script\" path=\"res://a.gd\" id=\"1_x\"]\n[ext_resource type=\"PackedScene\" path=\"res://b.tscn\" id=\"2_y\"]\n\n[node name=\"Root\" type=\"Node2D\"]\nscript = ExtResource(\"1_x\")\nposition = Vector2(1, 2.5)\nvisible = false\nlabel = \"hi\"\nmeta = {\n}\n\n[node name=\"Door\" parent=\".\" instance=ExtResource(\"2_y\")]\nz_index = 3\n\n[node name=\"Leaf\" type=\"Sprite2D\" parent=\"Door\"]\n";
        let objs = read_godot(text).unwrap();
        assert_eq!(objs.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), [".", "Door", "Door/Leaf"]);
        assert_eq!(objs[0].comps[0].script_path.as_deref(), Some("res://a.gd"));
        let fields: Vec<_> = objs[0].comps[0].fields.iter().map(|f| (f.name.as_str(), f.value.as_str(), f.editable)).collect();
        assert_eq!(fields, [("position", "Vector2(1, 2.5)", true), ("visible", "false", true), ("label", "\"hi\"", true), ("meta", "{", false)]);
        assert_eq!(objs[1].comps[0].kind, "Instance");
        assert_eq!(objs[1].prefab.as_ref().unwrap().source.as_deref(), Some("res://b.tscn"));
        assert_eq!(objs[2].parent.as_deref(), Some("Door"));
    }

    #[test]
    fn godot_text_that_is_not_a_scene_is_refused() {
        assert!(read_godot("[node name=\"x\"]").is_none());
    }

    #[test]
    fn values_that_can_be_changed() {
        for yes in ["1", "-2.5", "1e5", "true", "\"a\\\"b\"", "Color(1, 0, 0, 1)", "vector2i(1,2)"] {
            assert!(godot_editable(yes), "{yes}");
        }
        for no in ["1.", "\"a", "\"a\\\"", "Vector2(a)", "ExtResource(\"1\")", "[1]"] {
            assert!(!godot_editable(no), "{no}");
        }
    }
}
