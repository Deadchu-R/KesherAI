//! games/bp_ops.rs against `applyBpOps` (tools/identity/fixtures/bp-ops.ts).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use kesher_games::bp_ops::apply_bp_ops;
use kesher_core::json::Value;

#[test]
fn same_as_typescript() {
    let cases = golden::cases("bp-ops");
    assert!(cases.len() > 100);
    for (i, (_, case)) in cases.iter().enumerate() {
        let input = case.get("in").unwrap();
        let none = Value::Obj(Vec::new());
        let Some(Value::Arr(ops)) = input.get("ops") else { panic!("ops") };
        let (doc, results) = apply_bp_ops(input.get("doc").unwrap(), input.get("graph").and_then(Value::as_str).unwrap(), ops, input.get("parents").unwrap_or(&none));
        let got = Value::Obj(vec![("doc".into(), doc), ("results".into(), Value::Arr(results))]);
        assert_eq!(got.write(), case.get("out").unwrap().write(), "case {i}: {}", Value::Arr(ops.clone()).write());
    }
}
