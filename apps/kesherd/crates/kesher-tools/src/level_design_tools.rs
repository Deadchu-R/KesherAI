//! Engine-neutral level objects and plans for the level design tools.

use kesher_base::json::Value;

/// Most move requests accepted in a single call.
pub const MAX_EDITS: usize = 300;

fn round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// Turn a quaternion about the world's up axis (1 for Unity, 2 for Unreal).
pub fn turn_quat(q: &[f64], degrees: f64, up: usize) -> Vec<f64> {
    if degrees == 0.0 || degrees.is_nan() {
        return q.to_vec();
    }
    let h = degrees * std::f64::consts::PI / 360.0;
    let mut delta = [0.0, 0.0, 0.0, h.cos()];
    delta[up] = h.sin();
    let [ax, ay, az, aw] = delta;
    let [bx, by, bz, bw] = std::array::from_fn(|i| q.get(i).copied().unwrap_or(if i == 3 { 1.0 } else { 0.0 }));
    [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]
    .map(|n| round(n * 1e6) / 1e6)
    .to_vec()
}

/// Find by exact id first, or by case-insensitive name or base name.
pub fn find_objects<'a>(objects: &'a [Value], key: &str) -> Vec<&'a Value> {
    let key = kesher_base::js::trim(key);
    if key.is_empty() {
        return Vec::new();
    }
    let by_id: Vec<_> = objects.iter().filter(|o| field(o, "id") == key).collect();
    if !by_id.is_empty() {
        return by_id;
    }
    let key = key.to_lowercase();
    objects.iter().filter(|o| {
        let name = field(o, "name");
        name.to_lowercase() == key || base_name(name).to_lowercase() == key
    }).collect()
}

fn field<'a>(value: &'a Value, name: &str) -> &'a str {
    value.get(name).and_then(Value::as_str).unwrap_or_default()
}
