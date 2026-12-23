//! appauth/guards.rs against the app's own functions (tools/identity/fixtures/app-guards.ts), and its refusals.

mod golden;

use kesher_core::appauth::guards::*;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn headers(v: &Value) -> Vec<(String, String)> {
    match v.get("headers") {
        Some(Value::Obj(members)) => members.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect(),
        _ => Vec::new(),
    }
}

fn num(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_f64).unwrap() as u64
}

#[test]
fn same_as_typescript() {
    for (line, case) in golden::cases("app-guards") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let flag = |key: &str| input.get(key) == Some(&Value::Bool(true));
        match text(&case, "fn") {
            "localHost" => {
                let host = input.get("host").and_then(Value::as_str).map(|h| h.replace("OWN", "Test-PC"));
                assert_eq!(&Value::Bool(local_host(host.as_deref(), "Test-PC")), out, "{line}");
            }
            "isLocalRequest" => assert_eq!(&Value::Bool(is_local_request(text(input, "ip"), Headers(&headers(input)), "Test-PC")), out, "{line}"),
            "clientAddress" => assert_eq!(client_address(text(input, "ip"), Headers(&headers(input))), out.as_str().unwrap(), "{line}"),
            "allowedOrigin" => {
                let got = allowed_origin(text(input, "origin"), Some(text(input, "host")), text(input, "path"), flag("local"));
                assert_eq!(&Value::Bool(got), out, "{line}");
            }
            "guestOf" => {
                let got = guest_of(text(input, "scope")).map(|(id, edit)| Value::Obj(vec![("projectId".into(), Value::text(id)), ("role".into(), Value::text(if edit { "edit" } else { "read" }))]));
                assert_eq!(&got.unwrap_or(Value::Null), out, "{line}");
            }
            "quota" => {
                let mut quota = GuestQuota::default();
                let took: Vec<Value> = (0..4).map(|_| quota.take("g", 3, "2026-01-01").map_or(Value::number(-1.0), |n| Value::number(n.into()))).collect();
                assert_eq!(&Value::Arr(took), out.get("took").unwrap(), "{line}");
                assert_eq!(u64::from(quota.left("g", 3, "2026-01-01")), num(out, "left"));
                assert_eq!(quota.left("g", 3, "2026-01-02"), 3, "a new day");
            }
            "watch" => {
                let (Value::Arr(steps), Value::Arr(outs)) = (input, out) else { panic!("arrays") };
                let mut watch = GuestWatch::default();
                for (step, expected) in steps.iter().zip(outs) {
                    let got: Vec<Value> = (0..num(step, "times"))
                        .map(|_| {
                            let request = GuestRequest {
                                guest: "g",
                                address: text(step, "address"),
                                status: num(step, "status") as u16,
                                now: num(step, "now"),
                                hour: num(step, "hour") as u32,
                                night: step.get("night") == Some(&Value::Bool(true)),
                                counted: step.get("counted") == Some(&Value::Bool(true)),
                            };
                            Value::Arr(watch.see(request).into_iter().map(Value::text).collect())
                        })
                        .collect();
                    assert_eq!(&Value::Arr(got), expected, "{}", step.write());
                }
            }
            other => panic!("unknown {other}"),
        }
    }
}

#[test]
fn paths_and_other_sites_are_refused() {
    assert_eq!(read_path("/%61pi//x%2Fy?token=%zz").as_deref(), Some("/api/x/y"));
    for bad in ["/api/%zz", "/api/%4", "/api/%ff", "/api/%+1"] {
        assert_eq!(read_path(bad), None, "{bad}");
    }
    let head = |pairs: &[(&str, &str)]| pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
    let refused = |method, path, pairs: &[(&str, &str)]| refuses_other_site(method, path, "127.0.0.1", Headers(&head(pairs)), "pc");
    let evil = ("origin", "http://evil.example");
    for path in ["/api/x", "/comfy-ui/prompt", "/mcp"] {
        assert!(refused("POST", path, &[evil]), "{path}");
        assert!(refused("GET", path, &[("origin", "null")]), "{path}");
        assert!(refused("GET", path, &[("sec-fetch-site", "cross-site")]), "{path}");
    }
    assert!(!refused("GET", "/index.html", &[evil]));
    let back = [("sec-fetch-site", "cross-site"), ("sec-fetch-mode", "navigate")];
    assert!(!refused("GET", "/api/google/callback", &back));
    assert!(refused("POST", "/api/google/callback", &back));
    assert!(refused("GET", "/api/google/callback/x", &back));
    assert!(!cors_allows("/api/x", "127.0.0.1", Headers(&head(&[evil])), "pc"));
    assert!(cors_allows("/v1/models", "127.0.0.1", Headers(&head(&[evil])), "pc"));
}

#[test]
fn twenty_wrong_tokens_lock_an_address_for_ten_minutes() {
    let mut lockout = Lockout::default();
    for i in 0..19 {
        lockout.fail("a", 1000 + i);
    }
    assert!(!lockout.locked("a", 2000));
    lockout.fail("a", 2000);
    assert!(lockout.locked("a", 2001));
    assert!(!lockout.locked("b", 2001));
    lockout.fail("b", 2002);
    assert!(lockout.locked("a", 600_999), "others do not clear it");
    assert!(!lockout.locked("a", 601_000));
}
