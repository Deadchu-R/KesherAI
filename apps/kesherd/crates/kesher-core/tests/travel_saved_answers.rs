//! R341: the answers of `GET`, `POST` and `DELETE /api/travel/saved`, replayed from the cases the
//! TypeScript routes gave (travel-saved-answers.identity.test.ts). The stores are the group's own, on a fake
//! disk and a real watches file in a temp folder; the clock ticks by one per call, so the newest-first order
//! matches, and the ids and `savedAt` are named by order as the cases are read.

use std::sync::atomic::{AtomicU64, Ordering};

use kesher_base::json::Value;
use kesher_core::travel_saved::{MemoryDisk, SavedDisk, SavedTravel};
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
    assert!(cases.len() >= 20, "the fixture has the cases");
    let seed = &cases[0];
    let seeded = |key: &str| seed.get(key).and_then(Value::as_str).unwrap();

    let folder = std::env::temp_dir().join(format!("kesher-saved-answers-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("w.json"), seeded("watches")).unwrap();
    let disk = MemoryDisk::new();
    disk.write("travel-saved.json", seeded("saved")).unwrap();
    let mut watches = TravelWatches::with_ids(folder.join("w.json"), {
        let mut n = 0;
        move || {
            n += 1;
            format!("w-made{n}")
        }
    });
    let tick = AtomicU64::new(0);
    let mut saved = SavedTravel::new(
        "travel-saved.json",
        disk,
        Box::new(move || NOW + tick.fetch_add(1, Ordering::SeqCst) as f64),
        None,
    );

    let mut ids: Vec<String> = Vec::new();
    for case in &cases[1..] {
        if case.get("name").and_then(Value::as_str) == Some("watches-left") {
            let left: Vec<Value> = watches.all().unwrap().iter().map(|w| w.get("id").cloned().unwrap()).collect();
            assert_eq!(Value::Arr(left).write(), case.get("ids").unwrap().write(), "the tracking goes with its option");
            continue;
        }
        let (status, body) = match case.get("name").and_then(Value::as_str) {
            Some(name) if name.starts_with("get-") => {
                let a = get_saved(&mut saved, &mut watches, 6.0).unwrap();
                (a.status, a.body)
            }
            Some(name) if name.starts_with("post-") => {
                let a = post_saved(&mut saved, case.get("input").unwrap()).unwrap();
                (a.status, a.body)
            }
            Some(name) if name.starts_with("delete-") => {
                // A made id is recorded by its name ("id1"); the store's own is looked up by that order.
                let named = case.get("id").and_then(Value::as_str).unwrap_or_default();
                let real = named.strip_prefix("id").and_then(|n| n.parse::<usize>().ok()).and_then(|n| ids.get(n - 1)).cloned();
                let a = delete_saved(&mut saved, &mut watches, real.as_deref().unwrap_or(named)).unwrap();
                (a.status, a.body)
            }
            _ => panic!("unknown case {}", case.get("name").and_then(Value::as_str).unwrap_or_default()),
        };
        // The ids the stores made are named by order, as the TypeScript test does.
        let mut collect = |v: &Value| {
            if let Some(Value::Obj(members)) = v.get("saved") {
                if let Some(id) = members.iter().find(|(k, _)| k == "id").and_then(|(_, v)| v.as_str()) {
                    if !id.starts_with("s-") && !ids.contains(&id.to_string()) {
                        ids.push(id.to_string());
                    }
                }
            }
            if let Some(Value::Arr(items)) = v.get("saved") {
                for item in items {
                    if let Value::Obj(members) = item {
                        if let Some(id) = members.iter().find(|(k, _)| k == "id").and_then(|(_, v)| v.as_str()) {
                            if !id.starts_with("s-") && !ids.contains(&id.to_string()) {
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

#[test]
fn a_huge_price_in_a_damaged_watches_file_does_not_panic() {
    let folder = std::env::temp_dir().join(format!("kesher-saved-answers-huge-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("w.json"), r#"[{"id":"w1","savedId":"s1","kind":"stay","query":{},"history":[{"at":1,"ils":-1e300}]}]"#).unwrap();
    let disk = MemoryDisk::new();
    disk.write("travel-saved.json", r#"{"saved":[{"id":"s1","savedAt":1,"card":{}}]}"#).unwrap();
    let mut saved = SavedTravel::new("travel-saved.json", disk, Box::new(|| NOW), None);
    let mut watches = TravelWatches::with_ids(folder.join("w.json"), || "w2".to_string());
    assert_eq!(get_saved(&mut saved, &mut watches, 6.0).unwrap().status, 200);
    std::fs::remove_dir_all(&folder).unwrap();
}
