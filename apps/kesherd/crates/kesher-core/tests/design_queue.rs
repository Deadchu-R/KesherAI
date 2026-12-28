//! SD5.3: the design queue and the designs' summary list answer as the TypeScript does
//! (tools/identity/fixtures/design-queue.ts writes the fixture; made-up data only). Objects are compared whatever order
//! their members are in.

mod golden;
mod same;

use kesher_core::design_queue as d;
use kesher_core::json::Value;
use same::{flag, list, num, object, s, sorted, strings, text};

fn opt(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}

fn task(v: &Value) -> d::Task {
    d::Task {
        id: text(v, "id").into(),
        title: text(v, "title").into(),
        goal: opt(v, "goal"),
        kind: opt(v, "kind"),
        status: text(v, "status").into(),
        category: opt(v, "category"),
        category_manual: flag(v, "categoryManual"),
        source: opt(v, "source"),
    }
}

fn proposal(v: &Value) -> d::Proposal {
    d::Proposal {
        id: text(v, "id").into(),
        title: text(v, "title").into(),
        screen: text(v, "screen").into(),
        kind: text(v, "kind").into(),
        state: text(v, "state").into(),
        note: opt(v, "note"),
        notes: opt(v, "notes"),
        task_id: opt(v, "taskId"),
    }
}

fn board(v: &Value) -> d::Board {
    d::Board { title: text(v, "title").into(), title_en: opt(v, "titleEn"), route: opt(v, "route"), images: list(v, "images").to_vec() }
}

fn made_board(b: &d::Board) -> Value {
    let mut m = vec![("title", s(&b.title)), ("images", Value::Arr(b.images.clone()))];
    m.extend(b.title_en.as_deref().map(|t| ("titleEn", s(t))));
    m.extend(b.route.as_deref().map(|t| ("route", s(t))));
    object(m)
}

fn made_boards(b: Option<&[d::Board]>) -> Value {
    b.map_or(Value::Null, |b| Value::Arr(b.iter().map(made_board).collect()))
}

/// The submission as the check returns it: `task_id` becomes `taskId`, and the title is trimmed.
fn checked(arguments: Value) -> Value {
    let Value::Obj(m) = arguments else { panic!("arguments") };
    let as_checked = |(k, v): (String, Value)| match (k.as_str(), v) {
        ("task_id", v) => ("taskId".to_string(), v),
        ("title", Value::Str(t)) => (k, Value::Str(t.trim().to_string())),
        (_, v) => (k, v),
    };
    Value::Obj(m.into_iter().map(as_checked).collect())
}

fn answer(name: &str, i: &Value, rules: &str) -> Value {
    match name {
        "queue" => {
            let tasks: Vec<d::Task> = list(i, "tasks").iter().map(task).collect();
            let proposals: Vec<d::Proposal> = list(i, "proposals").iter().map(proposal).collect();
            let boards: Option<Vec<d::Board>> = i.get("boards").map(|_| list(i, "boards").iter().map(board).collect());
            let done = strings(i, "done");
            let (items, ending) = d::build_design_queue(&d::Input {
                tasks: &tasks,
                proposals: &proposals,
                boards: boards.as_deref(),
                leaks: &|t| t.contains("private"),
                done: &done,
                limit: i.get("limit").and_then(Value::as_f64).map_or(d::OUTBOX_ITEMS, |n| n as usize),
                rules: &|| rules.to_string(),
            });
            let items = items.iter().map(|x| object(vec![("id", s(&x.id)), ("title", s(&x.title)), ("prompt", s(&x.prompt))]));
            object(vec![("designs", Value::Arr(items.collect())), ("ending", s(&ending))])
        }
        "image" => {
            let boards: Vec<d::Board> = list(i, "boards").iter().map(board).collect();
            d::board_image_for(&boards, text(i, "screen"), text(i, "viewport")).map_or(Value::Null, |u| s(&u))
        }
        "chat" => d::chat_design_arguments(text(i, "id"), text(i, "title"), text(i, "notes"), &strings(i, "pages")).map_or(Value::Null, checked),
        "boards" => made_boards(d::boards_of(i).as_deref()),
        "light" => {
            let p = i.get("p").expect("a proposal");
            let body = p.write();
            object(vec![
                ("summary", d::summary_proposal(p)),
                ("index", d::canvas_index_item(p, i.get("ahead").and_then(Value::as_f64), flag(i, "game"))),
                ("rev", s(&d::list_rev(&body))),
                ("body", s(&body)),
            ])
        }
        other => panic!("unknown: {other}"),
    }
}

fn walk(steps: &[Value]) {
    let mut reader = d::BoardsReader::default();
    for step in steps {
        let given = step.get("answer").expect("an answer");
        let mut fetched = 0;
        let got = reader.read(num(step, "now"), &mut |url| {
            assert!(url.ends_with("/design/boards.json"), "{url}");
            fetched += 1;
            if flag(given, "fail") { Err("no network".into()) } else { Ok(given.get("json").expect("json").clone()) }
        });
        assert_eq!(sorted(&made_boards(got)).write(), sorted(step.get("got").expect("got")).write(), "{}", step.write());
        assert_eq!(f64::from(fetched), num(step, "fetched"), "{}", step.write());
    }
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("design-queue");
    assert!(cases.len() > 400, "{}", cases.len());
    let mut rules = String::new();
    for (line, case) in &cases {
        let out = case.get("o").expect("out");
        match text(case, "fn") {
            "rules" => rules = out.as_str().expect("the rules").to_string(),
            "reader" => {
                let Value::Arr(steps) = out else { panic!("steps") };
                walk(steps);
            }
            name => assert_eq!(sorted(&answer(name, case.get("i").expect("in"), &rules)).write(), sorted(out).write(), "{line}"),
        }
    }
}
