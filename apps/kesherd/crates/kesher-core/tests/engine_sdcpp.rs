//! K130: the image engine's families, download choice and progress give what packages/core's sdcpp.ts gives
//! (tools/identity/fixtures/engine-sdcpp.ts writes the fixture); the run's arguments are checked here.

mod golden;

use kesher_core::engines::sdcpp::*;
use kesher_core::json::{Value, Wire};

fn optional(s: Option<&str>) -> Value {
    s.map_or(Value::Null, Value::text)
}

fn number(x: Option<f64>) -> Value {
    x.map_or(Value::Null, Value::number)
}

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str).unwrap_or_default();
    let list = |k: &str| i.get(k).and_then(Vec::<String>::from_value).expect("strings");
    let strings = |items: &[&str]| Value::Arr(items.iter().map(|s| Value::text(*s)).collect());
    match function {
        "family" => {
            let f = family_for(text("file"));
            let companions = Value::Arr(f.companions.iter().map(|(a, b)| strings(&[a, b])).collect());
            let video = f.video.map_or(Value::Null, |(a, b)| Value::Arr(vec![Value::number(a.into()), Value::number(b.into())]));
            Value::Arr(vec![Value::text(f.id), Value::text(f.model_flag), companions, strings(f.args), Value::number(f.steps.into()), Value::number(f.cfg), video, Value::Bool(is_mlx(text("file")))])
        }
        "assets" => {
            let names = list("names");
            let names: Vec<&str> = names.iter().map(String::as_str).collect();
            pick_sd_assets(&names, text("platform"), text("arch"), i.get("nvidia") == Some(&Value::Bool(true))).map_or(Value::Null, |(e, extra)| Value::Arr(vec![Value::text(e), optional(extra)]))
        }
        "dedupe" => dedupe_cpu_flags(list("args")).to_value(),
        "progress" => {
            let mut p = Progress { phase: "loading", step: None, steps: None, seconds_per_step: None, device: None };
            let mut all = String::new();
            Value::Arr(
                list("chunks")
                    .iter()
                    .map(|chunk| {
                        all.push_str(chunk);
                        all.push('\r');
                        p = progress_from(&all, &p);
                        Value::Arr(vec![Value::text(p.phase), number(p.step), number(p.steps), number(p.seconds_per_step), optional(p.device)])
                    })
                    .collect(),
            )
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    for (line, case) in golden::cases("engine-sdcpp") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        assert_eq!(&got, case.get("out").expect("out"), "{line}");
    }
}

#[test]
fn the_arguments_of_a_run() {
    let flux = family_for("flux-dev.gguf");
    let companions = ["v".to_string(), "c".to_string(), "t".to_string()];
    let gib = 1u64 << 30;
    let memory = memory_args(Some(12.0), &flux, &[7 * gib, 0, 0, 5 * gib]);
    let run = Run { model: "m", companions: &companions, prompt: "a <lora:x:1>", width: 512, height: 768, seed: 7, out: "o.png", init: Some(("i.png", 0.75)), mask: Some("k.png"), lora_dir: Some("l"), ..Run::default() };
    let want = "--diffusion-model m --vae v --clip_l c --t5xxl t --sampling-method euler --diffusion-fa -p|a <lora:x:1>|-W 512 -H 768 --steps 20 --cfg-scale 1 -s 7 -o o.png -i i.png --strength 0.75 --mask k.png --lora-model-dir l --vae-tiling --clip-on-cpu --vae-on-cpu";
    let got = run_args(&flux, &run, &memory, true).join(" ").replace("-p a <lora:x:1> ", "-p|a <lora:x:1>|");
    assert_eq!(got, want);
    let wan = family_for("wan2.1.gguf");
    let args = run_args(&wan, &Run { model: "w", frames: Some(8), ..Run::default() }, &memory_args(None, &wan, &[]), false);
    assert_eq!(args[..7], ["-M", "vid_gen", "--video-frames", "9", "--fps", "16", "--diffusion-model"]);
    assert_eq!(memory_args(Some(8.0), &family_for("a.ckpt"), &[7 * gib]), ["--vae-tiling", "--offload-to-cpu"]);
}
