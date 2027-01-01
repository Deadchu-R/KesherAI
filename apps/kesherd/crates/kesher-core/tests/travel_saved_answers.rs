//! R341: the answers of `GET`, `POST` and `DELETE /api/travel/saved`, replayed from the cases the
//! TypeScript routes gave (travel-saved-answers.identity.test.ts). The stores are the group's own, on a fake
//! disk and a real watches file in a temp folder; the clock is fixed, so the ids are the only randomness, and
//! they are named by order as the cases are read.

use kesher_base::json::Value;
use kesher_core::travel_saved::{MemoryDisk, SavedTravel};
use kesher_core::travel_saved_answers::{delete_saved, get_saved, post_saved};
use kesher_core::travel_watches::TravelWatches;

const NOW: f64 = 1_795_867_200_000.0;

fn now() -> f64 {
    NOW
}

#[test]
fn saved_answers_match_typescript() {
    let cases: Vec<Value> = include_str!("fixtures/travel_saved_answers.jsonl").lines().filter(|l| !l.is_empty()).map(|l| Value::parse(l).unwrap()).collect();
    assert!(cases.len() >= 10, "the fixture has the cases");

    let folder = std::env::temp_dir().join(format!("kesher-saved-answers-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let mut watches = TravelWatches::with_ids(folder.join("w.json"), {
        let mut n = 0;
        move || {
            n += 1;
            format!("id{n}")
        }
    });
    let mut saved = SavedTravel::new("travel-saved.json", MemoryDisk::new(), Box::new(now), None);

    let mut ids: Vec<String> = Vec::new();
    let mut name = String::new();
    let _ = &mut name;
    for case in &cases {
        let (status, body) = match case.get("name").and_then(Value::as_str) {
            Some("get-empty") | Some("get-with-saved") | Some("get-after-delete") => {
                let a = get_saved(&mut saved, &mut watches, 6.0).unwrap();
                (a.status, a.body)
            }
            Some("post-bad-kind") | Some("post-bad-card") | Some("post-flight") | Some("post-flight-again") | Some("post-stay") | Some("post-tour") => {
                let a = post_saved(&mut saved, case.get("body").unwrap()).unwrap();
                (a.status, a.body)
            }
            Some("delete-missing") | Some("delete-one") => {
                let a = delete_saved(&mut saved, &mut watches, case.get("id").and_then(Value::as_str).unwrap_or_default()).unwrap();
                (a.status, a.body)
            }
            _ => panic!("unknown case {}", case.get("name").and_then(Value::as_str).unwrap_or_default()),
        };
        let mut got = Value::Obj(vec![("name".into(), Value::text(case.get("name").and_then(Value::as_str).unwrap_or_default().to_string())), ("status".into(), Value::number(f64::from(status))), ("body".into(), body)]);
        // The ids the stores made are named by order, as the TypeScript test does.
        let text = got.write();
        for (i, id) in ids.iter().enumerate() {
            if text.contains(&format!("\"{id}\"")) {
                got = Value::parse(&text.replace(&format!("\"{id}\""), &format!("\"id{}\"", i + 1))).unwrap();
            }
        }
        assert_eq!(got.write(), case.write(), "case {}", case.get("name").and_then(Value::as_str).unwrap_or_default());
        if let Some(Value::Obj(members)) = got.get("body") {
            if let Some(Value::Obj(item)) = members.iter().find(|(k, _)| k == "saved").map(|(_, v)| v) {
                if let Some(id) = item.iter().find(|(k, _)| k == "id").and_then(|(_, v)| v.as_str()) {
                    if !ids.contains(&id.to_string()) {
                        ids.push(id.to_string());
                    }
                }
            }
        }
        name = case.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
    }
}
