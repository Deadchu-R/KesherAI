//! K124: the MoE header, the offload plan and the launch profile are those of the TypeScript
//! (tools/identity/fixtures/engine-moe.ts writes the fixture).

mod golden;

use kesher_core::engines::moe_offload::*;
use kesher_core::json::{Value, Wire};

fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex")).collect()
}

fn machine(v: &Value) -> MoeMachine {
    let num = |k: &str| v.get(k).and_then(Value::as_f64).expect(k);
    let kind = match v.get("kind").and_then(Value::as_str) {
        Some("nvidia") => MoeKind::Nvidia,
        Some("amd") => MoeKind::Amd,
        Some("apple") => MoeKind::Apple,
        _ => MoeKind::Cpu,
    };
    MoeMachine { kind, vram_gb: num("vramGb"), ram_gb: num("ramGb"), cpu_threads: num("cpuThreads") }
}

fn header(h: &MoeHeader) -> Value {
    let mut out = vec![Value::Str(h.arch.clone())];
    out.extend([h.block_count, h.expert_count, h.expert_used_count, h.context_length, h.embedding_length, h.head_count, h.head_count_kv].map(Value::number));
    out.extend([h.tensor_count, h.total_bytes, h.expert_bytes, h.non_expert_bytes].map(|n| Value::number(n as f64)));
    Value::Arr(out)
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let folder = std::env::temp_dir().join(format!("kesherd-moe-{}", std::process::id()));
    std::fs::create_dir_all(&folder).expect("a folder");
    let mut models: Vec<(Vec<u8>, u64)> = Vec::new();
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("engine-moe") {
        let i = case.get("in").expect("in");
        let num = |k: &str| i.get(k).and_then(Value::as_f64);
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "header" => {
                let buf = bytes(i.get("hex").and_then(Value::as_str).expect("hex"));
                let size = num("size").map(|n| n as u64);
                // The first cases are the models the plans are made for.
                if models.len() < 5 {
                    models.push((buf.clone(), size.expect("a model's size")));
                }
                match read_moe_header(&buf, size) {
                    Ok(h) => header(&h),
                    Err(e) => Value::Str(e.name().to_string()),
                }
            }
            "plan" => {
                let (buf, size) = &models[num("model").expect("model") as usize];
                let h = read_moe_header(buf, Some(*size)).expect("a model");
                let flag = |k: &str| i.get(k) == Some(&Value::Bool(true));
                let o = MoeOptions { ctx: num("ctx").map_or(16384, |n| n as u64), use_override: flag("useOverride"), moe_cache: flag("moeCache") };
                let p = plan_moe_offload(&h, &machine(i.get("machine").expect("machine")), o);
                Value::Arr(vec![Value::Bool(p.moe), Value::number(p.n_cpu_moe as f64), p.flags.to_value(), Value::Bool(p.fits), Value::Str(p.he), Value::Str(p.en)])
            }
            "help" => Value::Bool(supports_moe_cache(i.get("help").and_then(Value::as_str).expect("help"))),
            "profile" => {
                let file = folder.join("m.gguf");
                std::fs::write(&file, &models[num("model").expect("model") as usize].0).expect("a model file");
                let args = i.get("args").and_then(Vec::<String>::from_value).expect("args");
                launch_profile_args(&file, &args, &machine(i.get("machine").expect("machine"))).to_value()
            }
            other => panic!("unknown function {other}"),
        };
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    let _ = std::fs::remove_dir_all(&folder);
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}
