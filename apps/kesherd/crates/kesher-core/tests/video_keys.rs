//! video_keys.rs against the TypeScript (packages/core/src/video-keys.identity.test.ts writes the cases): the same
//! keys, values, expressions and filters, byte for byte.

mod golden;

use kesher_core::json::Value;
use kesher_core::video_keys::*;

fn key(v: &Value) -> Key {
    let ease = match v.get("ease").and_then(Value::as_str) {
        Some("ease") => Ease::Ease,
        Some("hold") => Ease::Hold,
        _ => Ease::Linear,
    };
    Key { t: v.get("t").and_then(Value::as_f64).unwrap(), v: v.get("v").and_then(Value::as_f64).unwrap(), ease }
}

fn keys(v: Option<&Value>) -> Vec<Key> {
    match v {
        Some(Value::Arr(list)) => list.iter().map(key).collect(),
        _ => vec![],
    }
}

fn key_value(k: &Key) -> Value {
    let mut members = vec![("t".to_string(), Value::number(k.t)), ("v".to_string(), Value::number(k.v))];
    match k.ease {
        Ease::Ease => members.push(("ease".into(), Value::text("ease"))),
        Ease::Hold => members.push(("ease".into(), Value::text("hold"))),
        Ease::Linear => {}
    }
    Value::Obj(members)
}

fn colour_value(c: Option<Colour>) -> Value {
    let Some(c) = c else { return Value::Null };
    let members = [("b", c.b), ("c", c.c), ("s", c.s)];
    Value::Obj(members.into_iter().filter_map(|(n, v)| v.map(|v| (n.to_string(), Value::number(v)))).collect())
}

fn colour(v: Option<&Value>) -> Option<Colour> {
    let v = v.filter(|v| matches!(v, Value::Obj(_)))?;
    let n = |name: &str| v.get(name).and_then(Value::as_f64);
    Some(Colour { b: n("b"), c: n("c"), s: n("s") })
}

#[test]
fn same_as_typescript() {
    let mut seen = 0;
    for (_, case) in golden::cases("video_keys") {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let num = |n: &str, def: f64| input.get(n).and_then(Value::as_f64).unwrap_or(def);
        let got = match name {
            "cleanKeys" => {
                let given = input.get("given").unwrap();
                Value::Arr(clean_keys(given, num("min", 0.0), num("max", 1.0)).iter().map(key_value).collect())
            }
            "keyValueAt" => Value::number(key_value_at(&keys(input.get("keys")), num("t", 0.0), num("fallback", 1.0))),
            "keyExpr" => Value::text(key_expr(&keys(input.get("keys")), num("fallback", 1.0), input.get("tv").and_then(Value::as_str).unwrap())),
            "cleanColour" => colour_value(clean_colour(input.get("given").unwrap())),
            "colourFilter" => {
                let curves = input.get("keys").map(|k| ColourKeys { b: keys(k.get("b")), c: keys(k.get("c")), s: keys(k.get("s")) });
                Value::text(colour_filter(colour(input.get("colour")).as_ref(), curves.as_ref()))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{name}: {}", input.write());
        seen += 1;
    }
    assert!(seen > 500);
}

#[test]
fn a_curve_follows_its_keys() {
    let k = |t, v, ease| Key { t, v, ease };
    let curve = [k(1.0, 0.0, Ease::Linear), k(3.0, 1.0, Ease::Linear), k(5.0, 0.0, Ease::Hold), k(6.0, 1.0, Ease::Ease), k(8.0, 0.0, Ease::Linear)];
    let at = |t| key_value_at(&curve, t, 1.0);
    assert_eq!((at(0.0), at(2.0), at(4.0), at(5.5), at(7.0), at(99.0)), (0.0, 0.5, 0.5, 0.0, 0.5, 0.0));
    assert_eq!(key_value_at(&[], 1.0, 0.7), 0.7);
    assert_eq!(key_expr(&[], 1.0, "T"), "1");
    assert_eq!(key_expr(&[k(0.0, 0.0, Ease::Linear), k(4.0, 1.0, Ease::Linear)], 1.0, "t"), "if(lt(t,0),0,if(lt(t,4),0+(1)*((t-0)/4),1))");
    assert_eq!(colour_filter(None, None), "");
    assert_eq!(colour_filter(Some(&Colour { b: Some(0.2), c: None, s: None }), None), ",eq=brightness=0.20:contrast=1.00:saturation=1.00");
}
