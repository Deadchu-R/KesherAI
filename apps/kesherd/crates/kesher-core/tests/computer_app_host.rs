//! The computer adapters that ask the app (`control/app_host.rs`), with a made-up app and made-up pictures, and their
//! channel `POST /v1/computer` through the real server. Nothing here touches a screen, a mouse or a keyboard.

use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use kesher_core::control::actions::{Extra, Person, Screen, Uia};
use kesher_core::control::app_host::{adapters, CALLS};
use kesher_core::host_link::HostLink;
use kesher_core::json::Value;
use kesher_core::server::{serve_with, ServiceStatus};

const PNG: &str = "iVBORw0KGgo=";

/// Answers every call with `answer`'s result (`Err`: an error) until `run` returns; gives the calls it got.
fn with_app<R>(link: &'static HostLink, answer: impl Fn(&str, &Value) -> Result<Value, &'static str> + Send + Sync, run: impl FnOnce() -> R) -> (R, Vec<String>) {
    let stop = AtomicBool::new(false);
    link.exchange(&Value::parse(r#"{"hello":true}"#).unwrap(), Duration::ZERO);
    thread::scope(|scope| {
        let app = scope.spawn(|| {
            let (mut got, mut done) = (Vec::new(), Vec::new());
            while !stop.load(Ordering::SeqCst) {
                let body = Value::Obj(vec![("done".into(), Value::Arr(std::mem::take(&mut done)))]);
                for call in link.exchange(&body, Duration::from_millis(5)) {
                    let name = call.get("name").and_then(Value::as_str).unwrap().to_string();
                    let args = call.get("args").unwrap().clone();
                    got.push(format!("{name} {}", args.write()));
                    let result = match answer(&name, &args) {
                        Ok(value) => ("result".to_string(), value),
                        Err(why) => ("error".to_string(), Value::text(why)),
                    };
                    done.push(Value::Obj(vec![("id".into(), call.get("id").unwrap().clone()), result]));
                }
            }
            got
        });
        let out = run();
        stop.store(true, Ordering::SeqCst);
        (out, app.join().unwrap())
    })
}

fn json(text: &str) -> Value {
    Value::parse(text).unwrap()
}

#[test]
fn with_no_app_there_are_no_adapters() {
    static LINK: HostLink = HostLink::new(CALLS);
    assert!(adapters(&LINK).err().unwrap().contains("not connected"));
}

#[test]
fn each_call_reaches_the_app_and_its_answer_comes_back() {
    static LINK: HostLink = HostLink::new(CALLS);
    let answer = |name: &str, _: &Value| {
        Ok(match name {
            "screen.can" => json(r#"{"zoom":true,"drag":true,"activate":true,"cursor":true,"uia":true}"#),
            "screen.screenshot" => json(&format!(r#"{{"png":"{PNG}","scale":0.5,"width":960,"height":540,"left":-1920,"top":0}}"#)),
            "screen.zoom" => json(&format!(r#"{{"png":"{PNG}","width":20,"height":10}}"#)),
            "screen.foreground" => json(r#"{"app":"notepad","title":"made up"}"#),
            "screen.foregroundRect" => json(r#"{"x":1,"y":2,"width":3,"height":4}"#),
            "screen.cursor" => json(r#"{"x":5,"y":6}"#),
            "screen.activate" => Value::Bool(true),
            "uia.call" => json(r#"{"windows":[]}"#),
            "person.active" => Value::Bool(false),
            _ => Value::Null,
        })
    };
    let ((), got) = with_app(&LINK, answer, || {
        let (mut screen, uia, mut person) = adapters(&LINK).unwrap();
        let mut uia = uia.expect("the app has a worker");
        assert!(screen.has(Extra::Zoom) && screen.has(Extra::Cursor) && !screen.has(Extra::InputState));
        let shot = screen.screenshot(1280.0).unwrap();
        assert_eq!((shot.scale, shot.width, shot.left, &shot.png[..4]), (0.5, 960.0, -1920.0, &b"\x89PNG"[..]));
        assert_eq!(screen.zoom(1.0, 2.0, 3.0, 4.0, 320.0).unwrap().1, 20.0);
        assert_eq!(screen.foreground().unwrap().app, "notepad");
        assert_eq!(screen.foreground_rect().unwrap().unwrap().height, 4.0);
        assert_eq!(screen.cursor().unwrap(), Some((5.0, 6.0)));
        assert!(screen.activate("notepad").unwrap());
        screen.click(1.0, 2.0, true, false).unwrap();
        screen.move_to(1.0, 2.0).unwrap();
        screen.drag((1.0, 2.0), (3.0, 4.0)).unwrap();
        screen.type_text("made up").unwrap();
        screen.key("ctrl+s").unwrap();
        screen.scroll(1.0, 2.0, -3.0).unwrap();
        assert!(!uia.running());
        uia.call("windows", json("{}"), None).unwrap();
        assert!(uia.running());
        uia.kill("made up");
        assert!(!uia.running());
        assert!(!person.human_active((None, None), 0.0, 0.0));
        person.resume(0.0);
        thread::sleep(Duration::from_millis(50));
    });
    for wanted in [
        r#"screen.click {"x":1,"y":2,"right":true,"double":false}"#,
        r#"screen.drag {"x":1,"y":2,"toX":3,"toY":4}"#,
        r#"screen.key {"combo":"ctrl+s"}"#,
        r#"screen.scroll {"x":1,"y":2,"amount":-3}"#,
        r#"uia.call {"op":"windows","args":{},"timeoutMs":15000}"#,
        r#"uia.kill {"reason":"made up"}"#,
        "person.resume {}",
    ] {
        assert!(got.iter().any(|c| c == wanted), "{wanted}: {got:?}");
    }
}

#[test]
fn a_refusal_or_an_unreadable_answer_is_an_error() {
    static LINK: HostLink = HostLink::new(CALLS);
    let answer = |name: &str, _: &Value| match name {
        "screen.can" => Ok(json(r#"{"zoom":"yes"}"#)),
        "screen.screenshot" => Ok(json(r#"{"png":"bm90IGEgcG5n","scale":1,"width":1,"height":1,"left":0,"top":0}"#)),
        "screen.zoom" => Ok(json(&format!(r#"{{"png":"{PNG}","width":0,"height":1}}"#))),
        "screen.foreground" => Ok(json(r#"{"app":"notepad"}"#)),
        "screen.cursor" => Ok(json(r#"{"x":1}"#)),
        "screen.foregroundRect" => Ok(Value::Bool(true)),
        "screen.activate" => Ok(Value::Null),
        _ => Err("The user pressed Stop."),
    };
    with_app(&LINK, answer, || {
        let (mut screen, uia, mut person) = adapters(&LINK).unwrap();
        assert!(uia.is_none() && !screen.has(Extra::Zoom) && !screen.has(Extra::Drag));
        assert!(screen.screenshot(1280.0).is_err() && screen.zoom(0.0, 0.0, 8.0, 8.0, 320.0).is_err());
        assert!(screen.foreground().is_err() && screen.cursor().is_err() && screen.foreground_rect().is_err());
        assert!(screen.activate("x").is_err() && screen.input_state().is_err());
        assert_eq!(screen.click(1.0, 1.0, false, false), Err("The user pressed Stop.".into()));
        assert_eq!(screen.type_text("a"), Err("The user pressed Stop.".into()));
        // A watch that cannot be asked counts as the person's hand.
        assert!(person.human_active((None, None), 0.0, 0.0));
    });
}

fn status(addr: std::net::SocketAddr, headers: &str) -> (u16, String) {
    let body = "{}";
    let mut stream = TcpStream::connect(addr).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    stream.write_all(format!("POST /v1/computer HTTP/1.1\r\n{headers}Content-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
    let mut out = String::new();
    let _ = stream.read_to_string(&mut out);
    (out.split(' ').nth(1).and_then(|s| s.parse().ok()).expect("a status"), out)
}

#[test]
fn the_channel_answers_the_apps_token_only_once_the_group_is_handed_over() {
    let top = std::env::temp_dir().join(format!("kesher-computer-host-{}", std::process::id()));
    let (app, other) = (top.join("app"), top.join("other"));
    fs::create_dir_all(&app).unwrap();
    fs::create_dir_all(&other).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let service = Arc::new(ServiceStatus::default().app_dir(app.clone()));
    thread::spawn(move || serve_with(listener, Arc::from("test-token-0123456789"), Duration::from_secs(1), service));
    let auth = "Authorization: Bearer test-token-0123456789\r\n";
    assert_eq!(status(addr, "").0, 401);
    assert_eq!(status(addr, "Authorization: Bearer other\r\n").0, 401);
    assert_eq!(status(addr, &format!("{auth}Origin: http://127.0.0.1\r\n")).0, 403);
    let on = r#"{"kesherd":{"enabled":true,"owners":{"machine":"kesherd"}}}"#;
    for config in [None, Some("{}"), Some(r#"{"kesherd":{"enabled":false,"owners":{"machine":"kesherd"}}}"#), Some(r#"{"kesherd":{"enabled":true,"owners":{"tasks":"kesherd"}}}"#)] {
        if let Some(config) = config {
            fs::write(app.join("config.json"), config).unwrap();
        }
        assert_eq!(status(addr, auth).0, 503, "{config:?}");
    }
    // Another folder a request names is not believed.
    fs::write(other.join("config.json"), on).unwrap();
    let named: String = other.to_str().unwrap().bytes().map(|b| format!("%{b:02X}")).collect();
    assert_eq!(status(addr, &format!("{auth}x-kesher-data: {named}\r\n")).0, 503);
    fs::write(app.join("config.json"), on).unwrap();
    let (code, text) = status(addr, auth);
    assert!(code == 200 && text.ends_with(r#"{"calls":[]}"#), "{text}");
    fs::remove_dir_all(top).unwrap();
}
