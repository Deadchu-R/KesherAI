//! MD3.2: the image progress and the lip sync pieces give what the TypeScript gives
//! (tools/identity/fixtures/media-small.ts writes the fixture; made-up data only).

mod golden;

use kesher_core::json::Value;
use kesher_core::media_small as m;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn members(v: &Value) -> m::Members {
    match v {
        Value::Obj(members) => members.clone(),
        _ => panic!("an object"),
    }
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn progress(ops: &[Value]) -> Value {
    let mut p = m::ImageProgress::default();
    let out = ops.iter().map(|op| {
        let op = items(op);
        let (name, key) = (op[0].as_str().expect("a step"), op[1].as_str().expect("a key"));
        match name {
            "set" => p.set(key, &members(&op[2]), op[3].as_f64().expect("a time")),
            "done" => p.done(key),
            "get" => return p.get(key, op[2].as_f64().expect("a time")).map_or(Value::Null, |m| Value::Obj(m.clone())),
            other => panic!("unknown step {other}"),
        }
        Value::Null
    });
    Value::Arr(out.collect())
}

#[test]
fn the_media_pieces_match_the_typescript() {
    // The fixture was recorded with `/` between a path's parts.
    let join = |parts: &[&str]| parts.join("/");
    let mut checked = 0;
    for (line, case) in golden::cases("media-small") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "key" => m::image_job_key(input).map_or(Value::Null, Value::text),
            "progress" => progress(items(input)),
            "check" => m::parse_lip_check(input.as_str().expect("a line"), 77.0).map_or(Value::Null, |c| {
                Value::Obj(vec![
                    ("moving".into(), Value::Bool(c.moving)),
                    ("vsClip".into(), Value::number(c.vs_clip)),
                    ("between".into(), Value::number(c.between)),
                    ("frames".into(), Value::number(c.frames)),
                    ("at".into(), Value::number(c.at)),
                ])
            }),
            "script" => Value::Str(m::install_script(input.as_str().expect("a folder"), &join)),
            "settings" => {
                let mut settings = members(input.get("settings").expect("settings"));
                m::change_settings(&mut settings, input.get("change").expect("a change"));
                Value::Obj(settings)
            }
            "status" => {
                let settings = members(input.get("settings").expect("settings"));
                m::lip_sync_status(&m::LipSyncFacts {
                    windows: flag(input, "windows"),
                    gpu_gb: input.get("gpu").and_then(Value::as_f64).expect("GB"),
                    script: flag(input, "script"),
                    installed: flag(input, "installed"),
                    settings: &settings,
                    ..Default::default()
                })
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 80, "{checked}");
}
