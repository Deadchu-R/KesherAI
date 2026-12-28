//! R12: plugin dependencies answer as the TypeScript does (packages/core/src/plugin-deps.identity.test.ts writes the cases).

mod golden;

use std::collections::HashSet;

use kesher_core::json::Value;
use kesher_core::plugin_deps::{check_dependencies, parse_dependencies, plan_install, satisfies, InstalledPlugin, PlanEntry, PluginDependency};

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no list {key}"),
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings(items: &[String]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(s.as_str())).collect())
}

fn dep(v: &Value) -> PluginDependency {
    PluginDependency { name: text(v, "name").unwrap(), range: text(v, "range").unwrap(), market: text(v, "market") }
}

fn dep_members(d: &PluginDependency) -> Vec<(&'static str, Value)> {
    let mut m = vec![("name", Value::text(d.name.as_str())), ("range", Value::text(d.range.as_str()))];
    if let Some(market) = &d.market {
        m.push(("market", Value::text(market.as_str())));
    }
    m
}

#[test]
fn every_case_matches() {
    let mut seen = [0usize; 4];
    for (line, case) in golden::cases("plugin_deps") {
        let out = case.get("out").expect("out").write();
        match case.get("fn").and_then(Value::as_str).expect("fn") {
            "parse" => {
                let got = Value::Arr(parse_dependencies(case.get("in").expect("in")).iter().map(|d| obj(dep_members(d))).collect());
                assert_eq!(got.write(), out, "{line}");
                seen[0] += 1;
            }
            "satisfies" => {
                let got = satisfies(text(&case, "version").as_deref(), &text(&case, "range").unwrap());
                assert_eq!(Value::Bool(got).write(), out, "{line}");
                seen[1] += 1;
            }
            "check" => {
                let deps: Vec<PluginDependency> = list(&case, "deps").iter().map(dep).collect();
                let installed: Vec<InstalledPlugin> = list(&case, "installed")
                    .iter()
                    .map(|p| InstalledPlugin { name: text(p, "name").unwrap(), version: text(p, "version"), enabled: p.get("enabled") == Some(&Value::Bool(true)) })
                    .collect();
                let rows = check_dependencies(&deps, &installed).into_iter().map(|r| {
                    let mut m = dep_members(&r.dep);
                    m.push(("state", Value::text(r.state.as_str())));
                    if let Some(have) = &r.have {
                        m.push(("have", Value::text(have.as_str())));
                    }
                    obj(m)
                });
                assert_eq!(Value::Arr(rows.collect()).write(), out, "{line}");
                seen[2] += 1;
            }
            "plan" => {
                let entries: Vec<PlanEntry> =
                    list(&case, "entries").iter().map(|e| PlanEntry { name: text(e, "name").unwrap(), dependencies: list(e, "dependencies").iter().map(dep).collect() }).collect();
                let installed: HashSet<String> = list(&case, "installed").iter().map(|s| s.as_str().unwrap().to_string()).collect();
                let plan = plan_install(&text(&case, "wanted").unwrap(), &entries, &installed);
                let mut m = vec![("order", strings(&plan.order)), ("unavailable", strings(&plan.unavailable))];
                if let Some(cycle) = &plan.cycle {
                    m.push(("cycle", strings(cycle)));
                }
                assert_eq!(obj(m).write(), out, "{line}");
                seen[3] += 1;
            }
            other => panic!("unknown fn {other}"),
        }
    }
    assert!(seen[0] >= 10 && seen[1] > 500 && seen[2] >= 4 && seen[3] >= 14, "{seen:?}");
}
