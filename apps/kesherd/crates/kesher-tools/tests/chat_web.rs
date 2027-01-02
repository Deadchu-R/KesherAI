//! A hosted chat's web tools (`chat_web.rs`) over a made-up network: the chat's sites and the settings' filter apply to
//! a search and to a page, and neither tool is offered where the settings cannot be read.

use std::fs;
use std::io::Cursor;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use kesher_core::agent::api::ToolCall;
use kesher_core::json::Value;
use kesher_tools::chat_web::{chat_prefs, web_runner};
use kesher_tools::system_tools::{Response, Url, Web};

#[derive(Clone, Default)]
struct Net(Arc<Mutex<Vec<String>>>);

impl Web for Net {
    fn resolve(&mut self, _: &str) -> Vec<String> {
        vec!["93.184.216.34".to_string()]
    }
    fn get(&mut self, url: &Url, _: &[String], _: &[(&str, &str)], _: u64, _: &AtomicBool) -> Result<Response, String> {
        self.0.lock().unwrap().push(url.href());
        let row = |site: &str| format!(r#"<div class="result results_links"><h2><a class="result__a" href="https://{site}/rust">made up rust page</a></h2><a class="result__snippet" href="x">made up rust words</a></div>"#);
        let body = format!("{}{}", row("docs.example.com"), row("bad.example.net"));
        Ok(Response { status: 200, status_text: String::new(), location: None, content_type: "text/html".to_string(), body: Box::new(Cursor::new(body.into_bytes())) })
    }
}

#[test]
fn the_chats_web_settings_apply() {
    let data = std::env::temp_dir().join(format!("kesher-chat-web-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(data.join("library/conversations")).unwrap();
    let net = Net::default();
    let mut tools = web_runner(&data, "c1", net.clone());
    assert!(tools.specs().is_empty(), "nothing is known yet");
    fs::write(data.join("config.json"), r#"{"webFilter":{"safeSearch":"strict","blocked":["bad.example.net"]}}"#).unwrap();
    fs::write(data.join("library/conversations/c1.json"), r#"{"web":{"depth":"quick"}}"#).unwrap();
    assert_eq!(chat_prefs(&data, "c1").unwrap().never, ["bad.example.net"]);
    assert_eq!(chat_prefs(&data, "../c1"), None);
    let names: Vec<String> = tools.specs().into_iter().map(|s| s.name).collect();
    assert_eq!(names, ["web_search", "web_fetch"]);
    let stop = AtomicBool::new(false);
    let call = |name: &str, key: &str, value: &str| ToolCall { id: "k".into(), name: name.into(), arguments: Value::Obj(vec![(key.to_string(), Value::text(value))]) };
    let found = tools.run(&call("web_search", "query", "made up rust"), &stop).unwrap().output;
    assert!(found.contains("docs.example.com/rust") && !found.contains("1. made up rust page\n   https://bad"), "{found}");
    assert!(net.0.lock().unwrap()[0].ends_with("&kp=1"), "safe search");
    assert!(tools.run(&call("web_search", "query", "create a made up song"), &stop).unwrap_err().contains("short search query"));
    let asked = net.0.lock().unwrap().len();
    for refused in ["https://bad.example.net/x", "http://127.0.0.1/x"] {
        assert!(tools.run(&call("web_fetch", "url", refused), &stop).is_err(), "{refused}");
    }
    assert_eq!(net.0.lock().unwrap().len(), asked, "a refused page is not asked for");
    // Changed during the run: it counts at the next call.
    fs::write(data.join("library/conversations/c1.json"), r#"{"web":{"only":["other.example.org"]}}"#).unwrap();
    assert!(tools.run(&call("web_fetch", "url", "https://docs.example.com/rust"), &stop).is_err());
    let _ = fs::remove_dir_all(&data);
}
