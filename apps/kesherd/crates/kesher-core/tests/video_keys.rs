//! `video_keys` makes what `keyframes.ts` and `video-color.ts` make (packages/core/src/video-keys.identity.test.ts
//! writes the fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::video_keys::*;

fn num(v: &Value, name: &str) -> f64 {
    v.get(name).and_then(Value::as_f64).unwrap_or_else(|| panic!("{name}"))
}

fn keys_of(v: Option<&Value>) -> Vec<Keyframe> {
    let Some(Value::Arr(items)) = v else { return Vec::new() };
    items
        .iter()
        .map(|k| {
            let ease = match k.get("ease").and_then(Value::as_str) {
                Some("ease") => Some(Ease::Ease),
                Some("hold") => Some(Ease::Hold),
                _ => None,
            };
            Keyframe { t: num(k, "t"), v: num(k, "v"), ease }
        })
        .collect()
}

fn colour_of(v: Option<&Value>) -> Option<Colour> {
    let v = v.filter(|v| matches!(v, Value::Obj(_)))?;
    let part = |n: &str| v.get(n).and_then(Value::as_f64);
    Some(Colour { b: part("b"), c: part("c"), s: part("s") })
}

fn colour_keys_of(v: Option<&Value>) -> Option<ColourKeys> {
    let v = v.filter(|v| matches!(v, Value::Obj(_)))?;
    Some(ColourKeys { b: keys_of(v.get("b")), c: keys_of(v.get("c")), s: keys_of(v.get("s")) })
}

#[test]
fn the_keys_and_the_filter_are_those_of_the_typescript() {
    let mut seen = std::collections::BTreeMap::new();
    for (line, case) in golden::cases("video_keys") {
        let name = case.get("fn").and_then(Value::as_str).expect("fn");
        let out = case.get("out").expect("out");
        match name {
            "clean_keys" => {
                let got = clean_keys(case.get("in").expect("in"), num(&case, "min"), num(&case, "max"));
                assert_eq!(got, keys_of(Some(out)), "{line}");
            }
            "key_value_at" => {
                let got = key_value_at(&keys_of(case.get("keys")), num(&case, "t"), num(&case, "fallback"));
                assert_eq!(got, out.as_f64().expect("number"),"{line}");
            }
            "key_expr" => {
                let tv = case.get("tv").and_then(Value::as_str).expect("tv");
                let got = key_expr(&keys_of(case.get("keys")), num(&case, "fallback"), tv);
                assert_eq!(Some(got.as_str()), out.as_str(), "{line}");
            }
            "clean_colour" => assert_eq!(clean_colour(case.get("in").expect("in")), colour_of(Some(out)), "{line}"),
            "colour_filter" => {
                let got = colour_filter(colour_of(case.get("colour")).as_ref(), colour_keys_of(case.get("keys")).as_ref());
                assert_eq!(Some(got.as_str()), out.as_str(), "{line}");
            }
            other => panic!("unknown case {other}"),
        }
        *seen.entry(name.to_string()).or_insert(0) += 1;
    }
    assert_eq!(seen.len(), 5, "{seen:?}");
    assert!(seen.values().all(|n| *n > 20), "{seen:?}");
}
