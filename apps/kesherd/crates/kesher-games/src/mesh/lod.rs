//! Fewer triangles (plugins/model-editor/ui/lod.js): edge collapses in the order of their quadric error.

// The loops are the module's, index by index.
#![allow(clippy::needless_range_loop)]

use std::collections::HashMap;

use super::maths::{hypot, round, weld};

/// The most triangles taken.
pub const TRIS: usize = 300_000;
/// The fewest a mesh is brought down to.
const MIN_TRIS: f64 = 4.0;
/// The levels made when none are asked for.
pub const RATIOS: [f64; 3] = [0.5, 0.25, 0.1];

/// `base.replace(/_LOD\d+$/i, "")`.
pub fn without_lod(base: &str) -> &str {
    let lower = base.to_ascii_lowercase();
    let stem = lower.trim_end_matches(|c: char| c.is_ascii_digit());
    if stem.len() < lower.len() && stem.ends_with("_lod") {
        &base[..stem.len() - 4]
    } else {
        base
    }
}

/// The name of a level.
pub fn lod_name(base: &str, level: usize) -> String {
    format!("{}_LOD{level}", without_lod(base))
}

/// A reduced mesh.
pub struct Reduced {
    /// x, y, z per corner.
    pub positions: Vec<f32>,
    /// Triangle corners.
    pub index: Vec<u32>,
    /// u, v per corner.
    pub uv: Option<Vec<f32>>,
    /// x, y, z per corner.
    pub normals: Option<Vec<f32>>,
    /// Triangles left.
    pub tris_after: usize,
}

struct Edge {
    cost: f64,
    a: usize,
    b: usize,
    sa: u32,
    sb: u32,
    p: [f64; 4],
}

/// A binary heap that keeps lod.js's order among equal costs.
struct Heap(Vec<Edge>);

impl Heap {
    fn push(&mut self, e: Edge) {
        let a = &mut self.0;
        a.push(e);
        let mut i = a.len() - 1;
        while i > 0 {
            let p = (i - 1) >> 1;
            if a[p].cost <= a[i].cost {
                break;
            }
            a.swap(p, i);
            i = p;
        }
    }

    fn pop(&mut self) -> Option<Edge> {
        let a = &mut self.0;
        if a.is_empty() {
            return None;
        }
        let top = a.swap_remove(0);
        let mut i = 0;
        loop {
            let (l, r) = (i * 2 + 1, i * 2 + 2);
            let mut m = i;
            if l < a.len() && a[l].cost < a[m].cost {
                m = l;
            }
            if r < a.len() && a[r].cost < a[m].cost {
                m = r;
            }
            if m == i {
                break;
            }
            a.swap(m, i);
            i = m;
        }
        Some(top)
    }
}

fn add_plane(q: &mut [[f64; 10]], v: usize, [a, b, c, d]: [f64; 4], w: f64) {
    let q = &mut q[v];
    q[0] += w * a * a;
    q[1] += w * a * b;
    q[2] += w * a * c;
    q[3] += w * a * d;
    q[4] += w * b * b;
    q[5] += w * b * c;
    q[6] += w * b * d;
    q[7] += w * c * c;
    q[8] += w * c * d;
    q[9] += w * d * d;
}

fn quadric(q: &[f64; 10], [x, y, z]: [f64; 3]) -> f64 {
    q[0] * x * x + 2.0 * q[1] * x * y + 2.0 * q[2] * x * z + 2.0 * q[3] * x + q[4] * y * y + 2.0 * q[5] * y * z + 2.0 * q[6] * y + q[7] * z * z + 2.0 * q[8] * z + q[9]
}

struct Work {
    positions: Vec<[f64; 3]>,
    corners: Vec<[usize; 3]>,
    alive: Vec<bool>,
    /// The triangles of each place, in the order they came (a JavaScript `Set`).
    around: Vec<Vec<usize>>,
    q: Vec<[f64; 10]>,
    stamp: Vec<u32>,
    dead: Vec<bool>,
    uv: Option<Vec<[f64; 2]>>,
}

impl Work {
    /// The triangle's normal, with an optional replaced vertex.
    fn normal(&self, t: usize, sub: Option<(usize, [f64; 3])>) -> [f64; 3] {
        let [a, b, c] = self.corners[t].map(|v| match sub {
            Some((s, p)) if s == v => p,
            _ => self.positions[v],
        });
        let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    }

    fn edge(&self, a: usize, b: usize) -> Edge {
        let q: [f64; 10] = std::array::from_fn(|i| self.q[a][i] + self.q[b][i]);
        let (pa, pb) = (self.positions[a], self.positions[b]);
        let middle = [0, 1, 2].map(|i| (pa[i] + pb[i]) / 2.0);
        let candidates = [[pa[0], pa[1], pa[2], 0.0], [pb[0], pb[1], pb[2], 1.0], [middle[0], middle[1], middle[2], 0.5]];
        let (mut at, mut cost) = (0, f64::INFINITY);
        for (i, c) in candidates.iter().enumerate() {
            let e = quadric(&q, [c[0], c[1], c[2]]);
            if e < cost {
                (cost, at) = (e, i);
            }
        }
        Edge { cost: cost.max(0.0), a, b, sa: self.stamp[a], sb: self.stamp[b], p: candidates[at] }
    }

    /// Whether the collapse keeps the surface a surface and turns no triangle over.
    fn allowed(&self, a: usize, b: usize, p: [f64; 3]) -> bool {
        let shared = self.around[b].iter().filter(|t| self.around[a].contains(t)).count();
        let ring = |v: usize| {
            let mut out: Vec<usize> = self.around[v].iter().flat_map(|&t| self.corners[t]).filter(|&x| x != a && x != b).collect();
            out.sort_unstable();
            out.dedup();
            out
        };
        let nb = ring(b);
        if ring(a).iter().filter(|v| nb.binary_search(v).is_ok()).count() != shared {
            return false;
        }
        for (v, other) in [(a, b), (b, a)] {
            for &t in &self.around[v] {
                if self.around[other].contains(&t) {
                    continue;
                }
                let (before, after) = (self.normal(t, None), self.normal(t, Some((v, p))));
                let (lb, la) = (hypot(&before), hypot(&after));
                if la < lb * 1e-3 || la == 0.0 {
                    return false;
                }
                let product = lb * la;
                let product = if product == 0.0 || product.is_nan() { 1.0 } else { product };
                if (before[0] * after[0] + before[1] * after[1] + before[2] * after[2]) / product < 0.2 {
                    return false;
                }
            }
        }
        true
    }

    fn slot(&self, t: usize, v: usize) -> usize {
        let c = self.corners[t];
        if c[0] == v {
            0
        } else if c[1] == v {
            1
        } else {
            2
        }
    }

    /// Carries the picture coordinates along a collapse of `b` into `a`, `s` of the way from `a` to `b`.
    fn move_uv(&mut self, a: usize, b: usize, s: f64) {
        let Some(mut uv) = self.uv.take() else { return };
        let mut along = Vec::new();
        for &t in &self.around[b] {
            if self.around[a].contains(&t) {
                let x = uv[t * 3 + self.slot(t, a)];
                let y = uv[t * 3 + self.slot(t, b)];
                along.push((x, [y[0] - x[0], y[1] - x[1]], y));
            }
        }
        // `from_b` looks a corner up by the edge's `b` end, else by its `a` end.
        let mut shift = |t: usize, v: usize, from_b: bool, k: f64| {
            let i = t * 3 + self.slot(t, v);
            let at = uv[i];
            let found = along.iter().find(|(x, _, y)| {
                let from = if from_b { y } else { x };
                (from[0] - at[0]).abs() < 1e-4 && (from[1] - at[1]).abs() < 1e-4
            });
            if let Some((_, step, _)) = found {
                uv[i][0] += k * step[0];
                uv[i][1] += k * step[1];
            }
        };
        let only = |v: usize, other: usize| self.around[v].iter().copied().filter(|t| !self.around[other].contains(t)).collect::<Vec<_>>();
        if s == 0.0 {
            for t in only(b, a) {
                shift(t, b, true, -1.0);
            }
        } else {
            for t in only(a, b) {
                shift(t, a, false, s);
            }
            for t in only(b, a) {
                shift(t, b, true, s - 1.0);
            }
        }
        self.uv = Some(uv);
    }
}

/// Reduces a mesh to about `ratio` of its triangles; the error is the module's message.
pub fn decimate(pos: &[f32], index: Option<&[u32]>, uv: Option<&[f32]>, nm: Option<&[f32]>, ratio: f64) -> Result<Reduced, &'static str> {
    if !pos.len().is_multiple_of(3) || pos.is_empty() {
        return Err("The mesh has no corners.");
    }
    if pos.iter().any(|v| !v.is_finite()) {
        return Err("The mesh has a broken corner.");
    }
    if !(0.0..=1.0).contains(&ratio) {
        return Err("The ratio must be from 0 to 1.");
    }
    let n = pos.len() / 3;
    if uv.is_some_and(|u| u.len() != n * 2) || nm.is_some_and(|x| x.len() != n * 3) {
        return Err("An attribute does not fit the corners.");
    }
    let idx: Vec<usize> = index.map_or_else(|| (0..n).collect(), |i| i.iter().map(|&v| v as usize).collect());
    if !idx.len().is_multiple_of(3) {
        return Err("The triangles are not whole.");
    }
    let tc = idx.len() / 3;
    if tc > TRIS {
        return Err("Too many triangles.");
    }
    if idx.iter().any(|&i| i >= n) {
        return Err("A triangle points at a missing corner.");
    }
    let w = weld(pos, n);
    let mut vid = vec![usize::MAX; n];
    let mut positions = Vec::new();
    for i in 0..n {
        if w[i] == i {
            vid[i] = positions.len();
            positions.push([0, 1, 2].map(|k| f64::from(pos[i * 3 + k])));
        }
    }
    let count = positions.len();
    let corners: Vec<[usize; 3]> = (0..tc).map(|t| [0, 1, 2].map(|k| vid[w[idx[t * 3 + k]]])).collect();
    let mut work = Work {
        positions,
        alive: vec![true; tc],
        around: vec![Vec::new(); count],
        q: vec![[0.0; 10]; count],
        stamp: vec![0; count],
        dead: vec![false; count],
        uv: uv.map(|u| idx.iter().map(|&i| [f64::from(u[i * 2]), f64::from(u[i * 2 + 1])]).collect()),
        corners,
    };
    let mut live = 0usize;
    for t in 0..tc {
        let [a, b, c] = work.corners[t];
        if a == b || b == c || a == c {
            work.alive[t] = false;
            continue;
        }
        live += 1;
        for v in [a, b, c] {
            work.around[v].push(t);
        }
    }
    let target = MIN_TRIS.max(round(live as f64 * ratio)) as usize;
    struct Info {
        count: u32,
        seam: bool,
        ca: usize,
        cb: usize,
    }
    let key = |a: usize, b: usize| (a.min(b), a.max(b));
    let mut at: HashMap<(usize, usize), usize> = HashMap::new();
    let mut edges: Vec<((usize, usize), Info)> = Vec::new();
    for t in 0..tc {
        if !work.alive[t] {
            continue;
        }
        let normal = work.normal(t, None);
        let len = hypot(&normal);
        if len > 0.0 {
            let [a, b, c] = normal.map(|x| x / len);
            let p = work.positions[work.corners[t][0]];
            let d = -(a * p[0] + b * p[1] + c * p[2]);
            for v in work.corners[t] {
                add_plane(&mut work.q, v, [a, b, c, d], len / 2.0);
            }
        }
        for k in 0..3 {
            let (a, b) = (work.corners[t][k], work.corners[t][(k + 1) % 3]);
            let slot = *at.entry(key(a, b)).or_insert_with(|| {
                edges.push((key(a, b), Info { count: 0, seam: false, ca: usize::MAX, cb: usize::MAX }));
                edges.len() - 1
            });
            let e = &mut edges[slot].1;
            e.count += 1;
            let (lo, hi) = if a < b { (k, (k + 1) % 3) } else { ((k + 1) % 3, k) };
            let (cl, ch) = (idx[t * 3 + lo], idx[t * 3 + hi]);
            if e.ca == usize::MAX {
                (e.ca, e.cb) = (cl, ch);
            } else if !e.seam {
                let same = |x: usize, y: usize| {
                    uv.is_none_or(|u| {
                        (f64::from(u[x * 2]) - f64::from(u[y * 2])).abs() <= 1e-5 && (f64::from(u[x * 2 + 1]) - f64::from(u[y * 2 + 1])).abs() <= 1e-5
                    }) && nm.is_none_or(|m| (0..3).fold(0.0, |s, c| s + f64::from(m[x * 3 + c]) * f64::from(m[y * 3 + c])) >= 0.98)
                };
                if !same(e.ca, cl) || !same(e.cb, ch) {
                    e.seam = true;
                }
            }
        }
    }
    // Borders and seams are held by a heavy plane standing on the edge.
    for t in 0..tc {
        if !work.alive[t] {
            continue;
        }
        let normal = work.normal(t, None);
        let tl = hypot(&normal);
        if tl == 0.0 || tl.is_nan() {
            continue;
        }
        for k in 0..3 {
            let (a, b) = (work.corners[t][k], work.corners[t][(k + 1) % 3]);
            let e = &edges[at[&key(a, b)]].1;
            if !(e.count == 1 || e.seam) {
                continue;
            }
            let (pa, pb) = (work.positions[a], work.positions[b]);
            let [ex, ey, ez] = [0, 1, 2].map(|i| pb[i] - pa[i]);
            let el = hypot(&[ex, ey, ez]);
            if el == 0.0 || el.is_nan() {
                continue;
            }
            let p = [ey * normal[2] - ez * normal[1], ez * normal[0] - ex * normal[2], ex * normal[1] - ey * normal[0]];
            let pl = hypot(&p);
            if pl == 0.0 || pl.is_nan() {
                continue;
            }
            let [px, py, pz] = p.map(|x| x / pl);
            let d = -(px * pa[0] + py * pa[1] + pz * pa[2]);
            let weight = el * el * 1000.0;
            add_plane(&mut work.q, a, [px, py, pz, d], weight);
            add_plane(&mut work.q, b, [px, py, pz, d], weight);
        }
    }
    let mut heap = Heap(Vec::new());
    for &((a, b), _) in &edges {
        heap.push(work.edge(a, b));
    }
    while live > target {
        let Some(Edge { a, b, sa, sb, p, .. }) = heap.pop() else { break };
        if work.dead[a] || work.dead[b] || work.stamp[a] != sa || work.stamp[b] != sb {
            continue;
        }
        let place = [p[0], p[1], p[2]];
        if !work.allowed(a, b, place) {
            continue;
        }
        work.move_uv(a, b, p[3]);
        for t in std::mem::take(&mut work.around[b]) {
            if work.around[a].contains(&t) {
                work.alive[t] = false;
                live -= 1;
                for v in work.corners[t] {
                    work.around[v].retain(|&x| x != t);
                }
                continue;
            }
            for v in &mut work.corners[t] {
                if *v == b {
                    *v = a;
                }
            }
            work.around[a].push(t);
        }
        work.dead[b] = true;
        work.positions[a] = place;
        for i in 0..10 {
            work.q[a][i] += work.q[b][i];
        }
        work.stamp[a] += 1;
        let mut ring = Vec::new();
        for &t in &work.around[a] {
            for v in work.corners[t] {
                if v != a && !ring.contains(&v) {
                    ring.push(v);
                }
            }
        }
        for v in ring {
            heap.push(work.edge(a, v));
        }
    }
    let mut seen: HashMap<(usize, [u64; 5]), u32> = HashMap::new();
    let (mut out_pos, mut out_uv, mut out_nm, mut out_index) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for t in 0..tc {
        if !work.alive[t] {
            continue;
        }
        for k in 0..3 {
            let (c, v) = (idx[t * 3 + k], work.corners[t][k]);
            let mut key = [0u64; 5];
            if let Some(u) = &work.uv {
                for i in 0..2 {
                    key[i] = (round(u[t * 3 + k][i] * 1e5) + 0.0).to_bits();
                }
            }
            if let Some(m) = nm {
                for i in 0..3 {
                    key[2 + i] = (round(f64::from(m[c * 3 + i]) * 500.0) + 0.0).to_bits();
                }
            }
            let next = (out_pos.len() / 3) as u32;
            let at = *seen.entry((v, key)).or_insert_with(|| {
                out_pos.extend(work.positions[v].map(|x| x as f32));
                if let Some(u) = &work.uv {
                    out_uv.extend(u[t * 3 + k].map(|x| x as f32));
                }
                if let Some(m) = nm {
                    out_nm.extend_from_slice(&m[c * 3..c * 3 + 3]);
                }
                next
            });
            out_index.push(at);
        }
    }
    let tris_after = out_index.len() / 3;
    Ok(Reduced { positions: out_pos, index: out_index, uv: uv.map(|_| out_uv), normals: nm.map(|_| out_nm), tris_after })
}
