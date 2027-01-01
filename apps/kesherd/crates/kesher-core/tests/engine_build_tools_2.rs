//! The golden fixture of `engine-build-tools-2.identity.test.ts`: every case, compared byte for byte.

use kesher_base::json::Value;
use kesher_core::engine_build_tools_2::{
    niagara_templates, texture_settings_cs, unity_build_tools, unity_pending_vfx, unity_vfx_cs, unity_vfx_tune_cs,
    unreal_build_tools, vfx_budget_note, vfx_diff, UnityEditDeps, UnityTool, UnrealBridge, UnrealTool,
};

fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

fn unity_tool(name: &str) -> UnityTool {
    unity_build_tools().into_iter().find(|t| t.spec.get("name").and_then(Value::as_str) == Some(name)).unwrap()
}

fn unreal_tool(name: &str) -> UnrealTool {
    unreal_build_tools().into_iter().find(|t| t.spec.get("name").and_then(Value::as_str) == Some(name)).unwrap()
}

#[test]
fn engine_build_tools_2_match_the_fixture() {
    for (index, line) in include_str!("fixtures/engine_build_tools_2.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap_or_else(|| panic!("line {}: not JSON", index + 1));
        let kind = case.get("kind").and_then(Value::as_str).unwrap_or("");
        let input = case.get("input").cloned().unwrap_or(Value::Null);
        let actual = match kind {
            "NIAGARA_TEMPLATES" => niagara_templates(),
            "unityBuildTools" => Value::Arr(unity_build_tools().iter().map(|t| {
                let mut members = vec![
                    ("name".into(), t.spec.get("name").cloned().unwrap_or(Value::Null)),
                    ("description".into(), t.spec.get("description").cloned().unwrap_or(Value::Null)),
                    ("risk".into(), text(t.risk)),
                ];
                if let Some(ask) = t.ask_first {
                    members.push(("askFirst".into(), text(ask)));
                }
                Value::Obj(members)
            }).collect()),
            "unrealBuildTools" => Value::Arr(unreal_build_tools().iter().map(|t| {
                let mut members = vec![
                    ("name".into(), t.spec.get("name").cloned().unwrap_or(Value::Null)),
                    ("description".into(), t.spec.get("description").cloned().unwrap_or(Value::Null)),
                    ("risk".into(), text(t.risk)),
                ];
                if let Some(ask) = t.ask_first {
                    members.push(("askFirst".into(), text(ask)));
                }
                Value::Obj(members)
            }).collect()),
            "vfxBudgetNote" => text(vfx_budget_note(&input)),
            "vfxDiff" => {
                let engine = input.get("engine").and_then(Value::as_str).unwrap_or("");
                let spec = input.get("spec").cloned().unwrap_or(Value::Null);
                let target = input.get("target").and_then(Value::as_str);
                let undo = input.get("undo").and_then(Value::as_str).unwrap_or("");
                vfx_diff(engine, &spec, target, undo)
            }
            "unityVfxCs" => text(unity_vfx_cs(&input)),
            "unityVfxTuneCs" => {
                let target = input.get("target").and_then(Value::as_str).unwrap_or("");
                let spec = input.get("spec").cloned().unwrap_or(Value::Null);
                text(unity_vfx_tune_cs(target, &spec))
            }
            "unityPendingVfx" => {
                let project = input.get("project").and_then(Value::as_str).unwrap_or("");
                let name = input.get("name").and_then(Value::as_str).unwrap_or("");
                // A file path: the fixture has it with `/`.
                text(unity_pending_vfx(project, name).replace(std::path::MAIN_SEPARATOR, "/"))
            }
            "textureSettingsCs" => {
                let paths: Vec<String> = match input.get("paths") {
                    Some(Value::Arr(items)) => items.iter().filter_map(|p| p.as_str().map(str::to_string)).collect(),
                    _ => Vec::new(),
                };
                let kind = input.get("kind").and_then(Value::as_str).unwrap_or("");
                let max_size = input.get("maxSize").and_then(Value::as_f64).unwrap_or(0.0);
                let compression = input.get("compression").and_then(Value::as_str).unwrap_or("");
                let mipmaps = matches!(input.get("mipmaps"), Some(Value::Bool(true)));
                text(texture_settings_cs(&paths, kind, max_size, compression, mipmaps))
            }
            "schema" => {
                let name = input.as_str().unwrap_or("").to_string();
                let unity = unity_build_tools().into_iter().map(|t| t.spec);
                unity
                    .chain(unreal_build_tools().into_iter().map(|t| t.spec))
                    .find(|spec| spec.get("name").and_then(Value::as_str) == Some(name.as_str()))
                    .and_then(|spec| spec.get("inputSchema").cloned())
                    .expect("tool")
            }
            "unity" => run_unity(&input),
            "unreal" => run_unreal(&input),
            _ => panic!("line {}: unknown kind {kind}", index + 1),
        };
        let expected = case.get("result").unwrap();
        if actual.write() != expected.write() {
            let (a, b) = (actual.write(), expected.write());
            let pos = a.bytes().zip(b.bytes()).position(|(x, y)| x != y).unwrap_or(a.len().min(b.len()));
            panic!("line {}: {kind} {} first diff at byte {pos}: actual {:?} vs expected {:?}", index + 1, case.get("label").and_then(Value::as_str).unwrap_or(""), a[pos..pos + 40.min(a.len() - pos)].escape_debug().to_string(), b[pos..pos + 40.min(b.len() - pos)].escape_debug().to_string());
        }
    }
}

/// Records what a tool asked of the editor.
struct Editor {
    host: Value,
    calls: std::cell::RefCell<Vec<Value>>,
}

const NOW: &str = "2027-01-15T08:00:00.000Z";

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

impl Editor {
    fn new(input: &Value) -> Editor {
        Editor { host: input.get("host").cloned().unwrap_or(Value::Null), calls: Default::default() }
    }
    fn said(&self, key: &str) -> String {
        self.host.get(key).and_then(Value::as_str).unwrap_or("").to_string()
    }
    fn is(&self, key: &str) -> bool {
        matches!(self.host.get(key), Some(Value::Bool(true)))
    }
    fn done(&self, preview: String, output: Result<String, String>) -> Value {
        let output = match output {
            Ok(said) => object(vec![("ok", Value::text(said))]),
            Err(why) => object(vec![("err", Value::text(why))]),
        };
        object(vec![("preview", Value::text(preview)), ("output", output), ("calls", Value::Arr(self.calls.borrow().clone()))])
    }
}

impl UnityEditDeps for Editor {
    fn project(&self) -> Option<String> {
        self.is("project").then(|| "C:/proj".to_string())
    }
    fn need(&self) -> Result<(), String> {
        match self.said("need") {
            why if why.is_empty() => Ok(()),
            why => Err(why),
        }
    }
    fn eval_cs(&self, code: &str) -> String {
        self.calls.borrow_mut().push(object(vec![("eval", Value::text(code))]));
        self.said("said")
    }
    fn now_iso(&self) -> String {
        NOW.to_string()
    }
    fn write_pending(&self, _project: &str, file: &str, content: &str) -> Result<(), String> {
        let name = file.rsplit(['/', '\\']).next().unwrap_or(file);
        let content = Value::parse(content).ok_or("not JSON")?;
        self.calls.borrow_mut().push(object(vec![("file", Value::text(name)), ("content", content)]));
        Ok(())
    }
}

impl UnrealBridge for Editor {
    fn connected(&self) -> bool {
        self.is("connected")
    }
    fn available(&self) -> bool {
        self.is("available")
    }
    fn request(&self, method: &str, args: &Value) -> Result<Value, String> {
        self.calls.borrow_mut().push(object(vec![("method", Value::text(method)), ("args", args.clone())]));
        let mut answer = vec![("spawned", Value::number(3.0)), ("asset", Value::text("/Game/A")), ("template", Value::text("/Niagara/T"))];
        if let Some(missing) = self.host.get("missing") {
            answer.push(("missing", missing.clone()));
        }
        if !self.said("placed").is_empty() {
            answer.push(("placed", Value::text(self.said("placed"))));
        }
        Ok(object(answer))
    }
    fn project(&self) -> Option<String> {
        Some(self.said("project")).filter(|p| !p.is_empty())
    }
    fn enqueue(&self, entry: &Value) {
        self.calls.borrow_mut().push(object(vec![("entry", entry.clone())]));
    }
    fn schedule_sync(&self) {
        self.calls.borrow_mut().push(object(vec![("sync", Value::Bool(true))]));
    }
    fn now_iso(&self) -> String {
        NOW.to_string()
    }
}

fn run_unity(case: &Value) -> Value {
    let editor = Editor::new(case);
    let tool = unity_tool(case.get("tool").and_then(Value::as_str).unwrap_or(""));
    let input = case.get("input").cloned().unwrap_or(Value::Null);
    let preview = tool.preview(&input, &editor);
    let output = tool.run(&input, &editor);
    editor.done(preview, output)
}

fn run_unreal(case: &Value) -> Value {
    let editor = Editor::new(case);
    let tool = unreal_tool(case.get("tool").and_then(Value::as_str).unwrap_or(""));
    let input = case.get("input").cloned().unwrap_or(Value::Null);
    let preview = tool.preview(&input, &editor);
    let output = tool.run(&input, &editor);
    editor.done(preview, output)
}
