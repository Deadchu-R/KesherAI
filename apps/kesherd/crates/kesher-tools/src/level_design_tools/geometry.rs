//! Engine-neutral placement geometry from the R215 partial port.

use grep_matcher::Matcher;
use kesher_base::{js, v8_math::{sin as js_sin, cos as js_cos}};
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
pub(super) fn js_round(n: f64) -> f64 {
    (n + 0.5).floor()
}

pub(super) fn r2(n: f64) -> f64 {
    let v = js_round(n * 100.0) / 100.0;
    if v == 0.0 || v.is_nan() { 0.0 } else { v }
}

fn clamp(n: f64, lo: f64, hi: f64) -> f64 {
    let m = if n.is_nan() || n > lo { n } else { lo };
    if m.is_nan() || m < hi { m } else { hi }
}

/// A number as JavaScript's template strings write it.
pub(super) fn jn(x: f64) -> String {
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

/// "Crate (3)", "Crate_12", "Crate.004" → "Crate": what counts group by.
pub fn base_name(name: &str) -> String {
    let pattern = js::pattern(r"[{S}_.-]*\(?[0-9]+\)?$", false);
    match pattern.find(name.as_bytes()) {
        Ok(Some(m)) if m.start() > 0 => name[..m.start()].to_string(),
        _ => name.to_string(),
    }
}

