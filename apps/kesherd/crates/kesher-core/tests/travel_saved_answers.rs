//! R341: the saved routes' answers, replayed from the fixture the TypeScript test writes. The store's ids and
//! timestamps are made up per run, so they are normalized to the same made-up values on both sides; the order of the
//! list (newest first) is kept by giving each save a later clock tick.

use kesher_core::json::Value;
use kesher_core::travel_saved::{MemoryDisk, SavedTravel};
use kesher_core::travel_saved_answers::{delete_saved, get_saved, post_saved};

fn normalize(v: &Value, ids: &mut std::collections::HashMap<String, String>) -> Value {
    match v {
        Value::Obj(members) => Value::Obj(
            members
                .iter()
                .map(|(k, value)| {
                    if k == "id" && value.as_str().is_some() {
                        let id = value.as_str().unwrap();
                        let placeholder = ids.get(id).cloned().unwrap_or_else(|| {
                            let placeholder = format!("id{}", ids.len() + 1);
                            ids.insert(id.to_string(), placeholder.clone());
                            placeholder
                        });
                        (k.clone(), Value::text(placeholder))
                    } else if k == "savedAt" {
                        (k.clone(), Value::number(1000.0))
                    } else {
                        (k.clone(), normalize(value, ids))
                    }
                })
                .collect(),
        ),
        Value::Arr(items) => Value::Arr(items.iter().map(|item| normalize(item, ids)).collect()),
        other => other.clone(),
    }
}

#[test]
fn saved_routes_answer_as_the_typescript() {
    let clock = std::cell::Cell::new(1000.0);
    let mut store = SavedTravel::new("travel-saved.json", MemoryDisk::new(), Box::new(move || {
        let next = clock.get() + 1.0;
        clock.set(next);
        next
    }), None);
    let mut real_ids: Vec<String> = Vec::new();
    for line in include_str!("fixtures/travel_saved_answers.jsonl").lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).unwrap();
        let method = case.get("method").and_then(Value::as_str).unwrap();
        let got = match method {
            "GET" => get_saved(&mut store).unwrap(),
            "POST" => {
                let answer = post_saved(&mut store, case.get("body").unwrap()).unwrap();
                if let Some(id) = answer.body.get("saved").and_then(|s| s.get("id")).and_then(Value::as_str) {
                    real_ids.push(id.to_string());
                }
                answer
            }
            "DELETE" => {
                let placeholder = case.get("url").and_then(Value::as_str).unwrap().strip_prefix("/api/travel/saved/").unwrap();
                let id = placeholder.strip_prefix("id").and_then(|n| n.parse::<usize>().ok()).and_then(|n| real_ids.get(n - 1)).map(String::as_str).unwrap_or(placeholder);
                delete_saved(&mut store, id).unwrap()
            }
            other => panic!("{other}"),
        };
        let want = case.get("out").unwrap();
        assert_eq!(got.status, case.get("status").and_then(Value::as_f64).unwrap() as u16, "{line}");
        let mut want_ids: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        let mut got_ids: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        assert_eq!(normalize(&got.body, &mut got_ids).write(), normalize(want, &mut want_ids).write(), "{line}");
    }
}
