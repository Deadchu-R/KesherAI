use std::collections::HashMap;

use kesher_base::json::Value;
use kesher_games::level_design::LevelObject;
use kesher_games::level_design_tools::{LevelActor, LevelPlan, LoadedLevel, find_objects, level_diff, plan_arrange, plan_move, turn_quat, unity_level_objects, unreal_level_objects};
use kesher_games::scene_diff_build::{SceneEngine, SceneUndo};
use kesher_games::unity_scene::{Builtin, ReadOnly, UnityLook, UnityObject, UnityUi};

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

fn numbers(values: &[f64]) -> Value {
    Value::Arr(values.iter().map(|&n| Value::number(n)).collect())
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

fn actor(v: &Value) -> LevelActor {
    LevelActor {
        id: text(v, "id").unwrap(),
        name: text(v, "name").unwrap(),
        class: text(v, "class").unwrap(),
        parent: text(v, "parent"),
        position: v.get("position").map(floats),
        rotation: v.get("rotation").map(floats),
        scale: v.get("scale").map(floats),
        mesh: text(v, "mesh"),
    }
}

/// `JSON.stringify` of a `LevelObject`.
fn object(o: &LevelObject) -> Value {
    let mut fields = vec![
        ("id".to_string(), Value::Str(o.id.clone())),
        ("name".to_string(), Value::Str(o.name.clone())),
        ("type".to_string(), Value::Str(o.kind.clone())),
        ("pos".to_string(), numbers(&o.pos)),
        ("size".to_string(), numbers(&o.size)),
        ("yaw".to_string(), Value::number(o.yaw)),
    ];
    if o.ground {
        fields.push(("ground".to_string(), Value::Bool(true)));
    }
    fields.push(("solid".to_string(), Value::Bool(o.solid)));
    fields.push(("movable".to_string(), Value::Bool(o.movable)));
    if let Some(parent) = &o.parent {
        fields.push(("parent".to_string(), Value::Str(parent.clone())));
    }
    Value::Obj(fields)
}

fn made(level: &LoadedLevel, plan: Result<LevelPlan, String>) -> Value {
    let plan = match plan {
        Ok(plan) => plan,
        Err(error) => return Value::Obj(vec![("error".to_string(), Value::Str(error))]),
    };
    let edits = plan.edits.iter().map(|e| Value::Arr(vec![Value::Str(e.object.id.clone()), numbers(&e.pos), Value::number(e.yaw_delta), Value::number(e.scale_mul)]));
    Value::Obj(vec![
        ("edits".to_string(), Value::Arr(edits.collect())),
        ("spawns".to_string(), Value::Arr(plan.spawns.iter().map(|s| s.to_json()).collect())),
        ("notes".to_string(), Value::Arr(plan.notes.iter().cloned().map(Value::Str).collect())),
        ("diff".to_string(), level_diff(level, &plan, SceneUndo::Queued)),
    ])
}

#[test]
fn matches_the_golden_cases() {
    let mut levels = [(SceneEngine::Unity, "Assets/Main.unity"), (SceneEngine::Unreal, "/Game/Maps/Arena")]
        .map(|(engine, scene)| LoadedLevel { engine, scene: scene.to_string(), objects: Vec::new(), actors: HashMap::new() });
    let mut count = 0;
    for line in include_str!("../../kesher-core/tests/fixtures/level_design_tools.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let at = case.get("level").and_then(Value::as_f64).unwrap_or(0.0) as usize;
        let objects = |made: &[LevelObject]| Value::Arr(made.iter().map(object).collect()).write();
        match text(&case, "kind").unwrap().as_str() {
            "unity" => {
                let scene: Vec<_> = list(&case, "scene").iter().map(unity).collect();
                levels[0].objects = unity_level_objects(&scene);
                assert_eq!(objects(&levels[0].objects), case.get("objects").unwrap().write());
            }
            "unreal" => {
                let actors: Vec<_> = list(&case, "actors").iter().map(actor).collect();
                levels[1].objects = unreal_level_objects(&actors);
                levels[1].actors = actors.into_iter().map(|a| (a.id.clone(), a)).collect();
                assert_eq!(objects(&levels[1].objects), case.get("objects").unwrap().write());
            }
            "find" => {
                let ids = find_objects(&levels[at].objects, &text(&case, "key").unwrap()).iter().map(|o| Value::Str(o.id.clone())).collect();
                assert_eq!(Value::Arr(ids).write(), case.get("ids").unwrap().write(), "{line}");
            }
            "turn" => {
                let turned = turn_quat(&floats(case.get("q").unwrap()), case.get("degrees").and_then(Value::as_f64).unwrap(), case.get("up").and_then(Value::as_f64).unwrap() as usize);
                assert_eq!(numbers(&turned).write(), case.get("turned").unwrap().write(), "{line}");
            }
            tool => {
                let plan = if tool == "arrange" { plan_arrange } else { plan_move }(&levels[at], case.get("input").unwrap());
                assert_eq!(made(&levels[at], plan).write(), case.get("made").unwrap().write(), "{line}");
            }
        }
        count += 1;
    }
    assert!(count > 40);
}
