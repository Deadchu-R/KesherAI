//! This PC's agent programs for a seated engine: where Claude Code, Codex and Antigravity are, whether they are signed
//! in, and the environment a run starts from (as `build-inbox.ts` gives the app's runner).

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use super::{ClaudeTool, CodexTool};
use crate::protocol::TOKEN_ENV;
use crate::tasks::acp::{Agent, Handlers, Limits, Program};
use crate::tasks::agy_run::Chat;
use crate::tasks::claude_run::{ask_limit, check_claude, claude_env, find_claude, path_dirs, run_once, Cli};
use crate::tasks::codex_run::{check_codex, codex_env, find_codex};
use crate::tasks::schedule::Check;

/// How long a found program and its sign-in are taken as they were.
const FRESH: Duration = Duration::from_secs(600);

type Kept<T> = Mutex<Option<(Instant, Option<T>)>>;

/// The programs, found when first asked for.
pub(super) struct Installed {
    data: PathBuf,
    env: Vec<(String, String)>,
    claude: Kept<ClaudeTool>,
    codex: Kept<CodexTool>,
}

fn kept<T: Clone>(slot: &Kept<T>, find: impl FnOnce() -> Option<T>) -> Option<T> {
    let mut slot = slot.lock().unwrap_or_else(PoisonError::into_inner);
    match slot.as_ref() {
        Some((at, tool)) if at.elapsed() < FRESH => tool.clone(),
        _ => {
            let tool = find();
            *slot = Some((Instant::now(), tool.clone()));
            tool
        }
    }
}

fn is_file(path: &str) -> bool {
    Path::new(path).is_file()
}

impl Installed {
    /// The programs of this process's environment; KesherAI's own files go under `data`.
    pub(super) fn new(data: &Path) -> Self {
        // A variable that is not text is left out, and so is kesherd's own token.
        let env = std::env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).filter(|(k, _)| !k.eq_ignore_ascii_case(TOKEN_ENV)).collect();
        Installed { data: data.to_path_buf(), env, claude: Mutex::default(), codex: Mutex::default() }
    }

    fn var(&self, name: &str) -> String {
        self.env.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.clone()).unwrap_or_default()
    }

    fn home(&self) -> String {
        self.var(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
    }

    /// The first file of this name on the PATH.
    fn on_path(&self, name: &str) -> Option<String> {
        let file = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
        path_dirs(&self.env, cfg!(windows)).iter().map(|d| Path::new(d).join(&file)).find(|p| p.is_file()).and_then(|p| p.to_str().map(str::to_string))
    }

    pub(super) fn forget(&self) {
        *self.claude.lock().unwrap_or_else(PoisonError::into_inner) = None;
        *self.codex.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }

    fn node(&self) -> String {
        self.on_path("node").unwrap_or_else(|| "node".to_string())
    }

    pub(super) fn claude(&self) -> Option<ClaudeTool> {
        kept(&self.claude, || {
            let node = self.node();
            let cli: Cli = find_claude(cfg!(windows), &self.env, &self.home(), &node, &is_file)?;
            let env = claude_env(&self.env, false);
            let found = check_claude(&|args| run_once(&cli, args, &env, ask_limit()));
            let check = Check { installed: found.installed, logged_in: found.logged_in, account: found.account.unwrap_or_default().to_string() };
            Some(ClaudeTool { cli, check, env, dir: self.data.join("claude-code"), node })
        })
    }

    pub(super) fn codex(&self) -> Option<CodexTool> {
        kept(&self.codex, || {
            let arm = cfg!(target_arch = "aarch64");
            let cli = find_codex(cfg!(windows), arm, &self.env, &self.home(), &self.node(), &is_file)?;
            let env = codex_env(&self.env, false);
            let found = check_codex(&|args| run_once(&cli, args, &env, ask_limit()));
            let check = Check { installed: found.installed, logged_in: found.logged_in, account: found.account.unwrap_or_default().to_string() };
            // The host puts the app's time zone in.
            Some(CodexTool { program: cli.program, pre: cli.pre, check, env, zone: 0.0 })
        })
    }

    pub(super) fn has_agy(&self) -> bool {
        self.on_path("agy").is_some()
    }

    pub(super) fn agy(&self, cwd: &str, handlers: &mut dyn Handlers) -> Result<Box<dyn Chat>, String> {
        let command = self.on_path("agy").ok_or("Antigravity CLI (agy) was not found on this PC.")?;
        let args = ["acp", "--add-dir", cwd].map(String::from);
        let agent = Agent::start(&Program { command: &command, args: &args, cwd, env: &[] }, Limits::default(), handlers)?;
        Ok(Box::new(agent))
    }
}
