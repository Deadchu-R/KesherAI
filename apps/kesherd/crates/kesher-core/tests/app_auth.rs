//! appauth/app_auth.rs against the app's real auth hook (tools/identity/fixtures/app-auth.ts): the same accept or
//! refuse for every request, and the refusals the fixture cannot send.

mod golden;

use kesher_core::appauth::app_auth::*;
use kesher_core::appauth::guards::{Headers, Lockout};
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no list {key}"),
    }
}

/// 2027, between the fixture's year 2000 and year 2999.
const NOW: u64 = 1_800_000_000_000;

#[test]
fn same_as_typescript() {
    let cases = golden::cases("app-auth");
    let keys = &cases[0].1;
    let devices: Vec<Device> = list(keys, "devices")
        .iter()
        .map(|d| Device {
            id: Some(text(d, "id").into()),
            name: text(d, "name").into(),
            hash: text(d, "hash").into(),
            scope: Some(text(d, "scope").to_string()).filter(|s| !s.is_empty()),
            // The fixture's two dates.
            last_seen: match text(d, "lastSeen").get(..4) {
                Some("2000") => Some(Some(946_684_800_000)),
                Some(_) => Some(Some(32_472_144_000_000)),
                None => None,
            },
        })
        .collect();
    let mut seen = 0;
    // As in the app, the wrong tokens are counted across every case (one count per running server).
    let mut lockout = Lockout::default();
    for (_, group) in &cases[1..] {
        let set = group.get("state").unwrap();
        let state = AuthState {
            token: Some(text(set, "token").into()),
            require_key_locally: set.get("requireKeyLocally") == Some(&Value::Bool(true)),
            hostname: text(keys, "hostname").into(),
            devices: devices.clone(),
            devices_only: set.get("devicesOnly") == Some(&Value::Bool(true)),
            idle_days: set.get("idleDays").and_then(Value::as_f64).unwrap(),
            watches: vec![Watch { name: "wrist".into(), hash: text(keys, "watch").into(), until: None }],
            api_key_hashes: vec![text(keys, "apiKey").into()],
            plugin_files_key: "made-up-plugin-key".into(),
        };
        for r in list(group, "requests") {
            let Some(Value::Obj(members)) = r.get("headers") else { panic!("headers") };
            let headers: Vec<(String, String)> = members.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
            let url = text(r, "url").replace("PLUGIN_KEY", &state.plugin_files_key);
            let request = AuthRequest { method: text(r, "method"), url: &url, ip: text(r, "ip"), headers: Headers(&headers), now: NOW };
            let (status, error, device) = match decide(request, &state, &mut lockout) {
                Decision::Allow(Caller::Device(i)) => (200, String::new(), state.devices[i].name.clone()),
                Decision::Allow(_) => (200, String::new(), String::new()),
                Decision::Refuse(status, error) => (status, if status == 400 { String::new() } else { error }, String::new()),
            };
            let expected = r.get("status").and_then(Value::as_f64).unwrap() as u16;
            assert_eq!((status, error.as_str(), device.as_str()), (expected, text(r, "error"), text(r, "device")), "{}: {}", text(group, "name"), r.write());
            seen += 1;
        }
    }
    assert!(seen > 1000, "{seen}");
}

#[test]
fn stricter_refusals() {
    let token = "shared-token-0123456789";
    let device = "kd_made-up";
    let state = AuthState { token: Some(token.into()), hostname: "pc".into(), idle_days: 1.0, devices: vec![Device { name: "d".into(), hash: String::new(), ..Device::default() }], ..AuthState::default() };
    let headers = vec![("host".to_string(), "pc".to_string())];
    let decide_url = |url: &str| decide(AuthRequest { method: "GET", url, ip: "192.168.1.2", headers: Headers(&headers), now: NOW }, &state, &mut Lockout::default());
    let twice = format!("/api/x?token={token}&token={token}");
    assert!(matches!(decide_url(&twice), Decision::Refuse(400, _)));
    assert!(matches!(decide_url(&format!("/api/x?token={device}")), Decision::Refuse(401, _)), "an empty hash matches no key");
    assert!(matches!(decide_url("/api/x?token="), Decision::Refuse(401, _)));
    assert!(matches!(decide_url("/api/plugin-files//a"), Decision::Refuse(401, _)), "no plugin key set");
    assert!(!watch_scope_allows("DELETE", "/api/watch/approvals"));
    assert!(!watch_scope_allows("POST", "/api/watch/approvals/../ask-1234/approve"));
}
