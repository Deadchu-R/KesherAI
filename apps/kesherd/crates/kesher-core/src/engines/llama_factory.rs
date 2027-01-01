//! The on-demand llama.cpp engines (the vision slot, distillation): a real [`LlamaFactory`] over [`LlamaServer`]
//! (MD-13). Each load is a request's, so the load rules decide through the gate the caller gives.
//!
//! **A library: nothing outside the tests makes one.** It starts a program, opens the model it is given and passes on
//! the spec's arguments (docs/security/md53-models-owner.md, "Waiting for a security review"). No graphics card is
//! pinned here.

use std::sync::Arc;
use std::time::Duration;

use crate::comfy_smoke::{Endpoint, LlamaFactory, LlamaHandle, LlamaSpec};
use crate::engines::llama_args::{fits, load_timeout_ms, server_args};
use crate::engines::llama_server::{free_port, Launch, LlamaServer, ServerStart};

/// Whether this model file may load now (the load rules and the model folders); the error is what the caller is told.
pub type LoadGate = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

pub struct ServerFactory {
    launch: Arc<dyn Launch>,
    gate: LoadGate,
}

impl ServerFactory {
    pub fn new(launch: Arc<dyn Launch>, gate: LoadGate) -> Self {
        ServerFactory { launch, gate }
    }
}

struct Handle {
    spec: LlamaSpec,
    server: LlamaServer,
    gate: LoadGate,
}

impl LlamaHandle for Handle {
    fn load(&self, model_path: &str, by: &str) -> Result<Endpoint, String> {
        (self.gate)(model_path)?;
        self.server.note(&format!("loading for {by}"));
        let args = server_args(&self.spec.args, true, u64::from(self.spec.parallel), fits(self.spec.version.as_deref()), 2048, "q8_0");
        let bytes = std::fs::metadata(model_path).map_or(0, |m| m.len());
        self.server.load(&ServerStart {
            program: self.spec.binary_path.clone(),
            model: model_path.to_string(),
            args,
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
        Arc::new(Handle { spec, server: LlamaServer::new(self.launch.clone()), gate: self.gate.clone() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::llama_server::fake::FakeEngine;

    fn spec(factory: &ServerFactory) -> LlamaSpec {
        LlamaSpec {
            label: "vision".into(),
            dir: "engines".into(),
            binary_path: "llama-server".into(),
            version: None,
            port: factory.free_port().unwrap(),
            args: vec!["--mmproj".into(), "p.gguf".into()],
            parallel: 1,
        }
    }

    #[test]
    fn an_on_demand_engine_loads_through_the_gate_and_stops() {
        let fake = Arc::new(FakeEngine::default());
        let factory = ServerFactory::new(fake.clone(), Arc::new(|path| if path == "m.gguf" { Ok(()) } else { Err("not now".into()) }));
        let spec = spec(&factory);
        let port = spec.port;
        let engine = factory.create(spec);
        assert_eq!(engine.load("other.gguf", "a picture").err().as_deref(), Some("not now"));
        assert!(fake.starts.lock().unwrap().is_empty());
        let endpoint = engine.load("m.gguf", "a picture").unwrap();
        assert_eq!(endpoint.base_url, format!("http://127.0.0.1:{port}/v1"));
        assert!(!endpoint.api_key.is_empty() && fake.starts.lock().unwrap()[0].contains(&"--mmproj".to_string()));
        engine.stop("done").unwrap();
        assert_eq!(fake.running(), 0);
    }

    #[test]
    fn a_dropped_engine_leaves_no_server() {
        let fake = Arc::new(FakeEngine::default());
        let factory = ServerFactory::new(fake.clone(), Arc::new(|_| Ok(())));
        let engine = factory.create(spec(&factory));
        engine.load("m.gguf", "distillation").unwrap();
        drop(engine);
        assert_eq!(fake.running(), 0);
    }
}
