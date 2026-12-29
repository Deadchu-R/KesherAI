use std::collections::HashSet;

use kesher_base::json::Value;
use kesher_core::plugin_deps::{
    InstalledPlugin, PlanEntry, PluginDependency, check_dependencies, parse_dependencies, plan_install, satisfies,
};

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).expect("required fixture field")
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).as_str().expect("fixture string")
}

fn optional_text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).map(|v| v.as_str().expect("fixture string"))
}

fn items<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    let Value::Arr(items) = field(value, key) else {
        panic!("fixture array");
    };
    items
}

fn dependencies(value: &Value, key: &str) -> Vec<PluginDependency> {
    items(value, key).iter().map(|d| PluginDependency {
        name: text(d, "name").to_owned(),
        range: text(d, "range").to_owned(),
        market: optional_text(d, "market").map(str::to_owned),
    }).collect()
}

fn member(key: &str, value: impl Into<String>) -> (String, Value) {
    (key.to_owned(), Value::text(value))
}

fn dependency_fields(dep: PluginDependency) -> Vec<(String, Value)> {
    let mut fields = vec![member("name", dep.name), member("range", dep.range)];
    if let Some(market) = dep.market {
        fields.push(member("market", market));
    }
    fields
}

fn strings(names: Vec<String>) -> Value {
    Value::Arr(names.into_iter().map(Value::text).collect())
}

fn result(op: &str, input: &Value) -> Value {
    match op {
        "parse" => Value::Arr(parse_dependencies(field(input, "raw")).into_iter()
            .map(|dep| Value::Obj(dependency_fields(dep))).collect()),
        "satisfies" => Value::Bool(satisfies(optional_text(input, "version"), text(input, "range"))),
        "check" => {
            let deps = dependencies(input, "deps");
            let installed: Vec<_> = items(input, "installed").iter().map(|p| InstalledPlugin {
                name: text(p, "name").to_owned(),
                version: optional_text(p, "version").map(str::to_owned),
                enabled: *field(p, "enabled") == Value::Bool(true),
            }).collect();
            Value::Arr(check_dependencies(&deps, &installed).into_iter().map(|row| {
                let mut fields = dependency_fields(row.dependency);
                fields.push(member("state", row.state.as_str()));
                if let Some(have) = row.have {
                    fields.push(member("have", have));
                }
                Value::Obj(fields)
            }).collect())
        }
        "plan" => {
            let entries: Vec<_> = items(input, "entries").iter().map(|e| PlanEntry {
                name: text(e, "name").to_owned(),
                dependencies: dependencies(e, "dependencies"),
            }).collect();
            let installed: HashSet<_> = items(input, "installed").iter()
                .map(|n| n.as_str().expect("installed plugin name").to_owned()).collect();
            let plan = plan_install(text(input, "wanted"), &entries, &installed);
            let mut fields = vec![
                ("order".to_owned(), strings(plan.order)),
                ("unavailable".to_owned(), strings(plan.unavailable)),
            ];
            if let Some(cycle) = plan.cycle {
                fields.push(("cycle".to_owned(), strings(cycle)));
            }
            Value::Obj(fields)
        }
        _ => panic!("unknown fixture operation: {op}"),
    }
}

#[test]
fn plugin_dependencies_match_typescript() {
    let fixture = include_str!("fixtures/plugin_deps.jsonl");
    for (i, line) in fixture.lines().enumerate() {
        let case = Value::parse(line).expect("valid JSON fixture");
        let op = text(&case, "op");
        let input = field(&case, "input");
        let actual = Value::Obj(vec![member("op", op), ("input".to_owned(), input.clone()),
            ("result".to_owned(), result(op, input))]);
        assert_eq!(actual.write(), line, "fixture line {} ({op})", i + 1);
    }
}
