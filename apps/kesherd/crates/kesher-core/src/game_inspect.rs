//! The Unity YAML and Godot `.tscn` readers, ported from `packages/core/src/game-inspector.ts`
//! (`readUnityInspector`, `readGodotInspector`). Library only: no route calls it yet.
//!
//! The TypeScript uses regular expressions; there is no regex crate here, so each pattern is written out by hand and
//! keeps the same quirks (for instance a Unity `value:` with nothing after it takes the next line's text).

use std::collections::{HashMap, HashSet};

/// One property value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InspectorField {
    pub name: String,
    pub value: String,
    pub editable: bool,
}

/// One component (Unity) or one node's own properties (Godot).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InspectorComponent {
    pub target: String,
    pub kind: String,
    /// A Unity script's GUID.
    pub script: Option<String>,
    /// A Godot node's script (`res://…`).
    pub script_path: Option<String>,
    pub fields: Vec<InspectorField>,
}

/// One value changed on a placed prefab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrefabOverride {
    pub target: String,
    pub name: String,
    pub value: String,
}

/// A placed prefab (Unity) or an instanced scene (Godot).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrefabInfo {
    pub source: Option<String>,
    pub overrides: Vec<PrefabOverride>,
}

/// One object: a GameObject, a placed prefab, a Godot node, or an asset's own data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InspectorObject {
    pub id: String,
    pub name: String,
    pub parent: Option<String>,
    pub components: Vec<InspectorComponent>,
    pub prefab: Option<PrefabInfo>,
}

/// Unity's component class ids, by name (`COMPONENTS` in unity-scene.ts, then `MORE_CLASSES`).
const CLASSES: &[(&str, &str)] = &[
    ("20", "Camera"), ("23", "MeshRenderer"), ("33", "MeshFilter"), ("50", "Rigidbody2D"), ("54", "Rigidbody"),
    ("58", "CircleCollider2D"), ("60", "PolygonCollider2D"), ("61", "BoxCollider2D"), ("64", "MeshCollider"),
    ("65", "BoxCollider"), ("70", "CapsuleCollider2D"), ("81", "AudioListener"), ("82", "AudioSource"),
    ("95", "Animator"), ("108", "Light"), ("135", "SphereCollider"), ("136", "CapsuleCollider"),
    ("137", "SkinnedMeshRenderer"), ("143", "CharacterController"), ("195", "NavMeshAgent"),
    ("198", "ParticleSystem"), ("212", "SpriteRenderer"), ("222", "CanvasRenderer"), ("223", "Canvas"),
    ("156049354", "Grid"), ("483693784", "TilemapRenderer"), ("1839735485", "Tilemap"),
    ("1", "GameObject"), ("4", "Transform"), ("21", "Material"), ("114", "MonoBehaviour"),
    ("224", "RectTransform"), ("1001", "PrefabInstance"), ("1660057539", "SceneRoots"),
];

/// Unity's bookkeeping fields: never shown.
const HIDDEN: &[&str] = &[
    "m_ObjectHideFlags", "m_CorrespondingSourceObject", "m_PrefabInstance", "m_PrefabAsset", "m_GameObject",
    "serializedVersion", "m_EditorHideFlags", "m_EditorClassIdentifier", "m_Script", "m_Children", "m_Father",
    "m_Component", "m_Modification", "m_SourcePrefab",
];

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// JavaScript's `.length`: UTF-16 units.
fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `/^-?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i`
fn is_number(s: &str) -> bool {
    let b = s.as_bytes();
    let digits = |mut i: usize| {
        let start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        (i, i > start)
    };
    let mut i = 0;
    if i < b.len() && b[i] == b'-' {
        i += 1;
    }
    let (n, ok) = digits(i);
    if !ok {
        return false;
    }
    i = n;
    if i < b.len() && b[i] == b'.' {
        let (n, ok) = digits(i + 1);
        if !ok {
            return false;
        }
        i = n;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'-' || b[i] == b'+') {
            i += 1;
        }
        let (n, ok) = digits(i);
        if !ok {
            return false;
        }
        i = n;
    }
    i == b.len()
}

/// `/^\{[^{}\n]*\}$/`
fn is_inline(s: &str) -> bool {
    s.len() >= 2 && s.starts_with('{') && s.ends_with('}') && !s[1..s.len() - 1].contains(['{', '}', '\n'])
}

/// The text after `\s*` up to the end of its line (`\s*(.*)$` in multiline mode).
fn rest_of_line(s: &str) -> &str {
    let s = s.trim_start();
    &s[..s.find(['\n', '\r']).unwrap_or(s.len())]
}

/// `new RegExp("^ {2}k:\\s*(.*)$", "m").exec(body)?.[1]`
fn field(body: &str, k: &str) -> Option<String> {
    let prefix = format!("  {k}:");
    let mut start = 0;
    loop {
        if let Some(rest) = body[start..].strip_prefix(prefix.as_str()) {
            return Some(rest_of_line(rest).to_string());
        }
        start += body[start..].find('\n')? + 1;
    }
}

/// `-?\d+` at the start of `s`.
fn int_at(s: &str) -> Option<&str> {
    let b = s.as_bytes();
    let mut i = usize::from(b.first() == Some(&b'-'));
    let from = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    (i > from).then(|| &s[..i])
}

/// `/fileID:\s*(-?\d+)/.exec(s)?.[1]`
fn file_id(s: Option<&str>) -> Option<String> {
    let s = s?;
    s.match_indices("fileID:").find_map(|(i, m)| int_at(s[i + m.len()..].trim_start()).map(str::to_string))
}

/// `/guid:\s*([0-9a-f]{32})/.exec(s)?.[1]`
fn guid(s: Option<&str>) -> Option<String> {
    let s = s?;
    s.match_indices("guid:").find_map(|(i, m)| {
        let r = s[i + m.len()..].trim_start();
        let g = r.get(..32)?;
        g.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)).then(|| g.to_string())
    })
}

fn type_of(cls: &str) -> String {
    CLASSES.iter().find(|(k, _)| *k == cls).map_or_else(|| format!("Class {cls}"), |(_, v)| v.to_string())
}

/// Whether a Unity YAML value is one line that can be changed safely (no reference, no list).
fn unity_editable(value: &str) -> bool {
    if value.contains("fileID:") {
        return false;
    }
    if is_inline(value) {
        return true;
    }
    !value.starts_with(['[', '|', '>']) && js_len(value) <= 500
}

/// The fields of one Unity YAML document (its lines at the first level of the object).
fn unity_fields(doc: &str) -> Vec<InspectorField> {
    let lines: Vec<&str> = doc.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let mut out = Vec::new();
    let mut i = 1;
    while i < lines.len() {
        let line = lines[i];
        i += 1;
        let Some(rest) = line.strip_prefix("  ") else { continue };
        let n = rest.find(|c: char| !is_word(c)).unwrap_or(rest.len());
        if n == 0 {
            continue;
        }
        let name = &rest[..n];
        let Some(after) = rest[n..].strip_prefix(':') else { continue };
        let value = if after.is_empty() {
            ""
        } else if let Some(v) = after.strip_prefix(' ') {
            v.trim()
        } else {
            continue;
        };
        if HIDDEN.contains(&name) {
            continue;
        }
        if value.is_empty() {
            // A block below (a list or a map): shown in short, not editable.
            let mut items = 0;
            while i < lines.len() && (lines[i].starts_with("   ") || lines[i].starts_with("  - ")) {
                if lines[i].starts_with("  - ") {
                    items += 1;
                }
                i += 1;
            }
            let shown = if items > 0 { format!("[{items}]") } else { "{…}".to_string() };
            out.push(InspectorField { name: name.to_string(), value: shown, editable: false });
            continue;
        }
        out.push(InspectorField { name: name.to_string(), value: value.to_string(), editable: unity_editable(value) });
    }
    out
}

struct Doc<'a> {
    cls: &'a str,
    body: &'a str,
    stripped: bool,
}

/// The documents after each line-start `--- !u!`, keyed by file id, in first-seen order (a repeated id keeps its place).
fn unity_docs(text: &str) -> Vec<(String, Doc<'_>)> {
    const MARK: &str = "--- !u!";
    let mut starts = Vec::new();
    let mut pos = 0;
    loop {
        if text[pos..].starts_with(MARK) {
            starts.push(pos);
        }
        match text[pos..].find('\n') {
            Some(i) => pos += i + 1,
            None => break,
        }
    }
    let mut docs: Vec<(String, Doc)> = Vec::new();
    for (n, &s) in starts.iter().enumerate() {
        let end = starts.get(n + 1).copied().unwrap_or(text.len());
        let body = &text[s + MARK.len()..end];
        let cls_len = body.bytes().take_while(u8::is_ascii_digit).count();
        let Some(rest) = body[cls_len..].strip_prefix(" &") else { continue };
        if cls_len == 0 {
            continue;
        }
        let Some(id) = int_at(rest) else { continue };
        let stripped = rest[id.len()..].starts_with(" stripped");
        let doc = Doc { cls: &body[..cls_len], body, stripped };
        match docs.iter().position(|(k, _)| k == id) {
            Some(at) => docs[at].1 = doc,
            None => docs.push((id.to_string(), doc)),
        }
    }
    docs
}

/// The file ids in `- component: {fileID: N` runs.
fn component_ids(body: &str) -> Vec<String> {
    const KEY: &str = "- component:";
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(i) = body[at..].find(KEY) {
        let from = at + i;
        let rest = body[from + KEY.len()..].trim_start();
        let id = rest
            .strip_prefix("{fileID:")
            .and_then(|r| int_at(r.trim_start()).map(|id| (id, r.trim_start().as_ptr() as usize - body.as_ptr() as usize + id.len())));
        match id {
            Some((id, end)) => {
                out.push(id.to_string());
                at = end;
            }
            None => at = from + 1,
        }
    }
    out
}

/// The `- target: {…}` / `propertyPath:` / `value:` triples of a placed prefab.
fn prefab_overrides(body: &str) -> Vec<PrefabOverride> {
    const KEY: &str = "- target:";
    // `\s*\n\s*` then `word`: the blank run must hold a newline.
    fn after_break<'a>(s: &'a str, word: &str) -> Option<&'a str> {
        let rest = s.trim_start();
        s[..s.len() - rest.len()].contains('\n').then_some(())?;
        rest.strip_prefix(word)
    }
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(i) = body[at..].find(KEY) {
        let from = at + i;
        at = from + 1;
        let rest = body[from + KEY.len()..].trim_start();
        if !rest.starts_with('{') {
            continue;
        }
        let Some(close) = rest.find('}') else { continue };
        let target = &rest[..=close];
        let Some(rest) = after_break(&rest[close + 1..], "propertyPath:") else { continue };
        let rest = rest.trim_start();
        let n = rest.find(char::is_whitespace).unwrap_or(rest.len());
        if n == 0 {
            continue;
        }
        let name = &rest[..n];
        let Some(rest) = after_break(&rest[n..], "value:") else { continue };
        let value = rest_of_line(rest);
        out.push(PrefabOverride { target: file_id(Some(target)).unwrap_or_else(|| "0".into()), name: name.to_string(), value: value.trim().to_string() });
        at = rest.as_ptr() as usize - body.as_ptr() as usize + rest.len() - rest.trim_start().len() + value.len();
    }
    out
}

/// The objects of a Unity text asset: GameObjects with their components and values, placed prefabs with their
/// overrides, and (for .asset / .mat) the asset's own objects.
///
/// # Errors
/// When the text is not Unity's Force Text YAML.
pub fn read_unity_inspector(text: &str) -> Result<Vec<InspectorObject>, String> {
    if !text.starts_with("%YAML") || !text.contains("--- !u!") {
        return Err("This is not a Unity file saved as text (Edit → Project Settings → Editor → Asset Serialization: Force Text).".into());
    }
    let docs = unity_docs(text);
    let by_id: HashMap<&str, &Doc> = docs.iter().map(|(k, d)| (k.as_str(), d)).collect();
    let is_transform = |d: &Doc| (d.cls == "4" || d.cls == "224") && !d.stripped;
    let mut owned: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    // Transform id → its GameObject, for the parents.
    let mut go_of_transform: HashMap<&str, String> = HashMap::new();
    for (id, d) in &docs {
        if is_transform(d) {
            go_of_transform.insert(id, file_id(field(d.body, "m_GameObject").as_deref()).unwrap_or_else(|| "0".into()));
        }
    }
    let mut parent_of_go: HashMap<String, String> = HashMap::new();
    for (id, d) in &docs {
        if !is_transform(d) {
            continue;
        }
        let father = file_id(field(d.body, "m_Father").as_deref());
        if let (Some(go), Some(father)) = (go_of_transform.get(id.as_str()), father) {
            if father != "0" {
                if let Some(pgo) = go_of_transform.get(father.as_str()) {
                    parent_of_go.insert(go.clone(), pgo.clone());
                }
            }
        }
    }
    for (id, d) in &docs {
        if d.cls != "1" || d.stripped {
            continue;
        }
        let mut components = Vec::new();
        for c in component_ids(d.body) {
            let Some(cd) = by_id.get(c.as_str()) else { continue };
            if cd.stripped {
                continue;
            }
            owned.insert(c.clone());
            let script = if cd.cls == "114" { guid(field(cd.body, "m_Script").as_deref()) } else { None };
            components.push(InspectorComponent { target: c, kind: type_of(cd.cls), script, script_path: None, fields: unity_fields(cd.body) });
        }
        let name = field(d.body, "m_Name").unwrap_or_default().trim().to_string();
        let own_fields = unity_fields(d.body).into_iter().filter(|f| f.name != "m_Name").collect();
        let mut all = vec![InspectorComponent { target: id.clone(), kind: "GameObject".into(), script: None, script_path: None, fields: own_fields }];
        all.append(&mut components);
        owned.insert(id.clone());
        out.push(InspectorObject {
            id: id.clone(),
            name: if name.is_empty() { format!("Object {id}") } else { name },
            parent: parent_of_go.get(id).cloned(),
            components: all,
            prefab: None,
        });
    }
    for (id, d) in &docs {
        if d.cls != "1001" {
            continue;
        }
        owned.insert(id.clone());
        let mut overrides = prefab_overrides(d.body);
        let name = overrides.iter().find(|o| o.name == "m_Name").map(|o| o.value.clone()).unwrap_or_default();
        let source = guid(field(d.body, "m_SourcePrefab").as_deref());
        overrides.truncate(300);
        out.push(InspectorObject {
            id: id.clone(),
            name: if name.is_empty() { format!("Prefab {id}") } else { name },
            parent: None,
            components: Vec::new(),
            prefab: Some(PrefabInfo { source, overrides }),
        });
    }
    // An asset's own data (a ScriptableObject, a material, settings): documents that belong to no GameObject.
    for (id, d) in &docs {
        if owned.contains(id.as_str()) || d.stripped || matches!(d.cls, "4" | "224" | "1660057539") {
            continue;
        }
        if file_id(field(d.body, "m_GameObject").as_deref()).is_some_and(|g| g != "0") {
            continue;
        }
        let script = if d.cls == "114" { guid(field(d.body, "m_Script").as_deref()) } else { None };
        let name = field(d.body, "m_Name").unwrap_or_default().trim().to_string();
        out.push(InspectorObject {
            id: id.clone(),
            name: if name.is_empty() { type_of(d.cls) } else { name },
            parent: None,
            components: vec![InspectorComponent { target: id.clone(), kind: type_of(d.cls), script, script_path: None, fields: unity_fields(d.body) }],
            prefab: None,
        });
    }
    Ok(out)
}

// ---------- Godot ----------

/// `/^"(?:[^"\\]|\\.)*"$/`
fn is_quoted(v: &str) -> bool {
    let c: Vec<char> = v.chars().collect();
    let n = c.len();
    if n < 2 || c[0] != '"' || c[n - 1] != '"' {
        return false;
    }
    let mut i = 1;
    while i < n - 1 {
        match c[i] {
            '"' => return false,
            '\\' => {
                if i + 1 >= n - 1 || c[i + 1] == '\n' {
                    return false;
                }
                i += 2;
            }
            _ => i += 1,
        }
    }
    true
}

/// `GODOT_CTOR`: `Vector3(1, 2, 3)`, `Color(…)` and the like, case-insensitive.
fn is_ctor(v: &str) -> bool {
    const NAMES: &[&str] = &[
        "vector2", "vector3", "vector4", "vector2i", "vector3i", "vector4i", "color", "rect2", "rect2i", "quaternion",
        "plane", "aabb", "basis", "transform2d", "transform3d", "projection",
    ];
    let Some(open) = v.find('(') else { return false };
    let Some(args) = v[open + 1..].strip_suffix(')') else { return false };
    NAMES.contains(&v[..open].to_ascii_lowercase().as_str())
        && args.chars().all(|c| c.is_ascii_digit() || matches!(c, '-' | '.' | ',' | 'e' | 'E') || c.is_whitespace())
}

/// Whether a Godot value can be changed here: a number, true/false, a "text", or a vector/colour of numbers.
fn godot_editable(v: &str) -> bool {
    is_number(v) || v == "true" || v == "false" || (is_quoted(v) && js_len(v) <= 500) || is_ctor(v)
}

/// `new RegExp('\\bkey="((?:[^"\\\\]|\\\\.)*)"').exec(head)?.[1]`
fn attr(head: &str, key: &str) -> Option<String> {
    let pat = format!("{key}=\"");
    head.match_indices(pat.as_str()).find_map(|(i, m)| {
        if head[..i].chars().next_back().is_some_and(is_word) {
            return None;
        }
        let mut out = String::new();
        let mut it = head[i + m.len()..].chars();
        while let Some(c) = it.next() {
            match c {
                '"' => return Some(out),
                '\\' => {
                    let e = it.next().filter(|&e| e != '\n')?;
                    out.push('\\');
                    out.push(e);
                }
                _ => out.push(c),
            }
        }
        None
    })
}

/// `/^\[(\w+)\s*(.*)\]\s*$/`: the section kind and the text inside the brackets after it.
fn section_head(line: &str) -> Option<(&str, &str)> {
    let inner = line.strip_prefix('[')?.trim_end().strip_suffix(']')?;
    let n = inner.find(|c: char| !is_word(c)).unwrap_or(inner.len());
    (n > 0).then(|| (&inner[..n], inner[n..].trim_start()))
}

struct GodotTarget {
    target: String,
    name: String,
    kind: String,
    parent: Option<String>,
    instance: Option<String>,
}

/// The target of a section ("node path", "resource", "sub:<id>"), or None for sections without values to show.
fn godot_target(kind: &str, head: &str) -> Option<GodotTarget> {
    match kind {
        "node" => {
            let name = attr(head, "name").unwrap_or_default();
            let parent = attr(head, "parent");
            let target = match parent.as_deref() {
                None => ".".to_string(),
                Some(".") => name.clone(),
                Some(p) => format!("{p}/{name}"),
            };
            let instance = head.match_indices("instance=ExtResource(\"").find_map(|(i, m)| {
                let r = &head[i + m.len()..];
                let id = &r[..r.find('"')?];
                (!id.is_empty() && r[id.len()..].starts_with("\")")).then(|| id.to_string())
            });
            let default = if instance.is_some() { "Instance" } else { "Node" };
            Some(GodotTarget { target, name, kind: attr(head, "type").unwrap_or_else(|| default.into()), parent, instance })
        }
        "resource" => Some(GodotTarget { target: "resource".into(), name: "Resource".into(), kind: attr(head, "type").unwrap_or_else(|| "Resource".into()), parent: None, instance: None }),
        "sub_resource" => {
            let id = attr(head, "id").unwrap_or_default();
            let kind = attr(head, "type").unwrap_or_else(|| "SubResource".into());
            Some(GodotTarget { target: format!("sub:{id}"), name: format!("{kind} {id}"), kind, parent: None, instance: None })
        }
        _ => None,
    }
}

/// `/ExtResource\("([^"]+)"\)/.exec(s)?.[1]`
fn ext_resource_id(s: &str) -> Option<&str> {
    s.match_indices("ExtResource(\"").find_map(|(i, m)| {
        let r = &s[i + m.len()..];
        let id = &r[..r.find('"')?];
        (!id.is_empty() && r[id.len()..].starts_with("\")")).then_some(id)
    })
}

/// The nodes and resources of a Godot .tscn or .tres, with their saved values (Godot saves only the ones changed from
/// the default).
///
/// # Errors
/// When the text is not a Godot scene or resource.
pub fn read_godot_inspector(text: &str) -> Result<Vec<InspectorObject>, String> {
    let is_godot = text.split('\n').any(|l| {
        l.strip_prefix("[gd_scene").or_else(|| l.strip_prefix("[gd_resource")).is_some_and(|r| !r.starts_with(is_word))
    });
    if !is_godot {
        return Err("This is not a Godot scene or resource (.tscn, .tres).".into());
    }
    let mut ext: HashMap<String, String> = HashMap::new();
    let mut out: Vec<InspectorObject> = Vec::new();
    let mut open = false;
    for raw in text.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if let Some((kind, head)) = section_head(line) {
            open = false;
            if kind == "ext_resource" {
                if let (Some(id), Some(path)) = (attr(head, "id"), attr(head, "path")) {
                    if !id.is_empty() && !path.is_empty() {
                        ext.insert(id, path);
                    }
                }
                continue;
            }
            let Some(t) = godot_target(kind, head) else { continue };
            let name = if t.target == "." && t.name.is_empty() { ".".to_string() } else { t.name.clone() };
            let prefab = t.instance.as_ref().map(|i| PrefabInfo { source: ext.get(i).cloned(), overrides: Vec::new() });
            out.push(InspectorObject {
                id: t.target.clone(),
                name,
                parent: t.parent,
                components: vec![InspectorComponent { target: t.target, kind: t.kind, script: None, script_path: None, fields: Vec::new() }],
                prefab,
            });
            open = true;
            continue;
        }
        // `/^([\w/]+)\s*=\s*(.*)$/`
        let key_len = line.find(|c: char| !is_word(c) && c != '/').unwrap_or(line.len());
        if !open || key_len == 0 {
            continue;
        }
        let Some(val) = line[key_len..].trim_start().strip_prefix('=') else { continue };
        let key = &line[..key_len];
        let cur = out.last_mut().expect("a section is open");
        let comp = &mut cur.components[0];
        if key == "script" {
            if let Some(path) = ext_resource_id(val).and_then(|id| ext.get(id)) {
                comp.script_path = Some(path.clone());
            }
            continue;
        }
        // A multi-line value (an array or a dictionary over lines) is shown by its first line, not editable.
        let value = val.trim();
        let shown = if js_len(value) > 300 {
            let units: Vec<u16> = value.encode_utf16().take(300).collect();
            format!("{}…", String::from_utf16_lossy(&units))
        } else {
            value.to_string()
        };
        comp.fields.push(InspectorField { name: key.to_string(), value: shown, editable: godot_editable(value) });
    }
    Ok(out)
}
