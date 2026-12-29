//! SIGN-03 and SIGN-04's kesherd side: one refresh per server, the rotated token waiting for the app, and the app's
//! commands. A made-up sign-in service in memory.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use kesher_core::json::Value;
use kesher_core::mcp::SignIns;
use kesher_core::net::loopback::HttpResponse;
use kesher_core::oauth::flow::Web;
use kesher_core::oauth::link;
use kesher_core::oauth::refresh::Refresher;
use kesher_core::oauth::tokens::{Holder, SignIn};

type During = Box<dyn FnOnce() + Send>;

#[derive(Default, Clone)]
struct Service {
    calls: Arc<AtomicUsize>,
    bodies: Arc<Mutex<Vec<String>>>,
    answer: Arc<Mutex<Option<(u16, String)>>>,
    during: Arc<Mutex<Option<During>>>,
}

impl Web for Service {
    fn send(&self, _: &str, _: &str, _: &[(&str, &str)], body: &[u8], _: Duration) -> Result<HttpResponse, String> {
        let n = self.calls.fetch_add(1, Ordering::SeqCst) + 2;
        self.bodies.lock().unwrap().push(String::from_utf8_lossy(body).into_owned());
        if let Some(during) = self.during.lock().unwrap().take() {
            during();
        }
        std::thread::sleep(Duration::from_millis(100));
        let fresh = format!(r#"{{"access_token":"access-{n}","refresh_token":"refresh-{n}","expires_in":3600}}"#);
        let (status, body) = self.answer.lock().unwrap().clone().unwrap_or((200, fresh));
        Ok(HttpResponse { status, headers: Vec::new(), body: body.into_bytes() })
    }
}

fn sign_in() -> SignIn {
    SignIn {
        access_token: "access-1".into(),
        refresh_token: Some("refresh-1".into()),
        expires_at: Some(1_000.0),
        token_endpoint: "https://as.example/token".into(),
        client_id: "made-up-client".into(),
        resource: "https://a.example/mcp".into(),
        scope: Some("notes.read".into()),
        ..SignIn::default()
    }
}

fn made(now: f64) -> (Service, Arc<Refresher<Service>>) {
    let service = Service::default();
    let holder = Arc::new(Holder::default());
    holder.hand("a", sign_in());
    (service.clone(), Arc::new(Refresher::new(holder, service, move || now)))
}

#[test]
fn two_callers_make_one_refresh() {
    let (service, refresher) = made(0.0);
    let all: Vec<_> = (0..5).map(|_| Arc::clone(&refresher)).map(|r| std::thread::spawn(move || r.renew("a", Some("access-1")))).collect();
    assert!(all.into_iter().all(|t| t.join().unwrap()));
    assert_eq!(service.calls.load(Ordering::SeqCst), 1);
    assert_eq!(service.bodies.lock().unwrap()[0], "grant_type=refresh_token&refresh_token=refresh-1&resource=https%3A%2F%2Fa.example%2Fmcp&client_id=made-up-client");
    let held = refresher.holder().get("a").unwrap();
    assert_eq!((held.refresh_token.as_deref(), held.expires_at, held.scope.as_deref()), (Some("refresh-2"), Some(3_600_000.0), Some("notes.read")));
    assert!(refresher.renew("a", Some("access-1")), "already replaced");
    assert_eq!(service.calls.load(Ordering::SeqCst), 1);
}

#[test]
fn the_app_gets_the_new_token_when_it_returns() {
    let (_, refresher) = made(0.0);
    let holder = Arc::clone(refresher.holder());
    // The app is closed: nothing asks, the change stays.
    assert!(refresher.refresh("a", "access-1"));
    let changes = Value::parse(&link::handle(&holder, r#"{"op":"changes"}"#).unwrap()).unwrap();
    let Some(Value::Arr(all)) = changes.get("changes") else { panic!("no changes") };
    let got = all[0].get("signIn").unwrap();
    assert_eq!(got.get("refreshToken").and_then(Value::as_str), Some("refresh-2"));
    assert_eq!(SignIn::from_value(got), holder.get("a"));
    let version = all[0].get("version").and_then(Value::as_f64).unwrap();
    let answer = link::handle(&holder, &format!(r#"{{"op":"sealed","id":"a","version":{version}}}"#)).unwrap();
    assert_eq!(answer, r#"{"ok":true}"#);
    assert!(holder.changes().is_empty());
    link::handle(&holder, r#"{"op":"hand","signIns":{}}"#).unwrap();
    assert!(holder.get("a").is_none());
    link::handle(&holder, &format!(r#"{{"op":"hand","signIns":{{"b":{}}}}}"#, sign_in().to_value().write())).unwrap();
    assert!(holder.get("b").is_some());
    link::handle(&holder, r#"{"op":"stop"}"#).unwrap();
    assert!(holder.get("b").is_none());
    for bad in ["", "{}", r#"{"op":"read"}"#, r#"{"op":"hand"}"#] {
        assert_eq!(link::handle(&holder, bad), Err("not a sign-in command"), "{bad}");
    }
}

#[test]
fn a_token_goes_only_to_its_origin_and_is_renewed_before_it_ends() {
    let (service, refresher) = made(0.0);
    assert_eq!(refresher.token("a", "https://evil.example/mcp"), None);
    assert_eq!(refresher.token("a", "http://a.example/mcp"), None);
    assert_eq!(service.calls.load(Ordering::SeqCst), 0);
    // It ends within a minute (1000 ms from now = 0).
    assert_eq!(refresher.token("a", "https://a.example/other").as_deref(), Some("access-2"));
}

#[test]
fn a_refused_grant_is_forgotten_and_another_failure_is_not() {
    let (service, refresher) = made(0.0);
    *service.answer.lock().unwrap() = Some((400, r#"{"error":"temporarily_unavailable"}"#.into()));
    assert!(!refresher.renew("a", Some("access-1")));
    assert!(refresher.holder().get("a").is_some() && refresher.holder().changes().is_empty());
    *service.answer.lock().unwrap() = Some((400, r#"{"error":"invalid_grant"}"#.into()));
    assert!(!refresher.renew("a", Some("access-1")));
    assert!(refresher.holder().get("a").is_none());
    assert_eq!(refresher.holder().changes()[0].sign_in, None);
}

#[test]
fn stop_or_sign_out_during_a_refresh_keeps_nothing() {
    for stop in [true, false] {
        let (service, refresher) = made(0.0);
        let holder = Arc::clone(refresher.holder());
        *service.during.lock().unwrap() = Some(Box::new(move || if stop { holder.stop() } else { holder.remove("a") }));
        assert!(!refresher.renew("a", Some("access-1")));
        assert!(refresher.holder().get("a").is_none() && refresher.holder().changes().is_empty());
    }
}
