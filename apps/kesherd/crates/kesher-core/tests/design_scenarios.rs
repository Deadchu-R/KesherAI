//! SD5.5: design scenarios are read as the TypeScript reads them (tools/identity/fixtures/design-scenarios.ts writes
//! the fixture; made-up data only). Each answer is compared as written, so the order of the members counts too. Of a
//! file that is not JSON only the start of the error is compared: the rest is the engine's own.

mod golden;
mod same;

use kesher_core::design_scenarios as d;
use kesher_core::json::Value;
use same::{object, s, text};

/// The words after "not valid JSON" are left out.
fn short(error: String) -> Value {
    match error.find("not valid JSON") {
        Some(at) => s(&error[..at + "not valid JSON".len()]),
        None => s(&error),
    }
}

fn answer(name: &str, i: &Value) -> Value {
    match name {
        "file" => {
            let got = d::parse_scenario_file(i.as_str().expect("text"), "f.json");
            object(vec![("jobs", got.as_ref().map_or(Value::Null, |j| Value::Arr(j.clone()))), ("error", got.err().map_or(Value::Null, short))])
        }
        "files" => {
            let Value::Arr(files) = i else { panic!("files") };
            let files: Vec<(String, String)> = files.iter().map(|f| (text(f, "name").into(), text(f, "text").into())).collect();
            let (jobs, errors) = d::parse_scenarios(&files);
            object(vec![("jobs", Value::Arr(jobs)), ("errors", Value::Arr(errors.into_iter().map(short).collect()))])
        }
        "times" => {
            let got = d::resolve_times(i, 1_000_000_000_000.0);
            object(vec![("ok", got.as_ref().map_or(Value::Null, Clone::clone)), ("error", got.err().map_or(Value::Null, |e| s(&e)))])
        }
        other => panic!("unknown: {other}"),
    }
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("design-scenarios");
    assert!(cases.len() > 400, "{}", cases.len());
    for (line, case) in &cases {
        let made = answer(text(case, "fn"), case.get("i").expect("in"));
        assert_eq!(made.write(), case.get("o").expect("out").write(), "{line}");
    }
}
