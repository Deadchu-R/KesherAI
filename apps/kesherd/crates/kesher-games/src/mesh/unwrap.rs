//! Seams, unwrapping and relaxing (plugins/model-editor/ui/uv-unwrap.js) and the seams a GLB keeps (model-seams.ts).
//! Sums run in the module's order, so the flattened pieces come out the same.

// The loops are the module's, index by index.
#![allow(clippy::needless_range_loop)]

use kesher_core::v8_math;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

use super::maths::{hypot, round, weld};
use super::uv::pack_uv;
use kesher_core::json::Value;

const TRIS: usize = 200_000;
const CG_STEPS: usize = 2500;
const SWEEPS: f64 = 500.0;
/// The `extras` name the seams are saved under.
pub const SEAMS_EXTRA: &str = "kesherSeams";
const MAX_SEAMS: usize = 200_000;

/// An edge by its two welded corners, smaller first.
pub type Seam = (usize, usize);

fn seam(a: usize, b: usize) -> Seam {
    (a.min(b), a.max(b))
}

/// The seams in the form written in the file.
pub fn pack_seams(seams: &[Seam], n: usize, idx: usize) -> Option<Value> {
    let mut pairs: Vec<Seam> = seams.iter().map(|&(a, b)| seam(a, b)).filter(|&(a, b)| b < n && a != b).collect();
    if pairs.is_empty() {
        return None;
    }
    pairs.sort_unstable();
    let e = pairs.iter().take(MAX_SEAMS).flat_map(|&(a, b)| [Value::number(a as f64), Value::number(b as f64)]).collect();
    Some(Value::Obj(vec![("v".into(), Value::number(1.0)), ("n".into(), Value::number(n as f64)), ("idx".into(), Value::number(idx as f64)), ("e".into(), Value::Arr(e))]))
}

/// The seams a file holds, checked against the part's corner and index counts.
pub fn unpack_seams(raw: Option<&Value>, n: usize, idx: usize) -> Vec<Seam> {
    let Some(raw) = raw else { return Vec::new() };
    let is = |k: &str, want: usize| raw.get(k).and_then(Value::as_f64) == Some(want as f64);
    let Some(Value::Arr(e)) = raw.get("e") else { return Vec::new() };
    if !is("v", 1) || !is("n", n) || !is("idx", idx) || !e.len().is_multiple_of(2) || e.len() > MAX_SEAMS * 2 {
        return Vec::new();
    }
    let corner = |v: &Value| v.as_f64().filter(|x| x.fract() == 0.0 && *x >= 0.0 && *x < n as f64).map(|x| x as usize);
    e.as_chunks::<2>().0.iter().filter_map(|p| Some((corner(&p[0])?, corner(&p[1])?))).filter(|(a, b)| a != b).map(|(a, b)| seam(a, b)).collect()
}

struct Edge {
    key: Seam,
    faces: Vec<usize>,
}

/// A mesh's welded triangles and edges.
struct Topology {
    n: usize,
    idx: Vec<usize>,
    tri: Vec<[usize; 3]>,
    ok: Vec<bool>,
    w: Vec<usize>,
    edges: Vec<Edge>,
    at: HashMap<Seam, usize>,
}

fn topology(pos: &[f32], index: Option<&[u32]>) -> Result<Topology, &'static str> {
    if pos.len() < 9 || !pos.len().is_multiple_of(3) {
        return Err("Not a triangle mesh");
    }
    let n = pos.len() / 3;
    let count = index.map_or(n, <[u32]>::len);
    if !count.is_multiple_of(3) || count < 3 {
        return Err("Not a triangle mesh");
    }
    if count / 3 > TRIS {
        return Err("Too many triangles to unwrap");
    }
    if pos.iter().any(|v| !v.is_finite()) {
        return Err("A corner has a damaged number");
    }
    let idx: Vec<usize> = index.map_or_else(|| (0..n).collect(), |i| i.iter().map(|&v| v as usize).collect());
    if idx.iter().any(|&i| i >= n) {
        return Err("A triangle names a corner that is not there");
    }
    let w = weld(pos, n);
    let tri: Vec<[usize; 3]> = idx.as_chunks::<3>().0.iter().map(|t| [w[t[0]], w[t[1]], w[t[2]]]).collect();
    let mut t = Topology { n, ok: vec![false; tri.len()], idx, tri, w, edges: Vec::new(), at: HashMap::new() };
    for (f, &[a, b, c]) in t.tri.iter().enumerate() {
        if a == b || b == c || c == a {
            continue;
        }
        t.ok[f] = true;
        for (x, y) in [(a, b), (b, c), (c, a)] {
            let key = seam(x, y);
            let slot = *t.at.entry(key).or_insert_with(|| {
                t.edges.push(Edge { key, faces: Vec::new() });
                t.edges.len() - 1
            });
            t.edges[slot].faces.push(f);
        }
    }
    Ok(t)
}

type V3 = [f64; 3];

fn corner(pos: &[f32], v: usize) -> V3 {
    [0, 1, 2].map(|k| f64::from(pos[v * 3 + k]))
}
fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn len(a: V3) -> f64 {
    hypot(&a)
}

fn face_normal(t: &Topology, pos: &[f32], f: usize) -> V3 {
    let [a, b, c] = t.tri[f].map(|v| corner(pos, v));
    cross(sub(b, a), sub(c, a))
}

/// The edges where the surface bends by at least `angle` degrees (0: 66).
pub fn seams_by_angle(pos: &[f32], index: Option<&[u32]>, angle: f64) -> Result<Vec<Seam>, &'static str> {
    let t = topology(pos, index)?;
    let angle = if angle == 0.0 || angle.is_nan() { 66.0 } else { angle };
    let limit = v8_math::cos(angle.clamp(1.0, 180.0) * PI / 180.0);
    let bent = |e: &&Edge| {
        if e.faces.len() != 2 {
            return false;
        }
        let (a, b) = (face_normal(&t, pos, e.faces[0]), face_normal(&t, pos, e.faces[1]));
        let l = len(a) * len(b);
        l > 0.0 && dot(a, b) / l <= limit + 1e-9
    };
    Ok(t.edges.iter().filter(bent).map(|e| e.key).collect())
}

/// The corner nearest to a point (`None` for an empty mesh).
pub fn nearest_corner(pos: &[f32], point: V3) -> Option<usize> {
    let (mut best, mut bd) = (None, f64::INFINITY);
    for i in 0..pos.len() / 3 {
        let c = corner(pos, i);
        let d = (c[0] - point[0]).powi(2) + (c[1] - point[1]).powi(2) + (c[2] - point[2]).powi(2);
        if d < bd {
            (bd, best) = (d, Some(i));
        }
    }
    best
}

/// The module's heap of `[distance, corner]`, which keeps its order among equal distances.
fn pop(a: &mut Vec<(f64, usize)>) -> Option<(f64, usize)> {
    if a.is_empty() {
        return None;
    }
    let top = a.swap_remove(0);
    let mut i = 0;
    loop {
        let (l, r) = (i * 2 + 1, i * 2 + 2);
        let mut m = i;
        if l < a.len() && a[l].0 < a[m].0 {
            m = l;
        }
        if r < a.len() && a[r].0 < a[m].0 {
            m = r;
        }
        if m == i {
            break;
        }
        a.swap(i, m);
        i = m;
    }
    Some(top)
}

fn push(a: &mut Vec<(f64, usize)>, p: f64, v: usize) {
    a.push((p, v));
    let mut i = a.len() - 1;
    while i > 0 {
        let j = (i - 1) >> 1;
        if a[j].0.partial_cmp(&a[i].0) != Some(Ordering::Greater) {
            break;
        }
        a.swap(i, j);
        i = j;
    }
}

/// The shortest path of allowed edges from welded corner `a` to `b`.
fn path_on(t: &Topology, pos: &[f32], a: usize, b: usize, allowed: impl Fn(&Edge) -> bool) -> Option<Vec<Seam>> {
    if a == b {
        return Some(Vec::new());
    }
    let mut next: HashMap<usize, Vec<(usize, f64, Seam)>> = HashMap::new();
    for e in &t.edges {
        if !allowed(e) {
            continue;
        }
        let (x, y) = e.key;
        let l = len(sub(corner(pos, x), corner(pos, y)));
        next.entry(x).or_default().push((y, l, e.key));
        next.entry(y).or_default().push((x, l, e.key));
    }
    let mut dist = HashMap::from([(a, 0.0f64)]);
    let mut via: HashMap<usize, (usize, Seam)> = HashMap::new();
    let mut heap = vec![(0.0, a)];
    while let Some((d, v)) = pop(&mut heap) {
        if d > dist.get(&v).copied().unwrap_or(f64::INFINITY) {
            continue;
        }
        if v == b {
            break;
        }
        for &(u, l, key) in next.get(&v).map(Vec::as_slice).unwrap_or_default() {
            let nd = d + l;
            if nd < dist.get(&u).copied().unwrap_or(f64::INFINITY) {
                dist.insert(u, nd);
                via.insert(u, (v, key));
                push(&mut heap, nd, u);
            }
        }
    }
    if !via.contains_key(&b) {
        return None;
    }
    let mut out = Vec::new();
    let mut v = b;
    while v != a {
        let (p, key) = via[&v];
        out.push(key);
        v = p;
    }
    out.reverse();
    Some(out)
}

/// The seam between two corners along the edges; `None` when there is no edge path.
pub fn seam_path(pos: &[f32], index: Option<&[u32]>, from: Option<usize>, to: Option<usize>) -> Result<Option<Vec<Seam>>, &'static str> {
    let t = topology(pos, index)?;
    let end = |v: Option<usize>| v.filter(|&v| v < t.n).ok_or("A seam end is not a corner of the mesh");
    let (from, to) = (end(from)?, end(to)?);
    Ok(path_on(&t, pos, t.w[from], t.w[to], |_| true))
}

fn find(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

fn join(parent: &mut [usize], a: usize, b: usize) {
    let (a, b) = (find(parent, a), find(parent, b));
    if a != b {
        parent[a.max(b)] = a.min(b);
    }
}

/// The island of every usable triangle, and how many there are.
fn label(t: &Topology, seams: &HashSet<Seam>) -> (Vec<Option<usize>>, usize) {
    let mut parent: Vec<usize> = (0..t.tri.len()).collect();
    for e in &t.edges {
        if e.faces.len() == 2 && !seams.contains(&e.key) {
            join(&mut parent, e.faces[0], e.faces[1]);
        }
    }
    let mut ids = HashMap::new();
    let of = (0..t.tri.len())
        .map(|f| {
            t.ok[f].then(|| {
                let root = find(&mut parent, f);
                let next = ids.len();
                *ids.entry(root).or_insert(next)
            })
        })
        .collect();
    (of, ids.len())
}

/// Flattens one island keeping angles (least squares conformal maps, solved by conjugate gradients). The answer is in
/// the order the fans come in the island's triangles.
fn flatten(t: &Topology, pos: &[f32], tris: &[usize], fan: &[usize]) -> Vec<(usize, [f64; 2])> {
    let mut local = HashMap::new();
    let mut ids = Vec::new();
    for &f in tris {
        for j in 0..3 {
            let v = fan[f * 3 + j];
            local.entry(v).or_insert_with(|| {
                ids.push(v);
                ids.len() - 1
            });
        }
    }
    let welded = |i: usize| t.tri[ids[i] / 3][ids[i] % 3];
    let at = |i: usize| corner(pos, welded(i));
    let m = ids.len();
    let line = |ids: &[usize]| ids.iter().enumerate().map(|(i, &v)| (v, [i as f64, 0.0])).collect();
    if m < 3 {
        return line(&ids);
    }
    struct Row {
        i: [usize; 3],
        a: [f64; 3],
        b: [f64; 3],
    }
    let mut rows = Vec::new();
    for &f in tris {
        let p = t.tri[f].map(|v| corner(pos, v));
        let e1 = sub(p[1], p[0]);
        let l1 = len(e1);
        if l1 == 0.0 {
            continue;
        }
        let ex = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
        let normal = cross(e1, sub(p[2], p[0]));
        let d = len(normal);
        if d < 1e-30 {
            continue;
        }
        let ey = cross([normal[0] / d, normal[1] / d, normal[2] / d], ex);
        let q = p.map(|x| {
            let r = sub(x, p[0]);
            [dot(r, ex), dot(r, ey)]
        });
        let s = 1.0 / d.sqrt();
        rows.push(Row {
            i: [0, 1, 2].map(|j| local[&fan[f * 3 + j]]),
            a: [(q[2][0] - q[1][0]) * s, (q[0][0] - q[2][0]) * s, (q[1][0] - q[0][0]) * s],
            b: [(q[2][1] - q[1][1]) * s, (q[0][1] - q[2][1]) * s, (q[1][1] - q[0][1]) * s],
        });
    }
    if rows.is_empty() {
        return line(&ids);
    }
    let far = |from: usize| {
        let (mut best, mut bd) = (from, -1.0);
        for i in 0..m {
            let d = len(sub(at(i), at(from)));
            if d > bd {
                (bd, best) = (d, i);
            }
        }
        best
    };
    let p1 = far(far(0));
    let p2 = far(p1);
    let span = len(sub(at(p1), at(p2)));
    let span = if span == 0.0 { 1.0 } else { span };
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for i in 0..m {
        for a in 0..3 {
            lo[a] = lo[a].min(at(i)[a]);
            hi[a] = hi[a].max(at(i)[a]);
        }
    }
    let mut order = [0, 1, 2];
    order.sort_by(|&x, &y| (hi[y] - lo[y]).partial_cmp(&(hi[x] - lo[x])).unwrap_or(Ordering::Equal));
    let (ax, ay) = (order[0], order[1]);
    let mut x = vec![0.0f64; 2 * m];
    for i in 0..m {
        x[i] = at(i)[ax] - lo[ax];
        x[m + i] = at(i)[ay] - lo[ay];
    }
    let (zr, zi) = (x[p2] - x[p1], x[m + p2] - x[m + p1]);
    let zl = hypot(&[zr, zi]);
    let pa = [x[p1], x[m + p1]];
    if zl > 1e-12 * span {
        let (cr, ci) = ((span * zr) / (zl * zl), (-span * zi) / (zl * zl));
        for i in 0..m {
            let (dx, dy) = (x[i] - pa[0], x[m + i] - pa[1]);
            x[i] = dx * cr - dy * ci;
            x[m + i] = dx * ci + dy * cr;
        }
    } else {
        x.fill(0.0);
    }
    (x[p1], x[m + p1], x[p2], x[m + p2]) = (0.0, 0.0, span, 0.0);
    let mut free = vec![true; 2 * m];
    for p in [p1, p2] {
        free[p] = false;
        free[m + p] = false;
    }
    let mul_a = |x: &[f64], y: &mut [f64]| {
        for (r, Row { i, a, b }) in rows.iter().enumerate() {
            let (mut r1, mut r2) = (0.0, 0.0);
            for j in 0..3 {
                r1 += a[j] * x[i[j]] - b[j] * x[m + i[j]];
                r2 += b[j] * x[i[j]] + a[j] * x[m + i[j]];
            }
            (y[r * 2], y[r * 2 + 1]) = (r1, r2);
        }
    };
    let mul_at = |y: &[f64], z: &mut [f64]| {
        z.fill(0.0);
        for (r, Row { i, a, b }) in rows.iter().enumerate() {
            let (r1, r2) = (y[r * 2], y[r * 2 + 1]);
            for j in 0..3 {
                z[i[j]] += a[j] * r1 + b[j] * r2;
                z[m + i[j]] += -b[j] * r1 + a[j] * r2;
            }
        }
        for (v, &free) in z.iter_mut().zip(&free) {
            if !free {
                *v = 0.0;
            }
        }
    };
    let squares = |v: &[f64]| v.iter().fold(0.0, |s, x| s + x * x);
    let (mut res, mut q) = (vec![0.0; rows.len() * 2], vec![0.0; rows.len() * 2]);
    let (mut s, mut pd) = (vec![0.0; 2 * m], vec![0.0; 2 * m]);
    mul_a(&x, &mut res);
    res.iter_mut().for_each(|v| *v = -*v);
    mul_at(&res, &mut s);
    pd.copy_from_slice(&s);
    let mut gamma = squares(&s);
    let g0 = gamma;
    let steps = CG_STEPS.min(2 * m + 50);
    let mut it = 0;
    while it < steps && gamma > 1e-22 * if g0 == 0.0 || g0.is_nan() { 1.0 } else { g0 } && g0 > 0.0 {
        it += 1;
        mul_a(&pd, &mut q);
        let qq = squares(&q);
        if qq <= 0.0 || qq.is_nan() {
            break;
        }
        let alpha = gamma / qq;
        for (x, p) in x.iter_mut().zip(&pd) {
            *x += alpha * p;
        }
        for (r, q) in res.iter_mut().zip(&q) {
            *r -= alpha * q;
        }
        mul_at(&res, &mut s);
        let g1 = squares(&s);
        let beta = g1 / gamma;
        for (p, s) in pd.iter_mut().zip(&s) {
            *p = s + beta * *p;
        }
        gamma = g1;
    }
    ids.iter().enumerate().map(|(i, &v)| (v, [x[i], x[m + i]])).collect()
}

fn area2(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
}

/// How far a layout stretches the surface: the area-weighted mean and the worst.
#[derive(Clone, Copy)]
pub struct Stretch {
    /// The mean.
    pub mean: f64,
    /// The worst.
    pub worst: f64,
}

fn stretch(pos: &[f32], index: Option<&[u32]>, uv: &[f32]) -> Stretch {
    let index = index.filter(|i| !i.is_empty());
    let count = index.map_or(pos.len() / 3, <[u32]>::len) / 3;
    let at = |t: usize, k: usize| index.map_or(t * 3 + k, |i| i[t * 3 + k] as usize);
    let mut list = Vec::new();
    let (mut a3, mut au) = (0.0, 0.0);
    for t in 0..count {
        let [i, j, k] = [at(t, 0), at(t, 1), at(t, 2)];
        let p = [i, j, k].map(|v| corner(pos, v));
        let (e1, e2) = (sub(p[1], p[0]), sub(p[2], p[0]));
        let (l1, d) = (len(e1), len(cross(e1, e2)));
        if l1 == 0.0 || d < 1e-30 {
            continue;
        }
        let (x2, y2) = (dot(e2, e1) / l1, d / l1);
        let u = |v: usize, c: usize| f64::from(uv[v * 2 + c]);
        let first = [u(j, 0) - u(i, 0), u(j, 1) - u(i, 1)];
        let second = [u(k, 0) - u(i, 0), u(k, 1) - u(i, 1)];
        let jx = [first[0] / l1, first[1] / l1];
        let jy = [(second[0] - x2 * jx[0]) / y2, (second[1] - x2 * jx[1]) / y2];
        let fro = jx[0].powi(2) + jx[1].powi(2) + jy[0].powi(2) + jy[1].powi(2);
        let det = (jx[0] * jy[1] - jx[1] * jy[0]).abs();
        list.push((fro, d / 2.0));
        a3 += d / 2.0;
        au += det * (d / 2.0);
    }
    if list.is_empty() || au <= 0.0 || au.is_nan() {
        return Stretch { mean: 1.0, worst: 1.0 };
    }
    let k2 = au / a3;
    let (mut sum, mut worst) = (0.0, 1.0);
    for (fro, area) in list {
        let l2 = (fro / 2.0 / k2).sqrt();
        sum += l2 * area;
        if l2 > worst {
            worst = l2;
        }
    }
    Stretch { mean: sum / a3, worst }
}

/// An unwrapped mesh.
pub struct Unwrapped {
    /// x, y, z per corner.
    pub positions: Vec<f32>,
    /// Triangle corners.
    pub index: Vec<u32>,
    /// u, v per corner.
    pub uv: Vec<f32>,
    /// For every corner, the one it was copied from.
    pub remap: Vec<usize>,
    /// How many islands.
    pub islands: usize,
    /// Edges cut open by itself.
    pub cut: usize,
    /// The seams, named by the new corners.
    pub seams: Vec<Seam>,
    /// The stretch.
    pub stretch: Stretch,
}

/// Cuts a mesh at its seams, flattens the pieces and packs them; `padding` is `None` for 0.01.
pub fn unwrap_by_seams(pos: &[f32], index: Option<&[u32]>, seams: &[Seam], padding: Option<f64>) -> Result<Unwrapped, &'static str> {
    let t = topology(pos, index)?;
    let tc = t.tri.len();
    let mut set = HashSet::new();
    let mut order = Vec::new();
    for &k in seams {
        if t.at.contains_key(&k) && set.insert(k) {
            order.push(k);
        }
    }
    let (mut of, mut count) = label(&t, &set);
    let mut cut = 0;
    if count == 0 {
        return Err("The mesh has no usable triangle");
    }
    // A closed piece with no seam is opened by itself.
    let mut open = vec![false; count];
    for e in &t.edges {
        if e.faces.len() != 2 || set.contains(&e.key) {
            for &f in &e.faces {
                if let Some(island) = of[f] {
                    open[island] = true;
                }
            }
        }
    }
    let mut any = false;
    for (island, _) in open.iter().enumerate().filter(|(_, open)| !**open) {
        let mut list = Vec::new();
        let mut seen = HashSet::new();
        for (f, _) in of.iter().enumerate().filter(|(_, x)| **x == Some(island)) {
            list.extend(t.tri[f].into_iter().filter(|&v| seen.insert(v)));
        }
        let far = |from: usize| {
            let (mut best, mut bd) = (from, -1.0);
            for &v in &list {
                let d = len(sub(corner(pos, v), corner(pos, from)));
                if d > bd {
                    (bd, best) = (d, v);
                }
            }
            best
        };
        let b = far(far(list[0]));
        for k in path_on(&t, pos, b, far(b), |e| of[e.faces[0]] == Some(island)).unwrap_or_default() {
            if set.insert(k) {
                order.push(k);
                cut += 1;
                any = true;
            }
        }
    }
    if any {
        (of, count) = label(&t, &set);
    }
    // Corner slots joined across the edges that are not cut.
    let mut slot: Vec<usize> = (0..tc * 3).collect();
    let slot_of = |f: usize, v: usize| (0..3).find(|&j| t.tri[f][j] == v).map(|j| f * 3 + j);
    for e in &t.edges {
        if e.faces.len() != 2 || set.contains(&e.key) {
            continue;
        }
        for v in [e.key.0, e.key.1] {
            if let (Some(x), Some(y)) = (slot_of(e.faces[0], v), slot_of(e.faces[1], v)) {
                join(&mut slot, x, y);
            }
        }
    }
    let fan: Vec<usize> = (0..tc * 3).map(|i| find(&mut slot, i)).collect();
    let mut by_island = vec![Vec::new(); count];
    for (f, x) in of.iter().enumerate() {
        if let Some(x) = x {
            by_island[*x].push(f);
        }
    }
    let flat: Vec<HashMap<usize, [f64; 2]>> = by_island
        .iter()
        .map(|tris| {
            let points = flatten(&t, pos, tris, &fan);
            let map: HashMap<usize, [f64; 2]> = points.iter().copied().collect();
            let (mut signed, mut a3) = (0.0, 0.0);
            for &f in tris {
                let [a, b, c] = [0, 1, 2].map(|j| map[&fan[f * 3 + j]]);
                signed += area2(a, b, c);
                a3 += len(face_normal(&t, pos, f)) / 2.0;
            }
            let mirror = if signed < 0.0 { -1.0 } else { 1.0 };
            let mut au = 0.0;
            for &f in tris {
                let [a, b, c] = [0, 1, 2].map(|j| map[&fan[f * 3 + j]]);
                au += area2(a, b, c).abs() / 2.0;
            }
            let scale = if au > 0.0 { (a3 / au).sqrt() } else { 1.0 };
            let (mut mx, mut my, mut cnt) = (0.0, 0.0, 0.0);
            for (_, p) in &points {
                mx += p[0] * mirror;
                my += p[1];
                cnt += 1.0;
            }
            mx /= cnt;
            my /= cnt;
            let (mut cxx, mut cyy, mut cxy) = (0.0, 0.0, 0.0);
            for (_, p) in &points {
                let (x, y) = (p[0] * mirror - mx, p[1] - my);
                cxx += x * x;
                cyy += y * y;
                cxy += x * y;
            }
            let th = 0.5 * v8_math::atan2(2.0 * cxy, cxx - cyy);
            let (cs, sn) = (v8_math::cos(th), v8_math::sin(th));
            points
                .iter()
                .map(|&(v, p)| {
                    let (x, y) = ((p[0] * mirror - mx) * scale, (p[1] - my) * scale);
                    (v, [x * cs + y * sn, -(-x * sn + y * cs)])
                })
                .collect()
        })
        .collect();
    let mut node = HashMap::new();
    let mut flat_uv: Vec<f32> = Vec::new();
    let mut live = Vec::new();
    let mut proxy = Vec::new();
    for f in 0..tc {
        let Some(island) = of[f] else { continue };
        live.push(f);
        for j in 0..3 {
            let v = fan[f * 3 + j];
            let next = node.len() as u32;
            proxy.push(*node.entry(v).or_insert_with(|| {
                flat_uv.extend(flat[island][&v].map(|x| x as f32));
                next
            }));
        }
    }
    let packed = pack_uv(&flat_uv, Some(&proxy), padding)?;
    let mut corners = HashMap::new();
    let mut remap = Vec::new();
    let mut positions = Vec::new();
    let mut uv = Vec::new();
    let mut out_index = Vec::new();
    for &f in &live {
        for j in 0..3 {
            let c = t.idx[f * 3 + j];
            let next = remap.len() as u32;
            out_index.push(*corners.entry((c, fan[f * 3 + j])).or_insert_with(|| {
                remap.push(c);
                positions.extend_from_slice(&pos[c * 3..c * 3 + 3]);
                let n = node[&fan[f * 3 + j]] as usize;
                uv.extend_from_slice(&packed.uv[n * 2..n * 2 + 2]);
                next
            }));
        }
    }
    let welded = weld(&positions, remap.len());
    let mut new_of = HashMap::new();
    for (i, &c) in remap.iter().enumerate() {
        new_of.entry(t.w[c]).or_insert(welded[i]);
    }
    let named = order.iter().filter_map(|&(a, b)| Some(seam(*new_of.get(&a)?, *new_of.get(&b)?))).collect();
    let stretch = stretch(&positions, Some(&out_index), &uv);
    Ok(Unwrapped { positions, index: out_index, uv, remap, islands: count, cut, seams: named, stretch })
}

/// A relaxed layout.
pub struct Relaxed {
    /// u, v per corner.
    pub uv: Vec<f32>,
    /// The stretch before.
    pub before: Stretch,
    /// The stretch after.
    pub after: Stretch,
    /// Whether it got better.
    pub improved: bool,
}

/// Evens out the inside of the islands of a layout; 0 for `iterations` or `strength` is the default.
pub fn relax_uv(pos: &[f32], index: Option<&[u32]>, uv: &[f32], iterations: f64, strength: f64) -> Result<Relaxed, &'static str> {
    let t = topology(pos, index)?;
    if uv.len() != t.n * 2 {
        return Err("The picture coordinates do not fit the corners");
    }
    if uv.iter().any(|v| !v.is_finite()) {
        return Err("The layout has a damaged number");
    }
    let or = |v: f64, d: f64| if v == 0.0 || v.is_nan() { d } else { v };
    let sweeps = or(round(or(iterations, 40.0)), 40.0).clamp(1.0, SWEEPS) as usize;
    let strength = or(strength, 1.0).clamp(0.05, 1.0);
    let key = |c: usize| (t.w[c], (round(f64::from(uv[c * 2]) * 1e5) + 0.0).to_bits(), (round(f64::from(uv[c * 2 + 1]) * 1e5) + 0.0).to_bits());
    let mut nodes = HashMap::new();
    let mut current: Vec<[f64; 2]> = Vec::new();
    let tc = t.tri.len();
    let mut tn = vec![[usize::MAX; 3]; tc];
    for f in 0..tc {
        if !t.ok[f] {
            continue;
        }
        for j in 0..3 {
            let c = t.idx[f * 3 + j];
            tn[f][j] = *nodes.entry(key(c)).or_insert_with(|| {
                current.push([f64::from(uv[c * 2]), f64::from(uv[c * 2 + 1])]);
                current.len() - 1
            });
        }
    }
    let mut border = vec![false; current.len()];
    for e in &t.edges {
        let (a, b) = e.key;
        let ends = |f: usize| {
            let of = |w: usize| (0..3).rfind(|&j| t.tri[f][j] == w).map(|j| tn[f][j]);
            (of(a), of(b))
        };
        if e.faces.len() == 2 && ends(e.faces[0]) == ends(e.faces[1]) {
            continue;
        }
        for &f in &e.faces {
            for j in 0..3 {
                if t.tri[f][j] == a || t.tri[f][j] == b {
                    border[tn[f][j]] = true;
                }
            }
        }
    }
    let mut near: Vec<Vec<(usize, f64)>> = vec![Vec::new(); current.len()];
    let mut inc: Vec<Vec<usize>> = vec![Vec::new(); current.len()];
    for f in 0..tc {
        if !t.ok[f] {
            continue;
        }
        let p = t.tri[f].map(|v| corner(pos, v));
        for c in 0..3 {
            let (e1, e2) = (sub(p[(c + 1) % 3], p[c]), sub(p[(c + 2) % 3], p[c]));
            let cr = len(cross(e1, e2));
            let cot = if cr > 1e-30 { (dot(e1, e2) / cr / 2.0).max(1e-3) } else { 1e-3 };
            let (a, b) = (tn[f][(c + 1) % 3], tn[f][(c + 2) % 3]);
            near[a].push((b, cot));
            near[b].push((a, cot));
            inc[tn[f][c]].push(f);
        }
    }
    let orient = |f: usize, p: &[[f64; 2]]| area2(p[tn[f][0]], p[tn[f][1]], p[tn[f][2]]);
    let sign: Vec<i8> = (0..tc)
        .map(|f| {
            if !t.ok[f] {
                return 0;
            }
            let a = orient(f, &current);
            if a > 1e-20 {
                1
            } else if a < -1e-20 {
                -1
            } else {
                0
            }
        })
        .collect();
    let before = stretch(pos, index, uv);
    for _ in 0..sweeps {
        for i in 0..current.len() {
            if border[i] || near[i].is_empty() {
                continue;
            }
            let (mut sw, mut sx, mut sy) = (0.0, 0.0, 0.0);
            for &(j, w) in &near[i] {
                sw += w;
                sx += w * current[j][0];
                sy += w * current[j][1];
            }
            let old = current[i];
            current[i] = [old[0] + strength * (sx / sw - old[0]), old[1] + strength * (sy / sw - old[1])];
            let flips = inc[i].iter().any(|&f| {
                sign[f] != 0 && {
                    let a = orient(f, &current);
                    if sign[f] > 0 {
                        a <= 1e-20
                    } else {
                        a >= -1e-20
                    }
                }
            });
            if flips {
                current[i] = old;
            }
        }
    }
    let mut result = uv.to_vec();
    for c in 0..t.n {
        if let Some(&id) = nodes.get(&key(c)) {
            result[c * 2] = current[id][0] as f32;
            result[c * 2 + 1] = current[id][1] as f32;
        }
    }
    let after = stretch(pos, index, &result);
    let better = after.mean < before.mean - 1e-6;
    if !better {
        return Ok(Relaxed { uv: uv.to_vec(), before, after: before, improved: false });
    }
    Ok(Relaxed { uv: result, before, after, improved: true })
}
