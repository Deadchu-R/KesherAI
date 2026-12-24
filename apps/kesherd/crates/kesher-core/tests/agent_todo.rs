//! Expected values captured from packages/shared/src/todo-list.ts.

use kesher_core::agent::api::Event;
use kesher_core::agent::todo::{apply_todo, latest_todo, todo_open_line, todo_open_nudge, todo_reply};
use kesher_core::json::Value;

const WRITE: &str = r#"{"items":[
    {"id":"read","title":"לקרוא"},
    {"id":"read","title":null,"content":"  לכתוב   בדיקות ","status":" In\tProgress ","activeForm":"Writing tests"},
    "Check"
]}"#;
const WRITTEN: &str = r#"[
    {"id":"read","title":"לקרוא","state":"pending"},
    {"id":"read-2","title":"לכתוב בדיקות","state":"in_progress","activeForm":"Writing tests"},
    {"id":"3","title":"Check","state":"pending"}
]"#;
const SET: &str = r#"{"set":[
    {"id":"read","state":"completed"},
    {"id":"read-2","status":" OPEN "},
    {"id":"3","state":"in-progress"}
]}"#;
const UPDATED: &str = r#"[
    {"id":"read","title":"לקרוא","state":"done"},
    {"id":"read-2","title":"לכתוב בדיקות","state":"pending","activeForm":"Writing tests"},
    {"id":"3","title":"Check","state":"in_progress"}
]"#;
const PENDING: &str = r#"[{"id":"1","title":"Check","state":"pending"}]"#;
const DONE: &str = r#"[{"id":"1","title":"Check","state":"done"}]"#;

fn json(source: &str) -> Value {
    Value::parse(source).expect("valid JSON fixture")
}

fn items(source: &str) -> Vec<Value> {
    let Value::Arr(items) = json(source) else {
        panic!("expected an array fixture");
    };
    items
}

#[test]
fn writes_replaces_and_clears_the_list() {
    let written = apply_todo(&items(PENDING), &json(WRITE)).unwrap();
    assert_eq!(written, items(WRITTEN));
    assert_eq!(apply_todo(&written, &json(r#"{"items":[]}"#)).unwrap(), items("[]"));
}

#[test]
fn sets_states_by_id_with_synonyms() {
    let written = items(WRITTEN);
    let updated = apply_todo(&written, &json(SET)).unwrap();
    assert_eq!(updated, items(UPDATED));
    assert_eq!(written, items(WRITTEN));

    let input = json(r#"{"items":["Check"],"set":{"id":"1","state":"finished"}}"#);
    assert_eq!(apply_todo(&written, &input).unwrap(), items(DONE));
}

#[test]
fn returns_the_exact_validation_errors() {
    let written = items(WRITTEN);
    for (input, expected) in [
        (r#"{"items":["ok",{"title":"  "}]}"#, "todo: step 2 has no title."),
        (r#"{"items":"nope"}"#, r#"todo: "items" must be a list of steps."#),
        (
            r#"{"set":{"id":"9","state":"done"}}"#,
            r#"todo: there is no step "9". Steps: read, read-2, 3."#,
        ),
        (
            r#"{"set":{"id":"read","state":"later"}}"#,
            r#"todo: step "read" needs a state: pending, in_progress or done."#,
        ),
        ("{}", r#"todo needs "items" (the whole list) or "set" (state changes by id)."#),
    ] {
        assert_eq!(apply_todo(&written, &json(input)).unwrap_err(), expected, "{input}");
    }
    let input = json(r#"{"set":{"id":"9","state":"done"}}"#);
    assert_eq!(
        apply_todo(&[], &input).unwrap_err(),
        r#"todo: there is no step "9". Steps: (none yet: send items)."#,
    );
}

#[test]
fn finds_the_newest_todo_with_an_array_even_when_cleared() {
    let mut events = [
        Event::new("todo", vec![("items".into(), json(WRITTEN))], 1, ""),
        Event::new("todo", vec![("items".into(), json(UPDATED))], 2, ""),
        Event::new("todo", vec![("items".into(), Value::text("bad"))], 3, ""),
        Event::new("user", vec![("items".into(), json(WRITTEN))], 4, ""),
        Event::new("todo", vec![], 5, ""),
        Event::new("todo", vec![("items".into(), json("[]"))], 6, ""),
    ];
    assert_eq!(latest_todo(&events[2..5]), None);
    assert_eq!(latest_todo(&events[..5]), Some(items(UPDATED)));
    assert_eq!(latest_todo(&events), Some(vec![]));
    events.reverse();
    assert_eq!(latest_todo(&events), Some(items(WRITTEN)));
}

#[test]
fn formats_open_finished_and_cleared_lists() {
    let updated = items(UPDATED);
    assert_eq!(
        todo_reply(&updated),
        "1/3 done.\n[x] read. לקרוא\n[ ] read-2. לכתוב בדיקות\n[>] 3. Check\n\
         Now: 3. Mark it done as soon as it is finished.",
    );
    assert_eq!(todo_open_line(&updated).as_deref(), Some("Open steps: 2/3 — לכתוב בדיקות; Check"));
    assert_eq!(
        todo_open_nudge(&updated).as_deref(),
        Some("[KesherAI] These steps are still open: read-2. לכתוב בדיקות; 3. Check. \
              Continue, or mark them done/dropped with a reason."),
    );
    assert_eq!(
        todo_reply(&items(PENDING)),
        "0/1 done.\n[ ] 1. Check\nMark the next step in_progress before you start it.",
    );
    let done = items(DONE);
    assert_eq!(todo_reply(&done), "1/1 done.\n[x] 1. Check\nAll steps are done: give the user a short summary.");
    assert_eq!(todo_reply(&[]), "The list is cleared.");
    for closed in [done.as_slice(), &[]] {
        assert_eq!(todo_open_line(closed), None);
        assert_eq!(todo_open_nudge(closed), None);
    }
}

#[test]
fn caps_long_lists_titles_and_open_lines() {
    let mut titles = vec![Value::text("x".repeat(130))];
    titles.extend((1..30).map(|n| Value::text(format!("s{n}"))));
    let input = Value::Obj(vec![("items".into(), Value::Arr(titles))]);
    let list = apply_todo(&[], &input).unwrap();

    assert_eq!(list.len(), 12);
    for (n, item) in list.iter().enumerate() {
        let title = if n == 0 { "x".repeat(120) } else { format!("s{n}") };
        let id = n + 1;
        assert_eq!(*item, json(&format!(r#"{{"id":"{id}","title":"{title}","state":"pending"}}"#)));
    }
    assert_eq!(todo_open_line(&list), Some(format!("Open steps: 12/12 — {}…", "x".repeat(99))));
}
