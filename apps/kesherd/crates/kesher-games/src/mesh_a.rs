//! The 3D mesh tools, first half (K147): `model_uv`, `model_unwrap`, `model_lod` and `model_clean`, with the seams a
//! GLB keeps, as model-uv-tool.ts, model-unwrap-tool.ts, model-lod-tool.ts, model-clean-tool.ts and model-seams.ts do
//! them. The GLB they write is byte for byte the TypeScript's. Library only, no endpoint.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use super::mesh::glb::{self, at, int, list, obj, set, PlainMesh, Writer};
use super::mesh::skin::to_number;
use super::mesh::unwrap::{self, Seam, Stretch, SEAMS_EXTRA};
use super::mesh::{self, clean, lod, maths, plural, uv};
use kesher_core::json::Value;

const NOT_GLB: &str = "That is not a GLB file.";

fn no_mesh(mesh: Option<&str>) -> String {
    match mesh.filter(|m| !m.is_empty()) {
        Some(m) => format!("No mesh named \"{m}\" in that GLB."),
        None => "That GLB has no mesh.".to_string(),
    }
}

fn first(items: &[String], n: usize, separator: &str) -> String {
    items[..items.len().min(n)].join(separator)
}

fn nothing(notes: &[String]) -> String {
    if notes.is_empty() {
        "Nothing to change.".to_string()
    } else {
        format!("Nothing to change ({}).", first(notes, 4, "; "))
    }
}

/// The attributes a rewritten primitive does not keep.
fn attribute_names(prim: &Value) -> Vec<String> {
    match prim.get("attributes") {
        Some(Value::Obj(m)) => m.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    }
}

/// What [`clean_glb`] made.
#[derive(Default)]
pub struct CleanResult {
    /// The new file.
    pub bytes: Vec<u8>,
    /// Primitives changed.
    pub primitives: usize,
    /// Corners merged.
    pub merged: usize,
    /// Flat triangles dropped.
    pub degenerate: usize,
    /// Triangles turned.
    pub flipped: f64,
    /// Holes closed.
    pub filled: usize,
    /// Triangles added.
    pub added: usize,
    /// Borders left open.
    pub left: usize,
    /// Loose pieces removed.
    pub removed: usize,
    /// What was said on the way.
    pub notes: Vec<String>,
}

/// What [`clean_glb`] is asked for.
#[derive(Default)]
pub struct CleanOptions<'a> {
    /// One of [`clean::OPS`].
    pub op: &'a str,
    /// For `clean`: merge distance as a share of the mesh's size.
    pub distance: f64,
    /// A mesh or node name.
    pub mesh: Option<&'a str>,
    /// For `fill`.
    pub max_edges: Option<f64>,
    /// For `loose`.
    pub min_share: Option<f64>,
}

/// Cleans the meshes of a GLB.
pub fn clean_glb(file: &[u8], o: &CleanOptions<'_>) -> Result<CleanResult, String> {
    if !clean::OPS.contains(&o.op) {
        return Err(format!("op must be one of {}.", clean::OPS.join(", ")));
    }
    let read = glb::read_glb(file).ok_or(NOT_GLB)?;
    let meshes = glb::pick_meshes(&read.json, o.mesh);
    if meshes.is_empty() {
        return Err(no_mesh(o.mesh));
    }
    let mut writer = Writer::new(read);
    let mut r = CleanResult::default();
    for m in meshes {
        for (p, mut prim) in glb::prims(&writer.json, m).into_iter().enumerate() {
            let label = glb::mesh_label(&writer.json, m);
            let src = match glb::read_plain_prim(&writer.json, writer.bin(), &prim) {
                Ok(src) => src,
                Err(why) => {
                    r.notes.push(format!("{label}: {why}"));
                    continue;
                }
            };
            let dropped: Vec<String> = attribute_names(&prim).into_iter().filter(|k| !["POSITION", "NORMAL", "TEXCOORD_0"].contains(&k.as_str())).collect();
            let index = src.index.clone().unwrap_or_else(|| (0..(src.positions.len() / 3) as u32).collect());
            let input = clean::Mesh { positions: src.positions, index, uv: src.uv, normals: src.normals };
            let made: Result<Option<clean::Mesh>, &str> = match o.op {
                "clean" => clean::clean_mesh(&input, o.distance.max(0.0) * clean::mesh_size(&input.positions)).map(|c| {
                    r.merged += c.merged;
                    r.degenerate += c.degenerate;
                    let mut out = c.mesh;
                    out.normals = out.normals.map(|n| clean::orient_normals(&n, &out.positions, &out.index));
                    Some(out)
                }),
                "fill" => clean::fill_holes(&input, o.max_edges.unwrap_or(0.0)).map(|f| {
                    r.filled += f.filled;
                    r.added += f.added;
                    r.left += f.left;
                    if f.filled == 0 {
                        let long = if f.left > 0 { format!(" ({} too long or tangled)", f.left) } else { String::new() };
                        r.notes.push(format!("{label}: no hole to close{long}"));
                        return None;
                    }
                    Some(f.mesh)
                }),
                "loose" => clean::remove_loose(&input, o.min_share).map(|(out, removed)| {
                    r.removed += removed;
                    if removed == 0 {
                        r.notes.push(format!("{label}: no loose piece"));
                        return None;
                    }
                    Some(out)
                }),
                other => {
                    let index = if other == "flip" {
                        r.flipped += input.index.len() as f64 / 3.0;
                        Ok(clean::flip_winding(&input.index))
                    } else {
                        clean::recalc_normals(&input).map(|(index, flipped)| {
                            r.flipped += flipped as f64;
                            index
                        })
                    };
                    index.map(|index| {
                        let normals = input.normals.as_ref().map(|n| clean::orient_normals(n, &input.positions, &index));
                        Some(clean::Mesh { index, normals, ..input.clone() })
                    })
                }
            };
            match made {
                Ok(None) => {}
                Ok(Some(out)) => {
                    writer.set_prim(&mut prim, &out.positions, out.normals.as_deref(), out.uv.as_deref(), &out.index);
                    glb::put_prim(&mut writer.json, m, p, prim);
                    r.primitives += 1;
                    for k in dropped {
                        let note = format!("{k} not carried over");
                        if !r.notes.contains(&note) {
                            r.notes.push(note);
                        }
                    }
                }
                Err(why) => r.notes.push(format!("{label}: {why}")),
            }
        }
    }
    if r.primitives == 0 {
        return Err(nothing(&r.notes));
    }
    r.bytes = writer.finish();
    Ok(r)
}

/// What [`lod_glb`] made.
pub struct LodResult {
    /// The new file.
    pub bytes: Vec<u8>,
    /// Meshes reduced.
    pub meshes: usize,
    /// Per level: its ratio and triangles.
    pub levels: Vec<(f64, usize)>,
    /// Triangles before.
    pub tris_before: f64,
    /// What was left alone.
    pub notes: Vec<String>,
}

/// Makes lighter versions of a GLB's meshes: LOD copies for `ratios` (default when empty), or in place for `ratio`.
pub fn lod_glb(file: &[u8], ratios: &[f64], ratio: Option<f64>, mesh: Option<&str>) -> Result<LodResult, String> {
    let ratios: Vec<f64> = match ratio {
        Some(r) => vec![r],
        None => {
            let mut all = if ratios.is_empty() { lod::RATIOS.to_vec() } else { ratios.to_vec() };
            all.sort_by(|a, b| b.total_cmp(a));
            all
        }
    };
    if !ratios.iter().all(|r| r.is_finite() && *r > 0.0 && *r < 1.0) {
        return Err("A ratio must be above 0 and below 1 (for example 0.5 for half of the triangles).".to_string());
    }
    if ratios.len() > 5 {
        return Err("At most 5 levels.".to_string());
    }
    let read = glb::read_glb(file).ok_or(NOT_GLB)?;
    let meshes = glb::pick_meshes(&read.json, mesh);
    if meshes.is_empty() {
        return Err(no_mesh(mesh));
    }
    let animated = glb::animated(&read.json);
    let original = list(&read.json, "nodes").to_vec();
    let scene = at(&read.json, "scene").filter(|&s| glb::item(&read.json, "scenes", s).is_some()).unwrap_or(0);
    let mut writer = Writer::new(read);
    let mut notes = Vec::new();
    let mut made: Vec<(usize, Vec<Vec<lod::Reduced>>)> = Vec::new();
    let mut before = 0.0;
    let mut totals: Vec<(f64, usize)> = ratios.iter().map(|&r| (r, 0)).collect();
    for &m in &meshes {
        let label = glb::mesh_label(&writer.json, m);
        if original.iter().enumerate().any(|(i, n)| at(n, "mesh") == Some(m) && (n.get("skin").is_some() || animated.contains(&i))) {
            notes.push(format!("{label}: skinned or animated meshes are not changed"));
            continue;
        }
        let mut levels: Vec<Vec<lod::Reduced>> = ratios.iter().map(|_| Vec::new()).collect();
        let mut fine = true;
        for prim in glb::prims(&writer.json, m) {
            let reduced = glb::read_plain_prim(&writer.json, writer.bin(), &prim).map_err(str::to_string).and_then(|src: PlainMesh| {
                let tris = src.index.as_ref().map_or(src.positions.len() as f64 / 3.0, |i| i.len() as f64) / 3.0;
                if tris > lod::TRIS as f64 {
                    return Err(format!("too many triangles (the most is {})", lod::TRIS));
                }
                before += tris;
                for (i, &r) in ratios.iter().enumerate() {
                    let d = lod::decimate(&src.positions, src.index.as_deref(), src.uv.as_deref(), src.normals.as_deref(), r)?;
                    totals[i].1 += d.tris_after;
                    levels[i].push(d);
                }
                Ok(())
            });
            if let Err(why) = reduced {
                notes.push(format!("{label}: {why}"));
                fine = false;
                break;
            }
        }
        if fine && !levels[0].is_empty() {
            made.push((m, levels));
        }
    }
    if made.is_empty() {
        return Err(nothing(&notes));
    }
    let apply = |writer: &mut Writer, prim: &mut Value, r: &lod::Reduced| writer.set_prim(prim, &r.positions, r.normals.as_deref(), r.uv.as_deref(), &r.index);
    if ratio.is_some() {
        for (m, levels) in &made {
            for (p, mut prim) in glb::prims(&writer.json, *m).into_iter().enumerate() {
                apply(&mut writer, &mut prim, &levels[0][p]);
                glb::put_prim(&mut writer.json, *m, p, prim);
            }
        }
    } else {
        let mut parent_of = HashMap::new();
        for (i, n) in original.iter().enumerate() {
            for c in list(n, "children").iter().filter_map(Value::as_f64) {
                parent_of.insert(c as usize, i);
            }
        }
        glb::list_mut(&mut writer.json, "meshes");
        for (ni, node) in original.iter().enumerate() {
            let Some((m, levels)) = at(node, "mesh").and_then(|m| made.iter().find(|x| x.0 == m)) else { continue };
            let source = glb::item(&writer.json, "meshes", *m).cloned().unwrap_or(Value::Null);
            let source_name = source.get("name").and_then(Value::as_str).map(str::to_string);
            let base = node.get("name").and_then(Value::as_str).map(str::to_string).or_else(|| source_name.clone()).unwrap_or_else(|| format!("Mesh{ni}"));
            set(&mut glb::list_mut(&mut writer.json, "nodes")[ni], "name", Value::Str(lod::lod_name(&base, 0)));
            for (li, level) in levels.iter().enumerate() {
                let mut copy = glb::item(&writer.json, "meshes", *m).cloned().unwrap_or(Value::Null);
                set(&mut copy, "name", Value::Str(lod::lod_name(source_name.as_deref().unwrap_or(&base), li + 1)));
                let mut prims = list(&copy, "primitives").to_vec();
                for (prim, r) in prims.iter_mut().zip(level) {
                    apply(&mut writer, prim, r);
                }
                set(&mut copy, "primitives", Value::Arr(prims));
                let meshes = glb::list_mut(&mut writer.json, "meshes");
                meshes.push(copy);
                let mesh_at = meshes.len() - 1;
                let extras = obj([("kesherLod", obj([("level", int(li + 1)), ("ratio", Value::number(ratios[li]))]))]);
                let mut clone = obj([("name", Value::Str(lod::lod_name(&base, li + 1))), ("mesh", int(mesh_at)), ("extras", extras)]);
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
            }
        }
    }
    Ok(LodResult { meshes: made.len(), bytes: writer.finish(), levels: totals, tris_before: before, notes })
}

/// An attribute's elements packed tight, to be copied corner by corner.
struct Raw {
    name: String,
    bytes: Vec<u8>,
    size: usize,
    component: u32,
    count: usize,
    kind: String,
    normalized: bool,
}

/// An attribute's raw bytes, or why they cannot be copied.
fn raw_elements(json: &Value, bin: &[u8], name: &str, accessor: Option<usize>) -> Result<Raw, &'static str> {
    let acc = accessor.and_then(|i| glb::item(json, "accessors", i)).filter(|a| a.get("bufferView").is_some()).ok_or("an attribute has no data of its own")?;
    let view = at(acc, "bufferView").and_then(|i| glb::item(json, "bufferViews", i));
    let kind = acc.get("type").and_then(Value::as_str).unwrap_or("");
    let width: Option<usize> = match kind {
        "SCALAR" => Some(1),
        "VEC2" => Some(2),
        "VEC3" => Some(3),
        _ => None,
    };
    let component = glb::num(acc, "componentType").unwrap_or(0.0);
    let bytes_each: Option<usize> = match component as u32 {
        5120 | 5121 if component.fract() == 0.0 => Some(1),
        5122 | 5123 if component.fract() == 0.0 => Some(2),
        5125 | 5126 if component.fract() == 0.0 => Some(4),
        _ => None,
    };
    let (Some(view), Some(width), Some(each)) = (view, width, bytes_each) else { return Err("an attribute has a kind this tool does not copy") };
    let size = width * each;
    let stride = glb::num(view, "byteStride").unwrap_or(size as f64);
    let count = glb::num(acc, "count").unwrap_or(f64::NAN);
    if stride.fract() != 0.0 || stride < size as f64 || count.fract() != 0.0 || count < 1.0 {
        return Err("an attribute has an unusable stride or count");
    }
    let base = glb::num(view, "byteOffset").unwrap_or(0.0) + glb::num(acc, "byteOffset").unwrap_or(0.0);
    if !base.is_finite() || base < 0.0 || base + (count - 1.0) * stride + size as f64 > bin.len() as f64 {
        return Err("an attribute runs past the file");
    }
    let (base, stride, count) = (base as usize, stride as usize, count as usize);
    let bytes = (0..count).flat_map(|i| bin[base + i * stride..base + i * stride + size].iter().copied()).collect();
    let normalized = acc.get("normalized").is_some_and(kesher_core::engines::js::truthy);
    Ok(Raw { name: name.to_string(), bytes, size, component: component as u32, count, kind: kind.to_string(), normalized })
}

/// Every attribute but `skip`, read whole, so a mesh that cannot be copied is left untouched.
fn other_attributes(json: &Value, bin: &[u8], prim: &Value, skip: &[&str], corners: usize) -> Result<Vec<Raw>, String> {
    let mut out = Vec::new();
    for name in attribute_names(prim).into_iter().filter(|n| !skip.contains(&n.as_str())) {
        let raw = raw_elements(json, bin, &name, glb::attribute(prim, &name)).map_err(|e| format!("{name}: {e}"))?;
        if raw.count != corners {
            return Err(format!("{name} does not fit the corners"));
        }
        out.push(raw);
    }
    Ok(out)
}

/// The corners and picture coordinates of a cut mesh.
struct Cut<'a> {
    positions: &'a [f32],
    uv: &'a [f32],
    index: &'a [u32],
    remap: &'a [usize],
}

/// Writes a cut mesh over a primitive's attributes; the indices are added by [`put_indices`].
fn put_cut(writer: &mut Writer, prim: &mut Value, position: Option<usize>, cut: &Cut<'_>, others: &[Raw]) {
    let n = cut.remap.len();
    let old = position.and_then(|a| glb::item(&writer.json, "accessors", a));
    let bounds: Vec<(&str, Value)> = ["min", "max"].into_iter().filter_map(|k| old?.get(k).filter(|v| kesher_core::engines::js::truthy(v)).map(|v| (k, v.clone()))).collect();
    let pos = writer.push(&glb::float_bytes(cut.positions), Some(34962), 5126, n, "VEC3", bounds);
    let uv = writer.push(&glb::float_bytes(cut.uv), Some(34962), 5126, n, "VEC2", Vec::new());
    let mut attributes = vec![("POSITION".to_string(), int(pos)), ("TEXCOORD_0".to_string(), int(uv))];
    for raw in others {
        let bytes: Vec<u8> = cut.remap.iter().flat_map(|&from| raw.bytes[from * raw.size..(from + 1) * raw.size].iter().copied()).collect();
        let extra = if raw.normalized { vec![("normalized", Value::Bool(true))] } else { Vec::new() };
        attributes.push((raw.name.clone(), int(writer.push(&bytes, Some(34962), raw.component, n, &raw.kind, extra))));
    }
    set(prim, "attributes", Value::Obj(attributes));
}

fn put_indices(writer: &mut Writer, prim: &mut Value, index: &[u32]) {
    let bytes: Vec<u8> = index.iter().flat_map(|v| v.to_le_bytes()).collect();
    let at = writer.push(&bytes, Some(34963), 5125, index.len(), "SCALAR", Vec::new());
    set(prim, "indices", int(at));
}

/// Gives a primitive new picture coordinates only; says whether it had tangents (now dropped).
fn put_uv(writer: &mut Writer, prim: &mut Value, uv: &[f32]) -> bool {
    let at = writer.push(&glb::float_bytes(uv), Some(34962), 5126, uv.len() / 2, "VEC2", Vec::new());
    let Some(attributes) = glb::get_mut(prim, "attributes") else { return false };
    set(attributes, "TEXCOORD_0", int(at));
    let tangents = attributes.get("TANGENT").is_some();
    glb::remove(attributes, "TANGENT");
    tangents
}

/// Positions and indices of a primitive whose shape may change, or why it is left alone.
fn surface(writer: &Writer, prim: &Value) -> Result<(Vec<f32>, Option<Vec<u32>>), &'static str> {
    if !glb::triangles(prim) {
        return Err("not a triangle mesh");
    }
    if glb::morphs(prim) {
        return Err("morphing meshes are not changed");
    }
    let positions = glb::read_floats(&writer.json, writer.bin(), glb::attribute(prim, "POSITION"));
    let index = prim.get("indices").map(|_| glb::read_indices(&writer.json, writer.bin(), at(prim, "indices"))).transpose();
    let positions = positions?;
    let index = index?;
    let kind = glb::attribute(prim, "POSITION").and_then(|a| glb::item(&writer.json, "accessors", a)).and_then(|a| a.get("type")).and_then(Value::as_str);
    if kind != Some("VEC3") {
        return Err("unusual position shape");
    }
    Ok((positions, index))
}

/// The primitive's own picture coordinates.
fn old_uv(writer: &Writer, prim: &Value, corners: usize) -> Result<Vec<f32>, &'static str> {
    let accessor = glb::attribute(prim, "TEXCOORD_0");
    let old = glb::read_floats(&writer.json, writer.bin(), accessor)?;
    let kind = accessor.and_then(|a| glb::item(&writer.json, "accessors", a)).and_then(|a| a.get("type")).and_then(Value::as_str);
    if kind != Some("VEC2") || old.len() as f64 / 2.0 != corners as f64 / 3.0 {
        return Err("unusual UVs");
    }
    Ok(old)
}

/// What [`uv_glb`] made.
#[derive(Default)]
pub struct UvResult {
    /// The new file.
    pub bytes: Vec<u8>,
    /// Primitives changed.
    pub primitives: usize,
    /// Their triangles.
    pub triangles: usize,
    /// Triangles that show the picture mirrored.
    pub mirrored: usize,
    /// Corners copied at the seams.
    pub copied_corners: i64,
    /// What was not carried over or not changed.
    pub dropped: Vec<String>,
    /// Islands packed (0: nothing was).
    pub islands: usize,
    /// The share of the square covered.
    pub used: f64,
}

/// What [`uv_glb`] is asked for.
#[derive(Default)]
pub struct UvOptions<'a> {
    /// box, planar, cylindrical or pack.
    pub mode: &'a str,
    /// auto, x, y or z.
    pub axis: Option<&'a str>,
    /// Model units per repeat (0: none).
    pub tile: f64,
    /// A mesh or node name.
    pub mesh: Option<&'a str>,
    /// Pack after projecting.
    pub pack: bool,
    /// The gap between islands.
    pub padding: Option<f64>,
}

/// Projects or packs the picture coordinates of a GLB's meshes.
pub fn uv_glb(file: &[u8], o: &UvOptions<'_>) -> Result<UvResult, String> {
    let pack_only = o.mode == "pack";
    if !pack_only && !uv::MODES.contains(&o.mode) {
        return Err(format!("mode must be one of {}, pack.", uv::MODES.join(", ")));
    }
    if o.axis.is_some_and(|a| !uv::AXES.contains(&a)) {
        return Err(format!("axis must be one of {}.", uv::AXES.join(", ")));
    }
    if o.pack && o.tile != 0.0 {
        return Err("pack and tile do not go together (tiling repeats the picture; packing fits islands in it).".to_string());
    }
    let read = glb::read_glb(file).ok_or(NOT_GLB)?;
    let meshes = glb::pick_meshes(&read.json, o.mesh);
    if meshes.is_empty() {
        return Err(no_mesh(o.mesh));
    }
    let mut writer = Writer::new(read);
    let mut r = UvResult::default();
    let mut dropped: Vec<String> = Vec::new();
    let mut skipped = Vec::new();
    let mut used_sum = 0.0;
    const TANGENT: &str = "TANGENT (made again by the viewer)";
    for m in meshes {
        for (p, mut prim) in glb::prims(&writer.json, m).into_iter().enumerate() {
            let label = glb::mesh_label(&writer.json, m);
            let (positions, index) = match surface(&writer, &prim) {
                Ok(s) => s,
                Err(why) => {
                    skipped.push(format!("{label}: {why}"));
                    continue;
                }
            };
            let corners = positions.len() / 3;
            if pack_only {
                if !glb::has_attribute(&prim, "TEXCOORD_0") {
                    skipped.push(format!("{label}: no UVs to pack (project them first)"));
                    continue;
                }
                let packed = old_uv(&writer, &prim, positions.len()).and_then(|old| uv::pack_uv(&old, index.as_deref(), o.padding));
                let pk = match packed {
                    Ok(pk) => pk,
                    Err(why) => {
                        skipped.push(format!("{label}: {why}"));
                        continue;
                    }
                };
                if put_uv(&mut writer, &mut prim, &pk.uv) && !dropped.iter().any(|d| d == TANGENT) {
                    dropped.push(TANGENT.to_string());
                }
                let (triangles, mirrored) = uv::uv_stats(&pk.uv, index.as_deref());
                r.triangles += triangles;
                r.mirrored += mirrored;
                r.islands += pk.islands;
                used_sum += pk.used;
            } else {
                if glb::has_attribute(&prim, "TANGENT") && !dropped.iter().any(|d| d == TANGENT) {
                    dropped.push(TANGENT.to_string());
                }
                let others = match other_attributes(&writer.json, writer.bin(), &prim, &["POSITION", "TEXCOORD_0", "TANGENT"], corners) {
                    Ok(o) => o,
                    Err(why) => {
                        skipped.push(format!("{label}: {why}"));
                        continue;
                    }
                };
                let mut projected = match uv::project_uv(&positions, index.as_deref(), o.mode, o.axis.filter(|a| !a.is_empty()).unwrap_or("auto"), o.tile) {
                    Ok(p) => p,
                    Err(why) => {
                        skipped.push(format!("{label}: {why}"));
                        continue;
                    }
                };
                if o.pack {
                    match uv::pack_uv(&projected.uv, Some(&projected.index), o.padding) {
                        Ok(pk) => {
                            projected.uv = pk.uv;
                            r.islands += pk.islands;
                            used_sum += pk.used;
                        }
                        Err(why) => skipped.push(format!("{label}: not packed ({why})")),
                    }
                }
                let cut = Cut { positions: &projected.positions, uv: &projected.uv, index: &projected.index, remap: &projected.remap };
                let position = glb::attribute(&prim, "POSITION");
                put_cut(&mut writer, &mut prim, position, &cut, &others);
                put_indices(&mut writer, &mut prim, cut.index);
                let (triangles, mirrored) = uv::uv_stats(cut.uv, Some(cut.index));
                r.triangles += triangles;
                r.mirrored += mirrored;
                r.copied_corners += cut.remap.len() as i64 - corners as i64;
            }
            glb::put_prim(&mut writer.json, m, p, prim);
            r.primitives += 1;
        }
    }
    if r.primitives == 0 {
        return Err(nothing(&skipped));
    }
    dropped.extend(skipped);
    r.dropped = dropped;
    r.used = used_sum / r.primitives as f64;
    r.bytes = writer.finish();
    Ok(r)
}

/// What [`unwrap_glb`] is asked for.
#[derive(Default)]
pub struct UnwrapOptions<'a> {
    /// unwrap, relax or mark.
    pub op: &'a str,
    /// The seam angle in degrees.
    pub angle: Option<f64>,
    /// Pairs of points a seam runs between.
    pub points: Vec<[[f64; 3]; 2]>,
    /// Relax sweeps (0: none for unwrap).
    pub iterations: f64,
    /// The share of each relax step (0: all).
    pub strength: f64,
    /// The gap between islands.
    pub padding: Option<f64>,
    /// A mesh or node name.
    pub mesh: Option<&'a str>,
    /// Leave out the seams the file already holds.
    pub ignore_saved: bool,
}

/// What [`unwrap_glb`] made.
pub struct UnwrapResult {
    /// The new file.
    pub bytes: Vec<u8>,
    /// Seam edges saved by `mark`.
    pub seams: usize,
    /// Primitives changed.
    pub primitives: usize,
    /// Islands made.
    pub islands: usize,
    /// Edges cut open by itself.
    pub cut: usize,
    /// The stretch.
    pub stretch: Stretch,
    /// The mean stretch before a relax.
    pub before: Option<Stretch>,
    /// What was left alone.
    pub skipped: Vec<String>,
}

/// Unwraps, relaxes or marks the meshes of a GLB.
pub fn unwrap_glb(file: &[u8], o: &UnwrapOptions<'_>) -> Result<UnwrapResult, String> {
    if !["unwrap", "relax", "mark"].contains(&o.op) {
        return Err("op must be unwrap, relax or mark.".to_string());
    }
    let read = glb::read_glb(file).ok_or(NOT_GLB)?;
    let meshes = glb::pick_meshes(&read.json, o.mesh);
    if meshes.is_empty() {
        return Err(no_mesh(o.mesh));
    }
    let mut writer = Writer::new(read);
    let mut skipped = Vec::new();
    let (mut seam_count, mut primitives, mut islands, mut cut_count) = (0, 0, 0, 0);
    let (mut weight, mut mean, mut worst, mut before_mean) = (0.0, 0.0, 1.0f64, 0.0);
    let angle = o.angle.unwrap_or(if o.points.is_empty() { 66.0 } else { 0.0 });
    for m in meshes {
        let node_at = list(&writer.json, "nodes").iter().position(|n| at(n, "mesh") == Some(m));
        for (p, mut prim) in glb::prims(&writer.json, m).into_iter().enumerate() {
            let label = glb::mesh_label(&writer.json, m);
            let (positions, index) = match surface(&writer, &prim) {
                Ok(s) => s,
                Err(why) => {
                    skipped.push(format!("{label}: {why}"));
                    continue;
                }
            };
            let (corners, indices) = (positions.len() / 3, index.as_ref().map_or(0, Vec::len));
            let done: Result<(), String> = (|| {
                if o.op == "relax" {
                    if !glb::has_attribute(&prim, "TEXCOORD_0") {
                        skipped.push(format!("{label}: no UVs to relax (unwrap or project them first)"));
                        return Ok(());
                    }
                    let old = match old_uv(&writer, &prim, positions.len()) {
                        Ok(old) => old,
                        Err(why) => {
                            skipped.push(format!("{label}: {why}"));
                            return Ok(());
                        }
                    };
                    let r = unwrap::relax_uv(&positions, index.as_deref(), &old, o.iterations, o.strength)?;
                    if !r.improved {
                        skipped.push(format!("{label}: already even (stretch {})", fixed2(r.before.mean)));
                        return Ok(());
                    }
                    put_uv(&mut writer, &mut prim, &r.uv);
                    glb::put_prim(&mut writer.json, m, p, prim.clone());
                    primitives += 1;
                    mean += r.after.mean;
                    before_mean += r.before.mean;
                    worst = worst.max(r.after.worst);
                    weight += 1.0;
                    return Ok(());
                }
                let mut seams: Vec<Seam> = Vec::new();
                let mut seen = std::collections::HashSet::new();
                let mut add = |list: Vec<Seam>, seams: &mut Vec<Seam>| seams.extend(list.into_iter().filter(|s| seen.insert(*s)));
                if angle > 0.0 {
                    add(unwrap::seams_by_angle(&positions, index.as_deref(), angle)?, &mut seams);
                }
                for [a, b] in &o.points {
                    let ends = (unwrap::nearest_corner(&positions, *a), unwrap::nearest_corner(&positions, *b));
                    match unwrap::seam_path(&positions, index.as_deref(), ends.0, ends.1)? {
                        Some(path) => add(path, &mut seams),
                        None => skipped.push(format!("{label}: no edge path between two seam points")),
                    }
                }
                let saved = node_at.and_then(|n| list(&writer.json, "nodes")[n].get("extras")).and_then(|e| e.get(SEAMS_EXTRA));
                if !o.ignore_saved && node_at.is_some() {
                    add(unwrap::unpack_seams(saved, corners, indices), &mut seams);
                }
                if o.op == "mark" {
                    let packed = unwrap::pack_seams(&seams, corners, indices);
                    let (Some(n), Some(packed)) = (node_at, packed) else {
                        skipped.push(format!("{label}: no seams to save"));
                        return Ok(());
                    };
                    let node = &mut glb::list_mut(&mut writer.json, "nodes")[n];
                    let mut extras = match node.get("extras") {
                        Some(e @ Value::Obj(_)) => e.clone(),
                        _ => Value::Obj(Vec::new()),
                    };
                    set(&mut extras, SEAMS_EXTRA, packed);
                    set(node, "extras", extras);
                    primitives += 1;
                    seam_count += seams.len();
                    return Ok(());
                }
                let others = match other_attributes(&writer.json, writer.bin(), &prim, &["POSITION", "TEXCOORD_0", "TANGENT"], corners) {
                    Ok(o) => o,
                    Err(why) => {
                        skipped.push(format!("{label}: {why}"));
                        return Ok(());
                    }
                };
                let r = unwrap::unwrap_by_seams(&positions, index.as_deref(), &seams, o.padding)?;
                let (mut layout, mut stretch) = (r.uv, r.stretch);
                if o.iterations != 0.0 {
                    let x = unwrap::relax_uv(&r.positions, Some(&r.index), &layout, o.iterations, o.strength)?;
                    if x.improved {
                        (layout, stretch) = (x.uv, x.after);
                    }
                }
                let position = glb::attribute(&prim, "POSITION");
                let cut = Cut { positions: &r.positions, uv: &layout, index: &r.index, remap: &r.remap };
                put_cut(&mut writer, &mut prim, position, &cut, &others);
                // The part's seams now speak the new corners.
                if let Some(n) = node_at {
                    let node = &mut glb::list_mut(&mut writer.json, "nodes")[n];
                    let mut extras = match node.get("extras") {
                        Some(e @ Value::Obj(_)) => e.clone(),
                        _ => Value::Obj(Vec::new()),
                    };
                    glb::remove(&mut extras, SEAMS_EXTRA);
                    if let Some(packed) = unwrap::pack_seams(&r.seams, r.remap.len(), r.index.len()) {
                        set(&mut extras, SEAMS_EXTRA, packed);
                    }
                    if extras == Value::Obj(Vec::new()) {
                        glb::remove(node, "extras");
                    } else {
                        set(node, "extras", extras);
                    }
                }
                put_indices(&mut writer, &mut prim, &r.index);
                glb::put_prim(&mut writer.json, m, p, prim.clone());
                primitives += 1;
                islands += r.islands;
                cut_count += r.cut;
                mean += stretch.mean;
                worst = worst.max(stretch.worst);
                weight += 1.0;
                Ok(())
            })();
            if let Err(why) = done {
                skipped.push(format!("{label}: {why}"));
            }
        }
    }
    if primitives == 0 {
        return Err(nothing(&skipped));
    }
    let average = |sum: f64| if weight != 0.0 { sum / weight } else { 0.0 };
    Ok(UnwrapResult {
        bytes: writer.finish(),
        seams: seam_count,
        primitives,
        islands,
        cut: cut_count,
        stretch: Stretch { mean: average(mean), worst },
        before: (o.op == "relax").then(|| Stretch { mean: before_mean / weight, worst }),
        skipped,
    })
}

/// `x.toFixed(2)`: an exact half goes up.
pub fn fixed2(x: f64) -> String {
    if (x * 8.0).fract() == 0.0 {
        format!("{:.2}", (x * 100.0 + 0.5).floor() / 100.0)
    } else {
        format!("{x:.2}")
    }
}

/// `value` as a number, unless it is absent, null, empty or not finite.
fn given(value: Option<&Value>) -> Option<f64> {
    value.filter(|v| !matches!(v, Value::Null) && v.as_str() != Some("")).map(|v| to_number(Some(v))).filter(|n| n.is_finite())
}

fn seam_points(value: Option<&Value>) -> Vec<[[f64; 3]; 2]> {
    let Some(Value::Arr(pairs)) = value else { return Vec::new() };
    let point = |v: &Value| match v {
        Value::Arr(p) if p.len() == 3 => {
            let n: [f64; 3] = std::array::from_fn(|i| to_number(Some(&p[i])));
            n.iter().all(|x| x.is_finite()).then_some(n)
        }
        _ => None,
    };
    pairs.iter().take(64).filter_map(|p| match p {
        Value::Arr(p) if p.len() == 2 => Some([point(&p[0])?, point(&p[1])?]),
        _ => None,
    }).collect()
}

/// Runs `model_uv`, `model_unwrap`, `model_lod` or `model_clean`; the answer is what the model reads.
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
    let write = |suffix: &str, new: &[u8]| {
        let rel = mesh::output_name(input, &source.rel, suffix);
        if mesh::save(root, &rel, &source.path, new, true) {
            Ok(rel)
        } else {
            Err("Could not write the new file there (it must be a new .glb inside this chat's folder).".to_string())
        }
    };
    let shown = |k: &str| match input.get(k) {
        None | Some(Value::Null) => String::new(),
        Some(Value::Str(s)) => s.clone(),
        Some(v) => v.write(),
    };
    let parts = |n: usize| format!("{n} mesh part{}", plural(n));
    match tool {
        "model_clean" => {
            let distance = to_number(input.get("distance"));
            let op = shown("op");
            let options = CleanOptions {
                op: &op,
                distance: if distance.is_nan() { 0.0 } else { distance.clamp(0.0, 0.05) },
                mesh: mesh_name,
                max_edges: Some(to_number(input.get("maxEdges"))).filter(|n| *n > 0.0),
                min_share: given(input.get("minShare")).map(|s| s.clamp(0.0, 1.0)),
            };
            let r = clean_glb(&bytes, &options)?;
            let rel = write(".clean.glb", &r.bytes)?;
            let flipped = Value::number(r.flipped).write();
            let what = match op.as_str() {
                "fill" => {
                    let open = if r.left > 0 { format!(" ({} border{} too long or tangled, left open)", r.left, plural(r.left)) } else { String::new() };
                    format!("closed {} hole{} with {} triangle{}{open}", r.filled, plural(r.filled), r.added, plural(r.added))
                }
                "loose" => format!("removed {} loose piece{}", r.removed, plural(r.removed)),
                "clean" => format!("merged {} corner{}, dropped {} flat triangle{}", r.merged, plural(r.merged), r.degenerate, plural(r.degenerate)),
                "recalc" => format!("turned {flipped} triangle{} to face the same way", if r.flipped == 1.0 { "" } else { "s" }),
                _ => format!("flipped {flipped} triangles"),
            };
            let notes = if r.notes.is_empty() { String::new() } else { format!(" Notes: {}.", first(&r.notes, 6, "; ")) };
            Ok(format!("Cleaned {}: {what}. Saved as {rel}.{notes}", parts(r.primitives)))
        }
        "model_lod" => {
            let ratios: Vec<f64> = match input.get("ratios") {
                Some(Value::Arr(r)) => r.iter().map(|v| to_number(Some(v))).collect(),
                _ => Vec::new(),
            };
            let one = input.get("ratio").filter(|v| !matches!(v, Value::Null)).map(|v| to_number(Some(v)));
            let r = lod_glb(&bytes, &ratios, one, mesh_name)?;
            let rel = write(".lod.glb", &r.bytes)?;
            let levels: Vec<String> = r
                .levels
                .iter()
                .enumerate()
                .map(|(i, &(ratio, triangles))| {
                    let name = if one.is_some() { "reduced".to_string() } else { format!("LOD{}", i + 1) };
                    format!("{name} {}%: {triangles} triangles", maths::round(ratio * 100.0))
                })
                .collect();
            let es = if r.meshes == 1 { "" } else { "es" };
            let left = if r.notes.is_empty() { String::new() } else { format!(" Left alone: {}.", first(&r.notes, 6, "; ")) };
            Ok(format!("{} mesh{es} ({} triangles): {}. Saved as {rel}.{left}", r.meshes, Value::number(r.tris_before).write(), levels.join(", ")))
        }
        "model_uv" => {
            let mode = shown("mode");
            let tile = to_number(input.get("tile"));
            let padding = input.get("padding").filter(|v| !matches!(v, Value::Null) && v.as_str() != Some("")).map(|v| to_number(Some(v))).filter(|n| n.is_finite());
            let options = UvOptions {
                mode: &mode,
                axis: text("axis"),
                tile: if tile.is_finite() && tile > 0.0 { tile } else { 0.0 },
                mesh: mesh_name,
                pack: input.get("pack") == Some(&Value::Bool(true)),
                padding,
            };
            let r = uv_glb(&bytes, &options)?;
            let rel = write(".uv.glb", &r.bytes)?;
            let mut notes = Vec::new();
            if r.mirrored > 0 {
                notes.push(format!("{} of {} triangles face away from the projection and show the picture mirrored (normal for planar)", r.mirrored, r.triangles));
            }
            if !r.dropped.is_empty() {
                notes.push(format!("Not carried over / not changed: {}", first(&r.dropped, 6, "; ")));
            }
            let packed = if r.islands > 0 {
                format!(" Packed {} UV island{} into the square ({}% covered).", r.islands, plural(r.islands), maths::round(r.used * 100.0))
            } else {
                String::new()
            };
            let did = if mode == "pack" { "Packed the UVs on".to_string() } else { format!("Projected {mode} UVs on") };
            let copied = if r.copied_corners != 0 { format!(", {} corners copied at the seams", r.copied_corners) } else { String::new() };
            let notes = if notes.is_empty() { String::new() } else { format!(" {}.", notes.join(". ")) };
            Ok(format!("{did} {} ({} triangles{copied}). Saved as {rel}.{packed}{notes}", parts(r.primitives), r.triangles))
        }
        "model_unwrap" => {
            let op = match text("op") {
                Some("relax") => "relax",
                Some("mark") => "mark",
                _ => "unwrap",
            };
            let iterations = given(input.get("iterations")).or((op == "relax").then_some(40.0)).filter(|n| *n != 0.0);
            let options = UnwrapOptions {
                op,
                angle: given(input.get("angle")),
                points: seam_points(input.get("seamPoints")),
                iterations: iterations.map_or(0.0, |n| maths::round(n).clamp(1.0, 500.0)),
                strength: given(input.get("strength")).unwrap_or(0.0),
                padding: given(input.get("padding")),
                mesh: mesh_name,
                ignore_saved: input.get("saved") == Some(&Value::Bool(false)),
            };
            let r = unwrap_glb(&bytes, &options)?;
            let rel = write(if op == "mark" { ".seams.glb" } else { ".unwrap.glb" }, &r.bytes)?;
            let s = |x: Stretch| format!("{} (worst {})", fixed2(x.mean), fixed2(x.worst));
            let what = match (op, r.before) {
                ("mark", _) => format!("Saved {} seam edge{} on {} (shown red in the 3D editor, used by the next unwrap).", r.seams, plural(r.seams), parts(r.primitives)),
                ("relax", Some(before)) => format!("Relaxed the UVs of {}; stretch {} to {}.", parts(r.primitives), s(before), s(r.stretch)),
                _ => {
                    let cut = if r.cut > 0 { format!(" ({} edges cut open by itself)", r.cut) } else { String::new() };
                    format!("Unwrapped {} into {} island{}{cut}; stretch {} (1 = none).", parts(r.primitives), r.islands, plural(r.islands), s(r.stretch))
                }
            };
            let left = if r.skipped.is_empty() { String::new() } else { format!(" Not changed: {}.", first(&r.skipped, 6, "; ")) };
            Ok(format!("{what} Saved as {rel}.{left}"))
        }
        _ => Err(format!("unknown tool {tool}")),
    }
}
