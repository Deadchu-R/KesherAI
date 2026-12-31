use kesher_base::json::Value;
use kesher_core::gemini_reader::{
    delivered_since, MATCHER_VERSION, MAX_AGENT_CHATS, MAX_CHATS_PER_RUN, MAX_DOC_TEXT,
    MAX_PROBES_PER_RUN, MAX_TASKS, MAX_TEXT, MIN_TEXT, READER_DEFAULTS, SCAN_CHATS,
};

fn defaults() -> Value {
    let settings = READER_DEFAULTS;
    Value::Obj(vec![
        ("on".into(), Value::Bool(settings.on)),
        (
            "intervalHours".into(),
            Value::Num(settings.interval_hours.to_string()),
        ),
        ("prefix".into(), Value::text(settings.prefix)),
        ("planOn".into(), Value::Bool(settings.plan_on)),
        ("planPrefix".into(), Value::text(settings.plan_prefix)),
        ("targetDir".into(), Value::text(settings.target_dir)),
        ("notifyOn".into(), Value::Bool(settings.notify_on)),
        (
            "megaChatIds".into(),
            Value::Arr(
                settings.mega_chat_ids.iter().copied().map(Value::text).collect(),
            ),
        ),
        ("megaTail".into(), Value::Num(settings.mega_tail.to_string())),
    ])
}

fn limits() -> Value {
    let limits = [
        ("MAX_TEXT", MAX_TEXT),
        ("MAX_DOC_TEXT", MAX_DOC_TEXT),
        ("MATCHER_VERSION", MATCHER_VERSION),
        ("MAX_CHATS_PER_RUN", MAX_CHATS_PER_RUN),
        ("MAX_AGENT_CHATS", MAX_AGENT_CHATS),
        ("MIN_TEXT", MIN_TEXT),
        ("MAX_TASKS", MAX_TASKS),
        ("SCAN_CHATS", SCAN_CHATS),
        ("MAX_PROBES_PER_RUN", MAX_PROBES_PER_RUN),
    ];
    Value::Obj(
        limits
            .into_iter()
            .map(|(name, limit)| (name.into(), Value::Num(limit.to_string())))
            .collect(),
    )
}

#[test]
fn matches_the_typescript() {
    let fixture = include_str!("fixtures/gemini_reader.jsonl");
    for line in fixture.lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        let actual = match case.get("kind").and_then(Value::as_str) {
            Some("defaults") => defaults(),
            Some("limits") => limits(),
            Some("deliveredSince") => {
                let connector_at = case
                    .get("req")
                    .and_then(|req| req.get("connectorAt"))
                    .and_then(Value::as_f64);
                let read_at = case.get("readAt").and_then(Value::as_f64);
                Value::Bool(delivered_since(connector_at, read_at))
            }
            kind => panic!("unexpected fixture kind: {kind:?}"),
        };
        let expected = case.get("result").expect("fixture has a result");
        assert_eq!(actual.write(), expected.write(), "{line}");
    }
}
