//! User-level operating-system integration: the `kesher://` protocol, a file association, the start-at-login option and
//! the global hotkey switch. Everything is written for the current user only (no administrator rights, no system
//! folders) and can be undone by the matching `unregister` call.
//!
//! The commands and file texts are built by plain functions (testable without touching the system); [`Shell`] applies
//! them. Windows uses `reg.exe` on `HKCU`; Linux uses `.desktop` files under the user's XDG folders. macOS needs an app
//! bundle, so it reports [`ShellError::Unsupported`].

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The URL scheme KesherAI opens.
pub const SCHEME: &str = "kesher";
/// The file extension (without the dot) KesherAI opens.
pub const FILE_EXT: &str = "kesher";
/// The name of the start-at-login entry and the desktop file.
pub const APP_ID: &str = "KesherAI";
/// The argument added to the start-at-login command, so the app knows it was not opened by a person.
pub const STARTUP_ARG: &str = "--startup";
/// The longest launch argument accepted.
pub const MAX_ARG: usize = 4096;

/// What went wrong.
#[derive(Debug)]
pub enum ShellError {
    /// This operating system has no user-level way to do it here.
    Unsupported,
    /// A file or folder could not be written.
    Io(io::Error),
    /// A system tool (`reg`, `xdg-mime`) failed: its name and status.
    Tool(String),
    /// The home or config folder could not be found.
    NoHome,
}

impl std::fmt::Display for ShellError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ShellError::Unsupported => write!(f, "not supported on this system"),
            ShellError::Io(e) => write!(f, "io error: {e}"),
            ShellError::Tool(t) => write!(f, "tool failed: {t}"),
            ShellError::NoHome => write!(f, "no home folder"),
        }
    }
}

impl std::error::Error for ShellError {}

impl From<io::Error> for ShellError {
    fn from(e: io::Error) -> Self {
        ShellError::Io(e)
    }
}

/// Which system the commands are built for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Platform {
    Windows,
    Linux,
    Other,
}

impl Platform {
    /// The system this program was built for.
    pub fn current() -> Platform {
        if cfg!(windows) {
            Platform::Windows
        } else if cfg!(target_os = "linux") {
            Platform::Linux
        } else {
            Platform::Other
        }
    }
}

/// What a launch argument asks the app to open.
#[derive(Debug, PartialEq, Eq)]
pub enum LaunchTarget {
    /// A `kesher://` address.
    Uri(String),
    /// A file path.
    File(PathBuf),
}

/// Picks the URI or file out of the command line (the arguments after the program name). Flags (`--...`) are skipped;
/// the first other argument counts. A URI must use the `kesher` scheme and hold no control characters; a file must
/// have the [`FILE_EXT`] extension. Anything else gives `None`.
pub fn parse_launch_arg(args: &[String]) -> Option<LaunchTarget> {
    let arg = args.iter().find(|a| !a.starts_with("--"))?;
    if arg.is_empty() || arg.len() > MAX_ARG || arg.chars().any(|c| c.is_control()) {
        return None;
    }
    let prefix = format!("{SCHEME}://");
    if arg.len() > prefix.len() && arg[..prefix.len()].eq_ignore_ascii_case(&prefix) {
        return Some(LaunchTarget::Uri(arg.clone()));
    }
    let path = Path::new(arg);
    let ok = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case(FILE_EXT));
    if ok {
        Some(LaunchTarget::File(path.to_path_buf()))
    } else {
        None
    }
}

fn exe_str(exe: &Path) -> String {
    exe.to_string_lossy().into_owned()
}

/// The `reg.exe` argument lists that register the protocol for the current user.
pub fn windows_register_protocol(exe: &Path) -> Vec<Vec<String>> {
    let key = format!(r"HKCU\Software\Classes\{SCHEME}");
    let cmd = format!("\"{}\" \"%1\"", exe_str(exe));
    let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    vec![
        a(&["add", &key, "/ve", "/d", "URL:KesherAI", "/f"]),
        a(&["add", &key, "/v", "URL Protocol", "/d", "", "/f"]),
        a(&["add", &format!(r"{key}\shell\open\command"), "/ve", "/d", &cmd, "/f"]),
    ]
}

/// The `reg.exe` argument lists that remove the protocol.
pub fn windows_unregister_protocol() -> Vec<Vec<String>> {
    vec![vec!["delete".into(), format!(r"HKCU\Software\Classes\{SCHEME}"), "/f".into()]]
}

/// The `reg.exe` argument lists that associate `.kesher` files with the app.
pub fn windows_register_file(exe: &Path) -> Vec<Vec<String>> {
    let prog = format!(r"HKCU\Software\Classes\{APP_ID}.File");
    let cmd = format!("\"{}\" \"%1\"", exe_str(exe));
    let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    vec![
        a(&["add", &format!(r"HKCU\Software\Classes\.{FILE_EXT}"), "/ve", "/d", &format!("{APP_ID}.File"), "/f"]),
        a(&["add", &prog, "/ve", "/d", "KesherAI file", "/f"]),
        a(&["add", &format!(r"{prog}\shell\open\command"), "/ve", "/d", &cmd, "/f"]),
    ]
}

/// The `reg.exe` argument lists that remove the file association.
pub fn windows_unregister_file() -> Vec<Vec<String>> {
    vec![
        vec!["delete".into(), format!(r"HKCU\Software\Classes\.{FILE_EXT}"), "/f".into()],
        vec!["delete".into(), format!(r"HKCU\Software\Classes\{APP_ID}.File"), "/f".into()],
    ]
}

const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

/// The `reg.exe` argument list that turns start-at-login on.
pub fn windows_startup_on(exe: &Path) -> Vec<String> {
    let cmd = format!("\"{}\" {STARTUP_ARG}", exe_str(exe));
    ["add", RUN_KEY, "/v", APP_ID, "/d", &cmd, "/f"].iter().map(|s| s.to_string()).collect()
}

/// The `reg.exe` argument list that turns start-at-login off.
pub fn windows_startup_off() -> Vec<String> {
    ["delete", RUN_KEY, "/v", APP_ID, "/f"].iter().map(|s| s.to_string()).collect()
}

/// A freedesktop `Exec` value: the path quoted, with `"`, `\`, `` ` `` and `$` escaped.
fn desktop_quote(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        if matches!(c, '"' | '\\' | '`' | '$') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out.replace('%', "%%")
}

/// The text of the user's `.desktop` file. `mime` lists the types it opens; `field` is the argument code
/// (`%u` for a URL, `%f` for a file, none for autostart).
pub fn desktop_entry(exe: &Path, mime: &[&str], extra_arg: Option<&str>) -> String {
    let mut exec = desktop_quote(&exe_str(exe));
    if let Some(arg) = extra_arg {
        exec.push(' ');
        exec.push_str(arg);
    }
    let mut s = format!("[Desktop Entry]\nType=Application\nName={APP_ID}\nExec={exec}\nTerminal=false\n");
    if !mime.is_empty() {
        s.push_str(&format!("MimeType={};\nNoDisplay=true\n", mime.join(";")));
    }
    s
}

/// The shared-mime-info file that makes `.kesher` a known type on Linux.
pub fn mime_xml() -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<mime-info xmlns=\"http://www.freedesktop.org/standards/shared-mime-info\">\n  <mime-type type=\"application/x-kesher\">\n    <comment>KesherAI file</comment>\n    <glob pattern=\"*.{FILE_EXT}\"/>\n  </mime-type>\n</mime-info>\n"
    )
}

/// The saved on/off state of the options that are not registered with the system (the hotkey) plus a record of
/// start-at-login. Stored as `key=on|off` lines.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Toggles {
    pub startup: bool,
    pub hotkey: bool,
}

impl Default for Toggles {
    fn default() -> Self {
        Toggles { startup: false, hotkey: true }
    }
}

impl Toggles {
    /// Reads the state text; unknown lines are ignored, missing keys keep the default.
    pub fn parse(text: &str) -> Toggles {
        let mut t = Toggles::default();
        for line in text.lines() {
            if let Some((k, v)) = line.split_once('=') {
                let on = v.trim() == "on";
                match k.trim() {
                    "startup" => t.startup = on,
                    "hotkey" => t.hotkey = on,
                    _ => {}
                }
            }
        }
        t
    }

    /// The state text.
    pub fn render(&self) -> String {
        let f = |b: bool| if b { "on" } else { "off" };
        format!("startup={}\nhotkey={}\n", f(self.startup), f(self.hotkey))
    }
}

/// Applies the registrations for one user.
pub struct Shell {
    platform: Platform,
    exe: PathBuf,
    /// Linux: the base of the XDG data folder (`~/.local/share`).
    data_dir: PathBuf,
    /// Linux: the XDG config folder (`~/.config`); also where the toggle file lives.
    config_dir: PathBuf,
    /// Run the system tools. Off in tests.
    run_tools: bool,
}

impl Shell {
    /// A shell for the current user, found from the environment (`APPDATA`, `XDG_*`, `HOME`).
    pub fn for_current_user(exe: PathBuf) -> Result<Shell, ShellError> {
        let platform = Platform::current();
        let env = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
        let (data_dir, config_dir) = match platform {
            Platform::Windows => {
                let base = env("APPDATA").ok_or(ShellError::NoHome)?;
                (base.clone(), base)
            }
            _ => {
                let home = env("HOME");
                let data = env("XDG_DATA_HOME").or_else(|| home.as_ref().map(|h| h.join(".local/share"))).ok_or(ShellError::NoHome)?;
                let conf = env("XDG_CONFIG_HOME").or_else(|| home.as_ref().map(|h| h.join(".config"))).ok_or(ShellError::NoHome)?;
                (data, conf)
            }
        };
        Ok(Shell { platform, exe, data_dir, config_dir, run_tools: true })
    }

    /// A shell with fixed folders that never runs system tools (for tests).
    pub fn with_dirs(platform: Platform, exe: PathBuf, data_dir: PathBuf, config_dir: PathBuf) -> Shell {
        Shell { platform, exe, data_dir, config_dir, run_tools: false }
    }

    fn reg(&self, args: &[String], ignore_missing: bool) -> Result<(), ShellError> {
        if !self.run_tools {
            return Ok(());
        }
        let status = Command::new("reg").args(args).output()?;
        if status.status.success() || ignore_missing {
            Ok(())
        } else {
            Err(ShellError::Tool(format!("reg {}", args.first().map(String::as_str).unwrap_or(""))))
        }
    }

    fn tool(&self, name: &str, args: &[&str]) {
        if self.run_tools {
            // Best effort: the desktop file works for most launchers even when the helper is missing.
            let _ = Command::new(name).args(args).output();
        }
    }

    fn apps_dir(&self) -> PathBuf {
        self.data_dir.join("applications")
    }

    fn desktop_file(&self) -> PathBuf {
        self.apps_dir().join("kesherai.desktop")
    }

    fn mime_file(&self) -> PathBuf {
        self.data_dir.join("mime/packages/kesherai.xml")
    }

    fn autostart_file(&self) -> PathBuf {
        self.config_dir.join("autostart/kesherai.desktop")
    }

    fn toggle_file(&self) -> PathBuf {
        self.config_dir.join("kesherai-shell.conf")
    }

    fn write(path: &Path, text: &str) -> Result<(), ShellError> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)?;
        }
        fs::write(path, text)?;
        Ok(())
    }

    fn remove(path: &Path) -> Result<(), ShellError> {
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    /// Registers `kesher://` for this user, so a link starts `exe <uri>`.
    pub fn register_protocol(&self) -> Result<(), ShellError> {
        match self.platform {
            Platform::Windows => {
                for a in windows_register_protocol(&self.exe) {
                    self.reg(&a, false)?;
                }
                Ok(())
            }
            Platform::Linux => {
                let mime = format!("x-scheme-handler/{SCHEME}");
                Self::write(&self.desktop_file(), &desktop_entry(&self.exe, &[&mime, "application/x-kesher"], Some("%u")))?;
                self.tool("xdg-mime", &["default", "kesherai.desktop", &mime]);
                self.tool("update-desktop-database", &[&self.apps_dir().to_string_lossy()]);
                Ok(())
            }
            Platform::Other => Err(ShellError::Unsupported),
        }
    }

    /// Removes what [`Shell::register_protocol`] wrote. Missing entries are not an error.
    pub fn unregister_protocol(&self) -> Result<(), ShellError> {
        match self.platform {
            Platform::Windows => {
                for a in windows_unregister_protocol() {
                    self.reg(&a, true)?;
                }
                Ok(())
            }
            Platform::Linux => Self::remove(&self.desktop_file()),
            Platform::Other => Err(ShellError::Unsupported),
        }
    }

    /// Associates `.kesher` files with the app.
    pub fn register_file_type(&self) -> Result<(), ShellError> {
        match self.platform {
            Platform::Windows => {
                for a in windows_register_file(&self.exe) {
                    self.reg(&a, false)?;
                }
                Ok(())
            }
            Platform::Linux => {
                Self::write(&self.mime_file(), &mime_xml())?;
                Self::write(&self.desktop_file(), &desktop_entry(&self.exe, &[&format!("x-scheme-handler/{SCHEME}"), "application/x-kesher"], Some("%u")))?;
                self.tool("update-mime-database", &[&self.data_dir.join("mime").to_string_lossy()]);
                self.tool("xdg-mime", &["default", "kesherai.desktop", "application/x-kesher"]);
                Ok(())
            }
            Platform::Other => Err(ShellError::Unsupported),
        }
    }

    /// Removes the file association.
    pub fn unregister_file_type(&self) -> Result<(), ShellError> {
        match self.platform {
            Platform::Windows => {
                for a in windows_unregister_file() {
                    self.reg(&a, true)?;
                }
                Ok(())
            }
            Platform::Linux => {
                Self::remove(&self.mime_file())?;
                self.tool("update-mime-database", &[&self.data_dir.join("mime").to_string_lossy()]);
                Ok(())
            }
            Platform::Other => Err(ShellError::Unsupported),
        }
    }

    /// Turns start-at-login on or off and records it.
    pub fn set_startup(&self, on: bool) -> Result<(), ShellError> {
        match self.platform {
            Platform::Windows => {
                if on {
                    self.reg(&windows_startup_on(&self.exe), false)?;
                } else {
                    self.reg(&windows_startup_off(), true)?;
                }
            }
            Platform::Linux => {
                if on {
                    Self::write(&self.autostart_file(), &desktop_entry(&self.exe, &[], Some(STARTUP_ARG)))?;
                } else {
                    Self::remove(&self.autostart_file())?;
                }
            }
            Platform::Other => return Err(ShellError::Unsupported),
        }
        let mut t = self.toggles();
        t.startup = on;
        self.save_toggles(&t)
    }

    /// Turns the global hotkey on or off. Only the saved switch changes; the app reads it at start.
    pub fn set_hotkey(&self, on: bool) -> Result<(), ShellError> {
        let mut t = self.toggles();
        t.hotkey = on;
        self.save_toggles(&t)
    }

    /// The saved switches (defaults when the file is missing).
    pub fn toggles(&self) -> Toggles {
        fs::read_to_string(self.toggle_file()).map(|s| Toggles::parse(&s)).unwrap_or_default()
    }

    fn save_toggles(&self, t: &Toggles) -> Result<(), ShellError> {
        Self::write(&self.toggle_file(), &t.render())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn launch_arg_uri_and_file() {
        assert_eq!(parse_launch_arg(&s(&["--startup", "kesher://open/x"])), Some(LaunchTarget::Uri("kesher://open/x".into())));
        assert_eq!(parse_launch_arg(&s(&["a.KESHER"])), Some(LaunchTarget::File("a.KESHER".into())));
        assert_eq!(parse_launch_arg(&s(&["http://x"])), None);
        assert_eq!(parse_launch_arg(&s(&["kesher://"])), None);
        assert_eq!(parse_launch_arg(&s(&["kesher://a\nb"])), None);
        assert_eq!(parse_launch_arg(&[]), None);
    }

    #[test]
    fn windows_commands_quote_the_exe() {
        let cmds = windows_register_protocol(Path::new(r"C:\Program Files\K\kesher.exe"));
        assert_eq!(cmds.len(), 3);
        assert_eq!(cmds[2][3], r#""C:\Program Files\K\kesher.exe" "%1""#);
        assert!(windows_startup_on(Path::new("k.exe"))[5].ends_with("--startup"));
    }

    #[test]
    fn toggles_round_trip() {
        let t = Toggles { startup: true, hotkey: false };
        assert_eq!(Toggles::parse(&t.render()), t);
        assert_eq!(Toggles::parse("junk"), Toggles::default());
    }

    #[test]
    fn linux_register_and_unregister_are_clean() {
        let root = std::env::temp_dir().join(format!("kesher-shell-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let sh = Shell::with_dirs(Platform::Linux, PathBuf::from("/opt/k er/kesher"), root.join("data"), root.join("conf"));
        sh.register_protocol().unwrap();
        let text = fs::read_to_string(sh.desktop_file()).unwrap();
        assert!(text.contains("Exec=\"/opt/k er/kesher\" %u"));
        assert!(text.contains("x-scheme-handler/kesher"));
        sh.register_file_type().unwrap();
        assert!(sh.mime_file().exists());
        sh.set_startup(true).unwrap();
        assert!(sh.autostart_file().exists());
        assert!(sh.toggles().startup);
        sh.set_hotkey(false).unwrap();
        assert!(!sh.toggles().hotkey && sh.toggles().startup);
        sh.set_startup(false).unwrap();
        sh.unregister_protocol().unwrap();
        sh.unregister_file_type().unwrap();
        // Twice is fine.
        sh.unregister_protocol().unwrap();
        assert!(!sh.autostart_file().exists() && !sh.desktop_file().exists() && !sh.mime_file().exists());
        let _ = fs::remove_dir_all(&root);
    }
}
