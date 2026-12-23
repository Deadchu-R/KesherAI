//! Collision shapes (plugins/model-editor/ui/collision.js): box, sphere, capsule and convex hull.

use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

use super::maths::{hypot, round};

/// The kinds of shape.
pub const SHAPES: [&str; 5] = ["auto", "box", "sphere", "capsule", "hull"];
/// The engines whose naming is known.
pub const ENGINES: [&str; 4] = ["generic", "unreal", "unity", "godot"];
/// The most corners taken in one call.
pub const CORNERS: usize = 1_000_000;
const EXACT_BELOW: usize = 3000;

/// A triangle mesh of a shape.
#[derive(Clone)]
pub struct Hull {
    /// x, y, z per corner.
    pub positions: Vec<f32>,
    /// Outward-facing triangles.
    pub index: Vec<u32>,
}

/// One collision shape.
#[derive(Clone)]
pub enum Shape {
    /// An axis-aligned box.
    Box {
        /// Its middle.
        center: [f64; 3],
        /// Half sizes.
        half: [f64; 3],
    },
    /// A sphere.
    Sphere {
        /// Its middle.
        center: [f64; 3],
        /// Its radius.
        radius: f64,
    },
    /// A capsule along one axis.
    Capsule {
        /// Its middle.
        center: [f64; 3],
        /// 0 = x, 1 = y, 2 = z.
        axis: usize,
        /// Its radius.
        radius: f64,
        /// Half the straight part.
        half: f64,
    },
    /// A convex hull.
    Hull(Hull),
}

impl Shape {
    /// The shape's kind.
    pub fn kind(&self) -> &'static str {
        match self {
            Shape::Box { .. } => "box",
            Shape::Sphere { .. } => "sphere",
            Shape::Capsule { .. } => "capsule",
            Shape::Hull(_) => "hull",
        }
    }
}

fn check(p: &[f32]) -> Result<usize, &'static str> {
    if p.is_empty() || !p.len().is_multiple_of(3) {
        return Err("The mesh has no corners.");
    }
    if p.len() / 3 > CORNERS {
        return Err("Too many corners.");
    }
    if p.iter().any(|v| !v.is_finite()) {
        return Err("The mesh has a broken corner.");
    }
    Ok(p.len() / 3)
}

fn bounds(p: &[f64]) -> ([f64; 3], [f64; 3]) {
    let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for (i, &v) in p.iter().enumerate() {
        let a = i % 3;
        if v < min[a] {
            min[a] = v;
        }
        if v > max[a] {
            max[a] = v;
        }
    }
    (min, max)
}

fn widen(p: &[f32]) -> Vec<f64> {
    p.iter().map(|&v| f64::from(v)).collect()
}

fn point(p: &[f64], i: usize) -> [f64; 3] {
    [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]
}

fn sub(a: [f64; 3], c: [f64; 3]) -> [f64; 3] {
    [a[0] - c[0], a[1] - c[1], a[2] - c[2]]
}

fn cross(a: [f64; 3], c: [f64; 3]) -> [f64; 3] {
    [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]]
}

fn dot(a: [f64; 3], c: [f64; 3]) -> f64 {
    a[0] * c[0] + a[1] * c[1] + a[2] * c[2]
}

fn distance(a: [f64; 3], c: [f64; 3]) -> f64 {
    hypot(&sub(a, c))
}

fn middle(min: [f64; 3], max: [f64; 3]) -> [f64; 3] {
    [0, 1, 2].map(|i| (min[i] + max[i]) / 2.0)
}

fn box_shape(positions: &[f32]) -> Result<Shape, &'static str> {
    check(positions)?;
    let (min, max) = bounds(&widen(positions));
    Ok(Shape::Box { center: middle(min, max), half: [0, 1, 2].map(|i| (max[i] - min[i]) / 2.0) })
}

fn sphere_shape(positions: &[f32]) -> Result<Shape, &'static str> {
    let n = check(positions)?;
    let w = widen(positions);
    let (min, max) = bounds(&w);
    let mid = middle(min, max);
    let p = |i| point(&w, i);
    let mut r1 = 0.0f64;
    for i in 0..n {
        r1 = r1.max(distance(p(i), mid));
    }
    let (mut lo, mut hi, mut far) = (0, 0, 0.0);
    let start = p(0);
    for i in 1..n {
        if distance(p(i), start) > far {
            far = distance(p(i), start);
            lo = i;
        }
    }
    far = 0.0;
    for i in 0..n {
        if distance(p(i), p(lo)) > far {
            far = distance(p(i), p(lo));
            hi = i;
        }
    }
    let mut c = middle(p(lo), p(hi));
    let mut r2 = far / 2.0;
    for i in 0..n {
        let q = p(i);
        let d = distance(q, c);
        if d > r2 {
            let nr = (r2 + d) / 2.0;
            let k = (nr - r2) / d;
            c = [0, 1, 2].map(|a| c[a] + (q[a] - c[a]) * k);
            r2 = nr;
        }
    }
    for i in 0..n {
        r2 = r2.max(distance(p(i), c));
    }
    Ok(if r2 < r1 { Shape::Sphere { center: c, radius: r2 } } else { Shape::Sphere { center: mid, radius: r1 } })
}

fn capsule_shape(positions: &[f32]) -> Result<Shape, &'static str> {
    let n = check(positions)?;
    let w = widen(positions);
    let (min, max) = bounds(&w);
    let size = sub(max, min);
    let axis = if size[1] >= size[0] && size[1] >= size[2] {
        1
    } else if size[0] >= size[2] {
        0
    } else {
        2
    };
    let center = middle(min, max);
    let o: Vec<usize> = (0..3).filter(|&a| a != axis).collect();
    let across = |i: usize| hypot(&[w[i * 3 + o[0]] - center[o[0]], w[i * 3 + o[1]] - center[o[1]]]);
    let mut radius = 0.0f64;
    for i in 0..n {
        radius = radius.max(across(i));
    }
    let mut half = (size[axis] / 2.0 - radius).max(0.0);
    for i in 0..n {
        let t = w[i * 3 + axis] - center[axis];
        let rr = across(i);
        let need = t.abs() - (radius * radius - rr * rr).max(0.0).sqrt();
        if need > half {
            half = need;
        }
    }
    Ok(Shape::Capsule { center, axis, radius, half })
}

/// The volume of a shape.
fn volume(s: &Shape) -> f64 {
    match s {
        Shape::Box { half, .. } => 8.0 * half[0] * half[1] * half[2],
        Shape::Sphere { radius, .. } => (4.0 / 3.0) * PI * radius.powf(3.0),
        Shape::Capsule { radius, half, .. } => PI * radius.powf(2.0) * 2.0 * half + (4.0 / 3.0) * PI * radius.powf(3.0),
        Shape::Hull(h) => {
            let p = widen(&h.positions);
            let mut v = 0.0;
            for t in h.index.chunks_exact(3) {
                let [a, b, c] = [0, 1, 2].map(|k| point(&p, t[k] as usize));
                v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0;
            }
            v.abs()
        }
    }
}

struct Face {
    v: [usize; 3],
    n: [f64; 3],
    d: f64,
    alive: bool,
}

/// The convex hull of points; `None` when they are all on one plane.
fn convex_hull(points: &[f64]) -> Option<Hull> {
    let n = points.len() / 3;
    let (min, max) = bounds(points);
    let size = (max[0] - min[0]).max(max[1] - min[1]).max(max[2] - min[2]).max(1e-12);
    let eps = size * 1e-9;
    let q = 1.0 / (size * 1e-9);
    let mut seen = HashSet::new();
    let mut p = Vec::new();
    for i in 0..n {
        let key = [0, 1, 2].map(|k| (round(points[i * 3 + k] * q) + 0.0).to_bits());
        if seen.insert(key) {
            p.extend_from_slice(&points[i * 3..i * 3 + 3]);
        }
    }
    let m = p.len() / 3;
    if m < 4 {
        return None;
    }
    let at = |i: usize| point(&p, i);
    let mut ext = Vec::new();
    for a in 0..3 {
        let (mut lo, mut hi) = (0, 0);
        for i in 0..m {
            if p[i * 3 + a] < p[lo * 3 + a] {
                lo = i;
            }
            if p[i * 3 + a] > p[hi * 3 + a] {
                hi = i;
            }
        }
        ext.extend([lo, hi]);
    }
    let (mut i0, mut i1, mut best) = (0, 0, -1.0);
    for &x in &ext {
        for &y in &ext {
            let d = distance(at(x), at(y));
            if d > best {
                (best, i0, i1) = (d, x, y);
            }
        }
    }
    if best < eps {
        return None;
    }
    let line = sub(at(i1), at(i0));
    let (mut i2, mut far) = (None, 0.0);
    for i in 0..m {
        let l = hypot(&cross(line, sub(at(i), at(i0)))) / best;
        if l > far {
            (far, i2) = (l, Some(i));
        }
    }
    let i2 = i2.filter(|_| far >= eps)?;
    let pn = cross(line, sub(at(i2), at(i0)));
    let pl = hypot(&pn);
    let (mut i3, mut far) = (None, 0.0);
    for i in 0..m {
        let d = dot(pn, sub(at(i), at(i0))).abs() / pl;
        if d > far {
            (far, i3) = (d, Some(i));
        }
    }
    let i3 = i3.filter(|_| far >= eps)?;
    let mid = [0, 1, 2].map(|a| (at(i0)[a] + at(i1)[a] + at(i2)[a] + at(i3)[a]) / 4.0);
    let face = |a: usize, b: usize, c: usize| {
        let mut normal = cross(sub(at(b), at(a)), sub(at(c), at(a)));
        let mut v = [a, b, c];
        if dot(normal, sub(mid, at(a))) > 0.0 {
            v = [a, c, b];
            normal = normal.map(|x| -x);
        }
        let l = hypot(&normal);
        let l = if l == 0.0 || l.is_nan() { 1.0 } else { l };
        let unit = normal.map(|x| x / l);
        Face { v, n: unit, d: -dot(unit, at(v[0])), alive: true }
    };
    let mut faces = vec![face(i0, i1, i2), face(i0, i1, i3), face(i0, i2, i3), face(i1, i2, i3)];
    // The faces still standing, in the order they were made.
    let mut live: Vec<usize> = (0..4).collect();
    for i in 0..m {
        if [i0, i1, i2, i3].contains(&i) {
            continue;
        }
        let pt = at(i);
        let visible: Vec<usize> = live.iter().copied().filter(|&f| dot(faces[f].n, pt) + faces[f].d > eps).collect();
        if visible.is_empty() {
            continue;
        }
        let mut order = Vec::new();
        let mut edges = HashMap::new();
        for &f in &visible {
            for k in 0..3 {
                let e = (faces[f].v[k], faces[f].v[(k + 1) % 3]);
                if edges.insert(e, ()).is_none() {
                    order.push(e);
                }
            }
        }
        for &f in &visible {
            faces[f].alive = false;
        }
        live.retain(|&f| faces[f].alive);
        for (u, v) in order {
            if !edges.contains_key(&(v, u)) {
                live.push(faces.len());
                faces.push(face(u, v, i));
            }
        }
        if faces.len() > 4 && faces.len() > 8 * m + 16 {
            return None;
        }
    }
    let mut map = HashMap::new();
    let mut positions = Vec::new();
    let mut index = Vec::new();
    for &f in &live {
        for v in faces[f].v {
            let next = (positions.len() / 3) as u32;
            let id = *map.entry(v).or_insert_with(|| {
                positions.extend(at(v).map(|x| x as f32));
                next
            });
            index.push(id);
        }
    }
    Some(Hull { positions, index })
}

/// Roughly evenly spread directions, the axes and the box diagonals first.
fn directions(count: usize) -> Vec<[f64; 3]> {
    let mut out = Vec::new();
    for a in 0..3 {
        for s in [1.0, -1.0] {
            let mut d = [0.0; 3];
            d[a] = s;
            out.push(d);
        }
    }
    for x in [1.0, -1.0] {
        for y in [1.0, -1.0] {
            for z in [1.0, -1.0] {
                let l = 3f64.sqrt();
                out.push([x / l, y / l, z / l]);
            }
        }
    }
    let golden = PI * (3.0 - 5f64.sqrt());
    let extra = count.saturating_sub(out.len());
    for i in 0..extra {
        let y = 1.0 - (2.0 * (i as f64 + 0.5)) / extra as f64;
        let r = (1.0 - y * y).max(0.0).sqrt();
        let th = golden * i as f64;
        out.push([th.cos() * r, y, th.sin() * r]);
    }
    out.truncate(count.max(14));
    out
}

/// The corners that stick out farthest in each of `count` directions.
fn extremes(positions: &[f32], count: usize) -> Vec<f64> {
    let dirs = directions(count);
    let (mut best, mut val) = (vec![0usize; dirs.len()], vec![f64::NEG_INFINITY; dirs.len()]);
    let w = widen(positions);
    for i in 0..w.len() / 3 {
        for (k, d) in dirs.iter().enumerate() {
            let v = dot(point(&w, i), *d);
            if v > val[k] {
                (val[k], best[k]) = (v, i);
            }
        }
    }
    let mut seen = HashSet::new();
    best.into_iter().filter(|&i| seen.insert(i)).flat_map(|i| point(&w, i)).collect()
}

fn hull_shape(positions: &[f32], max_corners: f64) -> Result<Hull, &'static str> {
    const FLAT: &str = "The mesh is flat (no volume), so it has no convex hull.";
    let n = check(positions)?;
    let asked = round(max_corners);
    let cap = (if asked == 0.0 || asked.is_nan() { 32.0 } else { asked }).clamp(8.0, 255.0) as usize;
    let h = convex_hull(&if n > EXACT_BELOW { extremes(positions, 768) } else { widen(positions) }).ok_or(FLAT)?;
    if h.positions.len() / 3 <= cap {
        return Ok(h);
    }
    let cand = widen(&h.positions);
    let cn = cand.len() / 3;
    let (min, max) = bounds(&cand);
    let size = (max[0] - min[0]).max(max[1] - min[1]).max(max[2] - min[2]).max(1e-12);
    // The chosen corners in the order they were added.
    let mut chosen: Vec<usize> = Vec::new();
    for d in directions(6) {
        let (mut bi, mut bv) = (0, f64::NEG_INFINITY);
        for i in 0..cn {
            let v = dot(point(&cand, i), d);
            if v > bv {
                (bv, bi) = (v, i);
            }
        }
        if !chosen.contains(&bi) {
            chosen.push(bi);
        }
    }
    let pick = |chosen: &[usize]| -> Vec<f64> { chosen.iter().flat_map(|&i| point(&cand, i)).collect() };
    let mut r = convex_hull(&pick(&chosen));
    while let Some(hull) = r.as_ref().filter(|_| chosen.len() < cap) {
        let (mut bi, mut bd) = (None, size * 1e-6);
        let rp = widen(&hull.positions);
        for i in 0..cn {
            if chosen.contains(&i) {
                continue;
            }
            let mut worst = f64::NEG_INFINITY;
            for t in hull.index.chunks_exact(3) {
                let [a, b, c] = [0, 1, 2].map(|k| point(&rp, t[k] as usize));
                let normal = cross(sub(b, a), sub(c, a));
                let l = hypot(&normal);
                let l = if l == 0.0 || l.is_nan() { 1.0 } else { l };
                let dd = dot(normal, sub(point(&cand, i), a)) / l;
                if dd > worst {
                    worst = dd;
                }
            }
            if worst > bd {
                (bd, bi) = (worst, Some(i));
            }
        }
        let Some(bi) = bi else { break };
        chosen.push(bi);
        r = convex_hull(&pick(&chosen));
    }
    r.ok_or("The reduced hull has no volume.")
}

/// Makes the collision shape of a mesh; the error is the module's message.
pub fn collision_shape(positions: &[f32], shape: &str, max_corners: f64) -> Result<Shape, &'static str> {
    match shape {
        "box" => return box_shape(positions),
        "sphere" => return sphere_shape(positions),
        "capsule" => return capsule_shape(positions),
        "hull" => return hull_shape(positions, max_corners).map(Shape::Hull),
        _ => {}
    }
    let hull = match hull_shape(positions, max_corners) {
        Ok(h) => Some(Shape::Hull(h)),
        Err(e) if e.contains("flat") || e.contains("no volume") => None,
        Err(e) => return Err(e),
    };
    let mut simple = [box_shape(positions)?, sphere_shape(positions)?, capsule_shape(positions)?];
    simple.sort_by(|a, b| volume(a).partial_cmp(&volume(b)).unwrap_or(std::cmp::Ordering::Equal));
    let [simple, ..] = simple;
    let Some(hull) = hull else { return if matches!(simple, Shape::Box { .. }) { Ok(simple) } else { box_shape(positions) } };
    Ok(if volume(&simple) <= volume(&hull) * (1.0 + 1.0 / 3.0) { simple } else { hull })
}

/// A shape as triangles.
pub fn shape_mesh(shape: &Shape) -> Result<Hull, &'static str> {
    let mut pts = Vec::new();
    let (center, radius, axis, straight) = match shape {
        Shape::Hull(h) => return Ok(h.clone()),
        Shape::Box { center, half } => {
            let thin = (half[0].max(half[1]).max(half[2]) * 0.01).max(1e-4);
            let h = half.map(|v| v.max(thin));
            for x in [-1.0, 1.0] {
                for y in [-1.0, 1.0] {
                    for z in [-1.0, 1.0] {
                        pts.extend([center[0] + x * h[0], center[1] + y * h[1], center[2] + z * h[2]]);
                    }
                }
            }
            return convex_hull(&pts).ok_or("The shape has no volume.");
        }
        Shape::Sphere { center, radius } => (center, radius, 1, 0.0),
        Shape::Capsule { center, axis, radius, half } => (center, radius, *axis, *half),
    };
    let (rings, seg, r) = (8, 12, radius.max(1e-4));
    let o: Vec<usize> = (0..3).filter(|&a| a != axis).collect();
    for i in 0..=rings {
        let th = (f64::from(i) / f64::from(rings)) * PI;
        let (y, ring) = (th.cos() * r, th.sin() * r);
        for j in 0..(if i == 0 || i == rings { 1 } else { seg }) {
            let ph = (f64::from(j) / f64::from(seg)) * PI * 2.0;
            let mut p = [0.0; 3];
            p[axis] = center[axis] + y + if i <= rings / 2 { straight } else { -straight };
            p[o[0]] = center[o[0]] + ph.cos() * ring;
            p[o[1]] = center[o[1]] + ph.sin() * ring;
            pts.extend(p);
        }
    }
    convex_hull(&pts).ok_or("The shape has no volume.")
}

/// The name of a collision part, as each engine reads it.
pub fn collision_name(engine: &str, kind: &str, base: &str, i: usize) -> String {
    let lower = base.to_ascii_lowercase();
    let stem = lower.trim_end_matches(|c: char| c.is_ascii_digit());
    let mut name = if stem.len() < lower.len() && stem.ends_with("_lod") { &base[..stem.len() - 4] } else { base };
    if name.is_empty() {
        name = "Mesh";
    }
    let no = format!("{i:02}");
    match engine {
        "unreal" => {
            let prefix = match kind {
                "box" => "UBX",
                "sphere" => "USP",
                "capsule" => "UCP",
                _ => "UCX",
            };
            format!("{prefix}_{name}_{no}")
        }
        "godot" => format!("{name}_col{no}-convcolonly"),
        "unity" => format!("{name}_Collider_{no}"),
        _ => format!("{name}_collision_{no}"),
    }
}
