//! The editor's mesh maths the tools run (plugins/model-editor/ui/subdivide.js, solidify.js, collision.js, origin.js),
//! in the same order of operations, so the numbers are the same: sums in `f64`, stored as `f32`.

use std::collections::{HashMap, HashSet};

/// `Math.hypot`, as V8 sums it (scaled, with Kahan's correction).
pub fn hypot(values: &[f64]) -> f64 {
    let mut max = 0.0f64;
    let mut nan = false;
    for v in values {
        nan |= v.is_nan();
        max = max.max(v.abs());
    }
    if max == f64::INFINITY {
        return max;
    }
    if nan {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut compensation) = (0.0f64, 0.0f64);
    for v in values {
        let n = v.abs() / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/// `Math.round` (halves go up).
pub fn round(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// A place on a grid as a key (`-0` reads as `0`, as in a template string).
fn cell(p: &[f32], q: f64) -> [u64; 3] {
    [0, 1, 2].map(|i| (round(f64::from(p[i]) * q) + 0.0).to_bits())
}

/// The id of each corner's place: the first corner there, to one part in a million of the mesh's size.
pub fn weld(pos: &[f32], n: usize) -> Vec<usize> {
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for &v in &pos[..n * 3] {
        let v = f64::from(v);
        if v < lo {
            lo = v;
        }
        if v > hi {
            hi = v;
        }
    }
    let size = hi - lo;
    let q = 1e6 / if size == 0.0 || size.is_nan() { 1.0 } else { size };
    let mut seen = HashMap::new();
    (0..n).map(|i| *seen.entry(cell(&pos[i * 3..i * 3 + 3], q)).or_insert(i)).collect()
}

fn corners(count: usize, index: Option<&[u32]>) -> Vec<usize> {
    match index {
        Some(index) => index.iter().map(|&i| i as usize).collect(),
        None => (0..count).collect(),
    }
}

fn pair(a: usize, b: usize) -> (usize, usize) {
    (a.min(b), a.max(b))
}

fn wide(p: &[f32], i: usize) -> [f64; 3] {
    [f64::from(p[i * 3]), f64::from(p[i * 3 + 1]), f64::from(p[i * 3 + 2])]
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

/// The most triangles a subdivision makes.
pub const SUBDIVIDE_TRIS: f64 = 200_000.0;

/// A mesh the subdivision made.
pub struct Rounded {
    /// x, y, z per corner.
    pub positions: Vec<f32>,
    /// Triangle corners.
    pub index: Vec<u32>,
    /// u, v per corner.
    pub uv: Option<Vec<f32>>,
}

/// One level of Loop subdivision.
fn once(mesh: &Rounded) -> Rounded {
    let pos = &mesh.positions;
    let n = pos.len() / 3;
    let idx: Vec<usize> = mesh.index.iter().map(|&i| i as usize).collect();
    let w = weld(pos, n);
    // Per welded edge: how many triangles use it and the corners opposite it.
    let mut edges: HashMap<(usize, usize), (u32, usize, usize)> = HashMap::new();
    let mut rings: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut linked = HashSet::new();
    for t in idx.as_chunks::<3>().0.iter() {
        let (a, b, c) = (w[t[0]], w[t[1]], w[t[2]]);
        for (a, b, o) in [(a, b, c), (b, c, a), (c, a, b)] {
            let e = edges.entry(pair(a, b)).or_insert((0, o, usize::MAX));
            e.0 += 1;
            if e.0 == 2 {
                e.2 = o;
            }
            if linked.insert((a, b)) {
                rings[a].push(b);
            }
            if linked.insert((b, a)) {
                rings[b].push(a);
            }
        }
    }
    let at = |p: usize, i: usize| f64::from(pos[p * 3 + i]);
    let mut moved = vec![0.0f32; n * 3];
    for p in 0..n {
        if w[p] != p {
            continue;
        }
        let ring = &rings[p];
        for i in 0..3 {
            moved[p * 3 + i] = pos[p * 3 + i];
        }
        if ring.is_empty() {
            continue;
        }
        let (mut open, mut bad) = (Vec::new(), false);
        for &q in ring {
            match edges[&pair(p, q)].0 {
                1 => open.push(q),
                0 | 2 => {}
                _ => bad = true,
            }
        }
        if bad {
            continue;
        }
        if !open.is_empty() {
            if open.len() == 2 {
                let (x, y) = (sub(wide(pos, open[0]), wide(pos, p)), sub(wide(pos, open[1]), wide(pos, p)));
                let (d, la, lb) = (dot(x, y), dot(x, x), dot(y, y));
                if la > 0.0 && lb > 0.0 && d / (la * lb).sqrt() < -0.9 {
                    for i in 0..3 {
                        moved[p * 3 + i] = (0.75 * at(p, i) + 0.125 * (at(open[0], i) + at(open[1], i))) as f32;
                    }
                }
            }
            continue;
        }
        let k = ring.len() as f64;
        let beta = if ring.len() == 3 { 3.0 / 16.0 } else { 3.0 / (8.0 * k) };
        for i in 0..3 {
            let mut s = 0.0;
            for &q in ring {
                s += at(q, i);
            }
            moved[p * 3 + i] = ((1.0 - k * beta) * at(p, i) + beta * s) as f32;
        }
    }
    let mut out_pos = Vec::new();
    let mut out_uv = Vec::new();
    for (i, &p) in w.iter().enumerate() {
        out_pos.extend_from_slice(&moved[p * 3..p * 3 + 3]);
        if let Some(uv) = &mesh.uv {
            out_uv.extend_from_slice(&uv[i * 2..i * 2 + 2]);
        }
    }
    let mut mid: HashMap<(usize, usize), u32> = HashMap::new();
    let mut odd = |i: usize, j: usize| -> u32 {
        if let Some(&hit) = mid.get(&pair(i, j)) {
            return hit;
        }
        let (a, b) = (w[i], w[j]);
        let e = edges[&pair(a, b)];
        let id = (out_pos.len() / 3) as u32;
        for c in 0..3 {
            let v = if e.0 == 2 { 0.375 * (at(a, c) + at(b, c)) + 0.125 * (at(e.1, c) + at(e.2, c)) } else { 0.5 * (at(a, c) + at(b, c)) };
            out_pos.push(v as f32);
        }
        if let Some(uv) = &mesh.uv {
            for c in 0..2 {
                out_uv.push((0.5 * (f64::from(uv[i * 2 + c]) + f64::from(uv[j * 2 + c]))) as f32);
            }
        }
        mid.insert(pair(i, j), id);
        id
    };
    let mut out = Vec::new();
    for t in idx.as_chunks::<3>().0.iter() {
        let (a, b, c) = (t[0] as u32, t[1] as u32, t[2] as u32);
        let (ab, bc, ca) = (odd(t[0], t[1]), odd(t[1], t[2]), odd(t[2], t[0]));
        out.extend_from_slice(&[a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca]);
    }
    Rounded { positions: out_pos, index: out, uv: mesh.uv.is_some().then_some(out_uv) }
}

/// Rounds a triangle mesh by Loop subdivision, `levels` (1 to 3) times; the error is the module's message.
pub fn subdivide(positions: &[f32], index: Option<&[u32]>, uv: Option<&[f32]>, levels: u32) -> Result<Rounded, &'static str> {
    if positions.len() < 9 || !positions.len().is_multiple_of(3) || !positions.iter().all(|v| v.is_finite()) {
        return Err("Not a triangle mesh");
    }
    let count = index.map_or(positions.len() / 3, <[u32]>::len);
    if !count.is_multiple_of(3) || count < 3 {
        return Err("Not a triangle mesh");
    }
    if index.is_some_and(|ix| ix.iter().any(|&i| i as usize >= positions.len() / 3)) {
        return Err("A triangle names a corner that is not there");
    }
    if uv.is_some_and(|u| u.len() != positions.len() / 3 * 2) {
        return Err("The picture coordinates do not fit the corners");
    }
    if (count / 3) as f64 * 4f64.powi(levels as i32) > SUBDIVIDE_TRIS {
        return Err("Too many triangles");
    }
    let index = corners(positions.len() / 3, index).into_iter().map(|i| i as u32).collect();
    let mut mesh = Rounded { positions: positions.to_vec(), index, uv: uv.map(<[f32]>::to_vec) };
    for _ in 0..levels {
        mesh = once(&mesh);
    }
    Ok(mesh)
}

/// Smooth vertex normals: corners at one place share one, each triangle weighing in by its area.
pub fn smooth_normals(positions: &[f32], index: &[u32]) -> Vec<f32> {
    let n = positions.len() / 3;
    let keys = weld(&positions[..n * 3], n);
    let mut sum = vec![[0.0f64; 3]; n];
    for t in index.as_chunks::<3>().0.iter() {
        let [a, b, c] = [t[0] as usize, t[1] as usize, t[2] as usize];
        let f = cross(sub(wide(positions, b), wide(positions, a)), sub(wide(positions, c), wide(positions, a)));
        for i in [a, b, c] {
            for (s, f) in sum[keys[i]].iter_mut().zip(f) {
                *s += f;
            }
        }
    }
    let mut out = vec![0.0f32; n * 3];
    for i in 0..n {
        let s = sum[keys[i]];
        let len = hypot(&s);
        if len > 0.0 {
            for c in 0..3 {
                out[i * 3 + c] = (s[c] / len) as f32;
            }
        } else {
            out[i * 3 + 1] = 1.0;
        }
    }
    out
}

/// The most triangles the thickness takes.
pub const SOLIDIFY_TRIS: usize = 300_000;

/// A mesh with a thickness.
pub struct Solid {
    /// x, y, z per corner.
    pub positions: Vec<f32>,
    /// Triangle corners.
    pub index: Vec<u32>,
    /// u, v per corner.
    pub uv: Option<Vec<f32>>,
    /// x, y, z per corner.
    pub normals: Option<Vec<f32>>,
    /// Triangles before.
    pub tris_before: usize,
    /// Triangles after.
    pub tris_after: usize,
    /// Open edges that got a wall.
    pub borders: usize,
}

/// Gives a mesh a thickness (solidify.js with `even`); the error is the module's message.
pub fn solidify(pos: &[f32], index: Option<&[u32]>, uv: Option<&[f32]>, normals: Option<&[f32]>, t: f64, outward: bool) -> Result<Solid, &'static str> {
    if pos.len() < 9 || !pos.len().is_multiple_of(3) {
        return Err("not a triangle mesh");
    }
    if !t.is_finite() || t <= 0.0 {
        return Err("the thickness must be a number above 0");
    }
    let n = pos.len() / 3;
    let idx = corners(n, index);
    if !idx.len().is_multiple_of(3) {
        return Err("not a triangle mesh");
    }
    if idx.iter().any(|&i| i >= n) {
        return Err("the index points past the corners");
    }
    let tc = idx.len() / 3;
    if tc > SOLIDIFY_TRIS {
        return Err("too many triangles");
    }
    let w = weld(pos, n);
    let mut nrm = vec![[0.0f64; 3]; n];
    let mut face = Vec::with_capacity(tc);
    for f in idx.as_chunks::<3>().0.iter() {
        let x = cross(sub(wide(pos, f[1]), wide(pos, f[0])), sub(wide(pos, f[2]), wide(pos, f[0])));
        face.push(x);
        for &k in f {
            for (s, x) in nrm[w[k]].iter_mut().zip(x) {
                *s += x;
            }
        }
    }
    for v in &mut nrm {
        let l = hypot(v);
        if l > 1e-20 {
            v.iter_mut().for_each(|x| *x /= l);
        }
    }
    let (mut agree, mut seen) = (vec![0.0f64; n], vec![0u32; n]);
    for (f, x) in idx.as_chunks::<3>().0.iter().zip(&face) {
        let l = hypot(x);
        if l < 1e-20 {
            continue;
        }
        for &k in f {
            agree[w[k]] += dot(*x, nrm[w[k]]) / l;
            seen[w[k]] += 1;
        }
    }
    let sign = if outward { 1.0 } else { -1.0 };
    let mut moved = vec![0.0f32; n * 3];
    for i in 0..n {
        let p = w[i];
        let k = if seen[p] > 0 { (agree[p] / f64::from(seen[p])).max(0.35) } else { 1.0 };
        let d = sign * t / k;
        for c in 0..3 {
            moved[i * 3 + c] = (f64::from(pos[i * 3 + c]) + nrm[p][c] * d) as f32;
        }
    }
    let mut at: HashMap<(usize, usize), usize> = HashMap::new();
    let mut edges: Vec<(u32, usize, usize, usize)> = Vec::new(); // count, ca, cb, face
    for (f, tri) in idx.as_chunks::<3>().0.iter().enumerate() {
        for j in 0..3 {
            let (ca, cb) = (tri[j], tri[(j + 1) % 3]);
            let (a, b) = (w[ca], w[cb]);
            if a == b {
                continue;
            }
            match at.get(&pair(a, b)) {
                Some(&e) => edges[e].0 += 1,
                None => {
                    at.insert(pair(a, b), edges.len());
                    edges.push((1, ca, cb, f));
                }
            }
        }
    }
    let rim: Vec<_> = edges.into_iter().filter(|e| e.0 == 1).collect();
    let out_n = n * 2 + rim.len() * 4;
    let out_t = tc * 2 + rim.len() * 2;
    let mut p = vec![0.0f32; out_n * 3];
    let mut i_out = vec![0u32; out_t * 3];
    let mut u = uv.map(|_| vec![0.0f32; out_n * 2]);
    let mut nn = normals.map(|_| vec![0.0f32; out_n * 3]);
    p[..n * 3].copy_from_slice(pos);
    p[n * 3..n * 6].copy_from_slice(&moved);
    if let (Some(u), Some(uv)) = (u.as_mut(), uv) {
        u[..n * 2].copy_from_slice(&uv[..n * 2]);
        u[n * 2..n * 4].copy_from_slice(&uv[..n * 2]);
    }
    if let (Some(nn), Some(normals)) = (nn.as_mut(), normals) {
        nn[..n * 3].copy_from_slice(&normals[..n * 3]);
        for i in 0..n * 3 {
            nn[n * 3 + i] = -normals[i];
        }
    }
    let (keep, flip) = if outward { (n, 0) } else { (0, n) };
    for (f, tri) in idx.as_chunks::<3>().0.iter().enumerate() {
        for j in 0..3 {
            i_out[f * 3 + j] = (tri[j] + keep) as u32;
        }
        let o = (tc + f) * 3;
        i_out[o] = (tri[0] + flip) as u32;
        i_out[o + 1] = (tri[2] + flip) as u32;
        i_out[o + 2] = (tri[1] + flip) as u32;
    }
    let (mut v, mut tri) = (n * 2, tc * 2);
    for &(_, a, b, f) in &rim {
        let quad: [(&[f32], usize); 4] = [(pos, a), (&moved, a), (&moved, b), (pos, b)];
        for (k, (from, c)) in quad.into_iter().enumerate() {
            p[(v + k) * 3..(v + k) * 3 + 3].copy_from_slice(&from[c * 3..c * 3 + 3]);
            if let (Some(u), Some(uv)) = (u.as_mut(), uv) {
                u[(v + k) * 2..(v + k) * 2 + 2].copy_from_slice(&uv[c * 2..c * 2 + 2]);
            }
        }
        let mut normal = cross(sub(wide(pos, b), wide(pos, a)), face[f]);
        let l = hypot(&normal);
        let l = if l == 0.0 || l.is_nan() { 1.0 } else { l };
        normal.iter_mut().for_each(|x| *x /= l);
        if let Some(nn) = nn.as_mut() {
            for k in 0..4 {
                for c in 0..3 {
                    nn[(v + k) * 3 + c] = normal[c] as f32;
                }
            }
        }
        let q = [v, v + 1, v + 2, v, v + 2, v + 3].map(|x| x as u32);
        let q = if outward { [q[0], q[2], q[1], q[3], q[5], q[4]] } else { q };
        i_out[tri * 3..tri * 3 + 6].copy_from_slice(&q);
        v += 4;
        tri += 2;
    }
    Ok(Solid { positions: p, index: i_out, uv: u, normals: nn, tris_before: tc, tris_after: out_t, borders: rim.len() })
}
