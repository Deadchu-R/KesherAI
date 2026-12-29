use std::cell::RefCell;
use std::sync::atomic::AtomicBool;

use kesher_base::json::Value;
use kesher_tools::calculate_tool::{
    AdvancedSolver, CLOUD_TOOL_BUDGET, ExactMath, ExactResult, Exposure, MemoryChat, MemoryFact,
    MemoryStore, MemoryTopic, SITES_TEXT_MAX, SitesDeps, Solved, Tool, calculate_tools,
    cloud_needs_tool_search, exposure_directory, exposure_mcp_tools, memory_tools, sites_text,
    sites_tools, tool_spec_chars,
};

const FIXTURES: &str = include_str!("../../kesher-core/tests/fixtures/calculate_tool.jsonl");

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn parse(text: &str) -> Value {
    Value::parse(text).unwrap()
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).as_str().unwrap_or_default()
}

fn array(value: &Value) -> &[Value] {
    match value {
        Value::Arr(items) => items,
        _ => panic!("expected an array, got {value:?}"),
    }
}

fn flag(value: &Value, key: &str) -> bool {
    field(value, key) == &Value::Bool(true)
}

fn capture(result: Result<Value, String>) -> Value {
    match result {
        Ok(result) => object([("result", result)]),
        Err(error) => object([("error", Value::text(error))]),
    }
}

fn metadata(tools: &[Tool<'_>]) -> Value {
    Value::Arr(tools.iter().map(|tool| tool.metadata.clone()).collect())
}

#[derive(Default)]
struct Calls(RefCell<Vec<Value>>);

impl Calls {
    fn push<const N: usize>(&self, method: &str, args: [Value; N]) {
        self.0.borrow_mut().push(Value::Arr(
            std::iter::once(Value::text(method)).chain(args).collect(),
        ));
    }

    fn value(&self) -> Value {
        Value::Arr(self.0.take())
    }
}

struct Calc<'a> {
    input: &'a Value,
    calls: Calls,
}

impl Calc<'_> {
    fn exact(&self, method: &str, text: &str) -> Result<&Value, String> {
        self.calls.push(method, [Value::text(text)]);
        let data = field(self.input, "exact");
        assert_eq!(method, string(data, "method"));
        assert_eq!(text, string(data, "text"));
        reply(field(data, "reply"))
    }

    fn advanced(&self) -> &Value {
        field(self.input, "advanced")
    }
}

fn reply(value: &Value) -> Result<&Value, String> {
    if let Some(error) = value.get("error") {
        Err(error.as_str().unwrap().into())
    } else {
        Ok(value.get("result").unwrap())
    }
}

fn exact_result(value: &Value) -> ExactResult {
    ExactResult {
        exact: string(value, "exact").into(),
        decimal: string(value, "decimal").into(),
        is_exact: flag(value, "isExact"),
    }
}

impl ExactMath for Calc<'_> {
    fn calculate(&self, text: &str) -> Result<ExactResult, String> {
        self.exact("calculate", text).map(exact_result)
    }

    fn solve(&self, text: &str) -> Result<Solved, String> {
        self.exact("solve", text).map(|value| Solved {
            unknown: string(value, "unknown").into(),
            roots: array(field(value, "roots")).iter().map(exact_result).collect(),
            all: flag(value, "all"),
        })
    }
}

impl AdvancedSolver for Calc<'_> {
    fn parse_problem(&self, text: &str) -> Result<Value, String> {
        self.calls.push("parse", [Value::text(text)]);
        reply(field(self.advanced(), "parse")).cloned()
    }

    fn installed(&self) -> bool {
        self.calls.push("installed", []);
        flag(self.advanced(), "installed")
    }

    fn solve(&self, problem: &Value, stop: Option<&AtomicBool>) -> Result<Value, String> {
        self.calls.push("advanced", [problem.clone(), Value::Bool(stop.is_some())]);
        Ok(field(self.advanced(), "answer").clone())
    }
}

fn calculate_case(kind: &str, input: &Value) -> Value {
    let calculator = Calc { input, calls: Calls::default() };
    let advanced = input.get("advanced").is_some().then_some(&calculator as &dyn AdvancedSolver);
    let tools = calculate_tools(&calculator, advanced);
    if kind == "calculateTools" {
        return metadata(&tools);
    }
    let stop = AtomicBool::new(false);
    let result = tools[0].run(field(input, "input"), Some(&stop)).unwrap();
    object([("result", result), ("calls", calculator.calls.value())])
}

fn cloud_case(kind: &str, input: &Value) -> Value {
    let padding = field(input, "padding").as_f64().unwrap() as usize;
    let mut tools = array(field(input, "tools")).to_vec();
    if padding > 0 {
        for tool in &mut tools {
            if let Value::Obj(fields) = tool {
                for (key, value) in fields {
                    if key == "spec" {
                        let Value::Obj(spec) = value else { unreachable!() };
                        let (_, description) = spec.iter_mut().find(|(key, _)| key == "description").unwrap();
                        *description = Value::text("a".repeat(padding));
                    }
                }
            }
        }
    }
    if kind == "toolSpecChars" {
        Value::number(tool_spec_chars(&tools) as f64)
    } else {
        let setting = match field(input, "setting") {
            Value::Bool(setting) => Some(*setting),
            _ => None,
        };
        Value::Bool(cloud_needs_tool_search(&tools, setting, field(input, "budget").as_f64()))
    }
}

fn sites_case(kind: &str, input: &Value) -> Value {
    let allowed = || array(field(input, "allowed")).to_vec();
    let blocked = || array(field(input, "blocked")).iter().map(|entry| match entry {
        Value::Null => String::new(),
        Value::Str(text) => text.clone(),
        other => other.write(),
    }).collect::<Vec<_>>();
    if kind == "sitesText" {
        return Value::text(sites_text(&allowed(), &blocked()));
    }
    let now = || field(input, "at").as_f64().unwrap();
    let tools = sites_tools(SitesDeps { allowed: &allowed, blocked: &blocked, now: Some(&now) });
    object([
        ("tools", metadata(&tools)),
        ("result", tools[0].run(&parse(r#"{"extra":false}"#), None).unwrap()),
    ])
}

struct Memory<'a> {
    scenario: &'a Value,
    calls: Calls,
}

impl MemoryStore for Memory<'_> {
    fn paused(&self) -> Result<bool, String> {
        self.calls.push("data", []);
        Ok(flag(self.scenario, "paused"))
    }

    fn add(&self, fact: MemoryFact<'_>) -> Result<MemoryTopic, String> {
        let mut fields = vec![
            ("topic".into(), Value::text(&fact.topic)),
            ("text".into(), Value::text(fact.text)),
            ("source".into(), Value::text(fact.source)),
        ];
        if let Some(project) = fact.project {
            fields.push(("project".into(), Value::text(project)));
        }
        self.calls.push("add", [Value::Obj(fields)]);
        if let Some(error) = self.scenario.get("error") {
            return Err(error.as_str().unwrap().into());
        }
        Ok(MemoryTopic {
            title: field(self.scenario, "title").as_str().unwrap_or(&fact.topic).into(),
            project: fact.project.map(str::to_owned),
        })
    }

    fn forget(&self, about: &str) -> Result<usize, String> {
        self.calls.push("forget", [Value::text(about)]);
        Ok(field(self.scenario, "count").as_f64().unwrap() as usize)
    }
}

fn memory_case(input: &Value) -> Value {
    let scenario = field(input, "scenario");
    let memory = Memory { scenario, calls: Calls::default() };
    let chat = input.get("chat").map(|chat| MemoryChat {
        project_id: field(chat, "projectId").as_str(),
        incognito: flag(chat, "incognito"),
    });
    let tools = memory_tools(&memory, chat);
    let mut result = vec![("tools".into(), metadata(&tools))];
    if let Some(tool) = tools.get(usize::from(scenario.get("count").is_some())) {
        result.push(("run".into(), capture(tool.run(field(scenario, "input"), None))));
    }
    result.push(("calls".into(), memory.calls.value()));
    Value::Obj(result)
}

struct Registry<'a> {
    input: &'a Value,
    calls: Calls,
}

impl Registry<'_> {
    fn current_job(&self) -> Option<Value> {
        let state = string(self.input, "state");
        (!state.is_empty()).then(|| object([
            ("jobId", Value::text("a")),
            ("state", Value::text(state)),
            ("text", Value::text("שלום")),
            ("assetIds", Value::Arr(vec![])),
        ]))
    }
}

impl Exposure for Registry<'_> {
    fn areas(&self) -> Vec<Value> {
        self.calls.push("areas", []);
        array(field(self.input, "areas")).to_vec()
    }

    fn list(&self, filters: &Value) -> Vec<Value> {
        self.calls.push("list", [filters.clone()]);
        vec![parse(r#"{"name":"design_read","area":"design","title":"עיצוב"}"#)]
    }

    fn call(&self, tool: &str, arguments: &Value, wait_ms: Option<f64>) -> Result<Value, String> {
        let options = wait_ms.map_or_else(|| object([]), |ms| object([("waitMs", Value::number(ms))]));
        self.calls.push("call", [Value::text(tool), arguments.clone(), options]);
        if string(self.input, "state") == "error" {
            return Err("Denied by registry.".into());
        }
        Ok(self.current_job().unwrap())
    }

    fn job(&self, id: &str) -> Option<Value> {
        self.calls.push("job", [Value::text(id)]);
        self.current_job()
    }

    fn cancel(&self, id: &str) -> Option<Value> {
        self.calls.push("cancel", [Value::text(id)]);
        self.current_job()
    }
}

fn exposure_case(kind: &str, input: &Value) -> Value {
    let registry = Registry { input, calls: Calls::default() };
    let args = field(input, "args");
    if kind == "exposureDirectory" {
        return object([("result", exposure_directory(&registry, args)), ("calls", registry.calls.value())]);
    }
    let backend = input.get("areas").is_some().then_some(&registry as &dyn Exposure);
    let tools = exposure_mcp_tools(backend);
    let mut result = vec![("tools".into(), metadata(&tools))];
    if let Some(tool) = tools.iter().find(|tool| string(&tool.metadata, "name") == string(input, "name")) {
        result.push(("run".into(), capture(tool.run(args, None))));
    }
    result.push(("calls".into(), registry.calls.value()));
    Value::Obj(result)
}

#[test]
fn calculate_tool_matches_typescript() {
    assert!(!FIXTURES.is_empty());
    for (index, line) in FIXTURES.lines().enumerate() {
        let case = parse(line);
        let input = field(&case, "input");
        let kind = string(&case, "kind");
        let actual = match kind {
            "calculateTools" | "calculateRun" => calculate_case(kind, input),
            "CLOUD_TOOL_BUDGET" => Value::number(CLOUD_TOOL_BUDGET as f64),
            "toolSpecChars" | "cloudNeedsToolSearch" => cloud_case(kind, input),
            "SITES_TEXT_MAX" => Value::number(SITES_TEXT_MAX as f64),
            "sitesText" | "sitesTools" => sites_case(kind, input),
            "memoryTools" => memory_case(input),
            "exposureDirectory" | "exposureMcpTools" => exposure_case(kind, input),
            _ => panic!("unknown case kind {kind}"),
        };
        assert_eq!(actual.write(), field(&case, "expected").write(), "{kind} case {}", index + 1);
    }
}
