//! The ComfyUI smoke run against comfy-smoke.ts (K76, 6L): the same calls in the same order, against a small fake
//! ComfyUI on 127.0.0.1, a broken answer included.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;
use std::time::Duration;

use kesher_core::engines::comfy_jobs::*;
use kesher_core::json::Value;

/// A fake ComfyUI that gives one scripted `(status, body)` to each request in turn, then stops. Answers the port and
/// what it was asked: each request's first line and body.
fn fake(script: Vec<(u16, &'static str)>) -> (String, thread::JoinHandle<Vec<(String, String)>>) {
    fake_with(script, false)
}

/// With `stop_at_interrupt`, the last answer repeats after the script, until `POST /interrupt` comes.
fn fake_with(script: Vec<(u16, &'static str)>, stop_at_interrupt: bool) -> (String, thread::JoinHandle<Vec<(String, String)>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let seen = thread::spawn(move || {
        let mut seen = Vec::new();
        let mut script = script.into_iter();
        let mut last = (200, "{}");
        while let Some((status, body)) = script.next().or_else(|| (stop_at_interrupt && !seen.is_empty()).then_some(last)) {
            last = (status, body);
            let (mut s, _) = listener.accept().unwrap();
            let mut data = Vec::new();
            let mut buf = [0u8; 4096];
            let (split, length) = loop {
                let n = s.read(&mut buf).unwrap();
                data.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&data).to_string();
                if let Some(at) = text.find("\r\n\r\n") {
                    let length = text[..at].to_ascii_lowercase().lines().find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap())).unwrap_or(0);
                    break (at + 4, length);
                }
                assert!(n > 0, "request ended early");
            };
            while data.len() < split + length {
                let n = s.read(&mut buf).unwrap();
                data.extend_from_slice(&buf[..n]);
            }
            let text = String::from_utf8_lossy(&data).to_string();
            let line = text.lines().next().unwrap_or("").trim_end_matches(" HTTP/1.1").to_string();
            seen.push((line, text[split..].to_string()));
            let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            s.write_all(reply.as_bytes()).unwrap();
            if stop_at_interrupt && seen.last().is_some_and(|(l, _)| l == "POST /interrupt") {
                break;
            }
        }
        seen
    });
    (base, seen)
}

fn flow() -> Value {
    Value::parse(r#"{"3":{"class_type":"KSampler","inputs":{"steps":30,"seed":7,"batch_size":4}},"2":{"class_type":"EmptyLatentAudio","inputs":{"seconds":120,"batch_size":1}}}"#).unwrap()
}

fn run(base: &str, timeout_ms: u64, polls: &mut u32) -> SmokeResult {
    run_smoke(base, &flow(), Duration::from_millis(timeout_ms), Duration::from_millis(5), &mut || *polls += 1)
}

#[test]
fn smallest_settings_match_the_typescript() {
    // Keys in the order JavaScript walks them (2 before 3); numbers only are capped; the input stays.
    let input = flow();
    let small = smallest_settings(&input);
    assert_eq!(small.write(), r#"{"2":{"class_type":"EmptyLatentAudio","inputs":{"seconds":5,"batch_size":1}},"3":{"class_type":"KSampler","inputs":{"steps":2,"seed":7,"batch_size":1}}}"#);
    assert_eq!(input.write(), flow().write());
    let wan = Value::parse(r#"{"1":{"class_type":"Wan22ImageToVideoLatent","inputs":{"length":81,"width":"640","height":100}}}"#).unwrap();
    assert_eq!(smallest_settings(&wan).write(), r#"{"1":{"class_type":"Wan22ImageToVideoLatent","inputs":{"length":5,"width":"640","height":100}}}"#);
}

#[test]
fn a_finished_flow_is_queued_then_asked_then_listed() {
    let history = r#"{"p1":{"status":{"status_str":"success","completed":true},"outputs":{"9":{"images":[{"filename":"a.png","subfolder":""},{"filename":"b.png","subfolder":"smoke"}]},"11":{"images":[{"filename":"v.webp"}],"animated":[true]},"10":{"audio":[{"filename":"c.flac"}],"gifs":[{"filename":"d.gif"}],"bad":[null,{"filename":5}]}}}}"#;
    let (base, seen) = fake(vec![(200, r#"{"prompt_id":"p1"}"#), (200, "{}"), (200, history)]);
    let mut polls = 0;
    let got = run(&base, 5000, &mut polls);
    assert!(got.ok, "{got:?}");
    let files: Vec<String> = got.outputs.iter().map(|(k, f)| format!("{k}:{f}")).collect();
    assert_eq!(files, ["image:a.png", "image:smoke/b.png", "audio:c.flac", "gifs:d.gif", "video:v.webp"]);
    assert_eq!(polls, 2);
    let seen = seen.join().unwrap();
    let lines: Vec<&str> = seen.iter().map(|(l, _)| l.as_str()).collect();
    assert_eq!(lines, ["POST /prompt", "GET /history/p1", "GET /history/p1"]);
    assert_eq!(seen[0].1, r#"{"prompt":{"2":{"class_type":"EmptyLatentAudio","inputs":{"seconds":120,"batch_size":1}},"3":{"class_type":"KSampler","inputs":{"steps":30,"seed":7,"batch_size":4}}},"client_id":"kesher-smoke"}"#);
    assert!(got.to_value().write().starts_with(r#"{"ok":true,"seconds":"#));
}

#[test]
fn a_refused_flow_says_why() {
    let body = r#"{"error":{"message":"bad"},"node_errors":{"4":{"class_type":"CheckpointLoaderSimple","errors":[{"message":"Value not in list","details":"ckpt_name: 'x'"}]}}}"#;
    let (base, seen) = fake(vec![(400, body)]);
    let got = run(&base, 5000, &mut 0);
    assert_eq!((got.ok, got.error.as_deref()), (false, Some("CheckpointLoaderSimple: Value not in list (ckpt_name: 'x')")));
    assert_eq!(seen.join().unwrap().len(), 1);
    // The other shapes of a refusal.
    assert_eq!(queue_answer(500, r#"{"error":"plain"}"#), Err("plain".into()));
    assert_eq!(queue_answer(500, r#"{"error":{"message":"obj"}}"#), Err("obj".into()));
    assert_eq!(queue_answer(503, "not json"), Err("ComfyUI refused the flow (503).".into()));
    assert_eq!(queue_answer(200, "{}"), Err("ComfyUI refused the flow (200).".into()));
    assert_eq!(queue_answer(400, r#"{"node_errors":{"1":{"errors":[{}]}}}"#), Err("node: undefined".into()));
    assert_eq!(queue_answer(400, &format!(r#"{{"error":"{}"}}"#, "x".repeat(600))).unwrap_err().len(), 500);
}

#[test]
fn nothing_listening_is_reported() {
    let free = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://127.0.0.1:{}", free.local_addr().unwrap().port());
    drop(free);
    let got = run(&base, 5000, &mut 0);
    assert!(!got.ok && got.error.unwrap().starts_with("ComfyUI did not answer: "));
}

#[test]
fn an_execution_error_and_an_empty_result_end_the_run() {
    let failed = r#"{"p1":{"status":{"status_str":"error","messages":[["execution_start",{}],["execution_error",{"node_type":"KSampler","exception_message":"  out of memory \n"}]]}}}"#;
    let (base, seen) = fake(vec![(200, r#"{"prompt_id":"p1"}"#), (500, "oops"), (200, failed)]);
    let got = run(&base, 5000, &mut 0);
    assert_eq!(got.error.as_deref(), Some("KSampler: out of memory"));
    assert_eq!(seen.join().unwrap().len(), 3);
    // An error without a message, and a finished flow that saved nothing.
    let bare = Value::parse(r#"{"status":{"status_str":"error"}}"#).unwrap();
    assert_eq!(smoke_failure(&bare), "ComfyUI reported an error.");
    let long = format!(r#"{{"status":{{"messages":[["execution_error",{{"exception_message":"{}"}}]]}}}}"#, "y".repeat(500));
    assert_eq!(smoke_failure(&Value::parse(&long).unwrap()).len(), 400);
    let empty = Value::parse(r#"{"status":{"completed":true},"outputs":{}}"#).unwrap();
    assert_eq!(poll_step(Some(&empty)), SmokeStep::Failed("The flow ran but saved nothing.".into()));
    assert_eq!(poll_step(None), SmokeStep::Waiting);
    assert_eq!(poll_step(Some(&Value::parse(r#"{"status":{"status_str":"running"}}"#).unwrap())), SmokeStep::Waiting);
}

#[test]
fn a_run_that_never_ends_is_interrupted() {
    // After its script the fake answers `{}` to every history call, until the interrupt.
    let (base, seen) = fake_with(vec![(200, r#"{"prompt_id":"p1"}"#), (200, "{}")], true);
    let mut polls = 0;
    // A timeout shorter than one minute is "0 minutes" (Math.round(timeoutMs / 60000)).
    let got = run(&base, 60, &mut polls);
    assert_eq!(got.error.as_deref(), Some("Timed out after 0 minutes."));
    assert!(polls >= 1);
    let seen = seen.join().unwrap();
    let lines: Vec<&str> = seen.iter().map(|(l, _)| l.as_str()).collect();
    assert_eq!(lines[0], "POST /prompt");
    assert!(lines[1..=polls as usize].iter().all(|l| *l == "GET /history/p1"));
    assert_eq!(lines[polls as usize + 1], "POST /interrupt");
}
