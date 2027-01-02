//! The on-demand llama.cpp engines (the vision slot, distillation): a real [`LlamaFactory`] over [`LlamaServer`]
//! (MD-13). Each load is a request's, so the load rules decide through the gate the caller gives.
//!
//! [`super::hosted`] makes the factory with the app's key and stops its engines on goodbye; nothing asks it for an
//! engine yet. It starts a program, opens the model it is given and passes on
//! the spec's arguments (docs/security/md53-models-owner.md, "Waiting for a security review"). No graphics card is
//! pinned here.

use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::Duration;

use crate::engines::app_key::AppKey;
use crate::engines::engine_args::Files;
use crate::comfy_smoke::{Endpoint, LlamaFactory, LlamaHandle, LlamaSpec};
use crate::engines::llama_args::{fits, load_timeout_ms, server_args};
use crate::engines::llama_server::{free_port, Launch, LlamaServer, ServerStart};

/// Whether this model file may load now (the load rules and the model folders); the error is what the caller is told.
pub type LoadGate = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

pub struct ServerFactory {
    launch: Arc<dyn Launch>,
    gate: LoadGate,
    files: Files,
    key: Option<Arc<AppKey>>,
    /// The servers of the engines made and not dropped.
    made: Mutex<Vec<Weak<LlamaServer>>>,
}

impl ServerFactory {
    /// `files`: where a spec's arguments may take a file from.
    pub fn new(launch: Arc<dyn Launch>, gate: LoadGate, files: Files) -> Self {
        ServerFactory { launch, gate, files, key: None, made: Mutex::default() }
    }

    /// Its engines ask the app's key ([`LlamaServer::with_app_key`]).
    pub fn with_app_key(mut self, key: Arc<AppKey>) -> Self {
        self.key = Some(key);
        self
    }

    /// Stops the server of every engine made here, also one still loading.
    pub fn stop_all(&self, why: &str) {
        let made = self.made.lock().unwrap_or_else(PoisonError::into_inner);
        made.iter().filter_map(Weak::upgrade).for_each(|server| server.stop(why));
    }
}

struct Handle {
    spec: LlamaSpec,
    server: Arc<LlamaServer>,
    gate: LoadGate,
    files: Files,
}

impl LlamaHandle for Handle {
    fn load(&self, model_path: &str, by: &str) -> Result<Endpoint, String> {
        (self.gate)(model_path)?;
        // The model too: the arguments' check does not see it.
        if !crate::engines::engine_args::in_folders(model_path, &self.files.models) {
            return Err("Only models in KesherAI's models folder or a folder you added can be loaded".into());
        }
        self.server.note(&format!("loading for {by}"));
        let args = server_args(&self.spec.args, true, u64::from(self.spec.parallel), fits(self.spec.version.as_deref()), 2048, "q8_0");
        let bytes = std::fs::metadata(model_path).map_or(0, |m| m.len());
        self.server.load(&ServerStart {
            program: self.spec.binary_path.clone(),
            model: model_path.to_string(),
            args,
            files: self.files.clone(),
            port: Some(self.spec.port),
            timeout: Duration::from_millis(load_timeout_ms(bytes)),
        })?;
        let (base_url, api_key) = self.server.endpoint();
        Ok(Endpoint { base_url, api_key })
    }

    fn stop(&self, why: &str) -> Result<(), String> {
        self.server.stop(why);
        Ok(())
    }
}

impl LlamaFactory for ServerFactory {
    fn free_port(&self) -> Result<u16, String> {
        free_port()
    }

    fn create(&self, spec: LlamaSpec) -> Arc<dyn LlamaHandle> {
        let mut server = LlamaServer::new(self.launch.clone());
        if let Some(key) = &self.key {
            server = server.with_app_key(key.clone());
        }
        let server = Arc::new(server);
        let mut made = self.made.lock().unwrap_or_else(PoisonError::into_inner);
        made.retain(|s| s.strong_count() > 0);
        made.push(Arc::downgrade(&server));
        Arc::new(Handle { spec, server, gate: self.gate.clone(), files: self.files.clone() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::llama_server::fake::FakeEngine;

    fn models() -> Files {
        Files { models: vec![std::env::temp_dir().join("models")], slots: None }
    }

    fn model() -> String {
        std::env::temp_dir().join("models").join("m.gguf").to_string_lossy().into_owned()
    }

    fn projector() -> String {
        std::env::temp_dir().join("models").join("p.gguf").to_string_lossy().into_owned()
    }

    fn spec(factory: &ServerFactory) -> LlamaSpec {
        LlamaSpec {
            label: "vision".into(),
            dir: "engines".into(),
            binary_path: "llama-server".into(),
            version: None,
            port: factory.free_port().unwrap(),
            args: vec!["--mmproj".into(), projector()],
            parallel: 1,
        }
    }

    #[test]
    fn an_on_demand_engine_loads_through_the_gate_and_stops() {
        let fake = Arc::new(FakeEngine::default());
        let factory = ServerFactory::new(fake.clone(), Arc::new(|path| if path == model() { Ok(()) } else { Err("not now".into()) }), models());
        let spec = spec(&factory);
        let port = spec.port;
        let engine = factory.create(spec);
        assert_eq!(engine.load("other.gguf", "a picture").err().as_deref(), Some("not now"));
        assert!(fake.starts.lock().unwrap().is_empty());
        let endpoint = engine.load(&model(), "a picture").unwrap();
        assert_eq!(endpoint.base_url, format!("http://127.0.0.1:{port}/v1"));
        assert!(!endpoint.api_key.is_empty() && fake.starts.lock().unwrap()[0].contains(&"--mmproj".to_string()));
        engine.stop("done").unwrap();
        assert_eq!(fake.running(), 0);
    }

    #[test]
    fn a_spec_with_another_file_or_without_the_apps_key_starts_nothing() {
        let fake = Arc::new(FakeEngine::default());
        let factory = ServerFactory::new(fake.clone(), Arc::new(|_| Ok(())), Files::default());
        let mut outside = spec(&factory);
        outside.args = vec!["--mmproj".into(), "p.gguf".into()];
        let factory = ServerFactory::new(fake.clone(), Arc::new(|_| Ok(())), models());
        assert!(factory.create(outside).load(&model(), "a picture").err().unwrap().starts_with("--mmproj"));
        let key = Arc::new(AppKey::default());
        let factory = ServerFactory::new(fake.clone(), Arc::new(|_| Ok(())), models()).with_app_key(key.clone());
        let engine = factory.create(spec(&factory));
        assert_eq!(engine.load(&model(), "a picture").err().as_deref(), Some(crate::engines::app_key::NO_KEY));
        assert!(fake.starts.lock().unwrap().is_empty());
        let made = "a".repeat(40);
        assert!(key.set(&made));
        assert_eq!(engine.load(&model(), "a picture").unwrap().api_key, made);
        assert!(!fake.starts.lock().unwrap()[0].iter().any(|a| a.contains(&made)));
    }

    #[test]
    fn a_model_outside_the_model_folders_starts_nothing() {
        let fake = Arc::new(FakeEngine::default());
        let factory = ServerFactory::new(fake.clone(), Arc::new(|_| Ok(())), models());
        let engine = factory.create(spec(&factory));
        let up = std::env::temp_dir().join("models").join("..").join("m.gguf").to_string_lossy().into_owned();
        for bad in ["m.gguf", up.as_str(), &std::env::temp_dir().join("m.gguf").to_string_lossy()] {
            assert!(engine.load(bad, "a picture").err().unwrap().starts_with("Only models"), "{bad}");
        }
        assert!(fake.starts.lock().unwrap().is_empty());
    }

    #[test]
    fn every_engine_made_is_stopped_at_once() {
        let fake = Arc::new(FakeEngine::default());
        let key = Arc::new(AppKey::default());
        assert!(key.set(&"a".repeat(40)));
        let factory = ServerFactory::new(fake.clone(), Arc::new(|_| Ok(())), models()).with_app_key(key);
        let engines = [factory.create(spec(&factory)), factory.create(spec(&factory))];
        for engine in &engines {
            engine.load(&model(), "a picture").unwrap();
        }
        assert_eq!(fake.running(), 2);
        factory.stop_all("goodbye");
        assert_eq!(fake.running(), 0);
    }

    #[test]
    fn a_dropped_engine_leaves_no_server() {
        let fake = Arc::new(FakeEngine::default());
        let factory = ServerFactory::new(fake.clone(), Arc::new(|_| Ok(())), models());
        let engine = factory.create(spec(&factory));
        engine.load(&model(), "distillation").unwrap();
        drop(engine);
        assert_eq!(fake.running(), 0);
    }
}
