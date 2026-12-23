//! agent/shape.rs against what the TypeScript answers (tools/identity/fixtures/agent-shape.ts).

mod golden;

use std::collections::HashSet;

use kesher_core::agent::api::{AgentMessage, ModelReply, ToolSpec};
use kesher_core::agent::shape::*;
use kesher_core::json::{Value, Wire};

fn list(v: &Value) -> Vec<Value> {
    match v {
        Value::Arr(a) => a.clone(),
        _ => panic!("not a list"),
    }
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap()
}

fn optional(v: Option<impl Into<String>>) -> Value {
    v.map_or(Value::Null, Value::text)
}

fn kind_and_message(v: Option<(&str, impl Into<String>)>) -> Value {
    v.map_or(Value::Null, |(k, m)| Value::Obj(vec![("kind".into(), Value::text(k)), ("message".into(), Value::text(m))]))
}

#[test]
fn same_as_typescript() {
    let spec = |schema: &str| ToolSpec { name: "t".into(), description: String::new(), input_schema: Value::parse(schema).unwrap(), defer_loading: None };
    let tools = [spec(r#"{"type":"object","required":["a"],"properties":{"a":{"type":"string"},"n":{"type":"integer"},"o":{"type":"object"},"l":{"type":"array"},"b":{"type":"boolean"},"f":{"type":"number"}}}"#)];
    let (mut calibrator, mut memo) = (EffortCalibrator::default(), ReadMemo::default());
    let (mut original, mut talk) = (Vec::<AgentMessage>::new(), Vec::<AgentMessage>::new());
    for (line, case) in golden::cases("agent-shape") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let pair = || (text(&list(input)[0]).to_string(), text(&list(input)[1]).to_string());
        let n = |v: &Value| v.as_f64().unwrap() as usize;
        let got = match text(case.get("fn").unwrap()) {
            "strip" => Value::text(strip_code(text(input))),
            "recap" => Value::Bool(has_step_recap(text(input))),
            "lines" => Value::number(prose_lines(text(input)) as f64),
            "said" => optional(clean_said(text(input))),
            "many" => Value::Bool(asks_many_steps(text(input))),
            "permission" => Value::Bool(asks_permission(&pair().0, &pair().1, false)),
            "hebrew" => Value::Bool(needs_hebrew_rewrite(&pair().0, &pair().1)),
            "shape" => kind_and_message(shape_follow_up(&pair().0, &pair().1, DEFAULT_SHORT_LINES)),
            "forgot" => Value::Bool(forgot_send_file(text(input), true, false, true)),
            "follow" => {
                let used = list(input);
                let used: HashSet<&str> = used.iter().map(text).collect();
                let o = Finish { answer: "Shall I go on?", user_text: "make a report file", made_file: true, can_send: true, ..Finish::default() };
                kind_and_message(finish_follow_up(&o, &used))
            }
            "verify" => {
                let mut turn = input.clone();
                if let Value::Obj(members) = &mut turn {
                    members.sort_by_key(|m| ["text", "toolCalls", "usage", "truncated"].iter().position(|k| *k == m.0));
                }
                optional(verify_turn(&ModelReply::from_value(&turn).unwrap(), &tools).err())
            }
            "effort" => {
                calibrator.record("k", *input == Value::Bool(true));
                let (samples, failed) = calibrator.stats("k");
                Value::Arr(vec![Value::text(calibrator.start_level("k")), Value::number(samples as f64), Value::number(failed as f64)])
            }
            "skip" => {
                let p = list(input);
                optional(distill_skip(text(&p[0]), &p[1], text(&p[2]), text(&p[3]), DISTILL_MIN_CHARS))
            }
            "user" => {
                let p = list(input);
                Value::text(distill_user(text(&p[0]), text(&p[1]), text(&p[2])))
            }
            "clip" => Value::text(clip_for_model(text(input))),
            "check" => optional(check_distilled(&pair().0, &pair().1)),
            "format" => {
                let p = list(input);
                Value::text(format_distilled(text(&p[0]), text(&p[1]), text(&p[2])))
            }
            "original-text" => {
                original = vec![AgentMessage {
                    role: kesher_core::agent::api::Role::Tool,
                    content: "d".into(),
                    tool_calls: None,
                    tool_call_id: Some("c".into()),
                    tool_name: None,
                    images: None,
                    original: Some(text(input).to_string()),
                }];
                Value::Null
            }
            "original" => {
                let number = |k: &str| input.get(k).and_then(Value::as_f64).unwrap_or_default();
                optional(open_original(&original, "c", number("from"), number("tail_lines"), input.get("grep").and_then(Value::as_str).unwrap_or_default()).ok())
            }
            "doc" => {
                let p = list(input);
                optional(whole_long_doc_note(text(&p[0]), p[1] == Value::Bool(true)))
            }
            "memo" => {
                let i = n(input);
                let key = if i == 3 { ReadMemo::key("/a", Some(5.0), Some(10.0)) } else { ReadMemo::key("/a", None, None) };
                let step = memo.tick();
                let again = memo.repeat(&key, 1, 2, &|_| true, "a", if i == 2 { "Outline" } else { "" });
                let nudge = memo.record(&key, 1, 2, &format!("c{i}"), step);
                Value::Arr(vec![Value::text(key), optional(again), optional(nudge)])
            }
            "talk" => {
                talk = Vec::<AgentMessage>::from_value(input).unwrap();
                Value::Null
            }
            "shorten" => shorten_old_tool_outputs(&talk, n(&list(input)[0]), n(&list(input)[1])).to_value(),
            "cut" => Value::number(cut_point(&talk, n(input)) as f64),
            "transcript" => Value::text(transcript(&talk, n(input), &|c| (c == "u2").then(|| "<guest>u2</guest>".to_string()))),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}
