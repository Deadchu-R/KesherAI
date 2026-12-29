use std::cell::RefCell;
use std::sync::atomic::AtomicBool;

use kesher_base::json::{Value, Wire};
use kesher_core::agent::api::ToolSpec;
use kesher_tools::light_jobs_tools::*;

const FIXTURES: &str = include_str!("../../kesher-core/tests/fixtures/light_jobs_tools.jsonl");

fn obj<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    get(value, key).as_str().unwrap()
}

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected array, got {value:?}") };
    items
}

fn strings(items: &[&str]) -> Value {
    Value::Arr(items.iter().map(|item| Value::text(*item)).collect())
}

fn metadata(tool: &Tool<'_>) -> Value {
    obj([("risk", Value::text(tool.risk)), ("spec", tool.spec.to_value())])
}

fn result(result: Result<Value, String>) -> Value {
    result.unwrap_or_else(|error| obj([("error", Value::text(error))]))
}

fn observe(tool: &Tool<'_>, input: &Value) -> Value {
    obj([
        ("tool", metadata(tool)),
        ("result", result((tool.run)(input, &AtomicBool::new(false)))),
    ])
}

fn models(input: &Value) -> Vec<Model> {
    array(get(input, "models")).iter().map(|model| Model {
        path: text(model, "path").into(),
        name: text(model, "name").into(),
    }).collect()
}

fn travel(input: &Value) -> Value {
    let stop = AtomicBool::new(false);
    let args = get(input, "args");
    let tools: Vec<_> = array(get(input, "tools")).iter().map(|tool| {
        let name = text(tool, "name");
        Tool {
            risk: "read",
            spec: ToolSpec {
                name: name.into(),
                description: format!("{name} does it."),
                input_schema: obj([("type", Value::text("object")), ("properties", obj([]))]),
                defer_loading: None,
            },
            ask_first: |_| None,
            run: Box::new(|input, signal| {
                assert!(std::ptr::eq(args, input));
                assert!(std::ptr::eq(&stop, signal));
                Ok(obj([("output", get(tool, "output").clone())]))
            }),
        }
    }).collect();
    let tools = travel_mcp_tools(&tools);
    Value::Arr(tools.iter().map(|tool| {
        let Value::Obj(mut spec) = tool.spec.to_value() else { unreachable!() };
        spec.push(("annotations".into(), tool.annotations.clone()));
        obj([("spec", Value::Obj(spec)), ("result", result((tool.run)(args, &stop)))])
    }).collect())
}

struct Store<'a> {
    input: &'a Value,
    closed: &'a RefCell<Vec<Value>>,
}

impl MiniAppStore for Store<'_> {
    fn list(&self) -> Result<Vec<Value>, String> {
        if *get(self.input, "fail") == Value::Bool(true) {
            return Err("store failed".into());
        }
        Ok(array(get(self.input, "apps")).to_vec())
    }

    fn close(&mut self) {
        self.closed.borrow_mut().push(Value::text("closed"));
    }
}

fn mini_apps(input: &Value) -> Value {
    let opened = RefCell::new(Vec::new());
    let closed = RefCell::new(Vec::new());
    let tools = mini_app_tools("unused", |root| {
        opened.borrow_mut().push(Value::text(root));
        Ok(Store { input, closed: &closed })
    });
    let observed = observe(&tools[0], &obj([]));
    drop(tools);
    let Value::Obj(mut members) = observed else { unreachable!() };
    members.push(("opened".into(), Value::Arr(opened.into_inner())));
    members.push(("closed".into(), Value::Arr(closed.into_inner())));
    Value::Obj(members)
}

fn tune(input: &Value) -> Value {
    let calls = RefCell::new(Vec::new());
    let tools = tune_tools(|| Ok(models(input)), |path, sweep| {
        calls.borrow_mut().push(obj([("modelPath", Value::text(path)), ("sweep", Value::Bool(sweep))]));
        let status = get(input, "status").write().parse().unwrap();
        Ok((status, get(input, "json").clone()))
    });
    let tool = &tools[0];
    let args = get(input, "args");
    let confirmation = (tool.ask_first)(args).map_or(Value::Null, Value::text);
    let answer = result((tool.run)(args, &AtomicBool::new(false)));
    obj([
        ("tool", metadata(tool)),
        ("confirmation", confirmation),
        ("result", answer),
        ("calls", Value::Arr(calls.take())),
    ])
}

fn notifications(input: &Value) -> Value {
    let switches = || get(input, "switches").clone();
    let notes = || array(get(input, "recent")).to_vec();
    let recent: &dyn Fn() -> Vec<Value> = &notes;
    let tools = notify_categories_tools(&switches, input.get("recent").map(|_| recent), Some(&|| 7.0));
    let tool = tools.iter().find(|tool| tool.spec.name == text(input, "name")).unwrap();
    obj([
        ("tools", Value::Arr(tools.iter().map(metadata).collect())),
        ("result", result((tool.run)(get(input, "args"), &AtomicBool::new(false)))),
    ])
}

fn run(kind: &str, input: &Value) -> Value {
    match kind {
        "lightJobsView" => light_jobs_view(get(input, "settings"), get(input, "used").clone(), input.get("lastSkip")),
        "lightJobsText" => Value::text(light_jobs_text(input)),
        "applyLightChange" => apply_light_change(get(input, "settings"), get(input, "body")),
        "lightJobsTools" => {
            let view = || get(input, "view").clone();
            let now = || get(input, "at").as_f64().unwrap();
            let tools = light_jobs_tools(&view, Some(&now));
            observe(&tools[0], &obj([]))
        }
        "MCP_TRAVEL_TOOLS" => strings(&MCP_TRAVEL_TOOLS),
        "travelMcpTools" => travel(input),
        "miniAppTools" => mini_apps(input),
        "moeModelsTools" => {
            let now = || get(input, "at").as_f64().unwrap();
            let tools = moe_models_tools(Some(&now));
            observe(&tools[0], &obj([]))
        }
        "TUNE_NOTE" => Value::text(TUNE_NOTE),
        "pickModel" => match pick_model(&models(input), text(input, "text")) {
            Ok(model) => obj([("path", Value::text(&model.path)), ("name", Value::text(&model.name))]),
            Err(message) => Value::text(message),
        },
        "tuneTools" => tune(input),
        "notifyCategoriesText" => Value::text(notify_categories_text(get(input, "switches"))),
        "notifyCategoriesTools" => notifications(input),
        _ => panic!("unknown case {kind}"),
    }
}

#[test]
fn light_jobs_tools_match_typescript() {
    assert!(!FIXTURES.is_empty());
    for (line, fixture) in FIXTURES.lines().enumerate() {
        let case = Value::parse(fixture).expect("valid fixture JSON");
        let kind = text(&case, "kind");
        let input = get(&case, "input");
        assert_eq!(run(kind, input).write(), get(&case, "expected").write(), "{kind}, fixture line {}", line + 1);
    }
}
