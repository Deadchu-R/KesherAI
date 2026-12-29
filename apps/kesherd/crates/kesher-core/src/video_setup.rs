//! Video's setup, ported from `packages/core/src/video-setup.ts`: the Wan 2.1 model downloaded when none is chosen, the
//! files ComfyUI's Wan workflow needs, and whether a video model is ready. The disk, the downloads, Hugging Face, the
//! engine and the settings are behind [`VideoHost`]. Nothing calls it yet; `tests/video_setup.rs` holds it to the
//! TypeScript.

use std::path::{Path, PathBuf};

use crate::helper_model::to_fixed1;

/// A model to download.
#[derive(Debug, Clone, Copy)]
pub struct VideoModel {
    pub id: &'static str,
    pub name: &'static str,
    pub repo: &'static str,
    pub file: &'static str,
}

/// `RECOMMENDED_VIDEO_MODEL`: Wan 2.1 text-to-video 1.3B.
pub const RECOMMENDED_VIDEO_MODEL: VideoModel = VideoModel {
    id: "wan2.1-t2v-1.3b",
    name: "Wan 2.1 text-to-video 1.3B",
    repo: "Comfy-Org/Wan_2.1_ComfyUI_repackaged",
    file: "split_files/diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors",
};

/// A file of a Hugging Face repository.
#[derive(Debug, Clone, PartialEq)]
pub struct HubFile {
    pub path: String,
    pub url: String,
    pub size: f64,
    pub sha256: Option<String>,
}

/// One file to download.
#[derive(Debug, Clone, PartialEq)]
pub struct Download {
    pub url: String,
    pub dest: String,
    pub size: f64,
    pub sha256: Option<String>,
    pub label: String,
}

/// What the setup asks of the app.
pub trait VideoHost {
    /// Whether the file is there.
    fn exists(&self, path: &str) -> bool;
    /// Each download's destination and status.
    fn downloads(&self) -> Vec<(String, String)>;
    /// Starts a download and returns its id.
    fn enqueue(&mut self, job: Download) -> String;
    /// The files of a Hugging Face repository.
    fn hub_files(&mut self, repo: &str) -> Result<Vec<HubFile>, String>;
    /// Whether the engine has everything the model needs.
    fn engine_ready(&mut self, model: &str) -> Result<bool, String>;
    /// Starts the download of the model's extra files and returns their size in GB.
    fn prepare(&mut self, model: &str) -> f64;
    /// The video model chosen in the settings.
    fn chosen_model(&self) -> Option<String>;
    /// Chooses the video model and saves the settings.
    fn choose_model(&mut self, path: &str) -> Result<(), String>;
}

/// `join(dir, …parts)`, with the platform's separator.
fn join(dir: &str, parts: &[&str]) -> String {
    let mut path = PathBuf::from(dir);
    path.extend(parts.iter().flat_map(|p| p.split('/')));
    path.to_string_lossy().into_owned()
}

fn model_path(models_dir: &str) -> String {
    join(models_dir, &["video", RECOMMENDED_VIDEO_MODEL.repo, RECOMMENDED_VIDEO_MODEL.file])
}

/// One file ComfyUI's Wan 2.1 workflow needs.
struct WanFile {
    path: &'static str,
    dest: String,
    label: &'static str,
    gb: f64,
}

fn comfy_wan_files(models_dir: &str) -> [WanFile; 3] {
    [
        WanFile { path: RECOMMENDED_VIDEO_MODEL.file, dest: model_path(models_dir), label: "Wan 2.1 1.3B", gb: 2.84 },
        WanFile { path: "split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", dest: join(models_dir, &["text_encoders", "umt5_xxl_fp8_e4m3fn_scaled.safetensors"]), label: "Wan text encoder (umt5 xxl)", gb: 6.74 },
        WanFile { path: "split_files/vae/wan_2.1_vae.safetensors", dest: join(models_dir, &["vae", "wan_2.1_vae.safetensors"]), label: "Wan VAE", gb: 0.25 },
    ]
}

/// `comfyWanStatus`: whether ComfyUI has everything for Wan video, and how much is missing (GB).
pub fn comfy_wan_status(models_dir: &str, host: &dyn VideoHost) -> (bool, f64) {
    let missing: Vec<WanFile> = comfy_wan_files(models_dir).into_iter().filter(|f| !host.exists(&f.dest)).collect();
    (missing.is_empty(), missing.iter().fold(0.0, |n, f| n + f.gb))
}

/// `setupComfyWan`: downloads what is missing and not already downloading; how many files started.
pub fn setup_comfy_wan(models_dir: &str, host: &mut dyn VideoHost) -> Result<usize, String> {
    let repo = RECOMMENDED_VIDEO_MODEL.repo;
    let mut started = 0;
    for f in comfy_wan_files(models_dir) {
        let busy = |(dest, status): &(String, String)| *dest == f.dest && !["failed", "cancelled", "done"].contains(&status.as_str());
        if host.exists(&f.dest) || host.downloads().iter().any(busy) {
            continue;
        }
        let Some(hub) = host.hub_files(repo)?.into_iter().find(|x| x.path == f.path) else { return Err(format!("{repo} no longer has {}.", f.path)) };
        host.enqueue(Download { url: hub.url, dest: f.dest, size: hub.size, sha256: hub.sha256, label: format!("ComfyUI video · {}", f.label) });
        started += 1;
    }
    Ok(started)
}

/// The video model's state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoStatus {
    pub ready: bool,
    pub downloading: bool,
    /// The model's file name.
    pub model: Option<String>,
}

/// What [`VideoSetup::ensure_video_model`] answers: the model's path, or a message for the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ensured {
    Path(String),
    Message(String),
}

/// The setup, with the one model download it may have running.
#[derive(Debug, Default)]
pub struct VideoSetup {
    pending: bool,
}

/// The chosen model, when its file is there.
fn chosen(host: &dyn VideoHost) -> Option<String> {
    host.chosen_model().filter(|path| !path.is_empty() && host.exists(path))
}

impl VideoSetup {
    /// `videoStatus`: ready, downloading, or not there yet; nothing is started.
    pub fn video_status(&self, models_dir: &str, host: &mut dyn VideoHost) -> VideoStatus {
        let dest = model_path(models_dir);
        let file = chosen(host).or_else(|| host.exists(&dest).then_some(dest));
        let ready = file.as_deref().is_some_and(|f| host.engine_ready(f).unwrap_or(false));
        let model = file.as_deref().map(|f| Path::new(f).file_name().map_or_else(String::new, |n| n.to_string_lossy().into_owned()));
        VideoStatus { ready, downloading: self.pending || (file.is_some() && !ready), model }
    }

    /// `ensureVideoModel`: the model there is, or the download of one (then call [`Self::download_finished`]).
    pub fn ensure_video_model(&mut self, models_dir: &str, host: &mut dyn VideoHost) -> Result<Ensured, String> {
        let m = RECOMMENDED_VIDEO_MODEL;
        let dest = model_path(models_dir);
        if let Some(path) = chosen(host) {
            return Ok(Ensured::Path(path));
        }
        if host.exists(&dest) {
            if !host.engine_ready(&dest)? {
                let gb = to_fixed1(host.prepare(&dest));
                return Ok(Ensured::Message(format!("The video model's extra files are downloading (about {gb} GB). Tell the user to follow them in the downloads circle and ask again when they are done.")));
            }
            host.choose_model(&dest)?;
            return Ok(Ensured::Path(dest));
        }
        if self.pending {
            return Ok(Ensured::Message(format!("{} is still downloading. Tell the user to follow it in the downloads circle and ask again when it is done.", m.name)));
        }
        let Some(f) = host.hub_files(m.repo)?.into_iter().find(|x| x.path == m.file) else { return Ok(Ensured::Message(format!("Could not find {} on Hugging Face.", m.file))) };
        self.pending = true;
        let file_name = m.file.rsplit('/').next().unwrap_or(m.file);
        host.enqueue(Download { url: f.url, dest: dest.clone(), size: f.size, sha256: f.sha256, label: format!("{} · {file_name}", m.name) });
        let gb = to_fixed1(f.size / 1_073_741_824.0 + host.prepare(&dest));
        Ok(Ensured::Message(format!("There was no video model yet, so KesherAI started downloading {} (about {gb} GB with its text encoder and VAE). Tell the user it is downloading (they can follow it in the downloads circle) and to ask again when it is done.", m.name)))
    }

    /// The end of the download [`Self::ensure_video_model`] started: a model that came is chosen.
    pub fn download_finished(&mut self, models_dir: &str, done: bool, host: &mut dyn VideoHost) {
        if done {
            // A save that fails is left for the next time, as in the app.
            let _ = host.choose_model(&model_path(models_dir));
        }
        self.pending = false;
    }
}
