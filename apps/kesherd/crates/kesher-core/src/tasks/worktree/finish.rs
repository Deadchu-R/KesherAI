//! After a run's program ended: KesherAI's own checks, the commit, the push of that one branch and the folder's return,
//! as `finish`, `installDeps`, `salvageCut` and `resumeRef` of packages/core/src/inbox-runner.ts and
//! inbox-repo-checks.ts: change them together. The task's status, the reviewer and the queue are the engine's.

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

use aws_lc_rs::digest;

use super::pool::Pool;
use super::{cut, is_sha, outcome, parse_list, real, under, valid_branch, valid_rev, verb, Folders, Git, GitOut, AUTHOR};
use crate::json::Value;
use crate::tasks::gate::{checks_for, command_refusal, CheckInput};
use crate::tasks::outcome::is_scratch_file;
use super::history::{run_history, RunHistory};
use crate::tasks::api::ScanFinding;
use crate::tasks::policy::{harmless_extra, MAX_LEFT_OUT, changes_version, check_paths, is_research_report, redact_report, scan_diff};
use crate::tasks::sensitivity::is_security_file;

/// The longest a check, a generator or an install may run.
const CHECK_LIMIT: Duration = Duration::from_secs(600);
/// Each task has a new work folder, so cargo compiles everything from nothing: 10 minutes did not fit a whole workspace.
const CARGO_LIMIT: Duration = Duration::from_secs(1800);

fn is_cargo(argv: &[String]) -> bool {
    argv.first().is_some_and(|a| a.eq_ignore_ascii_case("cargo") || a.eq_ignore_ascii_case("cargo.exe"))
}

/// Runs a check command (program first) in the work folder: the exit code and the output.
pub trait Programs {
    /// The command, never through a shell's reading of its arguments.
    fn run(&self, cwd: &Path, argv: &[String], limit: Duration) -> (i32, String);
}

/// The programs on this computer.
pub struct SystemPrograms;

impl Programs for SystemPrograms {
    fn run(&self, cwd: &Path, argv: &[String], limit: Duration) -> (i32, String) {
        if let Some(why) = command_refusal(argv, cfg!(windows)) {
            return (-1, why.to_string());
        }
        let mut command = program(argv);
        command.current_dir(cwd).env_clear().envs(check_env(std::env::vars_os()));
        command.env("GIT_TERMINAL_PROMPT", "0").envs(super::agent_identity());
        // Built as CI builds it: a new work folder never reuses debug information or incremental state.
        if is_cargo(argv) {
            command.envs([("CARGO_PROFILE_DEV_DEBUG", "0"), ("CARGO_PROFILE_TEST_DEBUG", "0"), ("CARGO_INCREMENTAL", "0")]);
        }
        // A check's own git runs no hooks either.
        command.env("GIT_CONFIG_COUNT", "1").env("GIT_CONFIG_KEY_0", "core.hooksPath").env("GIT_CONFIG_VALUE_0", if cfg!(windows) { "NUL" } else { "/dev/null" });
        let out = outcome(&mut command, limit);
        (out.code, out.text())
    }
}

/// What a check or an install is given of this process's environment: what programs need to be found and to run.
/// Everything else (kesherd's token, keys) stays here.
const CHECK_ENV: [&str; 43] = [
    "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR", "TMP", "TEMP",
    "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "PNPM_HOME", "COREPACK_HOME", "CARGO_HOME", "RUSTUP_HOME",
    "CARGO_TARGET_DIR", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE",
    // Windows.
    "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME",
    "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES",
    "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
];

/// The variables of `from` that a check is given.
fn check_env(from: impl Iterator<Item = (OsString, OsString)>) -> impl Iterator<Item = (OsString, OsString)> {
    from.filter(|(name, _)| name.to_str().is_some_and(|n| CHECK_ENV.iter().any(|k| n.eq_ignore_ascii_case(k))))
}

/// Files no run's work may commit, beside the task's own forbidden paths: what git, the package manager or an agent
/// program runs by itself the next time. Kept out of the task's list, whose bytes are the app's.
pub const NEVER_COMMITTED: [&str; 8] = [".husky/**", "**/.husky/**", ".githooks/**", "**/.githooks/**", ".pnpmfile.cjs", "**/.pnpmfile.cjs", ".claude/settings*.json", "**/.claude/settings*.json"];

/// The paths a commit is held to: the task's forbidden ones and [`NEVER_COMMITTED`].
fn barred_paths(forbidden: &[String]) -> Vec<String> {
    forbidden.iter().cloned().chain(NEVER_COMMITTED.iter().map(|p| (*p).to_string())).collect()
}

/// git as the end of a run may use it: nothing is read, staged, committed or renamed in the work folder unless it is still
/// KesherAI's own folder of this project, on the run's branch (the agent's program had the folder to itself).
pub struct OwnFolder<'a> {
    /// git.
    pub git: &'a dyn Git,
    /// The project.
    pub repo: &'a Path,
    /// The work folder.
    pub dir: &'a Path,
    /// The branch the run was given.
    pub branch: &'a str,
}

impl OwnFolder<'_> {
    /// Whether the folder is still that.
    ///
    /// # Errors
    /// What changed.
    pub fn check(&self) -> Result<(), String> {
        let linked = fs::symlink_metadata(self.dir).is_ok_and(|m| m.file_type().is_symlink());
        if linked || !Folders::new(self.git, None).is_own(self.dir, self.repo) {
            return Err("the work folder is no longer a worktree of the project".to_string());
        }
        let on = self.git.line(self.dir, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
        if on != self.branch && on != format!("{}-partial", self.branch) {
            return Err(format!("the work folder is no longer on the branch {}", self.branch));
        }
        Ok(())
    }

    /// [`OwnFolder::check_under`] the worktrees folders that stand in their own places: one that a link takes elsewhere
    /// does not count.
    ///
    /// # Errors
    /// What is wrong with the folder.
    pub fn check_handed(&self, folders: &Folders<'_>) -> Result<(), String> {
        self.check_under(&folders.trusted(self.repo))
    }

    /// [`OwnFolder::check`], and the folder lies under one of these worktrees folders: what may be handed to the app.
    ///
    /// # Errors
    /// What is wrong with it.
    pub fn check_under(&self, roots: &[PathBuf]) -> Result<(), String> {
        self.check()?;
        let folder = real(self.dir);
        let inside = roots.iter().any(|root| under(&folder, &real(root)));
        inside.then_some(()).ok_or_else(|| "the work folder is not under a worktrees folder".to_string())
    }
}

impl Git for OwnFolder<'_> {
    fn run(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut {
        if cwd == self.dir && verb(args).is_some_and(|v| ["add", "branch", "commit", "diff", "reset", "rm", "status"].contains(&v)) {
            if let Err(why) = self.check() {
                return GitOut { code: -1, stderr: why, ..GitOut::default() };
            }
        }
        self.git.run(cwd, args, limit)
    }
}

#[cfg(not(windows))]
fn program(argv: &[String]) -> Command {
    let mut command = Command::new(&argv[0]);
    command.args(&argv[1..]);
    command
}

/// On Windows a program other than git goes through `cmd.exe` (so `pnpm.cmd` is found); [`command_refusal`] has
/// already refused shell syntax.
#[cfg(windows)]
fn program(argv: &[String]) -> Command {
    use std::os::windows::process::CommandExt;
    let git = argv[0].eq_ignore_ascii_case("git") || argv[0].eq_ignore_ascii_case("git.exe");
    let mut command = Command::new(if git { argv[0].as_str() } else { "cmd.exe" });
    if git {
        command.args(&argv[1..]);
    } else {
        command.raw_arg(format!("/d /s /c \"{}\"", argv.join(" ")));
    }
    // No console window, below the normal priority.
    command.creation_flags(0x0800_0000 | 0x0000_4000);
    command
}

/// One of KesherAI's checks (`InboxCheck`).
#[derive(Debug, Clone, PartialEq)]
pub struct Check {
    /// Its name.
    pub name: String,
    /// The command, when one ran or was refused.
    pub command: Option<String>,
    /// Passed.
    pub ok: bool,
    /// What it said.
    pub note: String,
}

fn check(name: &str, command: Option<String>, ok: bool, note: String) -> Check {
    Check { name: name.to_string(), command, ok, note }
}

/// What the finished work is held to.
pub struct Rules<'a> {
    /// The task's kind.
    pub kind: &'a str,
    /// Its `check`.
    pub check: &'a str,
    /// Its allowed paths.
    pub allowed: &'a [String],
    /// Its forbidden paths.
    pub forbidden: &'a [String],
    /// Its file cap (`fileCap`).
    pub file_cap: usize,
    /// For a run on a service that may train, or one that started by itself: who it is, for the security check.
    pub third_party: Option<&'a str>,
    /// Settings > Task inbox > baseCheck.
    pub base_check: Option<&'a str>,
    /// Settings > Task inbox > commands.
    pub commands: &'a [String],
    /// The project's folder, for the detected checks.
    pub project: Option<&'a Path>,
    /// This computer's user name.
    pub username: Option<&'a str>,
    /// Its home folder.
    pub home: Option<&'a str>,
}

/// What the checks found.
#[derive(Debug, Default)]
pub struct Inspected {
    /// The checks, in the app's order.
    pub checks: Vec<Check>,
    /// Changed files: path, lines added, removed.
    pub files: Vec<(String, u64, u64)>,
    /// The diff against the base.
    pub diff: String,
    /// Nothing may be committed or pushed.
    pub blocked: bool,
    /// The end of the commands' output, for the result file.
    pub tail: String,
    /// Failures the next run must fix.
    pub fixes: Vec<String>,
}

fn lines(text: &str) -> impl Iterator<Item = &str> {
    text.lines().filter(|l| !l.is_empty())
}

fn first(list: &[String]) -> String {
    list.iter().take(5).cloned().collect::<Vec<_>>().join(", ")
}

fn last_chars(text: &str, max: usize) -> String {
    let count = text.chars().count();
    text.chars().skip(count.saturating_sub(max)).collect()
}

/// A failed command's output as one short line, the work folder written as "." (`failureLine`).
pub fn failure_line(out: &str, dir: &Path) -> String {
    let dir = dir.to_string_lossy();
    let text = out.replace(dir.as_ref(), ".").replace(&dir.replace('\\', "/"), ".");
    let kept: Vec<String> = text.lines().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|l| !l.is_empty()).take(8).collect();
    cut(&kept.join(" | "), 280)
}

/// The command that rebuilds the repository's committed generated files (`generateCommand`).
pub fn generate_command(dir: &Path) -> Option<Vec<String>> {
    if !dir.join("pnpm-lock.yaml").exists() {
        return None;
    }
    let manifest = Value::parse(&fs::read_to_string(dir.join("package.json")).ok()?)?;
    manifest.get("scripts")?.get("inbox:generate")?.as_str()?;
    Some(["pnpm", "-s", "run", "inbox:generate"].map(String::from).to_vec())
}

/// The command that lints only the changed files (`lintCommand`).
pub fn lint_command(dir: &Path, files: &[String]) -> Option<Vec<String>> {
    let configured = ["js", "mjs", "cjs", "ts", "mts", "cts"].iter().any(|e| dir.join(format!("eslint.config.{e}")).exists());
    if !dir.join("pnpm-lock.yaml").exists() || !configured {
        return None;
    }
    let lintable = |f: &&String| {
        [".js", ".jsx", ".ts", ".tsx", ".cjs", ".cjsx", ".cts", ".ctsx", ".mjs", ".mjsx", ".mts", ".mtsx"].iter().any(|e| f.ends_with(e))
            && f.chars().all(|c| c.is_ascii_alphanumeric() || "_@./-".contains(c))
            && !f.split('/').any(|p| p == ".claude")
            && dir.join(f).exists()
    };
    let lint: Vec<String> = files.iter().filter(lintable).take(200).map(|f| format!("./{f}")).collect();
    (!lint.is_empty()).then(|| ["pnpm", "-s", "exec", "eslint", "--no-warn-ignored"].map(String::from).into_iter().chain(lint).collect())
}

/// Whether a path is a plain file inside the folder, no link on the way.
fn plain_file(dir: &Path, relative: &str) -> Option<PathBuf> {
    let file = dir.join(relative);
    let inside = under(&fs::canonicalize(file.parent()?).ok()?.join(file.file_name()?), &fs::canonicalize(dir).ok()?);
    (inside && fs::symlink_metadata(&file).is_ok_and(|m| m.is_file())).then_some(file)
}

/// Stages everything and runs KesherAI's checks on the difference from `base` (the first half of `finish`). An error
/// means git could not say what changed: the folder must then be kept and nothing committed.
pub fn inspect(git: &dyn Git, programs: &dyn Programs, dir: &Path, base: &str, r: &Rules<'_>) -> Result<Inspected, String> {
    if !valid_rev(base) {
        return Err("Bad base.".to_string());
    }
    let mut done = Inspected::default();
    let forbidden = barred_paths(r.forbidden);
    let stage = || git.out(dir, &["add", "-A"]).map(drop);
    stage()?;
    // A research report is redacted, not blocked, for this computer's paths and user name.
    let mut redacted = Vec::new();
    for rel in lines(&git.out(dir, &["diff", "--cached", "--name-only", base])?).map(str::trim).filter(|p| is_research_report(p)) {
        let Some(file) = plain_file(dir, rel) else { continue };
        let Ok(text) = fs::read_to_string(&file) else { continue };
        let (clean, count) = redact_report(&text, r.username, r.home);
        if count > 0 {
            fs::write(&file, clean).map_err(|e| e.to_string())?;
            redacted.push(rel.to_string());
        }
    }
    if !redacted.is_empty() {
        stage()?;
        done.checks.push(check("report redaction", None, true, format!("personal paths and the user name replaced with ~ and <user> in {}", first(&redacted))));
    }
    // Scratch output the agent made outside the allowed paths is dropped, not a reason to lose the run.
    let outside = |f: &str| !check_paths(&[f.to_string()], r.allowed, &forbidden, usize::MAX).0.is_empty();
    let scratch: Vec<String> = lines(&git.out(dir, &["diff", "--cached", "--name-only", "--diff-filter=A", base])?).filter(|f| is_scratch_file(f) && outside(f)).map(str::to_string).collect();
    if !scratch.is_empty() {
        let mut args = vec!["rm", "--cached", "-q", "-f", "--"];
        args.extend(scratch.iter().map(String::as_str));
        git.out(dir, &args)?;
        for file in scratch.iter().filter_map(|f| plain_file(dir, f)) {
            let _ = fs::remove_file(file);
        }
        done.checks.push(check("scratch files", None, true, format!("left out of the commit: {}", first(&scratch))));
    }
    let changed = |git: &dyn Git| -> Result<Vec<(String, u64, u64)>, String> {
        Ok(lines(&git.out(dir, &["diff", "--cached", "--numstat", "--no-renames", base])?)
            .filter(|l| !l.trim().is_empty())
            .map(|l| {
                let mut parts = l.split('\t');
                let (a, d) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
                (parts.collect::<Vec<_>>().join("\t"), a.parse().unwrap_or(0), d.parse().unwrap_or(0))
            })
            .collect())
    };
    done.files = changed(git)?;
    done.diff = git.out(dir, &["diff", "--cached", base])?;
    let names: Vec<String> = done.files.iter().map(|f| f.0.clone()).collect();
    // Every commit a push would add is held to the same rules, also what a later commit took out again. The repo map
    // is generated and rebuilt by the project's own command, so a commit of it is not held to the paths.
    let made_map = (r.kind != "research" && r.kind != "design" && generate_command(dir).is_some()).then_some("docs/REPO_MAP.md");
    let history = run_history(git, dir, base, "HEAD", r.username, r.home)?;
    let (mut out, too_many) = check_paths(&names, r.allowed, &forbidden, r.file_cap);
    for f in outside_of(&history.files, made_map, r.allowed, &forbidden) {
        if !out.contains(&f) {
            out.push(f);
        }
    }
    let note = if !out.is_empty() {
        format!("outside the allowed paths: {}", first(&out))
    } else if too_many {
        format!("{} files, more than {}", names.len(), r.file_cap)
    } else {
        format!("{} files inside the allowed paths", names.len())
    };
    done.checks.push(check("paths", None, out.is_empty() && !too_many, note));
    let secrets = |diff: &str| -> Vec<String> { scan_diff(diff, r.username, r.home).iter().map(|f| format!("{} in {}", f.kind, f.file)).collect() };
    let mut found = secrets(&done.diff);
    for f in history.found.iter().map(said_of) {
        if !found.contains(&f) {
            found.push(f);
        }
    }
    done.checks.push(check("secrets and privacy", None, found.is_empty(), if found.is_empty() { "nothing found".to_string() } else { first(&found) }));
    let mut touched: Vec<String> = r.third_party.map_or_else(Vec::new, |_| names.iter().filter(|p| is_security_file(p)).cloned().collect());
    for f in history.files.iter().filter(|f| r.third_party.is_some() && is_security_file(f)) {
        if !touched.contains(f) {
            touched.push(f.clone());
        }
    }
    if let (Some(who), false) = (r.third_party, touched.is_empty()) {
        done.checks.push(check("security files", None, false, format!("{who} changed security files: {}", first(&touched))));
    }
    let version = changes_version(&done.diff) || history.version;
    if version {
        done.checks.push(check("version fields", None, false, "a package.json version changed (releases are the lead's)".to_string()));
    }
    done.blocked = !out.is_empty() || too_many || !found.is_empty() || version || !touched.is_empty();
    // A harmless file outside the allowed paths does not hold back the rest: it is left out of the commit and named, and
    // the task is partial. Every other check above still blocks, and it was scanned with the rest. One that a commit of
    // the run already holds is not left out: the push would carry it.
    let mut left: Vec<String> = Vec::new();
    if !out.is_empty() && out.len() <= MAX_LEFT_OUT && out.len() < names.len() && !too_many && found.is_empty() && !version && touched.is_empty() && !out.iter().any(|f| history.files.contains(f)) && out.iter().all(|f| harmless_extra(f, &forbidden)) {
        left = out.clone();
    }
    let unstage = || -> Result<(), String> {
        if left.is_empty() {
            return Ok(());
        }
        let mut args = vec!["reset", "-q", base, "--"];
        args.extend(left.iter().map(String::as_str));
        git.out(dir, &args).map(drop)
    };
    if !left.is_empty() {
        unstage()?;
        done.files = changed(git)?;
        done.diff = git.out(dir, &["diff", "--cached", base])?;
        done.blocked = false;
        if let Some(paths) = done.checks.iter_mut().find(|c| c.name == "paths") {
            *paths = check("paths", None, true, format!("{} files inside the allowed paths", done.files.len()));
        }
        done.checks.push(check("left out", None, false, format!("Not committed (outside the allowed paths), still on this PC: {}.", left.join(", "))));
    }
    let code = r.kind != "research" && r.kind != "design";
    let said = |code: i32, out: &str| if code == 0 { String::new() } else { Some(failure_line(out, dir)).filter(|l| !l.is_empty()).unwrap_or_else(|| format!("exit {code}")) };
    // The committed generated files are rebuilt first: KesherAI's change, so not held to the allowed paths or the cap.
    if let Some(generate) = generate_command(dir).filter(|_| !names.is_empty() && !done.blocked && code) {
        let (exit, output) = programs.run(dir, &generate, CHECK_LIMIT);
        stage()?;
        unstage()?;
        done.files = changed(git)?;
        let made: Vec<String> = done.files.iter().map(|f| f.0.clone()).filter(|f| !names.contains(f)).collect();
        let barred = check_paths(&made, &["**".to_string()], &forbidden, made.len()).0;
        let leaked = secrets(&git.out(dir, &["diff", "--cached", base])?);
        let command = Some(generate.join(" "));
        if !barred.is_empty() || !leaked.is_empty() {
            done.blocked = true;
            let note = if barred.is_empty() { first(&leaked) } else { format!("generated into forbidden paths: {}", first(&barred)) };
            done.checks.push(check("generated files", None, false, note));
        } else {
            let fail = said(exit, &output);
            if !fail.is_empty() {
                done.fixes.push(format!("generated files: {fail}"));
            }
            let note = if !fail.is_empty() { fail.clone() } else if made.is_empty() { "up to date".to_string() } else { format!("rebuilt: {}", first(&made)) };
            done.checks.push(check("generated files", command, fail.is_empty(), note));
        }
    }
    if done.files.is_empty() || done.blocked {
        return Ok(done);
    }
    // The checks below run the project's code: a commit made meanwhile is read as well (`late_commits`).
    let paths: Vec<String> = done.files.iter().map(|f| f.0.clone()).collect();
    if let Some(lint) = lint_command(dir, &paths).filter(|_| code) {
        let (exit, output) = programs.run(dir, &lint, CHECK_LIMIT);
        let fail = said(exit, &output);
        if !fail.is_empty() {
            done.fixes.push(format!("lint: {fail}"));
            done.tail.push_str(&format!("$ eslint (changed files)\n{}\n", last_chars(&output, 1500)));
        }
        done.checks.push(check("lint (changed files)", None, fail.is_empty(), if fail.is_empty() { "ok".to_string() } else { fail }));
    }
    let commands = checks_for(CheckInput { check: r.check, kind: r.kind, base: r.base_check, commands: r.commands, repo: r.project, files: &paths, windows: cfg!(windows) });
    for refused in commands.refused {
        done.checks.push(check("check", Some(refused), false, "not on the allowed command list, so KesherAI did not run it".to_string()));
    }
    for prose in commands.prose {
        done.checks.push(check("check (described)", Some(prose), true, "a description, not a command: left to the agent's report and the review".to_string()));
    }
    for argv in commands.run.iter().take(6) {
        let (exit, output) = programs.run(dir, argv, if is_cargo(argv) { CARGO_LIMIT } else { CHECK_LIMIT });
        let mut last: Vec<&str> = output.trim().lines().rev().take(3).collect();
        last.reverse();
        let last = cut(&last.join(" "), 200);
        done.tail.push_str(&format!("$ {}\n{}\n", argv.join(" "), last_chars(&output, 1500)));
        let note = if !last.is_empty() { last } else if exit == 0 { "ok".to_string() } else { format!("exit {exit}") };
        done.checks.push(check(&argv.iter().take(3).cloned().collect::<Vec<_>>().join(" "), Some(argv.join(" ")), exit == 0, note));
    }
    late_commits(git, dir, base, r, made_map, &history, &mut done)?;
    Ok(done)
}

fn said_of(f: &ScanFinding) -> String {
    format!("{} in {}", f.kind, f.file)
}

/// The paths of the run's commits that the task may not change.
fn outside_of(files: &[String], made_map: Option<&str>, allowed: &[String], forbidden: &[String]) -> Vec<String> {
    let past: Vec<String> = files.iter().filter(|f| Some(f.as_str()) != made_map).cloned().collect();
    check_paths(&past, allowed, forbidden, usize::MAX).0
}

/// The commits are read again after the project's commands ran: what they added is held to the same rules.
fn late_commits(git: &dyn Git, dir: &Path, base: &str, r: &Rules<'_>, made_map: Option<&str>, before: &RunHistory, done: &mut Inspected) -> Result<(), String> {
    let after = run_history(git, dir, base, "HEAD", r.username, r.home)?;
    if after.found.is_empty() && !after.version && after.files.iter().all(|f| before.files.contains(f)) {
        return Ok(());
    }
    let found: Vec<String> = after.found.iter().map(said_of).collect();
    let late = outside_of(&after.files, made_map, r.allowed, &barred_paths(r.forbidden));
    let security: Vec<String> = after.files.iter().filter(|f| r.third_party.is_some() && is_security_file(f)).cloned().collect();
    if !found.is_empty() {
        done.checks.push(check("secrets and privacy", None, false, first(&found)));
    }
    if !late.is_empty() {
        done.checks.push(check("paths", None, false, format!("outside the allowed paths: {}", first(&late))));
    }
    if let (Some(who), false) = (r.third_party, security.is_empty()) {
        done.checks.push(check("security files", None, false, format!("{who} changed security files: {}", first(&security))));
    }
    if after.version {
        done.checks.push(check("version fields", None, false, "a package.json version changed (releases are the lead's)".to_string()));
    }
    done.blocked |= !found.is_empty() || !late.is_empty() || !security.is_empty() || after.version;
    Ok(())
}

/// Whose work the commit message names.
pub struct Message<'a> {
    /// The task.
    pub id: &'a str,
    /// Its title.
    pub title: &'a str,
    /// Who sent it.
    pub from: &'a str,
    /// The executor.
    pub run_by: &'a str,
    /// The model used.
    pub model: Option<&'a str>,
    /// The task's status.
    pub status: &'a str,
}

/// The commit message of a run.
pub fn commit_message(m: &Message<'_>, checks: &[Check]) -> String {
    let by = match m.run_by {
        "opencode" => "OpenCode Go",
        "claude" => "Claude Code",
        "codex" => "Codex",
        "gemini-chat" => "a Gemini chat agent",
        _ => "Antigravity",
    };
    let model = m.model.filter(|x| !x.is_empty()).map(|x| format!(" ({x})")).unwrap_or_default();
    let results: Vec<String> = checks.iter().map(|c| format!("{} {}", c.name, if c.ok { "ok" } else { "failed" })).collect();
    let prefix = if m.status == "partial" { "partial: " } else { "" };
    let mut lines = vec![cut(&format!("{prefix}Inbox {}: {}", m.id, m.title), 120), String::new(), format!("From the task inbox ({}), run by {by}{model}; checked by KesherAI: {}.", m.from, results.join(", "))];
    if m.status != "done" {
        lines.push(format!("Status: {}.", m.status));
    }
    lines.push(String::new());
    lines.extend(["Desktop-he", "Phone-he"].map(|l| cut(&format!("{l}: משימה מתיבת המשימות: {}", m.title), 200)));
    lines.join("\n")
}

/// Whether KesherAI may push this ref (`pushAllowed`): the executors' branches and the inbox branch, nothing else.
pub fn push_allowed(branch: &str, inbox: &str) -> bool {
    if !valid_branch(branch) {
        return false;
    }
    if branch == inbox && !inbox.contains('/') && !["main", "master", "release"].contains(&inbox) {
        return true;
    }
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c);
    branch.split_once('/').is_some_and(|(lane, rest)| {
        ["agy", "ocgo", "gcli", "claude", "codex", "gem"].contains(&lane) && rest.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit()) && rest.chars().all(plain)
    })
}

/// Pushes one branch to `origin`, never by force (`pushRef`): the only push of task work.
pub fn push(git: &dyn Git, dir: &Path, branch: &str, inbox: &str) -> Result<(), String> {
    if !push_allowed(branch, inbox) {
        return Err(format!("KesherAI may push only agy/*, ocgo/*, gcli/*, claude/*, codex/* and gem/* branches and {inbox}; refused: {}", cut(branch, 80)));
    }
    let out = git.git(dir, &["push", "--no-verify", "origin", &format!("refs/heads/{branch}:refs/heads/{branch}")]);
    if out.ok() { Ok(()) } else { Err(format!("git push failed: {}", cut(&out.text(), 300))) }
}

/// Renames the work folder's branch to `<branch>-partial`; the branch in use afterwards.
pub fn keep_partial(git: &dyn Git, dir: &Path, branch: &str) -> String {
    let partial = format!("{branch}-partial");
    if valid_branch(&partial) && git.git(dir, &["branch", "-m", &partial]).ok() { partial } else { branch.to_string() }
}

/// What became of the commit and push.
#[derive(Debug, Default, PartialEq)]
pub struct Sealed {
    /// The new commit, when there is one.
    pub head_sha: Option<String>,
    /// The branch reached `origin`.
    pub pushed: bool,
    /// Why the push failed.
    pub error: Option<String>,
}

/// Whether every commit a push of `branch` would add passes the secrets scan and the path rules of `r`.
pub fn history_clean(git: &dyn Git, repo: &Path, branch: &str, base: &str, r: &Rules<'_>) -> bool {
    if !valid_branch(branch) || !valid_rev(base) {
        return false;
    }
    run_history(git, repo, base, &format!("refs/heads/{branch}"), r.username, r.home).is_ok_and(|h| {
        h.found.is_empty() && !h.version && outside_of(&h.files, None, r.allowed, &barred_paths(r.forbidden)).is_empty() && !(r.third_party.is_some() && h.files.iter().any(|f| is_security_file(f)))
    })
}

/// Commits what [`inspect`] staged and pushes the branch. Only for work that is not blocked and has changed files.
pub fn seal(git: &dyn Git, repo: &Path, dir: &Path, branch: &str, inbox: &str, message: &str) -> Sealed {
    let mut args = AUTHOR.to_vec();
    args.extend(["commit", "--quiet", "--no-verify", "-m", message]);
    if !git.git(dir, &args).ok() {
        return Sealed::default();
    }
    let head = git.line(dir, &["rev-parse", "HEAD"]);
    let head_sha = Some(cut(&head, 40)).filter(|h| is_sha(h));
    match push(git, repo, branch, inbox) {
        Ok(()) => Sealed { head_sha, pushed: true, error: None },
        Err(e) => Sealed { head_sha, pushed: false, error: Some(e) },
    }
}

/// Whether a run's folder may go (`safeToDrop` of inbox-folder-gone.ts): nothing uncommitted in it, and its commits
/// are on a remote or it added none to `base`. A folder that is already gone has nothing to keep.
pub fn safe_to_drop(git: &dyn Git, dir: &Path, base: &str) -> bool {
    if !dir.exists() {
        return true;
    }
    // Without its own `.git`, git would answer for a parent checkout.
    if !dir.join(".git").exists() || !valid_rev(base) {
        return false;
    }
    if git.out(dir, &["status", "--porcelain"]).map_or(true, |s| !s.trim().is_empty()) {
        return false;
    }
    git.out(dir, &["branch", "-r", "--contains", "HEAD"]).is_ok_and(|s| !s.trim().is_empty()) || git.git(dir, &["merge-base", "--is-ancestor", "HEAD", base]).ok()
}

/// What a finished run's folder holds, for [`give_folder_back`].
pub struct Holds<'a> {
    /// Nothing could be committed.
    pub blocked: bool,
    /// The branch was pushed.
    pub pushed: bool,
    /// Changed files.
    pub files: usize,
    /// What the run started from.
    pub base: &'a str,
}

/// The end of a run's folder: given back or removed when its work is pushed or there is none and git confirms there is
/// nothing to lose ([`safe_to_drop`]), else kept (without its packages and build output). True when it was given up.
pub fn give_folder_back(folders: &Folders<'_>, pool: &Pool, repo: &Path, dir: &Path, h: &Holds<'_>) -> bool {
    let fail = |p: &Path, e: &str| eprintln!("[worktrees] could not remove {}: {e}", p.display());
    if !h.blocked && (h.pushed || h.files == 0) && safe_to_drop(folders.git, dir, h.base) {
        if !pool.release(folders, dir) {
            if let Err(e) = folders.remove_worktree(repo, dir, true) {
                fail(dir, &e);
            }
            folders.tidy_root();
        }
        return true;
    }
    pool.keep(dir);
    folders.drop_rebuildable(repo, dir, &fail);
    false
}

/// Packages of a fresh work folder, installed only when the lockfile differs from what is installed (`installDeps`).
/// One install at a time.
pub fn install_deps(programs: &dyn Programs, dir: &Path) {
    static TURN: Mutex<()> = Mutex::new(());
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(lock) = fs::read(dir.join("pnpm-lock.yaml")) else { return };
    let hash: String = digest::digest(&digest::SHA256, &lock).as_ref().iter().map(|b| format!("{b:02x}")).collect();
    let modules = dir.join("node_modules");
    let stamp = modules.join(".kesher-lock");
    if fs::read_to_string(&stamp).is_ok_and(|s| s == hash) {
        return;
    }
    let argv = ["pnpm", "install", "--frozen-lockfile", "--prefer-offline", "--ignore-scripts", "--ignore-pnpmfile"].map(String::from);
    let linked = |p: &Path| fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink());
    if programs.run(dir, &argv, CHECK_LIMIT).0 == 0 && !linked(&modules) && !linked(&stamp) {
        let _ = fs::write(stamp, hash);
    }
}

/// A run a close of KesherAI cut off: its changes are committed (local only) and the branch becomes `-partial`, for
/// the next run (`salvageCut`). The branch, its commit and how many commits it has over the base. Held to the paths and
/// the secret scan of `r` as a finished run is: a file that fails stays in the folder, uncommitted, and a branch whose
/// own commits hold one is not taken up again.
pub fn salvage_cut(folders: &Folders<'_>, repo: &Path, id: &str, branch: &str, task_base: &str, r: &Rules<'_>) -> Option<(String, String, u64)> {
    let git = folders.git;
    if !valid_branch(branch) || branch.ends_with("-partial") || !valid_rev(task_base) {
        return None;
    }
    let list = parse_list(&git.out(repo, &["worktree", "list", "--porcelain"]).unwrap_or_default());
    let roots = folders.trusted(repo);
    // Only a folder of KesherAI's own: the user's checkout of the branch is never committed for them.
    let ours = |p: &Path| p.join(".git").exists() && roots.iter().any(|root| under(&real(p), &real(root)));
    if let Some(w) = list.iter().find(|w| w.branch.as_deref() == Some(branch) && ours(&w.path)) {
        let own = OwnFolder { git, repo, dir: &w.path, branch };
        if own.git(&w.path, &["status", "--porcelain"]).ok() {
            commit_cut(&own, &w.path, id, r);
        }
    }
    let base = folders.task_base_ref(repo, task_base);
    if git.line(repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}^{{commit}}")]).is_empty() {
        return None;
    }
    let range = format!("{base}...refs/heads/{branch}");
    let held = git.out(repo, &["-c", "core.quotepath=false", "diff", "--no-renames", &range]).ok()?;
    let names = git.out(repo, &["diff", "--no-renames", "--name-only", "-z", &range]).ok()?;
    if !unfit(&names, &held, r).is_empty() || !history_clean(git, repo, branch, &base, r) {
        return None;
    }
    let ahead: u64 = git.line(repo, &["rev-list", "--count", &format!("{base}..refs/heads/{branch}")]).parse().unwrap_or(0);
    let partial = format!("{branch}-partial");
    if ahead == 0 || !valid_branch(&partial) || !git.git(repo, &["branch", "-m", branch, &partial]).ok() {
        return None;
    }
    let head = git.line(repo, &["rev-parse", &format!("refs/heads/{partial}")]);
    Some((partial, cut(&head, 40), ahead))
}

/// The changed files (`names`, NUL separated) that may not be committed: outside the paths, or with a finding in `diff`.
fn unfit(names: &str, diff: &str, r: &Rules<'_>) -> Vec<String> {
    let names: Vec<String> = names.split('\0').filter(|n| !n.is_empty()).map(str::to_string).collect();
    let mut bad = check_paths(&names, r.allowed, &barred_paths(r.forbidden), usize::MAX).0;
    bad.extend(scan_diff(diff, r.username, r.home).into_iter().map(|f| f.file).filter(|f| !bad.contains(f)).collect::<Vec<_>>());
    bad
}

/// The commit of a cut-off run's folder: everything that may be committed. Nothing when that cannot be told.
fn commit_cut(git: &dyn Git, dir: &Path, id: &str, r: &Rules<'_>) {
    let staged = || -> Option<Vec<String>> {
        let names = git.out(dir, &["diff", "--cached", "--no-renames", "--name-only", "-z"]).ok()?;
        let diff = git.out(dir, &["-c", "core.quotepath=false", "diff", "--cached", "--no-renames"]).ok()?;
        Some(unfit(&names, &diff, r))
    };
    if !git.git(dir, &["add", "-A"]).ok() {
        return;
    }
    let Some(bad) = staged() else { return };
    if !bad.is_empty() {
        let literal: Vec<String> = bad.iter().map(|f| format!(":(literal){f}")).collect();
        let mut args = vec!["reset", "-q", "HEAD", "--"];
        args.extend(literal.iter().map(String::as_str));
        git.git(dir, &args);
    }
    if staged().is_none_or(|left| !left.is_empty()) {
        return;
    }
    let message = format!("wip: Inbox {id} cut off by a KesherAI restart");
    let mut args = AUTHOR.to_vec();
    args.extend(["commit", "--quiet", "--no-verify", "-m", &message]);
    git.git(dir, &args);
}

/// Where a new attempt starts (`resumeRef`): the partial branch the last one left, else `None` (the task's own base).
/// `pushed_partial`: the last run was partial and pushed, but its branch could not get the `-partial` name.
pub fn resume_ref(git: &dyn Git, repo: &Path, branch: &str, head_sha: &str, pushed_partial: bool) -> Option<String> {
    if !(branch.ends_with("-partial") || pushed_partial) || head_sha.is_empty() || !valid_branch(branch) {
        return None;
    }
    [format!("refs/heads/{branch}"), format!("refs/remotes/origin/{branch}")].into_iter().find(|r| git.git(repo, &["rev-parse", "--verify", "--quiet", &format!("{r}^{{commit}}")]).ok())
}
