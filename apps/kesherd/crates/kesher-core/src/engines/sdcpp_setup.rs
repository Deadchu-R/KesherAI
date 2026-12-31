//! LoRAs, the upscaler and the state of the Wan video setup (MD3.3, MD-09), as packages/core's sdcpp.ts, video-setup.ts
//! and routes/generate.ts have them: change them together. Library only: nothing calls it yet. Upscaler setup is in
//! `sdcpp_install.rs`; `setupComfyWan` and `ensureVideoModel` are in `crate::video_setup`.
//! `tests/sdcpp_setup.rs` replays the matching cases of `sdcpp.jsonl`.

use std::fs;
use std::path::{Path, PathBuf};

use super::sdcpp_models::{find_file, ready};
use crate::json::Value;

const WAN_REPO: &str = "Comfy-Org/Wan_2.1_ComfyUI_repackaged";
const WAN_FILE: &str = "split_files/diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors";

/// The upscaler's download (Real-ESRGAN, BSD-3).
pub const UPSCALER_URL: &str = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.2.4/RealESRGAN_x4plus_anime_6B.pth";

/// The refusal of a delete that names no LoRA (404).
pub const NO_SUCH_LORA: &str = "No such LoRA";
/// The refusal of a body that is not a PNG (400).
pub const SEND_A_PNG: &str = "Send a PNG image as image/png.";
/// The refusal of an upscale before its setup.
pub const UPSCALER_NOT_SET_UP: &str = "The upscaler is not set up yet.";

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

/// One LoRA file.
#[derive(Debug, Clone, PartialEq)]
pub struct Lora {
    /// The file name without its extension: what a prompt names.
    pub name: String,
    /// The file name.
    pub file: String,
    /// Bytes.
    pub size: u64,
}

/// The LoRA files of `models/loras`, by name (without regard to case; the app's order also knows other alphabets' rules).
pub fn loras(models_dir: &Path) -> Vec<Lora> {
    let mut out: Vec<Lora> = Vec::new();
    for e in fs::read_dir(models_dir.join("loras")).into_iter().flatten().flatten() {
        let file = e.file_name().to_string_lossy().into_owned();
        let Some((name, ext)) = file.rsplit_once('.') else { continue };
        if !e.file_type().is_ok_and(|k| k.is_file()) || !["safetensors", "gguf", "ckpt", "pt"].iter().any(|x| ext.eq_ignore_ascii_case(x)) {
            continue;
        }
        out.push(Lora { name: name.to_string(), size: e.metadata().map_or(0, |m| m.len()), file });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| b.name.cmp(&a.name)).then_with(|| a.file.cmp(&b.file)));
    out
}

/// Deletes the first LoRA of that name. Only a file of the list is ever removed, so a path as a name removes nothing.
pub fn remove_lora(models_dir: &Path, name: &str) -> std::io::Result<bool> {
    let Some(lora) = loras(models_dir).into_iter().find(|l| l.name == name) else { return Ok(false) };
    fs::remove_file(models_dir.join("loras").join(lora.file))?;
    Ok(true)
}

/// The engine's extra arguments for a prompt that names a LoRA.
pub fn lora_args(models_dir: &Path, prompt: &str) -> Vec<String> {
    let dir = models_dir.join("loras");
    if prompt.to_ascii_lowercase().contains("<lora:") && dir.exists() {
        vec!["--lora-model-dir".into(), dir.to_string_lossy().into_owned()]
    } else {
        Vec::new()
    }
}

/// Where the upscaler's model is kept.
pub fn upscaler_path(models_dir: &Path) -> PathBuf {
    models_dir.join("image-support").join("esrgan").join("RealESRGAN_x4plus_anime_6B.pth")
}

/// `{ ready, engineInstalled, modelMb, busy }`; `busy` is whether the setup is running now.
pub fn upscale_status(engine_dir: &Path, models_dir: &Path, platform: &str, busy: bool) -> Value {
    let engine = find_file(engine_dir, if platform == "win32" { "sd-cli.exe" } else { "sd-cli" }).is_some();
    let model = upscaler_path(models_dir).exists();
    object(vec![("ready", Value::Bool(engine && model)), ("engineInstalled", Value::Bool(engine)), ("modelMb", Value::number(if model { 0.0 } else { 18.0 })), ("busy", Value::Bool(busy))])
}

/// Whether a body starts as a PNG does.
pub fn is_png(body: &[u8]) -> bool {
    body.get(1..4) == Some(b"PNG")
}

/// The engine's arguments for making a picture four times larger.
pub fn upscale_args(models_dir: &Path, input: &str, out: &str) -> Vec<String> {
    let model = upscaler_path(models_dir).to_string_lossy().into_owned();
    ["-M", "upscale", "--init-img", input, "--upscale-model", &model, "-o", out].iter().map(|s| (*s).to_string()).collect()
}

/// The three files ComfyUI's Wan 2.1 workflow needs, as `(path in models, size in GB)`.
fn comfy_wan_files(models_dir: &Path) -> [(PathBuf, f64); 3] {
    [
        (models_dir.join("video").join(WAN_REPO).join(WAN_FILE), 2.84),
        (models_dir.join("text_encoders").join("umt5_xxl_fp8_e4m3fn_scaled.safetensors"), 6.74),
        (models_dir.join("vae").join("wan_2.1_vae.safetensors"), 0.25),
    ]
}

/// `{ ready, missingGb }`: whether ComfyUI has everything for Wan video.
pub fn comfy_wan_status(models_dir: &Path) -> Value {
    let missing: Vec<f64> = comfy_wan_files(models_dir).iter().filter(|f| !f.0.exists()).map(|f| f.1).collect();
    let gb = missing.iter().fold(0.0, |n, x| n + x);
    object(vec![("ready", Value::Bool(missing.is_empty())), ("missingGb", Value::number(gb))])
}

/// `{ ready, downloading, model? }`: the chosen video model, else the recommended one; `pending` is whether it is being
/// downloaded now.
pub fn video_status(engine_dir: &Path, models_dir: &Path, chosen: Option<&Path>, pending: bool, platform: &str) -> Value {
    let dest = models_dir.join("video").join(WAN_REPO).join(WAN_FILE);
    let file = chosen.filter(|p| p.exists()).map(Path::to_path_buf).or_else(|| dest.exists().then_some(dest));
    let is_ready = file.as_ref().is_some_and(|f| ready(engine_dir, models_dir, &f.to_string_lossy(), platform));
    let mut members = vec![("ready", Value::Bool(is_ready)), ("downloading", Value::Bool(pending || (file.is_some() && !is_ready)))];
    if let Some(name) = file.as_ref().and_then(|f| f.file_name()) {
        members.push(("model", Value::text(name.to_string_lossy().as_ref())));
    }
    object(members)
}
