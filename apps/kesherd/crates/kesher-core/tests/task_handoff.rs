//! K105: the next executor and the handoff notes are what the TypeScript gives (tools/identity/fixtures/
//! task-handoff.ts writes the fixture; its texts hold nothing the leak guard hides).

mod golden;

use kesher_core::json::Value;
use kesher_core::leak_guard::Context;
use kesher_core::tasks::{failover as f, handoff as h, outcome::ChainStep};

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn texts(v: &Value, key: &str) -> Vec<String> {
    items(v, key).iter().filter_map(Value::as_str).map(str::to_string).collect()
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn task(t: &Value) -> f::Task {
    let mut left = Vec::new();
    if let Some(moved) = t.get("movedFrom") {
        left = texts(moved, "via");
        left.push(text(moved, "from"));
    }
    f::Task {
        kind: Some(text(t, "kind")),
        size: text(t, "size"),
        risk: text(t, "risk"),
        status: text(t, "status"),
        executor: text(t, "executor"),
        run_by: text(t, "runBy"),
        relay_ok: flag(t, "relayOk"),
        train_ok: flag(t, "trainOk"),
        sensitive: flag(t, "sensitive"),
        only_this: flag(t, "onlyThis"),
        moves: number(t, "moves").unwrap_or(0.0) as u32,
        left,
    }
}

fn room(r: &Value) -> f::Room {
    f::Room {
        open: flag(r, "open"),
        until: number(r, "until"),
        needs_tap: flag(r, "needsTap"),
        relay: flag(r, "relay"),
        training: flag(r, "training"),
        max_size: r.get("maxSize").and_then(Value::as_str).map(str::to_string),
        extra_cost: flag(r, "extraCost"),
        left: number(r, "left"),
        failing: flag(r, "failing"),
    }
}

fn answer(function: &str, i: &Value) -> Value {
    let rooms: Vec<(String, f::Room)> = match i.get("rooms") {
        Some(Value::Obj(members)) => members.iter().map(|(k, v)| (k.clone(), room(v))).collect(),
        _ => Vec::new(),
    };
    let find = |who: &str| rooms.iter().find(|(k, _)| k == who).map(|(_, r)| r);
    let settings = || {
        let s = i.get("s").unwrap();
        f::Settings { enabled: flag(s, "enabled"), move_manual: flag(s, "moveManual"), code: texts(s, "code"), research: texts(s, "research") }
    };
    let t = || task(i.get("t").unwrap());
    match function {
        "pickFailover" => {
            let moved = |action: &str, to: &str, back: Option<f64>| {
                let mut members = vec![("action", Value::text(action)), ("to", Value::text(to))];
                members.extend(back.map(|b| ("back", Value::number(b))));
                object(members)
            };
            match f::pick_failover(&t(), find, &settings()) {
                f::Decision::Stay(why) => object(vec![("action", Value::text("stay")), ("why", Value::text(why))]),
                f::Decision::Move(to, back) => moved("move", to, back),
                f::Decision::Ask(to, back) => moved("ask", to, back),
            }
        }
        "pickHandoff" => {
            let chain: Vec<ChainStep> = items(i, "chain").iter().map(|c| ChainStep { by: text(c, "by"), status: text(c, "status") }).collect();
            f::pick_handoff(&t(), find, &settings(), &chain).map_or(Value::Null, |(to, why)| object(vec![("to", Value::text(to)), ("why", Value::text(why))]))
        }
        "failoverBlock" => {
            let room = i.get("room").filter(|r| **r != Value::Null).map(room);
            f::block(&t(), &text(i, "to"), room.as_ref()).map_or(Value::Null, Value::Str)
        }
        "keepsFailing" => {
            let runs: Vec<f::Run> = items(i, "runs").iter().map(|r| f::Run { at: number(r, "at").unwrap(), status: text(r, "status"), why: r.get("why").and_then(Value::as_str).map(str::to_string) }).collect();
            Value::Bool(f::keeps_failing(&runs, number(i, "now").unwrap()))
        }
        "staleRunHours" => Value::number(f::stale_run_hours(number(i, "hours"))),
        "buildHandoffNote" => {
            let stopped = h::Stopped {
                by: text(i, "byName"),
                model: text(i, "model"),
                status: text(i, "status"),
                files: items(i, "files").iter().map(|x| h::Changed { path: text(x, "path"), added: number(x, "added").unwrap() as u64, removed: number(x, "removed").unwrap() as u64 }).collect(),
                branch: text(i, "branch"),
                summary: text(i, "summary"),
                acceptance: text(i, "acceptance"),
                fail_note: text(i, "failNote"),
                watch: texts(i, "watch"),
            };
            Value::Str(h::build_note(&stopped, &Context::default()).unwrap())
        }
        "serverDropNote" => Value::Str(h::server_drop_note(number(i, "drops").unwrap() as u32, &text(i, "branch"), &text(i, "summary"), &text(i, "acceptance"), &Context::default()).unwrap()),
        other => panic!("{other}"),
    }
}

#[test]
fn the_choice_and_the_notes_match_the_typescript() {
    for (line, case) in golden::cases("task-handoff") {
        let got = answer(&text(&case, "fn"), case.get("in").unwrap());
        assert_eq!(got.write(), case.get("out").unwrap().write(), "{line}");
    }
}
