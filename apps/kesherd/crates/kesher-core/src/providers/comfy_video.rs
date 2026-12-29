//! The rest of ComfyUI's client (packages/providers/src/comfyui.ts `generateVideo` and `uploadImage`), beside
//! [`super::local::ComfyUi`]. Library only: nothing calls it yet.

use std::sync::atomic::AtomicBool;

use super::api::HttpRequest;
use super::local::{fetch_json, link, node, num, object, ComfyUi, SavedFile};
use crate::json::Value;

/// How ComfyUI's own example asks for no still picture.
const NOT_WANTED: &str = "blurry, low quality, distorted, static, still image";

/// A clip to make, as `ProviderVideoRequest` says it.
#[derive(Debug, Clone, PartialEq)]
pub struct VideoRequest {
    /// The Wan model.
    pub model: String,
    /// What to show.
    pub prompt: String,
    /// What not to show.
    pub negative: Option<String>,
    /// The length asked for; 2 when not said.
    pub seconds: Option<f64>,
    /// The seed (the caller picks a random one when the user did not).
    pub seed: f64,
}

/// Wan's text-to-video workflow with the text encoder and VAE ComfyUI has.
pub fn wan_workflow(request: &VideoRequest, encoder: &str, vae: &str) -> Value {
    let t = |s: &str| Value::text(s);
    let frames = ((request.seconds.unwrap_or(2.0) * 16.0 / 4.0).round().max(1.0) * 4.0 + 1.0).min(81.0);
    let negative = request.negative.as_deref().unwrap_or(NOT_WANTED);
    object(vec![
        ("1", node("UNETLoader", vec![("unet_name", t(&request.model)), ("weight_dtype", t("default"))])),
        ("2", node("CLIPLoader", vec![("clip_name", t(encoder)), ("type", t("wan")), ("device", t("default"))])),
        ("3", node("VAELoader", vec![("vae_name", t(vae))])),
        ("4", node("ModelSamplingSD3", vec![("shift", num(8.0)), ("model", link("1", 0))])),
        ("5", node("CLIPTextEncode", vec![("text", t(&request.prompt)), ("clip", link("2", 0))])),
        ("6", node("CLIPTextEncode", vec![("text", t(negative)), ("clip", link("2", 0))])),
        ("7", node("EmptyHunyuanLatentVideo", vec![("width", num(832.0)), ("height", num(480.0)), ("length", num(frames)), ("batch_size", num(1.0))])),
        ("8", node("KSampler", vec![
            ("seed", num(request.seed)), ("steps", num(30.0)), ("cfg", num(6.0)), ("sampler_name", t("uni_pc")), ("scheduler", t("simple")), ("denoise", num(1.0)),
            ("model", link("4", 0)), ("positive", link("5", 0)), ("negative", link("6", 0)), ("latent_image", link("7", 0)),
        ])),
        ("9", node("VAEDecode", vec![("samples", link("8", 0)), ("vae", link("3", 0))])),
        ("10", node("SaveAnimatedWEBP", vec![("filename_prefix", t("KesherAI/video")), ("fps", num(16.0)), ("lossless", Value::Bool(false)), ("quality", num(90.0)), ("method", t("default")), ("images", link("9", 0))])),
    ])
}

/// A file name inside a `multipart/form-data` header, escaped as `FormData` does it.
fn quoted(name: &str) -> String {
    name.replace('\r', "%0D").replace('\n', "%0A").replace('"', "%22")
}

impl ComfyUi<'_> {
    /// Makes a short clip with a Wan text-to-video model. Returns the files and the prompt's id.
    pub fn generate_video(&mut self, request: &VideoRequest, client_id: &str, stop: &AtomicBool, wait: &mut dyn FnMut() -> bool) -> Result<(Vec<SavedFile>, String), String> {
        let encoders = self.choices("CLIPLoader", "clip_name", stop)?;
        let vaes = self.choices("VAELoader", "vae_name", stop)?;
        let encoder = encoders.iter().find(|f| {
            let low = f.to_ascii_lowercase();
            low.contains("umt5") && !low.ends_with(".gguf")
        });
        let vae = vaes.iter().find(|f| {
            let low = f.to_ascii_lowercase();
            let after = |a: &str, b: &str| low.find(a).is_some_and(|at| low[at + a.len()..].contains(b));
            after("wan", "vae") || after("vae", "wan")
        });
        let (Some(encoder), Some(vae)) = (encoder, vae) else {
            let what = if encoder.is_none() { "text encoder (umt5_xxl in models/text_encoders)" } else { "VAE (wan_2.1_vae in models/vae)" };
            return Err(format!("ComfyUI is missing Wan's {what}. Press \"Set up Wan in ComfyUI\" on the Models page → Video."));
        };
        let flow = wan_workflow(request, encoder, vae);
        self.run_prompt(&flow, "workflow", client_id, stop, wait)
    }

    /// Puts a picture into ComfyUI's input folder. Returns the name a Load Image node takes. `boundary` must not
    /// occur in the data (a new random id).
    pub fn upload_image(&mut self, data: &[u8], name: &str, subfolder: Option<&str>, boundary: &str, stop: &AtomicBool) -> Result<String, String> {
        let mut body = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{}\"\r\nContent-Type: application/octet-stream\r\n\r\n", quoted(name)).into_bytes();
        body.extend_from_slice(data);
        let mut field = |name: &str, value: &str| body.extend_from_slice(format!("\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}").as_bytes());
        field("overwrite", "true");
        if let Some(sub) = subfolder.filter(|s| !s.is_empty()) {
            field("subfolder", sub);
        }
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        let what = HttpRequest { method: "POST", url: format!("{}/upload/image", self.base), headers: vec![("content-type".into(), format!("multipart/form-data; boundary={boundary}"))], body };
        let answer = fetch_json(self.transport, &what, stop)?;
        let name = answer.get("name").and_then(Value::as_str).ok_or("ComfyUI gave no file name")?;
        Ok(answer.get("subfolder").and_then(Value::as_str).filter(|s| !s.is_empty()).map_or_else(|| name.to_string(), |sub| format!("{sub}/{name}")))
    }
}
