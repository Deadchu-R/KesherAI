//! `ChatGrammar` (travel_watches_grammar.rs) against the golden fixture the TypeScript writes
//! (packages/core/src/travel-watches-grammar.identity.test.ts), under Asia/Jerusalem. Made-up data only.

mod golden;
mod zone_table;

use kesher_core::json::Value;
use kesher_core::travel_watches::{ScheduleGrammar, ScheduleKind};
use kesher_core::travel_watches_grammar::ChatGrammar;
use zone_table::Table;

#[test]
fn the_grammar_matches_the_typescript() {
    let mut grammar: Option<ChatGrammar<Table>> = None;
    let mut checked = 0;
    for (line, case) in golden::cases("travel_watches_grammar") {
        let name = case.get("fn").and_then(Value::as_str).expect("fn");
        let want = case.get("out").expect("out");
        if name == "zone" {
            grammar = Some(ChatGrammar::new(Table::new(want), "Asia/Jerusalem"));
            continue;
        }
        let grammar = grammar.as_ref().expect("a zone first");
        let input = case.get("in").expect("in");
        let when = input.get("when").and_then(Value::as_str).expect("when");
        let now = input.get("now").and_then(Value::as_f64).expect("now") as i64;
        let got = match name {
            "parse" => match grammar.parse(when, now) {
                Err(error) => Value::Obj(vec![("error".to_string(), Value::text(error))]),
                Ok(ScheduleKind::Once) => Value::Obj(vec![("when".to_string(), Value::Null)]),
                Ok(ScheduleKind::Repeat(text)) => Value::Obj(vec![("when".to_string(), Value::text(text))]),
            },
            "nextRun" => Value::number(grammar.next_run(when, now) as f64),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 150, "{checked}");
}
