//! KEY-03: a model call takes its key from what the app handed over; without the app it fails and sends nothing.

use std::sync::atomic::AtomicBool;
use std::time::Duration;

use kesher_core::json::{Value, Wire};
use kesher_core::providers::api::{FakeTransport, HttpRequest, ProviderConfig, Transport};
use kesher_core::providers::registry::openai_headers;
use kesher_core::tasks::app_link::AppLink;
use kesher_core::tasks::keys::{APP_CLOSED, NO_KEY};

/// A connection as `config.json` has it: the key is sealed.
const SAVED: &str = r#"{"id":"c1","type":"openai-compatible","baseUrl":"https://api.example.test/v1","apiKey":"enc:v1:c2VhbGVk"}"#;

fn json(text: &str) -> Value {
    Value::parse(text).unwrap()
}

/// What a kesherd caller does: the saved connection, its key, the request.
fn ask(link: &AppLink, server: &mut FakeTransport) -> Result<u16, String> {
    let mut config = ProviderConfig::from_value(&json(SAVED)).unwrap();
    link.fill_key(&mut config).map_err(str::to_string)?;
    let base = config.base_url.clone().unwrap_or_default();
    let headers = openai_headers(&base, &[], config.api_key.as_ref().map(|k| k.0.as_str())).into_iter().collect();
    let request = HttpRequest { method: "GET", url: format!("{base}/models"), headers, body: Vec::new() };
    server.send(&request, &AtomicBool::new(false), &mut |_| {})
}

#[test]
fn the_server_gets_the_handed_over_key_and_nothing_without_the_app() {
    let link = AppLink::new();
    let mut server = FakeTransport::default();
    server.answers.push_back((200, Vec::new()));
    assert_eq!(ask(&link, &mut server), Err(APP_CLOSED.to_string()));
    assert!(server.sent.is_empty());

    link.exchange(&json("{}"), Duration::ZERO);
    assert_eq!(ask(&link, &mut server), Err(NO_KEY.to_string()));
    assert!(server.sent.is_empty());

    let handed = r#"{"keys":[{"id":"c1","type":"openai-compatible","baseUrl":"https://api.example.test/v1","key":"made-up-key-2"}]}"#;
    link.exchange(&json(handed), Duration::ZERO);
    assert_eq!(ask(&link, &mut server), Ok(200));
    assert!(server.sent[0].headers.contains(&("authorization".to_string(), "Bearer made-up-key-2".to_string())));

    link.exchange(&json(r#"{"bye":true}"#), Duration::ZERO);
    assert_eq!(ask(&link, &mut server), Err(APP_CLOSED.to_string()));
    assert_eq!(server.sent.len(), 1);
}
