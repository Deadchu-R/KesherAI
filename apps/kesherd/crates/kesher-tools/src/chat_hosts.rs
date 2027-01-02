//! The real hosts of the tools of a hosted chat's run (CP9-c): the network of `web_fetch` ([`SystemWeb`]) and the
//! runners over this crate's tools, for [`kesher_core::model_hosts::tools::HostedSource`] ([`chat_runners`]): reading
//! and searching, `write_file` and `edit_file` with their run records, files shown in the chat, `ask_user`, and (where
//! kesherd runs commands) `run_command` and the system and build tools. Commands run through [`ShellHost`]. The caller
//! keeps the approval gate ([`HostedTool::info`] says what it needs, and a write's preview).
//!
//! Stricter than the app, and less: only `https` pages on public addresses, no Tor; no `download_file` (no undo record
//! is kept for it here); no background commands; no tools without a folder; no folder but the chat's own; no `web_fetch` for a chat whose web
//! settings are not known; no write tools for a chat the caller gives no [`RunRecords`] (the app's plugin hooks, a
//! task's write guard and a run's call gate are not run here, so such a chat must get none); a run stops changing files
//! once their earlier text is too big to keep a record of; and a search expression only the app can read is refused.

use std::io::Cursor;
use std::net::{IpAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kesher_core::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec, UndoStore};
use kesher_core::agent::command_api::{CommandHost, CommandSpec};
use kesher_core::agent::execute::CallInfo;
use kesher_core::agent::output_filter::{filter_terminal_output, OutputFilterLevel};
use kesher_core::agent::shell_host::{handles, ShellHost};
use kesher_core::agent::undo::Changes;
use kesher_core::agent_files::{display_path, Roots};
use kesher_core::hash::sha256;
use kesher_core::json::Value;
use kesher_core::model_hosts::records::RunRecords;
use kesher_core::model_hosts::tools::{HostedTool, Runners};
use kesher_core::net::https::{Https, Limits};

use crate::registry;
use crate::system_tools::{system_specs, Response, SystemTools, Url, Web, WebPrefs};
use crate::tools_build::{build_spec, BuildTools};
use crate::tools_files_rest::FileTools;
use crate::tools_read::ReadTools;
use crate::tools_search::{SearchTool, APP_PATTERN};
use crate::tools_write;

/// The most of a page that is taken.
const MAX_PAGE: usize = 10 << 20;
const FILE_TOOLS: [&str; 3] = ["view_image", "send_file", "open_in_chat"];
const WRITE_TOOLS: [&str; 2] = ["write_file", "edit_file"];
/// The earlier text a run's record keeps on disk (`MAX_BYTES` of undo-store.ts, counted here in bytes, never more
/// generous).
const MAX_EARLIER: usize = 20 * 1024 * 1024;
/// For an expression the app would search with itself: here there is no app to leave it to.
const NO_PATTERN: &str = "This regular expression cannot be searched here. Write a simpler one.";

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

/// What the registry says of one of `offered`.
fn registry_info(call: &ToolCall, offered: &[&str]) -> Option<CallInfo> {
    let tool = registry::own(&call.name).filter(|_| offered.contains(&call.name.as_str()))?;
    Some(CallInfo { risk: tool.risk, ..CallInfo::default() })
}

impl HostedTool for ReadTools {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        let offered = self.specs();
        registry_info(call, &offered.iter().map(|s| s.name.as_str()).collect::<Vec<_>>())
    }
}

/// `search`.
struct Search(SearchTool);

impl ToolRunner for Search {
    fn specs(&self) -> Vec<ToolSpec> {
        ToolRunner::specs(&self.0)
    }
    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        self.0.call(call, stop).map_err(|e| if e == APP_PATTERN { NO_PATTERN.to_string() } else { e })
    }
}

impl HostedTool for Search {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        registry_info(call, &["search"])
    }
}

/// A name Windows reads as another one (`AGENTS.md.` is `AGENTS.md`, `a::$DATA` is `a`), which the question about
/// KesherAI's own policy files would not see. Refused for a write, which the app does not do.
fn another_name(path: &str, windows: bool) -> bool {
    let after_drive = match path.as_bytes() {
        [drive, b':', ..] if drive.is_ascii_alphabetic() => &path[2..],
        _ => path,
    };
    windows && after_drive.split(['/', '\\']).any(|part| part != "." && part != ".." && (part.contains(':') || part.ends_with(['.', ' '])))
}

/// A new run id, as the app's: eight hex digits.
fn run_id(chat: &str) -> String {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let seed = format!("{chat} {} {nanos} {}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed));
    sha256(seed.as_bytes())[..8].to_string()
}

/// `write_file` and `edit_file` of one run, and what they changed.
struct Writes {
    roots: Roots,
    records: RunRecords,
    run: String,
    /// Each write with the file's text before it, oldest first.
    made: Vec<(PathBuf, Option<String>)>,
    /// The bytes of earlier text the record holds so far.
    earlier: usize,
}

impl ToolRunner for Writes {
    fn specs(&self) -> Vec<ToolSpec> {
        WRITE_TOOLS.iter().filter_map(|n| registry::own(n)).map(|t| t.spec).collect()
    }

    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        if !WRITE_TOOLS.contains(&call.name.as_str()) {
            return Err(unknown(&call.name));
        }
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped.".to_string());
        }
        if call.arguments.get("path").and_then(Value::as_str).is_some_and(|p| another_name(p, cfg!(windows))) {
            return Err("This file name cannot be used: Windows reads it as another name.".to_string());
        }
        self.records.prepare().map_err(|e| format!("Nothing was written: the record for Undo cannot be kept ({e})."))?;
        let Writes { roots, made, earlier, records, .. } = self;
        let written = tools_write::run_noting(roots, &call.name, &call.arguments, &mut |path, before| {
            if !made.iter().any(|(p, _)| p == path) {
                let size = *earlier + before.map_or(0, str::len);
                if size > MAX_EARLIER {
                    return Err("Nothing was written: this run changed too much to keep a record for Undo. Tell the user and continue in a new message.".to_string());
                }
                *earlier = size;
            }
            // Kept before the write, so that a write that fails half way is on the receipt.
            made.push((path.to_path_buf(), before.map(str::to_string)));
            records.note_write(path, before);
            Ok(())
        });
        // Saved now, also after a write that failed half way: a run that never ends keeps what Undo needs.
        self.record();
        Ok(written?.output)
    }
}

impl Writes {
    /// Writes the run's record of what differs from before it, and takes the record away when nothing does; the
    /// receipt's members, when something does.
    fn record(&mut self) -> Option<Vec<(String, Value)>> {
        let root = self.roots.workspace.clone()?;
        let show = |path: &str| display_path(&root, Path::new(path));
        let mut changes = Changes::new(&mut self.records, &show);
        changes.made = self.made.clone();
        let told = changes.receipt(0, &self.run).event;
        if told.is_none() && !self.made.is_empty() {
            let _ = self.records.remove(&self.run);
        }
        told.map(|(_, members)| members)
    }
}

impl HostedTool for Writes {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        let info = registry_info(call, &WRITE_TOOLS)?;
        // The card's diff; what would be refused is refused before the user is asked.
        Some(CallInfo { preview: Some(tools_write::preview(&self.roots, &call.name, &call.arguments)), ..info })
    }

    fn receipt(&mut self) -> Option<Vec<(String, Value)>> {
        let members = self.record();
        self.made.clear();
        members
    }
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
        registry_info(call, &FILE_TOOLS)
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
        let info = self.offers(&call.name).then(|| self.with(|tools| tools.info(call))).flatten()?;
        if call.name != "check_tools" {
            return Some(info);
        }
        // It runs programs on this computer, so it is asked about as a command is.
        let preview = Some(Ok("Check the versions of developer tools, by running each one's version command.".to_string()));
        Some(CallInfo { ask_first: Some("This runs programs on your computer.".to_string()), preview, ..info })
    }
}

/// `run_command`, in the foreground, in the chat's folder.
struct Command {
    folder: PathBuf,
}

/// The command line of a call.
fn command_of(call: &ToolCall) -> Option<&str> {
    call.arguments.get("command").and_then(Value::as_str).filter(|c| !c.trim().is_empty())
}

impl ToolRunner for Command {
    fn specs(&self) -> Vec<ToolSpec> {
        registry::own("run_command").map(|t| t.spec).into_iter().collect()
    }

    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        let command = command_of(call).ok_or("command is required")?.to_string();
        if call.arguments.get("background") == Some(&Value::Bool(true)) {
            return Err("Background commands are not available in this conversation; run it without background.".to_string());
        }
        let seconds = call.arguments.get("timeout_seconds").and_then(Value::as_f64).unwrap_or(120.0).clamp(1.0, 600.0);
        let spec = CommandSpec { command, cwd: self.folder.display().to_string(), timeout_ms: (seconds * 1000.0) as u64, env: Vec::new() };
        let done = ShellHost::default().run(&spec, stop, &mut |_| {});
        let asked = call.arguments.get("output_filter").and_then(Value::as_str);
        let level = asked.and_then(OutputFilterLevel::parse).unwrap_or(OutputFilterLevel::Light);
        let kept = filter_terminal_output(&done.output, level);
        let mut output = kept.text.trim().to_string();
        if output.is_empty() {
            output = "(no output)".to_string();
        }
        if kept.lines_out < kept.lines_in && level != OutputFilterLevel::Light {
            let name = asked.unwrap_or_default();
            output.push_str(&format!("\n[{name} filter: {} of {} lines kept; output_filter \"off\" shows all]", kept.lines_out, kept.lines_in));
        }
        let output = format!("{output}\n\n{}", done.status);
        Ok(ToolOutput { output, diff: None, asset_ids: None, video_ids: None, prompt_used: None, audio_ids: None, files: None, cards: None, images: None })
    }
}

impl HostedTool for Command {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        let info = registry_info(call, &["run_command"])?;
        let command = command_of(call).map(str::to_string);
        // The card shows the command itself; a call without one is refused before the user is asked.
        let preview = Some(command.clone().ok_or_else(|| "command is required".to_string()));
        Some(CallInfo { command, preview, ..info })
    }
}

/// `ask_user`, one question with suggested answers. The run shows the card and waits; nothing runs here.
struct Questions;

const ASK_USER: &str = "ask_user";
const ASK_USER_SPEC: &str = r#"{"type":"object","properties":{"question":{"type":"string","description":"One question, one or two sentences."},"options":{"type":"array","items":{"type":"string"},"description":"2-4 suggested answers. The user can still type their own."}},"required":["question"]}"#;

impl ToolRunner for Questions {
    fn specs(&self) -> Vec<ToolSpec> {
        let description = "Ask the user and wait for the answer. Use it when the request is ambiguous or a choice is really theirs. Never ask what you can find out yourself.";
        vec![ToolSpec { name: ASK_USER.to_string(), description: description.to_string(), input_schema: Value::parse(ASK_USER_SPEC).unwrap_or(Value::Null), defer_loading: None }]
    }
    fn run(&mut self, call: &ToolCall, _: &AtomicBool) -> Result<ToolOutput, String> {
        Err(unknown(&call.name))
    }
}

impl HostedTool for Questions {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        (call.name == ASK_USER).then(|| CallInfo { risk: "safe".to_string(), ..CallInfo::default() })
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

/// The runners of one run in `folder`: none without a folder that is there; no writing without records; no commands
/// where kesherd runs none.
fn runners(chat: &str, folder: Option<&str>, prefs: Option<WebPrefs>, records: Option<RunRecords>) -> Vec<Box<dyn HostedTool>> {
    let Some(folder) = folder.map(Path::new).filter(|f| f.is_absolute() && f.is_dir()) else { return Vec::new() };
    let roots = Roots { workspace: Some(folder.to_path_buf()), extra: Vec::new() };
    let mut all: Vec<Box<dyn HostedTool>> = vec![Box::new(ReadTools::new(roots.clone())), Box::new(Search(SearchTool::new(roots.clone())))];
    if let Some(records) = records {
        all.push(Box::new(Writes { roots: roots.clone(), records, run: run_id(chat), made: Vec::new(), earlier: 0 }));
    }
    all.push(Box::new(Files(FileTools::new(roots))));
    all.push(Box::new(Questions));
    if handles(&folder.display().to_string()) {
        all.push(Box::new(Command { folder: folder.to_path_buf() }));
        all.push(Box::new(System { folder: folder.to_path_buf(), prefs }));
        all.push(Box::new(Build { folder: folder.to_path_buf(), commands: ShellHost::default() }));
    }
    all
}

/// For [`kesher_core::model_hosts::tools::HostedSource`]. `web` gives a chat's web settings, `None` when web reading is
/// off or not known. `records` gives where a chat's changed files are recorded, `None` for a chat that may not write.
pub fn chat_runners(
    web: impl Fn(&str) -> Option<WebPrefs> + Send + Sync + 'static,
    records: impl Fn(&str) -> Option<RunRecords> + Send + Sync + 'static,
) -> Box<Runners> {
    Box::new(move |chat, folder| runners(chat, folder, web(chat), records(chat)))
}

#[cfg(test)]
mod tests {
    use super::another_name;

    #[test]
    fn a_name_windows_reads_as_another_is_seen() {
        for path in ["AGENTS.md.", "AGENTS.md ", ".claude./settings.json", "a.txt::$DATA", "C:\\x\\AGENTS.md...", "x/.kesher:y"] {
            assert!(another_name(path, true), "{path}");
            assert!(!another_name(path, false), "{path}");
        }
        for path in ["a.txt", "./a", "../a", "C:\\x\\a.txt", "C:/x/.env", "dir.d/file"] {
            assert!(!another_name(path, true), "{path}");
        }
    }
}
