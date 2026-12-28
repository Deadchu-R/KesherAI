//! MC3.4: the worker's script and the release script are the TypeScript's (tools/identity/fixtures/uia-script.ts).

mod golden;

use kesher_core::json::Value;
use kesher_core::uia_script as u;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

#[test]
fn the_scripts_match_the_typescript() {
    let mut checked = 0;
    for (_, case) in golden::cases("uia-script") {
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "script" => u::UIA_SCRIPT.to_string(),
            "release" => {
                let keys: Vec<(f64, bool)> = list(&list(input)[0]).iter().map(|k| (list(k)[0].as_f64().unwrap(), list(k)[1] == Value::Bool(true))).collect();
                u::release_script(&keys, list(input)[1] == Value::Bool(true))
            }
            other => panic!("{other}"),
        };
        assert_eq!(Some(got.as_str()), case.get("out").and_then(Value::as_str));
        checked += 1;
    }
    assert_eq!(checked, 9);
    assert!(u::UIA_SCRIPT.is_ascii());
}
