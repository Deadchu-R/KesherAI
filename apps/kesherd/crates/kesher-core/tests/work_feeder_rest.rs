//! Replays fixtures/work_feeder_rest.jsonl (written by packages/core/src/work-feeder-rest.identity.test.ts) against the
//! text readers of `work_feeder`.

mod golden;

use kesher_core::json::Value;
use kesher_core::work_feeder::{item_after, item_key, kesherd_rows, paths_outside, ready_tasks, Feed, SPLIT_ID};
use kesher_core::work_feeder_2::{BRAKE, DAILY_CAP, EVERY_MS, IDLE_MS, PER_PASS, SPARE, SPLIT_MS};

fn texts<'a>(items: impl IntoIterator<Item = &'a String>) -> Value {
    Value::Arr(items.into_iter().map(Value::text).collect())
}

fn strings(v: &Value) -> Vec<String> {
    let Value::Arr(a) = v else { panic!("a list") };
    a.iter().map(|x| x.as_str().unwrap().to_string()).collect()
}

#[test]
fn replays_the_typescript() {
    for (line, case) in golden::cases("work_feeder_rest") {
        let input = case.get("in").expect("in");
        let text = input.as_str().unwrap_or_default();
        let out = match case.get("op").and_then(Value::as_str).unwrap() {
            "constants" => {
                let mut all: Vec<Value> = [EVERY_MS, SPARE, PER_PASS, DAILY_CAP, BRAKE as f64, SPLIT_MS, IDLE_MS].map(Value::number).into();
                all.extend([Value::text(Feed::FIRST), Value::text(SPLIT_ID)]);
                Value::Arr(all)
            }
            "itemKey" => item_key(text).map_or(Value::Null, Value::text),
            "itemAfter" => texts(&item_after(text)),
            "kesherdRows" => {
                let r = kesherd_rows(text);
                let mut built: Vec<&String> = r.built.iter().collect();
                built.sort();
                let mut blocked: Vec<&String> = r.blocked.iter().collect();
                blocked.sort();
                let mut row: Vec<(&String, &String)> = r.row.iter().collect();
                row.sort();
                let row = row.into_iter().map(|(k, v)| Value::Arr(vec![Value::text(k), Value::text(v)])).collect();
                Value::Arr(vec![texts(built), texts(blocked), Value::Arr(row)])
            }
            "readyTasks" => Value::Arr(
                ready_tasks(text)
                    .into_iter()
                    .map(|t| {
                        let mut o = vec![
                            ("id".to_string(), Value::text(t.id)),
                            ("title".to_string(), Value::text(t.title)),
                            ("text".to_string(), Value::text(t.text)),
                            ("size".to_string(), Value::text(t.size.as_str())),
                            ("claude".to_string(), Value::Bool(t.claude)),
                        ];
                        if let Some(paths) = t.paths {
                            o.push(("paths".into(), texts(&paths)));
                        }
                        if let Some(check) = t.check.filter(|c| !c.is_empty()) {
                            o.push(("check".into(), Value::text(check)));
                        }
                        Value::Obj(o)
                    })
                    .collect(),
            ),
            "pathsOutside" => {
                let Value::Arr(a) = input else { panic!("pathsOutside") };
                texts(&paths_outside(a[0].as_str().unwrap(), &strings(&a[1])))
            }
            other => panic!("unknown op {other}"),
        };
        assert_eq!(out.write(), case.get("out").unwrap().write(), "{line}");
    }
}
