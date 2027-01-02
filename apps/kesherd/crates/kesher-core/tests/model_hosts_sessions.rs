//! CP9-c: a hosted chat's run, its goal check included, asks the model its record names.

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use kesher_core::agent::api::{ModelReply, ModelRequest};
use kesher_core::json::Value;
use kesher_core::model_hosts::tools::HostedSource;
use kesher_core::session_host::drive::{Checkpoints, FolderAttachments, NoDocuments, Ports, RunLists, SavedRules, Sessions, ToolSource};
use kesher_core::session_host::{SessionStore, Stamped};
use kesher_core::turns::chat_run::ChatModel;

/// Answers with the chat's model id and thinking level, and writes down every ask.
#[derive(Default, Clone)]
struct Named(Arc<Mutex<Vec<String>>>, String);

impl ChatModel for Named {
    fn turn(&self, _: &ModelRequest, _: &AtomicBool) -> Result<ModelReply, String> {
        self.0.lock().unwrap().push(self.1.clone());
        let reply = r#"{"text":"done","toolCalls":[]}"#;
        Ok(<ModelReply as kesher_core::json::Wire>::from_value(&Value::parse(reply).unwrap()).unwrap())
    }
    fn for_chat(&self, record: &Value) -> Option<Arc<dyn ChatModel>> {
        let text = |key: &str| record.get(key).and_then(Value::as_str).unwrap_or("-");
        Some(Arc::new(Named(self.0.clone(), format!("{} {}", text("modelId"), text("thinking")))))
    }
}

#[derive(Default)]
struct Store(Mutex<HashMap<String, String>>);

impl SessionStore for Store {
    fn load(&self, chat: &str) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().get(chat).cloned())
    }
    fn save(&self, chat: &str, text: &str, was: &str) -> Result<Stamped, String> {
        self.0.lock().unwrap().insert(chat.to_string(), text.to_string());
        Ok(Stamped { updated_at: was.to_string(), copy_error: None })
    }
}

struct Nothing;

impl Checkpoints for Nothing {
    fn snapshot(&self, _: &str, _: &str, _: &str) -> Option<(String, u64)> {
        None
    }
}

impl RunLists for Nothing {
    fn read(&self, _: &str) -> Option<String> {
        None
    }
    fn write(&self, _: &str, _: &str) {}
}

impl SavedRules for Nothing {
    fn list(&self) -> Vec<Value> {
        Vec::new()
    }
    fn change(&self, _: &dyn Fn(&[Value]) -> Vec<Value>) -> Result<(), String> {
        Ok(())
    }
}

#[test]
fn a_run_asks_the_model_of_its_chat() {
    let asked = Named::default();
    let chat = r#"{"id":"c1","title":"T","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","modelId":"cloud/m","thinking":"high","mode":"ask","events":[],"messages":[]}"#;
    let store = Store::default();
    store.0.lock().unwrap().insert("c1".to_string(), chat.to_string());
    let tools: Box<dyn ToolSource> = Box::new(HostedSource::new(Box::new(|_, _| Vec::new())));
    let sessions = Sessions::new(Ports { store: Box::new(store), model: Arc::new(asked.clone()), tools, checkpoints: Box::new(Nothing), lists: Box::new(Nothing), rules: Arc::new(Nothing), attachments: Box::new(FolderAttachments(Box::new(NoDocuments))) }, || "1".to_string());
    assert!(sessions.set_goal("c1", &Value::parse(r#"{"goal":"say done"}"#).unwrap()).0 == 200);
    assert_eq!(sessions.message("c1", &Value::parse(r#"{"text":"hi"}"#).unwrap()).0, 200);
    assert!(sessions.wait("c1", std::time::Duration::from_secs(20)));
    sessions.close();
    // The turns ask with the chat's level, the goal's check without it; no ask goes to a model with no chat.
    let asked = asked.0.lock().unwrap();
    assert_eq!(asked.first().map(String::as_str), Some("cloud/m high"));
    assert!(asked.iter().any(|a| a == "cloud/m -") && asked.iter().all(|a| a.starts_with("cloud/m ")), "{asked:?}");
}
