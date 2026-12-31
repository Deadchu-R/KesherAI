//! The golden fixture of `engine-build-tools.identity.test.ts`: every case, compared byte for byte.

use kesher_base::json::Value;
use kesher_core::engine_build_tools::{
    BLOCK_SHAPES, LIGHT_TYPES, PHONE_PARTICLES, blockout_diff, parse_blockout, parse_vfx, unreal_spawn_actors,
    unity_blockout_cs, vfx_presets,
};

fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

fn constants(kind: &str) -> Value {
    match kind {
        "BLOCK_SHAPES" => Value::Arr(BLOCK_SHAPES.iter().map(|s| text(*s)).collect()),
        "LIGHT_TYPES" => Value::Arr(LIGHT_TYPES.iter().map(|s| text(*s)).collect()),
        "VFX_PRESETS" => vfx_presets(),
        "PHONE_PARTICLES" => Value::number(PHONE_PARTICLES as f64),
        _ => unreachable!("{kind}"),
    }
}

fn plan_from(input: &Value) -> Value {
    let engine = input.get("engine").and_then(Value::as_str).unwrap_or("");
    let request = input.get("request").unwrap_or(&Value::Null);
    parse_blockout(request, engine)
}

#[test]
fn engine_build_tools_match_the_golden_fixture() {
    for (index, line) in include_str!("fixtures/engine_build_tools.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap_or_else(|| panic!("line {}: not JSON", index + 1));
        let kind = case.get("kind").and_then(Value::as_str).unwrap_or("");
        let input = case.get("input").unwrap_or(&Value::Null);
        let actual = match kind {
            "BLOCK_SHAPES" | "LIGHT_TYPES" | "VFX_PRESETS" | "PHONE_PARTICLES" => constants(kind),
            "parseBlockout" => plan_from(input),
            "blockoutDiff" => {
                let engine = input.get("engine").and_then(Value::as_str).unwrap_or("");
                let undo = input.get("undo").and_then(Value::as_str).unwrap_or("");
                let plan = if input.get("plan").is_some() {
                    input.get("plan").unwrap().clone()
                } else {
                    plan_from(input)
                };
                blockout_diff(engine, &plan, undo)
            }
            "unityBlockoutCs" => {
                let plan = if input.get("plan").is_some() {
                    input.get("plan").unwrap().clone()
                } else {
                    plan_from(input)
                };
                text(unity_blockout_cs(&plan))
            }
            "unrealSpawnActors" => {
                let plan = if input.get("plan").is_some() {
                    input.get("plan").unwrap().clone()
                } else {
                    plan_from(input)
                };
                unreal_spawn_actors(&plan)
            }
            "parseVfx" => {
                let request = input.get("request").unwrap_or(&Value::Null);
                let only = matches!(input.get("only"), Some(Value::Bool(true)));
                parse_vfx(request, only)
            }
            _ => panic!("line {}: unknown kind {kind}", index + 1),
        };
        let expected = case.get("result").unwrap();
        assert_eq!(
            actual.write(),
            expected.write(),
            "line {}: {kind} {}",
            index + 1,
            case.get("label").and_then(Value::as_str).unwrap_or("")
        );
    }
}
