//! video_timeline.rs against the TypeScript (packages/core/src/video-timeline.identity.test.ts writes the cases): the
//! same markers, ripple deletes, trims and music cuts, byte for byte.

mod golden;

use kesher_core::json::Value;
use kesher_core::video_timeline::*;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn items(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(list)) => list.clone(),
        _ => vec![],
    }
}

fn n(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap()
}

fn numbers(list: &[f64]) -> Value {
    Value::Arr(list.iter().map(|x| Value::number(*x)).collect())
}

fn pairs(list: &[(f64, f64)]) -> Value {
    Value::Arr(list.iter().map(|(a, b)| numbers(&[*a, *b])).collect())
}

fn pairs_in(v: Option<&Value>) -> Vec<(f64, f64)> {
    items(v).iter().map(|p| items(Some(p))).map(|p| (p[0].as_f64().unwrap(), p[1].as_f64().unwrap())).collect()
}

fn marker_value(m: &Marker) -> Value {
    object(vec![("t", Value::number(m.t)), ("label", Value::text(m.label.as_str()))])
}

fn markers_value(list: &[Marker]) -> Value {
    Value::Arr(list.iter().map(marker_value).collect())
}

fn markers(v: Option<&Value>) -> Vec<Marker> {
    items(v).iter().map(|m| Marker { t: n(m, "t"), label: m.get("label").and_then(Value::as_str).unwrap().to_string() }).collect()
}

fn change(v: &Value) -> TimeChange {
    match v.get("kind").and_then(Value::as_str) {
        Some("gap") => TimeChange::Gap { lo: n(v, "lo"), hi: n(v, "hi") },
        _ => TimeChange::Open { at: n(v, "at"), by: n(v, "by") },
    }
}

fn change_value(c: TimeChange) -> Value {
    match c {
        TimeChange::Gap { lo, hi } => object(vec![("kind", Value::text("gap")), ("lo", Value::number(lo)), ("hi", Value::number(hi))]),
        TimeChange::Open { at, by } => object(vec![("kind", Value::text("open")), ("at", Value::number(at)), ("by", Value::number(by))]),
    }
}

fn edit(name: &str, (clips, by): (Vec<Value>, f64)) -> Value {
    object(vec![("clips", Value::Arr(clips)), (name, Value::number(by))])
}

#[test]
fn same_as_typescript() {
    let mut seen = 0;
    for (_, case) in golden::cases("video_timeline") {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let num = |k: &str| n(input, k);
        let marks = || markers(input.get("markers"));
        let label = || input.get("label").and_then(Value::as_str).unwrap();
        let clips = || items(input.get("clips"));
        let ch = || change(input.get("change").unwrap());
        let got = match name {
            "constants" => object(vec![("MAX_MARKERS", Value::number(MAX_MARKERS as f64)), ("MAX_LABEL", Value::number(MAX_LABEL as f64)), ("MIN_SOURCE", Value::number(MIN_SOURCE))]),
            "cleanMarkers" => markers_value(&clean_markers(input.get("given").unwrap())),
            "cleanMusicCuts" => pairs(&clean_music_cuts(input.get("given").unwrap())),
            "addMarker" => markers_value(&add_marker(&marks(), num("t"), label())),
            "markerNear" => marker_near(&marks(), num("t")).map_or(Value::Null, marker_value),
            "renameMarker" => markers_value(&rename_marker(&marks(), num("t"), label())),
            "stepMarker" => step_marker(&marks(), num("t"), num("dir") > 0.0).map_or(Value::Null, Value::number),
            "snap" => {
                let points: Vec<f64> = items(input.get("points")).iter().filter_map(Value::as_f64).collect();
                match snap(num("t"), &points, num("within")) {
                    Some(to) => object(vec![("t", Value::number(to)), ("to", Value::number(to))]),
                    None => object(vec![("t", Value::number(num("t")))]),
                }
            }
            "moveMarkers" => markers_value(&move_markers(&marks(), ch())),
            "mapTime" => Value::number(map_time(num("t"), ch(), input.get("isEnd").is_some())),
            "moveSpans" => Value::Arr(move_spans(&items(input.get("spans")), ch(), num("minLen")).into_iter().map(|s| s.unwrap_or(Value::Null)).collect()),
            "trimChange" => trim_change(num("clipEnd"), num("delta")).map_or(Value::Null, change_value),
            "trimReadout" => {
                let (len, delta) = trim_readout(num("was"), num("now"));
                object(vec![("len", Value::text(len)), ("delta", Value::text(delta))])
            }
            "keepAround" => {
                let ranges: Vec<(f64, f64)> = items(input.get("ranges")).iter().map(|r| (n(r, "start"), n(r, "end"))).collect();
                let keep = keep_around(num("seconds"), &ranges);
                Value::Arr(keep.iter().map(|(a, b)| object(vec![("from", Value::number(*a)), ("to", Value::number(*b))])).collect())
            }
            "musicSource" => Value::number(music_source(&pairs_in(input.get("cuts")), num("rel"))),
            "cutMusic" => pairs(&cut_music(&pairs_in(input.get("cuts")), num("start"), num("duration"), num("lo"), num("hi"))),
            "editLength" => Value::number(edit_length(&clips())),
            "edgeTimes" => numbers(&edge_times(&clips())),
            "rippleDelete" => {
                let mut next = 99.0;
                let mut new_id = || {
                    next += 1.0;
                    next
                };
                let new_id: Option<&mut dyn FnMut() -> f64> = if input.get("newId").is_some() { Some(&mut new_id) } else { None };
                edit("removed", ripple_delete(&clips(), num("a"), num("b"), new_id))
            }
            "trimEdge" => edit("moved", trim_edge(&clips(), num("i") as usize, input.get("edge").and_then(Value::as_str) == Some("start"), num("dt"), num("sourceLen"))),
            "rollEdge" => {
                let lens = items(input.get("lens"));
                edit("moved", roll_edge(&clips(), num("i") as usize, num("dt"), [lens[0].as_f64().unwrap(), lens[1].as_f64().unwrap()]))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{name}: {}", input.write());
        seen += 1;
    }
    assert!(seen > 1000);
}
