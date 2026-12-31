//! The image engine's model list and what a model still needs (MD3.3, MD-08), as `models`, `requirements`, `ready` and
//! `sdProvider` in packages/core/src/sdcpp.ts have them: change both together. Library only: nothing calls it yet.
//! `tests/sdcpp_models.rs` replays the `list` and `requirements` lines of `sdcpp.jsonl`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::sdcpp::{family_for, is_mlx};
use crate::agent_rules::{found, pattern};
use crate::json::Value;

macro_rules! is {
    ($text:expr, $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        found(CELL.get_or_init(|| pattern($source, true)), $text)
    }};
}

/// One model file of the image engine.
#[derive(Debug, Clone, PartialEq)]
pub struct Model {
    /// The file.
    pub path: PathBuf,
    /// Its name inside `models/image` (or `other/…`), with `/` between the parts.
    pub rel: String,
    /// Bytes.
    pub size: u64,
}

/// A file a family needs besides the model: `(repository, path in it, size in GB)`.
pub type Companion = (&'static str, &'static str, f64);

/// The companions of a family, by its id. The paths are those of [`super::sdcpp::Family::companions`].
pub fn companions(family: &str) -> &'static [Companion] {
    match family {
        "wan" => &[("Comfy-Org/Wan_2.1_ComfyUI_repackaged", "split_files/vae/wan_2.1_vae.safetensors", 0.25), ("city96/umt5-xxl-encoder-gguf", "umt5-xxl-encoder-Q5_K_M.gguf", 4.15)],
        "qwen-image" => &[("Comfy-Org/Qwen-Image_ComfyUI", "split_files/vae/qwen_image_vae.safetensors", 0.25), ("unsloth/Qwen2.5-VL-7B-Instruct-GGUF", "Qwen2.5-VL-7B-Instruct-UD-Q4_K_XL.gguf", 5.0)],
        "flux" => &[
            ("second-state/FLUX.1-schnell-GGUF", "ae.safetensors", 0.33),
            ("second-state/FLUX.1-schnell-GGUF", "clip_l.safetensors", 0.25),
            ("second-state/FLUX.1-schnell-GGUF", "t5xxl-Q8_0.gguf", 5.0),
        ],
        _ => &[],
    }
}

/// The family's name as the person sees it.
pub fn family_name(family: &str) -> &'static str {
    match family {
        "wan" => "Wan video",
        "qwen-image" => "Qwen-Image",
        "flux" => "Flux",
        _ => "Stable Diffusion (SD 1.5 / SDXL)",
    }
}

/// The last part of a `/` path.
fn last(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// The entries of a folder in name order (as Node lists them); none when it cannot be read.
fn entries(dir: &Path) -> Vec<fs::DirEntry> {
    let mut all: Vec<_> = fs::read_dir(dir).map(|d| d.filter_map(Result::ok).collect()).unwrap_or_default();
    all.sort_by_key(fs::DirEntry::file_name);
    all
}

/// The first file of that name in a folder or below, any case.
pub fn find_file(dir: &Path, name: &str) -> Option<PathBuf> {
    for e in entries(dir) {
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_file() && e.file_name().to_string_lossy().to_lowercase() == name.to_lowercase() {
            return Some(e.path());
        }
        if kind.is_dir() {
            if let Some(found) = find_file(&e.path(), name) {
                return Some(found);
            }
        }
    }
    None
}

fn walk(dir: &Path, inside: &str, out: &mut Vec<Model>) {
    for e in entries(dir) {
        let name = e.file_name().to_string_lossy().into_owned();
        let rel = if inside.is_empty() { name.clone() } else { format!("{inside}/{name}") };
        if e.file_type().is_ok_and(|k| k.is_dir()) {
            walk(&e.path(), &rel, out);
        } else if is!(&name, r"\.(safetensors|ckpt|gguf)$") && !is!(&name, r"mmproj|vae|clip|t5xxl|text[_-]?encoder") {
            // The TypeScript fails the whole list on a file that cannot be read; here it is left out.
            let Ok(meta) = fs::metadata(e.path()) else { continue };
            if meta.len() > 100 * 1024 * 1024 {
                out.push(Model { path: e.path(), rel, size: meta.len() });
            }
        }
    }
}

/// The image models: `models/image`, and the files of `models/other` that are clearly image models.
pub fn models(models_dir: &Path) -> Vec<Model> {
    let mut out = Vec::new();
    walk(&models_dir.join("image"), "", &mut out);
    let mut other = Vec::new();
    walk(&models_dir.join("other"), "", &mut other);
    // The path inside models/other only: the folder above can hold anything.
    other.retain(|m| is!(&m.rel, r"qwen[-_ ]?image|flux|sdxl|sd[-_]?xl|stable[-_]?diffusion|sd[-_]?1\.?5|z[-_]?image"));
    out.extend(other.into_iter().map(|m| Model { rel: format!("other/{}", m.rel), ..m }));
    out
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

/// The provider's list (`ModelInfo`s); MLX models only on a Mac (`platform` is Node's `darwin`).
pub fn list_models(models_dir: &Path, platform: &str) -> Vec<Value> {
    let info = |m: Model| {
        let file = last(&m.rel);
        let name = [".safetensors", ".ckpt", ".gguf"]
            .iter()
            .find_map(|end| file.len().checked_sub(end.len()).filter(|&at| file.get(at..).is_some_and(|t| t.eq_ignore_ascii_case(end))).map(|at| &file[..at]))
            .unwrap_or(file);
        let gb = (m.size as f64 / (1u64 << 30) as f64 * 10.0 + 0.5).floor() / 10.0;
        object(vec![
            ("id", Value::text(format!("sdcpp/{}", m.rel))),
            ("providerId", Value::text("sdcpp")),
            ("providerModelId", Value::text(m.rel.as_str())),
            ("name", Value::text(name)),
            ("category", Value::text("image")),
            ("location", Value::text("local")),
            ("details", object(vec![("family", Value::text(family_name(family_for(file).id))), ("sizeGb", Value::number(gb))])),
        ])
    };
    models(models_dir).into_iter().filter(|m| platform == "darwin" || !is_mlx(&m.rel)).map(info).collect()
}

/// The file of a model of the list, or why it cannot be drawn with.
pub fn path_of(models_dir: &Path, id: &str) -> Result<PathBuf, String> {
    models(models_dir).into_iter().find(|m| m.rel == id).map(|m| m.path).ok_or_else(|| format!("The image model {id} is not in KesherAI's models folder any more."))
}

/// The refusal of a model in Apple's format.
pub fn mlx_refusal(model_file: &str) -> Option<String> {
    is_mlx(model_file).then(|| {
        let name = last(model_file);
        format!("{name} is in Apple's MLX format, which runs only on Mac computers. Download a GGUF version of the model instead (Models → Images shows ones that run on this computer).")
    })
}

fn have(models_dir: &Path, companion: &Companion) -> bool {
    models_dir.join("image-support").join(companion.0).join(companion.1).exists()
}

fn installed(engine_dir: &Path, platform: &str) -> bool {
    find_file(engine_dir, if platform == "win32" { "sd-cli.exe" } else { "sd-cli" }).is_some()
}

/// Whether the engine and every extra file of the model are here.
pub fn ready(engine_dir: &Path, models_dir: &Path, model_file: &str, platform: &str) -> bool {
    installed(engine_dir, platform) && companions(family_for(model_file).id).iter().all(|c| have(models_dir, c))
}

/// What a model needs before it can run: `{ family, engineInstalled, extras }`.
pub fn requirements(engine_dir: &Path, models_dir: &Path, model_file: &str, platform: &str) -> Value {
    let id = family_for(model_file).id;
    let extra = |c: &Companion| object(vec![("name", Value::text(last(c.1))), ("repo", Value::text(c.0)), ("sizeGb", Value::number(c.2)), ("have", Value::Bool(have(models_dir, c)))]);
    object(vec![
        ("family", Value::text(family_name(id))),
        ("engineInstalled", Value::Bool(installed(engine_dir, platform))),
        ("extras", Value::Arr(companions(id).iter().map(extra).collect())),
    ])
}
