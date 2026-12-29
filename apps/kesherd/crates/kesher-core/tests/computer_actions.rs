//! MC3.5 (part): the computer helpers answer as the TypeScript does
//! (tools/identity/fixtures/computer-actions.ts writes the fixture; made-up data only).

mod golden;

use kesher_core::computer_safety::{app_kind, is_sensitive_window, AppKind};
use kesher_core::control::computer as c;
use kesher_core::json::Value;

fn pairs<'a>(v: &'a Value, key: &str) -> Vec<(&'a str, &'a Value)> {
    let Some(Value::Arr(items)) = v.get(key) else { panic!("a list: {key}") };
    items
        .iter()
        .map(|p| {
            let Value::Arr(p) = p else { panic!("a pair") };
            (p[0].as_str().expect("text"), &p[1])
        })
        .collect()
}

fn object(members: Vec<(&str, f64)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), Value::number(v))).collect())
}

#[test]
fn the_helpers_answer_as_recorded() {
    let lines = golden::cases("computer-actions");
    let h = &lines.iter().find(|(_, v)| v.get("part").and_then(Value::as_str) == Some("helpers")).expect("helpers").1;
    for (app, expected) in pairs(h, "appKind") {
        let got = match app_kind(app) {
            AppKind::ViewOnly => "view-only",
            AppKind::ClickOnly => "click-only",
            AppKind::Full => "full",
        };
        assert_eq!(Some(got), expected.as_str(), "{app}");
    }
    for (title, expected) in pairs(h, "sensitive") {
        assert_eq!(Value::Bool(is_sensitive_window(title)), *expected, "{title}");
    }
    for (text, expected) in pairs(h, "windowRect") {
        let got = c::parse_window_rect(text).map_or(Value::Null, |r| object(vec![("x", r.x), ("y", r.y), ("width", r.width), ("height", r.height)]));
        assert_eq!(got, *expected, "{text}");
    }
    let numbers = c::parse_shell_numbers("X=12\nY=-3\nWINDOW=99\nSCREEN=0\nname=4\nZ=abc");
    assert_eq!(object(numbers.iter().map(|(k, v)| (k.as_str(), *v)).collect()), *h.get("shellNumbers").expect("numbers"));
    for (text, expected) in pairs(h, "sendKeysText") {
        assert_eq!(Some(c::send_keys_text(text).as_str()), expected.as_str(), "{text}");
    }
    for (combo, expected) in pairs(h, "sendKeysCombo") {
        let got = c::send_keys_combo(combo);
        assert_eq!(got.as_ref().ok().map(String::as_str), expected.get("result").and_then(Value::as_str), "{combo}");
        assert_eq!(got.as_ref().err().map(String::as_str), expected.get("error").and_then(Value::as_str), "{combo}");
    }
    let path = |from, to, n| Value::Arr(c::eased_path(from, to, n).into_iter().map(|(x, y)| object(vec![("x", x), ("y", y)])).collect());
    let paths = Value::Arr(vec![path((0.0, 0.0), (100.0, 50.0), 5.0), path((-100.0, 7.0), (-100.0, 7.0), 1.0), path((0.0, 0.0), (60.0, 60.0), 99.0)]);
    assert_eq!(paths, *h.get("easedPath").expect("paths"));
}
