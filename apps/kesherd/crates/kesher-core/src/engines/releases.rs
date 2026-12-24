//! The engines' downloads on GitHub (K130, K131): what `install` of packages/core/src/sdcpp.ts and whisper.ts asks and
//! picks; change them together. Read-only: the answer names the files; fetching one is the `download` run's work, and
//! opening the archive stays in the app. Only `api.github.com` is asked, over `net::https`.

use crate::json::Value;
use crate::net::https::{Https, Limits};

use super::sdcpp::pick_sd_assets;
use super::speech::pick_whisper_asset;

const SD: &str = "https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest";
const WHISPER: &str = "https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=8";

/// One file to fetch.
#[derive(Debug, Clone, PartialEq)]
pub struct Asset {
    /// The file's name in the release.
    pub name: String,
    /// Where it is fetched from.
    pub url: String,
    /// Bytes.
    pub size: u64,
}

/// The files of one release.
#[derive(Debug, Clone, PartialEq)]
pub struct Release {
    /// Its tag.
    pub tag: String,
    /// The engine first, then what goes with it.
    pub assets: Vec<Asset>,
}

fn ask(https: &Https, url: &str, what: &str) -> Result<Value, String> {
    let answer = https.get(url, &[("accept", "application/vnd.github+json"), ("user-agent", "KesherAI")], Limits::default())?;
    if !(200..300).contains(&answer.status) {
        return Err(format!("GitHub answered {} while looking for the {what} engine.", answer.status));
    }
    std::str::from_utf8(&answer.body).ok().and_then(Value::parse).ok_or_else(|| format!("GitHub's answer about the {what} engine could not be read."))
}

/// The release's files with a plain name, an address of this repository's releases and a size.
fn assets(release: &Value, repo: &str) -> Vec<Asset> {
    let Some(Value::Arr(items)) = release.get("assets") else { return Vec::new() };
    let start = format!("https://github.com/{repo}/releases/download/");
    items
        .iter()
        .filter_map(|a| {
            let name = a.get("name")?.as_str().filter(|n| !n.is_empty() && !n.starts_with('.') && !n.contains(['/', '\\', ':']))?;
            let url = a.get("browser_download_url")?.as_str().filter(|u| u.starts_with(&start))?;
            Some(Asset { name: name.into(), url: url.into(), size: a.get("size")?.as_f64()? as u64 })
        })
        .collect()
}

fn tag(release: &Value) -> String {
    release.get("tag_name").and_then(Value::as_str).unwrap_or_default().to_string()
}

/// The image engine's download for this computer (`platform` and `arch` as Node names them).
///
/// # Errors
/// GitHub cannot be asked, or has no build for this computer.
pub fn image_engine(https: &Https, platform: &str, arch: &str, nvidia: bool) -> Result<Release, String> {
    let release = ask(https, SD, "image")?;
    let all = assets(&release, "leejet/stable-diffusion.cpp");
    let names: Vec<&str> = all.iter().map(|a| a.name.as_str()).collect();
    let (engine, extra) = pick_sd_assets(&names, platform, arch, nvidia).ok_or("stable-diffusion.cpp has no download for this computer.")?;
    let picked = [Some(engine), extra].into_iter().flatten().filter_map(|n| all.iter().find(|a| a.name == n).cloned()).collect();
    Ok(Release { tag: tag(&release), assets: picked })
}

/// The speech engine's download for Windows: the newest release can be published before its files are uploaded, so the
/// last few are looked through.
///
/// # Errors
/// GitHub cannot be asked, or none of the releases has a build for this computer.
pub fn speech_engine(https: &Https, nvidia: bool) -> Result<Release, String> {
    let releases = ask(https, WHISPER, "speech")?;
    let Value::Arr(releases) = releases else { return Err("GitHub's answer about the speech engine could not be read.".into()) };
    for release in releases.iter().filter(|r| r.get("draft") != Some(&Value::Bool(true))) {
        let all = assets(release, "ggml-org/whisper.cpp");
        let names: Vec<&str> = all.iter().map(|a| a.name.as_str()).collect();
        if let Some(asset) = pick_whisper_asset(&names, nvidia).and_then(|n| all.iter().find(|a| a.name == n)) {
            return Ok(Release { tag: tag(release), assets: vec![asset.clone()] });
        }
    }
    Err("whisper.cpp has no download for this computer right now. Try again later, or use a cloud speech service under Settings → Speech.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::https::testing::{answer, serve};

    fn file(repo: &str, name: &str) -> String {
        format!(r#"{{"name":"{name}","size":7,"browser_download_url":"https://github.com/{repo}/releases/download/v/{name}"}}"#)
    }

    #[test]
    fn the_builds_for_this_computer_are_picked_from_githubs_answer() {
        let sd = "leejet/stable-diffusion.cpp";
        let latest = format!(r#"{{"tag_name":"m1","assets":[{},{}]}}"#, file(sd, "sd-bin-win-cuda12-x64.zip"), file(sd, "cudart-sd-bin-win-cu12-x64.zip"));
        let w = "ggml-org/whisper.cpp";
        let list = format!(
            r#"[{{"tag_name":"v3","draft":true,"assets":[{a}]}},{{"tag_name":"v2","assets":[]}},{{"tag_name":"v1","assets":[{{"name":"whisper-bin-x64.zip","size":7,"browser_download_url":"https://evil.example/x.zip"}},{a}]}}]"#,
            a = file(w, "whisper-blas-bin-x64.zip")
        );
        let server = serve(&["api.github.com"], vec![answer("200 OK", "", latest.as_bytes()), answer("200 OK", "", list.as_bytes()), answer("403 No", "", b"{}")]);
        let https = server.client();
        let image = image_engine(&https, "win32", "x64", true).unwrap();
        assert_eq!((image.tag.as_str(), image.assets.len(), image.assets[0].size), ("m1", 2, 7));
        let speech = speech_engine(&https, false).unwrap();
        assert_eq!((speech.tag.as_str(), speech.assets[0].name.as_str()), ("v1", "whisper-blas-bin-x64.zip"));
        assert_eq!(speech_engine(&https, false).unwrap_err(), "GitHub answered 403 while looking for the speech engine.");
        assert!(server.seen.lock().unwrap()[0].starts_with("GET /repos/leejet/stable-diffusion.cpp/releases/latest "));
    }
}
