//! video_timing.rs against the TypeScript (packages/core/src/video-timing.identity.test.ts writes the cases): the same
//! ducking, ramps and text keys, byte for byte.

mod golden;

use kesher_core::json::Value;
use kesher_core::video_timing::*;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn range(r: Range, with_def: bool) -> Value {
    let mut members = vec![("min", Value::number(r.min)), ("max", Value::number(r.max))];
    if with_def {
        members.push(("def", Value::number(r.def)));
    }
    object(members)
}

fn duck_value(d: Duck) -> Value {
    object(vec![("depth", Value::number(d.depth)), ("threshold", Value::number(d.threshold))])
}

fn piece(p: &RampPiece) -> Value {
    object(vec![("from", Value::number(p.from)), ("to", Value::number(p.to)), ("speed", Value::number(p.speed))])
}

fn text_value(k: &TextKeys) -> Value {
    let curves = TEXT_KEY_RANGES.iter().zip(k.curves());
    Value::Obj(curves.filter(|(_, c)| !c.is_empty()).map(|((n, ..), c)| ((*n).to_string(), keys_value(c))).collect())
}

fn text_keys(v: Option<&Value>) -> TextKeys {
    let curve = |n: &str| keys_from_value(v.and_then(|v| v.get(n)));
    TextKeys { o: curve("o"), s: curve("s"), x: curve("x"), y: curve("y") }
}

fn constants() -> Value {
    let presets = RAMP_PRESETS.iter().map(|p| object(vec![("id", Value::text(p.id)), ("he", Value::text(p.he)), ("en", Value::text(p.en)), ("keys", keys_value(p.keys))])).collect();
    let texts = Value::Obj(TEXT_KEY_RANGES.iter().map(|(n, a, b, c)| ((*n).to_string(), Value::Arr(vec![Value::number(*a), Value::number(*b), Value::number(*c)]))).collect());
    object(vec![
        ("DUCK_RANGE", object(vec![("depth", range(DUCK_DEPTH, true)), ("threshold", range(DUCK_THRESHOLD, true))])),
        ("DUCK_TIMING", object(vec![("attack", range(DUCK_ATTACK, true)), ("release", range(DUCK_RELEASE, true))])),
        ("RAMP_SPEED", range(Range { min: RAMP_SPEED_MIN, max: RAMP_SPEED_MAX, def: 0.0 }, false)),
        ("MAX_RAMP_PIECES", Value::number(MAX_RAMP_PIECES as f64)),
        ("MIN_PIECE", Value::number(MIN_PIECE)),
        ("RAMP_PRESETS", Value::Arr(presets)),
        ("TEXT_KEY_RANGES", texts),
    ])
}

#[test]
fn same_as_typescript() {
    let mut seen = 0;
    for (_, case) in golden::cases("video_timing") {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let num = |n: &str| input.get(n).and_then(Value::as_f64).unwrap();
        let given = || input.get("given").unwrap();
        let keys = || keys_from_value(input.get("keys"));
        let got = match name {
            "constants" => constants(),
            "cleanDuckTiming" => {
                let t = clean_duck_timing(given());
                object(vec![("attack", Value::number(t.attack)), ("release", Value::number(t.release))])
            }
            "cleanDuck" => duck_value(clean_duck(given())),
            "duckParams" => {
                let (threshold, ratio) = duck_params(given());
                object(vec![("threshold", Value::number(threshold)), ("ratio", Value::number(ratio))])
            }
            "duckGain" => Value::number(duck_gain(num("depth"))),
            "cleanDuckKeys" => keys_value(&clean_duck_keys(given())),
            "duckRatioCommands" => Value::text(duck_ratio_commands(&keys(), num("total"), num("fixed"))),
            "duckStartRatio" => Value::number(duck_start_ratio(&keys(), num("fixed"))),
            "cleanRamp" => keys_value(&clean_ramp(given())),
            "speedAt" => Value::number(speed_at(&keys(), num("u"))),
            "rampPieces" => Value::Arr(ramp_pieces(num("from"), num("to"), input.get("ramp").unwrap()).iter().map(piece).collect()),
            "piecesDuration" => {
                let Some(Value::Arr(items)) = input.get("pieces") else { panic!("no pieces") };
                let n = |p: &Value, k: &str| p.get(k).and_then(Value::as_f64).unwrap();
                let pieces: Vec<RampPiece> = items.iter().map(|p| RampPiece { from: n(p, "from"), to: n(p, "to"), speed: n(p, "speed") }).collect();
                Value::number(pieces_duration(&pieces))
            }
            "sliceKeys" => keys_value(&slice_keys(&keys(), num("a"), num("b"), num("scale"))),
            "rampSegments" => Value::Arr(ramp_segments(input.get("seg").unwrap(), input.get("ramp").unwrap())),
            "cleanTextKeys" => text_value(&clean_text_keys(given(), num("duration"))),
            "textKeysAt" => {
                let at = text_keys_at(&text_keys(input.get("keys")), num("rel"));
                object(TEXT_KEY_RANGES.iter().zip(at).map(|((n, ..), v)| (*n, Value::number(v))).collect())
            }
            "textKeysExpr" => {
                let e = text_keys_expr(&text_keys(input.get("keys")), num("start"));
                let members = [("o", e.o), ("s", e.s), ("x", e.x), ("y", e.y)];
                object(members.into_iter().filter_map(|(n, v)| v.map(|v| (n, Value::text(v)))).collect())
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{name}: {}", input.write());
        seen += 1;
    }
    assert!(seen > 900);
}
