//! The sign-in and sign-out routes (routes/mcp.ts), as a library: the answers recorded from the app
//! (tools/identity/fixtures/oauth.ts, part `routes`), and what a Stop, a sign-out, a removal and a newer sign-in end.
//! A made-up service in memory; only the callback listener is a real socket on 127.0.0.1.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use kesher_core::json::Value;
use kesher_core::mcp::Caller;
use kesher_core::net::loopback::HttpResponse;
use kesher_core::oauth::flow::Web;
use kesher_core::oauth::routes::{Connectors, Pane, Server, SignInRoutes};
use kesher_core::oauth::tokens::Holder;

const S: &str = "http://127.0.0.1:9";
const HERE: Caller = Caller { local: true, paired: false };
const PHONE: Caller = Caller { local: false, paired: true };
const AWAY: Caller = Caller { local: false, paired: false };

type Hook = Box<dyn Fn() + Send>;

/// The connector and its sign-in service in one.
#[derive(Default)]
struct Service {
    asked: Mutex<Vec<String>>,
    /// Run when a request to this path arrives.
    on: Mutex<Vec<(&'static str, Hook)>>,
    /// The status of the revocation endpoint; 0: there is none.
    revoke: Mutex<u16>,
    refuse_code: Mutex<bool>,
}

impl Web for Service {
    fn send(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8], _: Duration) -> Result<HttpResponse, String> {
        let path = url.strip_prefix(S).unwrap_or(url).to_string();
        assert!(!headers.iter().any(|(n, _)| path == "/mcp" && n.eq_ignore_ascii_case("authorization")), "the probe sends no token");
        self.asked.lock().unwrap().push(format!("{method} {path} {}", String::from_utf8_lossy(body)));
        self.on.lock().unwrap().iter().filter(|(p, _)| *p == path).for_each(|(_, run)| run());
        let revoke = *self.revoke.lock().unwrap();
        let revocation = if revoke == 0 { String::new() } else { format!(r#","revocation_endpoint":"{S}/revoke""#) };
        let (status, body) = match path.as_str() {
            "/mcp" => (401, String::new()),
            "/.well-known/oauth-authorization-server" => (
                200,
                format!(r#"{{"issuer":"{S}","authorization_endpoint":"{S}/authorize","token_endpoint":"{S}/token","registration_endpoint":"{S}/register"{revocation}}}"#),
            ),
            "/register" => (201, r#"{"client_id":"made-client"}"#.into()),
            "/token" if *self.refuse_code.lock().unwrap() => (400, r#"{"error":"invalid_grant"}"#.into()),
            "/token" => (200, r#"{"access_token":"made-access","refresh_token":"made-refresh","expires_in":3600}"#.into()),
            "/revoke" => (revoke, String::new()),
            _ => (404, String::new()),
        };
        let headers = if status == 401 { vec![("www-authenticate".into(), r#"Bearer scope="notes.read""#.into())] } else { Vec::new() };
        Ok(HttpResponse { status, headers, body: body.into_bytes() })
    }
}

impl Service {
    fn count(&self, start: &str) -> usize {
        self.asked.lock().unwrap().iter().filter(|a| a.starts_with(start)).count()
    }

    fn when(&self, path: &'static str, run: impl Fn() + Send + 'static) {
        self.on.lock().unwrap().push((path, Box::new(run)));
    }
}

struct Servers {
    url: Mutex<Option<String>>,
    reconnected: Mutex<usize>,
}

impl Connectors for Servers {
    fn server(&self, id: &str) -> Option<Server> {
        let url = self.url.lock().unwrap().clone()?;
        (id == "example").then(|| Server { name: "Example".into(), url, ..Server::default() })
    }

    fn reconnect(&self, _: &str) {
        *self.reconnected.lock().unwrap() += 1;
    }
}

#[derive(Default)]
struct Window {
    opened: Mutex<Vec<String>>,
    closed: Mutex<bool>,
}

impl Pane for Window {
    fn open(&self, url: &str) -> Result<(), String> {
        self.opened.lock().unwrap().push(url.into());
        if *self.closed.lock().unwrap() {
            return Err("KesherAI's browser is not open on the PC.".into());
        }
        Ok(())
    }
}

struct Made {
    holder: Arc<Holder>,
    web: Arc<Service>,
    servers: Arc<Servers>,
    window: Arc<Window>,
    routes: SignInRoutes,
}

fn made() -> Made {
    let holder = Arc::new(Holder::default());
    let web = Arc::new(Service { revoke: Mutex::new(200), ..Service::default() });
    let servers = Arc::new(Servers { url: Mutex::new(Some(format!("{S}/mcp"))), reconnected: Mutex::new(0) });
    let window = Arc::new(Window::default());
    let routes = SignInRoutes::new(Arc::clone(&holder), web.clone(), servers.clone(), window.clone(), || 1000.0);
    Made { holder, web, servers, window, routes }
}

fn post(m: &Made, caller: Caller, path: &str, body: &str) -> (u16, String) {
    let (status, answer) = m.routes.handle(caller, "POST", path, &Value::parse(body).unwrap()).expect("served");
    (status, answer.write())
}

const IN: &str = "/api/mcp/servers/example/sign-in";
const OUT: &str = "/api/mcp/servers/example/sign-out";

/// The consent page's address of a sign-in from this computer.
fn begin(m: &Made) -> String {
    let (status, body) = post(m, HERE, IN, "{}");
    assert_eq!(status, 200, "{body}");
    Value::parse(&body).unwrap().get("url").and_then(Value::as_str).unwrap().to_string()
}

fn decoded(v: &str) -> String {
    v.replace("%3A", ":").replace("%2F", "/")
}

fn param(url: &str, name: &str) -> String {
    let query = url.split_once('?').unwrap().1;
    decoded(query.split('&').find_map(|p| p.strip_prefix(&format!("{name}="))).unwrap())
}

/// The browser comes back; `None` when nothing listens any more.
fn back(url: &str) -> Option<u16> {
    let redirect = param(url, "redirect_uri");
    let authority = redirect.strip_prefix("http://").unwrap().split('/').next().unwrap().to_string();
    let mut socket = TcpStream::connect(&authority).ok()?;
    let request = format!("GET /callback?code=made-code&state={} HTTP/1.1\r\nHost: {authority}\r\n\r\n", param(url, "state"));
    socket.write_all(request.as_bytes()).ok()?;
    let mut text = String::new();
    socket.read_to_string(&mut text).ok()?;
    text.split(' ').nth(1)?.parse().ok()
}

fn until(what: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(10);
    while !what() {
        assert!(Instant::now() < end, "timed out");
        thread::sleep(Duration::from_millis(5));
    }
}

/// A closed listener stops accepting within moments.
fn gone(url: &str) {
    until(|| back(url).is_none());
}

/// Time for a finishing thread that should keep nothing.
fn settle() {
    thread::sleep(Duration::from_millis(200));
}

fn recorded(name: &str) -> (u16, Value) {
    let line = include_str!("fixtures/oauth.jsonl").lines().find(|l| l.starts_with(r#"{"t":"routes""#)).unwrap();
    let all = Value::parse(&line.replace("<server>", S)).unwrap();
    let part = all.get(name).unwrap();
    (part.get("status").and_then(Value::as_f64).unwrap() as u16, part.get("body").unwrap().clone())
}

#[test]
fn the_answers_are_the_recorded_ones() {
    let m = made();
    let same = |(status, body): (u16, String), name: &str| {
        let (want_status, want) = recorded(name);
        assert_eq!((status, Value::parse(&body).unwrap()), (want_status, want), "{name}");
    };
    same(post(&m, AWAY, IN, "{}"), "signInFromAnotherDevice");
    same(post(&m, AWAY, IN, r#"{"where":"pc-browser"}"#), "signInFromAnotherDeviceOnPc");
    assert_eq!(post(&m, PHONE, IN, "{}").0, 403);
    // The 403 comes before anything is looked up or sent.
    assert_eq!(post(&m, AWAY, "/api/mcp/servers/none/sign-in", "{}").0, 403);
    assert!(m.web.asked.lock().unwrap().is_empty());
    same(post(&m, HERE, "/api/mcp/servers/none/sign-in", "{}"), "signInUnknown");
    let url = begin(&m);
    assert_eq!(url.split('?').next(), recorded("signInHere").1.get("url").and_then(Value::as_str));
    assert_eq!(param(&url, "scope"), "notes.read");
    same(post(&m, HERE, OUT, "{}"), "signOut");
}

#[test]
fn only_these_two_routes_are_served() {
    let m = made();
    for (method, path) in [("GET", "/api/mcp/callback?code=x&state=y"), ("GET", IN), ("GET", OUT), ("POST", "/api/mcp/servers/example/reconnect"), ("POST", "/api/mcp")] {
        assert!(m.routes.handle(HERE, method, path, &Value::Obj(Vec::new())).is_none(), "{method} {path}");
    }
}

#[test]
fn a_whole_sign_in_and_out() {
    for (revoke, tokens) in [(200, "revoked"), (500, "failed"), (0, "forgotten")] {
        let m = made();
        *m.web.revoke.lock().unwrap() = revoke;
        assert_eq!(back(&begin(&m)), Some(200));
        until(|| *m.servers.reconnected.lock().unwrap() == 1);
        let held = m.holder.get("example").unwrap();
        assert_eq!((held.access_token.as_str(), held.client_id.as_str(), held.scope.as_deref(), held.at), ("made-access", "made-client", Some("notes.read"), Some(1000.0)));
        assert_eq!(m.holder.changes().len(), 1, "the app is still to seal it");
        let (status, body) = post(&m, PHONE, OUT, "{}");
        assert_eq!((status, body), (200, format!(r#"{{"ok":true,"tokens":"{tokens}"}}"#)));
        assert!(m.holder.get("example").is_none());
        assert!(m.holder.changes()[0].sign_in.is_none(), "the app is to forget it");
        assert_eq!(*m.servers.reconnected.lock().unwrap(), 2);
        // The registered client is used again.
        begin(&m);
        assert_eq!(m.web.count("POST /register"), 1);
    }
}

#[test]
fn the_phone_never_gets_the_address() {
    let m = made();
    let (status, body) = post(&m, PHONE, IN, r#"{"where":"pc-browser"}"#);
    assert_eq!((status, body.as_str()), (200, r#"{"opened":"pc-browser"}"#));
    let url = m.window.opened.lock().unwrap()[0].clone();
    assert_eq!(back(&url), Some(200));
    until(|| m.holder.get("example").is_some());

    *m.window.closed.lock().unwrap() = true;
    let (status, body) = post(&m, PHONE, IN, r#"{"where":"pc-browser"}"#);
    assert_eq!((status, body.as_str()), (400, r#"{"error":"KesherAI's browser is not open on the PC."}"#));
    gone(&m.window.opened.lock().unwrap()[1].clone());
}

#[test]
fn stop_closes_a_waiting_sign_in() {
    let m = made();
    let url = begin(&m);
    m.holder.stop();
    gone(&url);
    settle();
    assert!(m.holder.get("example").is_none() && m.holder.changes().is_empty());
    // After the Stop the client is registered again, and a new sign-in works.
    assert_eq!(back(&begin(&m)), Some(200));
    assert_eq!(m.web.count("POST /register"), 2);
    until(|| m.holder.get("example").is_some());
}

#[test]
fn a_stop_while_registering_hands_out_no_page() {
    let m = made();
    let holder = Arc::clone(&m.holder);
    m.web.when("/register", move || holder.stop());
    let (status, body) = post(&m, HERE, IN, "{}");
    assert_eq!((status, body.as_str()), (400, r#"{"error":"The sign-in was stopped."}"#));
}

#[test]
fn a_sign_in_that_ends_after_a_stop_or_an_end_of_the_server_is_not_kept() {
    let ends: [fn(&Holder); 4] = [Holder::stop, |h| h.sign_out("example"), |h| h.forget("example"), |h| h.remove("example")];
    for end in ends {
        let m = made();
        let holder = Arc::clone(&m.holder);
        // It happens while the code is being traded for the tokens.
        m.web.when("/token", move || end(&holder));
        assert_eq!(back(&begin(&m)), Some(200));
        until(|| m.web.count("POST /token") == 1);
        settle();
        assert!(m.holder.get("example").is_none() && m.holder.changes().is_empty());
        assert_eq!(*m.servers.reconnected.lock().unwrap(), 0);
    }
}

#[test]
fn a_newer_sign_in_closes_the_earlier_one() {
    let m = made();
    let first = begin(&m);
    let second = begin(&m);
    // The same port may be taken again, so the earlier page's `state` is what no longer works.
    assert_ne!(back(&first), Some(200));
    settle();
    assert!(m.holder.get("example").is_none());
    assert_ne!(param(&first, "state"), param(&second, "state"));
}

#[test]
fn a_moved_server_keeps_nothing() {
    let m = made();
    let url = begin(&m);
    *m.servers.url.lock().unwrap() = Some("https://moved.example/mcp".into());
    assert_eq!(back(&url), Some(200));
    until(|| m.web.count("POST /token") == 1);
    settle();
    assert!(m.holder.get("example").is_none());
}

#[test]
fn a_refused_code_drops_the_kept_client() {
    let m = made();
    assert_eq!(back(&begin(&m)), Some(200));
    until(|| m.holder.get("example").is_some());
    *m.web.refuse_code.lock().unwrap() = true;
    assert_eq!(back(&begin(&m)), Some(200));
    until(|| m.holder.registered("example").is_none());
    begin(&m);
    assert_eq!(m.web.count("POST /register"), 2);
}
