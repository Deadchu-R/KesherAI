//! `GeminiBatches.entries` (R336): the TypeScript writes the fixture (packages/core/src/gemini-batch-entries.identity.test.ts);
//! the Rust port replays every case, key order included. Made-up data only.

use kesher_core::design_queue::{self, Board, Proposal, Task};
use kesher_core::gemini_batch_entries::{collect_entries, ResearchItem, ResearchSource, Source};
use kesher_core::json::Value;

fn text(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_owned()
}

fn opt(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_owned)
}

fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    match v.get(k) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn task(v: &Value) -> Task {
    Task {
        id: text(v, "id"),
        title: text(v, "title"),
        goal: opt(v, "goal"),
        kind: opt(v, "kind"),
        status: text(v, "status"),
        category: opt(v, "category"),
        category_manual: v.get("categoryManual") == Some(&Value::Bool(true)),
        source: opt(v, "source"),
    }
}

fn proposal(v: &Value) -> Proposal {
    Proposal {
        id: text(v, "id"),
        title: text(v, "title"),
        screen: text(v, "screen"),
        kind: text(v, "kind"),
        state: text(v, "state"),
        note: opt(v, "note"),
        notes: opt(v, "notes"),
        task_id: opt(v, "taskId"),
    }
}

fn board(v: &Value) -> Board {
    Board {
        title: text(v, "title"),
        title_en: opt(v, "titleEn"),
        route: opt(v, "route"),
        images: list(v, "images").to_vec(),
    }
}

fn code_item(v: &Value) -> design_queue::Item {
    design_queue::Item { id: text(v, "id"), title: text(v, "title"), prompt: text(v, "prompt") }
}

fn research(v: &Value) -> Option<ResearchSource> {
    let research = v.get("research")?;
    let items = list(research, "items")
        .iter()
        .filter_map(|r| {
            let id = r.get("id")?.as_f64()? as i64;
            let deep = match r.get("deep") {
                Some(Value::Bool(b)) => *b,
                _ => return None,
            };
            Some(ResearchItem {
                id,
                title: text(r, "title"),
                category: text(r, "category"),
                deep,
                prompt: text(r, "prompt"),
                sent_at: r.get("sentAt").and_then(Value::as_f64),
            })
        })
        .collect();
    Some(ResearchSource { items, context: text(research, "context"), rule: text(research, "rule") })
}

#[test]
fn gemini_batch_entries_matches_typescript() {
    for line in include_str!("fixtures/gemini_batch_entries.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        let tasks: Vec<Task> = list(&case, "tasks").iter().map(task).collect();
        let proposals: Vec<Proposal> = list(&case, "proposals").iter().map(proposal).collect();
        let boards: Vec<Board> = list(&case, "boards").iter().map(board).collect();
        let codes: Vec<design_queue::Item> = list(&case, "codes").iter().map(code_item).collect();
        let research = research(&case);
        let entries = collect_entries(
            &Source { tasks: &tasks, proposals: &proposals, boards: if boards.is_empty() { None } else { Some(&boards) } },
            research.as_ref(),
            &codes,
        );
        let actual = Value::Arr(
            entries
                .iter()
                .map(|e| {
                    let mut members = vec![
                        ("kind".to_owned(), Value::text(e.kind.clone())),
                        ("id".to_owned(), Value::text(e.id.clone())),
                        ("title".to_owned(), Value::text(e.title.clone())),
                        ("prompt".to_owned(), Value::text(e.prompt.clone())),
                        ("category".to_owned(), Value::text(e.category.clone())),
                    ];
                    if let Some(sent_at) = &e.sent_at {
                        members.push(("sentAt".to_owned(), Value::text(sent_at.clone())));
                    }
                    Value::Obj(members)
                })
                .collect(),
        );
        assert_eq!(actual.write(), case.get("result").expect("result").write(), "case {}", text(&case, "name"));
    }
}
