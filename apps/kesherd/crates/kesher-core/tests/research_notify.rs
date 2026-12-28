//! UA5.5: the research notifications answer as the TypeScript does (tools/identity/fixtures/research-notify.ts writes
//! the fixture, with Israel's offsets for the dates it uses; made-up data only). Objects are compared whatever order
//! their members are in.

mod golden;
mod same;

use kesher_core::json::Value;
use kesher_core::local_time::Zone;
use kesher_core::research_notify as r;
use same::{list, num, object, s, sorted, strings, text};

/// (since when, minutes) in order.
struct Israel(Vec<(f64, f64)>);

impl Zone for Israel {
    fn offset_minutes(&self, at: f64) -> f64 {
        self.0.iter().rev().find(|(from, _)| *from <= at).unwrap_or(&self.0[0]).1
    }
}

fn lang(i: &Value) -> Option<r::Lang> {
    match i.get("lang").and_then(Value::as_str) {
        Some("he") => Some(r::Lang::He),
        Some("en") => Some(r::Lang::En),
        _ => None,
    }
}

fn state(v: &Value) -> r::NoteState {
    r::NoteState {
        waiting_day: v.get("waitingDay").and_then(Value::as_str).map(str::to_string),
        waiting_count: v.get("waitingCount").and_then(Value::as_f64).map(|n| n as i64),
        overdue_told: v.get("overdueTold").map(|_| strings(v, "overdueTold")),
    }
}

fn note(n: &r::Note) -> Value {
    object(vec![("title", s(&n.title)), ("body", s(&n.body)), ("path", s(n.path))])
}

fn kept((told, next): (Option<r::Note>, r::NoteState)) -> Value {
    let mut st = Vec::new();
    st.extend(next.waiting_day.map(|d| ("waitingDay", s(&d))));
    st.extend(next.waiting_count.map(|c| ("waitingCount", Value::number(c as f64))));
    st.extend(next.overdue_told.map(|t| ("overdueTold", Value::Arr(t.iter().map(|k| s(k)).collect()))));
    let mut m = vec![("state", object(st))];
    m.extend(told.map(|n| ("note", note(&n))));
    object(m)
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("research-notify");
    assert!(cases.len() > 800, "{}", cases.len());
    let mut israel = Israel(Vec::new());
    for (line, case) in &cases {
        let (i, out) = (case.get("i").expect("in"), case.get("o").expect("out"));
        let whole = |k| num(i, k) as i64;
        let made = match text(case, "fn") {
            "zone" => {
                let Value::Arr(changes) = out else { panic!("changes") };
                let pair = |c: &Value| match c {
                    Value::Arr(p) => (p[0].as_f64().expect("when"), p[1].as_f64().expect("minutes")),
                    _ => panic!("a pair"),
                };
                israel = Israel(changes.iter().map(pair).collect());
                continue;
            }
            "waiting" => kept(r::waiting_note(lang(i), whole("count"), &state(i.get("state").expect("state")), text(i, "today"))),
            "finished" => Value::Arr(vec![note(&r::finished_note(lang(i), text(i, "title"), whole("tasks"))), note(&r::design_note(lang(i), text(i, "title"), whole("saved"), whole("partial"), whole("skipped")))]),
            "overdue" => {
                let scheduled: Vec<r::Scheduled> = list(i, "scheduled").iter().map(|x| r::Scheduled { key: text(x, "key").into(), title: text(x, "title").into(), due_at: num(x, "dueAt") }).collect();
                kept(r::overdue_note(lang(i), &scheduled, &state(i.get("state").expect("state")), num(i, "now")))
            }
            "due" => Value::number(r::scheduled_due(&israel, text(i, "prompt"), num(i, "seenAt"))),
            other => panic!("unknown: {other}"),
        };
        assert_eq!(sorted(&made).write(), sorted(out).write(), "{line}");
    }
}
