//! R191: `plugin_update_status` gives what the TypeScript gives (packages/core/src/plugin-update-tool.identity.test.ts
//! writes the fixture; made-up data only).

use kesher_core::json::Value;
use kesher_core::plugin_update_tool as t;
use kesher_core::plugin_updates::{AutoUpdateResult, AutoUpdateSettings, Listed, Market};

const FIXTURE: &str = include_str!("fixtures/plugin_update_tool.jsonl");

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("no {key}"))
}

fn text(v: &Value) -> String {
    v.as_str().expect("text").to_string()
}

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        other => panic!("not a list: {}", other.write()),
    }
}

fn settings(v: &Value) -> AutoUpdateSettings {
    AutoUpdateSettings { auto_update: get(v, "autoUpdate") == &Value::Bool(true), hours: get(v, "autoUpdateHours").as_f64().expect("hours") }
}

fn last(v: &Value) -> Option<AutoUpdateResult> {
    (v != &Value::Null).then(|| AutoUpdateResult {
        at: get(v, "at").as_f64().expect("at"),
        refreshed: list(get(v, "refreshed")).iter().map(text).collect(),
        updated: list(get(v, "updated")).iter().map(text).collect(),
        failed: list(get(v, "failed")).iter().map(|f| (text(get(f, "name")), text(get(f, "reason")))).collect(),
    })
}

struct Source<'a>(&'a Value);

impl t::PluginUpdateSource for Source<'_> {
    fn settings(&self) -> AutoUpdateSettings {
        settings(get(self.0, "settings"))
    }
    fn last(&self) -> Option<AutoUpdateResult> {
        last(get(self.0, "last"))
    }
    fn marketplaces(&self) -> Result<Vec<Market>, String> {
        let markets = get(self.0, "markets");
        if markets == &Value::Null {
            return Err("store unreadable".into());
        }
        let flag = |p: &Value, key: &str| get(p, key) == &Value::Bool(true);
        let plugin = |p: &Value| Listed { name: text(get(p, "name")), installed: flag(p, "installed"), update: flag(p, "update") };
        Ok(list(markets).iter().map(|m| Market { name: String::new(), plugins: list(get(m, "plugins")).iter().map(plugin).collect() }).collect())
    }
    fn now(&self) -> f64 {
        get(self.0, "now").as_f64().expect("now")
    }
}

#[test]
fn matches_the_typescript() {
    let mut seen = [0; 3];
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("JSON");
        let (kind, out) = match text(get(&case, "kind")).as_str() {
            "specs" => (0, Value::parse(t::TOOL_SPECS).expect("specs")),
            "text" => {
                let waiting: Vec<String> = list(get(&case, "waiting")).iter().map(text).collect();
                (1, Value::text(t::plugin_update_text(&settings(get(&case, "settings")), last(get(&case, "last")).as_ref(), &waiting)))
            }
            "run" => (2, t::run_plugin_update_status(&Source(&case))),
            other => panic!("unknown kind {other}"),
        };
        assert_eq!(out.write(), get(&case, "out").write(), "{line}");
        seen[kind] += 1;
    }
    assert!(seen.iter().all(|n| *n > 0), "{seen:?}");
}
