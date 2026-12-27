//! Bones and skinning (plugins/model-editor/ui/skin.js, with the keys of animation.js a bone carries).

use kesher_core::v8_math;
use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

use super::glb::{self, at, int, list_mut, numbers, obj, set};
use super::maths::{hypot, round};
use kesher_core::engines::js;
use kesher_core::json::Value;

/// The most bones in one rig.
pub const MAX_BONES: usize = 128;
const MAX_INFLUENCES: usize = 4;
const MAX_KEYS: usize = 200;
const EASES: [&str; 5] = ["linear", "ease", "in", "out", "hold"];

/// `Number(value)` for what a model or a saved file may hold.
pub fn to_number(value: Option<&Value>) -> f64 {
    match value {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(v @ Value::Num(_)) => v.as_f64().unwrap_or(f64::NAN),
        Some(Value::Str(s)) => {
            let t = s.trim();
            if t.is_empty() {
                0.0
            } else if t.bytes().all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b)) {
                t.parse().unwrap_or(f64::NAN)
            } else {
                f64::NAN
            }
        }
        Some(Value::Arr(items)) => match items.as_slice() {
            [] => 0.0,
            [one] => to_number(Some(one)),
            _ => f64::NAN,
        },
        Some(Value::Obj(_)) => f64::NAN,
    }
}

/// A finite number that is one.
pub fn finite(value: Option<&Value>) -> Option<f64> {
    value.filter(|v| matches!(v, Value::Num(_))).and_then(Value::as_f64).filter(|n| n.is_finite())
}

/// One key on the timeline.
#[derive(Clone)]
pub struct Key {
    t: f64,
    p: [f64; 3],
    r: [f64; 3],
    s: [f64; 3],
    e: &'static str,
}

fn clamped(v: f64, range: (f64, f64), fallback: f64) -> f64 {
    if v.is_finite() {
        v.max(range.0).min(range.1)
    } else {
        fallback
    }
}

fn clean_key(k: &Value) -> Option<Key> {
    if !matches!(k, Value::Obj(_) | Value::Arr(_)) || !to_number(k.get("t")).is_finite() {
        return None;
    }
    let vector = |name: &str, range: (f64, f64), fallback: f64| {
        [0, 1, 2].map(|i| clamped(to_number(match k.get(name) {
            Some(Value::Arr(a)) => a.get(i),
            _ => None,
        }), range, fallback))
    };
    Some(Key {
        t: round(clamped(to_number(k.get("t")), (0.0, 120.0), 0.0) * 1000.0) / 1000.0,
        p: vector("p", (-1e6, 1e6), 0.0),
        r: vector("r", (-36000.0, 36000.0), 0.0),
        s: vector("s", (-1e4, 1e4), 1.0),
        e: k.get("e").and_then(Value::as_str).and_then(|e| EASES.into_iter().find(|x| *x == e)).unwrap_or("ease"),
    })
}

fn restore_keys(data: Option<&Value>) -> Vec<Key> {
    let parsed;
    let data = match data {
        Some(Value::Str(text)) => {
            parsed = Value::parse(text);
            parsed.as_ref()
        }
        other => other,
    };
    let Some(Value::Arr(items)) = data else { return Vec::new() };
    let mut keys: Vec<Key> = Vec::new();
    for key in items.iter().filter_map(clean_key) {
        match keys.iter_mut().find(|k| k.t == key.t) {
            Some(slot) => *slot = key,
            None => keys.push(key),
        }
    }
    keys.sort_by(|a, b| a.t.total_cmp(&b.t));
    keys.truncate(MAX_KEYS);
    keys
}

/// One bone.
#[derive(Clone)]
pub struct Bone {
    /// Its name.
    pub id: String,
    /// Where it starts.
    pub head: [f64; 3],
    /// Where it ends.
    pub tail: [f64; 3],
    /// The bone it follows.
    pub parent: Option<String>,
    /// The envelope's radius.
    pub radius: f64,
    /// How many radii the pull fades over.
    pub falloff: f64,
    /// Its keys.
    pub anim: Vec<Key>,
    /// The link was made after the rest (so it is written last).
    pub parent_last: bool,
}

impl Bone {
    /// The bone as the rig file holds it.
    pub fn to_value(&self) -> Value {
        let mut out = obj([("id", Value::text(self.id.clone())), ("head", numbers(&self.head)), ("tail", numbers(&self.tail))]);
        let parent = self.parent.clone().map(Value::Str);
        if let (Some(p), false) = (&parent, self.parent_last) {
            set(&mut out, "parent", p.clone());
        }
        set(&mut out, "radius", Value::number(self.radius));
        set(&mut out, "falloff", Value::number(self.falloff));
        if !self.anim.is_empty() {
            let keys = self.anim.iter().map(|k| obj([("t", Value::number(k.t)), ("p", numbers(&k.p)), ("r", numbers(&k.r)), ("s", numbers(&k.s)), ("e", Value::text(k.e))])).collect();
            set(&mut out, "anim", Value::Arr(keys));
        }
        if let (Some(p), true) = (parent, self.parent_last) {
            set(&mut out, "parent", p);
        }
        out
    }
}

fn three(value: Option<&Value>) -> Option<[f64; 3]> {
    match value {
        Some(Value::Arr(v)) if v.len() >= 3 => Some([0, 1, 2].map(|i| finite(v.get(i)).unwrap_or(0.0))),
        _ => None,
    }
}

/// Bones from saved or model-made data (`cleanBones`).
pub fn clean_bones(data: &[Value]) -> Vec<Bone> {
    let mut seen = HashSet::new();
    let mut out: Vec<Bone> = Vec::new();
    for b in data.iter().take(MAX_BONES * 4) {
        let id = b.get("id").and_then(Value::as_str).map_or("", |s| js::head(s, 60));
        let (Some(head), Some(tail)) = (three(b.get("head")), three(b.get("tail"))) else { continue };
        if id.is_empty() || !seen.insert(id.to_string()) {
            continue;
        }
        out.push(Bone {
            id: id.to_string(),
            head,
            tail,
            parent: b.get("parent").and_then(Value::as_str).map(|p| js::head(p, 60).to_string()).filter(|p| !p.is_empty()),
            radius: finite(b.get("radius")).unwrap_or(0.1).max(1e-4),
            falloff: finite(b.get("falloff")).unwrap_or(1.0).clamp(0.1, 10.0),
            anim: restore_keys(b.get("anim")),
            parent_last: false,
        });
        if out.len() >= MAX_BONES {
            break;
        }
    }
    for b in &mut out {
        if b.parent.as_ref().is_some_and(|p| *p == b.id || !seen.contains(p)) {
            b.parent = None;
        }
    }
    for i in 0..out.len() {
        let mut chain = HashSet::from([out[i].id.clone()]);
        let mut next = out[i].parent.clone();
        while let Some(p) = next {
            if !chain.insert(p.clone()) {
                out[i].parent = None;
                break;
            }
            next = out.iter().find(|b| b.id == p).and_then(|b| b.parent.clone());
        }
    }
    out
}

/// A new parent for bone `i`, or `None` when that would loop.
pub fn set_bone_parent(bones: &[Bone], i: usize, parent: Option<&str>) -> Option<Vec<Bone>> {
    if let Some(parent) = parent {
        let mut below = HashSet::from([bones[i].id.as_str()]);
        loop {
            let before = below.len();
            for b in bones {
                if b.parent.as_deref().is_some_and(|p| below.contains(p)) {
                    below.insert(b.id.as_str());
                }
            }
            if below.len() == before {
                break;
            }
        }
        if !bones.iter().any(|b| b.id == parent) || below.contains(parent) {
            return None;
        }
    }
    let mut out = bones.to_vec();
    out[i].parent = parent.map(str::to_string);
    out[i].parent_last = true;
    Some(out)
}

/// Bone `i` taken out; its children go up to its parent.
pub fn remove_bone(bones: &[Bone], i: usize) -> Vec<Bone> {
    let gone = bones[i].clone();
    let mut out = bones.to_vec();
    out.remove(i);
    for b in &mut out {
        if b.parent.as_deref() == Some(gone.id.as_str()) {
            b.parent = gone.parent.clone();
            b.parent_last = true;
        }
    }
    out
}

/// The other side's name for a bone.
pub fn mirror_name(id: &str) -> String {
    const WORDS: [(&str, &str); 6] = [("l", "r"), ("r", "l"), ("left", "right"), ("right", "left"), ("שמאל", "ימין"), ("ימין", "שמאל")];
    let separator = |c: char| matches!(c, '.' | '_' | '-' | ' ');
    for (start, c) in id.char_indices() {
        let mut froms = Vec::new();
        if start == 0 {
            froms.push(0);
        }
        if separator(c) {
            froms.push(start + c.len_utf8());
        }
        for from in froms {
            for (side, to) in WORDS {
                let Some(asked) = id.get(from..from + side.len()) else { continue };
                if !asked.eq_ignore_ascii_case(side) || id[from + side.len()..].chars().next().is_some_and(|c| !separator(c)) {
                    continue;
                }
                let cased = asked != asked.to_lowercase();
                let first: String = asked.chars().take(1).collect();
                let out = if asked == asked.to_uppercase() && cased {
                    to.to_uppercase()
                } else if first == first.to_uppercase() && cased {
                    format!("{}{}", to[..1].to_uppercase(), &to[1..])
                } else {
                    to.to_string()
                };
                return js::head(&format!("{}{out}{}", &id[..from], &id[from + side.len()..]), 60).to_string();
            }
        }
    }
    js::head(&format!("{id}.mirror"), 60).to_string()
}

/// A mirrored copy of the bones across the plane `axis` = `center`; also how many were added.
pub fn mirror_bones(bones: &[Bone], axis: usize, center: f64) -> (Vec<Bone>, usize) {
    let list: Vec<Value> = bones.iter().map(Bone::to_value).collect();
    let list = clean_bones(&list);
    let names: HashSet<&str> = list.iter().map(|b| b.id.as_str()).collect();
    let flip = |mut p: [f64; 3]| {
        p[axis] = 2.0 * center - p[axis];
        p
    };
    let mut made = HashMap::new();
    let mut copies = Vec::new();
    for b in &list {
        if (b.head[axis] - center).abs() < 1e-4 && (b.tail[axis] - center).abs() < 1e-4 {
            continue;
        }
        let id = mirror_name(&b.id);
        if names.contains(id.as_str()) || b.id.strip_suffix(".mirror").is_some_and(|s| names.contains(s)) {
            continue;
        }
        made.insert(b.id.clone(), id.clone());
        copies.push(Bone { id, head: flip(b.head), tail: flip(b.tail), anim: Vec::new(), parent_last: false, ..b.clone() });
    }
    for c in &mut copies {
        if let Some(twin) = c.parent.as_ref().and_then(|p| made.get(p)) {
            c.parent = Some(twin.clone());
        }
    }
    let all: Vec<Value> = list.iter().chain(&copies).map(Bone::to_value).collect();
    let out = clean_bones(&all);
    let added = out.len() - list.len();
    (out, added)
}

fn distance_to(p: [f64; 3], a: [f64; 3], b: [f64; 3]) -> f64 {
    let ab = [0, 1, 2].map(|i| b[i] - a[i]);
    let ap = [0, 1, 2].map(|i| p[i] - a[i]);
    let len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    let t = if len2 > 0.0 { ((ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len2).clamp(0.0, 1.0) } else { 0.0 };
    hypot(&[0, 1, 2].map(|i| ap[i] - ab[i] * t))
}

fn envelope(bone: &Bone, p: [f64; 3]) -> f64 {
    let d = distance_to(p, bone.head, bone.tail);
    if d <= bone.radius {
        return 1.0;
    }
    let reach = bone.radius * bone.falloff;
    if d >= bone.radius + reach {
        return 0.0;
    }
    let x = 1.0 - (d - bone.radius) / reach;
    x * x * (3.0 - 2.0 * x)
}

/// The skin of a mesh.
pub struct Skin {
    /// Four bone numbers per vertex.
    pub joints: Vec<u16>,
    /// Four weights per vertex.
    pub weights: Vec<f32>,
    /// How many vertices.
    pub vertices: usize,
    /// How many went to the nearest bone.
    pub fallback: usize,
}

impl Skin {
    /// How many bones pull on some vertex.
    pub fn bones_used(&self) -> usize {
        self.joints.iter().zip(&self.weights).filter(|(_, w)| **w > 0.0).map(|(j, _)| *j).collect::<HashSet<_>>().len()
    }
}

/// The four strongest bones of every vertex, weights adding up to 1.
pub fn skin_weights(bones: &[Bone], positions: &[f32]) -> Skin {
    let n = positions.len() / 3;
    let mut skin = Skin { joints: vec![0; n * 4], weights: vec![0.0; n * 4], vertices: n, fallback: 0 };
    if bones.is_empty() {
        skin.fallback = n;
        return skin;
    }
    for v in 0..n {
        let p = [0, 1, 2].map(|i| f64::from(positions[v * 3 + i]));
        let mut pulls: Vec<(usize, f64)> = bones.iter().enumerate().map(|(b, bone)| (b, envelope(bone, p))).filter(|x| x.1 > 0.0).collect();
        if pulls.is_empty() {
            let (mut best, mut near) = (0, f64::INFINITY);
            for (b, bone) in bones.iter().enumerate() {
                let d = distance_to(p, bone.head, bone.tail) - bone.radius;
                if d < near {
                    (near, best) = (d, b);
                }
            }
            pulls.push((best, 1.0));
            skin.fallback += 1;
        }
        pulls.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        pulls.truncate(MAX_INFLUENCES);
        let sum = pulls.iter().fold(0.0, |s, x| s + x.1);
        for (k, (b, w)) in pulls.into_iter().enumerate() {
            skin.joints[v * 4 + k] = b as u16;
            skin.weights[v * 4 + k] = (w / sum) as f32;
        }
    }
    skin
}

fn euler_to_quat(r: [f64; 3]) -> [f64; 4] {
    let h = PI / 360.0;
    let [sx, sy, sz] = r.map(|v| v8_math::sin(v * h));
    let [cx, cy, cz] = r.map(|v| v8_math::cos(v * h));
    [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz]
}

fn slerp(a: [f64; 4], b: [f64; 4], u: f64) -> [f64; 4] {
    let mut d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    let sign = if d < 0.0 { -1.0 } else { 1.0 };
    d = d.abs();
    let (mut ka, mut kb) = (1.0 - u, u);
    if d < 0.9995 {
        let th = v8_math::acos(d);
        let sn = v8_math::sin(th);
        ka = v8_math::sin((1.0 - u) * th) / sn;
        kb = v8_math::sin(u * th) / sn;
    }
    let q = [0, 1, 2, 3].map(|i| ka * a[i] + kb * sign * b[i]);
    let n = hypot(&q);
    let n = if n == 0.0 || n.is_nan() { 1.0 } else { n };
    q.map(|v| v / n)
}

fn ease_at(e: &str, u: f64) -> f64 {
    let x = u.clamp(0.0, 1.0);
    match e {
        "hold" => f64::from(u8::from(x >= 1.0)),
        "ease" => x * x * (3.0 - 2.0 * x),
        "in" => x * x,
        "out" => x * (2.0 - x),
        _ => x,
    }
}

/// The move and turn of the keys at time `t`.
fn sample(keys: &[Key], t: f64) -> ([f64; 3], [f64; 4]) {
    let (first, last) = (&keys[0], &keys[keys.len() - 1]);
    if t <= first.t {
        return (first.p, euler_to_quat(first.r));
    }
    if t >= last.t {
        return (last.p, euler_to_quat(last.r));
    }
    let i = keys.iter().skip(1).take_while(|k| k.t <= t).count();
    let (a, b) = (&keys[i], &keys[i + 1]);
    let u = ease_at(a.e, (t - a.t) / (b.t - a.t));
    ([0, 1, 2].map(|j| a.p[j] + (b.p[j] - a.p[j]) * u), slerp(euler_to_quat(a.r), euler_to_quat(b.r), u))
}

/// Adds the skeleton to a GLB whose skinned mesh nodes are marked with `extras.kesherSkin.m` (`addSkinToGlb`).
pub fn add_skin_to_glb(file: Vec<u8>, list: &[Bone]) -> Vec<u8> {
    let cleaned: Vec<Value> = list.iter().map(Bone::to_value).collect();
    let list = clean_bones(&cleaned);
    let Some(glb::Glb { mut json, bin }) = glb::read_glb(&file) else { return file };
    let matrix = |n: &Value| match n.get("extras").and_then(|e| e.get("kesherSkin")).and_then(|k| k.get("m")) {
        Some(Value::Arr(m)) if m.len() == 16 => Some(m.iter().map(|v| finite(Some(v)).unwrap_or(0.0)).collect::<Vec<_>>()),
        _ => None,
    };
    let marked: Vec<(usize, Vec<f64>)> = glb::list(&json, "nodes").iter().enumerate().filter(|(_, n)| n.get("mesh").is_some()).filter_map(|(i, n)| Some((i, matrix(n)?))).collect();
    if list.is_empty() || marked.is_empty() {
        return file;
    }
    if !json.get("scenes").is_some_and(|s| !matches!(s, Value::Null)) {
        set(&mut json, "scenes", Value::Arr(vec![obj([("nodes", Value::Arr(Vec::new()))])]));
    }
    let scene = at(&json, "scene").filter(|&s| glb::item(&json, "scenes", s).is_some()).unwrap_or(0);
    let mut roots: Vec<Value> = glb::item(&json, "scenes", scene).map(|s| glb::list(s, "nodes").to_vec()).unwrap_or_default();
    let root = if roots.len() == 1 { roots[0].as_f64().map(|r| r as usize) } else { None };
    let first = glb::list(&json, "nodes").len();
    let slot: HashMap<&str, usize> = list.iter().enumerate().map(|(i, b)| (b.id.as_str(), i)).collect();
    let up = |b: &Bone| b.parent.as_deref().and_then(|p| slot.get(p)).map_or([0.0; 3], |&i| list[i].head);
    {
        let nodes = list_mut(&mut json, "nodes");
        for b in &list {
            let from = up(b);
            let translation = numbers(&[0, 1, 2].map(|i| b.head[i] - from[i]));
            nodes.push(obj([("name", Value::text(b.id.clone())), ("translation", translation), ("extras", obj([("kesherBone", Value::Bool(true))]))]));
        }
        for (i, b) in list.iter().enumerate() {
            if let Some(&p) = b.parent.as_deref().and_then(|p| slot.get(p)) {
                list_mut(&mut nodes[first + p], "children").push(int(first + i));
            }
        }
    }
    let joints: Vec<Value> = (0..list.len()).map(|i| int(first + i)).collect();
    let tops: Vec<Value> = list.iter().enumerate().filter(|(_, b)| b.parent.is_none()).map(|(i, _)| int(first + i)).collect();
    match root.filter(|&r| r < first) {
        Some(r) => list_mut(&mut list_mut(&mut json, "nodes")[r], "children").extend(tops),
        None => roots.extend(tops),
    }
    if let Some(s) = list_mut(&mut json, "scenes").get_mut(scene) {
        set(s, "nodes", Value::Arr(roots));
    }
    if !matches!(json.get("buffers"), Some(Value::Arr(_))) {
        set(&mut json, "buffers", Value::Arr(vec![obj([("byteLength", int(0))])]));
    }
    list_mut(&mut json, "bufferViews");
    list_mut(&mut json, "accessors");
    list_mut(&mut json, "skins");
    let mut data = bin;
    data.resize((data.len() + 3) & !3, 0);
    // Appends one float block with its view and accessor.
    let add = |json: &mut Value, data: &mut Vec<u8>, values: &[f32], count: usize, kind: &str, extra: Vec<(&str, Value)>| -> usize {
        let bytes = glb::float_bytes(values);
        let views = list_mut(json, "bufferViews");
        views.push(obj([("buffer", int(0)), ("byteOffset", int(data.len())), ("byteLength", int(bytes.len()))]));
        let mut accessor = obj([("bufferView", int(views.len() - 1)), ("componentType", int(5126)), ("count", int(count)), ("type", Value::text(kind))]);
        for (k, v) in extra {
            set(&mut accessor, k, v);
        }
        data.extend(bytes);
        let accessors = list_mut(json, "accessors");
        accessors.push(accessor);
        accessors.len() - 1
    };
    let mut skin_of: HashMap<String, usize> = HashMap::new();
    for (node, m) in marked {
        let key = numbers(&m).write();
        let skin = match skin_of.get(&key) {
            Some(&s) => s,
            None => {
                let m: Vec<f64> = m.iter().map(|&v| if v.is_finite() { v } else { 0.0 }).collect();
                let mut matrices = vec![0.0f32; list.len() * 16];
                for (i, b) in list.iter().enumerate() {
                    for c in 0..4 {
                        for r in 0..4 {
                            matrices[i * 16 + 4 * c + r] = (m[4 * c + r] - if r < 3 { b.head[r] * m[4 * c + 3] } else { 0.0 }) as f32;
                        }
                    }
                }
                let accessor = add(&mut json, &mut data, &matrices, list.len(), "MAT4", Vec::new());
                let mut skin = obj([("name", Value::text("kesher")), ("joints", Value::Arr(joints.clone())), ("inverseBindMatrices", int(accessor))]);
                if let Some(r) = root {
                    set(&mut skin, "skeleton", int(r));
                }
                let skins = list_mut(&mut json, "skins");
                skins.push(skin);
                skin_of.insert(key, skins.len() - 1);
                skins.len() - 1
            }
        };
        let n = &mut list_mut(&mut json, "nodes")[node];
        set(n, "skin", int(skin));
        if let Some(extras) = glb::get_mut(n, "extras") {
            set(extras, "kesherSkin", Value::Bool(true));
        }
    }
    let animated: Vec<(usize, &Bone)> = list.iter().enumerate().filter(|(_, b)| !b.anim.is_empty()).collect();
    if !animated.is_empty() {
        let fps = 30.0;
        let d = animated.iter().map(|(_, b)| b.anim[b.anim.len() - 1].t).fold(f64::NEG_INFINITY, f64::max).max(0.1);
        let times: Vec<f64> = (0..(d * fps).ceil() as usize + 1).map(|i| d.min(i as f64 / fps)).collect();
        let stored: Vec<f32> = times.iter().map(|&t| t as f32).collect();
        let extra = vec![("min", numbers(&[times[0]])), ("max", numbers(&[times[times.len() - 1]]))];
        let input = add(&mut json, &mut data, &stored, stored.len(), "SCALAR", extra);
        let animations = list_mut(&mut json, "animations");
        let which = animations.iter().position(|a| a.get("name").and_then(Value::as_str) == Some("kesher")).unwrap_or_else(|| {
            animations.push(obj([("name", Value::text("kesher")), ("samplers", Value::Arr(Vec::new())), ("channels", Value::Arr(Vec::new()))]));
            animations.len() - 1
        });
        list_mut(&mut animations[which], "samplers");
        list_mut(&mut animations[which], "channels");
        for (i, b) in animated {
            let from = up(b);
            let (mut moves, mut turns) = (Vec::new(), Vec::new());
            for &t in &times {
                let (p, q) = sample(&b.anim, t);
                moves.extend([0, 1, 2].map(|k| (b.head[k] - from[k] + p[k]) as f32));
                turns.extend(q.map(|v| v as f32));
            }
            for (path, values, kind, width) in [("translation", moves, "VEC3", 3), ("rotation", turns, "VEC4", 4)] {
                let output = add(&mut json, &mut data, &values, values.len() / width, kind, Vec::new());
                let anim = &mut list_mut(&mut json, "animations")[which];
                let samplers = list_mut(anim, "samplers");
                samplers.push(obj([("input", int(input)), ("output", int(output)), ("interpolation", Value::text("LINEAR"))]));
                let sampler = samplers.len() - 1;
                list_mut(anim, "channels").push(obj([("sampler", int(sampler)), ("target", obj([("node", int(first + i)), ("path", Value::text(path))]))]));
            }
        }
    }
    let length = int(data.len());
    if let Some(first) = list_mut(&mut json, "buffers").first_mut() {
        set(first, "byteLength", length);
    }
    glb::write_glb(&json, &data)
}
