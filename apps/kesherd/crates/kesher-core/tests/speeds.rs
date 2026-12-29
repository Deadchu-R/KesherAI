//! speeds.rs against the TypeScript (packages/core/src/speeds.identity.test.ts, fixture speeds.jsonl).

mod golden;

use kesher_core::json::Value;
use kesher_core::speeds::{keys, pretty_json, SpeedFile, Speeds};

struct Fake {
    content: Option<String>,
}

impl SpeedFile for Fake {
    fn read(&self) -> Option<String> {
        self.content.clone()
    }
    fn write(&mut self, text: &str) {
        self.content = Some(text.to_string());
    }
}

fn number(x: Option<&Value>) -> f64 {
    x.and_then(Value::as_f64).unwrap_or(f64::NAN)
}

/// The saved file with each time replaced by "T", written as the TypeScript test writes it.
fn normalized(text: &str) -> String {
    let Some(Value::Obj(members)) = Value::parse(text) else { return text.to_string() };
    let swap = |(k, v): (String, Value)| match v {
        Value::Obj(inner) => (k, Value::Obj(inner.into_iter().map(|(ik, iv)| if ik == "at" { (ik, Value::text("T")) } else { (ik, iv) }).collect())),
        other => (k, other),
    };
    pretty_json(&Value::Obj(members.into_iter().map(swap).collect()))
}

#[test]
fn same_as_typescript() {
    let cases = golden::cases("speeds");
    assert!(cases.len() > 10);
    for (line, case) in &cases {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        if let Some(id) = input.get("keys").and_then(Value::as_str) {
            assert_eq!(Value::Arr(keys(id).iter().map(Value::text).collect()), *out, "{line}");
            continue;
        }
        let initial = input.get("initial").and_then(Value::as_str).map(str::to_string);
        let mut speeds = Speeds::new(Fake { content: initial.clone() });
        let mut gets = Vec::new();
        let Some(Value::Arr(ops)) = input.get("ops") else { panic!("{line}") };
        for op in ops {
            let Value::Arr(parts) = op else { panic!("{line}") };
            let id = parts[1].as_str().unwrap();
            if parts[0].as_str() == Some("record") {
                speeds.record(id, number(parts.get(2)), number(parts.get(3)), "T");
            } else {
                gets.push(match speeds.get(id) {
                    Some((tps, n)) => Value::Obj(vec![("tps".into(), Value::number(tps)), ("n".into(), Value::number(n))]),
                    None => Value::Null,
                });
            }
        }
        speeds.flush();
        let content = speeds.file().content.clone();
        let saved = match content {
            Some(text) if Some(&text) != initial.as_ref() => Value::text(normalized(&text)),
            Some(text) => Value::text(text),
            None => Value::Null,
        };
        assert_eq!(Some(&Value::Arr(gets)), out.get("gets"), "{line}");
        assert_eq!(Some(&saved), out.get("saved"), "{line}");
    }
}
