use kesher_core::design_queue::{Board, Proposal, Task};
use kesher_core::gemini_batch_2::Entry;
use kesher_core::gemini_batch_entries::{entries, ResearchItem};
use kesher_core::json::Value;
use kesher_core::research_queue::PromptItem;

fn array(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        None => &[],
        _ => panic!("expected fixture array"),
    }
}

fn string(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn text(value: &Value, key: &str) -> String {
    string(value, key).expect("fixture string")
}

fn entry_json(entry: Entry) -> Value {
    let mut fields = vec![
        ("item".into(), Value::Obj(vec![
            ("kind".into(), Value::text(entry.kind)),
            ("id".into(), Value::text(entry.id)),
            ("title".into(), Value::text(entry.title)),
            ("prompt".into(), Value::text(entry.prompt)),
        ])),
        ("category".into(), Value::text(entry.category)),
    ];
    if let Some(sent_at) = entry.sent_at {
        fields.push(("sentAt".into(), Value::text(sent_at)));
    }
    Value::Obj(fields)
}

fn restore_board_host(json: &str) -> String {
    let mut parts = json.split("https://~");
    let mut out = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        let (hex, rest) = part.split_once("~.github.io/").expect("encoded board host");
        out.push_str("https://");
        for pair in hex.as_bytes().chunks(2) {
            let byte = u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap();
            out.push(char::from(byte));
        }
        out.push_str(".github.io/");
        out.push_str(rest);
    }
    out
}

#[test]
fn gemini_batch_entries_match_typescript() {
    for line in include_str!("fixtures/gemini_batch_entries.jsonl").lines() {
        let case = Value::parse(line).expect("valid fixture line");
        let source = case.get("source").expect("fixture sources");
        let tasks: Vec<_> = array(source.get("tasks")).iter().map(|task| Task {
            id: text(task, "id"),
            title: text(task, "title"),
            goal: string(task, "goal"),
            kind: string(task, "kind"),
            status: text(task, "status"),
            category: string(task, "category"),
            category_manual: task.get("categoryManual") == Some(&Value::Bool(true)),
            source: string(task, "source"),
        }).collect();
        let proposals: Vec<_> = array(source.get("proposals")).iter().map(|proposal| Proposal {
            id: text(proposal, "id"),
            title: text(proposal, "title"),
            screen: text(proposal, "screen"),
            kind: text(proposal, "kind"),
            state: text(proposal, "state"),
            note: string(proposal, "note"),
            notes: string(proposal, "notes"),
            task_id: string(proposal, "taskId"),
        }).collect();
        let boards: Option<Vec<_>> = source.get("boards").map(|boards| array(Some(boards)).iter().map(|board| Board {
            title: text(board, "title"),
            title_en: string(board, "titleEn"),
            route: string(board, "route"),
            images: array(board.get("images")).to_vec(),
        }).collect());
        let research: Vec<_> = array(case.get("research")).iter().map(|item| ResearchItem {
            prompt: PromptItem {
                id: item.get("id").expect("fixture research id").write(),
                title: text(item, "title"),
                prompt: text(item, "prompt"),
            },
            deep: match item.get("deep") {
                Some(Value::Bool(deep)) => Some(*deep),
                _ => None,
            },
            category: text(item, "category"),
            sent_at: item.get("sentAt").and_then(Value::as_f64),
        }).collect();
        let result = match entries(&tasks, &proposals, boards.as_deref(), &research, array(case.get("codes"))) {
            Ok(items) => Value::Arr(items.into_iter().map(entry_json).collect()),
            Err(error) => Value::Obj(vec![("error".into(), Value::text(error))]),
        };
        let expected = restore_board_host(&case.get("result").expect("fixture result").write());
        assert_eq!(result.write(), expected, "{}", text(&case, "name"));
    }
}
