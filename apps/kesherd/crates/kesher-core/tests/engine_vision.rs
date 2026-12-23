//! The local vision model against vision-ground.ts, vision-local.ts and vision-service.ts (K135).

mod golden;

use std::sync::atomic::AtomicBool;

use kesher_core::engines::vision::*;
use kesher_core::json::{Value, Wire};
use kesher_core::providers::api::FakeTransport;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Vec::<String>::from_value).unwrap()
}

#[test]
fn matches_typescript() {
    for (line, case) in golden::cases("engine-vision") {
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = |k: &str| input.get(k).and_then(Value::as_str).unwrap();
        let num = |k: &str| input.get(k).and_then(Value::as_f64).unwrap();
        let coords = || if text("coords") == "abs28" { Coords::Abs28 } else { Coords::Rel1000 };
        let n = Value::number;
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "resize" => {
                let (w, h) = smart_resize(num("width"), num("height"));
                obj(vec![("width", n(w)), ("height", n(h))])
            }
            "prompt" => {
                let (system, user) = ground_prompt(coords(), text("query"));
                let mut members: Vec<(&str, Value)> = system.map(|s| ("system", Value::text(s))).into_iter().collect();
                members.push(("user", Value::text(user)));
                obj(members)
            }
            "ground" => match parse_ground(text("text"), coords(), num("width"), num("height")) {
                Ok(g) => {
                    let mut members = vec![("x", n(g.x)), ("y", n(g.y))];
                    members.extend(g.bbox.map(|b| ("box", Value::Arr(b.iter().map(|v| n(*v)).collect()))));
                    obj(members)
                }
                Err(why) => obj(vec![("none", Value::text(why))]),
            },
            "confidence" => {
                let Some(Value::Arr(tokens)) = input.get("tokens") else { panic!("tokens") };
                let pairs: Vec<(String, f64)> = tokens.iter().map(|t| (t.get("token").unwrap().as_str().unwrap().into(), t.get("logprob").unwrap().as_f64().unwrap())).collect();
                confidence_of(&pairs).map_or(Value::Null, n)
            }
            "match" => {
                let names = strings(input.get("names"));
                best_name_match(text("query"), &names).map_or(Value::Null, |i| Value::text(&names[i]))
            }
            "found" => {
                let point = Ground { x: 3.0, y: 4.0, bbox: None };
                Value::text(found_text(&point, input.get("confidence").and_then(Value::as_f64), "m", 1234.0, "computer_click"))
            }
            "coords" => vision_coords_of(text("file")).map_or(Value::Null, |c| Value::text(c.name())),
            "local" => {
                let (usable, without) = pick_local_vision(&strings(input.get("files")));
                let row = |v: &LocalVision| {
                    let files = obj(vec![("model", Value::text(&v.model)), ("mmproj", Value::text(&v.mmproj))]);
                    obj(vec![("name", Value::text(&v.name)), ("files", files), ("coords", Value::text(v.coords.name()))])
                };
                obj(vec![("usable", Value::Arr(usable.iter().map(row).collect())), ("noProjector", without.to_value())])
            }
            "hub" => pick_hub_file(&strings(input.get("paths")), text("pattern")).map_or(Value::Null, Value::text),
            "saved" => Value::text(saved_name(text("path"), input.get("mmproj") == Some(&Value::Bool(true)))),
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
    }
}

#[test]
fn a_question_is_sent_and_read() {
    let ask = Ask { system: Some("s"), user: "u", picture: Some(("image/png", "QUJD")), max_tokens: None };
    let request = vision_request("http://127.0.0.1:9/", "k", &ask);
    assert_eq!(request.url, "http://127.0.0.1:9/v1/chat/completions");
    assert_eq!(
        String::from_utf8_lossy(&request.body),
        r#"{"messages":[{"role":"system","content":"s"},{"role":"user","content":[{"type":"image_url","image_url":{"url":"data:image/png;base64,QUJD"}},{"type":"text","text":"u"}]}],"temperature":0,"max_tokens":96,"logprobs":true,"top_logprobs":1}"#
    );
    let mut transport = FakeTransport::default();
    transport.answers.push_back((200, vec![br#"{"choices":[{"message":{"content":"(1,2)"},"logprobs":{"content":[{"token":"1","logprob":-0.5}]}}]}"#.to_vec()]));
    transport.answers.push_back((500, vec![b"no".to_vec()]));
    let stop = AtomicBool::new(false);
    let answer = vision_ask(&mut transport, &request, &stop).unwrap();
    assert_eq!((answer.text.as_str(), answer.tokens.len()), ("(1,2)", 1));
    assert_eq!(vision_ask(&mut transport, &request, &stop), Err("The vision model answered 500: no".to_string()));

    let models = catalog();
    let names = ["Qwen3VL-8B-Instruct-Q4_K_M.gguf".to_string(), "mmproj-F16.gguf".to_string()];
    assert_eq!(installed_files(&models[0], &names), Some((names[0].as_str(), names[1].as_str())));
    assert_eq!(chosen_model("auto", &[models[1].id.clone()], None), Some(models[1].clone()));
    assert_eq!(chosen_model("qwen3-vl-8b", &[], Some(&models[1])), None);
}
