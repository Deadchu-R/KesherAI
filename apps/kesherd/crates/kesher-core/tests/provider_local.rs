//! The local providers against local-engine.ts, comfyui.ts and comfy-progress.ts (K156).

mod golden;

use std::sync::atomic::AtomicBool;

use kesher_core::json::{Value, Wire};
use kesher_core::providers::api::{FakeProvider, FakeTransport, Location, Provider, StreamEvent};
use kesher_core::providers::local::*;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn fake(input: &Value) -> FakeTransport {
    let mut transport = FakeTransport::default();
    let Some(Value::Arr(answers)) = input.get("answers") else { return transport };
    for a in answers {
        // A null answer is a server that is gone.
        if a == &Value::Null {
            break;
        }
        let status = a.get("status").and_then(Value::as_f64).unwrap() as u16;
        transport.answers.push_back((status, vec![a.get("body").and_then(Value::as_str).unwrap().as_bytes().to_vec()]));
    }
    transport
}

fn sent(transport: &FakeTransport) -> Value {
    Value::Arr(transport.sent.iter().map(|r| Value::Arr(vec![Value::text(r.method), Value::text(&r.url), Value::text(String::from_utf8_lossy(&r.body))])).collect())
}

#[test]
fn matches_typescript() {
    let stop = AtomicBool::new(false);
    for (line, case) in golden::cases("provider-local") {
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = |k: &str| input.get(k).and_then(Value::as_str).unwrap();
        let number = |k: &str| input.get(k).and_then(Value::as_f64).unwrap();
        let mut transport = fake(input);
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "url" => {
                let url = text("url");
                let checked = match parse_engine_url(url) {
                    Ok(u) => obj(vec![("ok", Value::Bool(true)), ("url", Value::text(u.url)), ("loopback", Value::Bool(u.loopback))]),
                    Err(why) => obj(vec![("ok", Value::Bool(false)), ("why", Value::text(why))]),
                };
                Value::Arr(vec![checked, Value::text(engine_id(url))])
            }
            "probe" => {
                let result = match probe_engine(&mut transport, text("url"), Some("made-up"), &stop) {
                    Ok(models) => obj(vec![("ok", Value::Bool(true)), ("models", models.to_value())]),
                    Err(why) => {
                        obj(vec![("ok", Value::Bool(false)), ("why", Value::text(why)), ("models", Value::Arr(vec![]))])
                    }
                };
                obj(vec![("result", result), ("sent", sent(&transport))])
            }
            "models" => {
                let mut comfy = ComfyUi { id: "c".into(), base: "http://127.0.0.1:8188".into(), location: Location::Local, transport: &mut transport };
                let result = match comfy.list_models(&stop) {
                    Ok(models) => Value::Arr(models.iter().map(Wire::to_value).collect()),
                    Err(e) => obj(vec![("error", Value::text(e))]),
                };
                obj(vec![("result", result), ("sent", sent(&transport))])
            }
            "workflow" => {
                let size = (number("width"), number("height"), number("seed"), number("steps"));
                text_to_image_workflow(&ImageJob { model: text("providerModelId"), prompt: text("prompt"), negative: None, size })
            }
            "message" => match comfy_message(text("text"), Some(text("id"))) {
                Some(ComfyMessage::Progress(p)) => p,
                Some(ComfyMessage::Done) => Value::text("done"),
                None => Value::Null,
            },
            "frame" => {
                let Some(Value::Arr(bytes)) = input.get("bytes") else { panic!("bytes") };
                let bytes: Vec<u8> = bytes.iter().filter_map(Value::as_f64).map(|b| b as u8).collect();
                comfy_frame(&bytes).map_or(Value::Null, Value::text)
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
    }
}

#[test]
fn a_run_queues_waits_fetches_and_cancels() {
    let stop = AtomicBool::new(false);
    let mut transport = FakeTransport::default();
    let answer = |t: &mut FakeTransport, body: &str| t.answers.push_back((200, vec![body.as_bytes().to_vec()]));
    answer(&mut transport, r#"{"prompt_id":"p1","node_errors":{}}"#);
    answer(&mut transport, "{}");
    answer(&mut transport, r#"{"p1":{"status":{"completed":true},"outputs":{"9":{"images":[{"filename":"a b.png","subfolder":"","type":"output"},{"filename":"t.png","type":"temp"}]}}}}"#);
    answer(&mut transport, "PNG");
    let mut comfy = ComfyUi { id: "c".into(), base: "http://x".into(), location: Location::Local, transport: &mut transport };
    let files = comfy.run_flow(&Value::Obj(vec![]), "me", &stop, &mut || true).unwrap();
    assert_eq!(files, vec![SavedFile { data: b"PNG".to_vec(), filename: "a b.png".into() }]);
    assert_eq!(transport.sent[3].url, "http://x/view?filename=a+b.png&subfolder=&type=output");

    answer(&mut transport, r#"{"queue_running":[[1,"p1"]]}"#);
    answer(&mut transport, "");
    cancel_comfy(&mut transport, "http://x", "p1");
    assert_eq!(transport.sent.last().unwrap().url, "http://x/interrupt");
    assert_eq!(mime_for("a.GLB", None), "model/gltf-binary");
    assert_eq!(mime_for("a.zip", Some("text/plain; x")), "text/plain");
    let video = text_to_video_workflow("m", "e", "v", "p", None, Some(2.0), 1.0);
    assert_eq!(video.get("7").and_then(|n| n.get("inputs")).and_then(|i| i.get("length")), Some(&Value::number(33.0)));
}

#[test]
fn a_game_blocks_only_the_engine_on_this_computer() {
    let stop = AtomicBool::new(false);
    for (url, refused) in [("localhost:1", true), ("192.168.0.2", false)] {
        let mut engine = LocalEngine::new("e", url, |_| FakeProvider::default(), Box::new(|| true)).unwrap();
        let chat = kesher_core::providers::api::ChatRequest { provider_model_id: "m".into(), messages: vec![], temperature: None, max_tokens: None, thinking: None };
        let mut events = Vec::new();
        engine.chat(&chat, &stop, &mut |e| events.push(e));
        assert_eq!(matches!(&events[0], StreamEvent::Error(m) if m.contains("game")), refused);
    }
    assert!(LocalEngine::new("e", "8.8.8.8", |_| FakeProvider::default(), Box::new(|| false)).is_err());
}
