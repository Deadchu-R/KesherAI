//! TO1.2: the diagnostics rows and the step list give what the TypeScript gives (tools/identity/fixtures/tool-small.ts).

mod golden;

use std::time::Duration;

use kesher_core::json::Value;
use kesher_core::tool_small as t;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn detector(v: &Value) -> t::Detector {
    let answer = match v {
        Value::Arr(all) => Ok(all.iter().map(|x| x.as_str().unwrap().to_string()).collect()),
        other => Err(other.as_str().unwrap().to_string()),
    };
    Box::new(move || answer)
}

#[test]
fn the_small_tools_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("tool-small") {
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "version" => t::parse_tool_version(input.as_str().unwrap()).map_or(Value::Null, Value::Str),
            "tool" => obj(vec![("note", Value::text(t::STEPS_NOTE)), ("tool", Value::parse(t::STEPS_TOOL).unwrap())]),
            "steps" => match t::clean_steps(input.get("steps")) {
                Ok(steps) => {
                    let steps = steps.iter().map(|s| obj(vec![("text", Value::text(&s.text)), ("status", Value::text(s.status))])).collect();
                    obj(vec![("ok", Value::Arr(steps)), ("said", Value::Str(t::run_steps(input).unwrap()))])
                }
                Err(e) => obj(vec![("err", Value::Str(e))]),
            },
            "collect" => {
                let Value::Arr(list) = input else { panic!("a list") };
                let detectors: Vec<t::Detector> = list.iter().map(detector).collect();
                let rows = t::collect_diagnostics(detectors.try_into().ok().unwrap(), Duration::from_secs(20));
                Value::Arr(rows.iter().map(t::DiagnosticRow::to_value).collect())
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert_eq!(checked, 29);
}

#[test]
fn a_lookup_that_never_answers_or_panics_gives_an_error_row() {
    let none = || -> t::Detector { Box::new(|| Ok(Vec::new())) };
    let slow: t::Detector = Box::new(|| {
        std::thread::sleep(Duration::from_secs(30));
        Ok(Vec::new())
    });
    let broken: t::Detector = Box::new(|| panic!("made up"));
    let rows = t::collect_diagnostics([slow, broken, none(), none(), none()], Duration::from_millis(200));
    assert_eq!(rows[0].error.as_deref(), Some("the lookup timed out"));
    assert_eq!(rows[1].error.as_deref(), Some("the lookup failed"));
    assert_eq!(rows[2].error, None);
}
