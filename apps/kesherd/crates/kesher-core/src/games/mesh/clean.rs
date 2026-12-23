//! Mesh clean-up (plugins/model-editor/ui/mesh-clean.js): merge corners, one winding, fill holes, remove loose pieces.

// The loops are the module's, index by index.
#![allow(clippy::needless_range_loop)]

use std::collections::{HashMap, HashSet};

use super::maths::{hypot, round, weld};

/// The operations offered.
pub const OPS: [&str; 5] = ["clean", "recalc", "flip", "fill", "loose"];
const MAX_TRIS: usize = 1_000_000;

/// A mesh as the clean-up takes and gives it.
#[derive(Clone)]
pub struct Mesh {
    /// x, y, z per corner.
    pub positions: Vec<f32>,
    /// Triangle corners.
    pub index: Vec<u32>,
    /// u, v per corner.
    pub uv: Option<Vec<f32>>,
    /// x, y, z per corner.
    pub normals: Option<Vec<f32>>,
}

/// Checks a mesh; the error is the module's message.
pub fn check(positions: &[f32], index: &[u32], uv: Option<&[f32]>, normals: Option<&[f32]>) -> Result<(), &'static str> {
    if !positions.len().is_multiple_of(3) || positions.is_empty() {
        return Err("The mesh has no corners.");
    }
    if positions.iter().any(|v| !v.is_finite()) {
        return Err("The mesh has a broken corner.");
    }
    let n = positions.len() / 3;
    if uv.is_some_and(|u| u.len() != n * 2) {
        return Err("The uv does not fit the corners.");
    }
    if normals.is_some_and(|x| x.len() != n * 3) {
        return Err("The normals do not fit the corners.");
    }
    if !index.len().is_multiple_of(3) {
        return Err("The triangles are not whole.");
    }
    if index.len() / 3 > MAX_TRIS {
        return Err("Too many triangles.");
    }
    if index.iter().any(|&i| i as usize >= n) {
        return Err("A triangle points at a missing corner.");
    }
    Ok(())
}

/// The mesh's longest side.
pub fn mesh_size(positions: &[f32]) -> f64 {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for (i, &v) in positions.iter().enumerate() {
        let (a, v) = (i % 3, f64::from(v));
        if v < lo[a] {
            lo[a] = v;
        }
        if v > hi[a] {
            hi[a] = v;
        }
    }
    (hi[0] - lo[0]).max(hi[1] - lo[1]).max(hi[2] - lo[2]).max(0.0)
}

fn place(p: &[f32], i: usize) -> [f64; 3] {
    [0, 1, 2].map(|k| p.get(i * 3 + k).map_or(f64::NAN, |&v| f64::from(v)))
}

/// The cross product of a triangle's first two sides.
fn face(p: &[f32], a: usize, b: usize, c: usize) -> [f64; 3] {
    let (a, b, c) = (place(p, a), place(p, b), place(p, c));
    let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
}

/// For every corner the one it becomes, and how many stay.
fn merge_map(m: &Mesh, distance: f64) -> (Vec<usize>, usize) {
    let pos = &m.positions;
    let n = pos.len() / 3;
    let alike = |i: usize, j: usize| {
        m.uv.as_ref().is_none_or(|u| (0..2).all(|c| (f64::from(u[j * 2 + c]) - f64::from(u[i * 2 + c])).abs() <= 1e-4))
            && m.normals.as_ref().is_none_or(|x| (0..3).fold(0.0, |s, c| s + f64::from(x[i * 3 + c]) * f64::from(x[j * 3 + c])) > 0.999)
    };
    let mut map = vec![0; n];
    let mut kept = 0;
    if distance <= 0.0 || distance.is_nan() {
        let w = weld(pos, n);
        let mut seen: HashMap<usize, Vec<usize>> = HashMap::new();
        for i in 0..n {
            let list = seen.entry(w[i]).or_default();
            match list.iter().copied().find(|&j| alike(i, j)) {
                Some(f) => map[i] = f,
                None => {
                    list.push(i);
                    map[i] = i;
                    kept += 1;
                }
            }
        }
        return (map, kept);
    }
    let mut grid: HashMap<[i64; 3], Vec<usize>> = HashMap::new();
    let d2 = distance * distance;
    for i in 0..n {
        let p = place(pos, i);
        let c = p.map(|v| (v / distance).floor() as i64);
        let near = (-1..=1).flat_map(|x| (-1..=1).flat_map(move |y| (-1..=1).map(move |z| [c[0].saturating_add(x), c[1].saturating_add(y), c[2].saturating_add(z)])));
        let hit = near.filter_map(|key| grid.get(&key)).flatten().copied().find(|&j| {
            let q = place(pos, j);
            let e = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
            e[0] * e[0] + e[1] * e[1] + e[2] * e[2] <= d2 && alike(i, j)
        });
        match hit {
            Some(j) => map[i] = j,
            None => {
                map[i] = i;
                kept += 1;
                grid.entry(c).or_default().push(i);
            }
        }
    }
    (map, kept)
}

/// The corners in `tris`, numbered as `keep` says; `count` are kept.
fn compact(m: &Mesh, tris: &[usize], keep: &[usize], count: usize) -> Mesh {
    let mut out = Mesh {
        positions: vec![0.0; count * 3],
        index: tris.iter().map(|&i| keep[i] as u32).collect(),
        uv: m.uv.as_ref().map(|_| vec![0.0; count * 2]),
        normals: m.normals.as_ref().map(|_| vec![0.0; count * 3]),
    };
    for (i, &k) in keep.iter().enumerate() {
        if k == usize::MAX {
            continue;
        }
        out.positions[k * 3..k * 3 + 3].copy_from_slice(&m.positions[i * 3..i * 3 + 3]);
        if let (Some(to), Some(from)) = (&mut out.uv, &m.uv) {
            to[k * 2..k * 2 + 2].copy_from_slice(&from[i * 2..i * 2 + 2]);
        }
        if let (Some(to), Some(from)) = (&mut out.normals, &m.normals) {
            to[k * 3..k * 3 + 3].copy_from_slice(&from[i * 3..i * 3 + 3]);
        }
    }
    out
}

fn checked(m: &Mesh) -> Result<(), &'static str> {
    check(&m.positions, &m.index, m.uv.as_deref(), m.normals.as_deref())
}

/// A cleaned mesh with its counts.
pub struct Cleaned {
    /// The mesh.
    pub mesh: Mesh,
    /// Corners merged.
    pub merged: usize,
    /// Flat triangles dropped.
    pub degenerate: usize,
}

/// Merges corners at one place and drops flat triangles and unused corners.
pub fn clean_mesh(m: &Mesh, distance: f64) -> Result<Cleaned, &'static str> {
    checked(m)?;
    let n = m.positions.len() / 3;
    let (map, kept) = merge_map(m, distance);
    let size = mesh_size(&m.positions).powi(2);
    let eps = 1e-12 * if size == 0.0 || size.is_nan() { 1.0 } else { size };
    let mut tris = Vec::new();
    let mut degenerate = 0;
    for t in m.index.as_chunks::<3>().0.iter() {
        let [a, b, c] = [0, 1, 2].map(|k| map[t[k] as usize]);
        if a == b || b == c || a == c || hypot(&face(&m.positions, a, b, c)) < eps {
            degenerate += 1;
            continue;
        }
        tris.extend([a, b, c]);
    }
    let mut keep = vec![usize::MAX; n];
    let mut count = 0;
    for &i in &tris {
        if keep[i] == usize::MAX {
            keep[i] = count;
            count += 1;
        }
    }
    Ok(Cleaned { mesh: compact(m, &tris, &keep, count), merged: n - kept, degenerate })
}

/// Every front side the other way round.
pub fn flip_winding(index: &[u32]) -> Vec<u32> {
    let mut out = index.to_vec();
    for t in out.as_chunks_mut::<3>().0.iter_mut() {
        t.swap(1, 2);
    }
    out
}

/// Makes the front sides agree and face outwards; also how many were turned.
pub fn recalc_normals(m: &Mesh) -> Result<(Vec<u32>, usize), &'static str> {
    checked(m)?;
    let (pos, idx) = (&m.positions, &m.index);
    let (n, tc) = (pos.len() / 3, idx.len() / 3);
    let w = weld(pos, n);
    let mut edges: HashMap<(usize, usize), Vec<(usize, bool)>> = HashMap::new();
    let mut dirs = Vec::with_capacity(tc);
    for (t, tri) in idx.as_chunks::<3>().0.iter().enumerate() {
        dirs.push([0, 1, 2].map(|k| {
            let (a, b) = (w[tri[k] as usize], w[tri[(k + 1) % 3] as usize]);
            let (key, forward) = ((a.min(b), a.max(b)), a < b);
            edges.entry(key).or_default().push((t, forward));
            (key, forward)
        }));
    }
    let mut flip: Vec<Option<bool>> = vec![None; tc];
    for s in 0..tc {
        if flip[s].is_some() {
            continue;
        }
        flip[s] = Some(false);
        let mut queue = vec![s];
        let mut closed = true;
        let mut q = 0;
        while q < queue.len() {
            let t = queue[q];
            q += 1;
            for (key, forward) in dirs[t] {
                let l = &edges[&key];
                if l.len() != 2 {
                    closed = false;
                    continue;
                }
                let (u, theirs) = if l[0].0 == t { l[1] } else { l[0] };
                let mine = forward != (flip[t] == Some(true));
                if flip[u].is_none() {
                    flip[u] = Some(mine == theirs);
                    queue.push(u);
                }
            }
        }
        if closed {
            let mut volume = 0.0;
            for &t in &queue {
                let [a, mut b, mut c] = [0, 1, 2].map(|k| idx[t * 3 + k] as usize);
                if flip[t] == Some(true) {
                    std::mem::swap(&mut b, &mut c);
                }
                let (a, b, c) = (place(pos, a), place(pos, b), place(pos, c));
                volume += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
            }
            if volume < 0.0 {
                for &t in &queue {
                    flip[t] = flip[t].map(|f| !f);
                }
            }
        }
    }
    let mut out = idx.clone();
    let mut flipped = 0;
    for (t, tri) in out.as_chunks_mut::<3>().0.iter_mut().enumerate() {
        if flip[t] == Some(true) {
            flipped += 1;
            tri.swap(1, 2);
        }
    }
    Ok((out, flipped))
}

/// Turns the normals that point against their faces.
pub fn orient_normals(normals: &[f32], positions: &[f32], index: &[u32]) -> Vec<f32> {
    let mut sum = vec![0.0f32; positions.len()];
    for t in index.as_chunks::<3>().0.iter() {
        let [a, b, c] = [0, 1, 2].map(|k| t[k] as usize);
        let f = face(positions, a, b, c);
        for i in [a, b, c] {
            for k in 0..3 {
                if let Some(s) = sum.get_mut(i * 3 + k) {
                    *s = (f64::from(*s) + f[k]) as f32;
                }
            }
        }
    }
    let mut out = normals.to_vec();
    for (n, s) in out.as_chunks_mut::<3>().0.iter_mut().zip(sum.as_chunks::<3>().0.iter()) {
        if (0..3).fold(0.0, |d, k| d + f64::from(n[k]) * f64::from(s[k])) < 0.0 {
            n.iter_mut().for_each(|v| *v = -*v);
        }
    }
    out
}

/// A mesh with its holes capped.
pub struct Filled {
    /// The mesh.
    pub mesh: Mesh,
    /// Holes closed.
    pub filled: usize,
    /// Triangles added.
    pub added: usize,
    /// Borders left open.
    pub left: usize,
}

/// Closes open borders of at most `max_edges` edges (0: 64) by ear clipping.
pub fn fill_holes(m: &Mesh, max_edges: f64) -> Result<Filled, &'static str> {
    checked(m)?;
    let (pos, idx) = (&m.positions, &m.index);
    let n = pos.len() / 3;
    let w = weld(pos, n);
    let asked = round(max_edges);
    let max = (if asked == 0.0 || asked.is_nan() { 64.0 } else { asked }).clamp(3.0, 1000.0) as usize;
    let key = |a: usize, b: usize| (a.min(b), a.max(b));
    let sides = || idx.as_chunks::<3>().0.iter().flat_map(|t| (0..3).map(move |j| (t[j] as usize, t[(j + 1) % 3] as usize)));
    let mut count: HashMap<(usize, usize), u32> = HashMap::new();
    for (ca, cb) in sides() {
        if w[ca] != w[cb] {
            *count.entry(key(w[ca], w[cb])).or_insert(0) += 1;
        }
    }
    let mut next: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut starts = Vec::new();
    let mut corner = HashMap::new();
    for (ca, cb) in sides() {
        let (a, b) = (w[ca], w[cb]);
        if a == b || count[&key(a, b)] != 1 {
            continue;
        }
        next.entry(a).or_insert_with(|| {
            starts.push(a);
            Vec::new()
        }).push(b);
        corner.entry(a).or_insert(ca);
    }
    let mut used = HashSet::new();
    let mut loops = Vec::new();
    let mut left = 0;
    for &start in &starts {
        for &first in &next[&start] {
            if used.contains(&(start, first)) {
                continue;
            }
            let mut ring = vec![start];
            let mut inside: HashSet<usize> = HashSet::from([start]);
            let mut current = first;
            let mut ok = true;
            used.insert((start, first));
            while current != start {
                ring.push(current);
                inside.insert(current);
                let out = match next.get(&current).map(Vec::as_slice) {
                    Some(&[one]) if ring.len() <= count.len() => one,
                    _ => {
                        ok = false;
                        break;
                    }
                };
                used.insert((current, out));
                current = out;
                if current != start && inside.contains(&current) {
                    ok = false;
                    break;
                }
            }
            if ok && ring.len() >= 3 && ring.len() <= max {
                loops.push(ring);
            } else {
                left += 1;
            }
        }
    }
    let (mut out_pos, mut out_uv, mut out_nm) = (Vec::new(), Vec::new(), Vec::new());
    let mut tris = idx.clone();
    let (mut next_corner, mut added) = (n, 0);
    for ring in &loops {
        let poly: Vec<usize> = ring.iter().rev().copied().collect();
        let p: Vec<[f64; 3]> = poly.iter().map(|v| place(pos, corner[v])).collect();
        let mut normal = [0.0f64; 3];
        for i in 0..p.len() {
            let (a, b) = (p[i], p[(i + 1) % p.len()]);
            normal[0] += (a[1] - b[1]) * (a[2] + b[2]);
            normal[1] += (a[2] - b[2]) * (a[0] + b[0]);
            normal[2] += (a[0] - b[0]) * (a[1] + b[1]);
        }
        let length = hypot(&normal);
        if length <= 1e-20 || length.is_nan() {
            left += 1;
            continue;
        }
        let unit = normal.map(|x| x / length);
        let ax = if unit[0].abs() > unit[1].abs() && unit[0].abs() > unit[2].abs() {
            0
        } else if unit[1].abs() > unit[2].abs() {
            1
        } else {
            2
        };
        let (iu, iv) = [(1, 2), (2, 0), (0, 1)][ax];
        let turn = if unit[ax] < 0.0 { -1.0 } else { 1.0 };
        let q: Vec<[f64; 2]> = p.iter().map(|x| [x[iu] * turn, x[iv]]).collect();
        let cross = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        let mut rest: Vec<usize> = (0..p.len()).collect();
        let mut cap = Vec::new();
        let mut guard = 0;
        while rest.len() > 3 && guard < 4 * p.len() {
            guard += 1;
            let len = rest.len();
            let ear = (0..len).find(|&r| {
                let (i0, i1, i2) = (rest[(r + len - 1) % len], rest[r], rest[(r + 1) % len]);
                cross(q[i0], q[i1], q[i2]) > 1e-12
                    && !rest.iter().any(|&k| k != i0 && k != i1 && k != i2 && cross(q[i0], q[i1], q[k]) >= 0.0 && cross(q[i1], q[i2], q[k]) >= 0.0 && cross(q[i2], q[i0], q[k]) >= 0.0)
            });
            let Some(r) = ear else { break };
            cap.push([rest[(r + len - 1) % len], rest[r], rest[(r + 1) % len]]);
            rest.remove(r);
        }
        if rest.len() > 3 {
            for k in 1..rest.len() - 1 {
                cap.push([rest[0], rest[k], rest[k + 1]]);
            }
        } else if rest.len() == 3 {
            cap.push([rest[0], rest[1], rest[2]]);
        }
        let base = next_corner;
        next_corner += poly.len();
        for (i, v) in poly.iter().enumerate() {
            out_pos.extend(p[i].map(|x| x as f32));
            let c = corner[v];
            if let Some(uv) = &m.uv {
                out_uv.extend_from_slice(&uv[c * 2..c * 2 + 2]);
            }
            if m.normals.is_some() {
                out_nm.extend(unit.map(|x| x as f32));
            }
        }
        for t in cap {
            tris.extend(t.map(|x| (base + x) as u32));
            added += 1;
        }
    }
    let mesh = Mesh {
        positions: [pos.as_slice(), &out_pos].concat(),
        index: tris,
        uv: m.uv.as_ref().map(|uv| [uv.as_slice(), &out_uv].concat()),
        normals: m.normals.as_ref().map(|x| [x.as_slice(), &out_nm].concat()),
    };
    Ok(Filled { mesh, filled: loops.len(), added, left })
}

fn find(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

/// Removes pieces with fewer triangles than `min_share` of the biggest (`None`: 0.1); also how many went.
pub fn remove_loose(m: &Mesh, min_share: Option<f64>) -> Result<(Mesh, usize), &'static str> {
    checked(m)?;
    let n = m.positions.len() / 3;
    let w = weld(&m.positions, n);
    let mut parent: Vec<usize> = (0..n).collect();
    for t in m.index.as_chunks::<3>().0.iter() {
        for (a, b) in [(t[0], t[1]), (t[1], t[2])] {
            let (a, b) = (find(&mut parent, w[a as usize]), find(&mut parent, w[b as usize]));
            if a != b {
                parent[a.max(b)] = a.min(b);
            }
        }
    }
    let roots: Vec<usize> = m.index.as_chunks::<3>().0.iter().map(|t| find(&mut parent, w[t[0] as usize])).collect();
    let mut size: HashMap<usize, usize> = HashMap::new();
    for &r in &roots {
        *size.entry(r).or_insert(0) += 1;
    }
    let biggest = size.values().copied().max().unwrap_or(0);
    let share = min_share.filter(|s| s.is_finite()).unwrap_or(0.1).clamp(0.0, 1.0);
    let limit = (biggest as f64 * share).ceil();
    let drop: HashSet<usize> = size.iter().filter(|(_, &c)| (c as f64) < limit && c < biggest).map(|(&r, _)| r).collect();
    if drop.is_empty() {
        return Ok((m.clone(), 0));
    }
    let tris: Vec<usize> = m.index.as_chunks::<3>().0.iter().zip(&roots).filter(|(_, r)| !drop.contains(r)).flat_map(|(t, _)| t.iter().map(|&i| i as usize)).collect();
    let mut keep = vec![usize::MAX; n];
    let mut count = 0;
    for &i in &tris {
        if keep[i] == usize::MAX {
            keep[i] = count;
            count += 1;
        }
    }
    Ok((compact(m, &tris, &keep, count), drop.len()))
}
