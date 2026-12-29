//! The Rust `pbr_flow` against what the TypeScript made of the same input (packages/core/src/pbr-flow.identity.test.ts).

use kesher_base::json::Value;
use kesher_games::pbr_flow::*;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/pbr_flow.jsonl");

fn texts(v: &Value) -> Vec<String> {
    match v {
        Value::Arr(items) => items.iter().map(|i| i.as_str().expect("a string").to_string()).collect(),
        _ => panic!("not an array"),
    }
}

fn refs(v: &[String]) -> Vec<&str> {
    v.iter().map(String::as_str).collect()
}

fn field<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("no {key}"))
}

fn f(v: &Value, key: &str) -> f64 {
    field(v, key).as_f64().unwrap_or_else(|| panic!("{key} is not a number"))
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    field(v, key).as_str().unwrap_or_else(|| panic!("{key} is not text"))
}

fn numbers(v: &Value) -> Vec<f64> {
    match v {
        Value::Arr(items) => items.iter().map(|i| i.as_f64().expect("a number")).collect(),
        _ => panic!("not an array"),
    }
}

fn from_hex(text: &str) -> Vec<u8> {
    (0..text.len() / 2).map(|i| u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).expect("hex")).collect()
}

fn picture_of(v: &Value) -> Picture {
    Picture { w: f(v, "w") as usize, h: f(v, "h") as usize, ch: f(v, "ch") as usize, data: numbers(field(v, "data")).iter().map(|n| *n as u8).collect() }
}

fn seen(png: &[u8]) -> Value {
    match read_picture(png) {
        None => Value::Null,
        Some(p) => Value::Obj(vec![
            ("w".into(), Value::number(p.w as f64)),
            ("h".into(), Value::number(p.h as f64)),
            ("ch".into(), Value::number(p.ch as f64)),
            ("data".into(), Value::Arr(p.data.iter().map(|b| Value::number(f64::from(*b))).collect())),
        ]),
    }
}

fn strings(items: &[&str]) -> Value {
    Value::Arr(items.iter().map(|i| Value::text(*i)).collect())
}

fn run(name: &str, input: &Value) -> Value {
    match name {
        "consts" => Value::Obj(vec![
            ("CORE_NODES".into(), strings(&CORE_NODES)),
            ("TILING_NODES".into(), strings(&TILING_NODES)),
            ("FIX_NODES".into(), strings(&FIX_NODES)),
            ("TEXTURE_WORDS".into(), Value::text(TEXTURE_WORDS)),
            ("TEXTURE_NEGATIVE".into(), Value::text(TEXTURE_NEGATIVE)),
            ("SEAM_LIMIT".into(), Value::number(SEAM_LIMIT)),
        ]),
        "pickCheckpoint" => {
            let list = texts(field(input, "list"));
            let active = input.get("active").and_then(Value::as_str);
            pick_checkpoint(&refs(&list), active).map_or(Value::Null, Value::text)
        }
        "samplerFor" => {
            let r = sampler_for(input.as_str().expect("a name"));
            Value::Obj(vec![
                ("size".into(), Value::number(f64::from(r.size))),
                ("steps".into(), Value::number(f64::from(r.steps))),
                ("cfg".into(), Value::number(r.cfg)),
                ("sampler".into(), Value::text(r.sampler)),
                ("scheduler".into(), Value::text(r.scheduler)),
            ])
        }
        "albedoGraph" => {
            let tiling = matches!(field(input, "tiling"), Value::Bool(true));
            albedo_graph(s(input, "ckpt"), s(input, "prompt"), f(input, "count"), tiling, f(input, "seed"))
        }
        "seamFixGraph" => seam_fix_graph(s(input, "image"), f(input, "w") as u32, f(input, "h") as u32, s(input, "ckpt"), s(input, "prompt"), f(input, "seed")),
        "missingNodes" => {
            let (have, need) = (texts(field(input, "have")), texts(field(input, "need")));
            Value::Arr(missing_nodes(&refs(&have), &refs(&need)).into_iter().map(Value::Str).collect())
        }
        "readPicture" => seen(&from_hex(s(input, "png"))),
        "encodePng" => {
            let p = picture_of(input);
            seen(&encode_png(p.w, p.h, p.ch, &p.data))
        }
        "luminance" => Value::Arr(luminance(&picture_of(input)).into_iter().map(|x| Value::number(f64::from(x))).collect()),
        "seamScore" => Value::number(seam_score(&picture_of(input))),
        "deriveMaps" => {
            let m = derive_maps(&picture_of(field(input, "picture")), f(input, "strength"));
            Value::Obj(vec![
                ("normal".into(), seen(&m.normal)),
                ("roughness".into(), seen(&m.roughness)),
                ("ao".into(), seen(&m.ao)),
                ("height".into(), seen(&m.height)),
            ])
        }
        "wrapBlur" => {
            let src: Vec<f32> = numbers(field(input, "src")).iter().map(|n| *n as f32).collect();
            Value::Arr(wrap_blur(&src, f(input, "w") as usize, f(input, "h") as usize, f(input, "r") as usize).into_iter().map(|x| Value::number(f64::from(x))).collect())
        }
        "materialName" => Value::text(material_name(input.as_str().expect("a prompt"))),
        other => panic!("unknown case {other}"),
    }
}

#[test]
fn every_case_gives_what_the_typescript_gave() {
    let mut n = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a JSON line");
        let name = s(&case, "fn");
        let got = run(name, field(&case, "in"));
        assert_eq!(got.write(), field(&case, "out").write(), "{name}: {}", &line[..line.len().min(200)]);
        n += 1;
    }
    assert!(n > 100);
}
