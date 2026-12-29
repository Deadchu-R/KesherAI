//! `research_adopt` gives what the TypeScript gives for every case of `fixtures/research_adopt.jsonl`
//! (written by `packages/core/src/research-adopt.identity.test.ts`).

use std::cell::RefCell;
use std::collections::HashSet;

use kesher_core::json::Value;
use kesher_core::research_adopt as r;

mod golden;

fn txt(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn opt(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(str::to_string)
}

fn list(v: &Value) -> Vec<Value> {
    match v {
        Value::Arr(a) => a.clone(),
        _ => Vec::new(),
    }
}

fn ids(v: &Value) -> Vec<i64> {
    list(v).iter().map(|x| x.as_f64().unwrap_or(0.0) as i64).collect()
}

fn item(v: &Value) -> r::BatchItem {
    r::BatchItem { id: v.get("id").and_then(Value::as_f64).unwrap_or(0.0) as i64, title: opt(v.get("title")).unwrap_or_default(), topic: opt(v.get("topic")).unwrap_or_default() }
}

fn items(v: &Value) -> Vec<r::BatchItem> {
    list(v).iter().map(item).collect()
}

fn num(n: i64) -> Value {
    Value::number(n as f64)
}

fn section(s: &r::BatchSection) -> Value {
    Value::Obj(vec![("id".into(), num(s.id)), ("title".into(), Value::text(s.title.clone())), ("text".into(), Value::text(s.text.clone()))])
}

fn sections(s: &[r::BatchSection]) -> Value {
    Value::Arr(s.iter().map(section).collect())
}

fn run(name: &str, a: &[Value]) -> Value {
    match name {
        "consts" => Value::Obj(vec![
            ("ADOPT_LIMIT".into(), num(r::ADOPT_LIMIT as i64)),
            ("BATCH_END".into(), Value::text(r::BATCH_END)),
            ("SECTION_HEAD".into(), Value::text(r::SECTION_HEAD)),
            ("MAX_BATCH".into(), num(r::MAX_BATCH as i64)),
            ("CHUNK_CHARS".into(), num(r::CHUNK_CHARS as i64)),
            ("SUBMIT_TOOL".into(), Value::text(r::SUBMIT_TOOL)),
            ("DEEP_BACKFILL_IDS".into(), Value::Arr(r::DEEP_BACKFILL_IDS.iter().map(|i| num(*i)).collect())),
        ]),
        "inboxRef" => Value::text(r::inbox_ref(&txt(&a[0]))),
        "inboxIdOf" => r::inbox_id_of(a[0].as_str()).map_or(Value::Null, Value::text),
        "needingPrompt" => {
            let tasks: Vec<r::AdoptTask> = list(&a[0])
                .iter()
                .map(|t| r::AdoptTask { id: txt(t.get("id").unwrap()), title: txt(t.get("title").unwrap()), kind: opt(t.get("kind")), executor: opt(t.get("executor")), status: txt(t.get("status").unwrap()) })
                .collect();
            let linked: HashSet<String> = list(&a[1]).iter().map(txt).collect();
            Value::Arr(r::needing_prompt(&tasks, &linked).iter().map(|t| Value::text(t.id.clone())).collect())
        }
        "submitEnding" => Value::text(r::submit_ending(&ids(&a[0]))),
        "isDeepTopic" => Value::Bool(r::is_deep_topic(&txt(&a[0]), a.get(1))),
        "topicPart" => Value::text(r::topic_part(&txt(&a[0]))),
        "buildDeepPrompt" => {
            let p = &a[0];
            let (title, topic, context, rule) = (txt(p.get("title").unwrap()), txt(p.get("topic").unwrap()), txt(p.get("context").unwrap()), txt(p.get("rule").unwrap()));
            let id = p.get("id").and_then(Value::as_f64).unwrap() as i64;
            Value::text(r::build_deep_prompt(&r::DeepPrompt { id, title: &title, topic: &topic, context: &context, rule: &rule }))
        }
        "buildDeepSubmitPrompt" => Value::text(r::build_deep_submit_prompt(a[0].as_f64().unwrap() as i64)),
        "buildBatchPrompt" => {
            let w = &a[1];
            let (prefix, context, rule) = (txt(w.get("prefix").unwrap()), txt(w.get("context").unwrap()), txt(w.get("rule").unwrap()));
            Value::text(r::build_batch_prompt(&items(&a[0]), &r::BatchWording { prefix: &prefix, context: &context, rule: &rule }))
        }
        "batchIds" => r::batch_ids(&txt(&a[0])).map_or(Value::Null, |v| Value::Arr(v.into_iter().map(num).collect())),
        "splitBatch" => r::split_batch(&txt(&a[0]), &items(&a[1])).map_or(Value::Null, |s| sections(&s)),
        "chunkLines" => {
            let lines: Vec<String> = list(&a[0]).iter().map(txt).collect();
            let refs: Vec<&str> = lines.iter().map(String::as_str).collect();
            let max = a[1].as_f64().unwrap() as usize;
            Value::Arr(
                r::chunk_lines(&refs, max)
                    .into_iter()
                    .map(|(from, text)| Value::Obj(vec![("from".into(), num(from as i64)), ("text".into(), Value::text(text))]))
                    .collect(),
            )
        }
        "splitBatchWithModel" => {
            let replies: Vec<String> = list(&a[2]).iter().map(txt).collect();
            let aborted = matches!(a[3], Value::Bool(true));
            let calls: RefCell<Vec<Value>> = RefCell::new(Vec::new());
            let n = RefCell::new(0);
            let mut ask = |system: &str, user: &str, strict: bool| {
                calls.borrow_mut().push(Value::Obj(vec![
                    ("system".into(), Value::text(system)),
                    ("user".into(), Value::text(user)),
                    ("strict".into(), Value::Bool(strict)),
                ]));
                let at = *n.borrow();
                *n.borrow_mut() += 1;
                let reply = replies.get(at).cloned().unwrap_or_default();
                if reply == "!" { Err(()) } else { Ok(reply) }
            };
            let found = r::split_batch_with_model(&mut ask, &txt(&a[0]), &items(&a[1]), &|| aborted);
            Value::Obj(vec![("sections".into(), sections(&found)), ("calls".into(), Value::Arr(calls.into_inner()))])
        }
        other => panic!("a case this test does not know: {other}"),
    }
}

#[test]
fn every_case_gives_what_the_typescript_gives() {
    let cases = golden::cases("research_adopt");
    assert!(!cases.is_empty());
    for (n, (_, case)) in cases.iter().enumerate() {
        let name = txt(case.get("fn").unwrap());
        let args = list(case.get("in").unwrap());
        let want = case.get("out").unwrap().write();
        assert_eq!(run(&name, &args).write(), want, "case {n}: {name}");
    }
}
