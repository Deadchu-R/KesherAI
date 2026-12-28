//! The `build_executable` tool (build.ts): a Python program packaged by PyInstaller into one file under `dist/`, with
//! the same commands, answers, refusals and approval card. Programs run through [`CommandHost`]. Change both sides
//! together. A library only, like the write tools.
//!
//! Not here: reloading the PATH after an install ([`BuildTools::refresh_path`] is the implementer's).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use kesher_base::agent_rules::danger_reason;
use kesher_base::js::trim;
use kesher_base::json::{Value, Wire};
use kesher_core::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};
use kesher_core::agent::command_api::{CommandHost, CommandSpec, ShellResult};
use kesher_core::agent::execute::CallInfo;
use kesher_core::agent::safety::install_command;
use kesher_core::agent::shell_host::handles;
use kesher_core::agent_files::resolve_in_workspace;

const NAME: &str = "build_executable";
const TEN_MINUTES: u64 = 600_000;

/// The build tool of one chat.
pub struct BuildTools<'a> {
    /// The project folder.
    pub workspace: Option<PathBuf>,
    /// `process.platform`.
    pub platform: &'a str,
    /// Runs programs.
    pub commands: &'a mut dyn CommandHost,
    /// Reads the PATH again, so a program just installed is found.
    pub refresh_path: &'a mut dyn FnMut(),
}

/// The spec, as the TypeScript offers it.
pub fn build_spec() -> ToolSpec {
    let schema = r#"{"type":"object","properties":{"entry":{"type":"string","description":"The main .py file, relative to the project folder, e.g. calculator.py."},"name":{"type":"string","description":"Name of the program, e.g. Calculator. Defaults to the file name."},"windowed":{"type":"boolean","description":"true for a program with a window (tkinter, PyQt): no black console window. false for a command-line program. Default true."}},"required":["entry"]}"#;
    ToolSpec {
        name: NAME.to_string(),
        description: "Package a Python program in the project folder into a single file the user can run without installing Python (a .exe on Windows). Use it when the user asks for a program, app, tool or .exe they can run or install. Write and test the .py file first. The result is saved in dist/ and the user can download it from the Files panel.".to_string(),
        input_schema: Value::parse(schema).expect("a fixed schema"),
        defer_loading: None,
    }
}

/// An argument as `String(value)` gives it; `None` for a missing one or `null`.
fn given(call: &ToolCall, key: &str) -> Option<String> {
    match call.arguments.get(key) {
        None | Some(Value::Null) => None,
        Some(v) => Some(v.as_str().map_or_else(|| v.write(), str::to_string)),
    }
}

/// Node's `path.basename(path)`.
fn base_name<'a>(path: &'a str, platform: &str) -> &'a str {
    let separator = |c: char| c == '/' || (c == '\\' && platform == "win32");
    path.trim_end_matches(separator).rsplit(separator).next().unwrap_or_default()
}

/// Node's `path.extname(path)`.
fn ext_name<'a>(path: &'a str, platform: &str) -> &'a str {
    let base = base_name(path, platform);
    match base.rfind('.') {
        Some(at) if at > 0 && base != ".." => &base[at..],
        _ => "",
    }
}

/// Node's `path.basename(path, suffix)`.
fn base_without<'a>(path: &'a str, suffix: &str, platform: &str) -> &'a str {
    if path == suffix {
        return "";
    }
    let base = base_name(path, platform);
    base.strip_suffix(suffix).filter(|rest| !rest.is_empty()).unwrap_or(base)
}

fn safe_name(name: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in name.chars() {
        let kept = c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-');
        if kept {
            out.push(c);
        } else if !gap {
            out.push('-');
        }
        gap = !kept;
    }
    let out = out.trim_matches('-');
    if out.is_empty() { "app" } else { out }.to_string()
}

/// `pathArg`: a path as one argument of the build command, taken as written by the shell that will read it: `sh` or
/// `bash` (also for a project in WSL or over SSHFS), else `cmd.exe`. `Err` when quotes there do not keep it as written.
pub(crate) fn path_arg(path: &str, cwd: &str, platform: &str) -> Result<String, String> {
    if platform != "win32" || !handles(cwd) {
        return Ok(format!("'{}'", path.replace('\'', "'\\''")));
    }
    if path.contains(['%', '"', '\r', '\n']) {
        return Err(format!("The path {path} has a % or a quote mark, which the Windows command line cannot pass as written. Rename the file or folder and try again."));
    }
    Ok(format!("\"{path}\""))
}

/// The last lines of a long log, where the errors are, and how it ended.
fn last_lines(r: &ShellResult) -> String {
    let lines: Vec<&str> = trim(&r.output).split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    format!("{}\n{}", lines[lines.len().saturating_sub(40)..].join("\n"), r.status)
}

/// Where Python installed by winget or python.org lives, even before the PATH is updated; newest first.
fn windows_pythons() -> Vec<String> {
    let bases = [Path::new(&std::env::var("LOCALAPPDATA").unwrap_or_default()).join("Programs").join("Python"), PathBuf::from(std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".to_string()))];
    let mut found = Vec::new();
    for base in bases {
        let Ok(entries) = fs::read_dir(&base) else { continue };
        let mut dirs: Vec<String> = entries.filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|d| d.to_ascii_lowercase().strip_prefix("python3").is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()))).collect();
        dirs.sort();
        found.extend(dirs.iter().rev().map(|d| format!("\"{}\"", base.join(d).join("python.exe").display())));
    }
    found
}

impl BuildTools<'_> {
    fn shell(&mut self, command: &str, cwd: &str, timeout_ms: u64, stop: &AtomicBool) -> ShellResult {
        self.commands.run(&CommandSpec { command: command.to_string(), cwd: cwd.to_string(), timeout_ms, env: vec![] }, stop, &mut |_| {})
    }

    /// What the permission check needs to know of a call (the caller adds `taint`); `None` for another tool.
    pub fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        if call.name != NAME {
            return None;
        }
        let entry = given(call, "entry").unwrap_or_default();
        let command = format!("pyinstaller --onefile {entry}");
        let name = safe_name(&given(call, "name").unwrap_or_else(|| {
            let shown = given(call, "entry").unwrap_or_else(|| "app".to_string());
            base_without(&shown, ext_name(&entry, self.platform), self.platform).to_string()
        }));
        let exe = if self.platform == "win32" { ".exe" } else { "" };
        let preview = format!("Build {name}{exe} from {entry} with PyInstaller.\nIf Python is missing, it is installed first (winget on Windows); if PyInstaller is missing, it is installed for your user only.\nThe result goes to dist/ in the project folder.");
        let danger = danger_reason(&command, self.workspace.as_ref().and_then(|w| w.to_str())).map(str::to_string);
        Some(CallInfo { risk: "exec".to_string(), command: Some(command), danger, preview: Some(Ok(preview)), ..CallInfo::default() })
    }

    /// A working Python 3. The Windows Store "python" stub fails `--version`, so it is skipped.
    fn find_python(&mut self, cwd: &str, stop: &AtomicBool) -> Option<String> {
        let mut candidates: Vec<String> = if self.platform == "win32" { vec!["py -3".into(), "python".into(), "python3".into()] } else { vec!["python3".into(), "python".into()] };
        if self.platform == "win32" {
            candidates.extend(windows_pythons());
        }
        candidates.into_iter().find(|c| {
            let r = self.shell(&format!("{c} --version"), cwd, 15_000, stop);
            r.code.0 == Some(0.0) && r.output.contains("Python 3.")
        })
    }

    /// Finds Python, installing it first (winget / Homebrew / apt) when it is missing.
    fn ensure_python(&mut self, cwd: &str, stop: &AtomicBool) -> Result<String, String> {
        if let Some(py) = self.find_python(cwd, stop) {
            return Ok(py);
        }
        (self.refresh_path)();
        if let Some(py) = self.find_python(cwd, stop) {
            return Ok(py);
        }
        let Some(command) = install_command("python", self.platform) else {
            return Err("Python 3 is not installed and there is no package manager to install it. Install Python from https://www.python.org/downloads/ and try again.".to_string());
        };
        let r = self.shell(&command, cwd, 1_200_000, stop);
        (self.refresh_path)();
        self.find_python(cwd, stop).ok_or_else(|| format!("Python could not be installed automatically:\n{}", last_lines(&r)))
    }

    fn build(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        let workspace = self.workspace.clone().ok_or("This conversation has no folder to build in.")?;
        let cwd = workspace.display().to_string();
        let entry = given(call, "entry").unwrap_or_default();
        if !entry.to_lowercase().ends_with(".py") {
            return Err("build_executable packages Python programs (.py). For other languages, use run_command with that language's own build tool.".to_string());
        }
        let entry_path = resolve_in_workspace(&workspace, &entry)?;
        if !entry_path.exists() {
            return Err(format!("{entry} does not exist. Write it first with write_file."));
        }
        let name = safe_name(&given(call, "name").unwrap_or_else(|| base_without(&entry, ".py", self.platform).to_string()));
        let windowed = call.arguments.get("windowed") != Some(&Value::Bool(false));

        let script = path_arg(&entry_path.display().to_string(), &cwd, self.platform)?;

        let py = self.ensure_python(&cwd, stop)?;
        if self.shell(&format!("{py} -m PyInstaller --version"), &cwd, 30_000, stop).code.0 != Some(0.0) {
            let install = self.shell(&format!("{py} -m pip install --user --disable-pip-version-check pyinstaller"), &cwd, TEN_MINUTES, stop);
            if install.code.0 != Some(0.0) {
                return Err(format!("Installing PyInstaller failed:\n{}", last_lines(&install)));
            }
        }
        let windows = self.platform == "win32";
        let windowed = if windowed { " --windowed" } else { "" };
        let work = if windows { "build\\pyinstaller" } else { "build/pyinstaller" };
        let command = format!("{py} -m PyInstaller --noconfirm --clean --onefile{windowed} --name \"{name}\" --distpath \"dist\" --workpath \"{work}\" --specpath \"build\" {script}");
        let built = self.shell(&command, &cwd, TEN_MINUTES, stop);
        // As Node's `join` gives it.
        let file = match name.as_str() {
            _ if windows => format!("dist/{name}.exe"),
            "." => "dist".to_string(),
            ".." => ".".to_string(),
            _ => format!("dist/{name}"),
        };
        if built.code.0 != Some(0.0) || !workspace.join(&file).exists() {
            return Err(format!("The build failed:\n{}", last_lines(&built)));
        }
        let said = format!("Built {file}. The user sees it as a card with Download and Run buttons right under this step, so just tell them it is ready.");
        let answer = Value::Obj(vec![("output".into(), Value::text(said)), ("files".into(), Value::Arr(vec![Value::text(file)]))]);
        ToolOutput::from_value(&answer).ok_or_else(|| "The answer could not be built.".to_string())
    }
}

impl ToolRunner for BuildTools<'_> {
    fn specs(&self) -> Vec<ToolSpec> {
        vec![build_spec()]
    }

    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        if call.name != NAME {
            return Err(format!("There is no tool called \"{}\".", kesher_base::js::tail(&call.name, 100)));
        }
        self.build(call, stop)
    }
}
