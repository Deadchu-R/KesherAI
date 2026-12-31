//! The download of a vision model's two files, as `install` and `sizeGb` of packages/core/src/vision-service.ts. The
//! repository's listing and the download itself are behind [`ModelHub`]. Library only: nothing calls it yet.

use std::fs;
use std::path::Path;

use super::vision::{pick_hub_file, saved_name, VisionModel};

/// One file of a repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HubFile {
    pub path: String,
    pub url: String,
    pub size: u64,
    pub sha256: Option<String>,
}

/// The model hub and the download queue.
pub trait ModelHub {
    fn list(&mut self, repo: &str) -> Result<Vec<HubFile>, String>;
    /// Returns when `dest` is complete and matches the file's size and hash; `dest` never holds a partial file.
    fn download(&mut self, file: &HubFile, dest: &Path, label: &str) -> Result<(), String>;
}

/// The model and the projector of a listing.
fn pair<'a>(files: &'a [HubFile], model: &VisionModel) -> (Option<&'a HubFile>, Option<&'a HubFile>) {
    let paths: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
    let weights = pick_hub_file(&paths, &model.file_pattern);
    let rest: Vec<&str> = paths.iter().copied().filter(|p| Some(*p) != weights).collect();
    let projector = pick_hub_file(&rest, &model.mmproj_pattern);
    let file = |path: Option<&str>| path.and_then(|p| files.iter().find(|f| f.path == p));
    (file(weights), file(projector))
}

/// Downloads what is missing of the two files into the model's folder under `dir`.
///
/// # Errors
/// The hub's or the download's message, or that the repository lacks a file.
pub fn install(dir: &Path, model: &VisionModel, hub: &mut dyn ModelHub) -> Result<(), String> {
    let files = hub.list(&model.repo)?;
    let (weights, projector) = pair(&files, model);
    let (Some(weights), Some(projector)) = (weights, projector) else {
        let lacks = if weights.is_none() { "model" } else { "vision" };
        return Err(format!("{} has no {lacks} file that KesherAI knows.", model.repo));
    };
    let folder = model.repo.split('/').fold(dir.to_path_buf(), |p, part| p.join(part));
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    for (file, is_projector) in [(weights, false), (projector, true)] {
        let dest = folder.join(saved_name(&file.path, is_projector));
        if !dest.exists() {
            hub.download(file, &dest, &format!("{} · {}", model.name, file.path))?;
        }
    }
    Ok(())
}

/// The two files' real size in GB; `None` when the listing cannot be read or lacks one.
pub fn size_gb(model: &VisionModel, hub: &mut dyn ModelHub) -> Option<f64> {
    let files = hub.list(&model.repo).ok()?;
    let (weights, projector) = pair(&files, model);
    Some(weights?.size.saturating_add(projector?.size) as f64 / f64::from(1 << 30))
}
