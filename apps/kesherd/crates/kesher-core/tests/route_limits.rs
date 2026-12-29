//! SH5.2: every route the app's server registers gets the same body limit, and the recorded refusals are over it.

mod golden;

use kesher_core::json::Value;
use kesher_core::route_limits::{body_limit, USUAL};

/// A request path for a route: each `:name` and `*` replaced by a made-up segment.
fn example(url: &str) -> String {
    url.split('/').map(|part| if part.starts_with(':') || part == "*" { "example" } else { part }).collect::<Vec<_>>().join("/")
}

fn check(case: &Value, written: &str, key: &str) -> u64 {
    let text = |name: &str| case.get(name).and_then(Value::as_str).expect("text");
    let limit = case.get(key).and_then(Value::as_f64).expect("a limit") as u64;
    assert_eq!(body_limit(text("method"), &example(text("url"))), limit, "{written}");
    limit
}

#[test]
fn every_route_has_the_servers_limit() {
    let mut own = 0;
    let mut checked = 0;
    for (written, case) in golden::cases("route-limits") {
        own += usize::from(check(&case, &written, "limit") != USUAL);
        checked += 1;
    }
    assert!(checked > 300 && own > 100, "{checked} routes, {own} with their own limit");
}

#[test]
fn the_recorded_limits_hold() {
    let mut checked = 0;
    for (written, case) in golden::cases("server-answers") {
        if case.get("part").and_then(Value::as_str) == Some("limit") {
            check(&case, &written, "bodyLimit");
            checked += 1;
        }
    }
    assert!(checked > 100);
    // An address no route names, and one with a segment left empty.
    assert_eq!(body_limit("POST", "/api/nothing-here"), USUAL);
    assert_eq!(body_limit("POST", "/api/nothing//here"), USUAL);
}
