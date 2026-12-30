use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};

use kesher_base::json::Value;
use kesher_tools::companion_status_tool::{
    FanoutContext, FanoutHost, FanoutRequest, FanoutResult, TimedHop, WORKSPACE_KIND,
    WORKSPACE_NOTE, companion_status_text, companion_status_tools, devices_status_tools,
    fanout_tool, fanout_trace, figma_comments_tools, game_workspace_tool, hop_line, hops_summary,
    paired_devices_text, pick_project,
};

const GOLDEN: &str = include_str!("../../kesher-core/tests/fixtures/companion_status_tool.jsonl");

fn object(fields: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    value.get(name).unwrap_or(&Value::Null)
}

fn list(value: &Value) -> &[Value] {
    match value {
        Value::Arr(items) => items,
        _ => panic!("expected an array: {}", value.write()),
    }
}

fn string(value: &Value, name: &str) -> String {
    field(value, name).as_str().expect(name).into()
}

fn flag(value: &Value, name: &str) -> bool {
    field(value, name) == &Value::Bool(true)
}

fn snapshot(descriptor: Value, result: Value) -> Value {
    object([("descriptor", descriptor), ("result", result)])
}

fn captured(result: Result<Value, String>) -> Value {
    result.unwrap_or_else(|error| object([("thrown", Value::text(error))]))
}

struct Script<'a> {
    input: &'a Value,
    turns: &'a RefCell<Vec<Value>>,
}

impl FanoutHost for Script<'_> {
    fn current_model(&mut self) -> Option<String> {
        field(self.input, "lead").as_str().map(str::to_owned)
    }

    fn research_model(&mut self, lead: &str) -> Result<String, String> {
        Ok(field(self.input, "worker").as_str().unwrap_or(lead).into())
    }

    fn synthesize(
        &mut self,
        request: FanoutRequest<'_>,
        on_hop: &mut dyn FnMut(&Value) -> Result<(), String>,
    ) -> Result<FanoutResult, String> {
        let mut result = FanoutResult { answer: String::new(), hops: Vec::new(), reports: 0 };
        let turns = &self.turns;
        let mut emit = |model, hop| {
            turns.borrow_mut().push(Value::text(model));
            on_hop(&hop)?;
            result.hops.push(hop);
            Ok::<_, String>(())
        };
        let args = field(self.input, "args");
        let raw = string(args, "question");
        let expected = if raw.starts_with("  למה?") { "למה? עכשיו" } else { &raw };
        assert_eq!(request.question, expected);
        assert_eq!(request.workers, field(args, "workers").as_f64());

        emit(request.lead, object([("role", Value::text("planner"))]))?;
        if request.stop.load(Ordering::Relaxed) {
            return Ok(result);
        }
        let report = field(self.input, "report");
        for (index, subtask) in list(field(self.input, "subtasks")).iter().enumerate() {
            let failed = flag(self.input, "failAll") || (index == 0 && flag(self.input, "failFirst"));
            let mut fields = vec![
                ("role", Value::text("worker")),
                ("index", Value::number(index as f64)),
                ("subtask", subtask.clone()),
            ];
            if failed {
                fields.push(("failed", Value::Bool(true)));
            } else {
                fields.push(("report", report.clone()));
                result.reports += 1;
            }
            emit(request.worker, object(fields))?;
        }
        if result.reports > 0 {
            result.answer = string(self.input, "answer");
            emit(request.lead, object([("role", Value::text("synthesizer")), ("text", Value::text(&result.answer))]))?;
        }
        Ok(result)
    }
}

fn fanout_case(input: &Value) -> Value {
    let turns = RefCell::new(Vec::new());
    let mut tool = fanout_tool(Script { input, turns: &turns });
    let mut clock = 1000.0;
    let mut progress = Vec::new();
    let stop = AtomicBool::new(flag(input, "stopped"));
    let result = (tool.run)(field(input, "args"), FanoutContext {
        now: &mut || {
            let at = clock;
            clock += 1.0;
            at
        },
        progress: &mut |line| progress.push(Value::text(line)),
        stop: &stop,
    });
    object([
        ("descriptor", tool.descriptor),
        ("result", captured(result)),
        ("progress", Value::Arr(progress)),
        ("turns", Value::Arr(turns.take())),
    ])
}

fn run(kind: &str, input: &Value) -> Value {
    let now = || field(input, "at").as_f64().expect("fixture clock");
    let present = |v: &Value| (v != &Value::Null).then(|| v.clone());
    match kind {
        "companionStatusText" => Value::text(companion_status_text(Some(input))),
        "companionStatusTools" => {
            let [mut tool] = companion_status_tools(|| {
                if flag(input, "reject") { Err("offline".into()) } else { Ok(present(field(input, "status"))) }
            }, now);
            snapshot(tool.descriptor, (tool.run)())
        }
        "pairedDevicesText" => captured(paired_devices_text(Some(input)).map(Value::text)),
        "devicesStatusTools" => {
            let [mut tool] = devices_status_tools(|| present(input));
            snapshot(tool.descriptor, captured((tool.run)()))
        }
        "figmaCommentsTools" => {
            let [mut tool] = figma_comments_tools(now);
            snapshot(tool.descriptor, captured((tool.run)(field(input, "args"))))
        }
        "workspaceConstants" => object([("kind", Value::text(WORKSPACE_KIND)), ("note", Value::text(WORKSPACE_NOTE))]),
        "pickProject" => {
            let all = list(field(input, "all"));
            let want = string(input, "want");
            let current = field(input, "current").as_str();
            match pick_project(all, &want, current) {
                Ok(project) => object([("project", project.clone())]),
                Err(error) => object([("error", Value::text(error))]),
            }
        }
        "gameWorkspaceTool" => {
            let all = list(field(input, "all"));
            let mut tool = game_workspace_tool(
                || if flag(input, "reject") { Err("discovery failed".into()) } else { Ok(all.to_vec()) },
                || field(input, "current").as_str().map(str::to_owned),
            );
            snapshot(tool.descriptor, captured((tool.run)(field(input, "args"))))
        }
        "hopLine" => captured(hop_line(input).map(Value::text)),
        "hopsSummary" => captured(hops_summary(list(input)).map(Value::text)),
        "fanoutTrace" => {
            let hops: Vec<_> = list(field(input, "hops")).iter().map(|item| TimedHop {
                hop: field(item, "hop"), model: field(item, "model"), ms: field(item, "ms"),
            }).collect();
            fanout_trace(field(input, "question"), &hops, field(input, "ms"), field(input, "at")).unwrap_or(Value::Null)
        }
        "fanoutTool" => fanout_case(input),
        _ => panic!("unknown case {kind}"),
    }
}

#[test]
fn companion_status_tool_identity() {
    for (index, line) in GOLDEN.lines().enumerate() {
        let case = Value::parse(line).expect("golden case");
        let kind = string(&case, "kind");
        let input = field(&case, "input");
        let result = run(&kind, input);
        // Compare the full JSONL line so text as well as JSON member order must match.
        let actual = object([("kind", Value::text(&kind)), ("input", input.clone()), ("output", result)]);
        assert_eq!(actual.write(), line, "{kind}, fixture line {}", index + 1);
    }
}
