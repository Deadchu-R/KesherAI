//! Replays the fixture `gemini-reader-mega.identity.test.ts` writes from the TypeScript class.

mod reader_replay;

use kesher_base::json::Value;
use reader_replay::{done, or_error, replay};

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn count(n: Result<usize, String>) -> Value {
    or_error(n.map(|n| Value::number(n as f64)))
}

#[test]
fn same_as_typescript() {
    let steps = replay(include_str!("fixtures/gemini_reader_mega_state.jsonl"), |reader, _, _, op, args| match op {
        "batch" => or_error(reader.batch(&args[0])),
        "source" => or_error(reader.batch_source()),
        "done" => or_error(reader.batch_done(list(&args[0])).map(Value::Arr)),
        "mark" => count(reader.mark_batch_sent(list(&args[0]))),
        "unmark" => count(reader.unmark_batch_sent(list(&args[0]))),
        "here" => done(reader.mega_read_from_here(&args[0])),
        _ => panic!("unknown op {op}"),
    });
    assert!(steps >= 40, "{steps}");
}
