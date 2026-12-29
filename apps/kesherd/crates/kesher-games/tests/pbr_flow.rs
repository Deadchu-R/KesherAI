//! The PBR flow against its TypeScript (`packages/core/src/pbr-flow.ts`). The PNG writer's bytes differ from Node's zlib
//! (stored blocks), so its cases compare the header, the end and what a reader gets back.

use std::collections::HashSet;

use kesher_core::json::Value;
use kesher_games::pbr_flow::*;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/pbr_flow.jsonl");

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings(items: &[&str]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(*s)).collect())
}

fn list(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

fn texts(v: Option<&Value>) -> Vec<String> {
    list(v).iter().map(|s| s.as_str().unwrap().to_string()).collect()
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap()).collect()
}

fn f(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap()
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap()
}

fn picture(v: &Value) -> Picture {
    Picture { w: f(v, "w") as usize, h: f(v, "h") as usize, ch: f(v, "ch") as usize, data: unhex(s(v, "data")) }
}

fn picture_value(p: &Picture) -> Value {
    obj(vec![("w", Value::number(p.w as f64)), ("h", Value::number(p.h as f64)), ("ch", Value::number(p.ch as f64)), ("data", Value::text(hex(&p.data)))])
}

fn floats(v: &[f32]) -> Value {
    Value::Arr(v.iter().map(|x| Value::number(f64::from(*x))).collect())
}

fn map_data(png: &[u8]) -> Value {
    Value::text(hex(&read_picture(png).expect("a readable map").data))
}

#[test]
fn matches_typescript() {
    let mut count = 0;
    for (number, line) in FIXTURE.lines().enumerate() {
        let case = Value::parse(line).expect("a JSON line");
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match s(&case, "fn") {
            "consts" => obj(vec![
                ("core", strings(&CORE_NODES)),
                ("tiling", strings(&TILING_NODES)),
                ("fix", strings(&FIX_NODES)),
                ("words", Value::text(TEXTURE_WORDS)),
                ("negative", Value::text(TEXTURE_NEGATIVE)),
                ("limit", Value::number(SEAM_LIMIT)),
            ]),
            "pickCheckpoint" => {
                let names = texts(input.get("list"));
                let refs: Vec<&str> = names.iter().map(String::as_str).collect();
                let active = input.get("active").and_then(Value::as_str);
                pick_checkpoint(&refs, active).map_or(Value::Null, Value::text)
            }
            "samplerFor" => sampler_for(s(input, "ckpt")).to_value(),
            "albedoGraph" => {
                let count = match input.get("count") {
                    Some(Value::Str(_)) => f64::NAN,
                    other => other.and_then(Value::as_f64).unwrap(),
                };
                albedo_graph(s(input, "ckpt"), s(input, "prompt"), count, input.get("tiling") == Some(&Value::Bool(true)), f(input, "seed"))
            }
            "seamFixGraph" => seam_fix_graph(s(input, "image"), f(input, "w") as i64, f(input, "h") as i64, s(input, "ckpt"), s(input, "prompt"), f(input, "seed")),
            "missingNodes" => {
                let have: HashSet<String> = texts(input.get("have")).into_iter().collect();
                let need = texts(input.get("need"));
                let refs: Vec<&str> = need.iter().map(String::as_str).collect();
                Value::Arr(missing_nodes(&have, &refs).into_iter().map(Value::text).collect())
            }
            "luminance" => floats(&luminance(&picture(input))),
            "seamScore" => Value::number(seam_score(&picture(input))),
            "wrapBlur" => {
                let src: Vec<f32> = list(input.get("src")).iter().map(|x| x.as_f64().unwrap() as f32).collect();
                floats(&wrap_blur(&src, f(input, "w") as usize, f(input, "h") as usize, f(input, "r") as i64))
            }
            "deriveMaps" => {
                let strength = input.get("strength").and_then(Value::as_f64).unwrap_or(2.0);
                let m = derive_maps(&picture(input), strength);
                obj(vec![("normal", map_data(&m.normal)), ("roughness", map_data(&m.roughness)), ("ao", map_data(&m.ao)), ("height", map_data(&m.height))])
            }
            "encodePng" => {
                let p = picture(input);
                let png = encode_png(p.w, p.h, p.ch, &p.data);
                obj(vec![
                    ("head", Value::text(hex(&png[..33]))),
                    ("tail", Value::text(hex(&png[png.len() - 12..]))),
                    ("picture", picture_value(&read_picture(&png).expect("our own PNG reads back"))),
                ])
            }
            "readPicture" => read_picture(&unhex(s(input, "png"))).map_or(Value::Null, |p| picture_value(&p)),
            "materialName" => Value::text(material_name(s(input, "prompt"))),
            other => panic!("unknown function {other}"),
        };
        assert_eq!(got.write(), want.write(), "case {number}: {line}");
        count += 1;
    }
    assert!(count > 50, "the fixture has its cases");
}
