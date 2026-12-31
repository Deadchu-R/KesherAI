//! The connector's texts against what the TypeScript gave (`connector-text.identity.test.ts`).

use kesher_base::json::Value;
use kesher_core::local_time::Zone;
use kesher_tools::connector_text::*;

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

const AT: f64 = 1_797_760_800_000.0;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => &[],
    }
}

fn some(v: &Value) -> Option<&Value> {
    Some(v).filter(|v| **v != Value::Null)
}

fn said(fault: Option<String>) -> Value {
    fault.map_or(Value::Null, Value::Str)
}

#[test]
fn the_texts_are_the_typescripts() {
    let mut count = 0;
    for line in include_str!("../../kesher-core/tests/fixtures/connector_text.jsonl").lines() {
        let case = Value::parse(line).expect("a case");
        let fn_name = case.get("fn").and_then(Value::as_str).expect("fn");
        let args = items(case.get("args").expect("args"));
        let got = match fn_name {
            "tasks" => Value::text(tasks_text(&items(&args[0]).iter().collect::<Vec<_>>())),
            "task" => Value::text(task_text(&args[0])),
            "quotas" => Value::text(quotas_text(items(&args[0]))),
            "agents" => Value::text(agents_text(items(&args[0]))),
            "approvals" => Value::text(approvals_text(items(&args[0]), match args[1] { Value::Bool(b) => Some(b), _ => None })),
            "jobs" => Value::text(jobs_text(items(&args[0]))),
            "update" => Value::text(update_text(&args[0], args[1].as_str().expect("done"))),
            "sinceFault" => said(since_of(some(&args[0]), &Utc).err()),
            "fieldsFault" => said(fields_fault(some(&args[0]), &TASK_LIST_FIELDS)),
            "taskShaped" => Value::text(task_shaped_text(&args[0], some(&args[1]), some(&args[2]), &Utc, AT)),
            "tasksShaped" => {
                let o = &args[1];
                let shape = Shape { summary: o.get("summary"), limit: o.get("limit"), fields: o.get("fields"), since: o.get("since") };
                Value::text(tasks_shaped_text(&items(&args[0]).iter().collect::<Vec<_>>(), &shape, &Utc, AT))
            }
            "batchQueries" => match task_batch_queries(&args[0]) {
                Ok(q) => Value::Obj(vec![("queries".into(), Value::Arr(q))]),
                Err(e) => Value::Obj(vec![("fault".into(), Value::text(e))]),
            },
            "batchText" => Value::text(task_batch_text(items(&args[0]))),
            other => panic!("no function {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        count += 1;
    }
    assert!(count > 150, "{count}");
}
