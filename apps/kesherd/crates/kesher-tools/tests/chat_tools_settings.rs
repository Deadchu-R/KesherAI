use std::convert::Infallible;

use kesher_base::json::Value;
use kesher_tools::chat_tools_settings::{SETTABLE, apply_setting, current_setting, settings_tool};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/chat_tools_settings.jsonl");

fn member<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or_else(|| panic!("missing {key}"))
}

fn push(fields: &mut Vec<(String, Value)>, key: &str, value: Value) {
    fields.push((key.into(), value));
}

fn table_case() -> Value {
    let mut config = Value::Obj(Vec::new());
    let tool = settings_tool(&mut config, |_| Ok::<(), Infallible>(()));
    let table = SETTABLE.iter().map(|s| Value::Arr(vec![Value::text(s.key), Value::text(s.about)])).collect();
    Value::Obj(vec![
        ("table".into(), Value::Arr(table)),
        ("risk".into(), Value::text(tool.risk())),
        ("spec".into(), tool.spec()),
    ])
}

fn change_case(case: &Value) -> Value {
    let input = member(case, "input");
    let original = member(case, "config");
    let expected = member(case, "expected");
    let mut config = original.clone();
    let mut saves = 0;
    let mut run_config = original.clone();
    let mut run_saves = 0;
    let (ask, preview, run) = {
        let mut tool = settings_tool(&mut run_config, |_| {
            run_saves += 1;
            Ok::<(), Infallible>(())
        });
        (tool.ask_first(input), tool.preview(input), tool.run(input).unwrap())
    };
    // Use the golden key for the direct string-key APIs and check conversion separately via the tool.
    let key = member(expected, "preview").as_str().unwrap().split_once(": ").unwrap().0;
    let mut fields = Vec::new();
    if let Some(before) = current_setting(&config, key) {
        push(&mut fields, "before", before.clone());
    }
    if let Some(setting) = SETTABLE.iter().find(|s| s.key == key) {
        let checked = match setting.check(input.get("value")) {
            Ok(value) => ("value".into(), value),
            Err(message) => ("error".into(), Value::text(message)),
        };
        push(&mut fields, "checked", Value::Obj(vec![checked]));
    }
    push(&mut fields, "askFirst", Value::text(ask));
    push(&mut fields, "preview", Value::text(preview));
    let output = apply_setting(&mut config, key, input.get("value"), |_| {
        saves += 1;
        Ok::<(), Infallible>(())
    }).unwrap();
    push(&mut fields, "output", Value::text(output));
    if let Some(after) = current_setting(&config, key) {
        push(&mut fields, "after", after.clone());
    }
    assert_eq!(run_config.write(), config.write());
    assert_eq!(run_saves, saves);
    push(&mut fields, "config", config);
    push(&mut fields, "saves", Value::number(f64::from(saves)));
    push(&mut fields, "run", run);
    Value::Obj(fields)
}

#[test]
fn matches_typescript_settings() {
    let mut tables = 0;
    let mut changes = 0;
    for (index, line) in FIXTURE.lines().enumerate() {
        let case = Value::parse(line).expect("fixture JSON");
        let actual = match member(&case, "kind").as_str() {
            Some("table") => {
                tables += 1;
                table_case()
            }
            Some("change") => {
                changes += 1;
                change_case(&case)
            }
            _ => panic!("unknown case on line {}", index + 1),
        };
        assert_eq!(actual.write(), member(&case, "expected").write(), "fixture line {}", index + 1);
    }
    assert_eq!(tables, 1);
    assert!(changes > 0);
}
