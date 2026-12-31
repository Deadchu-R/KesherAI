//! MD3.3: LoRAs, the upscaler and the Wan state give what the TypeScript gives: cases of `sdcpp.jsonl`. What the
//! recording's fake download queue made is made here by hand.

mod golden;

use std::fs;
use std::path::Path;

use kesher_core::engines::sdcpp_setup::*;
use kesher_core::json::Value;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// NTFS gives a lengthened file real disk space unless it is marked sparse first.
fn mark_sparse(path: &Path) {
    if cfg!(windows) {
        let status = std::process::Command::new("fsutil").args(["sparse", "setflag"]).arg(path).status().expect("fsutil");
        assert!(status.success(), "not made sparse: {path:?}");
    }
}

fn make(path: &Path, size: u64) {
    fs::create_dir_all(path.parent().expect("a folder")).expect("folders");
    fs::write(path, []).expect("a file");
    mark_sparse(path);
    fs::File::options().write(true).open(path).and_then(|f| f.set_len(size)).expect("a size");
}

fn case<'a>(line: &'a Value, why: &str) -> &'a Value {
    items(line.get("cases")).iter().find(|c| text(c, "why") == why).unwrap_or_else(|| panic!("no case {why}"))
}

fn part(name: &str) -> Value {
    golden::cases("sdcpp").into_iter().map(|c| c.1).find(|v| text(v, "part") == name).expect("a part")
}

fn fresh(name: &str) -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("kesher-sdsetup-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    root
}

fn shown(root: &Path, v: &str) -> String {
    v.replace(&root.to_string_lossy().replace('\\', "/"), "ROOT")
}

fn answer(c: &Value) -> &Value {
    let result = c.get("result").expect("result");
    result.get("answer").unwrap_or(result)
}

#[test]
fn the_loras_are_those_of_the_typescript() {
    let (line, root) = (part("loras"), fresh("loras"));
    let models = root.join("models");
    for c in items(line.get("cases")) {
        for f in items(c.get("files")) {
            make(&root.join(text(f, "file")), f.get("size").and_then(Value::as_f64).unwrap_or(7.0) as u64);
        }
        let why = text(c, "why");
        let Some(result) = c.get("result").filter(|r| r.get("url").is_some()) else {
            // A drawing: only the LoRA arguments are this part's.
            let run = &items(c.get("calls"))[0];
            let recorded = items(run.get("args")).iter().any(|a| a.as_str() == Some("--lora-model-dir"));
            let prompt = text(c.get("result").expect("result").get("meta").expect("meta"), "prompt");
            // The last case has no folder.
            if why == "a LoRA named but no folder" {
                fs::remove_dir_all(models.join("loras")).expect("removed");
            }
            assert_eq!(!lora_args(&models, prompt).is_empty(), recorded, "{why}");
            continue;
        };
        if text(result, "method") == "DELETE" {
            let name = text(result, "url").trim_start_matches("/api/loras/").replace("%2F", "/");
            let gone = remove_lora(&models, &name).expect("a delete");
            let want = result.get("answer").expect("answer");
            assert_eq!(gone, want.get("ok").is_some(), "{why}");
            if !gone {
                assert_eq!(NO_SUCH_LORA, text(want, "error"), "{why}");
            }
        } else {
            let list = loras(&models)
                .into_iter()
                .map(|l| Value::Obj(vec![("name".into(), Value::text(l.name)), ("file".into(), Value::text(l.file)), ("size".into(), Value::number(l.size as f64))]))
                .collect();
            let got = Value::Obj(vec![("dir".into(), Value::text(models.join("loras").to_string_lossy().replace('\\', "/"))), ("loras".into(), Value::Arr(list))]);
            assert_eq!(shown(&root, &got.write()), answer(c).write(), "{why}");
        }
    }
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn the_upscaler_is_that_of_the_typescript() {
    let (line, root) = (part("upscaler"), fresh("upscaler"));
    let (engine, models) = (root.join("engines/sdcpp"), root.join("models"));
    let status = |busy, why: &str| assert_eq!(upscale_status(&engine, &models, "linux", busy).write(), answer(case(&line, why)).write(), "{why}");
    status(false, "nothing yet");
    make(&engine.join("master-0000000/bin/sd-cli"), 7);
    status(true, "busy");
    status(false, "not busy after the failure");
    make(&upscaler_path(&models), 7);
    status(false, "ready");
    let run = &items(case(&line, "one picture").get("calls"))[0];
    let tmp = |n: &str| format!("ROOT/tmp/kesher-up-{n}-<id>.png");
    let got: Vec<String> = upscale_args(&models, &tmp("in"), &tmp("out")).iter().map(|a| shown(&root, &a.replace('\\', "/"))).collect();
    assert_eq!(got, items(run.get("args")).iter().filter_map(Value::as_str).collect::<Vec<_>>());
    let bad = case(&line, "not a PNG").get("result").expect("result");
    assert!(!is_png(text(bad, "body").as_bytes()) && is_png(b"\x89PNG\r\n"));
    assert_eq!(SEND_A_PNG, text(bad.get("answer").expect("answer"), "error"));
    assert_eq!(UPSCALER_NOT_SET_UP, text(case(&line, "upscale before setup"), "error"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn the_wan_state_is_that_of_the_typescript() {
    let (line, root) = (part("wan"), fresh("wan"));
    let (engine, models) = (root.join("engines/sdcpp"), root.join("models"));
    let comfy = |why: &str| assert_eq!(comfy_wan_status(&models).write(), answer(case(&line, why)).write(), "{why}");
    let video = |pending, why: &str| assert_eq!(video_status(&engine, &models, None, pending, "linux").write(), answer(case(&line, why)).write(), "{why}");
    comfy("ComfyUI: nothing yet");
    video(false, "video: nothing yet");
    video(true, "the state while it downloads");
    let model = models.join("video/Comfy-Org/Wan_2.1_ComfyUI_repackaged/split_files/diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors");
    make(&model, 7);
    comfy("one arrived");
    video(false, "the model without its files");
    make(&engine.join("tag/sd-cli"), 7);
    make(&models.join("image-support/Comfy-Org/Wan_2.1_ComfyUI_repackaged/split_files/vae/wan_2.1_vae.safetensors"), 7);
    make(&models.join("image-support/city96/umt5-xxl-encoder-gguf/umt5-xxl-encoder-Q5_K_M.gguf"), 7);
    video(false, "ready");
    let _ = fs::remove_dir_all(&root);
}
