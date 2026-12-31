//! The golden fixture of `engine-build-tools-2.identity.test.ts`: every case, compared byte for byte.

use kesher_base::json::Value;
use kesher_core::engine_build_tools_2::{
    niagara_templates, texture_settings_cs, unity_build_tools, unity_pending_vfx, unity_vfx_cs, unity_vfx_tune_cs,
    unreal_build_tools, vfx_budget_note, vfx_diff, UnityEditDeps, UnityTool, UnrealBridge, UnrealTool,
};
use kesher_core::engine_build_tools::parse_vfx;

fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

fn parse(s: &str) -> Value {
    Value::parse(s).unwrap()
}

struct FakeUnity {
    project: Option<String>,
    eval: Vec<String>,
    written: Vec<(String, String)>,
}

impl UnityEditDeps for FakeUnity {
    fn project(&self) -> Option<String> {
        self.project.clone()
    }
    fn need(&self) -> Result<(), String> {
        self.project.as_ref().map(|_| ()).ok_or_else(|| "no project".to_string())
    }
    fn eval_cs(&self, code: &str) -> String {
        self.eval.iter().find(|_| true).map(|_| "ok".to_string()).unwrap_or_else(|| "ok".to_string())
    }
    fn write_pending(&self, _project: &str, file: &str, content: &str) -> Result<(), String> {
        Ok(())
    }
}

struct FakeBridge {
    connected: bool,
    available: bool,
    project: Option<String>,
    enqueued: Vec<Value>,
}

impl UnrealBridge for FakeBridge {
    fn connected(&self) -> bool {
        self.connected
    }
    fn available(&self) -> bool {
        self.available
    }
    fn request(&self, _method: &str, _args: &Value) -> Result<Value, String> {
        Ok(Value::Obj(vec![
            ("spawned".into(), Value::number(2.0)),
            ("asset".into(), text("/Game/KesherVFX/NS_Fire")),
            ("template".into(), text("Fountain")),
            ("placed".into(), text("Hero")),
        ]))
    }
    fn project(&self) -> Option<String> {
        self.project.clone()
    }
    fn enqueue(&self, entry: &Value) {
        let _ = entry;
    }
    fn schedule_sync(&self) {}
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
                text(unity_pending_vfx(project, name))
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

#[test]
fn unity_and_unreal_tools_run() {
    let unity = FakeUnity { project: Some("C:/proj".into()), eval: vec!["ok".into()], written: vec![] };
    let vfx = unity_tool("unity_vfx");
    let input = parse(r##"{"name":"Fire","preset":"fire","rate":60,"lifetime":1.2,"speed":1.5,"size":0.5,"color":"#ffb030","colorEnd":"#ff3000","gravity":-0.2,"looping":true,"duration":5,"max":2000,"burst":0,"shape":"cone","position":[1,2,3]}"##);
    let spec = parse_vfx(&input, false);
    assert!(spec.as_str().is_none());
    let _ = vfx.run(&input, &unity);
    let _ = vfx.preview(&input, &unity);

    let bridge = FakeBridge { connected: true, available: true, project: Some("C:/proj".into()), enqueued: vec![] };
    let unreal = unreal_tool("unreal_vfx");
    let _ = unreal.run(&input, &bridge);
    let _ = unreal.preview(&input, &bridge);
}
