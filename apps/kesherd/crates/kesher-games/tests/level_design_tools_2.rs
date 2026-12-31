use std::path::PathBuf;

use kesher_base::json::Value;
use kesher_games::level_design_tools_2::{LEVEL_NOTE, LevelBridge, LevelEngines, ask_first, level_design_tools, level_writes, preview, run};
use kesher_games::scene_diff_build::SceneEngine;
use kesher_games::unity_scene::{Builtin, ReadOnly, UnityLook, UnityObject, UnityUi};
use kesher_games::unreal_tools::Bridge;

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn floats(v: &Value) -> Vec<f64> {
    let Value::Arr(items) = v else { panic!("array") };
    items.iter().map(|n| n.as_f64().unwrap()).collect()
}

fn triple(v: &Value, key: &str) -> [f64; 3] {
    floats(v.get(key).unwrap()).try_into().unwrap()
}


fn unity(v: &Value) -> UnityObject {
    let look = v.get("look").map(|look| match text(look, "builtin").unwrap().as_str() {
        "plane" => UnityLook::Builtin(Builtin::Plane),
        "capsule" => UnityLook::Builtin(Builtin::Capsule),
        _ => UnityLook::Builtin(Builtin::Cube),
    });
    UnityObject {
        id: text(v, "id").unwrap(),
        name: text(v, "name").unwrap(),
        parent: text(v, "parent").unwrap(),
        position: triple(v, "position"),
        rotation: floats(v.get("rotation").unwrap()).try_into().unwrap(),
        scale: triple(v, "scale"),
        prefab: matches!(v.get("prefab"), Some(Value::Bool(true))),
        look,
        model: text(v, "model"),
        components: list(v, "components").iter().map(|c| c.as_str().unwrap().to_owned()).collect(),
        sprite: None,
        active: matches!(v.get("active"), Some(Value::Bool(true))),
        read_only: v.get("readOnly").map(|_| ReadOnly::Ui),
        ui: v.get("ui").map(|_| UnityUi { size: [0.0; 2], pivot: [0.0; 2], order: 0, canvas: None, color: None, image: None, text: None }),
        sprite_info: None,
        tilemap: None,
        shape: None,
    }
}

fn set(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

struct Fake {
    env: Value,
    bridge: Option<FakeBridge>,
    calls: Vec<Value>,
}

struct FakeBridge {
    env: Value,
    calls: Vec<Value>,
}

fn call(items: Vec<Value>) -> Value {
    Value::Arr(items)
}

impl FakeBridge {
    fn get(&self, key: &str) -> Value {
        self.env.get(key).cloned().unwrap_or(Value::Null)
    }
}

impl Bridge for FakeBridge {
    fn connected(&self) -> bool {
        set(&self.env, "connected")
    }
    fn available(&self) -> bool {
        set(&self.env, "available")
    }
    fn stand_in(&mut self, _: &str, _: Option<&str>) -> Result<Value, String> {
        Ok(self.get("read"))
    }
    fn kept(&mut self, _: &str) -> Option<Value> {
        self.env.get("read").cloned()
    }
    fn project(&mut self) -> Option<String> {
        text(&self.env, "project")
    }
    fn apply_material(&mut self, _: &str, _: &Value) -> Result<Value, String> {
        unreachable!()
    }
    fn request(&mut self, command: &str, payload: &Value) -> Result<Value, String> {
        self.calls.push(call(vec![Value::text("request"), Value::text(command), payload.clone()]));
        Ok(self.get("spawned"))
    }
    fn enqueue(&mut self, edit: Value) -> Result<(), String> {
        self.calls.push(call(vec![Value::text("enqueue"), edit]));
        Ok(())
    }
}

impl LevelBridge for FakeBridge {
    fn move_actors(&mut self, level: &str, moves: &Value) -> Result<Value, String> {
        self.calls.push(call(vec![Value::text("move"), Value::text(level), moves.clone()]));
        Ok(self.get("moved"))
    }
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    list(v, key).iter().map(|s| s.as_str().unwrap().to_owned()).collect()
}

impl LevelEngines for Fake {
    fn unity_project(&self) -> Option<String> {
        text(&self.env, "unity")
    }
    fn unreal_project_dir(&self) -> Option<String> {
        text(&self.env, "unreal")
    }
    fn read_unity(&mut self, _: &str, _: &str) -> Option<Result<Vec<UnityObject>, String>> {
        if set(&self.env, "noRead") {
            return None;
        }
        Some(text(&self.env, "readError").map_or_else(|| Ok(list(&self.env, "objects").iter().map(unity).collect()), Err))
    }
    fn unity_scenes(&mut self, _: &str) -> Vec<String> {
        strings(&self.env, "scenes")
    }
    fn queue_unity(&mut self, project: &str, scene: &str, moves: &Value) -> Option<Result<(usize, usize), String>> {
        if set(&self.env, "noQueue") {
            return None;
        }
        self.calls.push(call(vec![Value::text("queue"), Value::text(project), Value::text(scene), moves.clone()]));
        let Value::Arr(all) = moves else { panic!("moves") };
        Some(Ok((all.len(), all.len() + 1)))
    }
    fn unreal_levels(&mut self, _: &str) -> Vec<String> {
        strings(&self.env, "levels")
    }
    fn bridge(&mut self) -> Option<&mut dyn LevelBridge> {
        self.bridge.as_mut().map(|b| b as &mut dyn LevelBridge)
    }
    fn now(&self) -> String {
        "NOW".into()
    }
}

fn fake(env: &Value) -> Fake {
    let bridge = env.get("bridge").map(|b| FakeBridge { env: b.clone(), calls: Vec::new() });
    Fake { env: env.clone(), bridge, calls: Vec::new() }
}

#[test]
fn matches_the_golden_cases() {
    let mut runs = 0;
    let mut writes = 0;
    for line in include_str!("../../kesher-core/tests/fixtures/level_design_tools_2.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let word = |key: &str| text(&case, key);
        match word("kind").unwrap().as_str() {
            "specs" => {
                assert_eq!(word("note").unwrap(), LEVEL_NOTE);
                let tools = level_design_tools();
                assert_eq!(tools.len(), list(&case, "tools").len());
                for (tool, want) in tools.iter().zip(list(&case, "tools")) {
                    assert_eq!(Some(tool.spec.name.clone()), text(want, "name"));
                    assert_eq!(Some(tool.spec.description.clone()), text(want, "description"));
                    assert_eq!(tool.spec.input_schema.write(), want.get("inputSchema").unwrap().write(), "{}", tool.spec.name);
                    assert_eq!(Some(tool.risk.clone()), text(want, "risk"));
                    assert_eq!(ask_first(&tool.spec.name).map(str::to_owned), text(want, "ask"));
                }
            }
            "run" => {
                let tool = word("tool").unwrap();
                let input = case.get("input").unwrap();
                let env = case.get("env").unwrap();
                let mut engines = fake(env);
                // As the TypeScript test runs a case: the preview first, then the call, over one set of fakes.
                assert_eq!(preview(&mut engines, &tool, input), word("preview"), "{line}");
                assert_eq!(run(&mut engines, &tool, input).unwrap(), word("output").unwrap(), "{line}");
                let mut calls = engines.calls;
                calls.extend(engines.bridge.map(|b| b.calls).unwrap_or_default());
                assert_eq!(Value::Arr(calls).write(), case.get("calls").unwrap().write(), "{line}");
                runs += 1;
            }
            "writes" => {
                let file = |dir: &str, level: &str| (!level.ends_with("none")).then(|| PathBuf::from(format!("{dir}/Content{}.umap", level.chars().skip(5).collect::<String>())));
                let got = level_writes(case.get("input").unwrap(), word("unity").as_deref(), word("unreal").as_deref(), &file);
                let got = got.map_or(Value::Null, |w| {
                    let engine = if w.engine == SceneEngine::Unity { "unity" } else { "unreal" };
                    let files = Value::Arr(w.files.iter().map(|f| Value::text(f.to_string_lossy().replace('\\', "/"))).collect());
                    Value::Obj(vec![("engine".into(), Value::text(engine)), ("project".into(), Value::text(w.project)), ("files".into(), files)])
                });
                assert_eq!(got.write(), case.get("out").unwrap().write(), "{line}");
                writes += 1;
            }
            other => panic!("an unknown case {other}"),
        }
    }
    assert!(runs >= 40 && writes == 36, "{runs} {writes}");
}
