//! Replays the fixture `gemini-reader-marks.identity.test.ts` writes from the TypeScript class.

mod reader_replay;

use kesher_base::json::Value;
use reader_replay::{done, or_error, replay};

#[test]
fn same_as_typescript() {
    let steps = replay(include_str!("fixtures/gemini_reader_marks.jsonl"), |reader, _, _, op, args| match op {
        "sent" => done(reader.mark_sent(&args[0])),
        "deep" => or_error(reader.set_deep(&args[0], &args[1])),
        "idFor" => reader.prompt_id_for(args[0].as_str().expect("ref")).unwrap_or(Value::Null),
        "modes" => reader.research_modes(),
        "rows" => or_error(reader.prompt_rows()),
        "count" => or_error(reader.waiting_count().map(|n| Value::number(n as f64))),
        _ => panic!("unknown op {op}"),
    });
    assert!(steps >= 50, "{steps}");
}
