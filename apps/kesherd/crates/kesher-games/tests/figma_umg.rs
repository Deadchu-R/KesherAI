//! GE1.2: the Figma widgets and the graph tools give what the TypeScript gives (tools/identity/fixtures/figma-umg.ts
//! writes the fixture; made-up frames, and a stand-in editor and model).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use kesher_core::json::Value;
use kesher_games::figma_umg::*;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn of<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("no {k}"))
}

fn text(v: &Value) -> &str {
    v.as_str().expect("text")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn yes(v: &Value, k: &str) -> bool {
    v.get(k) == Some(&Value::Bool(true))
}

/// The stand-ins of the fixture's scene.
struct Fake<'a> {
    scene: &'a Value,
    graphs: usize,
    log: Vec<Value>,
}

impl<'a> Fake<'a> {
    fn new(scene: &'a Value) -> Fake<'a> {
        Fake { scene, graphs: 0, log: Vec::new() }
    }
    fn say(&mut self, what: &str, rest: Vec<Value>) {
        let mut line = vec![Value::text(what)];
        line.extend(rest);
        self.log.push(Value::Arr(line));
    }
    /// A text in the scene is a thrown error.
    fn take(v: Option<&Value>) -> Result<Value, String> {
        match v {
            Some(Value::Str(why)) => Err(why.clone()),
            other => Ok(other.cloned().unwrap_or(Value::Null)),
        }
    }
}

impl GraphHost for Fake<'_> {
    fn graph(&mut self, path: &str) -> Result<Value, String> {
        self.say("graph", vec![Value::text(path)]);
        let next = items(of(self.scene, "graphs")).get(self.graphs).ok_or("no graph")?;
        self.graphs += 1;
        Self::take(Some(next))
    }
    fn list(&mut self) -> Result<Value, String> {
        Ok(of(self.scene, "list").clone())
    }
    fn connected(&self) -> bool {
        yes(self.scene, "connected")
    }
    fn available(&self) -> bool {
        yes(self.scene, "available")
    }
    fn offline(&mut self, commands: &Value) -> Result<Vec<Value>, String> {
        self.say("offline", vec![commands.clone()]);
        match self.scene.get("offline") {
            Some(Value::Arr(answers)) => Ok(answers.clone()),
            _ => Err("no editor".to_string()),
        }
    }
    fn remember(&mut self, path: &str, graph: &Value) -> Result<(), String> {
        self.say("remember", vec![Value::text(path), graph.clone()]);
        Ok(())
    }
    fn project(&mut self) -> Result<Option<String>, String> {
        self.say("project", Vec::new());
        Ok(self.scene.get("project").map(|p| text(p).to_string()))
    }
    fn enqueue(&mut self, change: &Value) -> Result<String, String> {
        self.say("enqueue", vec![change.clone()]);
        Ok("q1".to_string())
    }
    fn request(&mut self, command: &str, args: &Value, timeout_ms: u64) -> Result<Value, String> {
        self.say("request", vec![Value::text(command), args.clone(), Value::number(timeout_ms as f64)]);
        Self::take(self.scene.get(if command == "apply" { "apply" } else { "compile" }))
    }
    fn ask_model(&mut self, _: Kind, _: &str, _: &Value, _: &str, _: &str) -> Result<String, String> {
        Ok(text(of(self.scene, "model")).to_string())
    }
    fn parse_ops(&mut self, answer: &str) -> Result<(Vec<Value>, String), String> {
        let j = Value::parse(answer).ok_or("not JSON")?;
        Ok((items(of(&j, "ops")).to_vec(), text(of(&j, "note")).to_string()))
    }
    fn proposal_items(&mut self, _: &Value, graph_name: &str, ops: &[Value]) -> Value {
        Value::Arr(ops.iter().map(|o| Value::Str(format!("{graph_name} {}", text(of(o, "op"))))).collect())
    }
    fn summarize_change(&mut self, before: &Value, after: &Value, _: &str, _: Kind) -> Option<Value> {
        if after.get("bad").is_some() {
            return None;
        }
        let members = [("from", before.get("name")), ("to", after.get("name"))];
        Some(obj(members.into_iter().filter_map(|(k, v)| v.map(|v| (k, v.clone()))).collect()))
    }
    fn change_line(&self, change: &Value) -> String {
        let name = |k| change.get(k).and_then(Value::as_str).unwrap_or("undefined");
        format!("changed {} to {}", name("from"), name("to"))
    }
    fn graph_code(&self, nodes: &Value) -> String {
        items(nodes).iter().map(text).collect::<Vec<_>>().join("\n")
    }
    fn test_blueprint(&mut self, _: &str, _: f64, _: bool) -> Result<TestRun, String> {
        unreachable!("the test case has its own host")
    }
    fn save_image(&mut self, _: &[u8]) -> Result<Option<String>, String> {
        unreachable!("the test case has its own host")
    }
}

/// The host of one Play In Editor case.
struct Player<'a> {
    case: &'a Value,
    asked: Value,
}

impl GraphHost for Player<'_> {
    fn test_blueprint(&mut self, path: &str, seconds: f64, place: bool) -> Result<TestRun, String> {
        self.asked = obj(vec![("path", Value::text(path)), ("seconds", Value::number(seconds)), ("place", Value::Bool(place))]);
        let picture = yes(self.case, "picture").then(|| b"png".to_vec());
        Ok(TestRun { picture, described: format!("{}{path}", "t".repeat(7995)) })
    }
    fn save_image(&mut self, _: &[u8]) -> Result<Option<String>, String> {
        Ok(yes(self.case, "keep").then(|| "img1".to_string()))
    }
    fn graph(&mut self, _: &str) -> Result<Value, String> {
        unreachable!()
    }
    fn list(&mut self) -> Result<Value, String> {
        unreachable!()
    }
    fn connected(&self) -> bool {
        unreachable!()
    }
    fn available(&self) -> bool {
        unreachable!()
    }
    fn offline(&mut self, _: &Value) -> Result<Vec<Value>, String> {
        unreachable!()
    }
    fn remember(&mut self, _: &str, _: &Value) -> Result<(), String> {
        unreachable!()
    }
    fn project(&mut self) -> Result<Option<String>, String> {
        unreachable!()
    }
    fn enqueue(&mut self, _: &Value) -> Result<String, String> {
        unreachable!()
    }
    fn request(&mut self, _: &str, _: &Value, _: u64) -> Result<Value, String> {
        unreachable!()
    }
    fn ask_model(&mut self, _: Kind, _: &str, _: &Value, _: &str, _: &str) -> Result<String, String> {
        unreachable!()
    }
    fn parse_ops(&mut self, _: &str) -> Result<(Vec<Value>, String), String> {
        unreachable!()
    }
    fn proposal_items(&mut self, _: &Value, _: &str, _: &[Value]) -> Value {
        unreachable!()
    }
    fn summarize_change(&mut self, _: &Value, _: &Value, _: &str, _: Kind) -> Option<Value> {
        unreachable!()
    }
    fn change_line(&self, _: &Value) -> String {
        unreachable!()
    }
    fn graph_code(&self, _: &Value) -> String {
        unreachable!()
    }
}

fn kind_of(v: &Value) -> Kind {
    if text(v) == "unity" { Kind::Unity } else { Kind::Unreal }
}

fn answered(r: Result<Value, String>) -> Value {
    match r {
        Ok(v) => obj(vec![("ok", v)]),
        Err(e) => obj(vec![("error", Value::Str(e))]),
    }
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("figma-umg") {
        let input = of(&case, "in");
        let got = match text(of(&case, "fn")) {
            "widgets" => {
                let taken: Vec<&str> = items(of(input, "taken")).iter().map(text).collect();
                let max = of(input, "max").as_f64().unwrap() as usize;
                figma_to_widget_ops(of(input, "frame"), text(of(input, "parent")), &taken, max, yes(input, "canvas"))
            }
            "change" => {
                let scene = of(input, "scene");
                let asked = of(input, "input");
                let mut host = Fake::new(scene);
                let card = change_preview(asked);
                let out = change_graph(kind_of(of(scene, "kind")), asked, of(input, "model").as_str(), &mut host);
                obj(vec![("card", Value::Str(card)), ("out", answered(out.map(Value::Str))), ("log", Value::Arr(host.log))])
            }
            "edit" => {
                let mut host = Fake::new(input);
                let edit = Edit { path: "p", graph: None, request: "r", ops: None, propose: false };
                let got = edit_graph(kind_of(of(input, "kind")), &mut host, "m", &edit);
                obj(vec![("edit", answered(got)), ("log", Value::Arr(host.log))])
            }
            "list" => {
                let scene = obj(vec![("list", of(input, "list").clone())]);
                Value::Str(list_graphs(of(input, "input"), &mut Fake::new(&scene)).unwrap())
            }
            "read" => {
                let scene = obj(vec![("graphs", Value::Arr(vec![input.clone()]))]);
                Value::Str(read_graph(&obj(vec![("path", Value::text("p"))]), &mut Fake::new(&scene)).unwrap())
            }
            "specs" => Value::Arr(tool_specs(kind_of(input))),
            "test" => {
                let asked = of(input, "input");
                let mut host = Player { case: input, asked: Value::Null };
                let card = test_preview(asked);
                let got = test_graph(asked, &mut host).unwrap();
                obj(vec![
                    ("card", Value::Str(card)),
                    ("asked", host.asked),
                    ("output", Value::Str(got.output)),
                    ("id", got.asset_id.map_or(Value::Null, Value::Str)),
                    ("pictures", Value::number(f64::from(u8::from(got.picture.is_some())))),
                ])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), of(&case, "out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 50, "{checked}");
}
