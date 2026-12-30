use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use kesher_base::json::Value;
use kesher_core::material_graph_tool::{
    DirEntry, MATERIAL_GRAPH_NOTE, MaterialDoc, MaterialGraphHost, MaterialLoader, ToolFiles, ToolResult, VERSE_NOTE,
    graph_name, load_material_doc, material_graph_tool, uefn_projects, uefn_tools,
};

#[cfg(windows)]
const CWD: &str = "Q:\\sandbox";
#[cfg(not(windows))]
const CWD: &str = "/sandbox";

fn text(value: &str) -> Value { Value::text(value) }

fn object(members: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn list(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn get_text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn literal(json: &str) -> Value { Value::parse(json).expect("valid test JSON") }

fn report(result: ToolResult<Value>) -> Value {
    result.unwrap_or_else(|error| object([("error", Value::text(error))]))
}

fn native(path: &str) -> String { path.replace('/', std::path::MAIN_SEPARATOR_STR) }

fn absolute(path: &str) -> String { format!("{CWD}{}{}", std::path::MAIN_SEPARATOR, native(path)) }

#[derive(Clone)]
struct Fake {
    config: Value,
    trace: Rc<RefCell<Vec<Value>>>,
    files: HashMap<String, String>,
}

impl Fake {
    fn new(config: &Value) -> Self {
        let files = match config.get("files") {
            Some(Value::Obj(members)) => members.iter().map(|(key, value)| (key.clone(), value.as_str().unwrap().into())).collect(),
            _ => HashMap::new(),
        };
        Self { config: config.clone(), trace: Rc::default(), files }
    }

    fn record(&self, op: &str, args: impl IntoIterator<Item = Value>) {
        self.trace.borrow_mut().push(Value::Arr(std::iter::once(text(op)).chain(args).collect()));
    }

    fn path(&self, op: &str, path: &str, args: impl IntoIterator<Item = Value>) -> String {
        let path = path.replace('\\', "/");
        let base = CWD.replace('\\', "/");
        let key = path.strip_prefix(&format!("{base}/")).unwrap_or(&path).to_owned();
        self.record(op, std::iter::once(text(&key)).chain(args));
        key
    }

    fn dirs(&self, key: &str) -> ToolResult<&[Value]> {
        let entries = self.config.get("dirs").and_then(|dirs| dirs.get(key));
        entries.map(|entries| list(Some(entries))).ok_or_else(|| "missing".into())
    }

    fn use_or(&self, name: &str, default: impl FnOnce() -> Value) -> Value {
        self.config.get(name).cloned().unwrap_or_else(default)
    }
}

impl ToolFiles for Fake {
    fn cwd(&self) -> &str { CWD }
    fn home(&self) -> &str { "home" }

    fn read(&mut self, path: &str) -> ToolResult<String> {
        let key = self.path("read", path, [text("utf8")]);
        self.files.get(&key).cloned().ok_or_else(|| "missing".into())
    }

    fn mkdir(&mut self, path: &str) -> ToolResult<()> {
        self.path("mkdir", path, [object([("recursive", Value::Bool(true))])]);
        Ok(())
    }

    fn write(&mut self, path: &str, content: &str, encoding: Option<&str>) -> ToolResult<()> {
        let key = self.path("write", path, std::iter::once(text(content)).chain(encoding.map(text)));
        self.files.insert(key, content.into());
        Ok(())
    }

    fn realpath(&mut self, path: &str) -> ToolResult<String> {
        let key = self.path("realpath", path, []);
        Ok(absolute(self.config.get("real").and_then(|real| real.get(&key)).and_then(Value::as_str).unwrap_or(&key)))
    }

    fn names(&mut self, path: &str) -> ToolResult<Vec<String>> {
        let key = self.path("names", path, []);
        Ok(self.dirs(&key)?.iter().map(|entry| get_text(entry, "name").into()).collect())
    }

    fn entries(&mut self, path: &str) -> ToolResult<Vec<DirEntry>> {
        let key = self.path("entries", path, []);
        Ok(self.dirs(&key)?.iter().map(|entry| DirEntry {
            name: get_text(entry, "name").into(),
            is_directory: entry.get("directory") == Some(&Value::Bool(true)),
        }).collect())
    }

    fn exists(&mut self, path: &str) -> bool {
        let key = self.path("exists", path, []);
        self.dirs(&key).is_ok()
    }
}

impl MaterialGraphHost for Fake {
    type Doc = Self;

    fn load(&mut self) -> ToolResult<Self::Doc> {
        self.record("load", []);
        match self.config.get("loadError").and_then(Value::as_str) {
            Some(message) => Err(message.into()),
            None => Ok(self.clone()),
        }
    }

    fn unity_project(&mut self) -> Option<String> {
        self.record("project", []);
        if self.config.get("realRoot") == Some(&Value::Bool(true)) {
            return Some(CWD.strip_suffix("sandbox").unwrap().into());
        }
        self.config.get("project").and_then(Value::as_str).map(absolute)
    }
}

impl MaterialLoader for Fake {
    type Doc = Self;

    fn import(&mut self, url: &str) -> ToolResult<Self::Doc> {
        self.record("import", [text(url)]);
        if url.contains("missing") { Err("ERR_MODULE_NOT_FOUND".into()) } else { Ok(self.clone()) }
    }
}

impl MaterialDoc for Fake {
    fn starter_doc(&mut self, options: &Value) -> ToolResult<Value> {
        self.record("starter", [options.clone()]);
        Ok(self.use_or("starter", || literal(r#"{"version":1,"name":"Rock","nodes":[{"id":"out"},{"id":"color"}],"links":[{}]}"#)))
    }

    fn apply_material_ops(&mut self, doc: &Value, ops: &[Value]) -> ToolResult<Value> {
        let mut args = vec![doc.clone()];
        if self.config.get("expandedOps").is_some() {
            args.extend([Value::Num(ops.len().to_string()), ops[0].clone(), ops[ops.len() - 1].clone()]);
        } else {
            args.push(Value::Arr(ops.to_vec()));
        }
        self.record("apply", args);
        Ok(self.use_or("applied", || object([
            ("doc", literal(r#"{"version":1,"name":"Rock","nodes":[{"id":"out"},{"id":"color"},{"id":"r"}],"links":[{}]}"#)),
            ("results", Value::Arr(vec![object([("ok", Value::Bool(true))]); ops.len()])),
        ])))
    }

    fn validate_material_doc(&mut self, doc: &Value) -> ToolResult<Value> {
        self.record("validate", [doc.clone()]);
        Ok(self.use_or("validate", || literal(r#"{"ok":true,"issues":[]}"#)))
    }

    fn export_shader_graph(&mut self, doc: &Value, options: &Value) -> ToolResult<Value> {
        self.record("unity", [doc.clone(), options.clone()]);
        Ok(self.use_or("unity", || literal(r#"{"ok":true,"text":"shader שלום"}"#)))
    }

    fn unreal_material_command(&mut self, doc: &Value) -> ToolResult<Value> {
        self.record("unreal", [doc.clone()]);
        Ok(self.use_or("unreal", || literal(r#"{"ok":true,"args":{"name":"שלום"},"command":"material"}"#)))
    }
}

fn with_trace(result: Value, host: &Fake) -> Value {
    object([("result", result), ("trace", Value::Arr(host.trace.borrow().clone()))])
}

fn tool_result(metadata: Value, preview: Option<String>, run: Value) -> Value {
    let Value::Obj(mut members) = metadata else { unreachable!() };
    if let Some(preview) = preview { members.push(("preview".into(), Value::text(preview))); }
    members.push(("run".into(), run));
    Value::Obj(members)
}

fn material(host: &mut Fake, input: &Value) -> Value {
    let mut input = input.clone();
    if let Some(count) = host.config.get("expandedOps").and_then(Value::as_f64) {
        let Value::Obj(members) = &mut input else { unreachable!() };
        let ops = (0..count as usize).map(|index| object([("index", Value::Num(index.to_string()))])).collect();
        members.push(("ops".into(), Value::Arr(ops)));
    }
    let tool = material_graph_tool("graphs");
    let run = report(tool.run(host, &input));
    let result = tool_result(tool.metadata(), Some(tool.preview(&input)), run);
    with_trace(result, host)
}

fn uefn(case: &Value, host: &mut Fake, input: &Value) -> Value {
    let index = case.get("index").and_then(Value::as_f64).unwrap() as usize;
    let tool = uefn_tools(Some("home"))[index];
    let mut run = report(tool.run(host, input));
    if index == 0 && get_text(&run, "output").contains("Arena:") {
        run = object([("output", Value::text(get_text(&run, "output").replace('\\', "/")))]);
    }
    with_trace(tool_result(tool.metadata(), tool.preview(input), run), host)
}

#[test]
fn typescript_identity() {
    for (index, line) in include_str!("fixtures/material_graph_tool.jsonl").lines().enumerate() {
        let case = literal(line);
        let kind = get_text(&case, "kind");
        let input = case.get("input").unwrap_or(&Value::Null);
        let mut host = Fake::new(case.get("scenario").unwrap_or(&Value::Null));
        let actual = match kind {
            "notes" => Value::Arr(vec![text(MATERIAL_GRAPH_NOTE), text(VERSE_NOTE)]),
            "name" => Value::text(graph_name(case.get("input"))),
            "load" | "loadError" => {
                let loaded = load_material_doc(&mut host, CWD, input.as_str().unwrap());
                let trace = host.trace.borrow();
                let args = list(trace.first());
                let url = args[1].as_str().unwrap();
                let cwd_url = format!("file:///{}", CWD.replace('\\', "/").trim_start_matches('/'));
                let portable = url.replace(&cwd_url, "file:///<cwd>");
                if kind == "load" {
                    assert_eq!(portable, format!("file:///<cwd>/{}", input.as_str().unwrap()));
                } else {
                    assert_eq!(portable, get_text(&case, "fileUrl"));
                }
                report(loaded.map(|_| Value::Arr(vec![text("function"); 5])))
            }
            "material" => material(&mut host, input),
            "projects" => {
                let home = host.config.get("home").and_then(Value::as_str).map(str::to_owned);
                let projects = uefn_projects(&mut host, home.as_deref());
                let result = projects.into_iter().map(|project| object([
                    ("name", Value::text(project.name)),
                    ("path", Value::text(project.path.replace('\\', "/"))),
                    ("content", Value::text(project.content.replace('\\', "/"))),
                ])).collect();
                with_trace(Value::Arr(result), &host)
            }
            "uefn" => uefn(&case, &mut host, input),
            _ => panic!("unknown case {kind}"),
        };
        assert_eq!(actual.write(), case.get("expected").unwrap().write(), "line {}: {kind} {}", index + 1, get_text(&case, "label"));
    }
}
