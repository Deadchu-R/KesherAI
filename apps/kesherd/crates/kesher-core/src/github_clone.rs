//! `github-clone.ts` (clone a repository of the signed-in account) and `git-credential.ts` (GitHub sign-in through git's
//! own credential system). The push helper's environment is [`crate::git_panel::github_token_env`]. A token is never
//! put in an address, on the command line or in a message. Nothing calls it yet (CX5.2).

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use grep_regex::RegexMatcher;
use kesher_base::js;

use crate::git_panel::github_token_env;
use crate::json::Value;

/// A repository name from the picker: `owner/name`, trimmed, without `.git`; `None` for anything else.
pub fn clean_repo_name(repo: &str) -> Option<String> {
    let trimmed = js::trim(repo);
    let at = trimmed.len().checked_sub(4).filter(|at| trimmed.is_char_boundary(*at) && trimmed[*at..].eq_ignore_ascii_case(".git"));
    let r = &trimmed[..at.unwrap_or(trimmed.len())];
    let (owner, name) = r.split_once('/')?;
    let owner_ok = (1..=39).contains(&owner.len()) && owner.as_bytes()[0].is_ascii_alphanumeric() && owner.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    let name_ok = (1..=100).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) && !name.starts_with('.');
    (owner_ok && name_ok).then(|| r.to_string())
}

/// Where new clones go when no folder is chosen.
pub fn default_clone_parent(home: &Path) -> PathBuf {
    home.join("Projects")
}

/// GitHub's `/user/repos` answer as picker entries (bad rows dropped).
pub fn to_repo_entries(list: &Value) -> Value {
    let Value::Arr(rows) = list else { return Value::Arr(Vec::new()) };
    let entry = |r: &Value| {
        let name = r.get("full_name").and_then(Value::as_str).filter(|n| clean_repo_name(n).is_some())?;
        let mut out = vec![("name".to_string(), Value::text(name)), ("private".to_string(), Value::Bool(r.get("private") == Some(&Value::Bool(true))))];
        if let Some(at) = r.get("pushed_at").and_then(Value::as_str) {
            out.push(("pushedAt".to_string(), Value::text(at)));
        }
        Some(Value::Obj(out))
    };
    Value::Arr(rows.iter().filter_map(entry).collect())
}

/// What one git call gets.
#[derive(Debug, Clone)]
pub struct GitCall<'a> {
    /// The arguments.
    pub args: &'a [&'a str],
    /// Text on standard input.
    pub input: &'a str,
    /// Variables added to the environment.
    pub env: &'a [(String, String)],
    /// How long it may run.
    pub limit: Duration,
}

/// Runs git: the exit code, and standard output when it is 0, else the start of standard error.
pub trait GitRun {
    /// One call.
    fn run(&self, call: GitCall<'_>) -> (i32, String);
}

/// The git on the path, with no shell.
pub struct SystemGit;

fn reader(pipe: Option<impl Read + Send + 'static>) -> Receiver<String> {
    let (send, receive) = channel();
    std::thread::spawn(move || {
        let mut all = Vec::new();
        if let Some(mut pipe) = pipe {
            drop(pipe.read_to_end(&mut all));
        }
        drop(send.send(String::from_utf8_lossy(&all).into_owned()));
    });
    receive
}

impl GitRun for SystemGit {
    fn run(&self, call: GitCall<'_>) -> (i32, String) {
        let mut command = Command::new("git");
        command.args(call.args).env_remove(crate::protocol::TOKEN_ENV).envs(call.env.iter().map(|(k, v)| (k, v)));
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // No console window.
        }
        let Ok(mut child) = command.spawn() else { return (-1, "git was not found.".to_string()) };
        if let Some(mut stdin) = child.stdin.take() {
            let input = call.input.to_string();
            std::thread::spawn(move || drop(stdin.write_all(input.as_bytes())));
        }
        let (out, err) = (reader(child.stdout.take()), reader(child.stderr.take()));
        let end = Instant::now() + call.limit;
        let code = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.code().unwrap_or(-1),
                Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(10)),
                _ => {
                    drop(child.kill());
                    drop(child.wait());
                    break -1;
                }
            }
        };
        // A helper git started may still hold a pipe: it is not waited for past a few seconds.
        let text = |r: Receiver<String>| r.recv_timeout(Duration::from_secs(5)).unwrap_or_default();
        if code == 0 {
            (code, text(out))
        } else {
            (code, js::head(js::trim(&text(err)), 300).to_string())
        }
    }
}

/// What a clone needs.
#[derive(Debug, Default)]
pub struct Clone<'a> {
    /// `owner/name`.
    pub repo: &'a str,
    /// The folder to clone into; empty for `Projects` in `home`.
    pub parent: &'a str,
    /// The device token; `None` with Git Credential Manager.
    pub token: Option<&'a str>,
    /// GitHub's web address; `None` for github.com.
    pub web: Option<&'a str>,
    /// The home folder.
    pub home: PathBuf,
    /// `GIT_CONFIG_COUNT` as the process has it, so entries already there are kept.
    pub config_count: &'a str,
}

/// Clones into `<parent>/<name>`; an existing folder that is not empty is refused. Returns the new folder.
pub fn clone_repo(opts: &Clone<'_>, git: &dyn GitRun) -> Result<PathBuf, String> {
    let repo = clean_repo_name(opts.repo).ok_or("That is not a GitHub repository name (owner/name).")?;
    let parent = js::trim(opts.parent);
    let parent = if parent.is_empty() { default_clone_parent(&opts.home) } else { PathBuf::from(parent) };
    if !parent.is_absolute() {
        return Err("Use the full path of the folder to clone into.".to_string());
    }
    let folder = parent.join(repo.split('/').next_back().unwrap_or_default());
    if let Ok(there) = fs::metadata(&folder) {
        if !there.is_dir() || fs::read_dir(&folder).map_err(|e| e.to_string())?.next().is_some() {
            return Err(format!("{} already exists. Choose another folder.", folder.display()));
        }
    }
    fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let url = format!("{}/{repo}.git", opts.web.unwrap_or("https://github.com"));
    let mut env = vec![("GIT_TERMINAL_PROMPT".to_string(), "0".to_string())];
    if let Some(token) = opts.token.filter(|t| !t.is_empty()) {
        let count = js::trim(opts.config_count).chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap_or(0);
        env.extend(github_token_env(token, count));
    }
    let target = folder.to_string_lossy();
    let args = ["-c", "core.askPass=", "clone", "--quiet", "--", &url, &target];
    let (code, out) = git.run(GitCall { args: &args, input: "", env: &env, limit: Duration::from_secs(15 * 60) });
    if code != 0 {
        let why = out.split('\n').rfind(|l| !l.is_empty()).map_or_else(|| format!("code {code}"), str::to_string);
        return Err(format!("git clone failed: {why}"));
    }
    Ok(folder)
}

/// A user name and password (a token, for GitHub). `Debug` hides the password.
#[derive(PartialEq, Eq)]
pub struct GitCredential {
    /// The user name.
    pub username: Option<String>,
    /// The password.
    pub password: String,
}

impl std::fmt::Debug for GitCredential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GitCredential").field("username", &self.username).field("password", &"(hidden)").finish()
    }
}

/// Reads `git credential fill` output; `None` when there is no password.
pub fn parse_credential(text: &str) -> Option<GitCredential> {
    let (mut username, mut password) = (None, None);
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        match line.split_once('=') {
            Some(("username", v)) => username = Some(v.to_string()),
            Some(("password", v)) => password = Some(v.to_string()),
            _ => {}
        }
    }
    Some(GitCredential { username: username.filter(|u| !u.is_empty()), password: password.filter(|p| !p.is_empty())? })
}

/// Whether a `credential.helper` list names Git Credential Manager.
pub fn is_gcm_helper(helpers: &str) -> bool {
    static GCM: OnceLock<RegexMatcher> = OnceLock::new();
    let gcm = GCM.get_or_init(|| js::pattern(r#"(^|{S}|[/\\"'\-])manager(-core)?(\.exe)?["']?({S}|$)|git-credential-manager"#, true));
    helpers.split('\n').any(|h| crate::agent_rules::found(gcm, js::trim(h)))
}

/// No terminal prompt and no askpass window.
const QUIET: [&str; 2] = ["-c", "core.askPass="];
const GITHUB_INPUT: &str = "protocol=https\nhost=github.com\n\n";

fn vars(all: &[(&str, &str)]) -> Vec<(String, String)> {
    all.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

/// Git Credential Manager for github.com.
pub struct GcmGitHub<'a>(pub &'a dyn GitRun);

impl GcmGitHub<'_> {
    /// Whether git uses GCM for github.com.
    pub fn available(&self) -> bool {
        let read = |key| {
            let (code, out) = self.0.run(GitCall { args: &["config", "--get-all", key], input: "", env: &[], limit: Duration::from_secs(10) });
            if code == 0 { out } else { String::new() }
        };
        let all = read("credential.helper");
        is_gcm_helper(&format!("{all}\n{}", read("credential.https://github.com.helper")))
    }

    /// The github.com credential. `interactive`: GCM may open its browser sign-in, else only a saved one.
    pub fn fill(&self, interactive: bool, limit: Option<Duration>) -> Option<GitCredential> {
        let env = vars(&[("GIT_TERMINAL_PROMPT", "0"), ("GCM_INTERACTIVE", if interactive { "auto" } else { "never" }), ("GIT_ASKPASS", ""), ("SSH_ASKPASS", "")]);
        let limit = limit.unwrap_or(Duration::from_secs(if interactive { 300 } else { 20 }));
        let (code, out) = self.0.run(GitCall { args: &[QUIET[0], QUIET[1], "credential", "fill"], input: GITHUB_INPUT, env: &env, limit });
        (code == 0).then(|| parse_credential(&out)).flatten()
    }

    /// Tells the helpers a credential worked or did not. A value with a line break is not sent (it would add lines).
    pub fn report(&self, c: &GitCredential, ok: bool) {
        let user = c.username.as_deref().unwrap_or_default();
        if user.contains(['\n', '\r', '\0']) || c.password.contains(['\n', '\r', '\0']) {
            return;
        }
        let user = c.username.as_ref().map_or_else(String::new, |u| format!("username={u}\n"));
        let input = format!("protocol=https\nhost=github.com\n{user}password={}\n\n", c.password);
        let env = vars(&[("GIT_TERMINAL_PROMPT", "0"), ("GCM_INTERACTIVE", "never")]);
        self.0.run(GitCall { args: &[QUIET[0], QUIET[1], "credential", if ok { "approve" } else { "reject" }], input: &input, env: &env, limit: Duration::from_secs(20) });
    }
}
