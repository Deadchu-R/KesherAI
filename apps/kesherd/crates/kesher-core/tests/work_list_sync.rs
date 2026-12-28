//! UA3.3: the work list's sync does what the TypeScript does (tools/identity/fixtures/work-list-sync.ts writes the
//! fixture; made-up data only).

mod golden;

use kesher_core::json::Value;
use kesher_core::work_list_sync as w;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("{key}: {}", v.write()))
}

fn list(v: &Value) -> &[Value] {
    let Value::Arr(items) = v else { panic!("a list: {}", v.write()) };
    items
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn head(v: &Value) -> w::Head {
    w::Head { kind: text(v, "kind").into(), id: text(v, "id").into(), deleted: v.get("deleted") == Some(&Value::Bool(true)) }
}

fn item(v: &Value) -> w::Item {
    w::Item {
        id: text(v, "id").into(),
        section: text(v, "section").into(),
        status: text(v, "status").into(),
        title: text(v, "title").into(),
        text: text(v, "text").into(),
        order: v.get("order").and_then(Value::as_f64).expect("order"),
    }
}

#[derive(Default)]
struct Drive {
    heads: Vec<w::Head>,
    refused: Vec<String>,
    writes: Vec<Value>,
}

impl Drive {
    fn set(&mut self, head: w::Head) {
        match self.heads.iter_mut().find(|h| h.kind == head.kind && h.id == head.id) {
            Some(old) => *old = head,
            None => self.heads.push(head),
        }
    }
}

impl w::Store for Drive {
    fn records(&self) -> Vec<w::Head> {
        self.heads.clone()
    }

    fn write(&mut self, rid: &str, body: Option<&w::Body>) -> Result<(), String> {
        if self.refused.iter().any(|r| r == rid) {
            return Err(format!("refused {rid} {}", "e".repeat(90)));
        }
        self.set(w::Head { kind: "task".into(), id: rid.into(), deleted: body.is_none() });
        self.writes.push(Value::Arr(vec![Value::text(rid), body.map_or(Value::Null, |b| Value::text(b.json()))]));
        Ok(())
    }
}

/// A body's JSON with the lone half of a split character read as the fixture's reader reads it.
fn read_again(v: &Value) -> Value {
    Value::parse(&v.write()).expect("JSON")
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("work-list-sync");
    assert_eq!(cases.len(), 121);
    let scrub = |s: &str| s.replace("secretword", "<home>");
    let (mut written, mut removed) = (0, 0);
    for (line, case) in &cases {
        let out = case.get("o").expect("out");
        if text(case, "fn") == "constants" {
            assert_eq!(out.as_f64(), Some(w::EVERY_MS as f64));
            continue;
        }
        let mut drive = Drive::default();
        let mut sent = w::SentMap::new();
        for step in list(out) {
            for change in list(step.get("changes").expect("changes")) {
                drive.set(head(change));
            }
            drive.refused = list(step.get("refused").expect("refused")).iter().map(|r| r.as_str().expect("id").into()).collect();
            drive.writes.clear();
            let items = step.get("items").expect("items");
            let items = (items.as_str() != Some("off")).then(|| list(items).iter().map(item).collect::<Vec<_>>());
            let mut log = Vec::new();
            let mut tell = |m: &str| log.push(Value::text(m));
            let mut options = w::Options { now: step.get("now").and_then(Value::as_f64).expect("now"), scrub: &scrub, log: &mut tell };
            let result = w::sync(&mut drive, &mut sent, items.as_deref(), &mut options);
            written += result.written;
            removed += result.removed;
            let entries = sent.iter().map(|(id, s)| {
                let s = object(vec![("rid", Value::text(s.rid.as_str())), ("fp", Value::text(s.fp.as_str())), ("createdAt", Value::text(s.created_at.as_str()))]);
                Value::Arr(vec![Value::text(id.as_str()), s])
            });
            let made = object(vec![
                ("result", object(vec![("written", Value::number(result.written.into())), ("removed", Value::number(result.removed.into()))])),
                ("writes", Value::Arr(drive.writes.clone())),
                ("log", Value::Arr(log.clone())),
                ("sent", Value::Arr(entries.collect())),
            ]);
            assert_eq!(read_again(&made).write(), step.get("o").expect("expected").write(), "{line}");
        }
    }
    assert!(written > 500 && removed > 200, "{written} {removed}");
}
