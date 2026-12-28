//! MD4.2: the encoder benchmark's helpers give what the TypeScript gives
//! (tools/identity/fixtures/encoder-bench.ts writes the fixture; made-up data only).

mod golden;

use kesher_core::encoder_bench as e;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn times(v: &Value) -> Vec<e::CpuTimes> {
    let n = |c: &Value, key: &str| number(c, key).expect("a counter");
    items(v).iter().map(|c| e::CpuTimes { user: n(c, "user"), nice: n(c, "nice"), sys: n(c, "sys"), idle: n(c, "idle"), irq: n(c, "irq") }).collect()
}

fn texts(list: Vec<String>) -> Value {
    Value::Arr(list.into_iter().map(Value::Str).collect())
}

fn row(v: &Value) -> e::Row {
    let text = |key: &str| v.get(key).and_then(Value::as_str).map(str::to_string);
    e::Row { encoder: text("encoder").expect("an encoder"), seconds: number(v, "seconds"), speed: number(v, "speed"), cpu_percent: number(v, "cpuPercent"), error: text("error") }
}

#[test]
fn the_encoder_bench_matches_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("encoder-bench") {
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "cpu" => Value::number(e::cpu_percent(&times(input.get("before").expect("before")), &times(input.get("after").expect("after")))),
            "source" => texts(e::bench_source(input.as_f64().expect("seconds"))),
            "row" => e::bench_row("h264_made_up", number(input, "clip").expect("clip"), number(input, "ms").expect("ms"), number(input, "cpu").expect("cpu")).to_value(),
            "lines" => {
                let rows: Vec<e::Row> = items(input.get("rows").expect("rows")).iter().map(row).collect();
                texts(e::bench_lines(&rows, number(input, "clip").expect("clip"), |id| if id == "h264_nvenc" { "NVIDIA (NVENC)".to_string() } else { id.to_string() }))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 20, "{checked}");
}
