//! The 3D mesh tools, second half (K148): `model_bones`, `model_subdivide`, `model_collision`, `model_solidify` and
//! `model_origin`, as model-bones-tool.ts, model-subdivide-tool.ts, model-collision-tool.ts, model-solidify-tool.ts and
//! model-origin-tool.ts do them. The GLB they write is byte for byte the TypeScript's. Library only, no endpoint.

use std::fs;
use std::path::Path;

use super::mesh::glb::{self, at, int, list, numbers, obj, set, Writer};
use super::mesh::skin::{self, finite, Bone};
use super::mesh::{self, collision, maths, origin, plural};
use crate::json::Value;

const MAX_OPS: usize = 200;
const MAX_VERTICES: usize = 400_000;
const NOT_GLB: &str = "That is not a GLB file.";

fn no_mesh(mesh: Option<&str>) -> String {
    match mesh.filter(|m| !m.is_empty()) {
        Some(m) => format!("No mesh named \"{m}\" in that GLB."),
        None => "That GLB has no mesh.".to_string(),
    }
}

fn nothing(verb: &str, notes: &[String]) -> String {
    if notes.is_empty() {
        format!("Nothing to {verb}.")
    } else {
        format!("Nothing to {verb} ({}).", notes[..notes.len().min(4)].join("; "))
    }
}

fn first(items: &[String], n: usize, separator: &str) -> String {
    items[..items.len().min(n)].join(separator)
}

/// What [`subdivide_glb`] made.
pub struct Subdivided {
    /// The new file.
    pub bytes: Vec<u8>,
    /// Meshes picked.
    pub meshes: usize,
    /// Primitives changed.
    pub primitives: usize,
    /// Triangles before.
    pub tris_before: f64,
    /// Triangles after.
    pub tris_after: f64,
    /// What was not carried over or not changed.
    pub dropped: Vec<String>,
}

/// Subdivides the meshes of a GLB, `levels` (1 to 3) times.
pub fn subdivide_glb(file: &[u8], levels: u32, mesh: Option<&str>) -> Result<Subdivided, String> {
    let read = glb::read_glb(file).ok_or(NOT_GLB)?;
    let meshes = glb::pick_meshes(&read.json, mesh);
    if meshes.is_empty() {
        return Err(no_mesh(mesh));
    }
    let mut writer = Writer::new(read);
    let (mut skipped, mut plan) = (Vec::new(), Vec::new());
    let (mut before, mut after) = (0.0, 0.0);
    for &m in &meshes {
        for (p, prim) in glb::prims(&writer.json, m).into_iter().enumerate() {
            let label = glb::mesh_label(&writer.json, m);
            if !glb::triangles(&prim) {
                skipped.push(format!("{label}: not a triangle mesh"));
                continue;
            }
            if glb::has_attribute(&prim, "JOINTS_0") || glb::morphs(&prim) {
                skipped.push(format!("{label}: skinned or morphing meshes are not changed"));
                continue;
            }
            let (json, bin) = (&writer.json, writer.bin());
            let positions = glb::read_floats(json, bin, glb::attribute(&prim, "POSITION"));
            let index = prim.get("indices").map(|_| glb::read_indices(json, bin, at(&prim, "indices"))).transpose();
            let uv = glb::has_attribute(&prim, "TEXCOORD_0").then(|| glb::read_floats(json, bin, glb::attribute(&prim, "TEXCOORD_0"))).transpose();
            let (positions, index, uv) = match (positions, index, uv) {
                (Ok(p), Ok(i), Ok(u)) => (p, i, u),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => {
                    skipped.push(format!("{label}: {e}"));
                    continue;
                }
            };
            let kind = |name: &str| glb::attribute(&prim, name).and_then(|a| glb::item(json, "accessors", a)).and_then(|a| a.get("type")).and_then(Value::as_str);
            if kind("POSITION") != Some("VEC3") || (uv.is_some() && kind("TEXCOORD_0") != Some("VEC2")) {
                skipped.push(format!("{label}: unusual attribute shape"));
                continue;
            }
            if uv.as_ref().is_some_and(|u| u.len() as f64 / 2.0 != positions.len() as f64 / 3.0) {
                skipped.push(format!("{label}: the uv does not fit the corners"));
                continue;
            }
            let tris = index.as_ref().map_or(positions.len() as f64 / 3.0, |i| i.len() as f64) / 3.0;
            before += tris;
            after += tris * 4f64.powi(levels as i32);
            plan.push((m, p, prim, positions, index, uv));
        }
    }
    if plan.is_empty() {
        return Err(nothing("change", &skipped));
    }
    if after > maths::SUBDIVIDE_TRIS {
        return Err(format!("That would make {} triangles; the most is {}. Try fewer levels or a smaller mesh.", Value::number(after).write(), maths::SUBDIVIDE_TRIS));
    }
    let mut dropped: Vec<String> = Vec::new();
    let primitives = plan.len();
    for (m, p, mut prim, positions, index, uv) in plan {
        let r = maths::subdivide(&positions, index.as_deref(), uv.as_deref(), levels)?;
        if let Some(Value::Obj(members)) = prim.get("attributes") {
            for (k, _) in members {
                if !["POSITION", "NORMAL", "TEXCOORD_0"].contains(&k.as_str()) && !dropped.contains(k) {
                    dropped.push(k.clone());
                }
            }
        }
        let normals = maths::smooth_normals(&r.positions, &r.index);
        writer.set_prim(&mut prim, &r.positions, Some(&normals), r.uv.as_deref(), &r.index);
        glb::put_prim(&mut writer.json, m, p, prim);
    }
    dropped.extend(skipped);
    Ok(Subdivided { bytes: writer.finish(), meshes: meshes.len(), primitives, tris_before: before, tris_after: after, dropped })
}

/// What [`solidify_glb`] made.
pub struct Solidified {
    /// The new file.
    pub bytes: Vec<u8>,
    /// Meshes changed.
    pub meshes: usize,
    /// Triangles before.
    pub tris_before: usize,
    /// Triangles after.
    pub tris_after: usize,
    /// Open edges closed with walls.
    pub borders: usize,
    /// What was left alone.
    pub notes: Vec<String>,
}

/// Gives a GLB's meshes a thickness.
pub fn solidify_glb(file: &[u8], thickness: f64, outward: bool, mesh: Option<&str>) -> Result<Solidified, String> {
    if !thickness.is_finite() || thickness <= 0.0 {
        return Err("The thickness must be a number above 0, in the model's own units (a model in metres: 0.01 is one centimetre).".to_string());
    }
    let read = glb::read_glb(file).ok_or(NOT_GLB)?;
    let meshes = glb::pick_meshes(&read.json, mesh);
    if meshes.is_empty() {
        return Err(no_mesh(mesh));
    }
    let animated = glb::animated(&read.json);
    let mut writer = Writer::new(read);
    let mut notes = Vec::new();
    let (mut done, mut before, mut after, mut borders) = (0, 0, 0, 0);
    for m in meshes {
        let label = glb::mesh_label(&writer.json, m);
        if list(&writer.json, "nodes").iter().enumerate().any(|(i, n)| at(n, "mesh") == Some(m) && (n.get("skin").is_some() || animated.contains(&i))) {
            notes.push(format!("{label}: skinned or animated meshes are not changed"));
            continue;
        }
        let prims = glb::prims(&writer.json, m);
        let mut made = Vec::new();
        let mut fine = true;
        for prim in &prims {
            let solid = glb::read_plain_prim(&writer.json, writer.bin(), prim).map_err(str::to_string).and_then(|src| {
                let tris = src.index.as_ref().map_or(src.positions.len() as f64 / 3.0, |i| i.len() as f64) / 3.0;
                if tris > maths::SOLIDIFY_TRIS as f64 {
                    return Err(format!("too many triangles (the most is {})", maths::SOLIDIFY_TRIS));
                }
                maths::solidify(&src.positions, src.index.as_deref(), src.uv.as_deref(), src.normals.as_deref(), thickness, outward).map_err(str::to_string)
            });
            match solid {
                Ok(s) => made.push(s),
                Err(why) => {
                    notes.push(format!("{label}: {why}"));
                    fine = false;
                    break;
                }
            }
        }
        if !fine || made.is_empty() {
            continue;
        }
        for (p, (mut prim, s)) in prims.into_iter().zip(made).enumerate() {
            writer.set_prim(&mut prim, &s.positions, s.normals.as_deref(), s.uv.as_deref(), &s.index);
            glb::put_prim(&mut writer.json, m, p, prim);
            before += s.tris_before;
            after += s.tris_after;
            borders += s.borders;
        }
        done += 1;
    }
    if done == 0 {
        return Err(nothing("change", &notes));
    }
    Ok(Solidified { bytes: writer.finish(), meshes: done, tris_before: before, tris_after: after, borders, notes })
}

/// What [`collision_glb`] made.
pub struct Collided {
    /// The new file.
    pub bytes: Vec<u8>,
    /// The nodes added, with their shape.
    pub added: Vec<(String, &'static str)>,
    /// What was left alone.
    pub notes: Vec<String>,
}

/// What [`collision_glb`] is asked for.
pub struct CollisionOptions<'a> {
    /// auto, box, sphere, capsule or hull.
    pub shape: &'a str,
    /// generic, unreal, unity or godot.
    pub engine: &'a str,
    /// The most corners of a hull (0: the default).
    pub max_corners: f64,
    /// A node or mesh name.
    pub mesh: Option<&'a str>,
}

/// `/^(UBX|USP|UCP|UCX)_|_collision_|_Collider_|-convcolonly$/`.
fn is_collision_name(name: &str) -> bool {
    ["UBX_", "USP_", "UCP_", "UCX_"].iter().any(|p| name.starts_with(p)) || name.contains("_collision_") || name.contains("_Collider_") || name.ends_with("-convcolonly")
}

/// Adds collision nodes to a GLB.
pub fn collision_glb(file: &[u8], o: &CollisionOptions<'_>) -> Result<Collided, String> {
    if !collision::SHAPES.contains(&o.shape) {
        return Err(format!("shape must be one of {}.", collision::SHAPES.join(", ")));
    }
    if !collision::ENGINES.contains(&o.engine) {
        return Err(format!("engine must be one of {}.", collision::ENGINES.join(", ")));
    }
    let read = glb::read_glb(file).ok_or(NOT_GLB)?;
    let wanted = glb::pick_meshes(&read.json, o.mesh);
    if wanted.is_empty() {
        return Err(no_mesh(o.mesh));
    }
    let animated = glb::animated(&read.json);
    let original = list(&read.json, "nodes").to_vec();
    let mut parent_of = std::collections::HashMap::new();
    for (i, n) in original.iter().enumerate() {
        for c in list(n, "children") {
            if let Some(c) = c.as_f64() {
                parent_of.insert(c as usize, i);
            }
        }
    }
    let scene = at(&read.json, "scene").filter(|&s| glb::item(&read.json, "scenes", s).is_some()).unwrap_or(0);
    let mut writer = Writer::new(read);
    glb::list_mut(&mut writer.json, "meshes");
    let (mut notes, mut added) = (Vec::new(), Vec::new());
    let mut count = std::collections::HashMap::new();
    for (ni, node) in original.iter().enumerate() {
        let Some(m) = at(node, "mesh").filter(|m| wanted.contains(m)) else { continue };
        let name = node.get("name").and_then(Value::as_str);
        if is_collision_name(name.unwrap_or("")) {
            continue;
        }
        let label = name
            .map(str::to_string)
            .or_else(|| glb::item(&writer.json, "meshes", m).and_then(|x| x.get("name")).and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| format!("node {ni}"));
        if node.get("skin").is_some() || animated.contains(&ni) {
            notes.push(format!("{label}: skinned or animated meshes get no collision"));
            continue;
        }
        let mut all: Vec<f32> = Vec::new();
        let mut bad = "";
        for prim in glb::prims(&writer.json, m) {
            match glb::read_plain_prim(&writer.json, writer.bin(), &prim) {
                Ok(src) => all.extend(src.positions),
                Err(why) => {
                    bad = why;
                    break;
                }
            }
            if all.len() / 3 > collision::CORNERS {
                bad = "too many corners";
                break;
            }
        }
        if !bad.is_empty() || all.is_empty() {
            notes.push(format!("{label}: {}", if bad.is_empty() { "no corners" } else { bad }));
            continue;
        }
        let made = collision::collision_shape(&all, o.shape, o.max_corners).and_then(|s| Ok((collision::shape_mesh(&s)?, s)));
        let (triangles, shape) = match made {
            Ok(made) => made,
            Err(why) => {
                notes.push(format!("{label}: {why}"));
                continue;
            }
        };
        let i = count.entry(label.clone()).or_insert(0);
        let part = collision::collision_name(o.engine, shape.kind(), &label, *i);
        *i += 1;
        let mut prim = obj([("attributes", Value::Obj(Vec::new()))]);
        writer.set_prim(&mut prim, &triangles.positions, None, None, &triangles.index);
        let meshes = glb::list_mut(&mut writer.json, "meshes");
        meshes.push(obj([("name", Value::text(part.clone())), ("primitives", Value::Arr(vec![prim]))]));
        let mesh_at = meshes.len() - 1;
        let round = |v: &[f64]| numbers(&v.iter().map(|x| maths::round(x * 1e5) / 1e5).collect::<Vec<_>>());
        let one = |x: f64| Value::number(maths::round(x * 1e5) / 1e5);
        let mut extra = obj([("shape", Value::text(shape.kind())), ("engine", Value::text(o.engine))]);
        match &shape {
            collision::Shape::Box { center, half } => {
                set(&mut extra, "center", round(center));
                set(&mut extra, "half", round(half));
            }
            collision::Shape::Sphere { center, radius } => {
                set(&mut extra, "center", round(center));
                set(&mut extra, "radius", one(*radius));
            }
            collision::Shape::Capsule { center, axis, radius, half } => {
                set(&mut extra, "center", round(center));
                set(&mut extra, "halfHeight", one(*half));
                set(&mut extra, "radius", one(*radius));
                set(&mut extra, "axis", int(*axis));
            }
            collision::Shape::Hull(_) => {}
        }
        let mut clone = obj([("name", Value::text(part.clone())), ("mesh", int(mesh_at)), ("extras", obj([("kesherCollision", extra)]))]);
        for key in ["translation", "rotation", "scale", "matrix"] {
            if let Some(v) = node.get(key).filter(|v| matches!(v, Value::Arr(_))) {
                set(&mut clone, key, v.clone());
            }
        }
        let nodes = glb::list_mut(&mut writer.json, "nodes");
        nodes.push(clone);
        let new = nodes.len() - 1;
        match parent_of.get(&ni) {
            Some(&p) => glb::list_mut(&mut nodes[p], "children").push(int(new)),
            None => {
                if let Some(Value::Arr(scenes)) = glb::get_mut(&mut writer.json, "scenes") {
                    if let Some(s) = scenes.get_mut(scene) {
                        glb::list_mut(s, "nodes").push(int(new));
                    }
                }
            }
        }
        added.push((part, shape.kind()));
    }
    if added.is_empty() {
        return Err(nothing("add", &notes));
    }
    Ok(Collided { bytes: writer.finish(), added, notes })
}

/// A vector turned by a unit quaternion.
fn rotate(q: [f64; 4], v: [f64; 3]) -> [f64; 3] {
    let [x, y, z, w] = q;
    let [vx, vy, vz] = v;
    let (tx, ty, tz) = (2.0 * (y * vz - z * vy), 2.0 * (z * vx - x * vz), 2.0 * (x * vy - y * vx));
    [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)]
}

/// A node's numbers, or their default when the member is absent.
fn part<const N: usize>(node: &Value, key: &str, default: [f64; N]) -> [f64; N] {
    match node.get(key) {
        Some(Value::Arr(v)) => std::array::from_fn(|i| v.get(i).and_then(Value::as_f64).unwrap_or(f64::NAN)),
        _ => default,
    }
}

/// What [`origin_glb`] made.
pub struct Moved {
    /// The new file.
    pub bytes: Vec<u8>,
    /// Meshes moved.
    pub moved: usize,
    /// What was left alone.
    pub skipped: Vec<String>,
}

/// Where a pick mode looks.
#[derive(Default)]
pub struct Where {
    /// For vertex and face.
    pub near: Option<Vec<f64>>,
    /// For point.
    pub point: Option<Vec<f64>>,
}

/// Moves the origin of the meshes of a GLB.
pub fn origin_glb(file: &[u8], mode: &str, mesh: Option<&str>, place: &Where) -> Result<Moved, String> {
    if !origin::MODES.contains(&mode) && !origin::PICK_MODES.contains(&mode) {
        let all: Vec<&str> = origin::MODES.iter().chain(&origin::PICK_MODES).copied().collect();
        return Err(format!("mode must be one of {}.", all.join(", ")));
    }
    let three = |v: &Option<Vec<f64>>| v.as_ref().filter(|v| v.len() == 3 && v.iter().all(|x| x.is_finite())).map(|v| [v[0], v[1], v[2]]);
    let (near, point) = (three(&place.near), three(&place.point));
    if (mode == "vertex" || mode == "face") && near.is_none() {
        let what = if mode == "vertex" { "corner" } else { "triangle" };
        return Err(format!("mode {mode} needs near: [x, y, z], a point in the mesh's own units; the nearest {what} becomes the origin."));
    }
    if mode == "point" && point.is_none() {
        return Err("mode point needs point: [x, y, z] in the mesh's own units.".to_string());
    }
    let read = glb::read_glb(file).ok_or(NOT_GLB)?;
    let animated = glb::animated(&read.json);
    let users: Vec<usize> = list(&read.json, "nodes").iter().filter_map(|n| at(n, "mesh")).collect();
    let mut writer = Writer::new(read);
    let mut skipped = Vec::new();
    let (mut moved, mut matched) = (0, 0);
    for ni in 0..list(&writer.json, "nodes").len() {
        let node = list(&writer.json, "nodes")[ni].clone();
        let Some(m) = at(&node, "mesh") else { continue };
        let label = node
            .get("name")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| glb::item(&writer.json, "meshes", m).and_then(|x| x.get("name")).and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| format!("node {ni}"));
        if mesh.filter(|s| !s.is_empty()).is_some_and(|s| !glb::named(&writer.json, &node, s)) {
            continue;
        }
        matched += 1;
        let prims = glb::prims(&writer.json, m);
        let skip = if node.get("skin").is_some() || prims.iter().any(|p| glb::has_attribute(p, "JOINTS_0") || glb::morphs(p)) {
            "skinned or morphing"
        } else if animated.contains(&ni) {
            "animated"
        } else if node.get("matrix").is_some() {
            "placed by a matrix"
        } else if users.iter().filter(|&&u| u == m).count() > 1 {
            "its mesh is shared by other nodes"
        } else if prims.is_empty() || prims.iter().any(|p| !glb::triangles(p)) {
            "not a triangle mesh"
        } else {
            ""
        };
        if !skip.is_empty() {
            skipped.push(format!("{label}: {skip}"));
            continue;
        }
        let reads: Vec<_> = prims.iter().map(|p| glb::read_floats(&writer.json, writer.bin(), glb::attribute(p, "POSITION"))).collect();
        let bad = reads.iter().find_map(|r| r.as_ref().err().copied());
        if bad.is_some() || reads.iter().any(|r| r.as_ref().is_ok_and(|r| !r.len().is_multiple_of(3))) {
            skipped.push(format!("{label}: {}", bad.unwrap_or("unusual positions")));
            continue;
        }
        let all: Vec<Vec<f32>> = reads.into_iter().filter_map(Result::ok).collect();
        let t = part(&node, "translation", [0.0; 3]);
        let q = part(&node, "rotation", [0.0, 0.0, 0.0, 1.0]);
        let s = part(&node, "scale", [1.0; 3]);
        if s.iter().any(|&v| v == 0.0 || v.is_nan()) {
            skipped.push(format!("{label}: a zero scale"));
            continue;
        }
        let unrot = rotate([-q[0], -q[1], -q[2], q[3]], [-t[0], -t[1], -t[2]]);
        let mut pick = origin::Pick { world: [unrot[0] / s[0], unrot[1] / s[1], unrot[2] / s[2]], ..origin::Pick::default() };
        let joined: Vec<f32> = all.concat();
        let mut index = Vec::new();
        match mode {
            "vertex" => pick.vertex = near.and_then(|n| origin::nearest_vertex(&joined, n)),
            "point" => pick.point = point,
            "face" => {
                let mut base = 0;
                let mut bad = None;
                for (prim, positions) in prims.iter().zip(&all) {
                    let n = (positions.len() / 3) as u32;
                    match prim.get("indices").map(|_| glb::read_indices(&writer.json, writer.bin(), at(prim, "indices"))) {
                        Some(Ok(ix)) => index.extend(ix.into_iter().map(|v| v.wrapping_add(base))),
                        Some(Err(why)) => {
                            bad = Some(why);
                            break;
                        }
                        None => index.extend((0..n).map(|v| v + base)),
                    }
                    base += n;
                }
                if let Some(why) = bad {
                    skipped.push(format!("{label}: {why}"));
                    continue;
                }
                pick.face = near.and_then(|n| origin::nearest_face(&joined, &index, n));
                pick.index = Some(&index);
            }
            _ => {}
        }
        let Some(point) = origin::origin_point(&joined, mode, &pick) else {
            skipped.push(format!("{label}: the origin could not be worked out"));
            continue;
        };
        if origin::is_at_origin(&joined, point) {
            skipped.push(format!("{label}: the origin is already there"));
            continue;
        }
        for (p, (mut prim, positions)) in prims.into_iter().zip(&all).enumerate() {
            let at = writer.positions(&origin::recentre(positions, point));
            if let Some(attributes) = glb::get_mut(&mut prim, "attributes") {
                set(attributes, "POSITION", int(at));
            }
            glb::put_prim(&mut writer.json, m, p, prim);
        }
        let turned = rotate(q, [point[0] * s[0], point[1] * s[1], point[2] * s[2]]);
        let nodes = glb::list_mut(&mut writer.json, "nodes");
        set(&mut nodes[ni], "translation", numbers(&[t[0] + turned[0], t[1] + turned[1], t[2] + turned[2]]));
        for c in list(&node, "children").iter().filter_map(Value::as_f64) {
            let Some(child) = nodes.get_mut(c as usize) else { continue };
            if let Some(Value::Arr(matrix)) = glb::get_mut(child, "matrix") {
                for (k, v) in point.iter().enumerate() {
                    if let Some(slot) = matrix.get_mut(12 + k) {
                        *slot = Value::number(slot.as_f64().unwrap_or(f64::NAN) - v);
                    }
                }
            } else {
                let ct = part(child, "translation", [0.0; 3]);
                set(child, "translation", numbers(&[ct[0] - point[0], ct[1] - point[1], ct[2] - point[2]]));
            }
        }
        moved += 1;
    }
    if matched == 0 {
        return Err(no_mesh(mesh));
    }
    if moved == 0 {
        return Err(nothing("change", &skipped));
    }
    Ok(Moved { bytes: writer.finish(), moved, skipped })
}

/// A name made safe for a file.
pub fn rig_name(s: Option<&Value>) -> String {
    let text = s.and_then(Value::as_str).unwrap_or("");
    let n: String = text.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').take(60).collect();
    let n = if n.is_empty() { "Rig".to_string() } else { n };
    let lower = n.to_ascii_lowercase();
    let numbered = lower.len() == 4 && (lower.starts_with("com") || lower.starts_with("lpt")) && lower.ends_with(|c: char| c.is_ascii_digit());
    if ["con", "prn", "aux", "nul"].contains(&lower.as_str()) || numbered {
        format!("{n}_")
    } else {
        n
    }
}

fn point(v: Option<&Value>) -> Option<[f64; 3]> {
    match v {
        Some(Value::Arr(v)) if v.len() >= 3 => Some([finite(v.first())?, finite(v.get(1))?, finite(v.get(2))?]),
        _ => None,
    }
}

/// `String(value)` for a message.
pub(super) fn shown(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(items)) => items
            .iter()
            .map(|item| if matches!(item, Value::Null) { String::new() } else { shown(Some(item)) })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Obj(_)) => "[object Object]".to_string(),
        Some(v) => v.write(),
    }
}

/// What [`apply_bone_ops`] made.
pub struct Applied {
    /// The new rig.
    pub bones: Vec<Bone>,
    /// Operations done.
    pub applied: usize,
    /// A line per skipped one.
    pub skipped: Vec<String>,
}

/// Applies the bone operations in order; one failed operation never stops the rest.
pub fn apply_bone_ops(start: Vec<Bone>, ops: &[Value]) -> Applied {
    let mut bones = start;
    let mut applied = 0;
    let mut skipped = Vec::new();
    for o in ops.iter().take(MAX_OPS) {
        let text = |k: &str| o.get(k).and_then(Value::as_str);
        let find = |bones: &[Bone], v: Option<&Value>| v.and_then(Value::as_str).and_then(|id| bones.iter().position(|b| b.id == id));
        let fresh = |bones: &[Bone]| (bones.len() + 1..).map(|n| format!("bone {n}")).find(|id| !bones.iter().any(|b| b.id == *id)).unwrap_or_default();
        let id = |bones: &[Bone]| text("id").map(str::trim).filter(|s| !s.is_empty()).map_or_else(|| fresh(bones), |s| crate::engines::js::head(s, 60).to_string());
        let number = |k: &str| finite(o.get(k));
        // Adds one bone through `cleanBones`, which drops it when the rig is full.
        let grow = |bones: &[Bone], new: Value| -> Result<Vec<Bone>, String> {
            let mut all: Vec<Value> = bones.iter().map(Bone::to_value).collect();
            all.push(new);
            let next = skin::clean_bones(&all);
            if next.len() == bones.len() {
                Err(format!("the most bones in one rig is {}", skin::MAX_BONES))
            } else {
                Ok(next)
            }
        };
        let result: Result<Vec<Bone>, String> = match text("op") {
            Some("add") => match (point(o.get("head")), point(o.get("tail"))) {
                (Some(_), Some(_)) => {
                    let id = id(&bones);
                    if bones.iter().any(|b| b.id == id) {
                        Err(format!("\"{id}\" already exists"))
                    } else if o.get("parent").is_some() && find(&bones, o.get("parent")).is_none() {
                        Err(format!("parent \"{}\" not found", shown(o.get("parent"))))
                    } else {
                        let mut new = obj([("id", Value::text(id))]);
                        for k in ["head", "tail", "radius", "falloff", "parent"] {
                            if let Some(v) = o.get(k) {
                                set(&mut new, k, v.clone());
                            }
                        }
                        grow(&bones, new)
                    }
                }
                _ => Err("head and tail need three numbers each".to_string()),
            },
            Some("child") => match find(&bones, o.get("parent")) {
                None => Err(format!("parent \"{}\" not found", shown(o.get("parent")))),
                Some(pi) => {
                    let p = bones[pi].clone();
                    let id = id(&bones);
                    if bones.iter().any(|b| b.id == id) {
                        Err(format!("\"{id}\" already exists"))
                    } else {
                        let tail = point(o.get("tail")).unwrap_or_else(|| [0, 1, 2].map(|k| p.tail[k] + (p.tail[k] - p.head[k])));
                        let new = obj([
                            ("id", Value::text(id)),
                            ("parent", Value::text(p.id.clone())),
                            ("head", numbers(&p.tail)),
                            ("tail", numbers(&tail)),
                            ("radius", Value::number(number("radius").unwrap_or(p.radius))),
                            ("falloff", Value::number(number("falloff").unwrap_or(p.falloff))),
                        ]);
                        grow(&bones, new)
                    }
                }
            },
            Some("set") => match find(&bones, o.get("bone")) {
                None => Err(format!("bone \"{}\" not found", shown(o.get("bone")))),
                Some(i) => {
                    let mut next = bones.clone();
                    next[i].head = point(o.get("head")).unwrap_or(next[i].head);
                    next[i].tail = point(o.get("tail")).unwrap_or(next[i].tail);
                    next[i].radius = number("radius").unwrap_or(next[i].radius);
                    next[i].falloff = number("falloff").unwrap_or(next[i].falloff);
                    let values: Vec<Value> = next.iter().map(Bone::to_value).collect();
                    Ok(skin::clean_bones(&values))
                }
            },
            Some("parent") => match find(&bones, o.get("bone")) {
                None => Err(format!("bone \"{}\" not found", shown(o.get("bone")))),
                Some(i) => match text("parent").filter(|p| !p.is_empty()) {
                    Some(p) if !bones.iter().any(|b| b.id == p) => Err(format!("parent \"{p}\" not found")),
                    p => skin::set_bone_parent(&bones, i, p).ok_or_else(|| "that parent would make a loop".to_string()),
                },
            },
            Some("remove") => match find(&bones, o.get("bone")) {
                None => Err(format!("bone \"{}\" not found", shown(o.get("bone")))),
                Some(i) => Ok(skin::remove_bone(&bones, i)),
            },
            Some("mirror") => {
                let axis = match text("axis") {
                    Some("y") => 1,
                    Some("z") => 2,
                    _ => 0,
                };
                let (mirrored, added) = skin::mirror_bones(&bones, axis, number("center").unwrap_or(0.0));
                if added == 0 {
                    Err("nothing to mirror (the bones are on the plane or already mirrored)".to_string())
                } else {
                    Ok(mirrored)
                }
            }
            _ => Err("unknown operation".to_string()),
        };
        match result {
            Ok(next) => {
                bones = next;
                applied += 1;
            }
            Err(why) => skipped.push(format!("{}: {why}", shown(o.get("op")))),
        }
    }
    Applied { bones, applied, skipped }
}

/// A node's matrix (column-major) from its `matrix` or translation, rotation and scale.
fn node_matrix(n: &Value) -> [f64; 16] {
    if let Some(Value::Arr(m)) = n.get("matrix") {
        if m.len() == 16 && m.iter().all(|v| finite(Some(v)).is_some()) {
            return std::array::from_fn(|i| m[i].as_f64().unwrap_or(0.0));
        }
    }
    let t = part(n, "translation", [0.0; 3]);
    let s = part(n, "scale", [1.0; 3]);
    let [x, y, z, w] = part(n, "rotation", [0.0, 0.0, 0.0, 1.0]);
    let r = [
        1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + z * w), 2.0 * (x * z - y * w),
        2.0 * (x * y - z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + x * w),
        2.0 * (x * z + y * w), 2.0 * (y * z - x * w), 1.0 - 2.0 * (x * x + y * y),
    ];
    [r[0] * s[0], r[1] * s[0], r[2] * s[0], 0.0, r[3] * s[1], r[4] * s[1], r[5] * s[1], 0.0, r[6] * s[2], r[7] * s[2], r[8] * s[2], 0.0, t[0], t[1], t[2], 1.0]
}

/// What [`skin_glb`] made.
pub struct Skinned {
    /// The new file.
    pub bytes: Vec<u8>,
    /// The mesh's name.
    pub name: String,
    /// Vertices.
    pub vertices: usize,
    /// Bones pulling on some vertex.
    pub bones_used: usize,
    /// Vertices outside every bone.
    pub fallback: usize,
}

/// Skins one mesh of a GLB to the rig.
pub fn skin_glb(file: &[u8], bones: &[Bone], mesh: Option<&str>) -> Result<Skinned, String> {
    let glb::Glb { mut json, bin } = glb::read_glb(file).ok_or(NOT_GLB)?;
    let wanted = mesh.filter(|s| !s.is_empty());
    let found = list(&json, "nodes").iter().position(|n| at(n, "mesh").is_some() && wanted.is_none_or(|s| glb::named(&json, n, s)));
    let Some(ni) = found else { return Err(no_mesh(mesh)) };
    let node = list(&json, "nodes")[ni].clone();
    let m = at(&node, "mesh").unwrap_or(0);
    let prims = glb::prims(&json, m);
    let acc = prims.first().and_then(|p| glb::attribute(p, "POSITION")).and_then(|a| glb::item(&json, "accessors", a)).cloned();
    let plain = acc.filter(|a| a.get("type").and_then(Value::as_str) == Some("VEC3") && glb::num(a, "componentType") == Some(5126.0) && a.get("bufferView").is_some());
    let Some(acc) = plain else { return Err("The mesh's positions are not plain floats.".to_string()) };
    let count = glb::num(&acc, "count").unwrap_or(0.0).max(0.0) as usize;
    if count > MAX_VERTICES {
        return Err(format!("That mesh has {count} vertices; the most is {MAX_VERTICES}."));
    }
    let past = || "The mesh's positions run past the file.".to_string();
    let view = at(&acc, "bufferView").and_then(|v| glb::item(&json, "bufferViews", v)).ok_or_else(past)?;
    let stride = glb::num(view, "byteStride").unwrap_or(12.0) as usize;
    let base = (glb::num(view, "byteOffset").unwrap_or(0.0) + glb::num(&acc, "byteOffset").unwrap_or(0.0)).max(0.0) as usize;
    if count > 0 && base.saturating_add((count - 1).saturating_mul(stride)).saturating_add(12) > bin.len() {
        return Err(past());
    }
    let matrix = node_matrix(&node);
    let mut positions = vec![0.0f32; count * 3];
    for v in 0..count {
        let p = [0, 1, 2].map(|c| {
            let o = base + v * stride + c * 4;
            f64::from(f32::from_le_bytes([bin[o], bin[o + 1], bin[o + 2], bin[o + 3]]))
        });
        for r in 0..3 {
            positions[v * 3 + r] = (matrix[r] * p[0] + matrix[4 + r] * p[1] + matrix[8 + r] * p[2] + matrix[12 + r]) as f32;
        }
    }
    let name = node.get("name").and_then(Value::as_str).map(str::to_string)
        .or_else(|| glb::item(&json, "meshes", m).and_then(|x| x.get("name")).and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| format!("mesh {ni}"));
    if prims.len() != 1 {
        return Err(format!("\"{name}\" has {} primitives; skinning needs a mesh with exactly one.", prims.len()));
    }
    let mut prim = prims[0].clone();
    if glb::has_attribute(&prim, "JOINTS_0") || glb::has_attribute(&prim, "WEIGHTS_0") {
        return Err(format!("\"{name}\" is already skinned."));
    }
    let weights = skin::skin_weights(bones, &positions);
    let joint_bytes: Vec<u8> = weights.joints.iter().flat_map(|v| v.to_le_bytes()).collect();
    let weight_bytes = glb::float_bytes(&weights.weights);
    let start = (bin.len() + 3) & !3;
    let mut grown = bin;
    grown.resize(start, 0);
    grown.extend(&joint_bytes);
    grown.extend(&weight_bytes);
    glb::list_mut(&mut json, "bufferViews");
    glb::list_mut(&mut json, "accessors");
    if !matches!(json.get("buffers"), Some(Value::Arr(_))) {
        set(&mut json, "buffers", Value::Arr(vec![obj([("byteLength", int(0))])]));
    }
    if let Some(buffer) = glb::list_mut(&mut json, "buffers").first_mut() {
        set(buffer, "byteLength", int(grown.len()));
    }
    for (attribute, from, length, component) in [("JOINTS_0", start, joint_bytes.len(), 5123), ("WEIGHTS_0", start + joint_bytes.len(), weight_bytes.len(), 5126)] {
        let views = glb::list_mut(&mut json, "bufferViews");
        views.push(obj([("buffer", int(0)), ("byteOffset", int(from)), ("byteLength", int(length)), ("target", int(34962))]));
        let view = views.len() - 1;
        let accessors = glb::list_mut(&mut json, "accessors");
        accessors.push(obj([("bufferView", int(view)), ("componentType", int(component)), ("count", int(weights.vertices)), ("type", Value::text("VEC4"))]));
        let accessor = int(accessors.len() - 1);
        if !matches!(prim.get("attributes"), Some(Value::Obj(_))) {
            set(&mut prim, "attributes", Value::Obj(Vec::new()));
        }
        if let Some(attributes) = glb::get_mut(&mut prim, "attributes") {
            set(attributes, attribute, accessor);
        }
    }
    glb::put_prim(&mut json, m, 0, prim);
    {
        let target = &mut glb::list_mut(&mut json, "nodes")[ni];
        let mut extras = match target.get("extras") {
            Some(e @ Value::Obj(_)) => e.clone(),
            _ => Value::Obj(Vec::new()),
        };
        set(&mut extras, "kesherSkin", obj([("m", numbers(&matrix))]));
        set(target, "extras", extras);
        for key in ["matrix", "translation", "rotation", "scale"] {
            glb::remove(target, key);
        }
    }
    if list(&json, "scenes").is_empty() {
        let children: Vec<usize> = list(&json, "nodes").iter().flat_map(|n| list(n, "children")).filter_map(Value::as_f64).map(|c| c as usize).collect();
        let tops = (0..list(&json, "nodes").len()).filter(|i| !children.contains(i)).map(int).collect();
        set(&mut json, "scenes", Value::Arr(vec![obj([("nodes", Value::Arr(tops))])]));
    }
    let bytes = skin::add_skin_to_glb(glb::write_glb(&json, &grown), bones);
    Ok(Skinned { bytes, name, vertices: weights.vertices, bones_used: weights.bones_used(), fallback: weights.fallback })
}

/// Runs `model_bones`; rigs are kept in `rigs`. The answer is what the model reads.
pub fn run_bones(rigs: &Path, workspace: Option<&Path>, input: &Value) -> std::io::Result<String> {
    let name = rig_name(input.get("name"));
    let file = rigs.join(format!("{name}.bones.json"));
    let mut bones = Vec::new();
    if input.get("reset") != Some(&Value::Bool(true)) {
        if let Some(Value::Arr(saved)) = fs::read_to_string(&file).ok().and_then(|t| Value::parse(&t)) {
            bones = skin::clean_bones(&saved);
        }
    }
    let mut lines = Vec::new();
    let ops = list(input, "ops");
    if !ops.is_empty() {
        let r = apply_bone_ops(bones, ops);
        bones = r.bones;
        let skipped = if r.skipped.is_empty() { String::new() } else { format!(" Skipped: {}", first(&r.skipped, 8, "; ")) };
        lines.push(format!("{} of {} operations applied.{skipped}", r.applied, ops.len().min(MAX_OPS)));
    }
    fs::create_dir_all(rigs)?;
    fs::write(&file, Value::Arr(bones.iter().map(Bone::to_value).collect()).write())?;
    let roots = bones.iter().filter(|b| b.parent.is_none()).count();
    let names: Vec<String> = bones.iter().take(20).map(|b| b.parent.as_ref().map_or_else(|| b.id.clone(), |p| format!("{}<-{p}", b.id))).collect();
    lines.push(format!("Rig {name}: {} bones ({roots} at the top level): {}{}.", bones.len(), names.join(", "), if bones.len() > 20 { ", …" } else { "" }));
    if let Some(sk @ (Value::Obj(_) | Value::Arr(_))) = input.get("skin") {
        lines.push(skin_line(workspace, sk, &bones));
    }
    Ok(lines.join("\n"))
}

fn skin_line(workspace: Option<&Path>, sk: &Value, bones: &[Bone]) -> String {
    if bones.is_empty() {
        return "Nothing to skin: the rig has no bones.".to_string();
    }
    let (Some(root), Some(_)) = (workspace, sk.get("glb").and_then(Value::as_str).filter(|s| mesh::is_glb(s))) else {
        return "Skin needs a .glb file in this chat's folder.".to_string();
    };
    let source = match mesh::find_input(workspace, sk, "model_bones") {
        Ok(source) => source,
        Err(why) => return why,
    };
    let Ok(bytes) = fs::read(&source.path) else { return format!("Could not find {} in this chat's folder.", source.rel) };
    let r = match skin_glb(&bytes, bones, sk.get("mesh").and_then(Value::as_str)) {
        Ok(r) => r,
        Err(why) => return why,
    };
    let rel = mesh::output_name(sk, &source.rel, ".skinned.glb");
    if !mesh::save(root, &rel, &source.path, &r.bytes, false) {
        return "Could not write the skinned file there (it must be a new .glb inside this chat's folder).".to_string();
    }
    let outside = if r.fallback > 0 {
        format!(", {} vertices outside every bone's reach went to the nearest bone (make the radius larger or add a bone there)", r.fallback)
    } else {
        String::new()
    };
    format!("Skinned \"{}\": {} vertices, {} of {} bones pull on it{outside}. Written as {rel} ({} bytes).", r.name, r.vertices, r.bones_used, bones.len(), r.bytes.len())
}

fn numbers_of(v: Option<&Value>) -> Option<Vec<f64>> {
    match v {
        Some(Value::Arr(v)) => Some(v.iter().map(|x| skin::to_number(Some(x))).collect()),
        _ => None,
    }
}

/// Runs `model_subdivide`, `model_solidify`, `model_collision` or `model_origin`; the answer is what the model reads.
pub fn run(tool: &str, workspace: Option<&Path>, input: &Value) -> String {
    match run_glb(tool, workspace, input) {
        Ok(text) | Err(text) => text,
    }
}

fn run_glb(tool: &str, workspace: Option<&Path>, input: &Value) -> Result<String, String> {
    let source = mesh::find_input(workspace, input, tool)?;
    let root = workspace.ok_or_else(|| format!("{tool} needs a .glb file in this chat's folder."))?;
    let bytes = fs::read(&source.path).map_err(|_| format!("Could not find {} in this chat's folder.", source.rel))?;
    let text = |k: &str| input.get(k).and_then(Value::as_str);
    let mesh_name = text("mesh").filter(|m| !m.is_empty());
    let number = |k: &str| skin::to_number(input.get(k));
    let write = |suffix: &str, new: &[u8], keep: bool| {
        let rel = mesh::output_name(input, &source.rel, suffix);
        if mesh::save(root, &rel, &source.path, new, keep) {
            Ok(rel)
        } else {
            Err("Could not write the new file there (it must be a new .glb inside this chat's folder).".to_string())
        }
    };
    let left = |notes: &[String]| if notes.is_empty() { String::new() } else { format!(" Left alone: {}.", first(notes, 6, "; ")) };
    match tool {
        "model_subdivide" => {
            let asked = maths::round(number("levels"));
            let levels = if asked == 0.0 || asked.is_nan() { 1.0 } else { asked.clamp(1.0, 3.0) } as u32;
            let r = subdivide_glb(&bytes, levels, text("mesh"))?;
            let rel = write(".smooth.glb", &r.bytes, false)?;
            let dropped = if r.dropped.is_empty() { String::new() } else { format!(" Not carried over / not changed: {}.", first(&r.dropped, 6, ", ")) };
            let (before, after) = (Value::number(r.tris_before).write(), Value::number(r.tris_after).write());
            Ok(format!("Smoothed {} mesh part{} by {levels} level{}: {before} -> {after} triangles. Saved as {rel}.{dropped}", r.primitives, plural(r.primitives), plural(levels as usize)))
        }
        "model_solidify" => {
            let thickness = number("thickness");
            let r = solidify_glb(&bytes, thickness, input.get("outward") == Some(&Value::Bool(true)), mesh_name)?;
            let rel = write(".solid.glb", &r.bytes, true)?;
            let walls = if r.borders > 0 { format!(", {} open edge{} closed with walls", r.borders, plural(r.borders)) } else { ", closed mesh: hollow".to_string() };
            let es = if r.meshes == 1 { "" } else { "es" };
            Ok(format!("{} mesh{es} given a thickness of {} ({} → {} triangles{walls}). Saved as {rel}.{}", r.meshes, Value::number(thickness).write(), r.tris_before, r.tris_after, left(&r.notes)))
        }
        "model_collision" => {
            let max = number("maxCorners");
            let options = CollisionOptions {
                shape: text("shape").unwrap_or("auto"),
                engine: text("engine").unwrap_or("generic"),
                max_corners: if max.is_finite() { max } else { 0.0 },
                mesh: mesh_name,
            };
            let r = collision_glb(&bytes, &options)?;
            let rel = write(".collision.glb", &r.bytes, true)?;
            let added: Vec<String> = r.added.iter().map(|(node, shape)| format!("{node} ({shape})")).collect();
            Ok(format!("Added {} collision shape{}: {}. Saved as {rel}.{}", added.len(), plural(added.len()), first(&added, 8, ", "), left(&r.notes)))
        }
        "model_origin" => {
            let mode = shown(input.get("mode").filter(|v| !matches!(v, Value::Null)).or(Some(&Value::Str(String::new()))));
            let r = origin_glb(&bytes, &mode, mesh_name, &Where { near: numbers_of(input.get("near")), point: numbers_of(input.get("point")) })?;
            let rel = write(".origin.glb", &r.bytes, true)?;
            let es = if r.moved == 1 { "" } else { "es" };
            Ok(format!("Moved the origin ({mode}) of {} mesh{es}; the shapes stayed in place. Saved as {rel}.{}", r.moved, left(&r.skipped)))
        }
        _ => Err(format!("unknown tool {tool}")),
    }
}
