//! A stop that arrives while kesherd's first start is still asking what Node can do, before there is anything to tell:
//! the start does not leave its plugin running. A made-up `sh` stands for Node and takes a while to answer.
#![cfg(unix)]

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use kesher_core::api::Json;
use kesher_core::plugins::permits::{read_manifest, Approval};

const TOKEN: &str = "test-token-0123456789";

fn send(at: SocketAddr, app: &Path, route: &str, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(at).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(60))).unwrap();
    let data: String = app.to_str().unwrap().bytes().map(|b| format!("%{b:02X}")).collect();
    let head = format!("POST {route} HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nx-kesher-data: {data}\r\nContent-Length: {}\r\n\r\n", body.len());
    s.write_all(format!("{head}{body}").as_bytes()).unwrap();
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    let (head, body) = out.split_once("\r\n\r\n").unwrap();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
}

#[test]
fn a_stop_before_the_first_start_is_ready_leaves_nothing_running() {
    let app = std::env::temp_dir().join(format!("kesherd-plugins-stop-{}", std::process::id()));
    let _ = fs::remove_dir_all(&app);
    let dir = app.join("plugins").join("one");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("kesher-plugin.json"), r#"{"id":"one","name":"Made up","version":"1.0.0","main":"main.mjs","kesher":{"apiVersion":1}}"#).unwrap();
    fs::write(dir.join("main.mjs"), "export default { activate() {} };").unwrap();
    let node = app.join("node");
    fs::write(&node, "#!/bin/sh\nsleep 1\nprintf '\\036{\"t\":\"ready\"}\\n'\nwhile read -r line; do case \"$line\" in *deactivate*) exit 0;; esac; done\n").unwrap();
    fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
    // The one test of this file, before any other thread starts.
    std::env::set_var("KESHER_PLUGIN_NODE", &node);
    std::env::set_var("KESHER_PLUGIN_RUNNER", &node);

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let route = "/api/connectors/plugins";
    assert_eq!(send(at, &app, "/api/connectors/owner", r#"{"owner":"kesherd"}"#).0, 200);

    let approval = Approval::of(&dir, &read_manifest(&dir).unwrap().unwrap()).unwrap();
    let start = Json::Obj(vec![
        ("op".into(), Json::text("start")),
        ("id".into(), Json::text("one")),
        ("dir".into(), Json::text(dir.to_str().unwrap())),
        ("approval".into(), Json::Obj(vec![("fingerprint".into(), Json::text(approval.fingerprint)), ("permissions".into(), Json::Arr(vec![]))])),
    ])
    .write();
    let answer = std::thread::scope(|s| {
        let started = s.spawn(|| send(at, &app, route, &start));
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(send(at, &app, route, r#"{"op":"stop","id":"one"}"#).0, 200);
        started.join().unwrap()
    });
    assert!(answer.1.contains("stopped while it started"), "{answer:?}");
    let call = send(at, &app, route, r#"{"op":"call","id":"one","callId":"c","name":"say","input":{}}"#);
    assert!(call.1.contains("not running"), "{call:?}");
    send(at, &app, "/api/connectors/owner", r#"{"owner":"app"}"#);
    let _ = fs::remove_dir_all(&app);
}
