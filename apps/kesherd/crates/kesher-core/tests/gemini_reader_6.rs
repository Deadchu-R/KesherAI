use kesher_base::json::Value;
use kesher_core::gemini_reader::READER_DEFAULTS;
use kesher_core::gemini_reader_5::PlanItem;
use kesher_core::gemini_reader_6::*;

fn text<'a>(case: &'a Value, key: &str) -> &'a str {
    case.get(key).and_then(Value::as_str).expect("a text")
}

fn items<'a>(case: &'a Value, key: &str) -> &'a [Value] {
    let Some(Value::Arr(items)) = case.get(key) else { panic!("a list at {key}") };
    items
}

fn flag(case: &Value, key: &str) -> bool {
    matches!(case.get(key), Some(Value::Bool(true)))
}

fn owned(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

fn texts(all: &[&str]) -> Value {
    Value::Arr(all.iter().map(|&t| Value::text(t)).collect())
}

fn result(case: &Value) -> Value {
    match text(case, "kind") {
        "texts" => texts(&[WORK_LIST_HEADING, DEFAULT_OUTPUT_RULE]),
        "workList" => {
            let lines: Vec<String> = items(case, "lines").iter().filter_map(|l| l.as_str().map(str::to_owned)).collect();
            Value::text(add_to_work_list(text(case, "list"), &lines))
        }
        "taskLine" => Value::text(task_line("S", "T", "ui", "2026-01-02", "f.md", case.get("id").and_then(Value::as_str))),
        "files" => {
            let via = case.get("via").and_then(Value::as_str).map(|v| if v == "connector" { SaveVia::Connector } else { SaveVia::ReaderAgent });
            let links = ["https://a.example".to_owned(), "https://b.example".to_owned()];
            texts(&[
                &research_file_text("T", "2026-01-02", "\n body \n", via),
                &log_entry("T", "2026-01-02", "f.md", &[], 0, None, via),
                &log_entry("T", "2026-01-02", "f.md", &links, 2, Some(Asked { id: 4, reference: Some("t1") }), via),
                &log_entry("T", "d", "f", &[], 1, Some(Asked { id: 5, reference: Some("") }), via),
            ])
        }
        "submission" => {
            let raw = case.get("sub").expect("a submission");
            let sub = Submission {
                report_markdown: text(raw, "report_markdown").into(),
                sources: items(raw, "sources").iter().map(|s| (text(s, "title").into(), text(s, "url").into())).collect(),
                tasks: items(raw, "tasks").iter().map(|t| (text(t, "size").into(), text(t, "task").into(), owned(t, "done_check"))).collect(),
                language_and_weight: owned(raw, "language_and_weight"),
            };
            let tasks = submission_tasks(&sub).into_iter().map(|(title, size, category)| obj(vec![("title", Value::text(title)), ("size", Value::text(size)), ("category", Value::text(category))])).collect();
            Value::Arr(vec![Value::text(submission_text(&sub)), Value::Arr(tasks)])
        }
        "plan" => {
            let list: Vec<PlanItem> = items(case, "items").iter().map(|i| PlanItem { title: text(i, "title").into(), size: "M", category: text(i, "category").into(), why: text(i, "why").into() }).collect();
            Value::text(plan_file_text("2026-01-02", "T", text(case, "model") == "cpu", &list))
        }
        "pick" => pick_ask(|| flag(case, "cpu").then_some(()), || flag(case, "gpu").then_some(())).map_or(Value::Null, |(_, m)| Value::text(m)),
        "settings" => {
            let mut base = Settings::from(READER_DEFAULTS);
            if flag(case, "keep") {
                base = Settings { interval_hours: 7.0, target_dir: "/kept".into(), mega_chat_ids: vec!["k".into()], mega_tail: 12.0, ..base };
            }
            let s = clean_settings(case.get("raw").expect("a value"), &base);
            obj(vec![
                ("on", Value::Bool(s.on)),
                ("intervalHours", Value::number(s.interval_hours)),
                ("prefix", Value::text(s.prefix)),
                ("planOn", Value::Bool(s.plan_on)),
                ("planPrefix", Value::text(s.plan_prefix)),
                ("notifyOn", Value::Bool(s.notify_on)),
                ("megaChatIds", Value::Arr(s.mega_chat_ids.into_iter().map(Value::text).collect())),
                ("megaTail", Value::number(s.mega_tail)),
                ("targetDir", Value::text(s.target_dir)),
            ])
        }
        kind => panic!("unexpected case: {kind}"),
    }
}

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/gemini_reader_6.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        // The folder rule follows the system's own paths; the fixture was written on a POSIX system.
        if cfg!(windows) && text(&case, "kind") == "settings" {
            continue;
        }
        assert_eq!(result(&case).write(), case.get("result").expect("a result").write(), "{:.300}", line);
    }
}
