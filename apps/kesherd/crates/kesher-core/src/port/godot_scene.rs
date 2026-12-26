//! `GET /api/godot/scene` and `/api/godot/asset` (K70), as `godotSceneOf` and `godotAssetOf`
//! (packages/core/src/routes/godot-scene.ts) with `readTscn` (tscn.ts) read a project; read-only. Change both sides
//! together. Errors, unusual paths and number spellings are left to the app.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{mtime_ms, read_text};

use super::project_facts::normal;
use super::{inside_file, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/godot/scene", handle: |req, host| scene(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/godot/asset", handle: |req, host| asset(req, host).unwrap_or_else(Response::declined) },
];

/// The largest scene read here (the app reads bigger ones), and the most of them and of nodes for one answer.
const MAX_SCENE: u64 = 16 * 1024 * 1024;
const MAX_READS: u64 = 200;
const MAX_TEXT: u64 = 64 * 1024 * 1024;
const MAX_NODES: usize = 20_000;
const MAX_ASSET: u64 = 150 * 1024 * 1024;

fn project(req: &Request<'_>) -> Option<PathBuf> {
    let dir = PathBuf::from(normal(&req.query("project").ok()??)?);
    (dir.is_absolute() && dir.join("project.godot").is_file()).then_some(dir)
}

fn ends(name: &str, kinds: &[&str]) -> bool {
    let lower = name.to_ascii_lowercase();
    kinds.iter().any(|kind| lower.ends_with(kind))
}

pub(super) fn asset(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let dir = project(req)?;
    let asked = req.query("path").ok()??;
    let rel = asked.strip_prefix("res://").unwrap_or(&asked);
    if !ends(rel, &[".glb", ".gltf", ".png", ".jpg", ".jpeg", ".webp", ".svg"]) {
        return None;
    }
    let (real, meta) = inside_file(&dir, rel)?;
    let kind = if ends(rel, &[".glb"]) {
        "model/gltf-binary"
    } else if ends(rel, &[".gltf"]) {
        "model/gltf+json"
    } else {
        "application/octet-stream"
    };
    (meta.len() <= MAX_ASSET).then(|| Response::file(real, kind, Some("attachment".into())))
}

pub(super) fn scene(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let dir = project(req)?;
    let asked = req.query("scene").ok()??;
    let rel = asked.strip_prefix("res://").unwrap_or(&asked);
    if !ends(rel, &[".tscn"]) {
        return None;
    }
    let (real, meta) = inside_file(&dir, rel)?;
    let text = read_text(&real, MAX_SCENE)?;
    let mut budget = Budget { reads: 0, text: 0, nodes: 0 };
    let nodes = expand(&dir, read_tscn(&text)?, 0, &mut budget)?;
    let nodes = nodes.into_iter().map(|n| Json::Obj(n.0)).collect();
    Some(Response::ok(&Json::Obj(vec![("nodes".into(), Json::Arr(nodes)), ("mtime".into(), Json::number(mtime_ms(&meta)?))])))
}

/// What one answer has read so far.
struct Budget {
    reads: u64,
    text: u64,
    nodes: usize,
}

/// A node as the app's object: its members in the order they were first set, which is the order they are written in.
#[derive(Debug, Default, Clone)]
struct Node(Vec<(String, Json)>);

impl Node {
    fn get(&self, key: &str) -> Option<&Json> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    fn text(&self, key: &str) -> Option<&str> {
        self.get(key).and_then(Json::as_str)
    }

    fn set(&mut self, key: &str, value: Json) {
        match self.0.iter_mut().find(|(k, _)| k == key) {
            Some((_, old)) => *old = value,
            None => self.0.push((key.into(), value)),
        }
    }
}

/// `expand`: the nodes of placed scenes, under the node that places them, two levels deep.
fn expand(dir: &Path, nodes: Vec<Node>, depth: usize, budget: &mut Budget) -> Option<Vec<Node>> {
    let mut out = Vec::new();
    for mut node in nodes {
        let placed = node.text("scene").filter(|s| !s.is_empty() && depth < 2).map(str::to_string);
        let mut inner = match placed {
            Some(path) => placed_scene(dir, &path, depth, budget)?,
            None => Vec::new(),
        }
        .into_iter();
        if let Some(root) = inner.next() {
            if node.get("shape").is_none() && node.get("model").is_none() {
                if let Some(shape) = root.get("shape") {
                    node.set("shape", shape.clone());
                }
                if let Some(model) = root.get("model") {
                    node.set("model", model.clone());
                }
            }
        }
        let parent = node.text("path")?.to_string();
        budget.nodes += 1;
        out.push(node);
        for mut child in inner {
            let path = format!("{parent}/{}", child.text("path")?);
            child.set("path", Json::text(path));
            child.set("inner", Json::Bool(true));
            budget.nodes += 1;
            out.push(child);
        }
        if budget.nodes > MAX_NODES {
            return None;
        }
    }
    Some(out)
}

/// A placed scene's nodes: none when it is missing, not a scene or leads outside (the node stays a box, as in the app);
/// `None` for what the app might read otherwise.
fn placed_scene(dir: &Path, asked: &str, depth: usize, budget: &mut Budget) -> Option<Vec<Node>> {
    let rel = asked.strip_prefix("res://")?;
    let plain = |part: &str| !matches!(part, "" | "." | "..") && !part.ends_with(['.', ' ']) && !part.contains(['\\', ':', '\0']);
    if !rel.split('/').all(plain) || !ends(rel, &[".tscn"]) {
        return None;
    }
    let Some((real, meta)) = inside_file(dir, rel) else {
        // Missing, a folder, or a link that leads out: the app keeps the box too.
        return Some(Vec::new());
    };
    budget.reads += 1;
    budget.text += meta.len();
    if budget.reads > MAX_READS || budget.text > MAX_TEXT {
        return None;
    }
    let text = read_text(&real, MAX_SCENE)?;
    if !text.lines().any(is_header) {
        return Some(Vec::new());
    }
    let nodes = read_tscn(&text)?;
    // Counted before going deeper, so that scenes placing scenes cannot grow without end.
    if budget.nodes + nodes.len() > MAX_NODES {
        return None;
    }
    expand(dir, nodes, depth + 1, budget)
}

/// JavaScript's `\s`.
fn space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

/// JavaScript's `\w`.
fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `^\[gd_scene\b[^\]]*format=3`, on one line.
fn is_header(line: &str) -> bool {
    let Some(rest) = line.strip_prefix("[gd_scene") else { return false };
    !rest.starts_with(word) && rest.split(']').next().is_some_and(|head| head.contains("format=3"))
}

/// `[tag attributes]`.
fn section(line: &str) -> Option<(&str, &str)> {
    let inner = line.trim_end_matches(space).strip_prefix('[')?.strip_suffix(']')?;
    let end = inner.find(|c| !word(c)).unwrap_or(inner.len());
    (end > 0).then(|| (&inner[..end], inner[end..].trim_start_matches(space)))
}

/// `key = value`.
fn key_value(line: &str) -> Option<(&str, &str)> {
    let end = line.find(|c| !word(c)).unwrap_or(line.len());
    let value = line[end..].trim_start_matches(space).strip_prefix('=')?;
    (end > 0).then(|| (&line[..end], value.trim_start_matches(space)))
}

/// An attribute of a section's head: `true` with the text between quotes, `false` with an unquoted one.
fn attr<'a>(head: &'a str, key: &str) -> Option<(bool, &'a str)> {
    let wanted = format!("{key}=");
    head.match_indices(&wanted).filter(|(at, _)| !head[..*at].ends_with(word)).find_map(|(at, _)| {
        let value = &head[at + wanted.len()..];
        if let Some(quoted) = value.strip_prefix('"') {
            let mut escaped = false;
            for (i, c) in quoted.char_indices() {
                match c {
                    _ if escaped => escaped = false,
                    '\\' => escaped = true,
                    '"' => return Some((true, &quoted[..i])),
                    _ => {}
                }
            }
        }
        let end = value.find(|c| space(c) || c == ']').unwrap_or(value.len());
        (end > 0).then(|| (false, &value[..end]))
    })
}

fn quoted<'a>(head: &'a str, key: &str) -> Option<&'a str> {
    attr(head, key).filter(|a| a.0).map(|a| a.1)
}

/// `<before>"([^"]+)"\)`: the id of the first such reference.
fn reference<'a>(text: &'a str, before: &str) -> Option<&'a str> {
    let open = format!("{before}(\"");
    text.match_indices(&open).find_map(|(at, _)| {
        let rest = &text[at + open.len()..];
        let end = rest.find('"')?;
        (end > 0 && rest[end..].starts_with("\")")).then(|| &rest[..end])
    })
}

/// How many digits start `b`.
fn digits(b: &[u8]) -> usize {
    b.iter().take_while(|c| c.is_ascii_digit()).count()
}

/// The numbers after the first `(`: every `-?\d+(\.\d+)?(e[-+]?\d+)?`.
fn numbers(text: &str) -> Option<Vec<f64>> {
    let text = &text[text.find('(').map_or(0, |i| i + 1)..];
    let b = text.as_bytes();
    let (mut out, mut i) = (Vec::new(), 0);
    while i < b.len() {
        let start = i;
        let mut end = i + usize::from(b[i] == b'-');
        let whole = digits(&b[end..]);
        if whole == 0 {
            i += 1;
            continue;
        }
        end += whole;
        if b.get(end) == Some(&b'.') && digits(&b[end + 1..]) > 0 {
            end += 1 + digits(&b[end + 1..]);
        }
        if matches!(b.get(end), Some(b'e' | b'E')) {
            let sign = usize::from(matches!(b.get(end + 1), Some(b'-' | b'+')));
            let exponent = digits(&b[end + 1 + sign..]);
            if exponent > 0 {
                end += 1 + sign + exponent;
            }
        }
        out.push(text[start..end].parse().ok()?);
        i = end;
    }
    Some(out)
}

/// `Number(text)` for a plain decimal; `None` for any other spelling.
fn number(text: &str) -> Option<f64> {
    let plain = numbers(&format!("({text}"))?;
    let b = text.strip_prefix('-').unwrap_or(text);
    let shaped = b.bytes().all(|c| c.is_ascii_digit() || b".eE+-".contains(&c));
    (plain.len() == 1 && shaped).then(|| text.parse().ok()).flatten()
}

fn list(values: &[f64]) -> Json {
    Json::Arr(values.iter().map(|&x| Json::number(x)).collect())
}

type Props<'a> = HashMap<&'a str, &'a str>;

/// `shapeOf`: a built-in mesh's sizes. The outer `None` leaves the scene to the app.
fn shape_of(kind: &str, props: &Props<'_>) -> Option<Option<Json>> {
    let num = |key: &str, or: f64| props.get(key).map_or(Some(or), |v| number(v)).map(Json::number);
    let vec = |key: &str, or: &[f64]| props.get(key).map_or_else(|| Some(or.to_vec()), |v| numbers(v)).map(|v| list(&v));
    let members: Vec<(&str, Json)> = match kind {
        "BoxMesh" => vec![("kind", Json::text("box")), ("size", vec("size", &[1.0, 1.0, 1.0])?)],
        "SphereMesh" => vec![("kind", Json::text("sphere")), ("radius", num("radius", 0.5)?), ("height", num("height", 1.0)?)],
        "CylinderMesh" => vec![("kind", Json::text("cylinder")), ("topRadius", num("top_radius", 0.5)?), ("bottomRadius", num("bottom_radius", 0.5)?), ("height", num("height", 2.0)?)],
        "CapsuleMesh" => vec![("kind", Json::text("capsule")), ("radius", num("radius", 0.5)?), ("height", num("height", 2.0)?)],
        "PlaneMesh" => vec![("kind", Json::text("plane")), ("size", vec("size", &[2.0, 2.0])?)],
        "PrismMesh" => vec![("kind", Json::text("prism")), ("size", vec("size", &[1.0, 1.0, 1.0])?)],
        "TorusMesh" => vec![("kind", Json::text("torus")), ("innerRadius", num("inner_radius", 0.5)?), ("outerRadius", num("outer_radius", 1.0)?)],
        _ => return Some(None),
    };
    Some(Some(Json::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())))
}

/// What a node names, looked up once all resources are read.
#[derive(Default)]
struct Uses<'a> {
    instance: Option<&'a str>,
    script: Option<&'a str>,
    texture: Option<&'a str>,
    shape: Option<&'a str>,
    /// A mesh: whether it is a sub-resource, and its id.
    mesh: Option<(bool, &'a str)>,
}

/// `readTscn`.
fn read_tscn(text: &str) -> Option<Vec<Node>> {
    let mut lines: Vec<&str> = text.split('\n').collect();
    // `split(/\r?\n/)`: the last piece keeps its `\r`.
    let last = lines.len() - 1;
    for line in &mut lines[..last] {
        *line = line.strip_suffix('\r').unwrap_or(line);
    }
    // JavaScript's `^`, `$` and `.` see these as line ends.
    if text.contains(['\u{2028}', '\u{2029}']) || lines.iter().any(|line| line.contains('\r')) || !lines.iter().any(|line| is_header(line)) {
        return None;
    }
    let mut out: Vec<(Node, Uses<'_>)> = Vec::new();
    let mut ext: HashMap<&str, &str> = HashMap::new();
    let mut sub: HashMap<&str, usize> = HashMap::new();
    let mut subs: Vec<(&str, Props<'_>)> = Vec::new();
    let (mut in_sub, mut in_node) = (false, false);
    for &line in &lines {
        if let Some((tag, head)) = section(line) {
            (in_sub, in_node) = (false, false);
            match tag {
                "ext_resource" => {
                    if let (Some(id), Some(path)) = (quoted(head, "id"), quoted(head, "path")) {
                        if !id.is_empty() && !path.is_empty() {
                            ext.insert(id, path);
                        }
                    }
                }
                "sub_resource" => {
                    subs.push((quoted(head, "type").unwrap_or(""), Props::new()));
                    if let Some(id) = quoted(head, "id").filter(|id| !id.is_empty()) {
                        sub.insert(id, subs.len() - 1);
                    }
                    in_sub = true;
                }
                "node" => {
                    let name = quoted(head, "name").unwrap_or("");
                    let path = match quoted(head, "parent") {
                        None => ".".to_string(),
                        Some(".") => name.to_string(),
                        Some(parent) => format!("{parent}/{name}"),
                    };
                    let mut node = Node::default();
                    node.set("path", Json::text(path));
                    node.set("name", Json::text(name));
                    if let Some(kind) = quoted(head, "type") {
                        node.set("type", Json::text(kind));
                    }
                    if let Some((false, id)) = attr(head, "unique_id") {
                        node.set("uniqueId", Json::text(id));
                    }
                    let instance = reference(head, "instance=ExtResource");
                    if let Some(id) = instance {
                        node.set("instance", Json::text(id));
                    }
                    out.push((node, Uses { instance, ..Uses::default() }));
                    in_node = true;
                }
                _ => {}
            }
            continue;
        }
        let Some((key, value)) = key_value(line) else { continue };
        if in_sub {
            subs.last_mut()?.1.insert(key, value);
            continue;
        }
        if !in_node {
            continue;
        }
        let (node, uses) = out.last_mut()?;
        match key {
            "script" => uses.script = reference(value, "ExtResource").or(uses.script),
            "texture" => uses.texture = reference(value, "ExtResource").or(uses.texture),
            "shape" => uses.shape = reference(value, "SubResource").or(uses.shape),
            "mesh" => uses.mesh = reference(value, "Resource").map(|id| (value.starts_with("Sub"), id)).or(uses.mesh),
            "transform" if value.starts_with("Transform3D(") => {
                let n = numbers(value)?;
                if n.len() == 12 {
                    node.set("transform", Json::Obj(vec![("basis".into(), list(&n[..9])), ("origin".into(), list(&n[9..]))]));
                }
            }
            "position" | "scale" if value.starts_with("Vector2(") => {
                let n = numbers(value)?;
                let (to, or) = if key == "position" { ("position2d", 0.0) } else { ("scale2d", 1.0) };
                node.set(to, list(&[n.first().copied().unwrap_or(or), n.get(1).copied().unwrap_or(or)]));
            }
            "rotation" if value.strip_prefix('-').unwrap_or(value).starts_with(|c: char| c.is_ascii_digit()) => node.set("rotation2d", Json::number(number(value)?)),
            _ => {}
        }
    }
    let mut nodes = Vec::with_capacity(out.len());
    for (mut node, uses) in out {
        let path_of = |id: Option<&str>| id.and_then(|id| ext.get(id).copied());
        if let Some(script) = path_of(uses.script) {
            node.set("script", Json::text(script));
        }
        if let Some(texture) = path_of(uses.texture).filter(|p| ends(p, &[".png", ".jpg", ".jpeg", ".webp", ".svg"])) {
            node.set("texture", Json::text(texture));
        }
        if let Some(&at) = uses.shape.and_then(|id| sub.get(id)) {
            node.set("collision", Json::text(subs[at].0));
        }
        if let Some(path) = path_of(uses.instance) {
            if ends(path, &[".glb", ".gltf"]) {
                node.set("model", Json::text(path));
            } else if ends(path, &[".tscn"]) {
                node.set("scene", Json::text(path));
            }
        }
        match uses.mesh {
            Some((false, id)) => {
                if let Some(path) = path_of(Some(id)).filter(|p| ends(p, &[".glb", ".gltf"])) {
                    node.set("model", Json::text(path));
                }
            }
            Some((true, id)) => {
                if let Some(&at) = sub.get(id) {
                    if let Some(shape) = shape_of(subs[at].0, &subs[at].1)? {
                        node.set("shape", shape);
                    }
                }
            }
            None => {}
        }
        nodes.push(node);
    }
    Some(nodes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attributes_and_numbers_are_read_as_the_patterns_read_them() {
        assert_eq!(attr(r#"uid="x" id="a\"b" path="p""#, "id"), Some((true, r#"a\"b"#)));
        assert_eq!(attr("unique_id=42 x", "unique_id"), Some((false, "42")));
        assert_eq!(attr("unique_id=42", "id"), None);
        assert_eq!(numbers("Transform3D(1, -0.5e-3, 2.)"), Some(vec![1.0, -0.0005, 2.0]));
        assert_eq!((number("-1.5"), number("1 "), number("inf"), number("0x10")), (Some(-1.5), None, None, None));
    }
}
