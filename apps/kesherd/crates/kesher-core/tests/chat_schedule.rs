//! CP7.1: the scheduled tasks give what the TypeScript gives (tools/identity/fixtures/chat-schedule.ts writes the
//! fixture; made-up data only).

mod golden;
mod zone_table;

use kesher_core::chat_schedule as s;
use kesher_core::json::Value;
use zone_table::Table;

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).expect("a number")
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn weekend(v: &Value) -> Vec<u32> {
    items(v.get("weekend").expect("weekend")).iter().map(|d| d.as_f64().expect("a day") as u32).collect()
}

fn schedule(v: &Value) -> s::Schedule {
    let part = |key: &str| number(v, key) as i64;
    match v.get("t").and_then(Value::as_str).expect("t") {
        "daily" => s::Schedule::Daily { h: part("h"), m: part("m") },
        "weekdays" => s::Schedule::Weekdays { h: part("h"), m: part("m") },
        "weekly" => s::Schedule::Weekly { d: part("d") as u32, h: part("h"), m: part("m") },
        "every" => s::Schedule::Every { hours: number(v, "hours") },
        _ => s::Schedule::Once { at: number(v, "at") },
    }
}

fn shape(sc: &s::Schedule) -> Value {
    let n = |x: i64| Value::number(x as f64);
    let (t, more): (&str, Vec<(&str, Value)>) = match *sc {
        s::Schedule::Daily { h, m } => ("daily", vec![("h", n(h)), ("m", n(m))]),
        s::Schedule::Weekdays { h, m } => ("weekdays", vec![("h", n(h)), ("m", n(m))]),
        s::Schedule::Weekly { d, h, m } => ("weekly", vec![("d", n(d.into())), ("h", n(h)), ("m", n(m))]),
        s::Schedule::Every { hours } => ("every", vec![("hours", Value::number(hours))]),
        s::Schedule::Once { at } => ("once", vec![("at", Value::number(at))]),
    };
    Value::Obj(std::iter::once(("t", Value::text(t))).chain(more).map(|(k, v)| (k.to_string(), v)).collect())
}

struct Timers(Vec<s::Task>, f64);

impl s::Scheduler for Timers {
    fn schedule(&mut self, _chat: &str, task: s::NewTask) -> Result<s::Task, String> {
        if task.name == "full" {
            return Err("Up to 10 per chat.".to_string());
        }
        Ok(s::Task { name: task.name, when: task.when, due: self.1, ..s::Task::default() })
    }

    fn scheduled(&self, chat: &str) -> Vec<s::Task> {
        if chat == "c1" { self.0.clone() } else { Vec::new() }
    }

    fn cancel(&mut self, _id: &str) {}
}

#[test]
fn the_schedules_match_the_typescript() {
    let mut zone: Option<Table> = None;
    let mut checked = 0;
    for (line, case) in golden::cases("chat-schedule") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let name = case.get("fn").and_then(Value::as_str).expect("fn");
        if name == "zone" {
            zone = Some(Table::new(want));
            continue;
        }
        let zone = zone.as_ref().expect("a zone first");
        let got = match name {
            "parse" => match s::parse_schedule(Some(&items(input)[0]), items(input)[1].as_f64().expect("now"), zone) {
                Ok(sc) => shape(&sc),
                Err(error) => Value::Str(error),
            },
            "next" => Value::number(s::next_run(&schedule(input.get("sc").expect("sc")), number(input, "after"), &weekend(input), zone)),
            "text" => Value::Str(s::schedule_text(&schedule(input))),
            "weekend" => Value::Arr(s::weekend_days(input.as_str().expect("a zone name")).iter().map(|d| Value::number((*d).into())).collect()),
            "is" => Value::Bool(s::is_scheduled(input)),
            "preview" => {
                let (key, text) = match s::schedule_preview(input.get("input").expect("input"), number(input, "now"), &weekend(input), zone) {
                    Ok(preview) => ("preview", preview),
                    Err(error) => ("error", error),
                };
                Value::Obj(vec![(key.to_string(), Value::Str(text))])
            }
            "card" => Value::Str(s::schedule_preview(input.get("input").expect("input"), number(input, "now"), &weekend(input), zone).unwrap_or_else(|e| e)),
            "gate" => s::schedule_gate(input.get("input").expect("input"), input.get("plan") == Some(&Value::Bool(true)), number(input, "now"), &weekend(input), zone).to_value(),
            "specs" => Value::parse(s::TOOL_SPECS).expect("specs"),
            "run" => {
                // The generator's clock (2026-12-28T10:00:00Z).
                let now = 1_798_452_000_000.0;
                let task = |id: &str, name: &str, when: &str, due: f64, paused: bool| s::Task { id: id.into(), name: name.into(), when: when.into(), due, paused };
                let mut timers = Timers(vec![task("t1", "News", "daily 08:30", now + 1000.0, false), task("t2", "Build", "every 6 hours", now + 2000.0, true)], now);
                let short = input.get("short").map(items).expect("short").to_vec();
                let when_short = |due: f64| short[usize::from(due != now)].as_str().expect("a time").to_string();
                let text = |key: &str| input.get(key).and_then(Value::as_str).expect("text");
                let (key, out) = match s::run_tool(text("tool"), input.get("input").expect("input"), text("conv"), &mut timers, &when_short) {
                    Ok(out) => ("output", out),
                    Err(error) => ("error", error),
                };
                Value::Obj(vec![(key.to_string(), Value::Str(out))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 800, "{checked}");
}

#[test]
fn a_date_form_that_is_only_guessed_at_is_not_taken() {
    struct Utc;
    impl kesher_core::local_time::Zone for Utc {
        fn offset_minutes(&self, _: f64) -> f64 {
            0.0
        }
    }
    for text in ["2099-12-011", "2099-12-01 at nine", "2099-12-01t9:00"] {
        assert!(s::parse_schedule(Some(&Value::text(text)), 0.0, &Utc).is_err(), "{text}");
    }
}
