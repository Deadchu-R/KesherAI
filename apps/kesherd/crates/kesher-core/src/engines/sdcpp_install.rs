//! The downloads of the image engine, as `install`, `prepare`, `prepareUpscaler` and `upscale` of
//! packages/core/src/sdcpp.ts. GitHub, the model hub, the download queue and the unpacking are behind [`SdHost`]. The
//! caller runs one of these at a time and in the background. Library only: nothing calls it yet.
//! `tests/sdcpp_install.rs` replays the `install`, `prepare` and `upscaler` lines of `sdcpp.jsonl`.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

use super::run::run;
use super::sdcpp::{family_for, pick_sd_assets};
use super::sdcpp_models::{companions, family_name, find_file, Companion};
use super::sdcpp_setup::{is_png, upscale_args, upscaler_path, SEND_A_PNG, UPSCALER_NOT_SET_UP, UPSCALER_URL};
use super::vision_install::{HubFile, ModelHub};
use crate::json::Value;

const RELEASES: &str = "https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest";

/// What an install needs beyond the model hub.
pub trait SdHost: ModelHub {
    /// The status and body of a GitHub `GET`.
    fn get(&mut self, url: &str) -> Result<(u16, String), String>;
    /// Unpacks `archive` into `to`, never writing outside it.
    fn extract(&mut self, archive: &Path, to: &Path) -> Result<(), String>;
}

/// The computer the engine is picked for.
#[derive(Debug, Clone, Copy)]
pub struct Machine<'a> {
    pub platform: &'a str,
    pub arch: &'a str,
    pub nvidia: bool,
}

fn program(machine: Machine<'_>) -> &'static str {
    if machine.platform == "win32" { "sd-cli.exe" } else { "sd-cli" }
}

/// A name from the network used as one part of a path.
fn plain(name: &str) -> Result<&str, String> {
    let mut parts = Path::new(name).components();
    let one = matches!(parts.next(), Some(Component::Normal(_))) && parts.next().is_none() && !name.contains(['/', '\\']);
    one.then_some(name).ok_or_else(|| "The image engine's release has a bad name.".to_string())
}

/// `install`: the engine's program, downloaded from the latest release the first time.
///
/// # Errors
/// The TypeScript's texts, or the host's.
pub fn install(engine_dir: &Path, machine: Machine<'_>, host: &mut dyn SdHost) -> Result<PathBuf, String> {
    let exe = program(machine);
    if let Some(there) = find_file(engine_dir, exe) {
        return Ok(there);
    }
    let (status, body) = host.get(RELEASES)?;
    if !(200..300).contains(&status) {
        return Err(format!("GitHub answered {status} while looking for the image engine."));
    }
    let release = Value::parse(&body).ok_or("GitHub's list of releases cannot be read.")?;
    let tag = plain(release.get("tag_name").and_then(Value::as_str).unwrap_or_default())?;
    let assets: Vec<HubFile> = match release.get("assets") {
        Some(Value::Arr(all)) => all
            .iter()
            .filter_map(|a| {
                let text = |key: &str| a.get(key).and_then(Value::as_str).map(str::to_string);
                Some(HubFile { path: text("name")?, url: text("browser_download_url")?, size: a.get("size").and_then(Value::as_f64)? as u64, sha256: None })
            })
            .collect(),
        _ => Vec::new(),
    };
    let names: Vec<&str> = assets.iter().map(|a| a.path.as_str()).collect();
    let (engine, extra) = pick_sd_assets(&names, machine.platform, machine.arch, machine.nvidia).ok_or("stable-diffusion.cpp has no download for this computer.")?;
    fs::create_dir_all(engine_dir).map_err(|e| e.to_string())?;
    for name in [Some(engine), extra].into_iter().flatten() {
        let Some(asset) = assets.iter().find(|a| a.path == name) else { continue };
        let archive = engine_dir.join(plain(name)?);
        host.download(asset, &archive, &format!("Image engine · {name}"))?;
        host.extract(&archive, &engine_dir.join(tag))?;
        // A leftover archive does no harm.
        let _ = fs::remove_file(&archive);
    }
    find_file(engine_dir, exe).ok_or_else(|| format!("The image engine download did not contain {exe}."))
}

fn companion_path(models_dir: &Path, (repo, path, _): &Companion) -> PathBuf {
    repo.split('/').chain(path.split('/')).fold(models_dir.join("image-support"), |p, part| p.join(part))
}

/// The files a model's family still lacks, and their size in GB (what `prepare` answers at once).
pub fn missing(models_dir: &Path, model_file: &str) -> (Vec<Companion>, f64) {
    let lacking: Vec<Companion> = companions(family_for(model_file).id).iter().copied().filter(|c| !companion_path(models_dir, c).exists()).collect();
    let gb = lacking.iter().fold(0.0, |n, c| n + c.2);
    (lacking, gb)
}

/// The background work of `prepare`: the engine, then each lacking file. A failure leaves the rest for the next ask.
///
/// # Errors
/// The TypeScript's texts, or the host's.
pub fn prepare(engine_dir: &Path, models_dir: &Path, model_file: &str, machine: Machine<'_>, host: &mut dyn SdHost) -> Result<(), String> {
    let family = family_name(family_for(model_file).id);
    let (lacking, _) = missing(models_dir, model_file);
    install(engine_dir, machine, host)?;
    let mut listed: Option<(&str, Vec<HubFile>)> = None;
    for companion in &lacking {
        let (repo, path, _) = *companion;
        if listed.as_ref().is_none_or(|(of, _)| *of != repo) {
            listed = Some((repo, host.list(repo)?));
        }
        let file = listed.iter().flat_map(|(_, files)| files).find(|f| f.path == path).ok_or_else(|| format!("{repo} no longer has {path}."))?;
        let name = path.rsplit('/').next().unwrap_or(path);
        host.download(file, &companion_path(models_dir, companion), &format!("{family} needs · {name}"))?;
    }
    Ok(())
}

/// `prepareUpscaler`: the engine and the upscaler's model.
///
/// # Errors
/// The engine's or the download's.
pub fn setup_upscaler(engine_dir: &Path, models_dir: &Path, machine: Machine<'_>, host: &mut dyn SdHost) -> Result<(), String> {
    install(engine_dir, machine, host)?;
    let dest = upscaler_path(models_dir);
    if dest.exists() {
        return Ok(());
    }
    // The queue asks the server for the size.
    let file = HubFile { path: "RealESRGAN_x4plus_anime_6B.pth".into(), url: UPSCALER_URL.into(), size: 0, sha256: None };
    host.download(&file, &dest, "Image upscaler · RealESRGAN_x4plus_anime_6B")
}

/// `upscale`: a PNG made four times larger. `temp` is where the two passing files go, `id` names them.
///
/// # Errors
/// That the upscaler is not set up, or that the program failed.
pub fn upscale(engine_dir: &Path, models_dir: &Path, machine: Machine<'_>, png: &[u8], temp: &Path, id: &str, stop: &AtomicBool) -> Result<Vec<u8>, String> {
    if !is_png(png) {
        return Err(SEND_A_PNG.to_string());
    }
    let exe = find_file(engine_dir, program(machine)).filter(|_| upscaler_path(models_dir).exists()).ok_or(UPSCALER_NOT_SET_UP)?;
    let file = |n: &str| temp.join(format!("kesher-up-{n}-{id}.png"));
    let (input, out) = (file("in"), file("out"));
    fs::write(&input, png).map_err(|e| e.to_string())?;
    let mut said = String::new();
    let mut command = Command::new(exe);
    command.args(upscale_args(models_dir, &input.to_string_lossy(), &out.to_string_lossy())).current_dir(engine_dir);
    let ended = run(&mut command, None, stop, &mut |piece| {
        said.push_str(piece);
        let cut = said.char_indices().rev().nth(3999).map_or(0, |(at, _)| at);
        said.drain(..cut);
    });
    let result = ended.and_then(|ended| match ended.code {
        Some(0) => fs::read(&out).map_err(|e| e.to_string()),
        code => {
            let lines: Vec<&str> = said.split('\n').collect();
            let code = code.map_or_else(|| "null".to_string(), |c| c.to_string());
            Err(format!("The upscaler failed (exit code {code}):\n{}", lines[lines.len().saturating_sub(8)..].join("\n")))
        }
    });
    for passing in [&input, &out] {
        // Either may not have been written.
        let _ = fs::remove_file(passing);
    }
    result
}
