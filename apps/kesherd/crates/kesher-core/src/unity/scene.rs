//! `readUnityScene` and `sceneView` (packages/core/src/unity-scene.ts). An object is the app's object: its members in
//! the order they are first set, which is the order they are written in.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};

use crate::api::Json;

use super::yaml::{self, after, field, file_id_len, reference, trim, trim_start};

pub(crate) type Obj = Vec<(String, Json)>;

pub(crate) fn get<'a>(o: &'a [(String, Json)], key: &str) -> Option<&'a Json> {
    o.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

/// Sets a member in place, or adds it at the end (as `o[key] = value`).
pub(crate) fn set(o: &mut Obj, key: &str, value: Json) {
    match o.iter_mut().find(|(k, _)| k == key) {
        Some((_, old)) => *old = value,
        None => o.push((key.into(), value)),
    }
}

pub(crate) fn remove(o: &mut Obj, key: &str) {
    o.retain(|(k, _)| k != key);
}

fn obj<const N: usize>(members: [(&str, Json); N]) -> Obj {
    members.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

fn text(s: &str) -> Json {
    Json::text(s)
}

fn nums(v: &[f64]) -> Json {
    Json::Arr(v.iter().map(|&x| Json::number(x)).collect())
}

/// The most cells read from one Tilemap.
const MAX_TILES: usize = 50_000;
/// Deeper than this the app would fail on its own; recursion here stops and the scene is declined.
const MAX_DEPTH: usize = 400;

const BUILTIN_GUID: &str = "0000000000000000e000000000000000";
const BUILTIN_UI: &str = "0000000000000000f000000000000000";
const H_LAYOUT: &str = "30649d3a9faa99c48a7b1166b86bf2a0";
const V_LAYOUT: &str = "59f8146938fff824cb5fd77236b75775";
const RGBA: [&str; 4] = ["r", "g", "b", "a"];
const XY: [&str; 2] = ["x", "y"];
const XYZ: [&str; 3] = ["x", "y", "z"];
const XYZW: [&str; 4] = ["x", "y", "z", "w"];
const WHITE: [f64; 4] = [1.0; 4];
const HALF: [f64; 2] = [0.5, 0.5];

/// Unity's built-in meshes, by file id.
pub(crate) fn builtin(file_id: &str) -> Option<&'static str> {
    Some(match file_id {
        "10202" => "cube",
        "10207" => "sphere",
        "10206" => "cylinder",
        "10208" => "capsule",
        "10209" => "plane",
        "10210" => "quad",
        _ => return None,
    })
}

/// The Inspector's names of Unity's class ids.
fn component(cls: &str) -> Option<&'static str> {
    Some(match cls {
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
        _ => return None,
    })
}

/// The `-?[\d.]+(?:e[-+]?\d+)?` at the start.
fn number_len(s: &str) -> Option<usize> {
    let b = s.as_bytes();
    let count = |from: usize, ok: fn(&u8) -> bool| b.get(from..).map_or(0, |r| r.iter().take_while(|c| ok(c)).count());
    let sign = usize::from(b.first() == Some(&b'-'));
    let n = count(sign, |c| c.is_ascii_digit() || *c == b'.');
    if n == 0 {
        return None;
    }
    let mut at = sign + n;
    if b.get(at).is_some_and(|c| c.eq_ignore_ascii_case(&b'e')) {
        let e = at + 1 + usize::from(b.get(at + 1).is_some_and(|&c| c == b'+' || c == b'-'));
        let digits = count(e, u8::is_ascii_digit);
        if digits > 0 {
            at = e + digits;
        }
    }
    Some(at)
}

/// Reads numbers, remembering an infinite one: the app computes on with it, which JSON cannot carry back.
#[derive(Default)]
struct Numbers {
    infinite: Cell<bool>,
}

impl Numbers {
    fn check(&self, x: f64) -> f64 {
        if x.is_infinite() {
            self.infinite.set(true);
        }
        x
    }

    fn js(&self, s: &str) -> f64 {
        self.check(yaml::number(s))
    }

    /// `vec`: `{x: 1, y: 2.5}` as the numbers of the keys.
    fn vec<const N: usize>(&self, s: Option<&str>, keys: &[&str; N], fallback: [f64; N]) -> [f64; N] {
        let Some(s) = s.filter(|s| !s.is_empty()) else { return fallback };
        let b = s.as_bytes();
        std::array::from_fn(|i| {
            let key = keys[i].as_bytes();
            for at in 0..b.len() {
                let here = b[at..].get(..key.len()).is_some_and(|k| k.eq_ignore_ascii_case(key)) && b.get(at + key.len()) == Some(&b':');
                if !here || at > 0 && (b[at - 1].is_ascii_alphanumeric() || b[at - 1] == b'_') {
                    continue;
                }
                let rest = trim_start(&s[at + key.len() + 1..]);
                if let Some(n) = number_len(rest) {
                    return self.check(rest[..n].parse().unwrap_or(f64::NAN));
                }
            }
            fallback[i]
        })
    }
}

/// `listOf`: the references under a key, in order.
fn list_of(body: &str, key: &str) -> Vec<String> {
    let mut lines = body.split('\n').peekable();
    while let Some(line) = lines.next() {
        let rest = line.trim_start_matches([' ', '\t']);
        let is_key = rest.strip_prefix(key).and_then(|r| r.strip_prefix(':')).is_some_and(|r| r.trim_start_matches([' ', '\t']).is_empty());
        if !is_key || lines.peek().is_none() {
            continue;
        }
        let item = format!("{}- {{fileID:", &line[..line.len() - rest.len()]);
        let mut out = Vec::new();
        while let Some(l) = lines.next_if(|l| l.starts_with(&item)) {
            for (_, r) in after(l, "fileID:") {
                let r = trim_start(r);
                if let Some(n) = file_id_len(r) {
                    out.push(r[..n].to_string());
                }
            }
        }
        return out;
    }
    Vec::new()
}

/// `itemsOf`: a list block's entries, each item's text.
fn items_of(body: &str, key: &str) -> Vec<String> {
    let lines: Vec<&str> = body.split('\n').collect();
    let header = format!("{key}:");
    let Some(at) = lines.iter().position(|l| trim(l) == header) else { return Vec::new() };
    let ind = yaml::indent_of(lines[at]);
    let mut out: Vec<Vec<String>> = Vec::new();
    for l in &lines[at + 1..] {
        let li = yaml::indent_of(l);
        let dash = trim_start(l).starts_with("- ");
        if !trim(l).is_empty() && (li < ind || li == ind && !dash) {
            break;
        }
        if li == ind && dash {
            out.push(vec![l.replacen("- ", "  ", 1)]);
        } else if let Some(item) = out.last_mut() {
            item.push((*l).to_string());
        }
    }
    out.into_iter().map(|x| x.join("\n")).collect()
}

struct Tilemap {
    anchor: [f64; 2],
    tiles: Vec<f64>,
    sprites: Vec<Json>,
    colors: Vec<Json>,
}

fn read_tilemap(n: &Numbers, body: &str) -> Tilemap {
    let mut tiles = Vec::new();
    for t in items_of(body, "m_Tiles") {
        if tiles.len() >= MAX_TILES * 4 {
            break;
        }
        let p = n.vec(field(&t, "first"), &XY, [f64::NAN; 2]);
        let si = field(&t, "m_TileSpriteIndex").map_or(f64::NAN, |v| n.js(v));
        let ci = field(&t, "m_TileColorIndex").map_or(0.0, |v| n.js(v));
        if p.iter().all(|x| x.is_finite()) && si.is_finite() {
            tiles.extend([p[0], p[1], si, if ci.is_finite() { ci } else { 0.0 }]);
        }
    }
    let sprites = items_of(body, "m_TileSpriteArray").into_iter().map(|x| {
        let r = reference(field(&x, "m_Data"));
        let mut o = obj([("fileID", text(r.as_ref().map_or("0", |r| &r.file_id)))]);
        if let Some(guid) = r.and_then(|r| r.guid) {
            o.push(("guid".into(), text(&guid)));
        }
        Json::Obj(o)
    });
    let sprites = sprites.collect();
    let colors = items_of(body, "m_TileColorArray").iter().map(|x| nums(&n.vec(field(x, "m_Data"), &RGBA, WHITE))).collect();
    Tilemap { anchor: n.vec(field(body, "m_TileAnchor"), &XY, HALF), tiles, sprites, colors }
}

struct Group {
    kind: char,
    padding: [f64; 4],
    spacing: [f64; 2],
    align: f64,
    control: [bool; 2],
    expand: [bool; 2],
    cell: [f64; 2],
}

/// The uGUI parts of the GameObjects.
#[derive(Default)]
struct Ui {
    graphics: HashMap<String, Obj>,
    scalers: HashMap<String, [f64; 2]>,
    groups: HashMap<String, Group>,
}

/// `value.replace(/<br\s*\/?>/gi, "\n").replace(/<\/?[a-zA-Z#][^<>]*>/g, "").replace(/&nbsp;/g, " ")`.
fn plain_text(value: &str) -> String {
    let mut broken = String::new();
    let mut rest = value;
    while let Some(c) = rest.chars().next() {
        if rest.get(..3).is_some_and(|h| h.eq_ignore_ascii_case("<br")) {
            let tail = trim_start(&rest[3..]);
            if let Some(end) = tail.strip_prefix('/').unwrap_or(tail).strip_prefix('>') {
                broken.push('\n');
                rest = end;
                continue;
            }
        }
        broken.push(c);
        rest = &rest[c.len_utf8()..];
    }
    let mut out = String::new();
    let mut copied = 0;
    let mut open: Option<usize> = None;
    for (i, c) in broken.char_indices() {
        if c == '<' {
            let name = &broken[i + 1..];
            let name = name.strip_prefix('/').unwrap_or(name);
            open = name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '#').then_some(i);
        } else if c == '>' {
            if let Some(from) = open.take() {
                out.push_str(&broken[copied..from]);
                copied = i + 1;
            }
        }
    }
    out.push_str(&broken[copied..]);
    out.replace("&nbsp;", " ")
}

/// `.slice(0, n)` of JavaScript; `None` when it would leave half a pair.
pub(crate) fn slice_units(s: &str, n: usize) -> Option<&str> {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        if units + c.len_utf16() > n {
            return (units == n).then(|| &s[..i]);
        }
        units += c.len_utf16();
    }
    Some(s)
}

/// JavaScript's `ToInt32`, for its `&`.
fn int32(x: f64) -> i32 {
    if x.is_finite() {
        x.trunc().rem_euclid(4_294_967_296.0) as u32 as i32
    } else {
        0
    }
}

fn read_ui(n: &Numbers, body: &str, script: Option<&str>, go: &str, out: &mut Ui) -> Option<()> {
    let f = |k: &str| field(body, k);
    let num = |k: &str, fallback: f64| f(k).filter(|v| !trim(v).is_empty()).map(|v| n.js(v)).filter(|x| x.is_finite()).unwrap_or(fallback);
    let tmp = f("m_text").is_some();
    if tmp || (f("m_Text").is_some() && f("m_FontData").is_some()) {
        let value = plain_text(&yaml::scalar(body, if tmp { "m_text" } else { "m_Text" })?.unwrap_or_default());
        let value = slice_units(&value, 2000)?;
        if trim(value).is_empty() {
            // An empty label draws nothing.
            let mut rest = out.graphics.get(go).cloned().unwrap_or_default();
            remove(&mut rest, "text");
            if !rest.is_empty() {
                out.graphics.insert(go.to_string(), rest);
            }
            return Some(());
        }
        let (align, valign) = if tmp {
            let old = int32(num("m_textAlignment", 257.0));
            let h = int32(num("m_HorizontalAlignment", f64::from(old & 0xff)));
            let v = int32(num("m_VerticalAlignment", f64::from(old & 0xff00)));
            (
                if h & 2 != 0 { "center" } else if h & 4 != 0 { "right" } else { "left" },
                if v & 256 != 0 { "top" } else if v & 1024 != 0 { "bottom" } else { "middle" },
            )
        } else {
            let a = num("m_Alignment", 0.0).clamp(0.0, 8.0);
            if a.fract() != 0.0 {
                return None;
            }
            (["left", "center", "right"][a as usize % 3], ["top", "middle", "bottom"][a as usize / 3])
        };
        let color = f("m_fontColor").filter(|_| tmp).or_else(|| f("m_Color"));
        let color = nums(&n.vec(color, &RGBA, WHITE));
        let size = if tmp { num("m_fontSize", 36.0) } else { num("m_FontSize", 14.0) };
        let mut label = obj([("value", text(value)), ("size", Json::number(size)), ("color", color), ("align", text(align)), ("valign", text(valign))]);
        if tmp && num("m_enableAutoSizing", 0.0) == 1.0 {
            label.push(("auto".into(), Json::Bool(true)));
            label.push(("min".into(), Json::number(num("m_fontSizeMin", 18.0).max(1.0))));
            label.push(("max".into(), Json::number(num("m_fontSizeMax", 72.0).max(1.0))));
        }
        if tmp && num("m_enableWordWrapping", 1.0) == 0.0 {
            label.push(("wrap".into(), Json::Bool(false)));
        }
        set(out.graphics.entry(go.to_string()).or_default(), "text", Json::Obj(label));
    } else if (f("m_Sprite").is_some() && f("m_Type").is_some()) || (f("m_Texture").is_some() && f("m_UVRect").is_some()) {
        let picture = reference(f(if f("m_Sprite").is_some() { "m_Sprite" } else { "m_Texture" })).and_then(|r| r.guid);
        let graphic = out.graphics.entry(go.to_string()).or_default();
        set(graphic, "color", nums(&n.vec(f("m_Color"), &RGBA, WHITE)));
        if let Some(picture) = picture.filter(|p| p != BUILTIN_UI) {
            set(graphic, "image", text(&picture));
        }
    } else if f("m_ReferenceResolution").is_some() {
        if num("m_UiScaleMode", 0.0) == 1.0 {
            out.scalers.insert(go.to_string(), n.vec(f("m_ReferenceResolution"), &XY, [800.0, 600.0]));
        }
    } else if f("m_ChildAlignment").is_some() && f("m_Spacing").is_some() {
        let kind = match script {
            _ if f("m_CellSize").is_some() => 'g',
            Some(H_LAYOUT) => 'h',
            Some(V_LAYOUT) => 'v',
            _ => return Some(()),
        };
        let spacing = if kind == 'g' { n.vec(f("m_Spacing"), &XY, [0.0; 2]) } else { [num("m_Spacing", 0.0); 2] };
        let group = Group {
            kind,
            padding: n.vec(f("m_Padding"), &["m_Left", "m_Right", "m_Top", "m_Bottom"], [0.0; 4]),
            spacing,
            align: num("m_ChildAlignment", 0.0),
            control: [num("m_ChildControlWidth", 0.0) == 1.0, num("m_ChildControlHeight", 0.0) == 1.0],
            expand: [num("m_ChildForceExpandWidth", 1.0) == 1.0, num("m_ChildForceExpandHeight", 1.0) == 1.0],
            cell: n.vec(f("m_CellSize"), &XY, [100.0; 2]),
        };
        out.groups.insert(go.to_string(), group);
    }
    Some(())
}

/// A TextMeshPro's font size outside a canvas: one point is a tenth of a unit.
const TMP_WORLD_UNIT: f64 = 0.1;

fn ui_graphic(graphic: Option<&Obj>, loose: bool) -> Obj {
    let mut out = graphic.cloned().unwrap_or_default();
    if let (true, Some((_, Json::Obj(label)))) = (loose, out.iter_mut().find(|(k, _)| k == "text")) {
        for (key, value) in label.iter_mut() {
            if matches!(key.as_str(), "size" | "min" | "max") {
                *value = Json::number(value.as_f64().unwrap_or(f64::NAN) * TMP_WORLD_UNIT);
            }
        }
    }
    out
}

#[derive(Clone, Copy)]
struct Rect {
    min: [f64; 2],
    max: [f64; 2],
    pos: [f64; 2],
    size: [f64; 2],
    pivot: [f64; 2],
}

struct Tf {
    id: String,
    go: String,
    parent: String,
    children: Vec<String>,
    position: [f64; 3],
    rotation: [f64; 4],
    scale: [f64; 3],
    rect: Option<Rect>,
    root: Option<(String, String)>,
}

#[derive(Clone, Copy)]
struct Laid {
    size: [f64; 2],
    pivot: [f64; 2],
    pos: [f64; 2],
    order: usize,
    canvas: Option<&'static str>,
    own: bool,
    loose: bool,
}

/// `stack`: a layout group's children, when the file holds them all at one point.
fn stack(g: &Group, p: &Laid, kids: &[&Tf], rects: &mut [Laid]) {
    if kids.len() < 2 {
        return;
    }
    let pos = |k: &Tf| k.rect.map_or([0.0; 2], |r| r.pos);
    let first = pos(kids[0]);
    if !kids.iter().all(|k| (pos(k)[0] - first[0]).abs() < 0.01 && (pos(k)[1] - first[1]).abs() < 0.01) {
        return;
    }
    let [pl, pr, pt, pb] = g.padding;
    let inner = [p.size[0] - pl - pr, p.size[1] - pt - pb];
    let frac = |i: f64| if i == 1.0 { 0.5 } else if i == 2.0 { 1.0 } else { 0.0 };
    let (col, row) = (frac(g.align % 3.0), frac((g.align / 3.0).floor()));
    // Each child's top-left corner (y down) and size.
    let mut boxes: Vec<[f64; 4]> = Vec::new();
    if g.kind == 'g' {
        let cols = ((inner[0] + g.spacing[0]) / (g.cell[0] + g.spacing[0])).floor();
        let cols = if cols.is_nan() { cols } else { cols.max(1.0) };
        for i in 0..kids.len() {
            let i = i as f64;
            boxes.push([pl + (i % cols) * (g.cell[0] + g.spacing[0]), pt + (i / cols).floor() * (g.cell[1] + g.spacing[1]), g.cell[0], g.cell[1]]);
        }
    } else {
        let a = usize::from(g.kind != 'h');
        let b = 1 - a;
        let n = kids.len() as f64;
        let gap = g.spacing[0];
        let slots: Vec<f64> = rects.iter().map(|r| if g.expand[a] { (inner[a] - gap * (n - 1.0)) / n } else { r.size[a] }).collect();
        let total = slots.iter().sum::<f64>() + gap * (n - 1.0);
        let along_of = if a == 0 { col } else { row };
        let across_of = if b == 0 { col } else { row };
        let mut at = (if a == 0 { pl } else { pt }) + (inner[a] - total) * along_of;
        for (i, r) in rects.iter().enumerate() {
            let along = if g.control[a] { slots[i] } else { r.size[a] };
            let across = if g.control[b] && g.expand[b] { inner[b] } else { r.size[b] };
            let pos_along = at + (slots[i] - along) * along_of;
            let pos_across = (if b == 0 { pl } else { pt }) + (inner[b] - across) * across_of;
            boxes.push(if a == 0 { [pos_along, pos_across, along, across] } else { [pos_across, pos_along, across, along] });
            at += slots[i] + gap;
        }
    }
    let left = -p.pivot[0] * p.size[0];
    let top = (1.0 - p.pivot[1]) * p.size[1];
    for (r, [x, y, w, h]) in rects.iter_mut().zip(boxes) {
        r.size = [w, h];
        r.pos = [left + x + r.pivot[0] * w, top - y - (1.0 - r.pivot[1]) * h];
    }
}

struct Layout<'a> {
    by_id: HashMap<&'a str, &'a Tf>,
    kids: HashMap<&'a str, Vec<&'a str>>,
    ui: &'a Ui,
    inactive: &'a HashSet<String>,
    laid: HashMap<&'a str, Laid>,
    order: usize,
}

impl<'a> Layout<'a> {
    /// Children in the Hierarchy's order (`m_Children`), then any the parent's list misses.
    fn children_of(&self, id: &str) -> Vec<&'a str> {
        let Some(all) = self.kids.get(id) else { return Vec::new() };
        let here: HashSet<&str> = all.iter().copied().collect();
        let listed = self.by_id.get(id).map_or(&[][..], |t| &t.children);
        let mut out: Vec<&'a str> = listed.iter().filter_map(|c| here.get(c.as_str()).copied()).collect();
        // Each listed child is one of `all`, so the borrow is the transform's own.
        let listed: HashSet<&str> = out.iter().copied().collect();
        out.extend(all.iter().copied().filter(|c| !listed.contains(c)));
        out
    }

    fn visit(&mut self, id: &'a str, depth: usize) -> Option<()> {
        if depth > MAX_DEPTH {
            return None;
        }
        let p = self.laid[id];
        let kids: Vec<&'a Tf> = self.children_of(id).into_iter().filter_map(|c| self.by_id.get(c).copied()).filter(|c| c.rect.is_some() && !self.laid.contains_key(c.id.as_str())).collect();
        let mut rects: Vec<Laid> = kids
            .iter()
            .filter_map(|c| c.rect)
            .map(|r| {
                let size = [(r.max[0] - r.min[0]) * p.size[0] + r.size[0], (r.max[1] - r.min[1]) * p.size[1] + r.size[1]];
                let anchor = |i: usize| (r.min[i] + (r.max[i] - r.min[i]) * r.pivot[i]) * p.size[i] - p.pivot[i] * p.size[i];
                Laid { size, pivot: r.pivot, pos: [anchor(0) + r.pos[0], anchor(1) + r.pos[1]], order: 0, canvas: None, own: false, loose: false }
            })
            .collect();
        if let Some(group) = self.by_id.get(id).and_then(|t| self.ui.groups.get(&t.go)) {
            let on: Vec<usize> = (0..kids.len()).filter(|&i| !self.inactive.contains(&kids[i].go)).collect();
            let kids_on: Vec<&Tf> = on.iter().map(|&i| kids[i]).collect();
            let mut rects_on: Vec<Laid> = on.iter().map(|&i| rects[i]).collect();
            stack(group, &p, &kids_on, &mut rects_on);
            for (&i, r) in on.iter().zip(rects_on) {
                rects[i] = r;
            }
        }
        for (c, rect) in kids.into_iter().zip(rects) {
            self.laid.insert(&c.id, Laid { order: self.order, loose: p.loose, ..rect });
            self.order += 1;
            self.visit(&c.id, depth + 1)?;
        }
        Some(())
    }
}

/// `layoutUi`: transform id → its laid-out rect.
fn layout<'a>(transforms: &'a [Tf], canvas_of: &HashMap<String, f64>, ui: &'a Ui, inactive: &'a HashSet<String>) -> Option<HashMap<&'a str, Laid>> {
    let mut l = Layout { by_id: transforms.iter().map(|t| (t.id.as_str(), t)).collect(), kids: HashMap::new(), ui, inactive, laid: HashMap::new(), order: 0 };
    for t in transforms {
        l.kids.entry(&t.parent).or_default().push(&t.id);
    }
    for t in transforms {
        let Some(rect) = t.rect else { continue };
        if l.laid.contains_key(t.id.as_str()) || !canvas_of.contains_key(&t.go) {
            continue;
        }
        let mut above = l.by_id.get(t.parent.as_str());
        let mut under_canvas = false;
        for _ in 0..256 {
            let Some(x) = above else { break };
            if canvas_of.contains_key(&x.go) {
                under_canvas = true;
                break;
            }
            above = l.by_id.get(x.parent.as_str());
        }
        if under_canvas {
            continue;
        }
        let world = canvas_of[&t.go] == 2.0;
        let fallback = if rect.size[0] > 0.0 && rect.size[1] > 0.0 { rect.size } else { [1920.0, 1080.0] };
        let size = if world { rect.size } else { ui.scalers.get(&t.go).copied().unwrap_or(fallback) };
        let laid = Laid { size, pivot: if world { rect.pivot } else { HALF }, pos: [0.0; 2], order: l.order, canvas: Some(if world { "world" } else { "screen" }), own: world, loose: false };
        l.order += 1;
        l.laid.insert(&t.id, laid);
        l.visit(&t.id, 0)?;
    }
    // RectTransforms outside any canvas (a 3D TextMeshPro): their own place, their size from sizeDelta.
    for t in transforms {
        let Some(rect) = t.rect else { continue };
        if l.laid.contains_key(t.id.as_str()) || l.by_id.get(t.parent.as_str()).is_some_and(|p| p.rect.is_some()) {
            continue;
        }
        let laid = Laid { size: rect.size, pivot: rect.pivot, pos: [t.position[0], t.position[1]], order: l.order, canvas: None, own: true, loose: true };
        l.order += 1;
        l.laid.insert(&t.id, laid);
        l.visit(&t.id, 0)?;
    }
    Some(l.laid)
}

/// The GameObject a component belongs to, in the order the components were first seen.
#[derive(Default)]
struct Owners {
    list: Vec<(String, String)>,
    at: HashMap<String, usize>,
}

/// `readUnityScene`; `None` for what the app should answer itself.
pub(crate) fn read(source: &str, prefabs: &HashMap<String, String>) -> Option<Vec<Obj>> {
    if !source.starts_with("%YAML") || !source.contains("--- !u!") {
        return None;
    }
    let docs = yaml::parse_docs(source);
    let docs = if prefabs.is_empty() { docs } else { yaml::expand_prefabs(docs, prefabs)? };
    let n = Numbers::default();
    let mut names: HashMap<String, String> = HashMap::new();
    let mut inactive: HashSet<String> = HashSet::new();
    let mut looks: HashMap<String, Obj> = HashMap::new();
    let mut class_of: HashMap<String, String> = HashMap::new();
    let mut script_of: HashMap<String, String> = HashMap::new();
    let mut sprite_of: HashMap<String, String> = HashMap::new();
    let mut parts: HashMap<String, Vec<String>> = HashMap::new();
    let mut owners = Owners::default();
    let mut stripped_of: HashMap<String, String> = HashMap::new();
    let mut transforms: Vec<Tf> = Vec::new();
    let mut placed: Vec<(String, Obj)> = Vec::new();
    let mut canvas_of: HashMap<String, f64> = HashMap::new();
    let mut sprite_info: HashMap<String, Obj> = HashMap::new();
    let mut tilemaps: HashMap<String, Tilemap> = HashMap::new();
    let mut tile_sort: HashMap<String, [f64; 2]> = HashMap::new();
    let mut grids: HashMap<String, [f64; 2]> = HashMap::new();
    let mut shapes: HashMap<String, Json> = HashMap::new();
    let mut ui = Ui::default();
    for d in docs {
        let (cls, id, body) = (d.cls.as_str(), d.id.as_str(), d.body.as_str());
        let f = |k: &str| field(body, k);
        let is = |k: &str, v: &str| f(k).is_some_and(|x| trim(x) == v);
        class_of.insert(id.to_string(), cls.to_string());
        let go = if cls == "1" { None } else { reference(f("m_GameObject")).map(|r| r.file_id) };
        let go = go.as_deref();
        let owner = go.filter(|g| *g != "0");
        if let Some(go) = owner {
            match owners.at.get(id) {
                Some(&i) => owners.list[i].1 = go.to_string(),
                None => {
                    owners.at.insert(id.to_string(), owners.list.len());
                    owners.list.push((id.to_string(), go.to_string()));
                }
            }
        }
        if cls == "114" {
            let script = reference(f("m_Script")).and_then(|r| r.guid);
            if let Some(g) = &script {
                script_of.insert(id.to_string(), g.clone());
            }
            if let Some(go) = go.filter(|_| !d.stripped && !is("m_Enabled", "0")) {
                read_ui(&n, body, script.as_deref(), go, &mut ui)?;
            }
        }
        let sort_of = || {
            let or_zero = |x: f64| if x.is_nan() { 0.0 } else { x };
            [or_zero(f("m_SortingLayerID").or_else(|| f("m_SortingLayer")).map_or(0.0, |v| n.js(v))), or_zero(f("m_SortingOrder").map_or(0.0, |v| n.js(v)))]
        };
        if cls == "212" && !is("m_Enabled", "0") {
            if let Some((file_id, Some(guid))) = reference(f("m_Sprite")).map(|r| (r.file_id, r.guid)) {
                sprite_of.insert(id.to_string(), guid);
                let draw_mode = f("m_DrawMode").map_or(0.0, |v| n.js(v));
                let flip = Json::Arr(vec![Json::Bool(is("m_FlipX", "1")), Json::Bool(is("m_FlipY", "1"))]);
                let mut info = obj([("fileID", text(&file_id)), ("color", nums(&n.vec(f("m_Color"), &RGBA, WHITE))), ("flip", flip), ("sort", nums(&sort_of()))]);
                if draw_mode != 0.0 && !draw_mode.is_nan() {
                    info.push(("size".into(), nums(&n.vec(f("m_Size"), &XY, [1.0; 2]))));
                }
                sprite_info.insert(id.to_string(), info);
            }
        }
        if let Some(go) = go {
            if cls == "1839735485" {
                tilemaps.insert(go.to_string(), read_tilemap(&n, body));
            }
            if cls == "483693784" {
                tile_sort.insert(go.to_string(), sort_of());
            }
            if cls == "156049354" {
                grids.insert(go.to_string(), n.vec(f("m_CellSize"), &XY, [1.0; 2]));
            }
            if cls == "114" && f("m_Spline").is_some() {
                let points = spline_points(&n, body);
                if points.len() > 1 {
                    shapes.insert(go.to_string(), Json::Obj(obj([("points", Json::Arr(points)), ("closed", Json::Bool(!is("m_IsOpenEnded", "1")))])));
                }
            }
            if cls == "223" {
                let mode = f("m_RenderMode").map_or(0.0, |v| n.js(v));
                canvas_of.insert(go.to_string(), if mode.is_nan() { 0.0 } else { mode });
            }
        }
        let transform = cls == "4" || cls == "224";
        if cls == "1" {
            names.insert(id.to_string(), trim(&yaml::scalar(body, "m_Name")?.unwrap_or_default()).to_string());
            if is("m_IsActive", "0") {
                inactive.insert(id.to_string());
            }
            let list = after(body, "- component:").filter_map(|(_, rest)| {
                let rest = trim_start(trim_start(rest).strip_prefix('{')?.strip_prefix("fileID:")?);
                Some(rest[..file_id_len(rest)?].to_string())
            });
            parts.insert(id.to_string(), list.collect());
        } else if transform && d.stripped {
            if let Some(pi) = reference(f("m_PrefabInstance")).map(|r| r.file_id).filter(|pi| pi != "0") {
                stripped_of.insert(id.to_string(), pi);
            }
        } else if transform {
            let rect = (cls == "224").then(|| Rect {
                min: n.vec(f("m_AnchorMin"), &XY, HALF),
                max: n.vec(f("m_AnchorMax"), &XY, HALF),
                pos: n.vec(f("m_AnchoredPosition"), &XY, [0.0; 2]),
                size: n.vec(f("m_SizeDelta"), &XY, [100.0; 2]),
                pivot: n.vec(f("m_Pivot"), &XY, HALF),
            });
            transforms.push(Tf {
                id: id.to_string(),
                go: go.unwrap_or("0").to_string(),
                parent: reference(f("m_Father")).map_or_else(|| "0".to_string(), |r| r.file_id),
                children: list_of(body, "m_Children"),
                position: n.vec(f("m_LocalPosition"), &XYZ, [0.0; 3]),
                rotation: n.vec(f("m_LocalRotation"), &XYZW, [0.0, 0.0, 0.0, 1.0]),
                scale: n.vec(f("m_LocalScale"), &XYZ, [1.0; 3]),
                rect,
                root: d.instance_root.as_ref().filter(|i| !i.is_empty()).map(|i| (i.clone(), d.root_source.clone().unwrap_or_else(|| "0".into()))),
            });
        } else if cls == "33" {
            if let (Some(go), Some(mesh)) = (go, reference(f("m_Mesh"))) {
                if let Some(guid) = mesh.guid {
                    let look = match builtin(&mesh.file_id).filter(|_| guid == BUILTIN_GUID) {
                        Some(kind) => obj([("builtin", text(kind))]),
                        None => obj([("guid", text(&guid))]),
                    };
                    looks.insert(go.to_string(), look);
                }
            }
        } else if cls == "1001" {
            // A placed prefab or model not expanded: its place and name are overrides of its root's properties.
            let src = reference(f("m_SourcePrefab")).or_else(|| reference(f("m_ParentPrefab")));
            let (mut p, mut r, mut sc) = (vec![0.0; 3], vec![0.0, 0.0, 0.0, 1.0], vec![1.0; 3]);
            let (mut target, mut name) = (None, None);
            for m in yaml::mods_of(body)? {
                let key = m.path.strip_prefix("m_Local").and_then(|k| k.split_once('.'));
                let axis = key.and_then(|(_, a)| ["x", "y", "z", "w"].iter().position(|x| *x == a));
                match (key.map(|k| k.0), axis) {
                    (Some(kind @ ("Position" | "Rotation" | "Scale")), Some(i)) => {
                        target.get_or_insert(m.file_id);
                        let arr = match kind {
                            "Position" => &mut p,
                            "Rotation" => &mut r,
                            _ => &mut sc,
                        };
                        // A `w` override can extend position or scale to four elements.
                        if i == arr.len() {
                            arr.push(n.js(&m.value));
                        } else {
                            arr[i] = n.js(&m.value);
                        }
                    }
                    _ if m.path == "m_Name" => name = Some(trim(&m.value).to_string()),
                    _ => {}
                }
            }
            let Some(target) = target else { continue };
            let mut o = obj([
                ("id", text(&format!("{target}:{id}"))),
                ("name", text(&name.filter(|n| !n.is_empty()).unwrap_or_else(|| format!("Prefab {id}")))),
                ("parent", text(&reference(f("m_TransformParent")).map_or_else(|| "0".to_string(), |r| r.file_id))),
                ("position", nums(&p)),
                ("rotation", nums(&r)),
                ("scale", nums(&sc)),
                ("prefab", Json::Bool(true)),
            ]);
            if id.contains('~') {
                o.push(("readOnly".into(), text("prefab")));
            }
            if let Some(guid) = src.and_then(|s| s.guid) {
                o.push(("look".into(), Json::Obj(obj([("guid", text(&guid))]))));
            }
            placed.push((id.to_string(), o));
        }
    }
    // Components an override added to a prefab's GameObject.
    let mut listed: HashMap<&str, HashSet<String>> = HashMap::new();
    for (c, go) in &owners.list {
        let Some(list) = parts.get_mut(go) else { continue };
        let have = listed.entry(go).or_insert_with(|| list.iter().cloned().collect());
        if !have.contains(c) && !matches!(class_of.get(c).map(String::as_str), Some("4" | "224")) {
            list.push(c.clone());
            have.insert(c.clone());
        }
    }
    let by_instance: HashMap<&str, &str> = placed.iter().filter_map(|(_, o)| get(o, "id").and_then(Json::as_str)).map(|id| (id.split_once(':').map_or(id, |x| x.1), id)).collect();
    // An expanded prefab's root keeps its GlobalObjectId halves.
    let out_id: HashMap<&str, String> = transforms.iter().filter_map(|t| t.root.as_ref().map(|(instance, source)| (t.id.as_str(), format!("{source}:{instance}")))).collect();
    let parent_of = |id: &str| match stripped_of.get(id) {
        Some(pi) => by_instance.get(pi.as_str()).map_or("0", |v| v).to_string(),
        None => out_id.get(id).map_or(id, String::as_str).to_string(),
    };
    let mut first_go: HashMap<&str, &str> = HashMap::new();
    for t in &transforms {
        first_go.entry(&t.id).or_insert(&t.go);
    }
    let laid = layout(&transforms, &canvas_of, &ui, &inactive)?;
    let mut out: Vec<Obj> = Vec::new();
    // Every object repeats its GameObject's parts: a file built to repeat them without end is left to the app.
    let mut repeated = 0usize;
    for t in &transforms {
        let l = laid.get(t.id.as_str());
        let screen = l.is_some_and(|l| l.canvas == Some("screen"));
        let position = match l {
            Some(l) if !l.own => {
                if screen {
                    [0.0; 3]
                } else {
                    [l.pos[0], l.pos[1], t.position[2]]
                }
            }
            _ => t.position,
        };
        let name = names.get(&t.go).filter(|n| !n.is_empty()).cloned().unwrap_or_else(|| format!("Object {}", t.id));
        let mut o = obj([
            ("id", text(out_id.get(t.id.as_str()).map_or(t.id.as_str(), String::as_str))),
            ("name", text(&name)),
            ("parent", text(&parent_of(&t.parent))),
            ("position", nums(&position)),
            ("rotation", nums(&if screen { [0.0, 0.0, 0.0, 1.0] } else { t.rotation })),
            ("scale", nums(&if screen { [0.01; 3] } else { t.scale })),
        ]);
        let mut add = |k: &str, v: Json| o.push((k.to_string(), v));
        if t.root.is_some() {
            add("prefab", Json::Bool(true));
        }
        if inactive.contains(&t.go) {
            add("active", Json::Bool(false));
        }
        if l.is_some() {
            add("readOnly", text("ui"));
        } else if tilemaps.contains_key(&t.go) {
            add("readOnly", text("tilemap"));
        } else if t.id.contains('~') && t.root.is_none() {
            add("readOnly", text("prefab"));
        }
        if let Some(look) = looks.get(&t.go) {
            add("look", Json::Obj(look.clone()));
        }
        let own_parts = parts.get(&t.go).map_or(&[][..], Vec::as_slice);
        repeated += own_parts.len() + tilemaps.get(&t.go).map_or(0, |m| m.tiles.len() + m.sprites.len());
        if repeated > 4_000_000 {
            return None;
        }
        let names_of: Vec<Json> = own_parts
            .iter()
            .filter_map(|c| match class_of.get(c)?.as_str() {
                "114" => Some(text(&script_of.get(c).map_or_else(|| "MonoBehaviour".to_string(), |g| format!("script:{g}")))),
                k => component(k).map(text),
            })
            .collect();
        if !names_of.is_empty() {
            add("components", Json::Arr(names_of));
        }
        if let Some((c, guid)) = own_parts.iter().find_map(|c| Some((c, sprite_of.get(c)?))) {
            add("sprite", text(guid));
            add("spriteInfo", Json::Obj(sprite_info.get(c).cloned().unwrap_or_default()));
        }
        if let Some(l) = l {
            let mut face = obj([("size", nums(&l.size)), ("pivot", nums(&l.pivot)), ("order", Json::number(l.order as f64))]);
            if let Some(canvas) = l.canvas {
                face.push(("canvas".into(), text(canvas)));
            }
            face.extend(ui_graphic(ui.graphics.get(&t.go), l.loose));
            add("ui", Json::Obj(face));
        }
        if let Some(m) = tilemaps.get(&t.go) {
            let parent_go = first_go.get(t.parent.as_str()).copied().unwrap_or("");
            let cell = grids.get(parent_go).or_else(|| grids.get(&t.go)).copied().unwrap_or([1.0; 2]);
            let tilemap = obj([
                ("anchor", nums(&m.anchor)),
                ("tiles", nums(&m.tiles)),
                ("sprites", Json::Arr(m.sprites.clone())),
                ("colors", Json::Arr(m.colors.clone())),
                ("cell", nums(&cell)),
                ("sort", nums(&tile_sort.get(&t.go).copied().unwrap_or([0.0; 2]))),
            ]);
            add("tilemap", Json::Obj(tilemap));
        }
        if let Some(shape) = shapes.get(&t.go) {
            add("shape", shape.clone());
        }
        out.push(o);
    }
    for (_, o) in &placed {
        let mut o = o.clone();
        let parent = parent_of(get(&o, "parent").and_then(Json::as_str).unwrap_or("0"));
        set(&mut o, "parent", text(&parent));
        out.push(o);
    }
    (!n.infinite.get()).then_some(out)
}

/// The control points of a SpriteShape's spline.
fn spline_points(n: &Numbers, body: &str) -> Vec<Json> {
    let lines: Vec<&str> = body.split('\n').collect();
    let header = |l: &str| trim_start(l).starts_with("m_ControlPoints:");
    let Some(at) = lines.iter().position(|l| header(l)) else { return Vec::new() };
    let number = |s: &str| s.bytes().take_while(|b| b.is_ascii_digit() || b".e+-".contains(b)).count();
    let point = |l: &&str| {
        let rest = trim_start(l).strip_prefix("- position: {x: ")?;
        let x = number(rest);
        let tail = rest[x..].strip_prefix(", y: ").filter(|_| x > 0)?;
        let y = number(tail);
        (y > 0).then(|| nums(&[n.js(&rest[..x]), n.js(&tail[..y])]))
    };
    lines[at + 1..].iter().take_while(|l| !header(l)).filter_map(point).take(2000).collect()
}

/// A 3 × 4 affine matrix (rows).
type Matrix = [f64; 12];

fn compose(p: [f64; 3], q: [f64; 4], s: [f64; 3]) -> Matrix {
    let [x, y, z, w] = q;
    let r = [
        1.0 - 2.0 * (y * y + z * z),
        2.0 * (x * y - z * w),
        2.0 * (x * z + y * w),
        2.0 * (x * y + z * w),
        1.0 - 2.0 * (x * x + z * z),
        2.0 * (y * z - x * w),
        2.0 * (x * z - y * w),
        2.0 * (y * z + x * w),
        1.0 - 2.0 * (x * x + y * y),
    ];
    [r[0] * s[0], r[1] * s[1], r[2] * s[2], p[0], r[3] * s[0], r[4] * s[1], r[5] * s[2], p[1], r[6] * s[0], r[7] * s[1], r[8] * s[2], p[2]]
}

fn mul(a: &Matrix, b: &Matrix) -> Matrix {
    std::array::from_fn(|k| {
        let (i, j) = (k / 4, k % 4);
        a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + if j == 3 { a[i * 4 + 3] } else { 0.0 }
    })
}

fn apply(m: &Matrix, v: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|i| m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2] + m[i * 4 + 3])
}

/// `Math.min` and `Math.max`: a NaN stays.
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.min(b) }
}

fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
}

/// The numbers of an array member (`null` is the NaN it was written from).
fn list<const N: usize>(o: Option<&Json>) -> [f64; N] {
    let items = match o {
        Some(Json::Arr(items)) => items.as_slice(),
        _ => &[],
    };
    std::array::from_fn(|i| items.get(i).and_then(Json::as_f64).unwrap_or(f64::NAN))
}

fn object<'a>(o: &'a [(String, Json)], key: &str) -> Option<&'a [(String, Json)]> {
    match get(o, key) {
        Some(Json::Obj(members)) => Some(members),
        _ => None,
    }
}

fn items(o: Option<&Json>) -> &[Json] {
    match o {
        Some(Json::Arr(items)) => items,
        _ => &[],
    }
}

struct View<'a> {
    by_id: HashMap<&'a str, &'a Obj>,
    world: HashMap<&'a str, Option<Matrix>>,
}

impl<'a> View<'a> {
    fn parent(&self, o: &Obj) -> Option<&'a Obj> {
        self.by_id.get(get(o, "parent")?.as_str()?).copied()
    }

    fn on_screen(&self, o: &'a Obj) -> bool {
        let mut x = Some(o);
        for _ in 0..256 {
            let Some(o) = x else { break };
            if object(o, "ui").and_then(|ui| get(ui, "canvas")).and_then(Json::as_str) == Some("screen") {
                return true;
            }
            x = self.parent(o);
        }
        false
    }

    /// The object's world matrix; `None` when it or a parent is off or collapsed to a scale of 0.
    fn world_of(&mut self, o: &'a Obj, depth: usize) -> Option<Matrix> {
        let id = get(o, "id").and_then(Json::as_str).unwrap_or("");
        if let Some(done) = self.world.get(id) {
            return *done;
        }
        let mut m = None;
        let scale = get(o, "scale");
        let collapsed = items(scale).iter().filter_map(Json::as_f64).any(|s| s.abs() < 1e-9);
        if get(o, "active") != Some(&Json::Bool(false)) && !collapsed && depth < 256 {
            let parent = match self.parent(o) {
                Some(p) => self.world_of(p, depth + 1),
                None => Some(compose([0.0; 3], [0.0, 0.0, 0.0, 1.0], [1.0; 3])),
            };
            m = parent.map(|pm| mul(&pm, &compose(list(get(o, "position")), list(get(o, "rotation")), list(scale))));
        }
        self.world.insert(id, m);
        m
    }
}

fn draws(o: &Obj) -> bool {
    let truthy = |v: Option<&Json>| v.is_some_and(|v| !matches!(v, Json::Null | Json::Bool(false)) && v.as_str() != Some(""));
    match object(o, "ui") {
        Some(ui) => ["color", "image", "text"].iter().any(|k| truthy(get(ui, k))),
        None => {
            ["sprite", "look", "model", "prefab", "shape"].iter().any(|k| truthy(get(o, k))) || object(o, "tilemap").is_some_and(|t| !items(get(t, "tiles")).is_empty())
        }
    }
}

/// `sceneView`: the first view and the box around what draws.
pub(crate) fn view(objects: &[Obj]) -> Obj {
    let mut v = View { by_id: objects.iter().filter_map(|o| Some((get(o, "id")?.as_str()?, o))).collect(), world: HashMap::new() };
    let on_screen: Vec<bool> = objects.iter().map(|o| v.on_screen(o)).collect();
    let world_draws = objects.iter().zip(&on_screen).any(|(o, s)| !s && draws(o));
    let root_ui = objects.iter().filter_map(|o| object(o, "ui")).find(|ui| get(ui, "canvas").and_then(Json::as_str) == Some("screen"));
    let has = |o: &Obj, name: &str| items(get(o, "components")).iter().any(|c| c.as_str() == Some(name));
    let three = objects.iter().filter(|o| get(o, "model").is_some() || get(o, "look").is_some() || has(o, "MeshFilter")).count();
    let two = objects.iter().filter(|o| ["ui", "sprite", "tilemap", "shape"].iter().any(|k| get(o, k).is_some()) || has(o, "SpriteRenderer")).count();
    let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    let mut add = |p: [f64; 3]| {
        for i in 0..3 {
            min[i] = js_min(min[i], p[i]);
            max[i] = js_max(max[i], p[i]);
        }
    };
    const CORNERS: [(f64, f64); 4] = [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0)];
    for (o, screen) in objects.iter().zip(&on_screen) {
        if !draws(o) || (world_draws && *screen) {
            continue;
        }
        let Some(m) = v.world_of(o, 0) else { continue };
        let mut rect = |w: f64, h: f64, pivot: [f64; 2]| {
            for (cx, cy) in CORNERS {
                add(apply(&m, [(cx - pivot[0]) * w, (cy - pivot[1]) * h, 0.0]));
            }
        };
        let tilemap = object(o, "tilemap").filter(|t| !items(get(t, "tiles")).is_empty());
        let info = object(o, "spriteInfo").filter(|s| get(s, "rect").is_some() && get(s, "ppu").and_then(Json::as_f64).is_some_and(|p| p != 0.0));
        if let Some(ui) = object(o, "ui") {
            let [w, h] = list(get(ui, "size"));
            rect(w, h, list(get(ui, "pivot")));
        } else if let Some(t) = tilemap {
            let tiles = items(get(t, "tiles"));
            let [cw, ch]: [f64; 2] = list(get(t, "cell"));
            let span = |offset: usize| {
                let all = tiles.iter().skip(offset).step_by(4).filter_map(Json::as_f64);
                all.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), x| (lo.min(x), hi.max(x)))
            };
            let ((x0, x1), (y0, y1)) = (span(0), span(1));
            let (x0, x1, y0, y1) = (x0 * cw, (x1 + 1.0) * cw, y0 * ch, (y1 + 1.0) * ch);
            for p in [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] {
                add(apply(&m, [p[0], p[1], 0.0]));
            }
        } else if let Some(shape) = object(o, "shape") {
            for p in items(get(shape, "points")) {
                let [x, y] = list(Some(p));
                add(apply(&m, [x, y, 0.0]));
            }
        } else if let Some(si) = info {
            let r: [f64; 4] = list(get(si, "rect"));
            let ppu = get(si, "ppu").and_then(Json::as_f64).unwrap_or(f64::NAN);
            let size = get(si, "size").map(|s| list::<2>(Some(s)));
            let pick = |i: usize| size.map_or_else(|| r[i + 2] / ppu, |s| s[i]);
            rect(pick(0), pick(1), get(si, "pivot").map_or(HALF, |p| list(Some(p))));
        } else {
            let c = apply(&m, [0.0; 3]);
            add(c.map(|x| x - 0.5));
            add(c.map(|x| x + 0.5));
        }
    }
    let bounds = min[0].is_finite().then_some((min, max));
    let mut out = obj([("view", text(if two > three { "2d" } else { "3d" }))]);
    if let Some((min, max)) = bounds {
        out.push(("bounds".into(), Json::Obj(obj([("min", nums(&min)), ("max", nums(&max))]))));
    }
    if let (Some(ui), Some((min, max)), true) = (root_ui, bounds, world_draws) {
        let [w, h]: [f64; 2] = list(get(ui, "size"));
        if w > 0.0 && h > 0.0 {
            let center = [(min[0] + max[0]) / 2.0, (min[1] + max[1]) / 2.0];
            let scale = js_max(1e-6, js_min((max[0] - min[0]) / w, (max[1] - min[1]) / h));
            out.push(("canvas".into(), Json::Obj(obj([("center", nums(&center)), ("scale", Json::number(scale))]))));
        }
    }
    out
}
