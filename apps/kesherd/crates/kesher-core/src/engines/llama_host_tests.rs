//! A model loads, answers and unloads through the routes' own logic, over the made-up engine.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use super::*;
use crate::engines::llama_server::fake::FakeEngine;
use crate::port::llama_routes::{answer, run, Call, Reply, State};

struct Config(Mutex<Value>);

fn put(value: Value, path: &[&str], member: Option<Value>) -> Value {
    let Some((key, rest)) = path.split_first() else { return value };
    let mut members = match value {
        Value::Obj(members) => members,
        _ => Vec::new(),
    };
    let at = members.iter().position(|(k, _)| k == key);
    let old = at.map(|i| members.remove(i).1);
    let new = if rest.is_empty() { member } else { Some(put(old.unwrap_or(Value::Null), rest, member)) };
    if let Some(new) = new {
        members.push((key.to_string(), new));
    }
    Value::Obj(members)
}

impl Settings for Config {
    fn read(&self) -> Value {
        self.0.lock().unwrap().clone()
    }
    fn set(&self, path: &[&str], value: Option<Value>) {
        let mut held = self.0.lock().unwrap();
        *held = put(held.clone(), path, value);
    }
    fn save(&self) {}
}

#[derive(Default)]
struct Pc {
    hour: AtomicU32,
    game: AtomicBool,
}

impl Computer for Pc {
    fn hardware(&self) -> Hardware {
        Hardware { info: Value::Obj(Vec::new()), gpu_bandwidth: 0.0 }
    }
    fn platform(&self) -> Value {
        Value::Null
    }
    fn vulkan_drivers(&self) -> Vec<String> {
        Vec::new()
    }
    fn memory(&self) -> (f64, f64) {
        (0.0, 0.0)
    }
    fn free_disk_gb(&self) -> Option<f64> {
        None
    }
    fn now_ms(&self) -> u64 {
        1000
    }
    fn now_iso(&self) -> String {
        String::new()
    }
    fn hour(&self) -> u32 {
        self.hour.load(Ordering::SeqCst)
    }
    fn models_on_computer(&self) -> Vec<FoundModel> {
        Vec::new()
    }
    fn local_models(&self) -> Vec<String> {
        Vec::new()
    }
}

impl AppServices for Pc {
    fn catalog(&self) -> Value {
        Value::Null
    }
    fn heavy_turn(&self, _name: &(String, String)) -> Result<Box<dyn Send>, String> {
        Ok(Box::new(()))
    }
    fn register_provider(&self) {}
    fn touch_guard(&self) {}
    fn fit_preview(&self, _path: &str) -> Result<Value, String> {
        unreachable!()
    }
    fn bench(&self, _path: &str, _kv: &str, _depths: &[u64], _stop: &AtomicBool) -> Result<String, (String, bool)> {
        unreachable!()
    }
    fn get_json(&self, _url: &str) -> Result<(u16, Value), String> {
        unreachable!()
    }
    fn game_running(&self) -> bool {
        self.game.load(Ordering::SeqCst)
    }
    fn chats_running(&self) -> bool {
        false
    }
    fn record_speed(&self, _name: &str, _tokens: f64, _ms: f64) {}
    fn restart_comfy(&self) -> bool {
        false
    }
    fn harness_state(&self, _name: &str) -> Value {
        Value::Null
    }
    fn harness_start(&self, _name: &str, _path: &str) -> bool {
        unreachable!()
    }
    fn service(&self, _service: &str) -> Value {
        Value::Null
    }
    fn skip_setup(&self) -> bool {
        false
    }
    fn start(&self, _job: Job) {}
}

struct Setup {
    top: PathBuf,
    fake: Arc<FakeEngine>,
    pc: Arc<Pc>,
    host: LlamaHost,
    state: State,
}

impl Setup {
    fn new(name: &str) -> Setup {
        let top = std::env::temp_dir().join(format!("kesher-llama-host-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        for folder in ["app/models", "outside"] {
            fs::create_dir_all(top.join(folder)).unwrap();
            fs::write(top.join(folder).join("m.gguf"), "made up").unwrap();
        }
        fs::write(top.join("llama-server"), "made up").unwrap();
        let config = format!(r#"{{"engines":{{"llamaServerPath":{},"parallel":2}}}}"#, Value::text(top.join("llama-server").to_str().unwrap()).write());
        let settings = Arc::new(Config(Mutex::new(Value::parse(&config).unwrap())));
        let (fake, pc) = (Arc::new(FakeEngine::default()), Arc::new(Pc::default()));
        let host = LlamaHost::new(top.join("app"), LlamaServer::new(fake.clone()), LlamaServer::new(fake.clone()), settings, pc.clone(), pc.clone());
        Setup { top, fake, pc, host, state: State::default() }
    }

    fn model(&self, folder: &str) -> String {
        self.top.join(folder).join("m.gguf").to_str().unwrap().to_string()
    }

    fn ask(&self, method: &str, path: &str, body: Value) -> Reply {
        let call = Call { method: method.into(), path: path.into(), query: Vec::new(), body, local: true };
        answer(&self.host, &self.state, &call).expect("a route of the engine")
    }

    fn load(&self, folder: &str) -> Reply {
        self.ask("POST", "/api/engines/llamacpp/load", Value::Obj(vec![("modelPath".into(), Value::text(self.model(folder)))]))
    }

    fn setting(&self, path: &[&str]) -> Option<String> {
        path.iter().try_fold(self.host.config(), |v, k| v.get(k).cloned()).map(|v| v.write())
    }
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.top);
    }
}

#[test]
fn a_model_loads_answers_and_unloads() {
    let s = Setup::new("round");
    let (status, loaded) = s.load("app/models");
    assert_eq!(status, 200, "{}", loaded.write());
    assert_eq!(loaded.get("modelId").and_then(Value::as_str), Some("llamacpp/m"));
    assert_eq!(loaded.get("running"), Some(&Value::Bool(true)));
    assert_eq!(s.setting(&["activeModels", "chat"]).as_deref(), Some(r#""llamacpp/m""#));
    assert!(s.fake.starts.lock().unwrap()[0].windows(2).any(|w| w == ["-np", "2"]));

    let (url, key) = s.host.endpoint();
    let (status, said) = s.host.post_json(&format!("{url}/chat/completions"), &key, &Value::Obj(Vec::new()), 5000).unwrap();
    assert!(status == 200 && said.write().contains("42"));

    let (status, stopped) = s.ask("POST", "/api/engines/llamacpp/stop", Value::Null);
    assert_eq!((status, stopped.get("running")), (200, Some(&Value::Bool(false))));
    assert_eq!(s.fake.running(), 0);
    assert_eq!(s.setting(&["engines", "lastUnloaded"]).as_deref(), Some("true"));
    assert_eq!(fs::read_to_string(s.model("app/models")).unwrap(), "made up");
}

#[test]
fn a_file_outside_the_model_folders_starts_nothing() {
    let s = Setup::new("outside");
    assert_eq!(s.load("outside").0, 400);
    // A reload or a calibration comes without the route's check.
    assert!(s.host.load(&s.model("outside"), "settings", None).is_err());
    assert!(s.fake.starts.lock().unwrap().is_empty());
}

#[test]
fn the_load_rules_hold() {
    let s = Setup::new("rules");
    let model = s.model("app/models");
    s.pc.hour.store(12, Ordering::SeqCst);
    assert!(s.host.load(&model, "request", None).unwrap_err().contains("by day"));
    s.pc.hour.store(2, Ordering::SeqCst);
    s.pc.game.store(true, Ordering::SeqCst);
    assert!(s.host.load(&model, "startup", None).unwrap_err().contains("game running"));
    assert!(s.host.status().get("lastRefusal").is_some());
    assert!(s.fake.starts.lock().unwrap().is_empty());
    // The user's own act loads.
    s.host.load(&model, "chosen", None).unwrap();
}

#[test]
fn the_engine_key_goes_to_this_computer_only() {
    let s = Setup::new("key");
    for url in ["http://example.com/v1/x", "https://127.0.0.1:1/x"] {
        assert!(s.host.post_json(url, "made-up", &Value::Null, 1000).is_err(), "{url}");
    }
}

#[test]
fn a_reload_job_is_held_to_the_same_folders() {
    let s = Setup::new("reload");
    assert!(run(&s.host, &s.state, &Job::Reload(s.model("outside"))));
    let job = s.host.status().get("job").expect("the failure").write();
    assert!(job.contains("error") && s.fake.starts.lock().unwrap().is_empty(), "{job}");
    assert!(run(&s.host, &s.state, &Job::Reload(s.model("app/models"))));
    assert_eq!(s.fake.running(), 1);
    assert!(s.host.status().get("job").is_none());
}

#[test]
fn what_a_load_changes_waits_for_the_app() {
    let s = Setup::new("outbox");
    let app = s.top.join("app");
    let program = Value::text(s.top.join("llama-server").to_str().unwrap()).write();
    fs::write(app.join("config.json"), format!(r#"{{"engines":{{"llamaServerPath":{program}}}}}"#)).unwrap();
    let settings = Arc::new(crate::engines::model_settings::ModelSettings::new(&app));
    let host = LlamaHost::new(app, LlamaServer::new(s.fake.clone()), LlamaServer::new(s.fake.clone()), settings.clone(), s.pc.clone(), s.pc.clone());
    let call = Call { method: "POST".into(), path: "/api/engines/llamacpp/load".into(), query: Vec::new(), body: Value::Obj(vec![("modelPath".into(), Value::text(s.model("app/models")))]), local: true };
    assert_eq!(answer(&host, &State::default(), &call).unwrap().0, 200);
    let waiting = settings.waiting().write();
    assert!(waiting.contains("lastModel") && waiting.contains("llamacpp/m"), "{waiting}");
}

#[test]
fn a_model_beside_the_main_one_loads_and_unloads() {
    let s = Setup::new("beside");
    fs::write(s.top.join("app/models/small.gguf"), "made up").unwrap();
    assert_eq!(s.load("app/models").0, 200);
    let small = s.top.join("app/models/small.gguf").to_str().unwrap().to_string();
    let body = |path: &str| Value::Obj(vec![("modelPath".into(), Value::text(path))]);
    assert_eq!(s.ask("POST", "/api/engines/beside/load", body(&s.model("app/models"))).0, 400);
    assert_eq!(s.ask("POST", "/api/engines/beside/load", body(&s.model("outside"))).0, 400);
    // A request's load: refused by day.
    s.pc.hour.store(12, Ordering::SeqCst);
    assert_eq!(s.ask("POST", "/api/engines/beside/load", body(&small)).0, 500);
    s.pc.hour.store(2, Ordering::SeqCst);
    let (status, said) = s.ask("POST", "/api/engines/beside/load", body(&small));
    assert_eq!((status, said.get("modelId").and_then(Value::as_str)), (200, Some("llamacpp-beside/small")));
    assert_eq!(s.fake.running(), 2);
    let (_, side) = s.ask("POST", "/api/engines/beside/stop", Value::Null);
    assert_eq!((side.write().as_str(), s.fake.running()), (r#"{"running":false}"#, 1));
    // The side model is never remembered.
    assert!(s.setting(&["engines", "lastModel"]).unwrap().contains("m.gguf"));
}
