//! `journal_entities` against the golden fixture the TypeScript writes
//! (packages/core/src/journal-entities.identity.test.ts). Each case carries the state it starts from.

mod golden;

use kesher_core::journal_entities as journal;
use kesher_core::json::Value;

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("no {key}"))
}

fn list(v: &Value, key: &str) -> Vec<Value> {
    match get(v, key) {
        Value::Arr(items) => items.clone(),
        _ => panic!("{key} is not a list"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    get(v, key).as_str().expect("a text")
}

#[test]
fn journal_entities_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("journal_entities") {
        let input = get(&case, "in");
        let got = match text(&case, "fn") {
            "add" => {
                let mut entities = list(input, "entities");
                let mut minted = 0;
                let mut next_id = || {
                    minted += 1;
                    format!("new-{minted}")
                };
                let t = get(input, "t").as_f64().expect("a time");
                match journal::add_entities(&mut entities, &list(input, "found"), text(input, "day"), t, &mut next_id) {
                    Ok(()) => Value::Arr(entities),
                    Err(journal::AddError) => Value::Obj(vec![("threw".to_string(), Value::Bool(true))]),
                }
            }
            "list" => Value::Arr(journal::list_entities(&list(input, "entities"))),
            "edit" => {
                let mut entities = list(input, "entities");
                let entity = journal::edit_entity(&mut entities, text(input, "id"), get(input, "patch"));
                Value::Obj(vec![("entity".to_string(), entity.unwrap_or(Value::Null)), ("entities".to_string(), Value::Arr(entities))])
            }
            "setAction" => {
                let mut insights = get(input, "insights").clone();
                journal::set_action(&mut insights, text(input, "id"), text(input, "state"))
            }
            "open" => {
                let days: Vec<String> = list(input, "days").iter().filter_map(Value::as_str).map(str::to_string).collect();
                let insights = get(input, "insights");
                Value::Arr(journal::open_actions(&days, &|day| get(insights, day).clone()))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), get(&case, "out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 20, "{checked}");
}
