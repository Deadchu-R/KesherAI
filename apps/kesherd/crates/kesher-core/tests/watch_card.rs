//! DH5.2: the watch card is the one the TypeScript builds (tools/identity/fixtures/watch-card.ts writes the fixture;
//! made-up data only).

mod golden;
mod same;

use kesher_core::json::Value;
use kesher_core::watch_card as w;
use same::{flag, num, s, text};

#[test]
fn the_cards_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("watch-card") {
        let input = case.get("in").expect("in");
        let got = match text(&case, "fn") {
            "paths" => Value::Arr(w::WATCH_PATHS.iter().map(|(k, v)| Value::Arr(vec![s(k), s(v)])).collect()),
            "answerPath" => Value::Bool(w::is_watch_answer_path(input.as_str().expect("a path"))),
            "card" => w::watch_card_of(input.get("m").expect("m"), num(input, "now")).unwrap_or(Value::Null),
            "bridge" => {
                let notif = input.get("notif").map(|_| flag(input, "notif"));
                Value::Bool(w::card_replaces_bridge(flag(input, "has"), num(input, "at"), num(input, "now"), notif))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 100, "{checked}");
}
