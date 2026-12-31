use std::collections::{HashMap, VecDeque};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use kesher_base::json::Value;
use kesher_core::agent_labels::{
    AgentLabels, HELPER_STEPS, LabelIo, MAX_LABELS, ProjectAgentIo, ProjectAgents, TypeError,
    agent_file_text, builtin_helpers, parse_agent_file,
};

#[derive(Default)]
struct FakeIo {
    now: f64,
    files: HashMap<PathBuf, String>,
    changes: Vec<Value>,
    writes: Vec<PathBuf>,
    syncs: Vec<PathBuf>,
    sync_error: Option<ErrorKind>,
    renames: Vec<(PathBuf, PathBuf)>,
    rename_errors: VecDeque<ErrorKind>,
    waits: Vec<u64>,
    warnings: Vec<String>,
}

impl FakeIo {
    fn read(&self, file: &Path) -> io::Result<String> {
        self.files.get(file).cloned().ok_or_else(|| ErrorKind::NotFound.into())
    }
}

impl LabelIo for FakeIo {
    fn now(&self) -> f64 {
        self.now
    }

    fn read_text(&mut self, file: &Path) -> io::Result<String> {
        self.read(file)
    }

    fn write_text(&mut self, file: &Path, text: &str) -> io::Result<()> {
        self.writes.push(file.to_owned());
        self.files.insert(file.to_owned(), text.to_owned());
        Ok(())
    }

    fn sync_written_file(&mut self, file: &Path) -> io::Result<()> {
        assert!(self.files.contains_key(file));
        self.syncs.push(file.to_owned());
        self.sync_error.take().map_or(Ok(()), |kind| Err(kind.into()))
    }

    fn rename(&mut self, from: &Path, to: &Path) -> io::Result<()> {
        assert_eq!(self.syncs.last().map(PathBuf::as_path), Some(from));
        self.renames.push((from.to_owned(), to.to_owned()));
        if let Some(kind) = self.rename_errors.pop_front() {
            return Err(kind.into());
        }
        assert_eq!(from.parent(), to.parent());
        let text = self.files.remove(from).expect("temporary file");
        self.files.insert(to.to_owned(), text);
        Ok(())
    }

    fn wait_ms(&mut self, millis: u64) {
        self.waits.push(millis);
    }

    fn changed(&mut self, run_id: &str) {
        self.changes.push(Value::text(run_id));
    }

    fn warn(&mut self, message: &str) {
        self.warnings.push(message.to_owned());
    }
}

impl ProjectAgentIo for FakeIo {
    fn now(&self) -> f64 {
        self.now
    }

    fn read_dir(&mut self, dir: &Path) -> io::Result<Vec<String>> {
        let names: Vec<_> = self.files.keys()
            .filter(|file| file.parent() == Some(dir))
            .map(|file| file.file_name().unwrap().to_str().unwrap().to_owned())
            .collect();
        if names.is_empty() { Err(ErrorKind::NotFound.into()) } else { Ok(names) }
    }

    fn size(&mut self, file: &Path) -> io::Result<u64> {
        Ok(self.read(file)?.len() as u64)
    }

    fn read_text(&mut self, file: &Path) -> io::Result<String> {
        self.read(file)
    }
}

fn list(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("array expected") };
    items
}

fn member<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).expect(key)
}

fn label_scenario(input: &Value) -> Value {
    let file = PathBuf::from("data").join("labels.json");
    let stored = member(input, "stored").as_str().unwrap().to_owned();
    let mut io = FakeIo { now: 42.9, files: HashMap::from([(file.clone(), stored)]), ..FakeIo::default() };
    let mut labels = AgentLabels::new(Some(file.clone()));
    labels.load(&mut io);
    let loaded = ["stale", "wrong", "bad/id", "empty"].into_iter()
        .map(|id| labels.get(id).cloned().unwrap_or(Value::Null)).collect();
    let edits = list(member(input, "edits")).iter().map(|edit| {
        let edit = list(edit);
        let id = edit[0].as_str().unwrap();
        let set = labels.set(id, &edit[1], &mut io);
        Value::Arr(vec![set.unwrap_or(Value::Null), labels.get(id).cloned().unwrap_or(Value::Null)])
    }).collect();
    labels.flush(&mut io);
    let saved = io.read(&file).unwrap();
    Value::Obj(vec![
        ("loaded".to_owned(), Value::Arr(loaded)),
        ("edits".to_owned(), Value::Arr(edits)),
        ("changes".to_owned(), Value::Arr(io.changes)),
        ("saved".to_owned(), Value::text(saved)),
    ])
}

fn label_capacity() -> Value {
    let mut io = FakeIo { now: 1.0, ..FakeIo::default() };
    let mut labels = AgentLabels::new(None);
    let input = Value::parse(r#"{"name":"שם"}"#).unwrap();
    for i in 0..MAX_LABELS {
        labels.set(&format!("h-{i}"), &input, &mut io);
    }
    labels.set("h-0", &Value::parse(r#"{"note":"חדש"}"#).unwrap(), &mut io);
    let last = format!("h-{MAX_LABELS}");
    labels.set(&last, &Value::parse(r#"{"name":"אחרון"}"#).unwrap(), &mut io);
    labels.flush(&mut io);
    assert!(io.writes.is_empty());
    Value::Arr(["h-0", "h-1", "h-2", &last].into_iter()
        .map(|id| labels.get(id).cloned().unwrap_or(Value::Null)).collect())
}

fn output(result: Result<Value, TypeError>) -> Value {
    result.unwrap_or_else(|_| Value::text("TypeError"))
}

fn project_scenario(input: &Value) -> Value {
    let mut project = ProjectAgents::default();
    let mut io = FakeIo { now: 100.0, ..FakeIo::default() };
    let Some(Value::Obj(entries)) = input.get("files") else {
        return output(project.project_agents(Some(input), false, &mut io));
    };
    let root = Path::new("project");
    let workspace = Value::text("project");
    for (file, body) in entries {
        let text = body.as_str().map_or_else(
            || " ".repeat(member(body, "padding").as_f64().unwrap() as usize + 1),
            str::to_owned,
        );
        io.files.insert(root.join(file), text);
    }
    let first = project.project_agents(Some(&workspace), true, &mut io).unwrap();
    let file = root.join(".kesher/agents/a.md");
    let before = member(input, "update").as_str().map(|update| {
        io.files.insert(file.clone(), update.to_owned()).unwrap()
    });
    io.now += 29_999.0;
    let cached = project.project_agents(Some(&workspace), false, &mut io).unwrap();
    io.now += 1.0;
    let expired = project.project_agents(Some(&workspace), false, &mut io).unwrap();
    if let Some(before) = before {
        io.files.insert(file, before);
    }
    let fresh = project.project_agents(Some(&workspace), true, &mut io).unwrap();
    Value::Arr(vec![first, cached, expired, fresh])
}

#[test]
fn matches_typescript() {
    for (index, line) in include_str!("fixtures/agent_labels.jsonl").lines().enumerate() {
        let case = Value::parse(line).expect("fixture JSON");
        let op = member(&case, "op").as_str().unwrap();
        let input = member(&case, "input");
        let actual = match op {
            "MAX_LABELS" => Value::number(MAX_LABELS as f64),
            "HELPER_STEPS" => Value::Obj(HELPER_STEPS.into_iter()
                .map(|(key, steps)| (key.to_owned(), Value::number(f64::from(steps))))
                .collect()),
            "builtinHelpers" => output(builtin_helpers(list(input).first())),
            "parseAgentFile" => {
                let input = list(input);
                output(parse_agent_file(&input[0], &input[1]).map(|value| value.unwrap_or(Value::Null)))
            }
            "agentFileText" => output(agent_file_text(input).map(Value::text)),
            "AgentLabels" => label_scenario(input),
            "AgentLabels capacity" => label_capacity(),
            "projectAgents" => project_scenario(input),
            _ => panic!("unknown operation {op}"),
        };
        assert_eq!(actual.write(), member(&case, "output").write(), "case {} ({op})", index + 1);
    }
}

#[test]
fn batches_and_retries_writes_in_the_label_folder() {
    let file = PathBuf::from("data").join("labels.json");
    let mut io = FakeIo {
        now: 10.0,
        rename_errors: VecDeque::from([ErrorKind::PermissionDenied, ErrorKind::ResourceBusy]),
        ..FakeIo::default()
    };
    let mut labels = AgentLabels::new(Some(file.clone()));
    let input = Value::parse(r#"{"name":"שם"}"#).unwrap();
    labels.set("first", &input, &mut io);
    io.now = 309.0;
    labels.set("second", &input, &mut io);
    assert_eq!(labels.write_deadline(), Some(310.0));
    labels.write_due(&mut io);
    assert!(io.writes.is_empty());
    io.now = 310.0;
    labels.write_due(&mut io);
    labels.flush(&mut io);
    assert_eq!(io.waits, [25, 50]);
    assert_eq!(io.writes.len(), 1);
    assert_eq!(io.syncs, io.writes);
    assert!(io.writes[0].file_name().unwrap().to_str().unwrap().starts_with("labels.json."));
    assert_eq!(io.renames, vec![(io.writes[0].clone(), file.clone()); 3]);
    assert_eq!(io.read(&file).unwrap(), r#"{"first":{"name":"שם","at":10},"second":{"name":"שם","at":309}}"#);
    assert!(io.warnings.is_empty());

    let mut restarted = AgentLabels::new(Some(file.clone()));
    restarted.load(&mut io);
    assert_eq!(restarted.get("second"), labels.get("second"));
    io.rename_errors.push_back(ErrorKind::NotFound);
    restarted.set("first", &Value::Null, &mut io);
    restarted.flush(&mut io);
    assert!(io.warnings[0].starts_with("[agents] could not save the agent names: "));
    assert_ne!(io.writes[0], io.writes[1]);
    assert!(io.read(&file).unwrap().contains("first"));
    restarted.set("second", &Value::Null, &mut io);
    restarted.flush(&mut io);
    assert_eq!(io.read(&file).unwrap(), "{}");

    let renames = io.renames.len();
    io.sync_error = Some(ErrorKind::Other);
    restarted.set("first", &input, &mut io);
    restarted.flush(&mut io);
    assert_eq!(io.renames.len(), renames);
    assert_eq!(io.warnings.len(), 2);
    assert_eq!(io.read(&file).unwrap(), "{}");
}

#[test]
fn discovery_caps_agent_count() {
    let mut io = FakeIo::default();
    for i in 0..25 {
        io.files.insert(Path::new("project/.kesher/agents").join(format!("{i:02}.md")), "---\ndescription: d\n---\nbody".to_owned());
    }
    let mut project = ProjectAgents::default();
    let agents = project.project_agents(Some(&Value::text("unused/../project")), false, &mut io).unwrap();
    assert_eq!(list(&agents).len(), 20);
    assert_eq!(member(&list(&agents)[19], "name").as_str(), Some("19"));
}
