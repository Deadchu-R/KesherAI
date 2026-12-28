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

/// One answer from a fake server on this computer; returns its address and the request head it saw.
fn serve_once(answer: &'static str) -> (String, std::thread::JoinHandle<String>) {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let server = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut seen = Vec::new();
        let mut chunk = [0u8; 1024];
        while !seen.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = socket.read(&mut chunk).unwrap();
            seen.extend_from_slice(&chunk[..n]);
        }
        socket.write_all(answer.as_bytes()).unwrap();
        String::from_utf8_lossy(&seen).into_owned()
    });
    (base, server)
}

#[test]
fn the_loopback_link_gives_the_status_and_body_and_refuses_other_machines() {
    use kesher_core::providers::api::{HttpRequest, Transport};
    use kesher_core::providers::local_link::LoopbackLink;
    let stop = AtomicBool::new(false);
    let (base, server) = serve_once("HTTP/1.1 500 Oops\r\nContent-Length: 4\r\nConnection: close\r\n\r\nboom");
    let request = HttpRequest { method: "GET", url: format!("{base}/queue"), headers: vec![], body: vec![] };
    let mut body = Vec::new();
    // Like fetch: a 500 is an answer, not an error (the callers check the status).
    assert_eq!(LoopbackLink.send(&request, &stop, &mut |b| body.extend_from_slice(b)), Ok(500));
    assert_eq!(body, b"boom");
    assert!(server.join().unwrap().starts_with("GET /queue HTTP/1.1"));
    for url in ["http://10.1.2.3:8188/queue", "https://127.0.0.1:8188/queue", "ftp://127.0.0.1/"] {
        let refused = HttpRequest { method: "GET", url: url.into(), headers: vec![], body: vec![] };
        assert!(LoopbackLink.send(&refused, &stop, &mut |_| {}).is_err(), "{url}");
    }
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    assert_eq!(LoopbackLink.send(&request, &stop, &mut |_| {}), Err("stopped".to_string()));
}

#[test]
fn a_redirect_is_not_followed() {
    use kesher_core::providers::api::{HttpRequest, Transport};
    use kesher_core::providers::local_link::LoopbackLink;
    let stop = AtomicBool::new(false);
    let (base, server) = serve_once("HTTP/1.1 302 Found\r\nLocation: http://example.com/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    let request = HttpRequest { method: "GET", url: format!("{base}/history/p"), headers: vec![], body: vec![] };
    assert_eq!(LoopbackLink.send(&request, &stop, &mut |_| {}), Ok(302));
    server.join().unwrap();
}

#[test]
fn a_prompt_that_comfyui_refuses_is_reported_by_the_image_interface() {
    use kesher_core::providers::local_link::{ComfyImages, ImageProvider, ImageRequest, LoopbackLink};
    let stop = AtomicBool::new(false);
    // The socket gets no answer worth speaking of; then the queue refuses.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let server = std::thread::spawn(move || {
        use std::io::{Read, Write};
        for answer in ["404 Not Found|", "200 OK|{\"prompt_id\":\"p\",\"node_errors\":{\"3\":\"bad\"}}"] {
            let mut s = listener.accept().unwrap().0;
            let mut seen = Vec::new();
            let mut chunk = [0u8; 4096];
            while !seen.windows(4).any(|w| w == b"\r\n\r\n") {
                let n = s.read(&mut chunk).unwrap();
                seen.extend_from_slice(&chunk[..n]);
            }
            let (status, body) = answer.split_once('|').unwrap();
            s.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
            // Waits for the client, so that the unread body does not turn the close into a reset.
            let _ = s.shutdown(std::net::Shutdown::Write);
            while s.read(&mut chunk).is_ok_and(|n| n > 0) {}
        }
    });
    let mut link = LoopbackLink;
    let mut images = ComfyImages { comfy: ComfyUi { id: "c".into(), base, location: Location::Local, transport: &mut link }, custom: None, client_id: "id".into() };
    let request = ImageRequest { model: "m".into(), prompt: "p".into(), negative: None, size: (8.0, 8.0), steps: 1.0, seed: 1.0 };
    let error = images.generate_image(&request, &stop, &mut || true, &mut |_| {}).unwrap_err();
    assert_eq!(error, "ComfyUI rejected the workflow: {\"3\":\"bad\"}");
    server.join().unwrap();
}
