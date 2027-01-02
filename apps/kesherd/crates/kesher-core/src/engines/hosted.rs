//! The engines kesherd runs for the app: the llama.cpp host and the on-demand factory, every one of them asking the
//! app's key, with the settings outbox. Made when the app first asks (`port/models_engines.rs`).
//!
//! [`Services`] is what kesherd has of the app: nothing. What needs the app (the catalog, downloads, speed tests, the
//! model test, ComfyUI) answers "not here", and the routes that need it are not mounted. The heavy-job gate and the
//! game signal are the app's: a load says them ([`Hosted::load`]), and without that a big model is not loaded and a
//! game counts as running.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use crate::engines::app_key::AppKey;
use crate::engines::engine_args::Files;
use crate::engines::llama_factory::{LoadGate, ServerFactory};
use crate::engines::llama_host::{AppServices, Computer, LlamaHost, Settings};
use crate::engines::llama_server::{Launch, LlamaServer};
use crate::engines::model_settings::ModelSettings;
use crate::json::Value;
use crate::port::llama_routes::{self, load_as, Call, Job, Reply, State};

/// What a load says of the app that only the app knows.
#[derive(Default)]
struct Services {
    /// The app holds its heavy-job gate for the load under way.
    gate_held: AtomicBool,
    /// The app said no game runs, for the load under way.
    no_game: AtomicBool,
}

impl AppServices for Services {
    fn catalog(&self) -> Value {
        Value::Null
    }
    fn heavy_turn(&self, name: &(String, String)) -> Result<Box<dyn Send>, String> {
        if self.gate_held.load(Ordering::SeqCst) {
            Ok(Box::new(()))
        } else {
            Err(format!("{}: a big model is loaded from KesherAI, which waits for its other big jobs.", name.0))
        }
    }
    /// The app registers the engine from its state.
    fn register_provider(&self) {}
    fn touch_guard(&self) {}
    fn fit_preview(&self, _path: &str) -> Result<Value, String> {
        Err("not in the new engine yet".into())
    }
    fn bench(&self, _path: &str, _kv: &str, _depths: &[u64], _stop: &AtomicBool) -> Result<String, (String, bool)> {
        Err(("not in the new engine yet".into(), true))
    }
    fn get_json(&self, _url: &str) -> Result<(u16, Value), String> {
        Err("not in the new engine yet".into())
    }
    fn game_running(&self) -> bool {
        !self.no_game.load(Ordering::SeqCst)
    }
    fn chats_running(&self) -> bool {
        true
    }
    fn record_speed(&self, _name: &str, _tokens: f64, _ms: f64) {}
    fn restart_comfy(&self) -> bool {
        false
    }
    fn harness_state(&self, _name: &str) -> Value {
        Value::Null
    }
    fn harness_start(&self, _name: &str, _path: &str) -> bool {
        false
    }
    fn service(&self, _service: &str) -> Value {
        Value::Null
    }
    fn skip_setup(&self) -> bool {
        false
    }
    fn start(&self, _job: Job) {}
}

pub(crate) struct Hosted {
    pub key: Arc<AppKey>,
    pub settings: Arc<ModelSettings>,
    pub host: LlamaHost,
    pub state: State,
    services: Arc<Services>,
    on_demand: ServerFactory,
    /// One load at a time, so what the app said of it belongs to it.
    loading: Mutex<()>,
}

/// The load gate of the on-demand engines: nothing loads by itself until the app can say whether it may.
fn closed_gate() -> LoadGate {
    Arc::new(|_| Err("The new engine does not load this model yet.".into()))
}

impl Hosted {
    /// For the app whose data folder is `app`.
    pub(crate) fn new(app: &Path, launch: Arc<dyn Launch>, computer: Arc<dyn Computer>) -> Self {
        let key = Arc::new(AppKey::default());
        let settings = Arc::new(ModelSettings::new(app));
        let services = Arc::new(Services::default());
        let server = || LlamaServer::new(launch.clone()).with_app_key(key.clone());
        let host = LlamaHost::new(app.to_path_buf(), server(), server(), settings.clone(), computer, services.clone());
        let models = crate::download::root_folder(app, "models").unwrap_or_default();
        let files = Files { models: crate::models_owner::model_folders(&settings.read(), models), slots: None::<PathBuf> };
        let on_demand = ServerFactory::new(launch.clone(), closed_gate(), files).with_app_key(key.clone());
        Hosted { key, settings, host, state: State::default(), services, on_demand, loading: Mutex::new(()) }
    }

    /// A load the app asked for: `kind` says why, `no_game` that no game runs. The app holds its heavy-job gate.
    pub(crate) fn load(&self, path: &str, kind: &str, no_game: bool) -> Result<String, String> {
        let _one = self.loading.lock().unwrap_or_else(PoisonError::into_inner);
        self.services.gate_held.store(true, Ordering::SeqCst);
        self.services.no_game.store(no_game, Ordering::SeqCst);
        let loaded = load_as(&self.host, path, None, kind);
        self.services.gate_held.store(false, Ordering::SeqCst);
        self.services.no_game.store(false, Ordering::SeqCst);
        loaded
    }

    /// One of the llama.cpp routes. A load through them waits for the app's: it says nothing of the app's heavy-job
    /// gate, so it must not use what the app said for another load.
    pub(crate) fn answer(&self, call: &Call) -> Option<Reply> {
        let _one = (call.method == "POST" && call.path.ends_with("/load")).then(|| self.loading.lock().unwrap_or_else(PoisonError::into_inner));
        llama_routes::answer(&self.host, &self.state, call)
    }

    /// Stops every engine, also one still loading.
    pub(crate) fn stop_all(&self, why: &str) {
        self.on_demand.stop_all(why);
        self.host.stop_all(why);
    }

    /// The key is forgotten and every engine stops: the app said goodbye, or the models are no longer kesherd's.
    pub(crate) fn release(&self, why: &str) {
        self.key.forget();
        self.stop_all(why);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::llama_server::fake::FakeEngine;
    use crate::engines::this_computer::ThisComputer;

    #[test]
    fn an_app_load_needs_the_key_and_its_word_and_goodbye_stops_the_engines() {
        let app = std::env::temp_dir().join(format!("kesher-hosted-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&app);
        std::fs::create_dir_all(app.join("models")).unwrap();
        let text = |p: &Path| Value::text(p.to_string_lossy().as_ref()).write();
        // Whatever the hour of this run, the day rule is off here; the game rule still holds.
        let program = app.join(if cfg!(windows) { "llama-server.exe" } else { "llama-server" });
        std::fs::write(&program, "made up").unwrap();
        std::fs::write(app.join("config.json"), format!(r#"{{"engines":{{"noDayLoads":false,"llamaServerPath":{}}}}}"#, text(&program))).unwrap();
        let model = app.join("models").join("m.gguf");
        std::fs::write(&model, "made up").unwrap();
        let model = model.to_string_lossy().into_owned();
        let fake = Arc::new(FakeEngine::default());
        let hosted = Hosted::new(&app, fake.clone(), Arc::new(ThisComputer { app: app.clone() }));
        assert_eq!(hosted.load(&model, "chosen", true).err().as_deref(), Some(crate::engines::app_key::NO_KEY));
        assert!(hosted.key.set(&"k".repeat(40)));
        assert!(hosted.load(&model, "request", false).unwrap_err().contains("game running"));
        assert!(hosted.load("other.gguf", "chosen", true).unwrap_err().starts_with("Only models"));
        assert_eq!(fake.running(), 0);
        hosted.load(&model, "request", true).unwrap();
        assert_eq!(fake.running(), 1);
        assert!(hosted.settings.waiting().write().contains("m.gguf"));
        // A load of the routes' waits for the app's.
        let held = hosted.loading.lock().unwrap();
        std::thread::scope(|scope| {
            let call = Call { method: "POST".into(), path: "/api/engines/llamacpp/load".into(), query: Vec::new(), body: Value::Null, local: true };
            let waiting = scope.spawn({
                let hosted = &hosted;
                move || hosted.answer(&call).is_some()
            });
            std::thread::sleep(std::time::Duration::from_millis(100));
            assert!(!waiting.is_finished());
            drop(held);
            assert!(waiting.join().unwrap());
        });
        // A server that ended by itself has no address to hand to the app.
        assert!(!llama_routes::Host::endpoint(&hosted.host).0.is_empty());
        fake.live.lock().unwrap().iter().for_each(|alive| alive.store(false, Ordering::SeqCst));
        assert_eq!(llama_routes::Host::endpoint(&hosted.host), (String::new(), String::new()));
        hosted.load(&model, "request", true).unwrap();
        assert_eq!(fake.running(), 1);
        // Without the app's word again, the next request counts as during a game.
        assert!(hosted.services.game_running() && !hosted.services.gate_held.load(Ordering::SeqCst));
        hosted.release("goodbye");
        assert_eq!(fake.running(), 0);
        assert!(hosted.key.get().is_none());
        let _ = std::fs::remove_dir_all(&app);
    }
}
