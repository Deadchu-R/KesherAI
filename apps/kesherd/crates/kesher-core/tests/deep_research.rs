use kesher_base::json::Value;
use kesher_core::deep_research::*;

fn text<'a>(case: &'a Value, key: &str) -> &'a str {
    case.get(key).and_then(Value::as_str).expect("a text")
}

fn strings(case: &Value, key: &str) -> Vec<String> {
    let Some(Value::Arr(items)) = case.get(key) else { panic!("a list") };
    items.iter().filter_map(|i| i.as_str().map(str::to_owned)).collect()
}

fn texts(items: Vec<String>) -> Value {
    Value::Arr(items.into_iter().map(Value::text).collect())
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

fn num(n: impl ToString) -> Value {
    Value::Num(n.to_string())
}

fn sources(case: &Value) -> Vec<Source> {
    let Some(Value::Arr(items)) = case.get("sources") else { return Vec::new() };
    items.iter().enumerate().map(|(i, s)| Source { n: i + 1, url: text(s, "url").into(), title: text(s, "title").into() }).collect()
}

fn messages(all: [(&str, String); 2]) -> Value {
    Value::Arr(all.into_iter().map(|(role, content)| obj(vec![("role", Value::text(role)), ("content", Value::text(content))])).collect())
}

fn result(case: &Value) -> Value {
    match text(case, "kind") {
        "words" => Value::Arr(vec![num(RESEARCH_PARTS), num(RESEARCH_MINUTES), Value::text(REPORT_INCOMPLETE), Value::text(NO_SEARCH_NOTE)]),
        "task" => Value::text(research_task(text(case, "question"), text(case, "sub"))),
        "sources" => {
            let both = [text(case, "text").to_owned(), text(case, "text").to_owned()];
            Value::Arr(collect_sources(&both).into_iter().map(|s| obj(vec![("n", num(s.n)), ("url", Value::text(s.url)), ("title", Value::text(s.title))])).collect())
        }
        "body" => {
            let (body, list) = (text(case, "body"), sources(case));
            Value::Arr(vec![
                Value::Bool(is_hebrew(body)),
                Value::text(assemble_report(body, &list, false)),
                Value::text(assemble_report(body, &list, true)),
                Value::text(assemble_report(body, &[], false)),
                Value::text(report_title(body, "the *question*")),
                Value::Bool(ends_cut(body)),
                texts(empty_sections(body)),
            ])
        }
        "question" => {
            let question = text(case, "question");
            let want = report_wants(question);
            let findings = [("s1".to_owned(), "f".repeat(8100)), ("s2".to_owned(), "t".to_owned())];
            let mut wanted = Vec::new();
            wanted.extend(want.words.map(|w| ("words", num(w))));
            wanted.extend(want.tasks.then_some(("tasks", Value::Bool(true))));
            let words = want.words.unwrap_or(1200);
            Value::Arr(vec![
                obj(wanted),
                messages(writer_messages(question, &findings, &sources(case), want)),
                messages(writer_messages(question, &[], &[], ReportWants::default())),
                num(writer_budget(words, false)),
                num(writer_budget(words, true)),
            ])
        }
        "reasons" => {
            let failures = strings(case, "failures");
            Value::Arr(vec![texts(failures.iter().map(|f| clean_reason(f)).collect()), Value::text(no_search_note(&failures))])
        }
        kind => panic!("unexpected case: {kind}"),
    }
}

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/deep_research.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        assert_eq!(result(&case).write(), case.get("result").expect("a result").write(), "{:.300}", line);
    }
}
