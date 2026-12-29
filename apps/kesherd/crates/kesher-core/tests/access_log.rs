//! SH3.3 (part): the access log keeps and tells what the TypeScript does (tools/identity/fixtures/access-log.ts).

mod golden;

use kesher_core::access_log::{AccessLog, Entry, Note};
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn str_of(t: &str) -> Value {
    Value::Str(t.to_string())
}

fn object(fields: Vec<(&str, Option<Value>)>) -> Value {
    Value::Obj(fields.into_iter().filter_map(|(k, v)| Some((k.to_string(), v?))).collect())
}

fn entry(e: &Entry) -> Value {
    object(vec![
        ("at", Some(str_of(&e.at))),
        ("address", Some(str_of(&e.address))),
        ("method", Some(str_of(&e.method))),
        ("path", Some(str_of(&e.path))),
        ("status", Some(Value::number(f64::from(e.status)))),
        ("via", Some(str_of(e.via))),
        ("device", e.device.as_deref().map(str_of)),
        ("kind", e.kind.as_deref().map(str_of)),
        ("ms", e.ms.map(Value::number)),
    ])
}

fn lists(log: &AccessLog) -> Value {
    let visitors = log.visitors().into_iter().map(|v| {
        object(vec![
            ("address", Some(str_of(&v.address))),
            ("first", Some(str_of(&v.first))),
            ("last", Some(str_of(&v.last))),
            ("count", Some(Value::number(v.count as f64))),
            ("via", Some(str_of(v.via))),
            ("agent", v.agent.as_deref().map(str_of)),
        ])
    });
    object(vec![
        ("visitors", Some(Value::Arr(visitors.collect()))),
        ("refused", Some(Value::Arr(log.refused.iter().map(entry).collect()))),
        ("requests", Some(Value::Arr(log.requests.iter().map(entry).collect()))),
    ])
}

#[test]
fn the_access_log_matches_the_typescript() {
    let mut log = AccessLog::default();
    let (mut notes, mut told, mut read) = (0, 0, 0);
    for (written, case) in golden::cases("access-log") {
        if case.get("fn").and_then(Value::as_str) == Some("list") {
            let want = case.get("out").expect("out");
            // The last list is asked after the lists were emptied.
            if items(want.get("requests").expect("requests")).is_empty() {
                log.clear();
            }
            assert_eq!(&lists(&log), want, "list {read}");
            read += 1;
            continue;
        }
        let input = case.get("in").expect("in");
        let text = |key: &str| input.get(key).and_then(Value::as_str);
        let note = Note {
            address: text("address").expect("address"),
            method: text("method").expect("method"),
            path: text("path").expect("path"),
            status: input.get("status").and_then(Value::as_f64).expect("status") as u16,
            tunnel: text("via") == Some("tunnel"),
            agent: text("agent"),
            device: text("device"),
            kind: text("kind"),
            ms: input.get("ms").and_then(Value::as_f64),
        };
        let now = case.get("now").and_then(Value::as_f64).expect("now") as i64;
        let alerts = log.note(&note, now, case.get("at").and_then(Value::as_str).expect("at"));
        let got = Value::Arr(alerts.iter().map(|a| Value::Arr(vec![str_of(a.title), str_of(&a.body)])).collect());
        assert_eq!(Some(&got), case.get("alerts"), "{written}");
        notes += 1;
        told += alerts.len();
    }
    assert!(notes > 400 && told >= 5 && read == 4, "{notes} {told} {read}");
}

#[test]
fn a_code_or_token_in_a_path_is_masked() {
    use kesher_core::access_log::kept_path;
    for start in ["/api/quick-approve", "/api/quick-run", "/api/quick-install", "/api/join", "/api/live", "/api/focus", "/api/plugin-files", "/api/remote-desktop/decide", "/api//join"] {
        assert_eq!(kept_path(&format!("{start}/Ab3_-x")), Some(format!("{start}/*")));
    }
    assert_eq!(kept_path("/api/join/Ab3/google").as_deref(), Some("/api/join/*/google"));
    assert_eq!(kept_path("/api/join/").as_deref(), Some("/api/join/"));
    assert_eq!(kept_path("/api/conversations/abc").as_deref(), Some("/api/conversations/abc"));
}
