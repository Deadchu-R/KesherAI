//! CP8.1: replays `tests/fixtures/history-feed.jsonl` (tools/identity/fixtures/history-feed.ts): the items the app
//! makes of chats, tasks and reports, and the writes of its wiring.

use std::cell::RefCell;
use std::collections::BTreeMap;

use kesher_core::json::{Value, Wire};
use kesher_core::store::api::{HistoryChangesPage, HistoryChangesQuery, HistoryItem, HistoryKind, HistoryQuery, HistoryStore, HistorySummary};
use kesher_core::store::history_feed::{chat_item, research_item, task_fingerprint, task_item, HistoryFeed, Sources};

const FIXTURE: &str = include_str!("fixtures/history-feed.jsonl");

fn list(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn cases(of: &str) -> Vec<Value> {
    FIXTURE.lines().map(|l| Value::parse(l).expect("JSON")).filter(|c| text(c, "fn") == of).collect()
}

/// Members in one order: `meta` and the items are compared by what they hold.
fn sorted(v: &Value) -> Value {
    match v {
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        Value::Arr(a) => Value::Arr(a.iter().map(sorted).collect()),
        other => other.clone(),
    }
}

#[test]
fn items_are_made_as_the_app_makes_them() {
    for case in cases("chat") {
        let item = chat_item(case.get("in").unwrap()).map_or(Value::Null, |i| i.to_value());
        assert_eq!(sorted(&item), sorted(case.get("out").unwrap()));
    }
    for case in cases("task") {
        let (task, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        assert_eq!(sorted(&task_item(task).to_value()), sorted(out.get("item").unwrap()));
        assert_eq!(task_fingerprint(task), text(out, "fingerprint"));
    }
    let reports = cases("research");
    assert!(reports.len() >= 4);
    for case in reports {
        let input = case.get("in").unwrap();
        let item = research_item(text(input, "name"), text(input, "text"), text(input, "at"));
        assert_eq!(sorted(&item.to_value()), sorted(case.get("out").unwrap()));
    }
}

#[derive(Default)]
struct Store {
    have: BTreeMap<&'static str, BTreeMap<String, String>>,
    writes: Vec<Value>,
    fail: bool,
}

impl HistoryStore for Store {
    fn put(&mut self, item: HistoryItem) -> Result<(), String> {
        if self.fail {
            return Err("full".into());
        }
        self.writes.push(Value::Arr(vec![Value::text("put"), item.to_value()]));
        Ok(())
    }
    fn remove(&mut self, kind: HistoryKind, id: &str) -> Result<(), String> {
        self.writes.push(Value::Arr(vec![Value::text("remove"), Value::text(kind.as_str()), Value::text(id)]));
        Ok(())
    }
    fn get(&self, _: HistoryKind, _: &str) -> Result<Option<HistoryItem>, String> {
        unreachable!("the feed only writes")
    }
    fn list(&self, _: &HistoryQuery) -> Result<Vec<HistorySummary>, String> {
        unreachable!("the feed only writes")
    }
    fn stamps(&self, kind: HistoryKind) -> Result<BTreeMap<String, String>, String> {
        Ok(self.have.get(kind.as_str()).cloned().unwrap_or_default())
    }
    fn changes(&self, _: &HistoryChangesQuery) -> Result<HistoryChangesPage, String> {
        unreachable!("the feed only writes")
    }
}

#[derive(Default)]
struct World {
    chats: RefCell<BTreeMap<String, Value>>,
    tasks: RefCell<Vec<Value>>,
    reports: BTreeMap<String, String>,
    ids: Vec<String>,
    at: String,
    broken: bool,
}

impl Sources for World {
    fn chat(&self, id: &str) -> Result<Option<Value>, String> {
        if self.broken {
            return Err("unreadable".into());
        }
        Ok(self.chats.borrow().get(id).cloned())
    }
    fn chats(&self) -> Vec<(String, String)> {
        self.ids.iter().map(|id| (id.clone(), self.at.clone())).collect()
    }
    fn tasks(&self) -> Result<Vec<Value>, String> {
        Ok(self.tasks.borrow().clone())
    }
    fn reports(&self) -> Vec<String> {
        self.reports.keys().cloned().collect()
    }
    fn report(&self, name: &str) -> Option<(String, String)> {
        self.reports.get(name).map(|t| (t.clone(), self.at.clone()))
    }
}

fn set(v: &Value, key: &str, value: &str) -> Value {
    let Value::Obj(members) = v else { panic!("an object") };
    let mut members = members.clone();
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(m) => m.1 = Value::text(value),
        None => members.push((key.into(), Value::text(value))),
    }
    Value::Obj(members)
}

/// The chat the generator makes.
fn chat(id: &str, at: &str) -> Value {
    let recorded = cases("chat");
    let first = recorded[0].get("in").unwrap();
    set(&set(&set(first, "id", id), "title", &format!("Chat {id}")), "updatedAt", at)
}

#[test]
fn the_wiring_writes_as_the_apps() {
    let wire = &cases("wire")[0];
    let input = wire.get("in").unwrap();
    let at = text(input, "at").to_string();
    let tasks: Vec<Value> = cases("task").iter().map(|c| c.get("in").unwrap().clone()).collect();
    let mut world = World { ids: list(input.get("chats")).iter().map(|i| i.as_str().unwrap().to_string()).collect(), at: at.clone(), ..World::default() };
    let Some(Value::Obj(reports)) = input.get("reports") else { panic!("reports") };
    world.reports = reports.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
    for id in ["same", "stale", "hidden", "fresh"] {
        let mut made = chat(id, &at);
        if id == "hidden" {
            let Value::Obj(members) = &mut made else { panic!() };
            members.push(("incognito".into(), Value::Bool(true)));
        }
        world.chats.borrow_mut().insert(id.into(), made);
    }
    *world.tasks.borrow_mut() = tasks[..2].to_vec();
    let mut store = Store::default();
    store.have.insert("chat", BTreeMap::from([("same".into(), at.clone()), ("stale".into(), "2026-04-01T00:00:00.000Z".into())]));
    store.have.insert("research", BTreeMap::from([("kept".into(), at.clone())]));
    let mut feed = HistoryFeed::new(store);
    feed.delay_ms = 60_000.0;

    let steps = list(wire.get("out"));
    let mut done = 0;
    let mut check = |feed: &HistoryFeed<Store>, why: &str| {
        let step = steps.iter().find(|s| text(s, "why") == why).expect("a step");
        let writes = feed.store().writes[done..].to_vec();
        done = feed.store().writes.len();
        assert_eq!(sorted(&Value::Arr(writes)), sorted(step.get("writes").unwrap()), "{why}");
    };
    feed.backfill(&world);
    check(&feed, "backfill");
    let renamed = set(&chat("fresh", &at), "title", "Renamed");
    world.chats.borrow_mut().insert("fresh".into(), renamed);
    feed.chat_changed("fresh", 0.0);
    feed.chat_changed("stale", 0.0);
    feed.due(59_999.0, &world);
    check(&feed, "saves are gathered");
    world.chats.borrow_mut().remove("stale");
    feed.chat_deleted("stale");
    check(&feed, "a deleted chat goes at once");
    *world.tasks.borrow_mut() = vec![tasks[0].clone(), set(&tasks[1], "note", "new note"), tasks[2].clone()];
    feed.tasks_changed(60_000.0);
    feed.stop(&world);
    check(&feed, "stopped");
    assert!(feed.failed.is_empty());

    // A chat that cannot be read keeps its row.
    world.broken = true;
    feed.chat_changed("same", 0.0);
    feed.stop(&world);
    assert_eq!(feed.store().writes.len(), done);
    assert_eq!(feed.failed.len(), 1);
}
