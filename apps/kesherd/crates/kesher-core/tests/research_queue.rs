//! UA5.2: the research queue answers as the TypeScript does (tools/identity/fixtures/research-queue.ts writes the
//! fixture; made-up data only). Objects are compared whatever order their members are in.

mod golden;

use kesher_core::json::Value;
use kesher_core::research_queue as r;

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn list(v: &Value) -> &[Value] {
    let Value::Arr(items) = v else { panic!("a list: {}", v.write()) };
    items
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn sorted(v: &Value) -> Value {
    match v {
        Value::Arr(items) => Value::Arr(items.iter().map(sorted).collect()),
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        other => other.clone(),
    }
}

fn number(x: f64) -> Value {
    Value::number(x)
}

fn ids(list: &[u64]) -> Value {
    Value::Arr(list.iter().map(|n| number(*n as f64)).collect())
}

fn lease(l: &r::Lease) -> Vec<(&'static str, Value)> {
    vec![("agent", Value::text(l.agent.as_str())), ("title", Value::text(l.title.as_str())), ("at", number(l.at)), ("until", number(l.until))]
}

fn log(l: &r::AgentLog) -> Vec<(&'static str, Value)> {
    let mut m = Vec::new();
    m.extend(l.last_pull_at.map(|x| ("lastPullAt", number(x))));
    m.extend(l.last_submit_at.map(|x| ("lastSubmitAt", number(x))));
    m.extend(l.last_title.as_deref().map(|t| ("lastTitle", Value::text(t))));
    m
}

fn queue(q: &r::Queue) -> Value {
    let mut m = vec![
        ("on", Value::Bool(q.on)),
        ("agents", number(q.agents.into())),
        ("leaseHours", number(q.lease_hours.into())),
        ("everyHours", number(q.every_hours.into())),
        ("order", ids(&q.order)),
        ("paused", ids(&q.paused)),
        ("removed", ids(&q.removed)),
        ("leases", Value::Obj(q.leases.iter().map(|(k, l)| (k.to_string(), object(lease(l)))).collect())),
        ("submitted", ids(&q.submitted)),
        ("log", Value::Obj(q.log.iter().map(|(k, l)| (k.clone(), object(log(l)))).collect())),
    ];
    m.extend(q.empty_told.map(|b| ("emptyTold", Value::Bool(b))));
    object(m)
}

fn waiting(v: &Value) -> r::Waiting {
    r::Waiting {
        id: num(v, "id").expect("id") as u64,
        title: text(v, "title").expect("title").into(),
        prompt: text(v, "prompt").expect("prompt").into(),
        category: text(v, "category").map(str::to_string),
    }
}

fn event(v: &Value) -> r::Event {
    let kind = match text(v, "event").expect("event") {
        "leased" => r::Kind::Leased,
        "expired" => r::Kind::Expired,
        "done" => r::Kind::Done,
        "idle" => r::Kind::Idle,
        other => panic!("unknown event: {other}"),
    };
    r::Event { kind, agent: text(v, "agent").expect("agent").into(), at: num(v, "at").expect("at"), id: text(v, "id").map(str::to_string), title: text(v, "title").map(str::to_string), until: num(v, "until") }
}

fn action(name: &str) -> r::Act {
    match name {
        "up" => r::Act::Up,
        "down" => r::Act::Down,
        "top" => r::Act::Top,
        "pause" => r::Act::Pause,
        "resume" => r::Act::Resume,
        "remove" => r::Act::Remove,
        "restore" => r::Act::Restore,
        other => panic!("unknown action: {other}"),
    }
}

/// The half of a character a cut leaves is dropped, as in the fixture.
fn leaks(t: &str) -> bool {
    t.contains("private")
}

fn step(q: &mut r::Queue, s: &Value) -> Value {
    let waiting: Vec<r::Waiting> = list(s.get("waiting").expect("waiting")).iter().map(waiting).collect();
    let now = num(s, "now").expect("now");
    let current: Vec<u64> = r::order(q, &waiting).iter().map(|w| w.id).collect();
    *q = r::act(q, &current, num(s, "id").expect("id") as u64, action(text(s, "action").expect("action")));
    let events: Vec<r::Event> = list(s.get("events").expect("events")).iter().map(event).collect();
    let left = num(s, "left").expect("left") as usize;
    let (next, notes) = r::apply(q, &events, &|_| left);
    *q = next;
    let after = r::order(q, &waiting);
    let rev = text(s.get("o").and_then(|o| o.get("built")).and_then(|b| b.get("outbox")).expect("outbox"), "rev").expect("rev");
    let (out, held) = r::outbox(q, &after, text(s, "ending").expect("ending"), &leaks, rev, now);
    let items = out.items.iter().map(|i| object(vec![("id", Value::text(i.id.as_str())), ("title", Value::text(i.title.as_str())), ("prompt", Value::text(i.prompt.as_str()))]));
    let outbox = object(vec![
        ("rev", Value::text(out.rev.as_str())),
        ("at", number(out.at)),
        ("agents", number(out.agents.into())),
        ("leaseHours", number(out.lease_hours.into())),
        ("ending", Value::text(out.ending.as_str())),
        ("items", Value::Arr(items.collect())),
    ]);
    let slots = r::slots(q, now).into_iter().map(|slot| {
        let mut m = vec![("agent", Value::text(slot.agent.as_str())), ("state", Value::text(if slot.working.is_some() { "working" } else { "idle" }))];
        if let Some((id, l)) = &slot.working {
            m.extend([("id", id.parse().map_or(Value::Null, number)), ("title", Value::text(l.title.as_str())), ("since", number(l.at)), ("until", number(l.until))]);
        }
        m.extend(log(&slot.log));
        object(m)
    });
    let notes = notes.iter().map(|n| object(vec![("title", Value::text(n.title.as_str())), ("body", Value::text(n.body.as_str())), ("path", Value::text(n.path.as_str()))]));
    object(vec![
        ("order", ids(&current)),
        ("queue", queue(q)),
        ("notes", Value::Arr(notes.collect())),
        ("built", object(vec![("outbox", outbox), ("held", ids(&held))])),
        ("slots", Value::Arr(slots.collect())),
        ("states", Value::Arr(after.iter().map(|w| Value::text(r::item_state(q, w.id, &held, now))).collect())),
    ])
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("research-queue");
    assert!(cases.len() > 600, "{}", cases.len());
    for (line, case) in &cases {
        let out = case.get("o").expect("out");
        match text(case, "fn").expect("fn") {
            "constants" => {
                let made = Value::Arr(vec![queue(&r::Queue::default()), number(r::OUTBOX_ITEMS as f64)]);
                assert_eq!(sorted(&made).write(), sorted(out).write(), "{line}");
            }
            "clean" => assert_eq!(sorted(&queue(&r::clean(case.get("i").expect("in")))).write(), sorted(out).write(), "{line}"),
            "walk" => {
                let mut q = r::clean(case.get("q").expect("queue"));
                for s in list(out) {
                    assert_eq!(sorted(&step(&mut q, s)).write(), sorted(s.get("o").expect("expected")).write(), "{}", s.write());
                }
            }
            other => panic!("unknown: {other}"),
        }
    }
}
