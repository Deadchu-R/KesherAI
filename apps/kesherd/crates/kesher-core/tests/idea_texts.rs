//! Replays `tests/fixtures/idea-texts.json`, recorded from the TypeScript by `fixtures/idea-texts.gen.mjs`.

use kesher_base::json::Value;
use kesher_core::idea_edit::{edit_idea, merge_ideas, split_idea};
use kesher_core::idea_note::{count_ideas, idea_note, idea_task, mostly_hebrew, plain_error};

fn arr(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("not a list"),
    }
}

fn text(v: &Value) -> &str {
    v.as_str().expect("text")
}

#[test]
fn same_as_the_typescript() {
    let all = Value::parse(include_str!("fixtures/idea-texts.json")).expect("fixture");
    let cases = arr(&all);
    assert!(cases.len() > 30);
    for case in cases {
        let name = text(case.get("f").expect("f"));
        let a = arr(case.get("a").expect("a"));
        let want = case.get("out").expect("out");
        let list = |v: Option<Vec<Value>>| v.map_or(Value::Null, Value::Arr);
        let got = match name {
            "edit" => edit_idea(&a[0], &a[1]),
            "merge" => {
                let ids: Vec<&str> = arr(&a[1]).iter().map(text).collect();
                list(merge_ideas(arr(&a[0]), &ids, text(&a[2])))
            }
            "split" => list(split_idea(arr(&a[0]), text(&a[1]), arr(&a[2]))),
            "hebrew" => Value::Bool(mostly_hebrew(text(&a[0]))),
            "note" => {
                let t = a[1].as_f64().expect("t") as i64;
                Value::text(idea_note(&a[0], t, a[2] == Value::Bool(true)))
            }
            "task" => idea_task(&a[0]),
            "count" => count_ideas(arr(&a[0])),
            "error" => Value::text(plain_error(text(&a[0]))),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, want, "{name} {a:?}");
    }
}
