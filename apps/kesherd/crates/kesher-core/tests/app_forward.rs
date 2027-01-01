//! Decision 3, gate 4: a request the front let in, as it is passed on to the app and as the app's answer comes back.
//! Over loopback, with an app that is a stand-in; `fixtures/front-forward.json` is also read by
//! packages/core/src/front-forward.test.ts, which holds the app's reading of it.

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

use kesher_core::appauth::app_auth::{AuthState, Device};
use kesher_core::appauth::forward::{relay, rewrite, Mark};
use kesher_core::appauth::front::{AuthSource, Front, Limits};
use kesher_core::appauth::head;
use kesher_core::hash::sha256;
use kesher_core::json::Value;

const LONG: Duration = Duration::from_secs(5);
const NOW: u64 = 1_798_459_200_000;

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_default()
}

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => &[],
    }
}

fn pair() -> (TcpStream, TcpStream) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let near = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let far = listener.accept().unwrap().0;
    for s in [&near, &far] {
        s.set_read_timeout(Some(LONG)).unwrap();
    }
    (near, far)
}

/// Reads until `end` has come, or the other side closed.
fn read_until(s: &mut TcpStream, end: &str) -> String {
    let (mut got, mut chunk) = (Vec::new(), [0u8; 1024]);
    loop {
        match s.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                got.extend_from_slice(&chunk[..n]);
                if !end.is_empty() && String::from_utf8_lossy(&got).contains(end) {
                    break;
                }
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&got).into_owned()
}

#[test]
fn requests_are_written_again_as_recorded() {
    let file = Value::parse(include_str!("fixtures/front-forward.json")).unwrap();
    let mark = Mark::of(text(&file, "mark")).unwrap();
    let cases = list(file.get("cases").unwrap());
    assert_eq!(cases.len(), 5);
    for case in cases {
        let (raw, why) = (text(case, "request"), text(case, "why"));
        let (top, body) = raw.split_once("\r\n\r\n").unwrap();
        let head = head::parse(top.as_bytes()).expect(why);
        let sent = String::from_utf8(rewrite(&head, body.as_bytes(), text(&file, "peer"), &mark)).unwrap();
        let (sent_top, sent_body) = sent.split_once("\r\n\r\n").unwrap();
        let mut lines = sent_top.split("\r\n");
        assert_eq!(lines.next().unwrap(), format!("{} {} HTTP/1.1", head.method, head.url), "{why}");
        let passed: Vec<(String, String)> = list(case.get("passed").unwrap()).iter().map(|p| (list(p)[0].as_str().unwrap().into(), list(p)[1].as_str().unwrap().into())).collect();
        let got: Vec<(String, String)> = lines.map(|l| l.split_once(": ").map(|(a, b)| (a.to_string(), b.to_string())).unwrap()).collect();
        assert_eq!(got, passed, "{why}");
        assert_eq!(sent_body, body, "{why}");
    }
}

#[test]
fn the_mark_is_secret_and_never_printed() {
    let mark = Mark::random();
    assert_eq!(format!("{mark:?}"), "Mark");
    assert!(Mark::of("short").is_none() && Mark::of(&" ".repeat(40)).is_none() && Mark::of(&format!("{}\r\n", "a".repeat(40))).is_none());
}

struct State(Arc<std::sync::Mutex<AuthState>>);

impl AuthSource for State {
    fn current(&self) -> AuthState {
        self.0.lock().unwrap().clone()
    }
}

/// A request let in through the front and relayed to a stand-in app: the caller's side, the app's side, and the front.
struct Relayed {
    caller: TcpStream,
    app: TcpStream,
    front: Arc<Front<State>>,
    state: Arc<std::sync::Mutex<AuthState>>,
    done: std::thread::JoinHandle<bool>,
}

fn relayed(request: &str) -> Relayed {
    let phone = Device { name: "phone".into(), hash: sha256(b"kd_phone"), ..Device::default() };
    let state = Arc::new(std::sync::Mutex::new(AuthState { hostname: "pc".into(), devices: vec![phone], ..AuthState::default() }));
    let front = Arc::new(Front::new(State(Arc::clone(&state)), Limits::default()));
    let (mut caller, mut at_front) = pair();
    let (to_app, app) = pair();
    caller.write_all(request.as_bytes()).unwrap();
    let serving = Arc::clone(&front);
    let done = std::thread::spawn(move || {
        let admitted = serving.admit(&mut at_front, "127.0.0.1", NOW).expect("let in");
        relay(&admitted, "127.0.0.1", &Mark::random(), &mut at_front, to_app).is_ok()
    });
    Relayed { caller, app, front, state, done }
}

const GET: &str = "GET /api/x HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer kd_phone\r\n\r\n";

#[test]
fn the_answer_comes_back_and_later_bytes_never_reach_the_app() {
    let mut r = relayed(GET);
    assert!(read_until(&mut r.app, "\r\n\r\n").starts_with("GET /api/x HTTP/1.1\r\n"));
    // A second request on the same connection was decided by nobody.
    r.caller.write_all(b"GET /api/owner-only HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
    r.app.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
    assert_eq!(read_until(&mut r.app, "owner-only"), "");
    r.app.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi").unwrap();
    drop(r.app);
    assert_eq!(read_until(&mut r.caller, ""), "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi");
    assert!(r.done.join().unwrap());
}

#[test]
fn a_removed_device_ends_the_apps_side_too() {
    for answered in [false, true] {
        let mut r = relayed(GET);
        read_until(&mut r.app, "\r\n\r\n");
        if answered {
            r.app.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n").unwrap();
            read_until(&mut r.caller, "\r\n\r\n");
        }
        r.state.lock().unwrap().devices.clear();
        assert_eq!(r.front.refresh(), 1);
        assert_eq!(read_until(&mut r.app, ""), "", "answered: {answered}");
        assert_eq!(r.done.join().unwrap(), answered);
    }
}

#[test]
fn only_an_upgrade_the_app_accepted_carries_the_callers_bytes() {
    let ws = "GET /api/ws HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n";
    for (answer, carries) in [("HTTP/1.1 101 Switching Protocols\r\n\r\n", true), ("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n", false)] {
        let mut r = relayed(ws);
        read_until(&mut r.app, "\r\n\r\n");
        r.app.write_all(answer.as_bytes()).unwrap();
        assert_eq!(read_until(&mut r.caller, "\r\n\r\n"), answer);
        r.caller.write_all(b"frame").unwrap();
        r.app.set_read_timeout(Some(if carries { LONG } else { Duration::from_millis(300) })).unwrap();
        assert_eq!(read_until(&mut r.app, "frame"), if carries { "frame" } else { "" });
        drop(r.app);
        assert!(r.done.join().unwrap());
    }
    // An upgrade the app did not ask for itself: a 101 to an ordinary request carries nothing.
    let mut r = relayed(GET);
    read_until(&mut r.app, "\r\n\r\n");
    r.app.write_all(b"HTTP/1.1 101 Switching Protocols\r\n\r\n").unwrap();
    read_until(&mut r.caller, "\r\n\r\n");
    r.caller.write_all(b"frame").unwrap();
    r.app.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
    assert_eq!(read_until(&mut r.app, "frame"), "");
    drop(r.app);
    assert!(r.done.join().unwrap());
}

#[test]
fn an_app_that_does_not_answer_leaves_the_caller_open_for_a_refusal() {
    let phone = Device { name: "phone".into(), hash: sha256(b"kd_phone"), ..Device::default() };
    let state = Arc::new(std::sync::Mutex::new(AuthState { hostname: "pc".into(), devices: vec![phone], ..AuthState::default() }));
    let front = Front::new(State(state), Limits::default());
    let (mut caller, mut at_front) = pair();
    let (to_app, app) = pair();
    caller.write_all(GET.as_bytes()).unwrap();
    let admitted = front.admit(&mut at_front, "127.0.0.1", NOW).expect("let in");
    drop(app);
    assert!(relay(&admitted, "127.0.0.1", &Mark::random(), &mut at_front, to_app).is_err());
    at_front.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n").unwrap();
    drop((admitted, at_front));
    assert!(read_until(&mut caller, "\r\n\r\n").starts_with("HTTP/1.1 502"));
}
