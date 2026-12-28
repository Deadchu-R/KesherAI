//! KS3.3: the quota cost, the status file and the free count give what the TypeScript gives
//! (tools/identity/fixtures/provider-small.ts writes the fixture; made-up data only).

mod golden;

use kesher_core::json::Value;
use kesher_core::provider_small as p;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

#[test]
fn the_small_provider_readers_match_the_typescript() {
    let folder = std::env::temp_dir().join(format!("kesher-provider-small-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let mut reader = p::ClaudeStatusReader::default();
    let (mut sequences, mut checked) = (0, 0);
    for (line, case) in golden::cases("provider-small") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "quota" => {
                sequences += 1;
                let file = folder.join(format!("q{sequences}")).join("history.json");
                if let Some(text) = input.get("file").and_then(Value::as_str) {
                    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                    std::fs::write(&file, text).unwrap();
                }
                let mut recorder = p::QuotaCostRecorder::new(file.clone());
                let steps = list(input.get("steps").expect("steps")).iter().map(|s| {
                    let measure = recorder.record(s.get("quota"), list(s.get("tasks").expect("tasks")), s.get("now").and_then(Value::as_f64).expect("now"));
                    let saved = std::fs::read_to_string(&file).ok().map_or(Value::Null, Value::Str);
                    Value::Obj(vec![("measure".into(), measure), ("saved".into(), saved)])
                });
                Value::Arr(steps.collect())
            }
            "status" => p::parse_claude_status(input.as_str().expect("text")).unwrap_or(Value::Null),
            "read" => {
                if *input == Value::Null {
                    reader.read(None)
                } else {
                    let answers = list(input);
                    let mut git = |args: &[&str]| answers[usize::from(args[0] != "rev-parse")].as_str().map(str::to_string);
                    reader.read(Some(&mut git))
                }
            }
            "midnight" => Value::number(p::next_utc_midnight(input.as_f64().expect("now"))),
            "free" => {
                let status = list(input)[0].as_f64().expect("status") as u16;
                let mut sent = Value::Null;
                let usage = p::fetch_free_usage("made-up-key", "http://127.0.0.1:9/api", |url, auth| {
                    sent = Value::Arr(vec![Value::text(url), Value::text(auth)]);
                    list(input)[1].as_str().map(|body| (status, body.to_string()))
                });
                Value::Obj(vec![("sent".into(), sent), ("usage".into(), usage.unwrap_or(Value::Null))])
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 50, "{checked}");
    let _ = std::fs::remove_dir_all(&folder);
}
