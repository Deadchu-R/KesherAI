//! R341: the answers of `GET`, `POST` and `DELETE /api/travel/saved`, replayed from the cases the
//! TypeScript routes gave (travel-saved-answers.identity.test.ts). The stores are the group's own, on a fake
//! disk and a real watches file in a temp folder; the clock ticks by one per call, so the newest-first order
//! matches, and the ids and `savedAt` are named by order as the cases are read.

use std::sync::atomic::{AtomicU64, Ordering};

use kesher_base::json::Value;
use kesher_core::travel_saved::{MemoryDisk, SavedTravel};
use kesher_core::travel_saved_answers::{delete_saved, get_saved, post_saved};
use kesher_core::travel_watches::TravelWatches;

const NOW: f64 = 1_795_867_200_000.0;

/// Replaces every `"savedAt":<number>` in `text` with the fixed `NOW`.
fn fix_saved_at(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("\"savedAt\":") {
        out.push_str(&rest[..at + "\"savedAt\":".len()]);
        rest = &rest[at + "\"savedAt\":".len()..];
        let digits: usize = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
        out.push_str(&format!("{NOW:.0}"));
        rest = &rest[digits..];
    }
    out.push_str(rest);
    out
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
    let tick = AtomicU64::new(0);
    let mut saved = SavedTravel::new(
        "travel-saved.json",
        MemoryDisk::new(),
        Box::new(move || NOW + tick.fetch_add(1, Ordering::SeqCst) as f64),
        None,
    );

    let mut ids: Vec<String> = Vec::new();
    for case in &cases {
        let (status, body) = match case.get("name").and_then(Value::as_str) {
            Some("get-empty") | Some("get-with-saved") | Some("get-after-delete") => {
                let a = get_saved(&mut saved, &mut watches, 6.0).unwrap();
                (a.status, a.body)
            }
            Some("post-bad-kind") | Some("post-bad-card") | Some("post-flight") | Some("post-flight-again") | Some("post-stay") | Some("post-tour") => {
                let a = post_saved(&mut saved, case.get("input").unwrap()).unwrap();
                (a.status, a.body)
            }
            Some("delete-missing") | Some("delete-one") => {
                let a = delete_saved(&mut saved, &mut watches, case.get("id").and_then(Value::as_str).unwrap_or_default()).unwrap();
                (a.status, a.body)
            }
            _ => panic!("unknown case {}", case.get("name").and_then(Value::as_str).unwrap_or_default()),
        };
        // The ids the stores made are named by order, as the TypeScript test does.
        let mut collect = |v: &Value| {
            if let Some(Value::Obj(members)) = v.get("saved") {
                if let Some(id) = members.iter().find(|(k, _)| k == "id").and_then(|(_, v)| v.as_str()) {
                    if !ids.contains(&id.to_string()) {
                        ids.push(id.to_string());
                    }
                }
            }
            if let Some(Value::Arr(items)) = v.get("saved") {
                for item in items {
                    if let Value::Obj(members) = item {
                        if let Some(id) = members.iter().find(|(k, _)| k == "id").and_then(|(_, v)| v.as_str()) {
                            if !ids.contains(&id.to_string()) {
                                ids.push(id.to_string());
                            }
                        }
                    }
                }
            }
        };
        collect(&body);
        let mut got = Value::Obj(vec![("name".into(), Value::text(case.get("name").and_then(Value::as_str).unwrap_or_default().to_string())), ("status".into(), Value::number(f64::from(status))), ("body".into(), body)]);
        if let Some(input) = case.get("input") {
            if let Value::Obj(members) = &mut got {
                members.push(("input".into(), input.clone()));
            }
        }
        if let Some(id) = case.get("id") {
            if let Value::Obj(members) = &mut got {
                members.push(("id".into(), id.clone()));
            }
        }
        let mut text = got.write();
        for (i, id) in ids.iter().enumerate() {
            if text.contains(&format!("\"{id}\"")) {
                text = text.replace(&format!("\"{id}\""), &format!("\"id{}\"", i + 1));
            }
        }
        text = fix_saved_at(&text);
        let got = Value::parse(&text).unwrap();
        assert_eq!(got.write(), case.write(), "case {}", case.get("name").and_then(Value::as_str).unwrap_or_default());
    }
}
