//! CP7.2: the chat statistics give what the TypeScript gives (tools/identity/fixtures/chat-stats.ts writes the fixture;
//! made-up data only).

mod golden;
mod zone_table;

use kesher_core::chat_stats as s;
use kesher_core::json::Value;
use zone_table::Table;

fn messages(list: &[s::Message]) -> Value {
    let one = |m: &s::Message| {
        let mut members = Vec::new();
        if let Some(at) = m.at {
            members.push(("at".to_string(), Value::number(at)));
        }
        members.push(("from".to_string(), Value::text(m.from.as_str())));
        members.push(("text".to_string(), Value::text(m.text.as_str())));
        Value::Obj(members)
    };
    Value::Arr(list.iter().map(one).collect())
}

#[test]
fn the_counts_match_the_typescript() {
    let mut zone: Option<Table> = None;
    let mut checked = 0;
    let none = |_: &str| -> Result<String, String> { panic!("no file is read for pasted text") };
    for (line, case) in golden::cases("chat-stats") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let name = case.get("fn").and_then(Value::as_str).expect("fn");
        if name == "zone" {
            zone = Some(Table::new(want));
            continue;
        }
        let zone = zone.as_ref().expect("a zone first");
        let got = match name {
            "parse" => messages(&s::parse_chat(input.as_str().expect("text"), zone)),
            "stats" => s::chat_stats(&s::parse_chat(input.as_str().expect("text"), zone), zone),
            "tool" => Value::Str(s::run_tool(input, zone, &none).expect("an answer")),
            "spec" => Value::parse(s::TOOL_SPEC).expect("spec"),
            "read" => {
                let text = |key: &str| input.get(key).and_then(Value::as_str).expect("text");
                let read = |name: &str| {
                    assert_eq!(name, text("file"));
                    Ok(text("content").to_string())
                };
                Value::Str(s::run_tool(input, zone, &read).expect("an answer"))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 150, "{checked}");
}

#[test]
fn a_file_the_host_refuses_is_refused() {
    let input = Value::Obj(vec![("path".to_string(), Value::text("../outside.txt"))]);
    struct Utc;
    impl kesher_core::local_time::Zone for Utc {
        fn offset_minutes(&self, _: f64) -> f64 {
            0.0
        }
    }
    assert_eq!(s::run_tool(&input, &Utc, &|_| Err("Outside the workspace".to_string())), Err("Outside the workspace".to_string()));
}
