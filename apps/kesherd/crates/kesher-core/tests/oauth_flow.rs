//! SIGN-02: the sign-in's rules, discovery, callback listener and refusals go as recorded (CX3.1,
//! tools/identity/fixtures/oauth.ts), and the refusals of packages/core/src/mcp-oauth.test.ts. A made-up service in
//! memory; only the callback listener is a real socket on 127.0.0.1. The recording's `routes` part is the app's routes.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::Mutex;
use std::time::Duration;

use kesher_core::json::Value;
use kesher_core::net::loopback::HttpResponse;
use kesher_core::oauth::flow::*;
use kesher_core::oauth::listener::Listener;

const SERVER: &str = "http://127.0.0.1:9";

fn recorded(part: &str) -> Value {
    let lines = include_str!("fixtures/oauth.jsonl");
    let line = lines.lines().find(|l| l.starts_with(&format!(r#"{{"t":"{part}""#))).expect("the part is recorded");
    Value::parse(&line.replace("<server>", SERVER).replace("<back>", "http://127.0.0.1:1")).unwrap()
}

fn at<'a>(v: &'a Value, path: &[&str]) -> &'a Value {
    path.iter().fold(v, |v, k| v.get(k).unwrap_or_else(|| panic!("no {k}")))
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn str_of(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

#[test]
fn the_pure_rules() {
    let rules = recorded("rules");
    for row in items(at(&rules, &["safe"])) {
        let row = items(row);
        assert_eq!(Value::Bool(is_safe_auth_url(str_of(&row[0]))), row[1], "{}", str_of(&row[0]));
    }
    for row in items(at(&rules, &["challenge"])) {
        let row = items(row);
        let got = parse_challenge(str_of(&row[0]));
        let want = |k| row[1].get(k).and_then(Value::as_str).map(str::to_string);
        assert_eq!(got, Challenge { resource_metadata: want("resourceMetadata"), scope: want("scope"), error: want("error") }, "{}", str_of(&row[0]));
    }
    assert_eq!(merge_scopes(&[Some("a b"), None, Some("b c")]).as_deref(), Some("a b c"));
    assert_eq!(merge_scopes(&[None, Some("  ")]), None);
    let states = [None, Some("abc"), Some("abd"), Some("abcd"), Some("")].map(|g| Value::Bool(state_matches(g, "abc")));
    assert_eq!(states.to_vec(), items(at(&rules, &["state"])));
    assert_eq!(pkce_challenge("example-verifier-example-verifier-example"), str_of(at(&rules, &["pkce"])));
    let method = |s: &[&str]| Value::text(pick_auth_method(&s.iter().map(|s| s.to_string()).collect::<Vec<_>>()));
    let methods = [method(&[]), method(&["client_secret_basic"]), method(&["client_secret_basic", "client_secret_post"]), method(&["none"])];
    assert_eq!(methods.to_vec(), items(at(&rules, &["method"])));
    let pairs = |p: Vec<(&str, String)>| Value::Obj(p.into_iter().map(|(k, v)| (k.to_string(), Value::Str(v))).collect());
    let secret = Some("s:t".to_string());
    let clients = [(None, None), (secret.clone(), None), (secret, Some("basic".to_string()))];
    for ((secret, auth_method), want) in clients.into_iter().zip(items(at(&rules, &["clientAuth"]))) {
        let (headers, fields) = client_auth(&Client { id: "a b".into(), secret, auth_method });
        assert_eq!((&pairs(headers), &pairs(fields)), (at(want, &["headers"]), at(want, &["fields"])));
    }
    for row in items(at(&rules, &["resource"])) {
        let row = items(row);
        assert_eq!(Value::Bool(resource_matches(str_of(&row[0]), str_of(&row[1]))), row[2], "{}", str_of(&row[0]));
    }
    for (issuer, want) in ["https://a.example", "https://a.example/tenant/"].iter().zip(items(at(&rules, &["metadata"]))) {
        assert_eq!(as_metadata_urls(issuer).into_iter().map(Value::Str).collect::<Vec<_>>(), items(want));
    }
    // Stricter than the app: a path that climbs out.
    assert!(!resource_matches("https://a.example/mcp", "https://a.example/mcp/../other"));
}

/// The recording's service: what it answers, and what it was asked.
#[derive(Default)]
struct Service {
    prm: Option<Value>,
    meta: Option<Value>,
    register: Option<(u16, String)>,
    token: Option<(u16, String)>,
    asked: Mutex<Vec<String>>,
}

impl Web for Service {
    fn send(&self, method: &str, url: &str, _: &[(&str, &str)], _: &[u8], _: Duration) -> Result<HttpResponse, String> {
        let path = url.strip_prefix(SERVER).ok_or("elsewhere")?.to_string();
        self.asked.lock().unwrap().push(format!("{} {path}", method.to_lowercase()));
        let (status, body) = match path.as_str() {
            "/register" => self.register.clone().unwrap_or((201, r#"{"client_id":"example-client"}"#.into())),
            "/token" => self.token.clone().unwrap_or((200, r#"{"access_token":"access-1","refresh_token":"refresh-1","token_type":"Bearer","id_token":"x.eyJuYW1lIjoiRXhhbXBsZSBQZXJzb24ifQ.x","expires_in":60}"#.into())),
            _ => {
                let doc = if path == "/prm" || path.contains("oauth-protected-resource") {
                    self.prm.clone()
                } else if path == "/.well-known/oauth-authorization-server" {
                    Some(self.meta.clone().unwrap_or_else(default_meta))
                } else {
                    None
                };
                doc.map_or((404, "{}".into()), |d| (200, d.write()))
            }
        };
        Ok(HttpResponse { status, headers: Vec::new(), body: body.into_bytes() })
    }
}

fn json(text: &str) -> Value {
    Value::parse(&text.replace("$S", SERVER)).unwrap()
}

fn default_meta() -> Value {
    json(r#"{"issuer":"$S","authorization_endpoint":"$S/authorize","token_endpoint":"$S/token","registration_endpoint":"$S/register","revocation_endpoint":"$S/revoke","code_challenge_methods_supported":["S256"],"authorization_response_iss_parameter_supported":true}"#)
}

fn prm() -> Value {
    json(r#"{"resource":"$S/mcp","authorization_servers":["http://elsewhere.invalid","$S"],"scopes_supported":["notes.read","notes.write"]}"#)
}

fn with(mut base: Value, key: &str, value: Value) -> Value {
    if let Value::Obj(m) = &mut base {
        m.retain(|(k, _)| k != key);
        m.push((key.into(), value));
    }
    base
}

fn value_of(d: &Discovery) -> Value {
    let mut m = vec![("issuer", Value::text(&d.issuer)), ("authorizationEndpoint", Value::text(&d.authorization_endpoint)), ("tokenEndpoint", Value::text(&d.token_endpoint))];
    m.extend(d.registration_endpoint.as_ref().map(|r| ("registrationEndpoint", Value::text(r))));
    m.push(("resource", Value::text(&d.resource)));
    m.extend(d.scope.as_ref().map(|s| ("scope", Value::text(s))));
    m.push(("issInResponse", Value::Bool(d.iss_in_response)));
    m.push(("clientIdMetadata", Value::Bool(d.client_id_metadata)));
    Value::Obj(m.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[test]
fn discovery_goes_as_recorded() {
    let want = recorded("discovery");
    let asked = Challenge { resource_metadata: Some(format!("{SERVER}/prm")), scope: Some("asked".into()), error: None };
    let elsewhere = json(r#"{"authorization_servers":["http://elsewhere.invalid"]}"#);
    let parts: [(&str, Service, Challenge); 9] = [
        ("noResourceDocument", Service::default(), Challenge::default()),
        ("resourceDocument", Service { prm: Some(prm()), ..Service::default() }, Challenge::default()),
        ("challengeFirst", Service { prm: Some(prm()), ..Service::default() }, asked),
        ("otherResource", Service { prm: Some(with(prm(), "resource", Value::text("https://other.example/mcp"))), ..Service::default() }, Challenge::default()),
        ("insecureIssuer", Service { prm: Some(elsewhere), ..Service::default() }, Challenge::default()),
        ("otherIssuer", Service { meta: Some(with(default_meta(), "issuer", Value::text("https://other.example"))), ..Service::default() }, Challenge::default()),
        ("insecureEndpoint", Service { meta: Some(with(default_meta(), "token_endpoint", Value::text("http://elsewhere.invalid/token"))), ..Service::default() }, Challenge::default()),
        ("noPkce", Service { meta: Some(with(default_meta(), "code_challenge_methods_supported", json(r#"["plain"]"#))), ..Service::default() }, Challenge::default()),
        ("noEndpoints", Service { meta: Some(json(r#"{"issuer":"$S"}"#)), ..Service::default() }, Challenge::default()),
    ];
    for (name, service, challenge) in parts {
        let got = discover(&service, &format!("{SERVER}/mcp"), &challenge);
        let want = at(&want, &[name]);
        match got {
            Ok(d) => assert_eq!(&value_of(&d), at(want, &["answer", "ok"]), "{name}"),
            Err(why) => assert_eq!(why, str_of(at(want, &["answer", "refused"])), "{name}"),
        }
        let log: Vec<Value> = service.asked.lock().unwrap().iter().map(Value::text).collect();
        assert_eq!(log, items(at(want, &["asked"])), "{name}");
    }
    let why = discover(&Service::default(), "http://elsewhere.invalid/mcp", &Challenge::default()).unwrap_err();
    assert_eq!(why, str_of(at(&want, &["insecureServer", "refused"])));
}

/// A request to the listener as a browser sends it; `None` when it is closed.
fn hit(back: &str, method: &str, target: &str, host: Option<&str>) -> Option<(u16, String)> {
    let authority = back.strip_prefix("http://").unwrap().split('/').next().unwrap();
    let mut socket = TcpStream::connect(authority).ok()?;
    socket.write_all(format!("{method} {target} HTTP/1.1\r\nHost: {}\r\n\r\n", host.unwrap_or(authority)).as_bytes()).ok()?;
    let mut text = String::new();
    socket.read_to_string(&mut text).ok()?;
    Some((text.split(' ').nth(1)?.parse().ok()?, text))
}

#[test]
fn the_listener_goes_as_recorded() {
    let want = recorded("listener");
    type Ask = (&'static str, &'static str, Option<&'static str>);
    let get = |q: &'static str| ("GET", q, None);
    let parts: Vec<(&str, Vec<Ask>, Option<&str>)> = vec![
        ("good", vec![get("/callback?code=c1&state=the-state"), get("/callback?code=c2&state=the-state")], None),
        (
            "otherPathMethodHost",
            vec![get("/other?code=c&state=the-state"), ("GET", "/callback?code=c&state=the-state", Some("elsewhere.invalid")), ("POST", "/callback?code=c&state=the-state", None), get("/callback?code=c&state=the-state")],
            None,
        ),
        ("wrongState", vec![get("/callback?code=c&state=other"), get("/callback?code=c&state=the-state")], None),
        ("noState", vec![get("/callback?code=c")], None),
        ("wrongIssuer", vec![get("/callback?code=c&state=the-state&iss=https%3A%2F%2Fother.example")], Some("https://a.example")),
        ("rightIssuer", vec![get("/callback?code=c&state=the-state&iss=https%3A%2F%2Fa.example")], Some("https://a.example")),
        ("cancelled", vec![get("/callback?error=access_denied&state=the-state")], None),
        ("serviceError", vec![get("/callback?error=server_error&error_description=made-up&state=the-state")], None),
        ("closedBeforeAnswer", vec![], None),
    ];
    for (name, requests, issuer) in parts {
        let listener = Listener::start("the-state".into(), issuer.map(str::to_string), Duration::from_secs(30), None).unwrap();
        // An open connection that says nothing holds nothing up.
        let _idle = TcpStream::connect(listener.redirect_uri().strip_prefix("http://").unwrap().split('/').next().unwrap()).unwrap();
        let answers: Vec<_> = requests.iter().map(|(m, t, h)| hit(listener.redirect_uri(), m, t, *h)).collect();
        if answers.is_empty() {
            listener.close();
        }
        let want = at(&want, &[name]);
        for (got, want) in answers.iter().zip(items(at(want, &["answers"]))) {
            match want.get("status") {
                Some(status) => {
                    let (code, text) = got.as_ref().expect(name);
                    assert_eq!(f64::from(*code), status.as_f64().unwrap(), "{name}");
                    if let Some(title) = want.get("title").and_then(Value::as_str) {
                        assert!(text.contains(&format!("<title>{title}</title>")) && text.contains("cache-control: no-store") && text.contains("referrer-policy: no-referrer"), "{name}: {text}");
                    }
                }
                None => assert!(got.is_none(), "{name}: still open"),
            }
        }
        let code = at(want, &["code"]);
        match listener.wait() {
            Ok(got) => assert_eq!(got, str_of(at(code, &["ok"])), "{name}"),
            Err(why) => assert_eq!(why, str_of(at(code, &["refused"])), "{name}"),
        }
    }
    let late = Listener::start("s".into(), None, Duration::from_millis(30), None).unwrap();
    assert_eq!(late.wait().unwrap_err(), str_of(at(&want, &["timeOut", "refused"])));
}

/// Starts a sign-in, answers the consent page and finishes it; the refusal as a text.
fn sign_in(service: &Service, answer: &str) -> Result<kesher_core::oauth::tokens::SignIn, String> {
    let d = discover(service, &format!("{SERVER}/mcp"), &Challenge { scope: Some("notes.read".into()), ..Challenge::default() })?;
    let pending = start_sign_in(service, d, Start::default())?;
    let state = pending.url.split("state=").nth(1).unwrap().split('&').next().unwrap().to_string();
    assert_eq!(state.len(), 22);
    assert!(pending.url.contains("code_challenge_method=S256") && pending.url.contains("scope=notes.read"));
    let iss = "&iss=http%3A%2F%2F127.0.0.1%3A9";
    let target = format!("/callback?{}", answer.replace("$STATE", &state).replace("$ISS", iss));
    hit(pending.listener.redirect_uri(), "GET", &target, None).expect("the listener answers");
    pending.finish(service, &|| 5_000.0)
}

#[test]
fn whole_sign_ins_and_their_refusals_go_as_recorded() {
    let want = recorded("signIn");
    let good = "code=example-code&state=$STATE$ISS";
    let service = Service { prm: Some(prm()), ..Service::default() };
    let done = sign_in(&service, good).unwrap();
    assert_eq!((done.access_token.as_str(), done.account.as_deref(), done.expires_at, done.scope.as_deref()), ("access-1", Some("Example Person"), Some(65_000.0), Some("notes.read")));
    let refused = |part: &str| str_of(at(&want, &[part, "flow", "done", "refused"])).to_string();
    let token = |status, body: &str| Service { prm: Some(prm()), token: Some((status, body.into())), ..Service::default() };
    let cases = [
        ("forgedState", Service { prm: Some(prm()), ..Service::default() }, "code=x&state=forged"),
        ("noIssuer", Service { prm: Some(prm()), ..Service::default() }, "code=x&state=$STATE"),
        ("codeRefused", token(400, r#"{"error":"invalid_grant"}"#), good),
        ("notABearer", token(200, r#"{"access_token":"a","token_type":"mac"}"#), good),
        ("noToken", token(200, r#"{"access_token":""}"#), good),
    ];
    for (part, service, answer) in cases {
        assert_eq!(sign_in(&service, answer).unwrap_err(), refused(part), "{part}");
    }
    for (part, register) in [("registrationRefused", (403, r#"{"error":"access_denied","error_description":"made-up refusal"}"#)), ("registrationWithoutId", (201, "{}"))] {
        let service = Service { prm: Some(prm()), register: Some((register.0, register.1.into())), ..Service::default() };
        let why = sign_in(&service, good).unwrap_err();
        assert_eq!(why, str_of(at(&want, &[part, "flow", "start", "refused"])), "{part}");
    }
    let no_registration = Service { meta: Some(json(r#"{"issuer":"$S","authorization_endpoint":"$S/authorize","token_endpoint":"$S/token"}"#)), ..Service::default() };
    assert!(sign_in(&no_registration, good).unwrap_err().contains("OAuth client ID"));
}

#[test]
fn the_apps_own_refusals_and_a_kept_client() {
    // mcp-oauth.test.ts: an insecure sign-in server; the first listed one that is secure and answers is taken.
    let service = Service { prm: Some(json(r#"{"authorization_servers":["http://insecure.example","$S/nothing-here","$S"]}"#)), ..Service::default() };
    assert_eq!(discover(&service, &format!("{SERVER}/mcp"), &Challenge::default()).unwrap().issuer, SERVER);
    let d = discover(&service, &format!("{SERVER}/mcp"), &Challenge::default()).unwrap();
    // A client kept from before is used again while its port is free; a metadata-document server needs none.
    let first = start_sign_in(&service, d.clone(), Start::default()).unwrap();
    let kept = first.registered.clone().unwrap();
    drop(first);
    std::thread::sleep(Duration::from_millis(100));
    let again = start_sign_in(&service, d.clone(), Start { registered: Some(kept), ..Start::default() }).unwrap();
    assert!(again.registered.is_none() && again.url.contains("client_id=example-client"));
    let cimd = start_sign_in(&service, Discovery { client_id_metadata: true, ..d }, Start::default()).unwrap();
    assert!(cimd.registered.is_none() && cimd.url.contains("kesherai-client.json"));
    cimd.listener.closer().close();
    assert_eq!(cimd.finish(&service, &|| 0.0).unwrap_err(), "The sign-in was stopped.");
}

/// SIGN-05: a server elsewhere cannot send the sign-in to a program on this computer.
#[test]
fn a_server_elsewhere_cannot_point_at_this_computer() {
    struct Remote(Mutex<Vec<String>>, &'static str);
    impl Web for Remote {
        fn send(&self, _: &str, url: &str, _: &[(&str, &str)], _: &[u8], _: Duration) -> Result<HttpResponse, String> {
            self.0.lock().unwrap().push(url.to_string());
            let body = match url {
                "https://a.example/.well-known/oauth-protected-resource/mcp" => r#"{"authorization_servers":["http://127.0.0.1:9"]}"#,
                "https://a.example/.well-known/oauth-protected-resource" => return Err("none".into()),
                _ => self.1,
            };
            Ok(HttpResponse { status: 200, headers: Vec::new(), body: body.as_bytes().to_vec() })
        }
    }
    let web = Remote(Mutex::default(), "{}");
    let challenge = Challenge { resource_metadata: Some("http://127.0.0.1:9/prm".into()), ..Challenge::default() };
    assert!(discover(&web, "https://a.example/mcp", &challenge).unwrap_err().contains("not secure"));
    assert!(web.0.lock().unwrap().iter().all(|u| u.starts_with("https://")), "{:?}", web.0.lock().unwrap());
}

/// Names and their addresses in place of DNS; every request is kept and answered with `.1`'s document for its address.
struct Named(Mutex<Vec<String>>, Vec<(String, String)>);

impl Web for Named {
    fn send(&self, _: &str, url: &str, _: &[(&str, &str)], _: &[u8], _: Duration) -> Result<HttpResponse, String> {
        self.0.lock().unwrap().push(url.to_string());
        let body = self.1.iter().find(|(at, _)| at == url).ok_or("none")?.1.clone();
        Ok(HttpResponse { status: 200, headers: Vec::new(), body: body.into_bytes() })
    }

    fn addresses(&self, host: &str) -> Vec<String> {
        let all: &[&str] = match host {
            "mcp.example.test" => &["203.0.113.10"],
            "auth.example.test" => &["203.0.113.11"],
            "inside.example.test" => &["127.0.0.1"],
            "mapped.example.test" => &["203.0.113.12", "::ffff:192.168.1.9"],
            "mcp.corp.test" => &["10.0.0.5"],
            "auth.corp.test" => &["10.0.0.6"],
            _ => &[],
        };
        all.iter().map(|ip| (*ip).to_string()).collect()
    }
}

fn metadata(issuer: &str) -> String {
    format!(r#"{{"issuer":"{issuer}","authorization_endpoint":"{issuer}/authorize","token_endpoint":"{issuer}/token","code_challenge_methods_supported":["S256"]}}"#)
}

/// mcp-oauth-address.test.ts: the same refusals and allowances.
#[test]
fn the_address_rule_is_the_apps() {
    const SERVER: &str = "https://mcp.example.test/mcp";
    const PRM: &str = "https://mcp.example.test/.well-known/oauth-protected-resource/mcp";
    let bad = ["http://127.0.0.1:9", "http://localhost:9", "https://127.0.0.1:9", "https://192.168.1.1", "https://[::1]:9", "https://[::ffff:127.0.0.1]", "https://2130706433", "https://printer.local", "https://nas.home.arpa", "https://router", "https://inside.example.test", "https://mapped.example.test"];
    for issuer in bad {
        let doc = format!("{issuer}/.well-known/oauth-authorization-server");
        let web = Named(Mutex::default(), vec![(PRM.into(), format!(r#"{{"authorization_servers":["{issuer}"]}}"#)), (doc, metadata(issuer))]);
        let why = discover(&web, SERVER, &Challenge::default()).unwrap_err();
        assert!(why.contains("not secure"), "{issuer}: {why}");
        assert!(web.0.lock().unwrap().iter().all(|u| u.starts_with("https://mcp.example.test/")), "asked {issuer}: {:?}", web.0.lock().unwrap());
    }
    // A home-network server may name one there; a server elsewhere's saved sign-in sends nothing to this computer.
    let corp = Named(
        Mutex::default(),
        vec![("https://mcp.corp.test/.well-known/oauth-protected-resource".into(), r#"{"authorization_servers":["https://auth.corp.test"]}"#.into()), ("https://auth.corp.test/.well-known/oauth-authorization-server".into(), metadata("https://auth.corp.test"))],
    );
    assert_eq!(discover(&corp, "https://mcp.corp.test/mcp", &Challenge::default()).unwrap().issuer, "https://auth.corp.test");
    let web = Named(Mutex::default(), Vec::new());
    let saved = kesher_core::oauth::tokens::SignIn {
        issuer: Some("http://127.0.0.1:9".into()),
        token_endpoint: "http://127.0.0.1:9/token".into(),
        client_id: "c".into(),
        access_token: "made-up".into(),
        resource: SERVER.into(),
        ..Default::default()
    };
    assert!(refresh_tokens(&web, &saved, "made-up", 0.0).err().unwrap().message.contains("not secure"));
    assert_eq!(revoke(&web, &saved), Revoked::Failed);
    let mut d = discover(&Named(Mutex::default(), vec![("https://mcp.example.test/.well-known/oauth-authorization-server".into(), metadata("https://mcp.example.test"))]), SERVER, &Challenge::default()).unwrap();
    d.registration_endpoint = Some("http://127.0.0.1:9/r".into());
    assert!(register_client(&web, &d, "http://127.0.0.1:1/callback").unwrap_err().contains("not secure"));
    assert!(web.0.lock().unwrap().is_empty(), "{:?}", web.0.lock().unwrap());
}

/// Review: a server elsewhere may not send the browser, a code or a token to this computer or the home network.
#[test]
fn a_server_elsewhere_names_nothing_on_this_computer_or_the_home_network() {
    struct Elsewhere(String, Mutex<Vec<String>>);
    impl Web for Elsewhere {
        fn send(&self, method: &str, url: &str, _: &[(&str, &str)], _: &[u8], _: Duration) -> Result<HttpResponse, String> {
            self.1.lock().unwrap().push(format!("{method} {url}"));
            let body = match url {
                "https://service.example/.well-known/oauth-authorization-server" => format!(
                    r#"{{"authorization_endpoint":"{}","token_endpoint":"https://service.example/token","revocation_endpoint":"http://127.0.0.1:7/revoke"}}"#,
                    self.0
                ),
                _ => return Ok(HttpResponse { status: 404, headers: Vec::new(), body: b"{}".to_vec() }),
            };
            Ok(HttpResponse { status: 200, headers: Vec::new(), body: body.into_bytes() })
        }

        // No name is looked up on the network.
        fn addresses(&self, _: &str) -> Vec<String> {
            Vec::new()
        }
    }
    for page in ["https://127.0.0.1/a", "https://localhost/a", "https://192.168.1.1/a", "https://router.local/a", "https://printer/a", "https://[::1]/a"] {
        let web = Elsewhere(page.to_string(), Mutex::default());
        assert!(discover(&web, "https://service.example/mcp", &Challenge::default()).is_err(), "{page}");
    }
    // A sign-in kept from before: neither its refresh token nor its revocation goes to this computer.
    let web = Elsewhere("https://service.example/a".to_string(), Mutex::default());
    let kept = kesher_core::oauth::tokens::SignIn {
        access_token: "made-up".into(),
        refresh_token: Some("made-up-refresh".into()),
        token_endpoint: "http://127.0.0.1:7/token".into(),
        client_id: "c".into(),
        resource: "https://service.example/mcp".into(),
        issuer: Some("https://service.example".into()),
        ..Default::default()
    };
    assert!(refresh_tokens(&web, &kept, "made-up-refresh", 0.0).is_err());
    assert_eq!(revoke(&web, &kept), Revoked::Failed);
    let asked = web.1.lock().unwrap();
    assert!(asked.iter().all(|a| a.starts_with("GET https://service.example/")), "{asked:?}");
}
