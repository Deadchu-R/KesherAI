//! Picture coordinates (plugins/model-editor/ui/uv-project.js): box, planar and cylindrical projection, and packing
//! the islands into the square.

// The loops are the module's, index by index.
#![allow(clippy::needless_range_loop)]

use kesher_core::v8_math;
use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

use super::maths::hypot;

/// The projections.
pub const MODES: [&str; 3] = ["box", "planar", "cylindrical"];
/// The axes.
pub const AXES: [&str; 4] = ["auto", "x", "y", "z"];
const TRIS: usize = 400_000;
const MARGIN: f64 = 0.02;

/// A projected mesh.
pub struct Projected {
    /// x, y, z per corner.
    pub positions: Vec<f32>,
    /// Triangle corners.
    pub index: Vec<u32>,
    /// u, v per corner.
    pub uv: Vec<f32>,
    /// For every corner, the one it was copied from.
    pub remap: Vec<usize>,
}

/// Which coordinates make u and v on a side, and their signs.
fn side(ax: usize, positive: bool) -> (usize, f64, usize, f64) {
    match (ax, positive) {
        (0, true) => (2, -1.0, 1, 1.0),
        (0, false) => (2, 1.0, 1, 1.0),
        (1, true) => (0, 1.0, 2, -1.0),
        (1, false) => (0, 1.0, 2, 1.0),
        (_, true) => (0, 1.0, 1, 1.0),
        _ => (0, -1.0, 1, 1.0),
    }
}

/// Projects picture coordinates onto a mesh; the error is the module's message.
pub fn project_uv(pos: &[f32], index: Option<&[u32]>, mode: &str, axis: &str, tile: f64) -> Result<Projected, &'static str> {
    let n = pos.len() / 3;
    let src = index.filter(|i| !i.is_empty());
    let count = src.map_or(n, <[u32]>::len);
    if !count.is_multiple_of(3) || n < 3 {
        return Err("The mesh has no whole triangles");
    }
    if count / 3 > TRIS {
        return Err("More than 400000 triangles");
    }
    if pos[..n * 3].iter().any(|v| !v.is_finite()) {
        return Err("The mesh has a damaged corner");
    }
    if src.is_some_and(|s| s.iter().any(|&i| i as usize >= n)) {
        return Err("A triangle points at a corner that is not there");
    }
    let at = |i: usize, a: usize| f64::from(pos[i * 3 + a]);
    let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for i in 0..n {
        for a in 0..3 {
            min[a] = min[a].min(at(i, a));
            max[a] = max[a].max(at(i, a));
        }
    }
    let tile = if tile.is_finite() && tile > 0.0 { tile } else { 0.0 };
    let ext = [0, 1, 2].map(|a| max[a] - min[a]);
    let longest = ext[0].max(ext[1]).max(ext[2]);
    let span = if longest == 0.0 { 1.0 } else { longest };
    let corner = |t: usize, k: usize| src.map_or(t * 3 + k, |s| s[t * 3 + k] as usize);
    let axis_of = |fallback: Option<usize>| match axis {
        "x" => 0,
        "y" => 1,
        "z" => 2,
        _ => fallback.unwrap_or_else(|| {
            let least = ext[0].min(ext[1]).min(ext[2]);
            ext.iter().position(|&e| e == least).unwrap_or(0)
        }),
    };
    let mut out = Projected { positions: Vec::new(), index: vec![0; count], uv: Vec::new(), remap: Vec::new() };
    let mut made: HashMap<(usize, usize), u32> = HashMap::new();
    let mut emit = |out: &mut Projected, orig: usize, variant: usize, u: f64, v: f64| -> u32 {
        *made.entry((orig, variant)).or_insert_with(|| {
            out.remap.push(orig);
            out.positions.extend_from_slice(&pos[orig * 3..orig * 3 + 3]);
            out.uv.extend([u as f32, v as f32]);
            (out.remap.len() - 1) as u32
        })
    };
    // The range of one coordinate after its sign.
    let low = |a: usize, s: f64| (s * min[a]).min(s * max[a]);
    let high = |a: usize, s: f64| (s * min[a]).max(s * max[a]);
    if mode == "planar" {
        let (ua, us, va, vs) = side(axis_of(None), true);
        let lo = [low(ua, us), low(va, vs)];
        let hi = [high(ua, us), high(va, vs)];
        let scale = if tile != 0.0 { 1.0 / tile } else { 1.0 / (hi[0] - lo[0]).max(hi[1] - lo[1]).max(1e-12) };
        for i in 0..n {
            let (p, q) = (us * at(i, ua), vs * at(i, va));
            out.positions.extend_from_slice(&pos[i * 3..i * 3 + 3]);
            out.remap.push(i);
            let (u, v) = if tile != 0.0 { (p * scale, -q * scale) } else { ((p - lo[0]) * scale, (hi[1] - q) * scale) };
            out.uv.extend([u as f32, v as f32]);
        }
        for i in 0..count {
            out.index[i] = corner(i / 3, i % 3) as u32;
        }
    } else if mode == "box" {
        for t in 0..count / 3 {
            let c = [0, 1, 2].map(|k| corner(t, k));
            let e1 = [0, 1, 2].map(|a| at(c[1], a) - at(c[0], a));
            let e2 = [0, 1, 2].map(|a| at(c[2], a) - at(c[0], a));
            let normal = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
            let ax = if normal[0].abs() >= normal[1].abs() && normal[0].abs() >= normal[2].abs() {
                0
            } else if normal[1].abs() >= normal[2].abs() {
                1
            } else {
                2
            };
            let negative = normal[ax] < 0.0;
            let face = ax * 2 + usize::from(negative);
            let (ua, us, va, vs) = side(ax, !negative);
            for k in 0..3 {
                let i = c[k];
                let (p, q) = (us * at(i, ua), vs * at(i, va));
                let (u, v) = if tile != 0.0 {
                    (p / tile, -q / tile)
                } else {
                    let (lp, lq) = (low(ua, us), low(va, vs));
                    (
                        (face % 3) as f64 / 3.0 + (MARGIN + (1.0 - 2.0 * MARGIN) * ((p - lp) / span)) / 3.0,
                        (face / 3) as f64 / 2.0 + (MARGIN + (1.0 - 2.0 * MARGIN) * (1.0 - (q - lq) / span)) / 2.0,
                    )
                };
                out.index[t * 3 + k] = emit(&mut out, i, face, u, v);
            }
        }
    } else {
        let ax = axis_of(Some(1));
        let (a1, a2) = ((ax + 1) % 3, (ax + 2) % 3);
        let (cx, cy) = ((min[a1] + max[a1]) / 2.0, (min[a2] + max[a2]) / 2.0);
        let mut radius = 0.0;
        for i in 0..n {
            radius += hypot(&[at(i, a1) - cx, at(i, a2) - cy]);
        }
        let radius = (radius / n as f64).max(1e-9);
        let turn = if tile != 0.0 { 2.0 * PI * radius / tile } else { 1.0 };
        for t in 0..count / 3 {
            let c = [0, 1, 2].map(|k| corner(t, k));
            let us = c.map(|i| (v8_math::atan2(at(i, a2) - cy, at(i, a1) - cx) / (2.0 * PI) + 0.5) * turn);
            let wrap = us[0].max(us[1]).max(us[2]) - us[0].min(us[1]).min(us[2]) > turn / 2.0;
            for k in 0..3 {
                let lift = wrap && us[k] < turn / 2.0;
                let along = at(c[k], ax);
                let v = if tile != 0.0 { -along / tile } else { 1.0 - (along - min[ax]) / ext[ax].max(1e-12) };
                out.index[t * 3 + k] = emit(&mut out, c[k], usize::from(lift), us[k] + if lift { turn } else { 0.0 }, v);
            }
        }
    }
    Ok(out)
}

/// The corners of the triangles, whether or not there is an index.
fn triangle_corners(corners: usize, index: Option<&[u32]>) -> Vec<[usize; 3]> {
    match index.filter(|i| !i.is_empty()) {
        Some(i) => i.as_chunks::<3>().0.iter().map(|t| [t[0] as usize, t[1] as usize, t[2] as usize]).collect(),
        None => (0..corners / 3).map(|t| [t * 3, t * 3 + 1, t * 3 + 2]).collect(),
    }
}

fn twice_area(uv: &[f32], [a, b, c]: [usize; 3]) -> f64 {
    let at = |i: usize, k: usize| f64::from(uv[i * 2 + k]);
    (at(b, 0) - at(a, 0)) * (at(c, 1) - at(a, 1)) - (at(c, 0) - at(a, 0)) * (at(b, 1) - at(a, 1))
}

/// How many triangles there are and how many show the picture mirrored.
pub fn uv_stats(uv: &[f32], index: Option<&[u32]>) -> (usize, usize) {
    let tris = triangle_corners(uv.len() / 2, index);
    let mirrored = tris.iter().filter(|&&t| twice_area(uv, t).abs() >= 1e-12 && twice_area(uv, t) > 0.0).count();
    (tris.len(), mirrored)
}

fn find(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

/// A packed layout.
pub struct Packed {
    /// u, v per corner.
    pub uv: Vec<f32>,
    /// How many islands.
    pub islands: usize,
    /// The share of the square covered.
    pub used: f64,
}

/// Packs the islands of a layout into the square; `padding` is `None` for 0.01. The error is the module's message.
pub fn pack_uv(uv: &[f32], index: Option<&[u32]>, padding: Option<f64>) -> Result<Packed, &'static str> {
    let corners = uv.len() / 2;
    let index = index.filter(|i| !i.is_empty());
    if index.is_some_and(|i| i.iter().any(|&c| c as usize >= corners)) {
        return Err("The layout has a damaged number");
    }
    let tris = triangle_corners(corners, index);
    let mut parent: Vec<usize> = (0..corners).collect();
    let join = |parent: &mut [usize], a: usize, b: usize| {
        let (a, b) = (find(parent, a), find(parent, b));
        if a != b {
            parent[a.max(b)] = a.min(b);
        }
    };
    if index.is_none() {
        let mut seen = HashMap::new();
        for i in 0..corners {
            let key = [(uv[i * 2] + 0.0).to_bits(), (uv[i * 2 + 1] + 0.0).to_bits()];
            match seen.get(&key) {
                Some(&j) => join(&mut parent, i, j),
                None => {
                    seen.insert(key, i);
                }
            }
        }
    }
    for t in &tris {
        join(&mut parent, t[0], t[1]);
        join(&mut parent, t[1], t[2]);
    }
    struct Island {
        u: (f64, f64),
        v: (f64, f64),
        corners: Vec<usize>,
    }
    let mut ids = HashMap::new();
    let mut boxes: Vec<Island> = Vec::new();
    let mut listed = HashSet::new();
    for t in &tris {
        let root = find(&mut parent, t[0]);
        let next = ids.len();
        let id = *ids.entry(root).or_insert(next);
        if id == boxes.len() {
            boxes.push(Island { u: (f64::INFINITY, f64::NEG_INFINITY), v: (f64::INFINITY, f64::NEG_INFINITY), corners: Vec::new() });
        }
    }
    if boxes.is_empty() {
        return Err("The layout has no triangles");
    }
    if boxes.len() > 50000 {
        return Err("More than 50000 islands");
    }
    for t in &tris {
        let b = &mut boxes[ids[&find(&mut parent, t[0])]];
        for &c in t {
            let (u, v) = (f64::from(uv[c * 2]), f64::from(uv[c * 2 + 1]));
            if !u.is_finite() || !v.is_finite() {
                return Err("The layout has a damaged number");
            }
            b.u = (b.u.0.min(u), b.u.1.max(u));
            b.v = (b.v.0.min(v), b.v.1.max(v));
            if listed.insert(c) {
                b.corners.push(c);
            }
        }
    }
    let pad0 = padding.filter(|p| p.is_finite()).unwrap_or(0.01).clamp(0.0, 0.05);
    struct Item {
        id: usize,
        turn: bool,
        w: f64,
        h: f64,
        x: f64,
        y: f64,
    }
    let mut items: Vec<Item> = boxes
        .iter()
        .enumerate()
        .map(|(id, b)| {
            let (mut w, mut h) = (b.u.1 - b.u.0, b.v.1 - b.v.0);
            let turn = h > w;
            if turn {
                std::mem::swap(&mut w, &mut h);
            }
            Item { id, turn, w: w.max(1e-9), h: h.max(1e-9), x: 0.0, y: 0.0 }
        })
        .collect();
    items.sort_by(|a, b| b.h.total_cmp(&a.h).then(b.w.total_cmp(&a.w)).then(a.id.cmp(&b.id)));
    // Shelves, left to right.
    let layout = |items: &mut [Item], s: f64, pad: f64| {
        let (mut x, mut y, mut row) = (pad, pad, 0.0f64);
        for it in items {
            let (w, h) = (it.w * s, it.h * s);
            if x + w + pad > 1.0 + 1e-12 {
                x = pad;
                y += row + pad;
                row = 0.0;
            }
            if x + w + pad > 1.0 + 1e-12 {
                return false;
            }
            (it.x, it.y) = (x, y);
            x += w + pad;
            row = row.max(h);
        }
        y + row + pad <= 1.0 + 1e-12
    };
    let mut pad = pad0;
    let (mut lo, mut hi) = (0.0, 1.0 / items.iter().fold(f64::NEG_INFINITY, |m, i| m.max(i.w.max(i.h))));
    for tries in 0..8 {
        if layout(&mut items, hi * 1e-9, pad) {
            break;
        }
        if tries == 7 {
            return Err("Too many islands to pack with that padding");
        }
        pad /= 2.0;
    }
    for _ in 0..40 {
        let mid = (lo + hi) / 2.0;
        if layout(&mut items, mid, pad) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let scale = lo;
    layout(&mut items, scale, pad);
    let mut out = uv.to_vec();
    let mut area = 0.0;
    for it in &items {
        let b = &boxes[it.id];
        area += it.w * scale * it.h * scale;
        for &c in &b.corners {
            let (u, v) = (f64::from(uv[c * 2]), f64::from(uv[c * 2 + 1]));
            let (nu, nv) = if it.turn { (v - b.v.0, b.u.1 - u) } else { (u - b.u.0, v - b.v.0) };
            out[c * 2] = (it.x + nu * scale) as f32;
            out[c * 2 + 1] = (it.y + nv * scale) as f32;
        }
    }
    Ok(Packed { uv: out, islands: boxes.len(), used: area.min(1.0) })
}
