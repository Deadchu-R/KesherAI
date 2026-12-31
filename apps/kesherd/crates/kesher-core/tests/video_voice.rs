//! Replays answers recorded from `video-voice.ts`.

use kesher_core::json::Value;
use kesher_core::video_voice::{clean_voice, voice_filter, Voice};

fn as_json(voice: Option<Voice>) -> Value {
    let Some(v) = voice else {
        return Value::Null;
    };
    let mut out = Vec::new();
    if let Some(n) = v.n {
        out.push(("n".to_string(), Value::number(f64::from(n))));
    }
    for (key, on) in [("r", v.r), ("s", v.s), ("l", v.l)] {
        if on {
            out.push((key.to_string(), Value::Bool(true)));
        }
    }
    Value::Obj(out)
}

#[test]
fn same_answers_as_typescript() {
    let recorded = include_str!("fixtures/video_voice.jsonl");
    for line in recorded.lines() {
        let case: Value = Value::parse(line).unwrap();
        let clean = clean_voice(case.get("given").unwrap());
        assert_eq!(as_json(clean), *case.get("clean").unwrap(), "{line}");
        assert_eq!(
            voice_filter(clean),
            case.get("filter").and_then(Value::as_str).unwrap(),
            "{line}"
        );
    }
}
