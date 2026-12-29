//! Replays fixtures/work_feeder_2.jsonl (written by packages/core/src/work-feeder-2.identity.test.ts): the lanes, the
//! plan, the split task and whole looks of the feeder. The work list's parts, which `@kesher/shared` reads, come in the
//! input.

mod golden;

use std::cell::RefCell;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;

use kesher_core::json::Value;
use kesher_core::task_assign::{local_day, LocalZone};
use kesher_core::work_feeder::{plan_feed, BoardTask, Draft, FeedExecutor, FeedInput, FeedLane, FeedPick, FeedPlan, OpenItem, WorkLine, WorkSize};
use kesher_core::work_feeder_2::{feed_add_input, feeder_on, lanes_of, split_goal, AddError, Deps, Docs, Lists, WorkFeeder, READY_FILE};

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn strings(v: &[Value]) -> Vec<String> {
    v.iter().map(|x| x.as_str().unwrap().to_string()).collect()
}

fn size(s: &str) -> WorkSize {
    match s {
        "M" => WorkSize::M,
        "L" => WorkSize::L,
        _ => WorkSize::S,
    }
}

fn executor(s: &str) -> FeedExecutor {
    match s {
        "codex" => FeedExecutor::Codex,
        "ghostcli" => FeedExecutor::Ghostcli,
        _ => FeedExecutor::Claude,
    }
}

fn lists(v: &Value) -> Lists {
    Lists {
        lines: list(v, "lines").iter().map(|l| WorkLine { id: text(l, "id"), title: text(l, "title"), status: text(l, "status") }).collect(),
        items: list(v, "items")
            .iter()
            .map(|x| OpenItem { id: text(x, "id"), name: text(x, "name"), text: text(x, "text"), waits: x.get("waits") == Some(&Value::Bool(true)) })
            .collect(),
        drafts: list(v, "drafts")
            .iter()
            .map(|d| Draft { item_id: text(d, "itemId"), title: text(d, "title"), goal: text(d, "goal"), category: text(d, "category"), size: size(&text(d, "size")) })
            .collect(),
    }
}

fn category(v: &Value, title: &str) -> Option<String> {
    list(v, "categories").iter().find_map(|pair| match pair {
        Value::Arr(p) if p[0].as_str() == Some(title) => p[1].as_str().map(String::from),
        _ => None,
    })
}

fn pick_value(p: &FeedPick) -> Value {
    let mut o = vec![
        ("itemId".to_string(), Value::text(&p.item_id)),
        ("executor".to_string(), Value::text(p.executor.as_str())),
        ("title".to_string(), Value::text(&p.title)),
        ("goal".to_string(), Value::text(&p.goal)),
        ("category".to_string(), Value::text(&p.category)),
        ("size".to_string(), Value::text(p.size.as_str())),
    ];
    if let Some(paths) = &p.paths {
        o.push(("paths".into(), Value::Arr(paths.iter().map(Value::text).collect())));
    }
    if let Some(check) = p.check.as_ref().filter(|c| !c.is_empty()) {
        o.push(("check".into(), Value::text(check)));
    }
    Value::Obj(o)
}

fn plan_value(p: &FeedPlan) -> Value {
    Value::Obj(vec![
        ("picks".into(), Value::Arr(p.picks.iter().map(pick_value).collect())),
        ("ready".into(), Value::number(p.ready as f64)),
        ("skipped".into(), Value::Obj(p.skipped.iter().map(|(k, v)| (k.as_str().to_string(), Value::number(*v as f64))).collect())),
        ("split".into(), Value::Arr(p.split.iter().map(Value::text).collect())),
    ])
}

fn plan(i: &Value) -> Value {
    let parts = lists(i);
    let made: HashSet<String> = strings(list(i, "made")).into_iter().collect();
    let tasks: Vec<BoardTask> = list(i, "tasks").iter().map(|t| BoardTask { goal: text(t, "goal"), note: text(t, "note") }).collect();
    let lanes: Vec<FeedLane> = list(i, "lanes")
        .iter()
        .map(|l| FeedLane {
            executor: executor(&text(l, "executor")),
            room: l.get("room").and_then(Value::as_f64).unwrap() as usize,
            open: l.get("open") == Some(&Value::Bool(true)),
        })
        .collect();
    let word = text(i, "private");
    let private = |t: &str| !word.is_empty() && t.contains(&word);
    plan_value(&plan_feed(&FeedInput {
        work_list_lines: &parts.lines,
        items: &parts.items,
        drafts: &parts.drafts,
        ready: &text(i, "ready"),
        kesherd: &text(i, "kesherd"),
        tasks: &tasks,
        made: &made,
        lanes: &lanes,
        busy_titles: &strings(list(i, "busyTitles")),
        allowed_paths: &strings(list(i, "allowedPaths")),
        commands: &strings(list(i, "commands")),
        limit: i.get("limit").and_then(Value::as_f64).unwrap() as usize,
        holds_private: Some(&private),
        category_of_title: &|title| category(i, title),
    }))
}

struct Utc;
impl LocalZone for Utc {
    fn offset_at(&self, _utc_ms: i64) -> i64 {
        0
    }
    fn resolve_local(&self, wall_ms: i64) -> i64 {
        wall_ms
    }
}

#[derive(Default)]
struct Seen {
    adds: Vec<Value>,
    notes: Vec<Value>,
    next: usize,
}

struct Fake {
    file: PathBuf,
    tick: RefCell<Value>,
    seen: RefCell<Seen>,
}

impl Deps for Fake {
    fn file(&self) -> Option<PathBuf> {
        Some(self.file.clone())
    }
    fn now_ms(&self) -> f64 {
        self.tick.borrow().get("at").and_then(Value::as_f64).unwrap()
    }
    fn local_day(&self, ms: f64) -> String {
        local_day(ms, &Utc)
    }
    fn enabled(&self) -> bool {
        self.tick.borrow().get("enabled") != Some(&Value::Bool(false))
    }
    fn project_there(&self) -> bool {
        self.tick.borrow().get("there") != Some(&Value::Bool(false))
    }
    fn state(&self) -> Result<Value, String> {
        Ok(self.tick.borrow().get("state").unwrap().clone())
    }
    fn docs(&self) -> Result<Docs, String> {
        let t = self.tick.borrow();
        let at = |key| Some(text(&t, key)).filter(|s| !s.is_empty());
        Ok(Docs { work_list: at("workList"), kesherd: at("kesherd"), ready: at("ready") })
    }
    fn lists(&self, _work_list: &str, _tasks: &[Value]) -> Lists {
        lists(&self.tick.borrow())
    }
    fn category_of_title(&self, title: &str) -> Option<String> {
        category(&self.tick.borrow(), title)
    }
    fn add(&self, pick: &FeedPick) -> Result<String, AddError> {
        let mut seen = self.seen.borrow_mut();
        seen.adds.push(feed_add_input(pick));
        match self.tick.borrow().get("addFail").and_then(Value::as_f64) {
            Some(code) if code == 400.0 => Err(AddError::Refused),
            Some(_) => Err(AddError::Fault),
            None => {
                seen.next += 1;
                Ok(format!("n-{}", seen.next))
            }
        }
    }
    fn busy_titles(&self) -> Vec<String> {
        strings(list(&self.tick.borrow(), "busy"))
    }
    fn notify(&self, title: &str, body: &str) {
        self.seen.borrow_mut().notes.push(Value::Obj(vec![("title".into(), Value::text(title)), ("body".into(), Value::text(body))]));
    }
}

fn feeder(number: usize, input: &Value) -> Value {
    let dir = std::env::temp_dir().join(format!("kfeed-{}-{number}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("feeder.json");
    if let Some(saved) = input.get("file").and_then(Value::as_str) {
        fs::write(&file, saved).unwrap();
    }
    let ticks = list(input, "ticks");
    let mut feeder = WorkFeeder::new(Fake { file: file.clone(), tick: RefCell::new(ticks[0].clone()), seen: RefCell::default() });
    let mut out = Vec::new();
    for tick in ticks {
        *feeder.deps().tick.borrow_mut() = tick.clone();
        let n = feeder.tick().unwrap();
        let mut seen = feeder.deps().seen.borrow_mut();
        out.push(Value::Obj(vec![
            ("n".into(), Value::number(n as f64)),
            ("adds".into(), Value::Arr(std::mem::take(&mut seen.adds))),
            ("notes".into(), Value::Arr(std::mem::take(&mut seen.notes))),
            ("file".into(), fs::read_to_string(&file).map_or(Value::Null, Value::text)),
        ]));
    }
    let _ = fs::remove_dir_all(dir);
    Value::Arr(out)
}

#[test]
fn replays_the_typescript() {
    for (number, (line, case)) in golden::cases("work_feeder_2").into_iter().enumerate() {
        let input = case.get("in").expect("in");
        let out = match case.get("op").and_then(Value::as_str).unwrap() {
            "readyFile" => Value::text(READY_FILE),
            "splitGoal" => {
                let Value::Arr(a) = input else { panic!("splitGoal") };
                let Value::Arr(items) = &a[0] else { panic!("items") };
                Value::text(split_goal(&strings(items), a[1].as_f64().unwrap(), a[2] == Value::Bool(true), a[3] == Value::Bool(true)))
            }
            "lanesOf" => {
                let Value::Arr(a) = input else { panic!("lanesOf") };
                Value::Arr(
                    lanes_of(&a[0], a[1].as_f64().unwrap())
                        .iter()
                        .map(|l| {
                            Value::Obj(vec![
                                ("executor".into(), Value::text(l.executor.as_str())),
                                ("open".into(), Value::Bool(l.open)),
                                ("room".into(), Value::number(l.room as f64)),
                            ])
                        })
                        .collect(),
                )
            }
            "feederOn" => Value::Bool(feeder_on(input)),
            "planFeed" => plan(input),
            "feedAddInput" => feed_add_input(&FeedPick {
                item_id: text(input, "itemId"),
                executor: executor(&text(input, "executor")),
                title: text(input, "title"),
                goal: text(input, "goal"),
                category: text(input, "category"),
                size: size(&text(input, "size")),
                paths: input.get("paths").map(|_| strings(list(input, "paths"))),
                check: input.get("check").and_then(Value::as_str).map(String::from),
            }),
            "feeder" => feeder(number, input),
            other => panic!("unknown op {other}"),
        };
        assert_eq!(out.write(), case.get("out").unwrap().write(), "case {number}: {}", &line[..line.floor_char_boundary(300)]);
    }
}
