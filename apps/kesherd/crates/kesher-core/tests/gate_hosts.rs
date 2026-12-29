//! TO-07 against the app: replays `fixtures/gate-hosts.jsonl` (tools/identity/fixtures/gate-hosts.ts) over the same
//! stand-ins, then runs the gate's own steps through these hosts with a scripted model. Made-up data only; no model is
//! loaded and no program runs, and the only files are in a temporary folder of each test.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kesher_core::engines::heavy::Label;
use kesher_core::gate::front::{Gate, GateHost, ModelState};
use kesher_core::gate::plans::{PlanStore, Plans};
use kesher_core::gate::runner::{Pc, PlanChat, When};
use kesher_core::gate_hosts::{ChatModelRow, ChatPort, FileStore, GateApp, GateModel, GuardNow, Host, HostPc, HostPlanChat, Machine, MediaOut, PoolNow, SharedHeavy, Switches};
use kesher_core::gate_plan::{ManifestEntry, PlanStep};
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/gate-hosts.jsonl");

fn lines(part: &str) -> Vec<Value> {
    let all: Vec<Value> = FIXTURE.lines().map(|l| Value::parse(l).expect("json")).filter(|v| v.get("part").and_then(Value::as_str) == Some(part)).collect();
    assert!(!all.is_empty(), "{part}");
    all
}

/// A member, or null.
fn at(v: &Value, key: &str) -> Value {
    v.get(key).cloned().unwrap_or(Value::Null)
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn flag(v: &Value, key: &str, or: bool) -> bool {
    match v.get(key) {
        Some(Value::Bool(b)) => *b,
        _ => or,
    }
}

fn items(v: &Value) -> Vec<Value> {
    match v {
        Value::Arr(all) => all.clone(),
        _ => Vec::new(),
    }
}

fn texts(v: &Value, key: &str) -> Vec<String> {
    items(&at(v, key)).iter().filter_map(|t| t.as_str().map(str::to_string)).collect()
}

fn s(text: &str) -> Value {
    Value::text(text)
}

fn arr(all: impl IntoIterator<Item = Value>) -> Value {
    Value::Arr(all.into_iter().collect())
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn ok_or_error(got: Result<Value, String>) -> Value {
    match got {
        Ok(v) => obj(vec![("ok", v)]),
        Err(e) => obj(vec![("error", s(&e))]),
    }
}

/// A folder of this test's own, removed when it ends.
struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Folder {
        let dir = std::env::temp_dir().join(format!("kesherd-gate-hosts-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Folder(dir)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

type Log = Arc<Mutex<Vec<Value>>>;

struct App {
    options: Value,
}

impl GateApp for App {
    fn switches(&self) -> Switches {
        let o = &self.options;
        Switches { on: flag(o, "on", true), translate: flag(o, "translate", true), keep_loaded: flag(o, "keep", false) }
    }
    fn translate(&self, sentence: &str) -> Option<Result<String, String>> {
        (self.options.get("translator") != Some(&Value::Null)).then(|| Ok(format!("he:{sentence}")))
    }
    fn now_text(&self) -> String {
        "Mon Jan 01 2035 09:00:00 (example)".to_string()
    }
    fn now_ms(&self) -> u64 {
        36
    }
    fn log(&self, _line: &str) {}
}

struct Model {
    options: Value,
    answers: Mutex<VecDeque<String>>,
    calls: Log,
}

impl Model {
    fn new(options: Value, answers: &[&str]) -> Arc<Model> {
        Arc::new(Model { options, answers: Mutex::new(answers.iter().map(|a| a.to_string()).collect()), calls: Log::default() })
    }
}

impl GateModel for Model {
    fn enabled(&self) -> bool {
        flag(&self.options, "enabled", true)
    }
    fn has_model(&self) -> bool {
        self.options.get("role") != Some(&Value::Null)
    }
    fn file(&self) -> Option<String> {
        (self.options.get("file") != Some(&Value::Null)).then(|| "example-small.Q4.GGUF".to_string())
    }
    fn pool(&self) -> PoolNow {
        let o = &self.options;
        PoolNow { stopped: flag(o, "stopped", false), keeps_gate: texts(o, "keeps").iter().any(|k| k == "gate"), paused: text(o, "throttle").as_deref() == Some("pause") }
    }
    fn state(&self) -> ModelState {
        match text(&self.options, "state").as_deref() {
            Some("busy") => ModelState::Busy,
            Some("unloaded") => ModelState::Unloaded,
            _ => ModelState::Ready,
        }
    }
    fn load(&self) -> Result<(), String> {
        self.calls.lock().unwrap().push(arr([s("warm"), s("gate")]));
        Ok(())
    }
    fn complete(&self, system: &str, user: &str, schema: &Value, max_tokens: u32, _stop: &AtomicBool) -> Result<String, String> {
        let message = |role: &str, content: &str| obj(vec![("role", s(role)), ("content", s(content))]);
        let options = obj(vec![("temperature", Value::number(0.0)), ("maxTokens", Value::number(max_tokens.into())), ("schema", schema.clone())]);
        self.calls.lock().unwrap().push(arr([s("complete"), s("gate"), arr([message("system", system), message("user", user)]), options]));
        Ok(self.answers.lock().unwrap().pop_front().unwrap_or_else(|| "{}".to_string()))
    }
}

fn warm(host: &Host, needed: bool) -> Value {
    let (tell, told) = channel();
    host.warm(needed, Box::new(move |got| tell.send(got).unwrap()));
    ok_or_error(told.recv_timeout(Duration::from_secs(10)).unwrap().map(Value::Bool))
}

#[test]
fn the_model_side_is_as_recorded() {
    for case in lines("model") {
        let (why, options) = (at(&case, "why").write(), at(&case, "options"));
        let model = Model::new(options.clone(), &[]);
        let host = Host::new(Arc::new(App { options }), model.clone());
        let ask = host.ask(false);
        assert_eq!(Value::Bool(ask.is_some()), at(&case, "ask"), "{why}");
        assert_eq!(Value::Bool(host.ask(true).is_some()), at(&case, "askForced"), "{why}");
        assert_eq!(Value::Bool(host.paused()), at(&case, "paused"), "{why}");
        assert_eq!(host.model_name().map_or(Value::Null, Value::Str), at(&case, "name"), "{why}");
        assert_eq!(s(&host.model_id()), at(&case, "id"), "{why}");
        let state = match host.model_state() {
            ModelState::Ready => "ready",
            ModelState::Busy => "busy",
            ModelState::Unloaded => "unloaded",
        };
        assert_eq!(s(state), at(&case, "state"), "{why}");
        let schema = obj(vec![("type", s("object"))]);
        let asked = ask.map_or(Value::Null, |a| ok_or_error(a.ask("system", "user", &schema, false, &AtomicBool::new(false)).map(Value::Str)));
        assert_eq!(asked, at(&case, "asked"), "{why}");
        assert_eq!(warm(&host, false), at(&case, "warmUp"), "{why}");
        assert_eq!(warm(&host, true), at(&case, "warmNeeded"), "{why}");
        let translated = ok_or_error(host.translate("Hello.").expect("always answers").map(Value::Str));
        assert_eq!(translated, at(&case, "translated"), "{why}");
        assert_eq!(arr(model.calls.lock().unwrap().clone()).write(), at(&case, "calls").write(), "{why}");
    }
}

#[derive(Default)]
struct Box1 {
    apps: Vec<String>,
    guard: Mutex<GuardNow>,
    engine: Option<String>,
    calls: Log,
}

impl Machine for Box1 {
    fn heavy_apps(&self) -> Vec<String> {
        self.apps.clone()
    }
    fn guard(&self) -> GuardNow {
        self.guard.lock().unwrap().clone()
    }
    fn engine_file(&self) -> Option<String> {
        self.engine.clone()
    }
    fn unload_loaded(&self) {
        self.calls.lock().unwrap().push(arr([s("unloadLoaded")]));
    }
    fn unload_provider(&self, id: &str) {
        self.calls.lock().unwrap().push(arr([s("unload"), s(id)]));
    }
    fn now_ms(&self) -> u64 {
        1_000
    }
}

#[test]
fn the_pc_side_is_as_recorded() {
    let folder = Folder::new("pc");
    std::fs::write(folder.0.join("example-7b.Q4_K_M.gguf"), vec![0u8; 3 * 1024 * 1024]).unwrap();
    for case in lines("pc") {
        let (why, o) = (at(&case, "why").write(), at(&case, "options"));
        let engine = at(&o, "engine");
        let guard = GuardNow {
            standby: o.get("standby").is_some(),
            cooling: flag(&o, "cooling", false),
            paused: flag(&o, "paused", false),
            system_hold: text(&o, "hold"),
            system_hold_he: text(&o, "holdHe"),
            cards: items(&at(&o, "cards")).iter().map(|c| (num(c, "memTotal").unwrap(), num(c, "memUsed").unwrap())).collect(),
        };
        let file = text(&engine, "modelPath").filter(|_| flag(&engine, "running", false)).map(|p| p.replace("<temp>", &folder.0.to_string_lossy()));
        let machine = Arc::new(Box1 { apps: texts(&o, "apps"), guard: Mutex::new(guard), engine: file, calls: Log::default() });
        let pc = HostPc::new(machine.clone(), Arc::default());
        let busy = pc.busy().map_or(Value::Null, |b| {
            let mut out = vec![("he", s(&b.text.he)), ("en", s(&b.text.en))];
            out.extend(b.soft.then_some(("soft", Value::Bool(true))));
            obj(out)
        });
        assert_eq!(busy.write(), at(&case, "busy").write(), "{why}");
        assert_eq!(pc.free_vram_mb(), num(&case, "free"), "{why}");
        assert!((pc.own_vram_mb() - num(&case, "own").unwrap()).abs() < 1e-9, "{why}");
        pc.free_own();
        pc.unload_media();
        pc.unload_main();
        assert_eq!(arr(machine.calls.lock().unwrap().clone()).write(), at(&case, "calls").write(), "{why}");
    }
}

struct Chat {
    options: Value,
    log: Log,
}

impl Chat {
    fn new(options: Value) -> Arc<Chat> {
        Arc::new(Chat { options, log: Log::default() })
    }
    fn note(&self, entry: impl IntoIterator<Item = Value>) {
        self.log.lock().unwrap().push(arr(entry));
    }
}

impl ChatPort for Chat {
    fn chat_id(&self) -> String {
        "c1".to_string()
    }
    fn models(&self) -> Result<Vec<ChatModelRow>, String> {
        Ok(items(&at(&self.options, "rows")).iter().map(|r| ChatModelRow { name: text(r, "name").unwrap(), path: text(r, "path"), load_sec: num(r, "loadSec"), loaded: flag(r, "loaded", false) }).collect())
    }
    fn files(&self) -> Result<Vec<(String, f64)>, String> {
        Ok(items(&at(&self.options, "files")).iter().map(|f| (text(f, "path").unwrap(), num(f, "sizeGiB").unwrap())).collect())
    }
    fn tools(&self) -> Vec<String> {
        texts(&self.options, "tools")
    }
    fn context_tokens(&self) -> f64 {
        num(&self.options, "ctx").unwrap_or(8192.0)
    }
    fn title(&self) -> Option<String> {
        text(&self.options, "title")
    }
    fn load(&self, path: &str, title: &str, _stop: &AtomicBool) -> Result<String, String> {
        self.note([s("load"), s(path), s(title)]);
        Ok("engine/loaded".to_string())
    }
    fn run_media(&self, tool: &str, prompt: &str, _stop: &AtomicBool) -> Result<MediaOut, String> {
        self.note([s("tool"), s(tool), obj(vec![("prompt", s(prompt))]), s(prompt)]);
        let out = self.options.get("out").cloned().unwrap_or_else(|| obj(vec![("output", s("made")), ("assetIds", arr([s("a1")]))]));
        Ok(MediaOut { asset_ids: texts(&out, "assetIds"), video_ids: texts(&out, "videoIds"), audio_ids: texts(&out, "audioIds"), output: text(&out, "output").unwrap_or_default() })
    }
    fn session_model(&self) -> Option<String> {
        (self.options.get("session") != Some(&Value::Null)).then(|| "example/chat".to_string())
    }
    fn active_model(&self) -> Option<String> {
        text(&self.options, "active")
    }
    fn turn(&self, model_id: &str, content: &str, _stop: &AtomicBool) -> Result<String, String> {
        self.note([s("turn"), s(model_id), arr([obj(vec![("role", s("user")), ("content", s(content))])])]);
        Ok(text(&self.options, "answer").unwrap_or_else(|| "done".to_string()))
    }
    fn show(&self, event: Value) {
        self.note([s("event"), event]);
    }
}

fn step_of(v: &Value) -> PlanStep {
    PlanStep { id: text(v, "id").unwrap(), kind: text(v, "kind").unwrap(), model: text(v, "model").unwrap(), input: text(v, "input").unwrap(), depends_on: texts(v, "dependsOn"), est_sec: num(v, "estSec").unwrap() }
}

#[test]
fn a_plans_chat_is_as_recorded() {
    let never = AtomicBool::new(false);
    for case in lines("chat") {
        let why = text(&case, "why").unwrap();
        let chat = Chat::new(at(&case, "options"));
        let host = HostPlanChat::new(chat.clone());
        if why == "manifest" {
            assert_eq!(arr(host.manifest().iter().map(ManifestEntry::to_value)).write(), at(&case, "got").write());
            continue;
        }
        let got = ok_or_error(host.run_step(&step_of(&at(&case, "step")), &at(&case, "inputs"), &never));
        assert_eq!(got.write(), at(&case, "got").write(), "{why}");
        assert_eq!(arr(chat.log.lock().unwrap().clone()).write(), at(&case, "log").write(), "{why}");
    }
    for case in lines("load") {
        let chat = Chat::new(at(&case, "options"));
        let host = HostPlanChat::new(chat.clone());
        let entry = ManifestEntry { name: "example-7b-q4".to_string(), path: Some("/models/example-7b-q4.gguf".to_string()), ..ManifestEntry::default() };
        host.load(&entry, &never).unwrap();
        let step = PlanStep { id: "s2".to_string(), kind: "chat".to_string(), model: entry.name.clone(), input: "a red kite".to_string(), depends_on: Vec::new(), est_sec: 5.0 };
        host.run_step(&step, &obj(Vec::new()), &never).unwrap();
        let update = obj(vec![("phase", s("running")), ("stepId", s("s2")), ("step", Value::number(1.0)), ("total", Value::number(2.0))]);
        host.emit("p1", update, kesher_core::gate_plan::GateText { he: "שלב".to_string(), en: "Step".to_string() });
        assert_eq!(arr(chat.log.lock().unwrap().clone()).write(), at(&case, "log").write(), "{}", at(&case, "why").write());
    }
}

#[test]
fn the_file_of_scheduled_steps_is_written_as_the_app_writes_it() {
    let folder = Folder::new("store");
    let file = folder.0.join("gate-scheduled.json");
    let store = FileStore::new(file.clone());
    assert!(store.load().is_empty());
    for case in lines("store") {
        let why = at(&case, "why").write();
        store.save(items(&at(&case, "items")));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), text(&case, "text").unwrap(), "{why}");
        assert_eq!(store.load().len(), items(&at(&case, "items")).len().min(50), "{why}");
    }
    for damaged in ["{", "{\"planId\":\"p1\"}", ""] {
        std::fs::write(&file, damaged).unwrap();
        assert!(store.load().is_empty(), "{damaged}");
    }
}

fn until(what: &str, done: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < end, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn label(name: &str) -> Label {
    Label { en: name.to_string(), he: name.to_string() }
}

#[test]
fn one_heavy_job_at_a_time() {
    let heavy = Arc::new(SharedHeavy::default());
    let running = Arc::new(AtomicUsize::new(0));
    let release = Arc::new(AtomicBool::new(false));
    let threads: Vec<_> = (0..3)
        .map(|_| {
            let (heavy, running, release) = (heavy.clone(), running.clone(), release.clone());
            std::thread::spawn(move || {
                heavy.run(label("job"), 1, || {
                    assert_eq!(running.fetch_add(1, SeqCst), 0);
                    // A job the running one starts needs no turn of its own.
                    heavy.run(label("inner"), 1, || Ok(()))?;
                    until("release", || release.load(SeqCst));
                    running.fetch_sub(1, SeqCst);
                    Ok(())
                })
            })
        })
        .collect();
    until("two waiting", || heavy.waiting() == 2);
    release.store(true, SeqCst);
    threads.into_iter().for_each(|t| assert_eq!(t.join().unwrap(), Ok(())));
    heavy.set_pressure(Some(label("The computer is low on memory")));
    assert_eq!(heavy.run(label("job"), 2, || Ok(())), Err("The computer is low on memory".to_string()));
    heavy.set_pressure(None);
    assert_eq!(heavy.run(label("job"), 3, || Ok(1)), Ok(1));
}

#[test]
fn the_gates_steps_run_through_the_hosts_with_a_scripted_model() {
    let folder = Folder::new("plan");
    let file = folder.0.join("gate-scheduled.json");
    let plan = r#"{"steps":[{"id":"s1","kind":"chat","model":"example-7b-q4","input":"name a kite","dependsOn":[]},{"id":"s2","kind":"image","model":"image","input":"draw the kite","dependsOn":["s1"]}]}"#;
    let model = Model::new(obj(Vec::new()), &[r#"{"route":"plan"}"#, plan]);
    let gate = Gate::new(Arc::new(Host::new(Arc::new(App { options: obj(Vec::new()) }), model.clone())));
    let request = "write a name for a kite, then draw a picture of it";
    assert_eq!(gate.decide(request, false, false, None).route, "plan");

    let rows = arr([obj(vec![("name", s("example-7b-q4")), ("path", s("/models/example-7b-q4.gguf")), ("loaded", Value::Bool(false))])]);
    let files = arr([obj(vec![("path", s("/models/example-7b-q4.gguf")), ("sizeGiB", Value::number(4.0))])]);
    let chat = Chat::new(obj(vec![("rows", rows), ("files", files), ("tools", arr([s("generate_image")])), ("answer", s("Sky"))]));
    let machine = Arc::new(Box1::default());
    machine.guard.lock().unwrap().paused = true;
    let store = Arc::new(FileStore::new(file.clone()));
    let plans = Plans::new(Arc::new(HostPc::new(machine.clone(), Arc::default())), Some(store.clone()), Duration::ZERO);
    let ask = gate_ask(&model);
    plans.plan(ask, request, "p1", Arc::new(HostPlanChat::new(chat.clone())), None).unwrap();
    assert!(plans.begin("p1"));

    // A busy PC: nothing runs until the user picks, and a scheduled step is kept in the app's file.
    let shown = || chat.log.lock().unwrap().iter().filter_map(|e| items(e).get(1).and_then(|v| text(v, "phase"))).collect::<Vec<_>>();
    until("paused", || shown().iter().any(|p| p == "paused"));
    assert!(!chat.log.lock().unwrap().iter().any(|e| items(e)[0] != s("event")));
    assert!(plans.schedule("c1", "p1", When::Free));
    until("saved", || store.load().len() == 1);
    assert!(std::fs::read_to_string(&file).unwrap().contains("\"afterFree\": true"));

    machine.guard.lock().unwrap().paused = false;
    assert!(plans.wait_free("c1", "p1"));
    until("done", || shown().iter().any(|p| p == "done"));
    until("cleared", || store.load().is_empty());
    let log = chat.log.lock().unwrap().clone();
    let did: Vec<String> = log.iter().map(|e| items(e)[0].as_str().unwrap().to_string()).filter(|k| k != "event").collect();
    assert_eq!(did, ["load", "turn", "tool"]);
    let turn = log.iter().find(|e| items(e)[0] == s("turn")).unwrap();
    assert_eq!(items(turn)[1], s("engine/loaded"));
    assert!(machine.calls.lock().unwrap().contains(&arr([s("unload"), s("comfyui")])));
}

fn gate_ask(model: &Arc<Model>) -> Arc<dyn kesher_core::gate_plan::AskJson> {
    Host::new(Arc::new(App { options: obj(Vec::new()) }), model.clone()).ask(false).unwrap()
}
