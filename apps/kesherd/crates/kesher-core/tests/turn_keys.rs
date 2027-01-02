//! `POST /v1/turn-keys` through the real server: the hosted chats' keys, taken only while kesherd holds the chat turns,
//! without a task engine. Made-up folder and key; nothing is sent anywhere.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use kesher_core::json::{Value, Wire};
use kesher_core::model_hosts::app_keys::TURN_APP;
use kesher_core::providers::api::ProviderConfig;
use kesher_core::server::{serve_with, ServiceStatus};
use kesher_core::tasks::keys::APP_CLOSED;

const TOKEN: &str = "test-token-0123456789";

fn ask(server: SocketAddr, data: &Path, auth: &str, path: &str, body: &str) -> u16 {
    let mut stream = TcpStream::connect(server).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    let data: String = data.to_string_lossy().bytes().map(|b| format!("%{b:02X}")).collect();
    stream.write_all(format!("POST {path} HTTP/1.1\r\n{auth}x-kesher-data: {data}\r\nContent-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
    let mut out = String::new();
    let _ = stream.read_to_string(&mut out);
    assert!(!out.contains("made-up-key"), "no answer repeats the key");
    out.split(' ').nth(1).and_then(|s| s.parse().ok()).expect("a status")
}

/// The key a connection of the settings gets now.
fn filled() -> Result<bool, &'static str> {
    let mut config = ProviderConfig::from_value(&Value::parse(r#"{"id":"cloud","type":"anthropic","apiKey":"sealed"}"#).unwrap()).unwrap();
    TURN_APP.fill_key(&mut config).map(|()| config.api_key.is_some_and(|k| k.0 == "made-up-key"))
}

#[test]
fn keys_are_taken_only_while_kesherd_holds_the_turns() {
    let data = std::env::temp_dir().join(format!("kesher-turn-keys-{}", std::process::id()));
    std::fs::create_dir_all(&data).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let server = listener.local_addr().unwrap();
    let service = Arc::new(ServiceStatus::default().app_dir(data.clone()));
    thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(60), service));
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let post = |path: &str, body: &str| ask(server, &data, &auth, path, body);
    let hand = r#"{"hello":true,"keys":[{"id":"cloud","type":"anthropic","key":"made-up-key"}]}"#;

    assert_eq!(ask(server, &data, "", "/v1/turn-keys", hand), 401);
    assert_eq!(post("/v1/turn-keys", hand), 503, "the app has the turns");
    assert_eq!(filled(), Err(APP_CLOSED));
    for give_up in [("/v1/turn-keys", r#"{"bye":true}"#), ("/api/turns/owner", r#"{"owner":"app"}"#)] {
        assert_eq!(post("/api/turns/owner", r#"{"owner":"kesherd"}"#), 200);
        assert_eq!(post("/v1/turn-keys", hand), 200);
        assert_eq!(filled(), Ok(true));
        // A beat without keys keeps what is held.
        assert_eq!(post("/v1/turn-keys", "{}"), 200);
        assert_eq!(filled(), Ok(true));
        assert_eq!(post(give_up.0, give_up.1), 200);
        assert_eq!(filled(), Err(APP_CLOSED), "{}", give_up.0);
    }
    let _ = std::fs::remove_dir_all(&data);
}
