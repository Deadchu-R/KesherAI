//! The tools that reach beyond the project folder (system-tools.ts, public-url.ts `fetchPublic`): which developer
//! tools are installed, installing one, reading a public web page and downloading a file. Programs run through
//! [`CommandHost`]; HTTP (TLS, DNS, Tor) is the implementer's [`Web`]. Change both sides together.
//!
//! Stricter than the TypeScript: an address is read by a narrow parser (no user name, no encoded or non-ASCII host),
//! the fetch is told which checked addresses it may connect to, a name that does not resolve is refused, a page is
//! read up to 10 MB, and a download is written beside its place and moved there (a link is never written through).
//! Not here: `web_search` (its pages are read in [`crate::web_parse`]) and finding new programs on the PATH.

use std::fs;
use std::io::{Read, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use kesher_core::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};
use kesher_core::agent::command_api::{CommandHost, CommandSpec};
use kesher_core::agent::execute::CallInfo;
use kesher_core::agent::shell_host::handles;
use kesher_base::js::{tail, trim};
use kesher_core::agent::safety::{assert_public_url, install_command, private_address, private_host_name};
use crate::web_parse::{html_to_text, page_text, PAGE_CHARS};
use kesher_core::agent_files::{policy_file_ask_resolved, Roots};
use kesher_base::agent_rules::{danger_reason, Risk};
use kesher_base::json::{Value, Wire};

/// The old path of [`kesher_core::net::url`].
pub use kesher_core::net::url::Url;

const MAX_REDIRECTS: usize = 5;
const MAX_PAGE_BYTES: u64 = 10 << 20;
const AGENT: (&str, &str) = ("user-agent", "KesherAI (+https://github.com/Deadchu-R/KesherAI)");

/// name, label, check command
const INSTALLABLE: [[&str; 3]; 11] = [
    ["python", "Python 3", "python3 --version"],
    ["java", "Java (OpenJDK 21)", "java -version"],
    ["node", "Node.js LTS", "node --version"],
    ["git", "Git", "git --version"],
    ["dotnet", ".NET SDK 8", "dotnet --version"],
    ["cmake", "CMake", "cmake --version"],
    ["go", "Go", "go version"],
    ["rust", "Rust (rustup)", "rustc --version"],
    ["github", "GitHub CLI", "gh --version"],
    ["ffmpeg", "FFmpeg", "ffmpeg -version"],
    ["vscode", "Visual Studio Code", "code --version"],
];

/// What a server answered to one request.
pub struct Response {
    /// The status code.
    pub status: u16,
    /// Its words.
    pub status_text: String,
    /// The `location` header.
    pub location: Option<String>,
    /// The `content-type` header.
    pub content_type: String,
    /// The body.
    pub body: Box<dyn Read>,
}

/// A page fetched through Tor.
#[derive(Debug, Clone)]
pub struct TorPage {
    /// The final address.
    pub url: String,
    /// The status code.
    pub status: u16,
    /// The content type.
    pub content_type: String,
    /// The body.
    pub body: String,
}

/// The network. The implementer does DNS, TLS and Tor.
pub trait Web {
    /// The addresses of a host name (none: it does not resolve).
    fn resolve(&mut self, host: &str) -> Vec<String>;
    /// One GET that does NOT follow redirects and connects only to one of `addresses`, within `timeout_ms`.
    fn get(&mut self, url: &Url, addresses: &[String], headers: &[(&str, &str)], timeout_ms: u64, stop: &AtomicBool) -> Result<Response, String>;
    /// The page through Tor; `None` when there is no Tor.
    fn tor(&mut self, _url: &str, _stop: &AtomicBool) -> Option<Result<TorPage, String>> {
        None
    }
}

/// The chat's web settings that bear on fetching.
#[derive(Debug, Clone, Default)]
pub struct WebPrefs {
    /// Read only from these sites.
    pub only: Vec<String>,
    /// Never read these.
    pub never: Vec<String>,
    /// Dark web sites are on.
    pub onion: bool,
}

/// A site name as written by the user (`https://www.x.com/a` → `x.com`).
pub fn site_name(text: &str) -> String {
    let lower = trim(text).to_lowercase();
    let rest = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://")).unwrap_or(&lower);
    rest.strip_prefix("www.").unwrap_or(rest).split('/').next().unwrap_or_default().to_string()
}

fn on_site(host: &str, site: &str) -> bool {
    let host = host.strip_prefix("www.").unwrap_or(host);
    host == site || host.ends_with(&format!(".{site}"))
}

pub(crate) enum Failed {
    /// Refused by the address rules: never tried another way.
    Refused(&'static str),
    Other(String),
}

impl Failed {
    pub(crate) fn why(self) -> String {
        match self {
            Failed::Refused(why) => why.to_string(),
            Failed::Other(why) => why,
        }
    }
}

/// public-url.ts `fetchPublic`: every address, and every redirect, is checked before it is asked.
pub(crate) fn fetch_public(web: &mut dyn Web, url: &Url, headers: &[(&str, &str)], timeout_ms: u64, stop: &AtomicBool) -> Result<(Response, Url), Failed> {
    let mut at = url.clone();
    for hop in 0.. {
        if stop.load(Ordering::Relaxed) {
            return Err(Failed::Other("Stopped.".to_string()));
        }
        let host = at.host.trim_start_matches('[').trim_end_matches(']').to_string();
        // Looked up once: what was checked is what is connected to.
        let addresses = match host.parse::<IpAddr>() {
            Ok(ip) => vec![ip.to_string()],
            Err(_) if private_host_name(&at.host) => vec![],
            Err(_) => web.resolve(&host).iter().map(|a| a.parse::<IpAddr>().map_or_else(|_| a.clone(), |ip| ip.to_string())).collect(),
        };
        assert_public_url(at.protocol, &at.host, &|_| addresses.clone()).map_err(Failed::Refused)?;
        if addresses.is_empty() || addresses.iter().any(|a| a.parse::<IpAddr>().is_err() || private_address(a)) {
            return Err(Failed::Other("ENOTFOUND".to_string()));
        }
        let response = web.get(&at, &addresses, headers, timeout_ms, stop).map_err(Failed::Other)?;
        let to = response.location.as_deref().filter(|to| (300..400).contains(&response.status) && !to.is_empty());
        let Some(to) = to else { return Ok((response, at)) };
        if hop >= MAX_REDIRECTS {
            return Err(Failed::Other("The page redirected too many times.".to_string()));
        }
        at = at.join(to).ok_or(Failed::Refused("Only http and https links can be opened."))?;
    }
    unreachable!("the loop returns")
}

fn check_url(raw: &str) -> Result<Url, String> {
    let scheme = raw.split_once(':').map(|(s, _)| trim(s).to_ascii_lowercase());
    let url = Url::parse(raw).ok_or_else(|| match scheme.as_deref() {
        Some("http" | "https") | None => "Invalid URL".to_string(),
        _ => "Only http and https links can be opened.".to_string(),
    })?;
    if private_host_name(&url.host) {
        return Err("web_fetch only opens public web pages, not addresses on this computer or the home network.".to_string());
    }
    Ok(url)
}

fn output(text: String) -> ToolOutput {
    ToolOutput::from_value(&Value::Obj(vec![("output".to_string(), Value::Str(text))])).expect("an output")
}

fn first_line(s: &str) -> &str {
    trim(s).split('\n').next().unwrap_or_default().trim_end_matches('\r')
}

/// The PATH entries that are full paths and lie outside the project's folders.
fn outside_path(path: &std::ffi::OsStr, roots: &[&PathBuf]) -> String {
    let real = |p: &Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let kept = std::env::split_paths(path).filter(|dir| {
        dir.is_absolute() && !roots.iter().any(|root| dir.starts_with(root) || real(dir).starts_with(real(root)))
    });
    std::env::join_paths(kept).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()
}

/// A folder of the system's own, for commands that belong to no project.
fn system_folder() -> String {
    if cfg!(windows) {
        format!("{}\\System32", std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string()))
    } else {
        "/".to_string()
    }
}

/// The system tools of one chat.
pub struct SystemTools<'a> {
    /// The project and the folders the user gave.
    pub roots: Roots,
    /// `process.platform`.
    pub platform: &'a str,
    /// The folder commands run in when the chat has no project.
    pub cwd: String,
    /// Runs programs.
    pub commands: &'a mut dyn CommandHost,
    /// The network.
    pub web: &'a mut dyn Web,
    /// The chat's web settings.
    pub prefs: WebPrefs,
    /// Told of a downloaded file and its text before (`None`: new, or not text), for undo.
    pub changed: &'a mut dyn FnMut(PathBuf, Option<String>),
}

impl SystemTools<'_> {
    fn shell(&mut self, command: &str, timeout_ms: u64, stop: &AtomicBool) -> kesher_core::agent::command_api::ShellResult {
        // Programs come from outside the project only. A WSL or SSHFS folder stays as it is: the host says it runs none.
        let project = self.roots.workspace.as_ref().map(|w| w.display().to_string());
        let cwd = project.filter(|p| !handles(p)).unwrap_or_else(system_folder);
        let roots: Vec<&PathBuf> = self.roots.workspace.iter().chain(&self.roots.extra).collect();
        let path = outside_path(&std::env::var_os("PATH").unwrap_or_default(), &roots);
        let env = vec![("PATH".to_string(), path), ("NoDefaultCurrentDirectoryInExePath".to_string(), "1".to_string())];
        self.commands.run(&CommandSpec { command: command.to_string(), cwd, timeout_ms, env }, stop, &mut |_| {})
    }

    fn check_command(&self, row: &[&str; 3]) -> String {
        if row[0] == "python" && self.platform == "win32" {
            "py -3 --version".to_string()
        } else {
            row[2].to_string()
        }
    }

    /// What the permission check needs to know of a call (the caller adds `taint`); `None` for another tool.
    pub fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        let text = |key: &str| call.arguments.get(key).and_then(Value::as_str).unwrap_or_default();
        let mut info = CallInfo::default();
        info.risk = match call.name.as_str() {
            "check_tools" | "web_fetch" => "read",
            "install_tool" => {
                let name = text("name");
                info.command = install_command(name, self.platform);
                info.danger = info.command.as_deref().and_then(|c| danger_reason(c, self.roots.workspace.as_ref().and_then(|w| w.to_str()))).map(str::to_string);
                let row = INSTALLABLE.iter().find(|r| r[0] == name);
                info.preview = Some(match (&info.command, row) {
                    (Some(command), Some(row)) => Ok(format!("Install {}:\n{command}", row[1])),
                    _ => Err(format!("There is no {name} package for this system. Known: {}.", INSTALLABLE.map(|r| r[0]).join(", "))),
                });
                "exec"
            }
            "download_file" => {
                let path = text("path");
                if let Ok(resolved) = self.roots.resolve(path) {
                    info.ask_first = policy_file_ask_resolved(Risk::Write, path, &resolved);
                }
                info.preview = Some(Ok(format!("Download {}\n→ {path}", text("url"))));
                "write"
            }
            _ => return None,
        }
        .to_string();
        Some(info)
    }

    fn check_tools(&mut self, call: &ToolCall, stop: &AtomicBool) -> String {
        let names: Vec<String> = match call.arguments.get("names") {
            Some(Value::Arr(a)) if !a.is_empty() => a.iter().map(|v| v.as_str().map_or_else(|| v.write(), str::to_string)).collect(),
            _ => INSTALLABLE.iter().map(|r| r[0].to_string()).collect(),
        };
        let mut lines = Vec::new();
        for n in &names {
            let Some(row) = INSTALLABLE.iter().find(|r| r[0] == n) else {
                lines.push(format!("{n}: unknown (known: {})", INSTALLABLE.map(|r| r[0]).join(", ")));
                continue;
            };
            let command = self.check_command(row);
            let r = self.shell(&command, 15_000, stop);
            let low = r.output.to_lowercase();
            let missing = ["is not recognized", "not found", "microsoft store"].iter().any(|m| low.contains(m));
            lines.push(if r.code.0 == Some(0.0) && !missing { format!("{n}: {}", first_line(&r.output)) } else { format!("{n}: not installed") });
        }
        format!("{}\n\nTo install one, call install_tool.", lines.join("\n"))
    }

    fn install_tool(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<String, String> {
        let name = call.arguments.get("name").and_then(Value::as_str).unwrap_or_default();
        let (Some(command), Some(row)) = (install_command(name, self.platform), INSTALLABLE.iter().find(|r| r[0] == name)) else {
            return Err(format!("There is no {name} package for this system."));
        };
        let r = self.shell(&command, 1_200_000, stop);
        let lines: Vec<&str> = trim(&r.output).split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
        let end = lines[lines.len().saturating_sub(15)..].join("\n");
        let low = r.output.to_lowercase();
        // winget answers "already installed" with a non-zero code.
        if r.code.0 != Some(0.0) && !low.contains("already installed") && !low.contains("no newer package") {
            return Err(format!("Installing {name} failed:\n{end}\n{}", r.status));
        }
        let command = self.check_command(row);
        let check = self.shell(&command, 15_000, stop);
        let found = if check.code.0 == Some(0.0) {
            format!("Installed: {}", first_line(&check.output))
        } else {
            "Installed, but this session cannot find it yet. Tell the user to restart KesherAI so the new PATH applies, or use the tool's full path.".to_string()
        };
        Ok(format!("{end}\n\n{found}"))
    }

    fn web_fetch(&mut self, raw: &str, stop: &AtomicBool) -> Result<String, String> {
        let url = check_url(raw)?;
        if url.host.ends_with(".onion") {
            if !self.prefs.onion {
                return Err("Dark web (.onion) sites are off. The user can switch them on in Settings → Web.".to_string());
            }
            let p = self.web.tor(&url.href(), stop).ok_or("A .onion site opens only through Tor: install Tor (the chat's web settings, ⚙ beside the globe).")??;
            if !(200..300).contains(&p.status) {
                return Err(format!("The .onion site answered {}.", p.status));
            }
            let text = if p.content_type.to_lowercase().contains("html") { html_to_text(&p.body) } else { p.body };
            return Ok(format!("{}\n(A .onion site, opened through Tor.)\n\n{}", p.url, kesher_base::js::head(&text, 30_000)));
        }
        let sites = |list: &[String]| list.iter().map(|s| site_name(s)).filter(|s| !s.is_empty()).collect::<Vec<_>>();
        let (only, never) = (sites(&self.prefs.only), sites(&self.prefs.never));
        let allowed = |u: &Url| -> Result<(), String> {
            let host = u.host.strip_suffix('.').unwrap_or(&u.host);
            if !only.is_empty() && !only.iter().any(|d| on_site(host, d)) {
                return Err(format!("This chat reads only from: {} (the user set it). Pick a page there.", only.join(", ")));
            }
            if never.iter().any(|d| on_site(host, d)) {
                return Err("This chat never reads from that site (the user set it).".to_string());
            }
            Ok(())
        };
        allowed(&url)?;
        let mut status = None;
        let why = match fetch_public(self.web, &url, &[AGENT], 30_000, stop) {
            Ok((res, last)) if (200..300).contains(&res.status) => {
                // A redirect may not leave the chat's sites.
                allowed(&last)?;
                let mut bytes = Vec::new();
                res.body.take(MAX_PAGE_BYTES).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
                let text = page_text(&String::from_utf8_lossy(&bytes), &res.content_type, PAGE_CHARS);
                return Ok(format!("{}\n\n{text}", last.href()));
            }
            Ok((res, _)) => {
                status = Some(res.status);
                format!("The page answered {} {}.", res.status, res.status_text)
            }
            Err(Failed::Refused(why)) => return Err(why.to_string()),
            Err(Failed::Other(e)) if stop.load(Ordering::Relaxed) => return Err(e),
            Err(Failed::Other(e)) => format!("The page did not open ({e})."),
        };
        // Blocked here: once more through Tor.
        if status.is_none_or(|s| s == 403 || s == 451) {
            if let Some(tor) = self.web.tor(&url.href(), stop) {
                let p = tor.map_err(|e| format!("{why} Through Tor it did not open either: {e}"))?;
                if !(200..300).contains(&p.status) {
                    return Err(format!("{why} Through Tor the page answered {}.", p.status));
                }
                let text = page_text(&p.body, &p.content_type, PAGE_CHARS);
                return Ok(format!("{}\n(Opened through Tor: it did not open directly from this computer. Tell the user you used Tor for this page.)\n\n{text}", p.url));
            }
        }
        Err(why)
    }

    fn download_file(&mut self, raw: &str, path: &str, stop: &AtomicBool) -> Result<String, String> {
        let url = check_url(raw)?;
        let dest = self.roots.resolve(path)?;
        if fs::symlink_metadata(&dest).is_ok_and(|m| !m.is_file() && !m.file_type().is_symlink()) {
            return Err(format!("\"{path}\" is not a file."));
        }
        let (res, _) = fetch_public(self.web, &url, &[], 600_000, stop).map_err(|e| match e {
            Failed::Refused(why) => why.to_string(),
            Failed::Other(e) => e,
        })?;
        if !(200..300).contains(&res.status) {
            return Err(format!("The server answered {} {}.", res.status, res.status_text));
        }
        let folder = dest.parent().ok_or_else(|| format!("\"{path}\" cannot be used."))?;
        fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        // The folder may have changed while the server answered.
        let dest = self.roots.resolve(path)?;
        let before = fs::read_to_string(&dest).ok();
        let part = folder.join(format!(".kesher-download-{}", std::process::id()));
        let written = (|| -> Result<u64, String> {
            let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&part).map_err(|e| e.to_string())?;
            let (mut body, mut buffer, mut bytes) = (res.body, vec![0u8; 64 * 1024], 0u64);
            loop {
                if stop.load(Ordering::Relaxed) {
                    return Err("Stopped.".to_string());
                }
                let n = body.read(&mut buffer).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                file.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
                bytes += n as u64;
            }
            fs::rename(&part, &dest).map_err(|e| e.to_string())?;
            Ok(bytes)
        })();
        let bytes = written.inspect_err(|_| {
            let _ = fs::remove_file(&part);
        })?;
        (self.changed)(dest, before);
        Ok(format!("Saved {:.2} MB to {path}.", bytes as f64 / (1024.0 * 1024.0)))
    }

    /// Runs one call; `run` of [`ToolRunner`] needs the same.
    pub fn call(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        let text = |key: &str| call.arguments.get(key).and_then(Value::as_str).unwrap_or_default();
        match call.name.as_str() {
            "check_tools" => Ok(self.check_tools(call, stop)),
            "install_tool" => self.install_tool(call, stop),
            "web_fetch" => self.web_fetch(text("url"), stop),
            "download_file" => self.download_file(text("url"), text("path"), stop),
            other => Err(format!("There is no tool called \"{}\".", tail(other, 100))),
        }
        .map(output)
    }
}

/// The specs of these tools, as the TypeScript offers them.
pub fn system_specs() -> Vec<ToolSpec> {
    let names = INSTALLABLE.map(|r| format!("\"{}\"", r[0])).join(",");
    let spec = |name: &str, description: &str, schema: String| ToolSpec { name: name.to_string(), description: description.to_string(), input_schema: Value::parse(&schema).expect("a fixed schema"), defer_loading: None };
    vec![
        spec("check_tools", "Check which developer tools are installed on this computer and their versions: python, java, node, git, dotnet, cmake, go, rust, github (gh), ffmpeg, vscode. Use it before building or running code that needs one.", r#"{"type":"object","properties":{"names":{"type":"array","items":{"type":"string"},"description":"Which to check. Default: all."}}}"#.to_string()),
        spec("install_tool", "Install a developer tool on this computer with the system's package manager (winget on Windows, Homebrew on macOS, apt on Linux): python, java, node, git, dotnet, cmake, go, rust, github, ffmpeg, vscode. The user approves first. After installing, a new terminal may be needed before the command is found; check with check_tools.", format!(r#"{{"type":"object","properties":{{"name":{{"type":"string","enum":[{names}],"description":"Which tool."}}}},"required":["name"]}}"#)),
        spec("web_fetch", "Open a public web page and read its text (documentation, articles, README files, API references). Returns the page's main text without menus and scripts, cut at about 2,500 tokens. Read a page only when the search snippets do not hold the answer.", r#"{"type":"object","properties":{"url":{"type":"string","description":"The https:// address."}},"required":["url"]}"#.to_string()),
        spec("download_file", "Download a file from the web into the project folder (an image, a dataset, a library file, an installer the user asked for). Do not run what you download without asking.", r#"{"type":"object","properties":{"url":{"type":"string"},"path":{"type":"string","description":"Where to save it, relative to the project folder."}},"required":["url","path"]}"#.to_string()),
    ]
}

impl ToolRunner for SystemTools<'_> {
    fn specs(&self) -> Vec<ToolSpec> {
        system_specs()
    }
    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        self.call(call, stop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_entries_of_the_project_are_left_out() {
        let project = std::env::temp_dir().join("kesher-path-project");
        let outside = std::env::temp_dir().join("kesher-path-outside");
        let path = std::env::join_paths([Path::new("."), Path::new("bin"), Path::new(""), &project, &project.join("bin"), &outside]).unwrap();
        assert_eq!(outside_path(&path, &[&project]), outside.display().to_string());
    }
}
