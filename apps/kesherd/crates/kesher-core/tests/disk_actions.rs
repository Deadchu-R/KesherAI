//! SH2.2: the disk actions give what the TypeScript gives (tools/identity/fixtures/disk-actions.ts writes the fixture).
//! Made-up data only; the hosts here only record.

mod golden;

use std::collections::VecDeque;

use kesher_core::disk_actions as d;
use kesher_core::json::Value;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list: {}", v.write()),
    }
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("no {key} in {}", v.write()))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    get(v, key).as_str().expect("text")
}

fn number(v: &Value) -> f64 {
    v.as_f64().expect("a number")
}

fn yes(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(why: impl Into<String>) -> Value {
    object(vec![("error", Value::text(why.into()))])
}

#[derive(Default)]
struct Recorder {
    log: Vec<Value>,
    numbers: VecDeque<Option<f64>>,
    refused: bool,
}

impl Recorder {
    fn say(&mut self, what: &str, args: Vec<Value>) {
        let mut call = vec![Value::text(what)];
        call.extend(args);
        self.log.push(Value::Arr(call));
    }
}

impl d::Elevated for Recorder {
    fn elevated_script(&mut self, script: &str) -> Result<(), String> {
        self.say("script", vec![Value::text(script)]);
        if self.refused {
            return Err("refused".to_string());
        }
        Ok(())
    }
}

impl d::VhdxHost for Recorder {
    fn size_of(&mut self, _: &str) -> Result<f64, String> {
        self.numbers.pop_front().flatten().ok_or_else(|| "no size".to_string())
    }
    fn note(&mut self, path: &str, bytes: f64) -> Result<(), String> {
        self.say("note", vec![Value::text(path), Value::number(bytes)]);
        Ok(())
    }
}

impl d::WinTaskHost for Recorder {
    fn free_bytes(&mut self) -> Result<f64, String> {
        self.numbers.pop_front().flatten().ok_or_else(|| "unread".to_string())
    }
    fn note(&mut self, task: &str, bytes: f64) -> Result<(), String> {
        self.say("note", vec![Value::text(task), Value::number(bytes)]);
        Ok(())
    }
}

struct Cleaner<'a> {
    turn: &'a Value,
    recs: &'a [Value],
    asked: usize,
    log: Vec<Value>,
}

const LOW: (f64, f64) = (5.0 * 1_073_741_824.0, 100.0 * 1_073_741_824.0);

impl d::AutoCleanHost for Cleaner<'_> {
    fn settings(&mut self) -> Option<Value> {
        Some(Value::Obj(["on", "minMB"].into_iter().filter_map(|key| self.turn.get(key).map(|v| (key.to_string(), v.clone()))).collect()))
    }
    fn space(&mut self) -> Option<(f64, f64)> {
        match self.turn.get("space") {
            Some(Value::Null) => None,
            Some(pair) => Some((number(&list(pair)[0]), number(&list(pair)[1]))),
            None => Some(LOW),
        }
    }
    fn recs(&mut self) -> Result<Vec<Value>, String> {
        let safe = ["safe-clean-false", "safe-delete-false", "check-clean-false"].map(Value::text);
        let ids = self.turn.get("recs").map_or(&safe[..], list);
        Ok(ids.iter().map(|id| self.recs.iter().find(|r| r.get("id") == Some(id)).expect("a rec").clone()).collect())
    }
    fn fix(&mut self, recs: &[Value]) -> Result<d::FixResult, String> {
        let ids = Value::Arr(recs.iter().map(|r| get(r, "id").clone()).collect());
        self.log.push(Value::Arr(vec![Value::text("fix"), ids]));
        if yes(self.turn, "throws") {
            return Err("fix failed".to_string());
        }
        let freed = self.turn.get("freed").map_or(3.0 * 1_073_741_824.0, number);
        Ok(d::FixResult { done: vec![(text(&recs[0], "id").to_string(), freed), ("gone".to_string(), 0.0)], failed: 1, freed })
    }
    fn notify(&mut self, title: &str, body: &str) {
        self.log.push(Value::Arr(["notify", title, body].map(Value::text).to_vec()));
    }
    fn hebrew(&mut self) -> bool {
        self.turn.get("lang").and_then(Value::as_str) != Some("en")
    }
    fn now(&mut self) -> f64 {
        self.turn.get("now").map_or(100.0, number)
    }
    fn game_running(&mut self) -> Result<bool, String> {
        let said = self.turn.get("game").and_then(|g| list(g).get(self.asked));
        self.asked += 1;
        match said {
            Some(Value::Str(_)) => Err("no signal".to_string()),
            other => Ok(other == Some(&Value::Bool(true))),
        }
    }
}

#[test]
fn the_disk_actions_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("disk-actions") {
        let name = text(&case, "fn");
        if name == "checks" {
            let cleaner = d::DiskAutoClean::new("C:\\");
            let recs = list(get(&case, "recs"));
            for step in list(get(&case, "steps")) {
                let mut host = Cleaner { turn: get(step, "turn"), recs, asked: 0, log: Vec::new() };
                let out = match cleaner.check(&mut host) {
                    Ok(d::Checked::Ran(run)) => object(vec![("ran", Value::Bool(true)), ("run", run.value())]),
                    Ok(d::Checked::Skipped(why)) => object(vec![("ran", Value::Bool(false)), ("why", Value::text(why))]),
                    Err(why) => error(why),
                };
                let at = step.write();
                assert_eq!(out.write(), get(step, "out").write(), "{at}");
                assert_eq!(Value::Arr(host.log).write(), get(step, "log").write(), "{at}");
                assert_eq!(cleaner.last_run().map_or(Value::Null, |r| r.value()).write(), get(step, "last").write(), "{at}");
                checked += 1;
            }
            continue;
        }
        let input = get(&case, "in");
        let got = match name {
            "settings" => {
                let s = d::auto_clean_settings(Some(input));
                object(vec![("on", Value::Bool(s.on)), ("minPct", Value::number(s.min_pct)), ("minGB", Value::number(s.min_gb)), ("minMB", Value::number(s.min_mb))])
            }
            "low" => Value::Bool(d::is_low(number(&list(input)[0]), number(&list(input)[1]), &d::auto_clean_settings(None))),
            "tier1" => Value::Arr(d::tier1(list(input)).iter().map(|r| get(r, "id").clone()).collect()),
            "note" => {
                let run = get(input, "run");
                let done = list(get(run, "done")).iter().map(|x| (text(x, "path").to_string(), number(get(x, "bytes")))).collect();
                let run = d::AutoCleanRun { at: 1.0, free_before: 2.0, freed: number(get(run, "freed")), done, failed: 0 };
                let (title, body) = d::auto_clean_note(&run, text(input, "lang") == "he", text(input, "drive"), (number(&list(get(input, "space"))[0]), number(&list(get(input, "space"))[1])));
                object(vec![("title", Value::Str(title)), ("body", Value::Str(body))])
            }
            "path" => {
                let path = input.as_str().expect("a path");
                object(vec![("valid", Value::Bool(d::valid_vhdx_path(path))), ("script", d::compact_script(path).map_or(Value::Null, Value::Str))])
            }
            "plan" => match d::vhdx_plan(text(input, "kind") == "compact", text(input, "path"), yes(input, "windows")) {
                Ok(steps) => object(vec![("ok", Value::Bool(true)), ("steps", steps)]),
                Err(why) => object(vec![("ok", Value::Bool(false)), ("error", Value::text(why))]),
            },
            "compact" => {
                let mut host = Recorder { numbers: list(get(input, "sizes")).iter().map(Value::as_f64).collect(), refused: yes(input, "refused"), ..Recorder::default() };
                let path = "C:\\Users\\a\\AppData\\Local\\Docker\\wsl\\data\\ext4.vhdx";
                let out = match d::run_vhdx_compact(path, yes(input, "approved"), text(input, "plat") == "win32", &mut host) {
                    Ok((before, after, freed)) => object(vec![("before", Value::number(before)), ("after", Value::number(after)), ("freed", Value::number(freed))]),
                    Err(why) => error(why),
                };
                object(vec![("out", out), ("log", Value::Arr(host.log))])
            }
            "cards" => d::win_task_cards(),
            "task" => d::win_task(input.as_str().expect("an id")).map_or(Value::Null, |t| Value::Str(t.script())),
            "script" => Value::Str(d::win_task_script(&list(input).iter().map(|v| v.as_str().expect("an id")).collect::<Vec<_>>())),
            "run" => {
                let mut host = Recorder { numbers: list(get(input, "free")).iter().map(Value::as_f64).collect(), refused: yes(input, "refused"), ..Recorder::default() };
                let out = match d::run_win_task(text(input, "id"), yes(input, "confirm"), text(input, "plat") == "win32", &mut host) {
                    Ok((id, freed)) => object(vec![("id", Value::text(id)), ("freed", Value::number(freed))]),
                    Err(why) => error(why),
                };
                object(vec![("out", out), ("log", Value::Arr(host.log))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), get(&case, "out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 200, "{checked}");
}

#[test]
fn a_path_with_unusual_characters_or_steps_is_refused() {
    for path in ["C:\\a\tb.vhdx", "C:\\a\u{7f}b.vhdx", "C:\\a\u{200b}b.vhdx", "C:\\a\u{2019}b.vhdx", "C:\\a\u{2028}b.vhdx", "C:\\a/../b.vhdx", "C:\\a\\x/..\\b.vhdx"] {
        assert!(!d::valid_vhdx_path(path), "{path:?}");
        assert!(d::compact_script(path).is_err(), "{path:?}");
    }
}

#[test]
fn a_recommendation_that_does_not_say_it_needs_no_rights_is_left_alone() {
    let rec = Value::parse(r#"{"id":"a","risk":"safe","action":"clean"}"#).expect("json");
    assert!(d::tier1(&[rec]).is_empty());
}
