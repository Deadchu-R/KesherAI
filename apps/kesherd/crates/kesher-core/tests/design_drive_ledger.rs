//! SD5.4: the design batch's Drive record does what the TypeScript does
//! (tools/identity/fixtures/design-drive-ledger.ts writes the fixture; made-up data only).

mod golden;

use kesher_core::design_drive_ledger as d;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).expect("a text").to_string()
}

fn design(v: &Value) -> d::Design {
    d::Design { folder: text(v, "folder"), files: items(v.get("files").expect("files")).iter().map(|f| f.as_str().unwrap().to_string()).collect() }
}

fn texts(list: Vec<String>) -> Value {
    Value::Arr(list.into_iter().map(Value::Str).collect())
}

#[test]
fn the_drive_ledger_matches_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("design-drive-ledger") {
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "const" => Value::Arr(vec![Value::number(d::LEDGER_KEEP as f64), Value::text(d::INDEX_FILE)]),
            "new" => {
                let plan: Vec<d::Design> = items(input.get("plan").expect("plan")).iter().map(design).collect();
                d::new_ledger(&text(input, "batchId"), &text(input, "at"), &plan).to_value()
            }
            "clean" => d::clean_ledger(input.get("raw").expect("raw")).map_or(Value::Null, |l| {
                object(vec![("ledger", l.to_value()), ("paths", texts(d::all_paths(&l))), ("pending", texts(d::pending_paths(&l))), ("view", d::ledger_view(&l))])
            }),
            "prune" => {
                let all: Vec<d::Ledger> = items(input).iter().map(|l| d::new_ledger(&text(l, "batchId"), &text(l, "at"), &[])).collect();
                Value::Arr(d::prune_ledgers(&all).iter().map(d::Ledger::to_value).collect())
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 20, "{checked}");
}
