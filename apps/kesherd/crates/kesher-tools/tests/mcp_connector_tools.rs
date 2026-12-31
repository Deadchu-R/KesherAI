//! The connector's tools against what the TypeScript did (`mcp-connector-tools.identity.test.ts`): the same queries to
//! the desk and the same text or refusal.

use kesher_base::json::Value;
use kesher_core::local_time::Zone;
use kesher_tools::mcp_connector_tools::*;

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

struct FakeDesk(Value, Vec<Value>);

impl Desk for FakeDesk {
    fn ask(&mut self, query: &Value) -> Result<Value, String> {
        let Value::Obj(members) = query else { panic!("a query") };
        self.1.push(Value::Obj(members.iter().filter(|(k, _)| k != "queryId").cloned().collect()));
        Ok(self.0.clone())
    }
}

struct FakeLead(bool, Vec<Value>);

impl Lead for FakeLead {
    fn allowed(&self) -> bool {
        self.0
    }
    fn pending(&mut self, peek: bool) -> Vec<(String, String, String)> {
        let m = |a: &str, b: &str, c: &str| (a.to_string(), b.to_string(), c.to_string());
        if peek { Vec::new() } else { vec![m("m1", "question", "איך?"), m("m2", "decision", "x")] }
    }
    fn reply(&mut self, text: &str, reply_to: Option<&str>) -> Result<String, String> {
        let mut members = vec![("reply".to_string(), Value::text(text))];
        members.extend(reply_to.map(|r| ("replyTo".to_string(), Value::text(r))));
        self.1.push(Value::Obj(members));
        Ok("r1".into())
    }
}

#[test]
fn the_tools_do_what_the_typescript_does() {
    let mut lines = include_str!("../../kesher-core/tests/fixtures/mcp_connector_tools.jsonl").lines();
    let first = Value::parse(lines.next().expect("the specs")).expect("json");
    assert_eq!(Value::parse(SPECS).expect("specs").write(), first.get("specs").expect("specs").write());
    let mut count = 0;
    for line in lines {
        let case = Value::parse(line).expect("a case");
        let field = |k: &str| case.get(k).expect(k);
        let state = field("state").as_str().expect("state");
        let mut desk = FakeDesk(field("answer").clone(), Vec::new());
        let mut lead = FakeLead(state != "off", Vec::new());
        let mut id = || "q1".to_string();
        let got = Connector {
            desk: if state == "nodesk" { None } else { Some(&mut desk) },
            lead: Some(&mut lead),
            new_id: &mut id,
            now: 1_797_760_800_000.0,
            zone: &Utc,
        }
        .run(field("tool").as_str().expect("tool"), field("args"));
        let queries = Value::Arr(desk.1.into_iter().chain(lead.1).collect());
        assert_eq!(queries.write(), field("queries").write(), "{line}");
        match got {
            Ok(text) => assert_eq!(case.get("text").and_then(Value::as_str), Some(text.as_str()), "{line}"),
            Err(error) => assert_eq!(case.get("error").and_then(Value::as_str), Some(error.as_str()), "{line}"),
        }
        count += 1;
    }
    assert!(count > 120, "{count}");
}
