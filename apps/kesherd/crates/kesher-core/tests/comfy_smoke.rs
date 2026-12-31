//! The Rust port of `comfy-smoke.ts` and `distill-model.ts` against the cases the TypeScript wrote
//! (fixtures/comfy_smoke.jsonl, from packages/core/src/comfy-smoke.identity.test.ts). No real network or program: a fake
//! answers every call.

mod golden;

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use kesher_core::comfy_smoke::*;
use kesher_core::json::Value;

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no text {key}")).to_string()
}

fn opt_text(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(str::to_string)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn settled(r: Result<Option<String>, String>) -> Value {
    match r {
        Ok(v) => obj(vec![("ok", v.map_or(Value::Null, Value::Str))]),
        Err(e) => obj(vec![("error", Value::Str(e))]),
    }
}

struct Scripted {
    status: u16,
    body: String,
    error: Option<String>,
}

/// Answers from a script, one entry per call, and a clock that moves `step` ms per call.
struct Fake {
    script: Mutex<VecDeque<Scripted>>,
    t: AtomicU64,
    step: u64,
    calls: Mutex<Vec<Value>>,
}

impl Fake {
    fn new(script: &Value, step: u64) -> Fake {
        let Some(Value::Arr(items)) = Some(script) else { panic!("a script") };
        let script = items
            .iter()
            .map(|s| Scripted { status: s.get("status").and_then(Value::as_f64).map_or(200, |n| n as u16), body: opt_text(s.get("body")).unwrap_or_default(), error: opt_text(s.get("error")) })
            .collect();
        Fake { script: Mutex::new(script), t: AtomicU64::new(1_000_000), step, calls: Mutex::new(Vec::new()) }
    }

    fn calls(&self) -> Value {
        Value::Arr(self.calls.lock().unwrap().clone())
    }
}

impl Http for Fake {
    fn send(&self, r: &Request) -> Result<Response, String> {
        self.t.fetch_add(self.step, Ordering::SeqCst);
        let headers = Value::Obj(r.headers.iter().map(|(k, v)| (k.clone(), Value::text(v))).collect());
        self.calls.lock().unwrap().push(obj(vec![("method", Value::text(r.method)), ("url", Value::text(&r.url)), ("headers", headers), ("body", r.body.as_ref().map_or(Value::Null, Value::text))]));
        let next = self.script.lock().unwrap().pop_front().ok_or_else(|| "script ended".to_string())?;
        match next.error {
            Some(e) => Err(e),
            None => Ok(Response { status: next.status, body: next.body }),
        }
    }
}

impl Clock for Fake {
    fn now_ms(&self) -> u64 {
        self.t.load(Ordering::SeqCst)
    }
    fn sleep_ms(&self, _ms: u64) {}
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn run_case(name: &str, input: &Value) -> Value {
    match name {
        "smokeKind" => Value::text(smoke_kind(input.as_str().unwrap()).as_str()),
        "needsFreeCard" => Value::Bool(needs_free_card(match input.as_str().unwrap() {
            "music" => SmokeKind::Music,
            "video" => SmokeKind::Video,
            "3d" => SmokeKind::ThreeD,
            _ => SmokeKind::Image,
        })),
        "smallestSettings" => smallest_settings(input),
        "testPicture" => {
            let size = input.as_f64().map_or(256, |n| n as u32);
            let raw = picture_raw(size);
            let small = raw.len() <= 8500;
            obj(vec![
                ("ihdr", Value::Str(hex(&chunk("IHDR", &picture_header(size))))),
                ("rawLen", Value::number(raw.len() as f64)),
                ("adler", Value::number(f64::from(adler32(&raw)))),
                ("raw", if small { Value::Str(hex(&raw)) } else { Value::Null }),
                ("iend", Value::Str(hex(&chunk("IEND", &[])))),
            ])
        }
        "runSmoke" => {
            let fake = Fake::new(input.get("script").unwrap(), input.get("step").and_then(Value::as_f64).unwrap() as u64);
            let mut polls = 0;
            let mut on_poll = || polls += 1;
            let result = run_smoke(
                &fake,
                &fake,
                RunSmokeOptions {
                    url: input.get("url").and_then(Value::as_str).unwrap(),
                    flow: input.get("flow").unwrap(),
                    timeout_ms: input.get("timeoutMs").and_then(Value::as_f64).map_or(600_000, |n| n as u64),
                    poll_ms: 0,
                    on_poll: &mut on_poll,
                },
            );
            obj(vec![("result", result.to_value()), ("calls", fake.calls()), ("polls", Value::number(f64::from(polls)))])
        }
        "askEndpoint" => {
            let fake = Fake::new(&Value::Arr(vec![input.get("response").unwrap().clone()]), 0);
            let e = input.get("endpoint").unwrap();
            let endpoint = Endpoint { base_url: text(e, "baseUrl"), api_key: text(e, "apiKey") };
            let answer = ask_endpoint(&fake, &endpoint, &text(input, "system"), &text(input, "user"));
            obj(vec![("result", settled(answer.map(Some))), ("calls", fake.calls())])
        }
        "distillAsk" => distill_case(input),
        "llamaOnDemand" => {
            struct NoFactory;
            impl LlamaFactory for NoFactory {
                fn free_port(&self) -> Result<u16, String> {
                    panic!("no port is needed")
                }
                fn create(&self, _: LlamaSpec) -> Arc<dyn LlamaHandle> {
                    panic!("no engine is made")
                }
            }
            let version = opt_text(input.get("version"));
            let engine = LlamaOnDemand::new("engines".into(), Box::new(|| None), version, vec!["--ctx-size".into(), "4096".into()], &NoFactory);
            let stop = settled(engine.stop().map(|()| None));
            let start = settled(engine.start("m.gguf").map(|_| None));
            obj(vec![("stop", stop), ("start", start)])
        }
        other => panic!("unknown function {other}"),
    }
}

struct FakeEngine {
    log: Arc<Mutex<Vec<Value>>>,
    fails: bool,
}

impl OnDemand for FakeEngine {
    fn start(&self, p: &str) -> Result<Endpoint, String> {
        self.log.lock().unwrap().push(Value::Arr(vec![Value::text("start"), Value::text(p)]));
        if self.fails {
            return Err("boom".into());
        }
        Ok(Endpoint { base_url: format!("http://127.0.0.1:7000/{p}"), api_key: "own".into() })
    }
    fn stop(&self) -> Result<(), String> {
        self.log.lock().unwrap().push(Value::Arr(vec![Value::text("stop")]));
        Ok(())
    }
}

struct FakeAsk {
    log: Arc<Mutex<Vec<Value>>>,
    answers: Vec<Result<String, String>>,
    asked: AtomicUsize,
}

impl Ask for FakeAsk {
    fn ask(&self, e: &Endpoint, system: &str, user: &str) -> Result<String, String> {
        self.log.lock().unwrap().push(Value::Arr(["ask", &e.base_url, &e.api_key, system, user].iter().map(|s| Value::text(*s)).collect()));
        self.answers.get(self.asked.fetch_add(1, Ordering::SeqCst)).cloned().unwrap_or_else(|| Ok(String::new()))
    }
}

struct Existing(Vec<String>);

impl FileCheck for Existing {
    fn exists(&self, path: &str) -> bool {
        self.0.iter().any(|p| p == path)
    }
}

fn distill_case(input: &Value) -> Value {
    let Some(Value::Arr(files)) = input.get("files") else { panic!("files") };
    let files: Vec<Option<String>> = files.iter().map(|f| opt_text(Some(f))).collect();
    let beside = match input.get("beside") {
        Some(b @ Value::Obj(_)) => Some(Endpoint { base_url: text(b, "baseUrl"), api_key: text(b, "apiKey") }),
        _ => None,
    };
    let Some(Value::Arr(existing)) = input.get("existing") else { panic!("existing") };
    let existing = Existing(existing.iter().filter_map(|f| opt_text(Some(f))).collect());
    let Some(Value::Arr(answers)) = input.get("answers") else { panic!("answers") };
    let answers = answers.iter().map(|a| if let Some(e) = a.get("error") { Err(e.as_str().unwrap().to_string()) } else { Ok(a.as_str().unwrap().to_string()) }).collect();
    let fails = matches!(input.get("startFails"), Some(Value::Bool(true)));
    let log = Arc::new(Mutex::new(Vec::new()));
    let ask = FakeAsk { log: log.clone(), answers, asked: AtomicUsize::new(0) };
    let at = AtomicUsize::new(0);
    let count = files.len();
    let engine_log = log.clone();
    let call = DistillAsk::new(DistillDeps {
        file: Box::new(move || files.get(at.fetch_add(1, Ordering::SeqCst)).cloned().flatten()),
        beside: Box::new(move || beside.clone()),
        engine: Box::new(move || Arc::new(FakeEngine { log: engine_log.clone(), fails })),
        files: &existing,
        ask: &ask,
    });
    let results = (0..count).map(|i| settled(call.call(&format!("sys{i}"), &format!("user{i}")))).collect();
    let log = Value::Arr(log.lock().unwrap().clone());
    obj(vec![("results", Value::Arr(results)), ("log", log)])
}

#[test]
fn every_case_matches_the_typescript() {
    let cases = golden::cases("comfy_smoke");
    assert!(cases.len() > 80);
    for (line, case) in &cases {
        let name = text(case, "fn");
        let got = run_case(&name, case.get("in").unwrap());
        let want = case.get("out").unwrap();
        assert_eq!(got.write(), want.write(), "{name}: {line}");
    }
}

#[test]
fn the_picture_is_a_valid_png() {
    let png = test_picture(16);
    assert_eq!(&png[..8], &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert_eq!(&png[8..33], &chunk("IHDR", &picture_header(16))[..]);
    let len = u32::from_be_bytes(png[33..37].try_into().unwrap()) as usize;
    assert_eq!(&png[37..41], b"IDAT");
    let zlib = &png[41..41 + len];
    // Two header bytes, the data (as a raw deflate stream) and the Adler-32.
    let (raw, _) = kesher_core::gzip::inflate(&zlib[2..zlib.len() - 4], 1 << 20).expect("a deflate stream");
    assert_eq!(raw, picture_raw(16));
    assert_eq!(u32::from_be_bytes(zlib[zlib.len() - 4..].try_into().unwrap()), adler32(&raw));
    assert_eq!(&png[png.len() - 12..], &chunk("IEND", &[])[..]);
}

#[test]
fn the_engine_is_made_with_its_own_port_and_one_slot() {
    struct Handle {
        log: Arc<Mutex<Vec<String>>>,
    }
    impl LlamaHandle for Handle {
        fn load(&self, model: &str, by: &str) -> Result<Endpoint, String> {
            self.log.lock().unwrap().push(format!("load {model} {by}"));
            Ok(Endpoint { base_url: "http://127.0.0.1:5555".into(), api_key: "key".into() })
        }
        fn stop(&self, why: &str) -> Result<(), String> {
            self.log.lock().unwrap().push(format!("stop {why}"));
            Ok(())
        }
    }
    struct Factory {
        log: Arc<Mutex<Vec<String>>>,
        specs: Mutex<Vec<LlamaSpec>>,
    }
    impl LlamaFactory for Factory {
        fn free_port(&self) -> Result<u16, String> {
            Ok(5555)
        }
        fn create(&self, spec: LlamaSpec) -> Arc<dyn LlamaHandle> {
            self.specs.lock().unwrap().push(spec);
            Arc::new(Handle { log: self.log.clone() })
        }
    }
    let log = Arc::new(Mutex::new(Vec::new()));
    let factory = Factory { log: log.clone(), specs: Mutex::new(Vec::new()) };
    let engine = LlamaOnDemand::new("engines".into(), Box::new(|| Some("llama-server".into())), Some("b4500".into()), vec!["-ngl".into(), "99".into()], &factory);
    let endpoint = engine.start("m.gguf").unwrap();
    assert_eq!(endpoint.base_url, "http://127.0.0.1:5555");
    engine.stop().unwrap();
    engine.stop().unwrap();
    assert_eq!(*log.lock().unwrap(), vec!["load m.gguf distillation".to_string(), "stop distill done".to_string()]);
    let specs = factory.specs.lock().unwrap();
    assert_eq!(specs.len(), 1);
    assert_eq!(specs[0], LlamaSpec { label: "distill".into(), dir: "engines".into(), binary_path: "llama-server".into(), version: Some("b4500".into()), port: 5555, args: vec!["-ngl".into(), "99".into()], parallel: 1 });
}
