//! Identity test for `level_design`: every case the TypeScript wrote (`level_design.jsonl`) gives the same bytes in Rust.

use kesher_base::json::Value;
use kesher_games::level_design::*;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/level_design.jsonl");

fn num(v: f64) -> Value {
    Value::number(v)
}

fn f(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or_else(|| panic!("a number at {key}"))
}

fn opt(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn pair(v: &Value) -> [f64; 2] {
    match v {
        Value::Arr(a) if a.len() == 2 => [a[0].as_f64().expect("a number"), a[1].as_f64().expect("a number")],
        _ => panic!("a pair"),
    }
}

fn triple(v: &Value) -> Vec3 {
    match v {
        Value::Arr(a) if a.len() == 3 => [a[0].as_f64().expect("a number"), a[1].as_f64().expect("a number"), a[2].as_f64().expect("a number")],
        _ => panic!("a triple"),
    }
}

fn bounds(v: &Value) -> Bounds {
    Bounds { min: pair(v.get("min").expect("min")), max: pair(v.get("max").expect("max")) }
}

fn opt_bounds(v: &Value, key: &str) -> Option<Bounds> {
    v.get(key).map(bounds)
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => &[],
    }
}

fn object(v: &Value) -> LevelObject {
    let flag = |k: &str| matches!(v.get(k), Some(Value::Bool(true)));
    LevelObject {
        id: v.get("id").and_then(Value::as_str).unwrap_or_default().to_string(),
        name: v.get("name").and_then(Value::as_str).unwrap_or_default().to_string(),
        kind: v.get("type").and_then(Value::as_str).unwrap_or_default().to_string(),
        pos: triple(v.get("pos").expect("pos")),
        size: triple(v.get("size").expect("size")),
        yaw: f(v, "yaw"),
        ground: flag("ground"),
        solid: flag("solid"),
        movable: flag("movable"),
        parent: v.get("parent").and_then(Value::as_str).map(str::to_string),
    }
}

fn objects(v: &Value) -> Vec<LevelObject> {
    items(v.get("objects").expect("objects")).iter().map(object).collect()
}

fn pt(p: [f64; 2]) -> Value {
    Value::Arr(vec![num(p[0]), num(p[1])])
}

fn bounds_value(b: &Bounds) -> Value {
    Value::Obj(vec![("min".into(), pt(b.min)), ("max".into(), pt(b.max))])
}

fn text(s: &str) -> Value {
    Value::text(s)
}

fn arrange(input: &Value) -> Value {
    let avoid: Vec<Bounds> = input.get("avoid").map(|a| items(a).iter().map(bounds).collect()).unwrap_or_default();
    let ground_objects: Option<Vec<LevelObject>> = input.get("groundObjects").map(|g| items(g).iter().map(object).collect());
    let ground_fn = ground_objects.as_ref().map(|g| ground_height(g, &[]));
    let ground: Option<GroundFn> = ground_fn.as_ref().map(|g| g as GroundFn);
    let pattern = Pattern::from_name(input.get("pattern").and_then(Value::as_str).expect("a pattern")).expect("a known pattern");
    let o = ArrangeOptions {
        bounds: opt_bounds(input, "bounds"),
        center: input.get("center").map(pair),
        from: input.get("from").map(pair),
        to: input.get("to").map(pair),
        columns: opt(input, "columns"),
        spacing: opt(input, "spacing"),
        radius: opt(input, "radius"),
        start_angle: opt(input, "startAngle"),
        yaw: opt(input, "yaw"),
        yaw_jitter: opt(input, "yawJitter"),
        pos_jitter: opt(input, "posJitter"),
        scale_jitter: opt(input, "scaleJitter"),
        seed: opt(input, "seed"),
        avoid: &avoid,
        y: opt(input, "y"),
        ground,
        lift: opt(input, "lift"),
        ..ArrangeOptions::new(pattern, f(input, "count"), pair(input.get("size").expect("size")))
    };
    let r = arrange_points(&o);
    let placements = r
        .placements
        .iter()
        .map(|p| Value::Obj(vec![("pos".into(), Value::Arr(p.pos.iter().map(|v| num(*v)).collect())), ("yaw".into(), num(p.yaw)), ("scale".into(), num(p.scale))]))
        .collect();
    Value::Obj(vec![
        ("placements".into(), Value::Arr(placements)),
        ("dropped".into(), num(r.dropped as f64)),
        ("notes".into(), Value::Arr(r.notes.iter().map(|n| text(n)).collect())),
    ])
}

fn check(input: &Value) -> Value {
    let list = objects(input);
    let options = input.get("options");
    let o = CheckOptions {
        bounds: options.and_then(|o| opt_bounds(o, "bounds")),
        tolerance: options.and_then(|o| opt(o, "tolerance")),
        min_overlap: options.and_then(|o| opt(o, "minOverlap")),
    };
    let r = check_level(&list, &o);
    let mut members = vec![
        ("overlaps".to_string(), Value::Arr(r.overlaps.iter().map(|x| Value::Obj(vec![("a".into(), text(&x.a)), ("b".into(), text(&x.b)), ("depth".into(), num(x.depth))])).collect())),
        ("outside".to_string(), Value::Arr(r.outside.iter().map(|x| Value::Obj(vec![("name".into(), text(&x.name)), ("by".into(), num(x.by))])).collect())),
        ("floating".to_string(), Value::Arr(r.floating.iter().map(|x| Value::Obj(vec![("name".into(), text(&x.name)), ("gap".into(), num(x.gap))])).collect())),
        ("checked".to_string(), num(r.checked as f64)),
    ];
    if let Some(b) = &r.bounds {
        members.push(("bounds".to_string(), bounds_value(b)));
    }
    Value::Obj(members)
}

fn run(case: &Value) -> Value {
    let input = case.get("in").expect("in");
    match case.get("fn").and_then(Value::as_str).expect("fn") {
        "patterns" => Value::Obj(vec![("patterns".into(), Value::Arr(PATTERNS.iter().map(|p| text(p)).collect())), ("max".into(), num(MAX_COPIES as f64))]),
        "seededRandom" => {
            let mut r = seeded_random(f(input, "seed"));
            Value::Arr((0..f(input, "n") as usize).map(|_| num(r())).collect())
        }
        "footprint" => bounds_value(&footprint(&object(input))),
        "groundHeight" => {
            let list = objects(input);
            let skip: Vec<&str> = input.get("skip").map(|s| items(s).iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            let g = ground_height(&list, &skip);
            Value::Arr(items(input.get("points").expect("points")).iter().map(|p| { let [x, z] = pair(p); g(x, z).map_or(Value::Null, num) }).collect())
        }
        "arrangePoints" => arrange(input),
        "checkLevel" => check(input),
        "baseName" => text(&base_name(input.as_str().expect("a string"))),
        "largestFreeRect" => {
            let list = objects(input);
            match largest_free_rect(&list, &bounds(input.get("bounds").expect("bounds")), opt(input, "cell")) {
                Some(r) => Value::Obj(vec![("box".into(), bounds_value(&r.rect)), ("width".into(), num(r.width)), ("depth".into(), num(r.depth))]),
                None => Value::Null,
            }
        }
        "describeLevel" => {
            let list = objects(input);
            text(&describe_level(&list, input.get("title").and_then(Value::as_str).expect("title"), input.get("filter").and_then(Value::as_str)))
        }
        other => panic!("unknown case {other}"),
    }
}

#[test]
fn every_case_gives_the_same_bytes_as_the_typescript() {
    let mut count = 0;
    for (n, line) in FIXTURE.lines().enumerate() {
        let case = Value::parse(line).expect("a JSON line");
        let want = case.get("out").expect("out").write();
        assert_eq!(run(&case).write(), want, "case {n}: {}", case.get("fn").and_then(Value::as_str).unwrap_or(""));
        count += 1;
    }
    assert!(count > 100, "{count} cases");
}
