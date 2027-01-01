//! The real hosts of the tools of a hosted chat's run (CP9-c): the network of `web_fetch` ([`SystemWeb`]) and the
//! runners over this crate's tools, for [`kesher_core::model_hosts::tools::HostedSource`] ([`chat_runners`]). Commands
//! run through [`ShellHost`]. **A library only**: nothing builds it, so no chat gets these tools from kesherd yet. The
//! caller keeps the approval gate ([`HostedTool::info`] says what it needs).
//!
//! Stricter than the app, and less: only `https` pages on public addresses, no Tor; no `download_file` (no undo record
//! is kept for it here); no tools without a folder; no folder but the chat's own; and no `web_fetch` for a chat whose
//! web settings are not known.

use std::io::Cursor;
use std::net::{IpAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use kesher_core::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};
use kesher_core::agent::command_api::CommandHost;
use kesher_core::agent::execute::CallInfo;
use kesher_core::agent::shell_host::{handles, ShellHost};
use kesher_core::agent_files::Roots;
use kesher_core::model_hosts::tools::{HostedTool, Runners};
use kesher_core::net::https::{Https, Limits};

use crate::registry;
use crate::system_tools::{system_specs, Response, SystemTools, Url, Web, WebPrefs};
use crate::tools_build::{build_spec, BuildTools};
use crate::tools_files_rest::FileTools;

/// The most of a page that is taken.
const MAX_PAGE: usize = 10 << 20;
const FILE_TOOLS: [&str; 3] = ["view_image", "send_file", "open_in_chat"];

/// [`Web`] over this computer's name lookup and verified TLS. A stop is seen before a call, and its time limit ends it.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemWeb;

impl Web for SystemWeb {
    fn resolve(&mut self, host: &str) -> Vec<String> {
        (host, 443).to_socket_addrs().map(|all| all.map(|a| a.ip().to_string()).collect()).unwrap_or_default()
    }

    fn get(&mut self, url: &Url, addresses: &[String], headers: &[(&str, &str)], timeout_ms: u64, stop: &AtomicBool) -> Result<Response, String> {
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped.".to_string());
        }
        if url.protocol != "https:" {
            return Err("only https pages are opened here".to_string());
        }
        let addresses: Vec<IpAddr> = addresses.iter().filter_map(|a| a.parse().ok()).collect();
        let limits = Limits { timeout: Duration::from_millis(timeout_ms), max: MAX_PAGE, redirects: 0 };
        let answer = Https::system()?.get_pinned(&url.href(), &addresses, headers, limits)?;
        let header = |name: &str| answer.header(name).map(str::to_string);
        Ok(Response {
            status: answer.status,
            status_text: String::new(),
            location: header("location"),
            content_type: header("content-type").unwrap_or_default(),
            body: Box::new(Cursor::new(answer.body)),
        })
    }
}

fn platform() -> &'static str {
    match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    }
}

fn unknown(name: &str) -> String {
    format!("There is no tool called \"{}\".", name.chars().take(100).collect::<String>())
}

/// `view_image`, `send_file` and `open_in_chat` of one run (the cards sent are counted in it).
struct Files(FileTools);

impl ToolRunner for Files {
    fn specs(&self) -> Vec<ToolSpec> {
        FILE_TOOLS.iter().filter_map(|n| registry::own(n)).map(|t| t.spec).collect()
    }
    fn run(&mut self, call: &ToolCall, _: &AtomicBool) -> Result<ToolOutput, String> {
        self.0.call(call)
    }
}

impl HostedTool for Files {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        let tool = registry::own(&call.name).filter(|_| FILE_TOOLS.contains(&call.name.as_str()))?;
        Some(CallInfo { risk: tool.risk, ..CallInfo::default() })
    }
}

/// The tools that reach beyond the folder, without `download_file`.
struct System {
    folder: PathBuf,
    /// `None`: the chat's web settings are not known, so no page is read.
    prefs: Option<WebPrefs>,
}

impl System {
    fn offers(&self, name: &str) -> bool {
        matches!(name, "check_tools" | "install_tool") || (name == "web_fetch" && self.prefs.is_some())
    }

    /// This crate's tools over the real hosts.
    fn with<T>(&self, run: impl FnOnce(&mut SystemTools<'_>) -> T) -> T {
        let (mut commands, mut web, mut changed) = (ShellHost::default(), SystemWeb, |_: PathBuf, _: Option<String>| {});
        let mut tools = SystemTools {
            roots: Roots { workspace: Some(self.folder.clone()), extra: Vec::new() },
            platform: platform(),
            cwd: self.folder.display().to_string(),
            commands: &mut commands,
            web: &mut web,
            prefs: self.prefs.clone().unwrap_or_default(),
            changed: &mut changed,
        };
        run(&mut tools)
    }
}

impl ToolRunner for System {
    fn specs(&self) -> Vec<ToolSpec> {
        system_specs().into_iter().filter(|s| self.offers(&s.name)).collect()
    }
    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        if !self.offers(&call.name) {
            return Err(unknown(&call.name));
        }
        self.with(|tools| tools.call(call, stop))
    }
}

impl HostedTool for System {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        self.offers(&call.name).then(|| self.with(|tools| tools.info(call))).flatten()
    }
}

/// `build_executable`.
struct Build {
    folder: PathBuf,
    commands: ShellHost,
}

impl Build {
    fn with<T>(&self, commands: &mut dyn CommandHost, run: impl FnOnce(&mut BuildTools<'_>) -> T) -> T {
        // The PATH is not read again here: a program installed in this run may not be found until a restart.
        let mut refresh = || {};
        let mut tools = BuildTools { workspace: Some(self.folder.clone()), platform: platform(), commands, refresh_path: &mut refresh };
        run(&mut tools)
    }
}

impl ToolRunner for Build {
    fn specs(&self) -> Vec<ToolSpec> {
        vec![build_spec()]
    }
    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        let mut commands = self.commands.clone();
        self.with(&mut commands, |tools| ToolRunner::run(tools, call, stop))
    }
}

impl HostedTool for Build {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        let mut commands = self.commands.clone();
        self.with(&mut commands, |tools| tools.info(call))
    }
}

/// The runners of one run in `folder`: none without a folder that is there; no commands where kesherd runs none.
fn runners(folder: Option<&str>, prefs: Option<WebPrefs>) -> Vec<Box<dyn HostedTool>> {
    let Some(folder) = folder.map(Path::new).filter(|f| f.is_absolute() && f.is_dir()) else { return Vec::new() };
    let files = Files(FileTools::new(Roots { workspace: Some(folder.to_path_buf()), extra: Vec::new() }));
    let mut all: Vec<Box<dyn HostedTool>> = vec![Box::new(files)];
    if handles(&folder.display().to_string()) {
        all.push(Box::new(System { folder: folder.to_path_buf(), prefs }));
        all.push(Box::new(Build { folder: folder.to_path_buf(), commands: ShellHost::default() }));
    }
    all
}

/// For [`kesher_core::model_hosts::tools::HostedSource`]. `web` gives a chat's web settings, `None` when web reading is
/// off or not known.
pub fn chat_runners(web: impl Fn(&str) -> Option<WebPrefs> + Send + Sync + 'static) -> Box<Runners> {
    Box::new(move |chat, folder| runners(folder, web(chat)))
}
