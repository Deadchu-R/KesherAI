//! own_network.rs against the TypeScript (packages/shared/src/own-tailnet.identity.test.ts, fixture own_network.jsonl).

use kesher_core::json::Value;
use kesher_core::own_network::parse_tailnet;

#[test]
fn the_same_names_are_accepted_and_refused() {
    for line in include_str!("fixtures/own_network.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let input = case.get("input").and_then(Value::as_str).unwrap();
        assert_eq!(parse_tailnet(input).as_deref(), case.get("out").and_then(Value::as_str), "{line}");
    }
}

#[test]
fn an_address_that_needs_rewriting_is_refused() {
    for input in ["http://%74ail1234", "http:///tail1234", "https://ｔail1234", "http://שלום"] {
        assert_eq!(parse_tailnet(input), None, "{input}");
    }
}
