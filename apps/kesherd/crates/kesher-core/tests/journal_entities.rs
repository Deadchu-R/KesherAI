//! R303: `addEntities`, `listEntities`, `editEntity`, `setAction` and `openActions` give what the TypeScript gives
//! (tests/fixtures/journal-entities.ts writes the fixture; made-up data only). The ids and the clock come with
//! each case, so the Rust side hands the same ones in. The `edit` and `setAction` cases run in order against one
//! evolving state, as the generator did.

mod golden;

use kesher_core::journal_entities as j;
use kesher_core::json::Value;

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("a list"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).expect("a text")
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).expect("a number")
}

/// An entity as the generator seeded it.
fn entity(id: &str, name: &str, kind: &str, aliases: &[&str], days: &[&str], last_seen: f64, extra: Vec<(String, Value)>) -> Value {
    let mut members: Vec<(String, Value)> = vec![
        ("id".into(), Value::text(id)),
        ("name".into(), Value::text(name)),
        ("kind".into(), Value::text(kind)),
        ("aliases".into(), Value::Arr(aliases.iter().map(|a| Value::text(*a)).collect())),
        ("days".into(), Value::Arr(days.iter().map(|d| Value::text(*d)).collect())),
        ("lastSeen".into(), Value::number(last_seen)),
    ];
    members.extend(extra);
    Value::Obj(members)
}

/// The entities the `edit` cases start from, as the generator seeded them.
fn edit_base() -> Vec<Value> {
    let t = 1_767_000_000_000.0;
    vec![
        entity("id-1", "Dana", "person", &["D. Levi"], &["2026-12-31"], t - 1000.0, vec![]),
        entity("id-2", "Acme", "company", &[], &["2026-12-31", "2026-12-30"], t - 2000.0, vec![]),
        entity("id-3", "Dana Levi", "person", &["DL"], &["2026-12-30"], t - 500.0, vec![]),
        entity("id-4", "Child", "person", &[], &["2026-12-30"], t - 400.0, vec![("parent".into(), Value::text("id-3"))]),
    ]
}

/// The insights the `setAction` cases start from, as the generator seeded them.
fn set_action_base() -> Value {
    let t = 1_767_000_000_000.0;
    let action = |id: &str, at: f64, text: &str, state: &str, who: Option<&str>| {
        let mut members: Vec<(String, Value)> = vec![
            ("id".into(), Value::text(id)),
            ("t".into(), Value::number(at)),
            ("text".into(), Value::text(text)),
        ];
        if let Some(who) = who {
            members.push(("who".into(), Value::text(who)));
        }
        members.push(("state".into(), Value::text(state)));
        Value::Obj(members)
    };
    Value::Obj(vec![
        ("observations".into(), Value::Arr(vec![])),
        (
            "actions".into(),
            Value::Arr(vec![
                action("a-1", t, "Call Dana", "open", None),
                action("a-2", t - 1000.0, "Send the file", "open", Some("Dana")),
                action("a-3", t - 2000.0, "Book the room", "done", None),
            ]),
        ),
        ("summarizedTo".into(), Value::number(t)),
    ])
}

/// The insights the `open` case reads, as the generator seeded them.
fn open_insights(day: &str) -> Value {
    let t = 1_767_000_000_000.0;
    let action = |id: &str, at: f64, text: &str, state: &str| {
        Value::Obj(vec![
            ("id".into(), Value::text(id)),
            ("t".into(), Value::number(at)),
            ("text".into(), Value::text(text)),
            ("state".into(), Value::text(state)),
        ])
    };
    let actions = match day {
        "2027-01-01" => vec![
            action("a-1", t, "Newest", "open"),
            action("a-2", t - 1000.0, "Done one", "done"),
            action("a-3", t - 2000.0, "Dismissed one", "dismissed"),
            action("a-4", t - 3000.0, "Older open", "open"),
        ],
        "2026-12-31" => vec![action("a-5", t - 4000.0, "Yesterday open", "open"), action("a-6", t - 5000.0, "Yesterday done", "done")],
        "2026-12-30" => vec![action("a-7", t - 6000.0, "Oldest open", "open")],
        _ => vec![],
    };
    Value::Obj(vec![
        ("observations".into(), Value::Arr(vec![])),
        ("actions".into(), Value::Arr(actions)),
        ("summarizedTo".into(), Value::number(t)),
    ])
}

#[test]
fn journal_entities_match_the_typescript() {
    let mut checked = 0;
    let mut edit_state: Option<Vec<Value>> = None;
    let mut set_action_state: Option<Value> = None;
    for (line, case) in golden::cases("journal-entities") {
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "add" => {
                // The alias case starts from the two seeded entities; the others start empty.
                let seeded = list(input, "found").first().and_then(|f| f.get("name")).and_then(Value::as_str) == Some("d. levi");
                let mut entities: Vec<Value> = if seeded {
                    let t = 1_767_000_000_000.0;
                    vec![
                        entity("id-1", "Dana", "person", &["D. Levi"], &["2026-12-31"], t - 1000.0, vec![]),
                        entity("id-2", "Acme", "company", &[], &["2026-12-31"], t - 2000.0, vec![]),
                    ]
                } else {
                    vec![]
                };
                let ids = list(input, "ids");
                let mut at = 0;
                let mut next_id = || {
                    let id = ids.get(at).and_then(Value::as_str).expect("an id").to_string();
                    at += 1;
                    id
                };
                j::add_entities(&mut entities, list(input, "found"), text(input, "day"), number(input, "t"), &mut next_id)
                    .map(|()| Value::Arr(entities))
                    .unwrap_or_else(|_| Value::text("threw: f.name.trim is not a function"))
            }
            "list" => Value::Arr(j::list_entities(list(input, "entities"))),
            "edit" => {
                let state = edit_state.get_or_insert_with(edit_base);
                j::edit_entity(state, text(input, "id"), input.get("patch").expect("patch")).unwrap_or(Value::Null)
            }
            "setAction" => {
                // Only DAY was seeded; other days read the default empty insights.
                let state = if text(input, "day") == "2027-01-01" {
                    set_action_state.get_or_insert_with(set_action_base)
                } else {
                    &mut Value::Obj(vec![
                        ("observations".into(), Value::Arr(vec![])),
                        ("actions".into(), Value::Arr(vec![])),
                        ("summarizedTo".into(), Value::number(0.0)),
                    ])
                };
                j::set_action(state, text(input, "id"), text(input, "state"))
            }
            "open" => {
                let days: Vec<String> = list(input, "days").iter().filter_map(Value::as_str).map(str::to_string).collect();
                Value::Arr(j::open_actions(&days, &|day| open_insights(day)))
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 20, "{checked}");
}
