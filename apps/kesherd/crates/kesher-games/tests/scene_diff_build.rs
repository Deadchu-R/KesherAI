//! R13: scene_diff_build matches the TypeScript golden fixture byte-for-byte.

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use kesher_core::json::Value;
use kesher_games::scene_diff_build::{
    godot_edit_diff, parse_unity_before, unity_add_component_diff, unity_create_diff, unity_modify_diff,
    unreal_material_diff, SceneAction, SceneChange, SceneSpace, SceneUndo, UnityBefore, UnrealMaterialDiffInput,
    UnrealSlot, UnrealSlots,
};

fn str_field<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("missing string field {key}"))
}

fn opt_str_field<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn before_to_json(before: Option<Vec<Option<UnityBefore>>>) -> Value {
    match before {
        None => Value::Null,
        Some(items) => Value::Arr(
            items
                .into_iter()
                .map(|entry| match entry {
                    None => Value::Null,
                    Some(b) => {
                        let mut fields = vec![("path".to_string(), Value::Str(b.path))];
                        if let Some(old) = b.old {
                            fields.push(("old".to_string(), Value::Str(old)));
                        }
                        Value::Obj(fields)
                    }
                })
                .collect(),
        ),
    }
}

fn parse_before_arg(v: Option<&Value>) -> Option<Vec<Option<UnityBefore>>> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::Arr(items)) => Some(
            items
                .iter()
                .map(|item| match item {
                    Value::Null => None,
                    other => Some(UnityBefore {
                        path: str_field(other, "path").to_string(),
                        old: opt_str_field(other, "old").map(str::to_string),
                    }),
                })
                .collect(),
        ),
        Some(other) => panic!("unexpected before value: {}", other.write()),
    }
}

fn parse_changes_arg(v: &Value) -> Vec<SceneChange> {
    let Value::Arr(items) = v else { panic!("changes must be an array") };
    items
        .iter()
        .map(|item| SceneChange {
            object: str_field(item, "object").to_string(),
            action: SceneAction::parse(str_field(item, "action")).expect("valid action"),
            value: item.get("value").cloned(),
            space: opt_str_field(item, "space").and_then(SceneSpace::parse),
            component: opt_str_field(item, "component").map(str::to_string),
            property: opt_str_field(item, "property").map(str::to_string),
        })
        .collect()
}

fn parse_slots_arg(v: Option<&Value>) -> Option<Vec<UnrealSlots>> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::Arr(items)) => Some(
            items
                .iter()
                .map(|s| {
                    let Value::Arr(mats) = s.get("materials").expect("materials") else {
                        panic!("materials must be an array")
                    };
                    UnrealSlots {
                        component: str_field(s, "component").to_string(),
                        materials: mats
                            .iter()
                            .map(|m| UnrealSlot {
                                slot: str_field(m, "slot").to_string(),
                                material: str_field(m, "material").to_string(),
                            })
                            .collect(),
                    }
                })
                .collect(),
        ),
        Some(other) => panic!("unexpected slots value: {}", other.write()),
    }
}

#[test]
fn scene_diff_build_matches_golden_fixture() {
    for (idx, (_, case)) in golden::cases("scene_diff_build").into_iter().enumerate() {
        let name = str_field(&case, "fn");
        let input = case.get("in").expect("in");
        let expected = case.get("out").expect("out").write();
        let actual = match name {
            "parseUnityBefore" => {
                let text = str_field(input, "text");
                let count = input.get("count").and_then(Value::as_f64).expect("count") as usize;
                before_to_json(parse_unity_before(text, count)).write()
            }
            "unityModifyDiff" => {
                let changes = parse_changes_arg(input.get("changes").expect("changes"));
                let before = parse_before_arg(input.get("before"));
                let scene = opt_str_field(input, "scene");
                unity_modify_diff(&changes, before.as_deref(), scene).to_json().write()
            }
            "unityCreateDiff" => unity_create_diff(input).to_json().write(),
            "unityAddComponentDiff" => unity_add_component_diff(input).to_json().write(),
            "godotEditDiff" => {
                let Value::Arr(ops) = input.get("ops").expect("ops") else { panic!("ops must be an array") };
                let current = input.get("current").expect("current");
                let scene = opt_str_field(input, "scene");
                godot_edit_diff(ops, current, scene).to_json().write()
            }
            "unrealMaterialDiff" => {
                let req = UnrealMaterialDiffInput {
                    level: str_field(input, "level").to_string(),
                    actor: str_field(input, "actor").to_string(),
                    actor_class: opt_str_field(input, "actorClass").map(str::to_string),
                    component: str_field(input, "component").to_string(),
                    slot: str_field(input, "slot").to_string(),
                    material: str_field(input, "material").to_string(),
                    slots: parse_slots_arg(input.get("slots")),
                    undo: SceneUndo::parse(str_field(input, "undo")).expect("valid undo"),
                };
                unreal_material_diff(&req).to_json().write()
            }
            other => panic!("line {}: unknown fn {other}", idx + 1),
        };
        assert_eq!(actual, expected, "line {} ({name})", idx + 1);
    }
}
