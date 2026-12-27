//! Object origin maths (plugins/model-editor/ui/origin.js).

/// The places that need nothing else.
pub const MODES: [&str; 5] = ["center", "bottom", "top", "mass", "world"];
/// The places that need a point.
pub const PICK_MODES: [&str; 3] = ["vertex", "face", "point"];

/// The box around corners; `None` for none, or a broken one.
pub fn bounds(p: &[f32]) -> Option<([f64; 3], [f64; 3])> {
    let n = p.len() / 3;
    if n == 0 {
        return None;
    }
    let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for i in 0..n {
        for a in 0..3 {
            let v = f64::from(p[i * 3 + a]);
            if !v.is_finite() {
                return None;
            }
            min[a] = min[a].min(v);
            max[a] = max[a].max(v);
        }
    }
    Some((min, max))
}

fn corner(p: &[f32], i: usize) -> [f64; 3] {
    [f64::from(p[i * 3]), f64::from(p[i * 3 + 1]), f64::from(p[i * 3 + 2])]
}

/// What a pick mode was given.
#[derive(Default)]
pub struct Pick<'a> {
    /// The parent's origin as the part sees it.
    pub world: [f64; 3],
    /// The triangles.
    pub index: Option<&'a [u32]>,
    /// The corner of mode `vertex`.
    pub vertex: Option<usize>,
    /// The triangle of mode `face`.
    pub face: Option<usize>,
    /// The place of mode `point`.
    pub point: Option<[f64; 3]>,
}

/// Where the new origin goes, in the part's own coordinates.
pub fn origin_point(p: &[f32], mode: &str, o: &Pick<'_>) -> Option<[f64; 3]> {
    let (min, max) = bounds(p)?;
    let mid = |a: usize| (min[a] + max[a]) / 2.0;
    let finite = |v: [f64; 3]| v.iter().all(|x| x.is_finite()).then_some(v);
    let index = o.index.filter(|i| !i.is_empty());
    match mode {
        "center" => Some([mid(0), mid(1), mid(2)]),
        "bottom" => Some([mid(0), min[1], mid(2)]),
        "top" => Some([mid(0), max[1], mid(2)]),
        "mass" => {
            let mut sum = [0.0; 3];
            let mut n = 0.0;
            let mut add = |i: usize| {
                for (s, v) in sum.iter_mut().zip(corner(p, i)) {
                    *s += v;
                }
                n += 1.0;
            };
            match index {
                Some(index) => {
                    let mut seen = vec![false; p.len() / 3];
                    for &i in index {
                        let i = i as usize;
                        if i * 3 + 2 < p.len() && !std::mem::replace(&mut seen[i], true) {
                            add(i);
                        }
                    }
                }
                None => (0..p.len() / 3).for_each(add),
            }
            (n > 0.0).then(|| sum.map(|s| s / n))
        }
        "vertex" => o.vertex.filter(|&i| i * 3 + 2 < p.len()).map(|i| corner(p, i)),
        "face" => {
            let t = o.face?;
            let n = index.map_or(p.len() / 3, <[u32]>::len);
            if t * 3 + 2 >= n {
                return None;
            }
            let c = [0, 1, 2].map(|k| index.map_or(t * 3 + k, |ix| ix[t * 3 + k] as usize));
            if c.iter().any(|&i| i * 3 + 2 >= p.len()) {
                return None;
            }
            let [a, b, d] = c.map(|i| corner(p, i));
            Some([0, 1, 2].map(|k| (a[k] + b[k] + d[k]) / 3.0))
        }
        "point" => o.point.and_then(finite),
        "world" => finite(o.world),
        _ => None,
    }
}

/// The corners as seen from a new origin.
pub fn recentre(p: &[f32], point: [f64; 3]) -> Vec<f32> {
    p.iter().enumerate().map(|(i, &v)| (f64::from(v) - point[i % 3]) as f32).collect()
}

/// Whether the point is already at the origin.
pub fn is_at_origin(p: &[f32], point: [f64; 3]) -> bool {
    let Some((min, max)) = bounds(p) else { return true };
    let size = (max[0] - min[0]).max(max[1] - min[1]).max(max[2] - min[2]).max(1e-9);
    point.iter().all(|v| v.abs() <= size * 1e-6)
}

/// The corner nearest to a point.
pub fn nearest_vertex(p: &[f32], point: [f64; 3]) -> Option<usize> {
    let (mut best, mut bd) = (None, f64::INFINITY);
    for i in 0..p.len() / 3 {
        let c = corner(p, i);
        let d = (c[0] - point[0]).powi(2) + (c[1] - point[1]).powi(2) + (c[2] - point[2]).powi(2);
        if d < bd {
            (bd, best) = (d, Some(i));
        }
    }
    best
}

/// The triangle whose middle is nearest to a point.
pub fn nearest_face(p: &[f32], index: &[u32], point: [f64; 3]) -> Option<usize> {
    let tris = if index.is_empty() { p.len() / 9 } else { index.len() / 3 };
    let (mut best, mut bd) = (None, f64::INFINITY);
    for t in 0..tris {
        let c = [0, 1, 2].map(|k| if index.is_empty() { t * 3 + k } else { index[t * 3 + k] as usize });
        if c.iter().any(|&i| i * 3 + 2 >= p.len()) {
            continue;
        }
        let mut d = 0.0;
        for (a, want) in point.iter().enumerate() {
            d += ((f64::from(p[c[0] * 3 + a]) + f64::from(p[c[1] * 3 + a]) + f64::from(p[c[2] * 3 + a])) / 3.0 - want).powi(2);
        }
        if d < bd {
            (bd, best) = (d, Some(t));
        }
    }
    best
}
