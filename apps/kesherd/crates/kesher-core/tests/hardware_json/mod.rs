//! `HardwareInfo` as the golden cases carry it.

use kesher_core::estimate_performance::{Gpu, Hardware};
use kesher_core::json::Value;

pub fn hardware(value: &Value) -> Hardware {
    let number = |v: &Value, key: &str| v.get(key).and_then(Value::as_f64).expect("a number");
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).expect("a text").to_string();
    let Some(Value::Arr(gpus)) = value.get("gpus") else { panic!("gpus") };
    Hardware {
        cpu: text(value, "cpu"),
        ram_total: number(value, "ramTotal"),
        gpus: gpus.iter().map(|g| Gpu { name: text(g, "name"), vram_total: number(g, "vramTotal") }).collect(),
        unified_memory: matches!(value.get("unifiedMemory"), Some(Value::Bool(true))),
    }
}
