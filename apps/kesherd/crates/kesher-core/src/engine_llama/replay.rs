//! Plays the `engine` and `settings` groups of `llama-routes.jsonl` (MD2.1) against the routes: the same statuses,
//! answers, changes to the settings and calls, in order, as the TypeScript. The host is the recording's made-up
//! computer and engine; `llama-catalogs.jsonl` holds the app's catalogs.

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use super::host::*;
use super::{answer, run};
use crate::engines::gguf::{FoundModel, ModelFormat};
use crate::json::Value;
use crate::protocol;

const RECORDING: &str = include_str!("../../tests/fixtures/llama-routes.jsonl");
const CATALOGS: &str = include_str!("../../tests/fixtures/llama-catalogs.jsonl");

const CHAT: &str = "ROOT/data/models/chat/example/small/example-7b-Q4_K_M.gguf";
const MOE: &str = "ROOT/data/models/chat/example/moe/example-moe-Q4_K_M.gguf";

fn parse(text: &str) -> Value {
    Value::parse(text).expect("made-up JSON")
}

struct Fake {
    config: RefCell<Value>,
    catalog: Value,
    state: RefCell<Value>,
    busy_job: RefCell<Option<Value>>,
    chats_running: Cell<bool>,
    log: RefCell<Vec<Value>>,
    jobs: RefCell<Vec<Job>>,
}

impl Fake {
    fn new() -> Self {
        let catalog = parse(CATALOGS.lines().next().expect("one line"));
        let mut config = catalog.get("config").expect("the settings").clone();
        config = put(config, &["engines", "llamaServerPath"], Some(text("ROOT/data/engines/llama/llama-server")));
        config = put(config, &["engines", "llamaVersion"], Some(text("b1000")));
        config = put(config, &["engines", "llamaBuild"], Some(text("b1000, Vulkan")));
        config = put(config, &["modelFolders"], Some(parse(r#"[{"folder":"ROOT/other-app","source":"Example app"}]"#)));
        let state = parse(r#"{"installed":true,"running":false,"binaryPath":"ROOT/data/engines/llama/llama-server","version":"b1000","log":["KesherAI: made-up engine log","offloading 33 layers to GPU","other line"]}"#);
        Fake { config: RefCell::new(config), catalog, state: RefCell::new(state), busy_job: RefCell::default(), chats_running: Cell::new(false), log: RefCell::default(), jobs: RefCell::default() }
    }

    fn note_call(&self, members: Vec<(&str, Value)>) {
        self.log.borrow_mut().push(obj(members));
    }

    fn engine(&self, name: &str, args: Vec<Value>) {
        let mut members = vec![("engine", text(name))];
        if !args.is_empty() {
            members.push(("args", Value::Arr(args)));
        }
        self.note_call(members);
    }

    fn change_state(&self, path: &str, value: Option<Value>) {
        let state = self.state.replace(Value::Null);
        self.state.replace(put(state, &[path], value));
    }
}

/// The object with the member at `path` set or removed.
fn put(value: Value, path: &[&str], member: Option<Value>) -> Value {
    let Value::Obj(mut members) = value else { panic!("not an object at {path:?}") };
    let found = members.iter().position(|(k, _)| k == path[0]);
    let next = if path.len() == 1 {
        member
    } else {
        let inner = found.map_or_else(|| Value::Obj(Vec::new()), |i| members[i].1.clone());
        Some(put(inner, &path[1..], member))
    };
    match (found, next) {
        (Some(i), Some(next)) => members[i].1 = next,
        (Some(i), None) => drop(members.remove(i)),
        (None, Some(next)) => members.push((path[0].to_string(), next)),
        (None, None) => {}
    }
    Value::Obj(members)
}

impl Host for Fake {
    fn config(&self) -> Value {
        self.config.borrow().clone()
    }
    fn set(&self, path: &[&str], value: Option<Value>) {
        let config = self.config.replace(Value::Null);
        self.config.replace(put(config, path, value));
    }
    fn save(&self) {
        self.note_call(vec![("save", text("config"))]);
    }
    fn catalog(&self) -> Value {
        self.catalog.clone()
    }
    fn status(&self) -> Value {
        let state = self.state.borrow().clone();
        // A member set to `undefined` keeps its place and is not written.
        let Value::Obj(members) = state else { panic!("the engine's state") };
        let state = Value::Obj(members.into_iter().filter(|m| m.1 != Value::Null).collect());
        match self.busy_job.borrow().clone() {
            Some(job) => with(state, "job", job),
            None => state,
        }
    }
    fn load(&self, path: &str, kind: &str, heavy: Option<(String, String)>) -> Result<(), String> {
        assert!(heavy.is_none(), "no made-up model is 8 GB");
        self.engine("load", vec![text(path), obj(vec![("kind", text(kind))])]);
        self.change_state("running", Some(Value::Bool(true)));
        self.change_state("modelPath", Some(text(path)));
        Ok(())
    }
    fn stop(&self) {
        self.engine("stop", Vec::new());
        self.change_state("running", Some(Value::Bool(false)));
        self.change_state("modelPath", None);
    }
    fn note(&self, line: &str) {
        self.engine("note", vec![text(line)]);
    }
    fn fail(&self, error: &str) {
        self.engine("fail", vec![text(error)]);
    }
    fn setting(&self, setter: &str, value: Value) {
        self.engine(setter, vec![value]);
    }
    fn fit_preview(&self, path: &str) -> Result<Value, String> {
        self.engine("fitPreview", vec![text(path)]);
        Ok(parse(r#"{"gpus":[{"name":"Example","usedMiB":100}],"layers":33,"ctx":8192}"#))
    }
    fn bench(&self, path: &str, kv: &str, depths: &[u64], _stop: &AtomicBool) -> Result<String, (String, bool)> {
        self.engine("bench", vec![text(path), text(kv), Value::Arr(depths.iter().map(|d| num(*d as f64)).collect())]);
        let rows = depths.iter().enumerate().flat_map(|(i, depth)| {
            let i = i as f64;
            let row = |n_prompt: f64, n_gen: f64, speed: f64| obj(vec![("type_k", text(kv)), ("n_depth", num(*depth as f64)), ("n_prompt", num(n_prompt)), ("n_gen", num(n_gen)), ("avg_ts", num(speed)), ("gpu_info", text("NVIDIA Example 24G"))]);
            [row(512.0, 0.0, 900.0 - i * 100.0), row(0.0, 128.0, if kv == "f16" { 28.0 - i } else { 30.0 - i })]
        });
        Ok(Value::Arr(rows.collect()).write())
    }
    fn endpoint(&self) -> (String, String) {
        ("http://engine.example.com/v1".into(), "example-engine-key".into())
    }
    fn touch_guard(&self) {
        self.note_call(vec![("guard", text("touch")), ("id", text("llamacpp"))]);
    }
    fn register_provider(&self) {
        self.note_call(vec![("registry", text("engine provider"))]);
    }
    fn last_refusal(&self) -> Option<Value> {
        None
    }
    fn side_status(&self) -> Value {
        parse(r#"{"running":false}"#)
    }
    fn side_load(&self, _path: &str) -> Result<String, String> {
        panic!("the recording never loads beside")
    }
    fn side_stop(&self) {}
    fn hardware(&self) -> Hardware {
        let info = parse(
            r#"{"gpus":[{"index":0,"name":"NVIDIA Example 24G","vendor":"nvidia","vramTotal":25769803776,"vramFree":20971520000,"computeCap":8.6},{"index":1,"name":"NVIDIA Example 12G","vendor":"nvidia","vramTotal":12884901888,"vramFree":11534336000,"computeCap":8.6}],"ramTotal":68719476736,"unifiedMemory":false}"#,
        );
        // An unknown NVIDIA card (`gpuBandwidth`).
        Hardware { info, gpu_bandwidth: 300.0 }
    }
    fn platform(&self) -> Value {
        parse(r#"{"platform":"darwin","arch":"arm64","nvidia":true,"vulkan":true,"cpu":"Example CPU 16-Core"}"#)
    }
    fn vulkan_drivers(&self) -> Vec<String> {
        Vec::new()
    }
    fn memory(&self) -> (f64, f64) {
        (48.0 * GB, 64.0 * GB)
    }
    fn free_disk_gb(&self) -> Option<f64> {
        Some(500.0)
    }
    fn now_ms(&self) -> u64 {
        1_000_000
    }
    fn now_iso(&self) -> String {
        "2026-12-28T12:00:00.000Z".into()
    }
    fn paths(&self) -> Paths {
        Paths { models: "ROOT/data/models".into() }
    }
    fn engine_files(&self, _binary: &str) -> Vec<String> {
        vec!["llama-server".into()]
    }
    fn gguf_magic(&self, _path: &str) -> bool {
        false
    }
    fn file_size(&self, _path: &str) -> u64 {
        60 * 1024 * 1024
    }
    fn file_exists(&self, _path: &Path) -> bool {
        false
    }
    fn read_data_file(&self, _name: &str) -> Option<String> {
        None
    }
    fn models_on_computer(&self) -> Vec<FoundModel> {
        let model = |path: &str, size: u64, source: &str| FoundModel {
            path: PathBuf::from(path),
            name: path.split_once("models/").map_or_else(|| base_name(path).to_string(), |p| p.1.to_string()),
            size,
            source: source.into(),
            folder: PathBuf::from("ROOT/data/models/chat"),
            format: ModelFormat::Gguf,
        };
        vec![model(MOE, 10_608, "KesherAI"), model(CHAT, 60 * 1024 * 1024, "KesherAI"), model("ROOT/other-app/example-other-Q4.gguf", 10, "Example app")]
    }
    fn local_models(&self) -> Vec<String> {
        vec![CHAT.into()]
    }
    fn get_json(&self, url: &str) -> Result<(u16, Value), String> {
        self.note_call(vec![("fetch", text(url))]);
        Ok((200, parse(r#"{"tag_name":"b2000","assets":[{"name":"llama-b2000-bin-macos-arm64.tar.gz"}]}"#)))
    }
    fn post_json(&self, url: &str, key: &str, body: &Value, _timeout_ms: u64) -> Result<(u16, Value), String> {
        assert_eq!(key, "example-engine-key");
        self.note_call(vec![("fetch", text(url)), ("body", body.clone())]);
        let answer = if url.ends_with("/completion") {
            r#"{"timings":{"predicted_n":200,"predicted_ms":4000,"prompt_per_second":512.4}}"#
        } else {
            r#"{"choices":[{"message":{"content":"42"}}]}"#
        };
        Ok((200, parse(answer)))
    }
    fn game_running(&self) -> bool {
        false
    }
    fn chats_running(&self) -> bool {
        self.chats_running.get()
    }
    fn record_speed(&self, name: &str, tokens: f64, ms: f64) {
        self.note_call(vec![("speed", text(name)), ("n", num(tokens)), ("ms", num(ms))]);
    }
    fn restart_comfy(&self) -> bool {
        false
    }
    fn harness_state(&self, _name: &str) -> Value {
        parse(r#"{"state":"idle"}"#)
    }
    fn harness_start(&self, _name: &str, _path: &str) -> bool {
        panic!("the recording never starts the test")
    }
    fn service(&self, service: &str) -> Value {
        match service {
            "video" => parse(r#"{"ready":false,"downloading":false}"#),
            "comfyWan" => parse(r#"{"ready":false,"missingGb":9.83}"#),
            "whisper" => parse(r#"{"engine":false,"busy":false,"localPossible":true,"recommended":{"label":"Example small","sizeGb":0.5}}"#),
            "kokoro" => parse(r#"{"ready":false,"busy":false,"sizeMb":350,"voices":[]}"#),
            "semantic" => parse(r#"{"usable":false,"phase":"idle","model":{"name":"Example embed","sizeGb":0.3}}"#),
            "f5Hebrew" => parse(r#"{"installed":false,"phase":"idle","sizeGb":2}"#),
            "imagePending" => Value::Bool(false),
            _ => Value::Null,
        }
    }
    fn skip_setup(&self) -> bool {
        false
    }
    fn start(&self, job: Job) {
        self.jobs.borrow_mut().push(job);
    }
}

fn call(case: &Value) -> Call {
    let url = str_at(case, &["url"]).expect("a url");
    let (path, query) = url.split_once('?').unwrap_or((url, ""));
    let query = query.split('&').filter_map(|p| p.split_once('=')).map(|(k, v)| (k.to_string(), protocol::form_decode(v).expect("a query"))).collect();
    Call { method: str_at(case, &["method"]).expect("a method").into(), path: path.into(), query, body: case.get("body").cloned().unwrap_or(Value::Null), local: case.get("from").is_none() }
}

/// What changed, as the generator's `diff` writes it.
fn diff(a: &Value, b: &Value) -> Option<Value> {
    if a == b {
        return None;
    }
    let (Value::Obj(before), Value::Obj(after)) = (a, b) else { return Some(b.clone()) };
    let mut keys: Vec<&String> = before.iter().map(|m| &m.0).collect();
    keys.extend(after.iter().map(|m| &m.0).filter(|k| a.get(k).is_none()));
    let out = keys.into_iter().filter_map(|k| {
        let d = match (a.get(k), b.get(k)) {
            (Some(_), None) => Some(text("<removed>")),
            (None, after) => after.cloned(),
            (Some(before), Some(after)) => diff(before, after),
        };
        d.map(|d| (k.clone(), d))
    });
    Some(Value::Obj(out.collect()))
}

fn play(host: &Fake, state: &State, part: &str) -> usize {
    let line = RECORDING.lines().map(parse).find(|l| str_at(l, &["part"]) == Some(part)).expect("the group");
    let cases = list(line.get("cases"));
    for case in cases {
        let why = str_at(case, &["why"]).expect("why");
        // What the recording changes between requests.
        match why {
            "the router needs the engine first" => host.change_state("binaryPath", Some(Value::Null)),
            "stop by hand" => host.change_state("binaryPath", Some(text("ROOT/data/engines/llama/llama-server"))),
            "no update while busy" | "speed test while busy" => *host.busy_job.borrow_mut() = Some(parse(r#"{"phase":"loading","message":"made-up step"}"#)),
            "nothing to skip" | "model test: outside" => *host.busy_job.borrow_mut() = None,
            "no calibration while a chat answers" => host.chats_running.set(true),
            "calibration: not a GGUF file" => host.chats_running.set(false),
            _ => {}
        }
        let before = host.config();
        host.log.borrow_mut().clear();
        let (status, reply) = answer(host, state, &call(case)).unwrap_or_else(|| panic!("{why}: left to the app"));
        let reply = reply.write();
        loop {
            let jobs = std::mem::take(&mut *host.jobs.borrow_mut());
            if jobs.is_empty() {
                break;
            }
            for job in jobs {
                // The host's own jobs (`false`) leave no call in the recording.
                run(host, state, &job);
            }
        }
        let expected = |key: &str| case.get(key).map(Value::write);
        assert_eq!(Some(status.to_string()), expected("status"), "{why}: {reply}");
        assert_eq!(Some(reply), expected("answer"), "{why}");
        assert_eq!(diff(&before, &host.config()).map(|d| d.write()), expected("changed"), "{why}");
        let calls = std::mem::take(&mut *host.log.borrow_mut());
        assert_eq!((!calls.is_empty()).then(|| Value::Arr(calls).write()), expected("calls"), "{why}");
    }
    cases.len()
}

/// One run of both groups: the settings group starts where the engine group left the computer, as recorded.
#[test]
fn the_engine_and_model_routes_answer_as_recorded() {
    let host = Fake::new();
    let state = State::default();
    assert_eq!(play(&host, &state, "engine"), 33);
    assert!(play(&host, &state, "settings") > 40);
}

#[test]
fn a_job_of_the_hosts_is_left_to_it() {
    let host = Fake::new();
    let state = State::default();
    let ask = |url: &str, body: &str| {
        let case = obj(vec![("method", text("POST")), ("url", text(url)), ("body", parse(body))]);
        answer(&host, &state, &call(&case)).map(|r| r.0)
    };
    assert_eq!(ask("/api/models/setup", r#"{"ids":["qwen3-4b"]}"#), Some(202));
    assert_eq!(ask("/api/models/setup/media/image", "{}"), None);
    let jobs = std::mem::take(&mut *host.jobs.borrow_mut());
    assert!(matches!(jobs.as_slice(), [Job::SetUp { models, settings: None }] if models.len() == 1));
    assert!(!run(&host, &state, &jobs[0]));
}
