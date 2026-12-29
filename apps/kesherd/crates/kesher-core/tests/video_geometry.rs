//! `video_geometry` answers as `video-orient.ts` and `video-crop.ts` do
//! (packages/core/src/video-geometry.identity.test.ts writes the fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::video_geometry::*;

fn num(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or_else(|| panic!("number {k}"))
}

fn orient_value(o: Option<Orient>) -> Value {
    let Some(o) = o else { return Value::Null };
    let mut m = vec![("turn".to_string(), Value::number(f64::from(o.turn)))];
    if o.flip_h {
        m.push(("flipH".to_string(), Value::Bool(true)));
    }
    if o.flip_v {
        m.push(("flipV".to_string(), Value::Bool(true)));
    }
    Value::Obj(m)
}

fn crop_value(c: Option<Crop>) -> Value {
    let Some(c) = c else { return Value::Null };
    let mut m: Vec<(String, Value)> = [("x", c.x), ("y", c.y), ("w", c.w), ("h", c.h)].into_iter().map(|(k, v)| (k.to_string(), Value::number(v))).collect();
    if c.angle != 0.0 {
        m.push(("angle".to_string(), Value::number(c.angle)));
    }
    Value::Obj(m)
}

fn pair_value((w, h): (f64, f64)) -> Value {
    Value::Obj(vec![("w".to_string(), Value::number(w)), ("h".to_string(), Value::number(h))])
}

fn segments(v: &Value) -> Vec<Segment> {
    let Some(Value::Arr(items)) = v.get("segments") else { panic!("segments") };
    items
        .iter()
        .map(|g| Segment {
            src: g.get("src").and_then(Value::as_f64).map(|n| n as i64),
            orient: g.get("orient").and_then(clean_orient),
            crop: g.get("crop").and_then(clean_crop),
        })
        .collect()
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let mut seen = std::collections::BTreeMap::<String, usize>::new();
    for (line, case) in golden::cases("video_geometry") {
        let name = case.get("fn").and_then(Value::as_str).expect("fn").to_string();
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out").write();
        let got = match name.as_str() {
            "cleanOrient" => orient_value(clean_orient(input)),
            "orientFilter" => Value::text(orient_filter(clean_orient(input).as_ref())),
            "orientedFrame" => pair_value(oriented_frame(num(input, "w"), num(input, "h"), &segments(input), num(input, "extras") as u32)),
            "cleanCrop" => crop_value(clean_crop(input)),
            "insideRect" => {
                let r = inside_rect(num(input, "angle"), num(input, "W"), num(input, "H"), num(input, "aspect"));
                Value::Obj([("x", r.x), ("y", r.y), ("w", r.w), ("h", r.h)].into_iter().map(|(k, v)| (k.to_string(), Value::number(v))).collect())
            }
            "dragCrop" => {
                let c = input.get("c").and_then(clean_crop);
                let handle = input.get("handle").and_then(Value::as_str).expect("handle");
                crop_value(drag_crop(c.as_ref(), handle, num(input, "dx"), num(input, "dy")))
            }
            "cropFilter" => Value::text(crop_filter(clean_crop(input).as_ref())),
            "croppedFrame" => match cropped_frame(num(input, "w"), num(input, "h"), &segments(input), num(input, "extras") as u32) {
                Some(p) => pair_value(p),
                None => Value::Null,
            },
            _ => panic!("unknown function {name}"),
        };
        assert_eq!(got.write(), want, "{line}");
        *seen.entry(name).or_default() += 1;
    }
    assert_eq!(seen.len(), 8, "{seen:?}");
    assert!(seen.values().all(|n| *n >= 10), "{seen:?}");
}

#[test]
fn the_limits_are_the_same_as_the_typescript() {
    assert_eq!(MIN_CROP, 0.1);
    assert_eq!(MAX_ANGLE, 45.0);
}
