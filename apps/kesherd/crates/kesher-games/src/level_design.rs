//! The maths of the level-design agent (port of `packages/core/src/level-design.ts`): where N copies of an object go along
//! a line, on a grid, on a circle or scattered; which objects overlap, stand outside the bounds or float; a compact text
//! map of a level. Pure (no engine, no files), engine-neutral: meters, x right, y up, z forward.
//!
//! Sizes are estimates (a mesh is 1 m times its scale unless the engine said more), and a pivot is taken to be the
//! object's middle. Every number is computed in the order the TypeScript computes it, so the results agree to the bit.

// The fdlibm constants are copied digit for digit (the results must agree to the bit), and the 3 × 3 table is indexed.
#![allow(clippy::excessive_precision, clippy::approx_constant, clippy::needless_range_loop)]

use std::cmp::Ordering;

use grep_matcher::Matcher;
use kesher_base::js;
use kesher_base::json::Value;

/// A point or size in meters: x right, y up, z forward.
pub type Vec3 = [f64; 3];

/// A rectangle on the ground plane (x, z).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    /// The corner with the smallest x and z.
    pub min: [f64; 2],
    /// The corner with the largest x and z.
    pub max: [f64; 2],
}

/// One object of a level, engine-neutral.
#[derive(Debug, Clone, PartialEq)]
pub struct LevelObject {
    /// Its id.
    pub id: String,
    /// Its name.
    pub name: String,
    /// "Cube", "StaticMeshActor", "Light"…: what the counts group by.
    pub kind: String,
    /// Where it is.
    pub pos: Vec3,
    /// Estimated size (right, up, forward), before yaw.
    pub size: Vec3,
    /// Turn about the up axis, degrees.
    pub yaw: f64,
    /// A floor, terrain or road: things stand on it, and it overlaps them on purpose.
    pub ground: bool,
    /// Draws or collides (a placed thing).
    pub solid: bool,
    /// Can be moved here.
    pub movable: bool,
    /// The parent's id, when it has one.
    pub parent: Option<String>,
}

/// How copies are laid out.
pub const PATTERNS: [&str; 4] = ["line", "grid", "circle", "scatter"];

/// One of [`PATTERNS`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pattern {
    /// Along a line.
    Line,
    /// On a grid.
    Grid,
    /// On a circle.
    Circle,
    /// Random spots.
    Scatter,
}

impl Pattern {
    /// The pattern named by one of [`PATTERNS`].
    pub fn from_name(name: &str) -> Option<Pattern> {
        match name {
            "line" => Some(Pattern::Line),
            "grid" => Some(Pattern::Grid),
            "circle" => Some(Pattern::Circle),
            "scatter" => Some(Pattern::Scatter),
            _ => None,
        }
    }
}

/// Where one copy goes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    /// The position.
    pub pos: Vec3,
    /// Degrees about the up axis.
    pub yaw: f64,
    /// A multiplier of the object's own scale (1 = unchanged).
    pub scale: f64,
}

/// Ground height at (x, z), when known.
pub type GroundFn<'a> = &'a dyn Fn(f64, f64) -> Option<f64>;

/// What [`arrange_points`] needs.
#[derive(Clone, Copy)]
pub struct ArrangeOptions<'a> {
    /// The layout.
    pub pattern: Pattern,
    /// 1 to [`MAX_COPIES`].
    pub count: f64,
    /// One copy's footprint (right, forward) in meters.
    pub size: [f64; 2],
    /// Every copy stays inside.
    pub bounds: Option<Bounds>,
    /// Middle of a grid or circle.
    pub center: Option<[f64; 2]>,
    /// A line from here…
    pub from: Option<[f64; 2]>,
    /// …to there (x, z).
    pub to: Option<[f64; 2]>,
    /// Grid columns.
    pub columns: Option<f64>,
    /// Gap between middles in meters.
    pub spacing: Option<f64>,
    /// Circle radius in meters.
    pub radius: Option<f64>,
    /// Where the first copy of a circle sits, degrees from +x toward +z.
    pub start_angle: Option<f64>,
    /// The copies' turn about the up axis.
    pub yaw: Option<f64>,
    /// Each copy's yaw varies by up to ± this many degrees.
    pub yaw_jitter: Option<f64>,
    /// Each copy moves by up to ± this many meters (not for scatter).
    pub pos_jitter: Option<f64>,
    /// Each copy's scale varies by up to ± this fraction.
    pub scale_jitter: Option<f64>,
    /// The same seed gives the same jitter and scatter.
    pub seed: Option<f64>,
    /// Places to keep clear, for scatter.
    pub avoid: &'a [Bounds],
    /// Height when the ground is not known.
    pub y: Option<f64>,
    /// Ground height at (x, z), when known.
    pub ground: Option<GroundFn<'a>>,
    /// How far above the ground an object's middle rests.
    pub lift: Option<f64>,
}

impl ArrangeOptions<'_> {
    /// Options with only a pattern, a count and a size.
    pub fn new(pattern: Pattern, count: f64, size: [f64; 2]) -> ArrangeOptions<'static> {
        ArrangeOptions {
            pattern,
            count,
            size,
            bounds: None,
            center: None,
            from: None,
            to: None,
            columns: None,
            spacing: None,
            radius: None,
            start_angle: None,
            yaw: None,
            yaw_jitter: None,
            pos_jitter: None,
            scale_jitter: None,
            seed: None,
            avoid: &[],
            y: None,
            ground: None,
            lift: None,
        }
    }
}

/// The most copies one call places.
pub const MAX_COPIES: usize = 500;

/// The result of [`arrange_points`].
#[derive(Debug, Clone, PartialEq)]
pub struct Arranged {
    /// Where the copies go.
    pub placements: Vec<Placement>,
    /// How many of the asked copies did not fit.
    pub dropped: usize,
    /// Plain sentences about what was adjusted.
    pub notes: Vec<String>,
}

/// `Math.round`.
pub(crate) fn js_round(n: f64) -> f64 {
    (n + 0.5).floor()
}

pub(crate) fn r2(n: f64) -> f64 {
    let v = js_round(n * 100.0) / 100.0;
    if v == 0.0 || v.is_nan() { 0.0 } else { v }
}

fn clamp(n: f64, lo: f64, hi: f64) -> f64 {
    let m = if n.is_nan() || n > lo { n } else { lo };
    if m.is_nan() || m < hi { m } else { hi }
}

/// A number as JavaScript's template strings write it.
pub(crate) fn jn(x: f64) -> String {
    if x.is_nan() {
        "NaN".to_string()
    } else if x.is_infinite() {
        (if x > 0.0 { "Infinity" } else { "-Infinity" }).to_string()
    } else {
        match Value::number(x) {
            Value::Num(s) => s,
            _ => unreachable!("a finite number"),
        }
    }
}

/// JavaScript truthiness of an optional number.
fn truthy(x: Option<f64>) -> bool {
    matches!(x, Some(v) if v != 0.0 && !v.is_nan())
}

/// `Math.hypot(a, b)` as V8 computes it.
fn hypot(a: f64, b: f64) -> f64 {
    let (a, b) = (a.abs(), b.abs());
    let max = a.max(b);
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut compensation) = (0.0_f64, 0.0_f64);
    for v in [a, b] {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

fn high_word(x: f64) -> u32 {
    (x.to_bits() >> 32) as u32
}

/// fdlibm's `__kernel_sin`.
fn kernel_sin(x: f64, y: f64, tail: bool) -> f64 {
    const S: [f64; 6] = [-1.66666666666666324348e-01, 8.33333333332248946124e-03, -1.98412698298579493134e-04, 2.75573137070700676789e-06, -2.50507602534068634195e-08, 1.58969099521155010221e-10];
    if (high_word(x) & 0x7fffffff) < 0x3e400000 && x as i32 == 0 {
        return x;
    }
    let z = x * x;
    let v = z * x;
    let r = S[1] + z * (S[2] + z * (S[3] + z * (S[4] + z * S[5])));
    if tail { x - ((z * (0.5 * y - v * r) - y) - v * S[0]) } else { x + v * (S[0] + z * r) }
}

/// fdlibm's `__kernel_cos`.
fn kernel_cos(x: f64, y: f64) -> f64 {
    const C: [f64; 6] = [4.16666666666666019037e-02, -1.38888888888741095749e-03, 2.48015872894767294178e-05, -2.75573143513906633035e-07, 2.08757232129817482790e-09, -1.13596475577881948265e-11];
    let ix = high_word(x) & 0x7fffffff;
    if ix < 0x3e400000 && x as i32 == 0 {
        return 1.0;
    }
    let z = x * x;
    let r = z * (C[0] + z * (C[1] + z * (C[2] + z * (C[3] + z * (C[4] + z * C[5])))));
    if ix < 0x3FD33333 {
        1.0 - (0.5 * z - (z * r - x * y))
    } else {
        let qx = if ix > 0x3fe90000 { 0.28125 } else { f64::from_bits(u64::from(ix - 0x0020_0000) << 32) };
        let hz = 0.5 * z - qx;
        (1.0 - qx) - (hz - (z * r - x * y))
    }
}

/// fdlibm's `__ieee754_rem_pio2` for |x| up to 2^19·π/2: the quarter turns and the rest as two doubles.
fn rem_pio2(x: f64) -> (i32, f64, f64) {
    const PIO2_1: f64 = 1.57079632673412561417e+00;
    const PIO2_1T: f64 = 6.07710050650619224932e-11;
    const PIO2_2: f64 = 6.07710050630396597660e-11;
    const PIO2_2T: f64 = 2.02226624879595063154e-21;
    const PIO2_3: f64 = 2.02226624871116645580e-21;
    const PIO2_3T: f64 = 8.47842766036889956997e-32;
    const INVPIO2: f64 = 6.36619772367581382433e-01;
    let hx = high_word(x);
    let ix = hx & 0x7fffffff;
    if ix <= 0x3fe921fb {
        return (0, x, 0.0);
    }
    if ix < 0x4002d97c {
        let sign = if (hx as i32) > 0 { 1.0 } else { -1.0 };
        let n = if sign > 0.0 { 1 } else { -1 };
        let mut z = x - sign * PIO2_1;
        if ix != 0x3ff921fb {
            let y0 = z - sign * PIO2_1T;
            return (n, y0, (z - y0) - sign * PIO2_1T);
        }
        z -= sign * PIO2_2;
        let y0 = z - sign * PIO2_2T;
        return (n, y0, (z - y0) - sign * PIO2_2T);
    }
    let t = x.abs();
    let n = (t * INVPIO2 + 0.5) as i32;
    let fnn = f64::from(n);
    let mut r = t - fnn * PIO2_1;
    let mut w = fnn * PIO2_1T;
    let j = ix >> 20;
    let mut y0 = r - w;
    let mut i = j as i32 - ((high_word(y0) >> 20) & 0x7ff) as i32;
    if i > 16 {
        let t = r;
        w = fnn * PIO2_2;
        r = t - w;
        w = fnn * PIO2_2T - ((t - r) - w);
        y0 = r - w;
        i = j as i32 - ((high_word(y0) >> 20) & 0x7ff) as i32;
        if i > 49 {
            let t = r;
            w = fnn * PIO2_3;
            r = t - w;
            w = fnn * PIO2_3T - ((t - r) - w);
            y0 = r - w;
        }
    }
    let y1 = (r - y0) - w;
    if (hx as i32) < 0 { (-n, -y0, -y1) } else { (n, y0, y1) }
}

/// `Math.sin` as V8 computes it (fdlibm); beyond 2^19·π/2 the system's.
fn js_sin(x: f64) -> f64 {
    let ix = high_word(x) & 0x7fffffff;
    if ix <= 0x3fe921fb {
        return kernel_sin(x, 0.0, false);
    }
    if ix > 0x413921fb {
        return x.sin();
    }
    let (n, y0, y1) = rem_pio2(x);
    match n & 3 {
        0 => kernel_sin(y0, y1, true),
        1 => kernel_cos(y0, y1),
        2 => -kernel_sin(y0, y1, true),
        _ => -kernel_cos(y0, y1),
    }
}

/// `Math.cos` as V8 computes it (fdlibm); beyond 2^19·π/2 the system's.
fn js_cos(x: f64) -> f64 {
    let ix = high_word(x) & 0x7fffffff;
    if ix <= 0x3fe921fb {
        return kernel_cos(x, 0.0);
    }
    if ix > 0x413921fb {
        return x.cos();
    }
    let (n, y0, y1) = rem_pio2(x);
    match n & 3 {
        0 => kernel_cos(y0, y1),
        1 => -kernel_sin(y0, y1, true),
        2 => -kernel_cos(y0, y1),
        _ => kernel_sin(y0, y1, true),
    }
}

/// A small seeded random generator (mulberry32): 0 ≤ value < 1, the same for the same seed.
pub fn seeded_random(seed: f64) -> impl FnMut() -> f64 {
    let mut a: u32 = if seed.is_finite() { seed.trunc().rem_euclid(4294967296.0) as u32 } else { 0 };
    move || {
        a = a.wrapping_add(0x6d2b79f5);
        let mut t = a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4294967296.0
    }
}

/// The box an object covers on the ground, turned by its yaw.
pub fn footprint(o: &LevelObject) -> Bounds {
    let a = (o.yaw * std::f64::consts::PI) / 180.0;
    let (c, s) = (js_cos(a).abs(), js_sin(a).abs());
    let hx = (o.size[0] * c + o.size[2] * s) / 2.0;
    let hz = (o.size[0] * s + o.size[2] * c) / 2.0;
    Bounds { min: [o.pos[0] - hx, o.pos[2] - hz], max: [o.pos[0] + hx, o.pos[2] + hz] }
}

fn boxes_overlap(a: &Bounds, b: &Bounds) -> bool {
    a.min[0] < b.max[0] && b.min[0] < a.max[0] && a.min[1] < b.max[1] && b.min[1] < a.max[1]
}

/// The ground height at a point from the floor-like objects: the top of the highest one whose footprint holds the point.
/// `skip` holds the ids of objects that are not part of the ground for this question.
pub fn ground_height(objects: &[LevelObject], skip: &[&str]) -> impl Fn(f64, f64) -> Option<f64> {
    let floors: Vec<(Bounds, f64)> = objects.iter().filter(|o| o.ground && !skip.contains(&o.id.as_str())).map(|o| (footprint(o), o.pos[1] + o.size[1] / 2.0)).collect();
    move |x, z| {
        let mut top: Option<f64> = None;
        for (b, t) in &floors {
            if x >= b.min[0] && x <= b.max[0] && z >= b.min[1] && z <= b.max[1] && top.is_none_or(|v| *t > v) {
                top = Some(*t);
            }
        }
        top
    }
}

/// Where N copies go. Everything is deterministic for a seed; copies that would stand outside the bounds are dropped
/// (and counted), and a grid, line or circle that is too big for the bounds is tightened first.
pub fn arrange_points(o: &ArrangeOptions) -> Arranged {
    let rounded = js_round(o.count);
    let count_f = clamp(if rounded == 0.0 || rounded.is_nan() { 1.0 } else { rounded }, 1.0, MAX_COPIES as f64);
    let count = count_f as usize;
    let mut notes: Vec<String> = Vec::new();
    let mut rnd = seeded_random(o.seed.unwrap_or(1.0));
    let [w, d] = o.size;
    let spacing_given = matches!(o.spacing, Some(s) if s > 0.0);
    let spacing = match o.spacing {
        Some(s) if s > 0.0 => s,
        _ => w.max(d).max(0.1) * 1.25,
    };
    let b = o.bounds;
    let center = o.center.unwrap_or_else(|| b.map_or([0.0, 0.0], |b| [(b.min[0] + b.max[0]) / 2.0, (b.min[1] + b.max[1]) / 2.0]));
    let inside = |x: f64, z: f64| match &b {
        None => true,
        Some(b) => x - w / 2.0 >= b.min[0] - 1e-6 && x + w / 2.0 <= b.max[0] + 1e-6 && z - d / 2.0 >= b.min[1] - 1e-6 && z + d / 2.0 <= b.max[1] + 1e-6,
    };
    let mut pts: Vec<[f64; 2]> = Vec::new();
    let last = count_f - 1.0;

    match o.pattern {
        Pattern::Line => {
            let from = o.from.unwrap_or([center[0] - (spacing * last) / 2.0, center[1]]);
            let to = o.to.unwrap_or([from[0] + spacing * last, from[1]]);
            let len = hypot(to[0] - from[0], to[1] - from[1]);
            let ux = if len > 0.0 { (to[0] - from[0]) / len } else { 1.0 };
            let uz = if len > 0.0 { (to[1] - from[1]) / len } else { 0.0 };
            if o.from.is_some() && o.to.is_some() && !spacing_given {
                // From → to with no spacing: spread evenly, ends included.
                for i in 0..count {
                    let t = if count == 1 { 0.5 } else { i as f64 / last };
                    pts.push([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
                }
            } else {
                for i in 0..count {
                    let dist = spacing * i as f64;
                    if o.to.is_some() && dist > len + 1e-6 {
                        break;
                    }
                    pts.push([from[0] + ux * dist, from[1] + uz * dist]);
                }
                if pts.len() < count && o.to.is_some() {
                    notes.push(format!("Only {} fit between the two ends at a spacing of {} m.", pts.len(), jn(r2(spacing))));
                }
            }
        }
        Pattern::Grid => {
            let wanted = o.columns.unwrap_or_else(|| count_f.sqrt().ceil());
            let cols_f = clamp(js_round(wanted), 1.0, count_f);
            let cols = cols_f as usize;
            let rows = count.div_ceil(cols);
            let (mut sx, mut sz) = (spacing, spacing);
            if let Some(b) = &b {
                // Tighten the gaps to fit the bounds, never closer than touching.
                if cols > 1 && (cols_f - 1.0) * sx + w > b.max[0] - b.min[0] {
                    sx = (w * 1.02).max((b.max[0] - b.min[0] - w) / (cols_f - 1.0));
                    notes.push(format!("The columns were tightened to {} m apart to fit the bounds.", jn(r2(sx))));
                }
                if rows > 1 && (rows as f64 - 1.0) * sz + d > b.max[1] - b.min[1] {
                    sz = (d * 1.02).max((b.max[1] - b.min[1] - d) / (rows as f64 - 1.0));
                    notes.push(format!("The rows were tightened to {} m apart to fit the bounds.", jn(r2(sz))));
                }
            }
            for i in 0..count {
                let (c, r) = (i % cols, i / cols);
                pts.push([center[0] + (c as f64 - (cols_f - 1.0) / 2.0) * sx, center[1] + (r as f64 - (rows as f64 - 1.0) / 2.0) * sz]);
            }
        }
        Pattern::Circle => {
            let mut radius = match o.radius {
                Some(r) if r > 0.0 => r,
                _ => ((spacing * count_f) / (2.0 * std::f64::consts::PI)).max(w.max(d)),
            };
            if let Some(b) = &b {
                let room = (b.max[0] - b.min[0] - w).min(b.max[1] - b.min[1] - d) / 2.0;
                if room > 0.0 && radius > room {
                    radius = room;
                    notes.push(format!("The radius was reduced to {} m to stay inside the bounds.", jn(r2(radius))));
                }
            }
            let start = (o.start_angle.unwrap_or(0.0) * std::f64::consts::PI) / 180.0;
            for i in 0..count {
                let a = start + (2.0 * std::f64::consts::PI * i as f64) / count_f;
                pts.push([center[0] + js_cos(a) * radius, center[1] + js_sin(a) * radius]);
            }
        }
        Pattern::Scatter => {
            // Random spots at least `spacing` apart, inside the bounds, clear of what is already there.
            let half = (count_f.sqrt() * spacing * 1.5) / 2.0;
            let area = match &b {
                Some(b) => Bounds { min: [b.min[0] + w / 2.0, b.min[1] + d / 2.0], max: [b.max[0] - w / 2.0, b.max[1] - d / 2.0] },
                None => Bounds { min: [center[0] - half, center[1] - half], max: [center[0] + half, center[1] + half] },
            };
            if area.max[0] >= area.min[0] && area.max[1] >= area.min[1] {
                let near = spacing * spacing;
                let mut tries = 0usize;
                while pts.len() < count && tries < count * 60 {
                    tries += 1;
                    let x = area.min[0] + rnd() * (area.max[0] - area.min[0]);
                    let z = area.min[1] + rnd() * (area.max[1] - area.min[1]);
                    if pts.iter().any(|p| (p[0] - x) * (p[0] - x) + (p[1] - z) * (p[1] - z) < near) {
                        continue;
                    }
                    let mine = Bounds { min: [x - w / 2.0, z - d / 2.0], max: [x + w / 2.0, z + d / 2.0] };
                    if o.avoid.iter().any(|a| boxes_overlap(&mine, a)) {
                        continue;
                    }
                    pts.push([x, z]);
                }
            }
            if pts.len() < count {
                notes.push(format!("Only {} of {} spots were free at a spacing of {} m.", pts.len(), count, jn(r2(spacing))));
            }
        }
    }

    let jitter = if o.pattern == Pattern::Scatter { 0.0 } else { o.pos_jitter.unwrap_or(0.0) };
    let jittered = jitter != 0.0 && !jitter.is_nan();
    let mut placements: Vec<Placement> = Vec::new();
    for [px, pz] in pts {
        let x = px + if jittered { (rnd() * 2.0 - 1.0) * jitter } else { 0.0 };
        let z = pz + if jittered { (rnd() * 2.0 - 1.0) * jitter } else { 0.0 };
        if !inside(x, z) {
            continue;
        }
        let yaw = o.yaw.unwrap_or(0.0) + if truthy(o.yaw_jitter) { (rnd() * 2.0 - 1.0) * o.yaw_jitter.unwrap_or(0.0) } else { 0.0 };
        let scale = if truthy(o.scale_jitter) { (1.0 + (rnd() * 2.0 - 1.0) * o.scale_jitter.unwrap_or(0.0)).max(0.1) } else { 1.0 };
        let ground = o.ground.and_then(|g| g(x, z));
        let height = match ground {
            Some(g) => g + o.lift.unwrap_or(0.0),
            None => o.y.unwrap_or(0.0),
        };
        placements.push(Placement { pos: [r2(x), r2(height), r2(z)], yaw: r2(yaw), scale: r2(scale) });
    }
    let dropped = count - placements.len();
    if dropped > 0 && notes.is_empty() {
        notes.push(format!("{dropped} of {count} would stand outside the bounds and were left out."));
    }
    Arranged { placements, dropped, notes }
}

/// What [`check_level`] is asked.
#[derive(Debug, Clone, Copy, Default)]
pub struct CheckOptions {
    /// Everything should stand inside; default the floors' box, and with no floors no bounds check.
    pub bounds: Option<Bounds>,
    /// How far above the ground counts as floating, meters (default 0.3).
    pub tolerance: Option<f64>,
    /// Overlaps thinner than this are touching, not overlapping (default 0.05 m).
    pub min_overlap: Option<f64>,
}

/// Two objects that overlap.
#[derive(Debug, Clone, PartialEq)]
pub struct Overlap {
    /// The first name.
    pub a: String,
    /// The second name.
    pub b: String,
    /// How deep they overlap.
    pub depth: f64,
}

/// An object outside the bounds.
#[derive(Debug, Clone, PartialEq)]
pub struct Outside {
    /// Its name.
    pub name: String,
    /// How far outside.
    pub by: f64,
}

/// An object floating above the ground.
#[derive(Debug, Clone, PartialEq)]
pub struct Floating {
    /// Its name.
    pub name: String,
    /// How far above.
    pub gap: f64,
}

/// What [`check_level`] found.
#[derive(Debug, Clone, PartialEq)]
pub struct CheckResult {
    /// The overlaps, deepest first.
    pub overlaps: Vec<Overlap>,
    /// The objects outside.
    pub outside: Vec<Outside>,
    /// The floating objects, highest first.
    pub floating: Vec<Floating>,
    /// How many solid objects were looked at.
    pub checked: usize,
    /// The box the outside check used, when there was one.
    pub bounds: Option<Bounds>,
}

fn by_f64(a: f64, b: f64) -> Ordering {
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}

/// Looks for overlapping objects, objects outside the bounds and objects floating above the ground. Floors overlap what
/// stands on them on purpose, so they are left out of the overlap check; a parent and its child never overlap.
pub fn check_level(objects: &[LevelObject], o: &CheckOptions) -> CheckResult {
    let tol = o.tolerance.unwrap_or(0.3);
    let thin = o.min_overlap.unwrap_or(0.05);
    let things: Vec<&LevelObject> = objects.iter().filter(|x| x.solid && !x.ground).collect();
    let boxes: Vec<(&LevelObject, Bounds)> = things.iter().map(|x| (*x, footprint(x))).collect();
    let mut overlaps: Vec<Overlap> = Vec::new();
    // Sweep along x: sorted by the left edge, each box meets only those that start before its right edge.
    let mut sorted = boxes.clone();
    sorted.sort_by(|p, q| by_f64(p.1.min[0], q.1.min[0]));
    for i in 0..sorted.len() {
        let (px, pb) = &sorted[i];
        for (qx, qb) in &sorted[i + 1..] {
            if qb.min[0] >= pb.max[0] - thin {
                break;
            }
            if px.parent.as_deref() == Some(qx.id.as_str()) || qx.parent.as_deref() == Some(px.id.as_str()) {
                continue;
            }
            let dx = pb.max[0].min(qb.max[0]) - pb.min[0].max(qb.min[0]);
            let dz = pb.max[1].min(qb.max[1]) - pb.min[1].max(qb.min[1]);
            let dy = (px.pos[1] + px.size[1] / 2.0).min(qx.pos[1] + qx.size[1] / 2.0) - (px.pos[1] - px.size[1] / 2.0).max(qx.pos[1] - qx.size[1] / 2.0);
            if dx > thin && dz > thin && dy > thin {
                overlaps.push(Overlap { a: px.name.clone(), b: qx.name.clone(), depth: r2(dx.min(dz).min(dy)) });
            }
        }
    }
    overlaps.sort_by(|p, q| by_f64(q.depth, p.depth));

    let mut bounds = o.bounds;
    if bounds.is_none() {
        let floors: Vec<Bounds> = objects.iter().filter(|x| x.ground).map(footprint).collect();
        if !floors.is_empty() {
            let fold = |pick: fn(&Bounds) -> f64, better: fn(f64, f64) -> f64| floors.iter().map(pick).reduce(better).unwrap_or(0.0);
            bounds = Some(Bounds {
                min: [fold(|f| f.min[0], f64::min), fold(|f| f.min[1], f64::min)],
                max: [fold(|f| f.max[0], f64::max), fold(|f| f.max[1], f64::max)],
            });
        }
    }
    let mut outside: Vec<Outside> = Vec::new();
    if let Some(bounds) = &bounds {
        for (x, bx) in &boxes {
            let by = (bounds.min[0] - bx.min[0]).max(bounds.min[1] - bx.min[1]).max(bx.max[0] - bounds.max[0]).max(bx.max[1] - bounds.max[1]);
            if by > tol {
                outside.push(Outside { name: x.name.clone(), by: r2(by) });
            }
        }
    }

    let mut floating: Vec<Floating> = Vec::new();
    for (x, _) in &boxes {
        let Some(top) = ground_height(objects, &[x.id.as_str()])(x.pos[0], x.pos[2]) else { continue };
        // A middle pivot rests at half its height above the ground, a base pivot at 0: only more than that floats.
        let gap = x.pos[1] - top - x.size[1] / 2.0;
        if gap > tol {
            floating.push(Floating { name: x.name.clone(), gap: r2(gap) });
        }
    }
    floating.sort_by(|p, q| by_f64(q.gap, p.gap));
    CheckResult { overlaps, outside, floating, checked: things.len(), bounds }
}

/// "Crate (3)", "Crate_12", "Crate.004" → "Crate": what counts group by.
pub fn base_name(name: &str) -> String {
    let pattern = js::pattern(r"[{S}_.-]*\(?[0-9]+\)?$", false);
    match pattern.find(name.as_bytes()) {
        Ok(Some(m)) if m.start() > 0 => name[..m.start()].to_string(),
        _ => name.to_string(),
    }
}

/// The biggest empty rectangle on the ground.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FreeRect {
    /// Where it is.
    pub rect: Bounds,
    /// Its width (x), rounded to 2 places.
    pub width: f64,
    /// Its depth (z), rounded to 2 places.
    pub depth: f64,
}

/// The biggest empty rectangle on the ground (the "free space"), on a coarse grid over the box. `cell` is the cell size in
/// meters (default: the area's long side over 48, at least 0.5).
pub fn largest_free_rect<'a>(objects: impl IntoIterator<Item = &'a LevelObject>, bounds: &Bounds, cell: Option<f64>) -> Option<FreeRect> {
    let w = bounds.max[0] - bounds.min[0];
    let d = bounds.max[1] - bounds.min[1];
    if !(w > 0.0 && d > 0.0) {
        return None;
    }
    let c = cell.unwrap_or_else(|| 0.5_f64.max(w.max(d) / 48.0));
    let cols = ((w / c).ceil() as usize).max(1);
    let rows = ((d / c).ceil() as usize).max(1);
    let mut taken = vec![vec![false; cols]; rows];
    let cell_of = |v: f64, hi: usize| clamp(v.floor(), 0.0, (hi - 1) as f64) as usize;
    for o in objects {
        if !o.solid || o.ground {
            continue;
        }
        let f = footprint(o);
        let c0 = cell_of((f.min[0] - bounds.min[0]) / c, cols);
        let c1 = cell_of((f.max[0] - bounds.min[0] - 1e-9) / c, cols);
        let r0 = cell_of((f.min[1] - bounds.min[1]) / c, rows);
        let r1 = cell_of((f.max[1] - bounds.min[1] - 1e-9) / c, rows);
        if f.max[0] < bounds.min[0] || f.min[0] > bounds.max[0] || f.max[1] < bounds.min[1] || f.min[1] > bounds.max[1] {
            continue;
        }
        for row in taken.iter_mut().take(r1 + 1).skip(r0) {
            for cell in row.iter_mut().take(c1 + 1).skip(c0) {
                *cell = true;
            }
        }
    }
    // Largest rectangle of free cells: histogram of free run lengths per row, a stack per row.
    let mut height = vec![0usize; cols];
    let (mut best_area, mut best_c0, mut best_r0, mut best_w, mut best_h) = (0usize, 0usize, 0usize, 0usize, 0usize);
    for (r, row) in taken.iter().enumerate() {
        for k in 0..cols {
            height[k] = if row[k] { 0 } else { height[k] + 1 };
        }
        let mut stack: Vec<usize> = Vec::new();
        for k in 0..=cols {
            let h = if k == cols { 0 } else { height[k] };
            while stack.last().is_some_and(|&top| height[top] >= h) {
                let top = height[stack.pop().unwrap_or(0)];
                let left = stack.last().map_or(0, |&s| s + 1);
                let width = k - left;
                if top * width > best_area {
                    (best_area, best_c0, best_r0, best_w, best_h) = (top * width, left, r + 1 - top, width, top);
                }
            }
            stack.push(k);
        }
    }
    if best_area == 0 {
        return None;
    }
    let rect = Bounds {
        min: [bounds.min[0] + best_c0 as f64 * c, bounds.min[1] + best_r0 as f64 * c],
        max: [bounds.max[0].min(bounds.min[0] + (best_c0 + best_w) as f64 * c), bounds.max[1].min(bounds.min[1] + (best_r0 + best_h) as f64 * c)],
    };
    Some(FreeRect { rect, width: r2(rect.max[0] - rect.min[0]), depth: r2(rect.max[1] - rect.min[1]) })
}

fn range(lo: f64, hi: f64) -> String {
    format!("{}..{}", jn(r2(lo)), jn(r2(hi)))
}

/// A stand-in for `String.prototype.localeCompare` on names: letters ignore case first (lower case first on a tie),
/// white space and punctuation come before digits, digits before letters, Latin before other scripts.
fn locale_cmp(a: &str, b: &str) -> Ordering {
    fn class(c: char) -> u8 {
        if c.is_ascii_digit() {
            1
        } else if c.is_alphabetic() {
            if c.is_ascii() { 2 } else { 3 }
        } else {
            0
        }
    }
    let key = |s: &str| s.chars().flat_map(char::to_lowercase).map(|c| (class(c), c)).collect::<Vec<_>>();
    key(a).cmp(&key(b)).then_with(|| {
        // Tertiary: lower case before upper case at the first difference.
        for (x, y) in a.chars().zip(b.chars()) {
            if x != y {
                return if x.is_lowercase() && y.is_uppercase() { Ordering::Less } else if x.is_uppercase() && y.is_lowercase() { Ordering::Greater } else { x.cmp(&y) };
            }
        }
        a.cmp(b)
    })
}

/// "Tree ×5, Crate ×2, Rock" sorted by count, the first `max` and "+N more".
fn count_by(names: &[&str], max: usize) -> String {
    let mut n: Vec<(&str, usize)> = Vec::new();
    for x in names {
        match n.iter_mut().find(|(k, _)| k == x) {
            Some(e) => e.1 += 1,
            None => n.push((x, 1)),
        }
    }
    n.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| locale_cmp(a.0, b.0)));
    let text = n.iter().take(max).map(|(k, v)| if *v > 1 { format!("{k} ×{v}") } else { (*k).to_string() }).collect::<Vec<_>>().join(", ");
    if n.len() > max { format!("{text}, +{} more", n.len() - max) } else { text }
}

/// A compact text map of a level for the model: counts, bounds, the objects by area (a 3 × 3 split) and the free space.
/// `title` is the engine and scene; `filter` an optional name filter.
pub fn describe_level(objects: &[LevelObject], title: &str, filter: Option<&str>) -> String {
    let f = filter.map(|s| js::trim(s).to_lowercase()).filter(|s| !s.is_empty());
    let shown: Vec<&LevelObject> = match &f {
        Some(f) => objects.iter().filter(|x| format!("{} {}", x.name, x.kind).to_lowercase().contains(f.as_str())).collect(),
        None => objects.iter().collect(),
    };
    let solid: Vec<&LevelObject> = shown.iter().copied().filter(|x| x.solid).collect();
    let matched = f.as_ref().map_or(String::new(), |f| format!(" match \"{f}\""));
    let head = format!(
        "{title}: {} objects{matched} ({} placed things, {} others such as lights, cameras and empties). Positions in meters: x right, y up, z forward; sizes are estimates (a mesh is 1 m times its scale).",
        shown.len(),
        solid.len(),
        shown.len() - solid.len()
    );
    if shown.is_empty() {
        return head;
    }
    let mut lines = vec![head];
    let boxes: Vec<Bounds> = solid.iter().map(|x| footprint(x)).collect();
    let types: Vec<&str> = shown.iter().map(|x| x.kind.as_str()).collect();
    if boxes.is_empty() {
        lines.push(format!("By type: {}.", count_by(&types, 12)));
        return lines.join("\n");
    }
    let fold = |pick: fn(&Bounds) -> f64, better: fn(f64, f64) -> f64| boxes.iter().map(pick).reduce(better).unwrap_or(0.0);
    let bounds = Bounds {
        min: [fold(|b| b.min[0], f64::min), fold(|b| b.min[1], f64::min)],
        max: [fold(|b| b.max[0], f64::max), fold(|b| b.max[1], f64::max)],
    };
    let lo = solid.iter().map(|x| x.pos[1] - x.size[1] / 2.0).reduce(f64::min).unwrap_or(0.0);
    let hi = solid.iter().map(|x| x.pos[1] + x.size[1] / 2.0).reduce(f64::max).unwrap_or(0.0);
    lines.push(format!(
        "Bounds: x {}, z {} ({} × {} m), height {} m.",
        range(bounds.min[0], bounds.max[0]),
        range(bounds.min[1], bounds.max[1]),
        jn(r2(bounds.max[0] - bounds.min[0])),
        jn(r2(bounds.max[1] - bounds.min[1])),
        range(lo, hi)
    ));
    lines.push(format!("By type: {}.", count_by(&types, 12)));
    let w = bounds.max[0] - bounds.min[0];
    let d = bounds.max[1] - bounds.min[1];
    let or_one = |v: f64| if v == 0.0 || v.is_nan() { 1.0 } else { v };
    let cell_of = |x: &LevelObject| {
        let col = clamp((((x.pos[0] - bounds.min[0]) / or_one(w)) * 3.0).floor(), 0.0, 2.0) as usize;
        let row = clamp((((x.pos[2] - bounds.min[1]) / or_one(d)) * 3.0).floor(), 0.0, 2.0) as usize;
        (col, row)
    };
    const NAMES: [[&str; 3]; 3] = [["SW", "S", "SE"], ["W", "center", "E"], ["NW", "N", "NE"]];
    let mut areas: Vec<String> = Vec::new();
    for row in (0..3usize).rev() {
        for col in 0..3usize {
            let inside: Vec<&LevelObject> = solid.iter().copied().filter(|x| cell_of(x) == (col, row)).collect();
            if inside.is_empty() {
                continue;
            }
            let bases: Vec<String> = inside.iter().map(|x| base_name(&x.name)).collect();
            let bases: Vec<&str> = bases.iter().map(String::as_str).collect();
            areas.push(format!(
                "  {} (x {}, z {}): {} — {}",
                NAMES[row][col],
                range(bounds.min[0] + (w * col as f64) / 3.0, bounds.min[0] + (w * (col + 1) as f64) / 3.0),
                range(bounds.min[1] + (d * row as f64) / 3.0, bounds.min[1] + (d * (row + 1) as f64) / 3.0),
                inside.len(),
                count_by(&bases, 4)
            ));
        }
    }
    lines.push("By area (north = forward, +z; a 3 × 3 split of the bounds):".to_string());
    lines.extend(areas);
    let free = largest_free_rect(shown.iter().copied(), &bounds, None);
    lines.push(match free {
        Some(free) => format!("Free space: the biggest empty rectangle is {} × {} m at x {}, z {}.", jn(free.width), jn(free.depth), range(free.rect.min[0], free.rect.max[0]), range(free.rect.min[1], free.rect.max[1])),
        None => "Free space: none inside these bounds.".to_string(),
    });
    lines.join("\n")
}
