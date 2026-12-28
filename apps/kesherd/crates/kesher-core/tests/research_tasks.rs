//! UA5.3: research task lists and the research tab's logic answer as the TypeScript does
//! (tools/identity/fixtures/research-tasks.ts writes the fixture; made-up data only). Objects are compared whatever
//! order their members are in.

mod golden;
mod same;

use std::collections::HashSet;

use kesher_core::json::Value;
use kesher_core::research_tasks as r;
use same::{flag, list, num, object, s, sorted, strings, text};

fn task(t: &r::ResearchTask) -> Value {
    object(vec![("key", s(&t.key)), ("title", s(&t.title)), ("body", s(&t.body)), ("size", s(&t.size)), ("who", s(t.who.name())), ("status", s(&t.status)), ("source", s(&t.source))])
}

fn line(t: &r::ReportTask) -> Value {
    object(vec![("size", s(&t.size)), ("title", s(&t.title)), ("check", s(&t.check))])
}

fn read_line(v: &Value) -> r::ReportTask {
    r::ReportTask { size: text(v, "size").into(), title: text(v, "title").into(), check: text(v, "check").into() }
}

fn optional(v: Option<&str>) -> Value {
    v.map_or(Value::Null, s)
}

fn key(t: Option<&r::ResearchTask>) -> Value {
    optional(t.map(|t| t.key.as_str()))
}

fn opt(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}

fn chat(v: &Value) -> r::ChatRecord {
    r::ChatRecord {
        id: text(v, "id").into(),
        title: text(v, "title").into(),
        req_id: v.get("reqId").and_then(Value::as_f64).map(|n| n as u64),
        at: num(v, "at"),
        scheduled: flag(v, "scheduled"),
        file: opt(v, "file"),
        mark: opt(v, "mark"),
    }
}

fn number(n: usize) -> Value {
    Value::number(n as f64)
}

fn answer(name: &str, i: &Value) -> Value {
    match name {
        "parse" => {
            let tasks = r::parse_research_tasks(text(i, "md"), text(i, "source"));
            object(vec![
                ("tasks", Value::Arr(tasks.iter().map(task).collect())),
                ("goals", Value::Arr(tasks.iter().take(3).map(|t| s(&r::goal_for(t))).collect())),
                ("local", key(r::next_for_executor(&tasks, r::Who::Local))),
                ("agy", key(r::next_for_executor(&tasks, r::Who::Antigravity))),
            ])
        }
        "titles" => {
            let (a, b) = (text(i, "a"), text(i, "b"));
            object(vec![
                ("key", s(&r::title_key(a))),
                ("norm", s(&r::norm_title(a))),
                ("same", Value::Bool(r::same_task(a, b))),
                ("junk", Value::Bool(r::is_junk_title(a))),
                ("owner", Value::Bool(r::for_owner(a))),
                ("title", s(&r::task_title(a, 110))),
                ("short", s(&r::task_title(a, 20))),
                ("library", Value::Bool(r::is_library_id(a))),
            ])
        }
        "promptId" => r::prompt_id_of(i.as_str().expect("a title")).map_or(Value::Null, |n| number(n as usize)),
        "line" => r::parse_task_line(i.as_str().expect("a line")).as_ref().map_or(Value::Null, line),
        "report" => {
            let (id, body) = (text(i, "id"), text(i, "text"));
            let parts = r::report_parts(body);
            let e = r::library_entry(id, body);
            object(vec![
                ("parts", object(vec![("header", s(&parts.header)), ("prompt", s(&parts.prompt)), ("report", s(&parts.report))])),
                ("summary", s(&r::report_summary(&parts.report, 280))),
                ("short", s(&r::report_summary(&parts.report, 60))),
                ("tasks", Value::Arr(r::report_tasks(&parts.report).iter().map(line).collect())),
                ("entry", object(vec![("id", s(&e.id)), ("title", s(&e.title)), ("date", s(&e.date)), ("source", s(e.source)), ("tasks", number(e.tasks)), ("summary", s(&e.summary))])),
            ])
        }
        "inbox" => {
            let tasks: Vec<r::ReportTask> = list(i, "tasks").iter().map(read_line).collect();
            let items: Vec<r::Inbox> = list(i, "items")
                .iter()
                .map(|v| r::Inbox { id: text(v, "id").into(), title: text(v, "title").into(), status: text(v, "status").into(), summary: opt(v, "summary"), source: opt(v, "source"), kind: opt(v, "kind") })
                .collect();
            let states = r::tasks_in_inbox(&tasks, &items, "r1").into_iter().map(|t| {
                let mut m = vec![("state", s(t.state))];
                m.extend(t.status.map(|x| ("status", s(&x))));
                m.extend(t.inbox_id.map(|x| ("inboxId", s(&x))));
                object(m)
            });
            let existing: Vec<String> = items.iter().map(|x| x.title.clone()).collect();
            let (queue, owner) = r::research_queue_plan(&tasks, &existing, "R", "r1", num(i, "max") as usize);
            let queue = queue.iter().map(|q| object(vec![("title", s(&q.title)), ("goal", s(&q.goal)), ("check", s(&q.check)), ("size", s(&q.size)), ("kind", s(q.kind)), ("executor", s(q.executor))]));
            let linked = r::linked_tasks(&strings(i, "links"), &items).into_iter().map(|(id, title, status)| object(vec![("id", s(&id)), ("title", s(&title)), ("status", s(&status))]));
            object(vec![
                ("states", Value::Arr(states.collect())),
                ("plan", object(vec![("queue", Value::Arr(queue.collect())), ("needsRoee", Value::Arr(owner.iter().map(line).collect()))])),
                ("linked", Value::Arr(linked.collect())),
            ])
        }
        "chats" => {
            let chats: Vec<r::ChatRecord> = list(i, "chats").iter().map(chat).collect();
            let done: HashSet<u64> = list(i, "done").iter().filter_map(Value::as_f64).map(|n| n as u64).collect();
            let req = i.get("req").expect("req");
            let prompts: Vec<(u64, &str)> = list(i, "list").iter().map(|p| (num(p, "id") as u64, text(p, "status"))).collect();
            let hints = r::delete_hints(&chats, &done, num(i, "now"), num(i, "days")).into_iter().map(|(id, reason)| object(vec![("id", s(&id)), ("reason", s(reason))]));
            object(vec![
                ("status", s(r::prompt_status(num(req, "id") as u64, text(req, "status") == "done", &chats))),
                ("next", r::next_prompt(&prompts).map_or(Value::Null, |n| number(n as usize))),
                ("hints", Value::Arr(hints.collect())),
                ("schedule", s(&r::with_schedule("p\nq", text(i, "time")))),
            ])
        }
        other => panic!("unknown: {other}"),
    }
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("research-tasks");
    assert!(cases.len() > 1000, "{}", cases.len());
    for (line, case) in &cases {
        let (name, i, out) = (text(case, "fn"), case.get("i").expect("in"), case.get("o").expect("out"));
        let made = answer(name, i);
        assert_eq!(sorted(&made).write(), sorted(out).write(), "{line}");
    }
}
