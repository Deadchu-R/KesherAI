//! CX1.4: the compatibility report gives what the TypeScript gives (tools/identity/fixtures/connector-compat.ts writes
//! the fixture; made-up data only).

mod golden;

use kesher_core::connector_compat as c;
use kesher_core::json::Value;

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("a list"),
    }
}

#[test]
fn the_compatibility_report_matches_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("connector-compat") {
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "plugin" => c::check_plugin(input).to_value(),
            "extension" => c::check_extension(input).to_value(),
            "connector" => c::check_connector(input).to_value(),
            "compat" => {
                let report = c::check_compat(list(input, "plugins"), list(input, "extensions"), list(input, "connectors"));
                Value::Obj(vec![("report".into(), report.to_value()), ("text".into(), Value::Str(c::compat_text(&report)))])
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 40, "{checked}");
}
