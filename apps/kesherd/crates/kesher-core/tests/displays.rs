//! MC3.3: the monitors and the overlay give what the TypeScript gives (tools/identity/fixtures/displays.ts writes the
//! fixture; made-up data only).

mod golden;

use kesher_core::displays as d;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).expect("a number")
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).expect("text")
}

fn rect(v: &Value) -> d::Rect {
    d::Rect { x: num(v, "x"), y: num(v, "y"), width: num(v, "width"), height: num(v, "height") }
}

fn rect_value(r: d::Rect) -> Value {
    object(vec![("x", Value::number(r.x)), ("y", Value::number(r.y)), ("width", Value::number(r.width)), ("height", Value::number(r.height))])
}

fn monitors(v: &Value) -> Vec<d::DisplayInfo> {
    items(v)
        .iter()
        .map(|m| d::DisplayInfo {
            id: text(m, "id").to_string(),
            bounds: rect(m.get("bounds").expect("bounds")),
            input: rect(m.get("input").expect("input")),
            scale_factor: num(m, "scaleFactor"),
            primary: m.get("primary") == Some(&Value::Bool(true)),
        })
        .collect()
}

fn point(p: Option<d::Point>) -> Value {
    p.map_or(Value::Null, |p| object(vec![("x", Value::number(p.x)), ("y", Value::number(p.y))]))
}

fn state(s: &d::OverlayState) -> Value {
    let bubble = s.bubble.as_ref().map_or(Value::Null, |b| object(vec![("text", Value::text(&b.text)), ("x", Value::number(b.at.x)), ("y", Value::number(b.at.y))]));
    object(vec![
        ("visible", Value::Bool(s.visible)),
        ("cursor", point(s.cursor)),
        ("caption", Value::text(&s.caption)),
        ("takeover", Value::Bool(s.takeover)),
        ("bubble", bubble),
        ("targetCursor", point(s.target_cursor)),
        ("displayCursor", point(s.display_cursor)),
        ("paceDelay", Value::number(s.pace_delay)),
    ])
}

fn event(e: &Value) -> d::OverlayEvent {
    let at = || d::Point { x: num(e, "x"), y: num(e, "y") };
    match text(e, "type") {
        "step_start" => d::OverlayEvent::StepStart(text(e, "caption").to_string()),
        "step_end" => d::OverlayEvent::StepEnd,
        "cursor_move" => d::OverlayEvent::CursorMove(at()),
        "takeover_on" => d::OverlayEvent::TakeoverOn,
        "takeover_off" => d::OverlayEvent::TakeoverOff,
        "bubble_show" => d::OverlayEvent::BubbleShow(d::Bubble { text: text(e, "text").to_string(), at: at() }),
        "bubble_hide" => d::OverlayEvent::BubbleHide,
        "hide" => d::OverlayEvent::Hide,
        other => panic!("unknown event {other}"),
    }
}

fn overlay(events: &[Value]) -> Value {
    let mut s = d::OverlayState::default();
    let mut trail = Vec::new();
    for e in events {
        let e = event(e);
        let moves = matches!(e, d::OverlayEvent::CursorMove(_));
        s = d::overlay_reducer(s, e);
        trail.push(Value::Arr(vec![state(&s), Value::Str(d::overlay_caption(&s))]));
        if moves {
            let mut moving = s.clone();
            for dt in [-10.0, 150.0, 300.0, 0.0, 16.0, 16.0, 16.0] {
                moving = d::overlay_tick(moving, dt);
                trail.push(Value::Arr(vec![state(&moving)]));
            }
        }
    }
    Value::Arr(trail)
}

#[test]
fn the_monitors_and_the_overlay_match_the_typescript() {
    let cases = golden::cases("displays");
    // The monitor lists, in the order the "key" cases give them.
    let lists: Vec<Vec<d::DisplayInfo>> = cases.iter().filter(|c| c.1.get("fn").and_then(Value::as_str) == Some("key")).map(|c| monitors(c.1.get("in").expect("in"))).collect();
    let mut checked = 0;
    for (line, case) in &cases {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let list = || &lists[num(input, "list") as usize];
        let id = |m: Option<&d::DisplayInfo>| m.map_or(Value::Null, |m| Value::text(&m.id));
        let got = match text(case, "fn") {
            "key" => Value::Str(d::topology_key(&monitors(input))),
            "point" => {
                let (x, y) = d::picture_to_desktop(rect(input.get("r").expect("r")), num(input, "picW"), num(input, "picH"), num(input, "x"), num(input, "y"));
                Value::Arr(vec![Value::number(x), Value::number(y)])
            }
            "window" => id(d::monitor_of_window(list(), rect(input.get("win").expect("win")))),
            "at" => id(d::display_at(list(), num(input, "x"), num(input, "y"))),
            "default" => Value::text(d::resolve_default_monitor(list(), input.get("setting").and_then(Value::as_str))),
            "place" => {
                let maximized = input.get("maximized") == Some(&Value::Bool(true));
                d::place_window(rect(input.get("win").expect("win")), rect(input.get("target").expect("target")), maximized).map_or(Value::Null, rect_value)
            }
            "id" => Value::Bool(d::is_monitor_id(input.as_str().expect("an id"))),
            "overlay" => overlay(items(input)),
            "near" => {
                let mut s = d::overlay_from_step("x", Some(10.0), Some(10.0));
                s.target_cursor = Some(d::Point { x: 90.0, y: 10.5 });
                Value::Arr(
                    (0..40)
                        .map(|_| {
                            s = d::overlay_tick(s.clone(), 16.0);
                            state(&s)
                        })
                        .collect(),
                )
            }
            "step" => {
                let number = |key| input.get(key).and_then(Value::as_f64);
                let s = d::overlay_from_step(text(input, "caption"), number("x"), number("y"));
                Value::Arr(vec![state(&s), Value::Str(d::overlay_caption(&s)), state(&d::overlay_tick(s.clone(), 16.0))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 150, "{checked}");
}
