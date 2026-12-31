use kesher_base::json::Value;
use kesher_core::tasks_sync::{TASKS_SYNC_EVERY_MS, inbox_id_for, same_run, sync_id_for};

#[test]
fn helpers_match_typescript() {
    for line in include_str!("fixtures/tasks_sync.jsonl").lines() {
        let case = Value::parse(line).expect("a JSON fixture row");
        let field = |key| case.get(key).expect("fixture field");
        let actual = match field("op").as_str().expect("operation name") {
            "interval" => Value::Num(TASKS_SYNC_EVERY_MS.to_string()),
            "syncIdFor" => Value::text(sync_id_for(field("id").as_str().expect("inbox ID"))),
            "inboxIdFor" => Value::text(inbox_id_for(field("id").as_str().expect("sync ID"))),
            "sameRun" => Value::Bool(same_run(field("a"), field("b"))),
            op => panic!("unknown operation {op}"),
        };
        assert_eq!(actual.write(), field("output").write(), "{line}");
    }
}
