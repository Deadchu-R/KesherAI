//! The host of the autonomy loop ([`crate::autonomy_2`], UA-06 and UA-07): the engine's tasks, git on the inbox's
//! project, GitHub with the token the app handed over, the cheap model (the app's helpers) and notes. The rules of
//! opening, merging and releasing are the library's; nothing here relaxes them.
//!
//! Not in [`crate::tasks::app_link::CALLS`] yet: `selfWork.current` (until then no self-work run gets a pull request) and
//! `releaseHold` (until then every self-release is held). A diff is never offered to a model that may train on it. With
//! no token the loop is "not connected" and does nothing.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};

use super::shared::{for_claude, me, method, notify, one_language, project, run_git, settings, tasks, word};
use super::{now_ms, object, AppPort, CopyZone};
use crate::autonomy::CODE_PREFIX;
use crate::autonomy_2::{AutonomyLoop, Deps, Refused};
use crate::github_http::{GitHubHttp, Requests};
use crate::github_pr::{checks_state, members, GitHubApi, Run};
use crate::json::Value;
use crate::net::https::{Https, Limits};
use crate::net::loopback::HttpResponse;
use crate::tasks::engine_api::Engine;
use crate::tasks::schedule::in_window;
use crate::tasks::task_file::Defaults;
use crate::tasks::worktree::Git;

const GIT: Duration = Duration::from_secs(10 * 60);
/// The longest a model's answer is waited for.
const MODEL: Duration = Duration::from_secs(90);

/// The computer's HTTPS client.
struct System(&'static Https);

impl Requests for System {
    fn get(&self, url: &str, headers: &[(&str, &str)], limits: Limits) -> Result<HttpResponse, String> {
        self.0.get(url, headers, limits)
    }

    fn write(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits) -> Result<HttpResponse, String> {
        self.0.send(method, url, headers, body, limits)
    }
}

/// Whether the loop may pass now, as build-inbox.ts gates it: the inbox on, not paused, inside the autonomous hours.
pub fn may_pass(app: &dyn AppPort) -> bool {
    let s = settings(app);
    let zone = CopyZone::of(app.copy().as_ref()).0 as i32;
    s.get("enabled") == Some(&Value::Bool(true)) && s.get("paused") != Some(&Value::Bool(true)) && in_window(s.get("autonomousHours"), now_ms(), zone)
}

pub struct AutonomyHost {
    engine: Arc<dyn Engine>,
    app: Arc<dyn AppPort>,
    git: Arc<dyn Git + Send + Sync>,
    client: Box<dyn Requests + Send>,
    /// Where release copies are made, and those this host made: it removes no other folder.
    temp: PathBuf,
    made: HashSet<PathBuf>,
}

fn run_json(r: &Run) -> Value {
    members(vec![
        ("id", Value::number(r.id as f64)),
        ("name", Value::text(&r.name)),
        ("status", Value::text(&r.status)),
        ("conclusion", r.conclusion.as_ref().map_or(Value::Null, Value::text)),
        ("url", Value::text(&r.url)),
    ])
}

/// A pull request's or a run's number: a whole positive one.
fn whole(number: f64) -> Result<u64, String> {
    if number.fract() == 0.0 && (1.0..1e15).contains(&number) { Ok(number as u64) } else { Err("not a number of GitHub".to_string()) }
}

impl AutonomyHost {
    fn github<T>(&self, call: impl FnOnce(&GitHubApi<'_>) -> Result<T, String>) -> Result<T, String> {
        let token = self.app.github_token();
        let token = token.as_ref().map(|t| t.reveal());
        let transport = GitHubHttp { client: self.client.as_ref() };
        call(&GitHubApi { transport: &transport, token, connected: token.is_some() })
    }

    fn lang(&self) -> Option<String> {
        super::shared::copied(self.app.as_ref(), "lang")
    }
}

impl Deps for AutonomyHost {
    fn settings(&self) -> Value {
        settings(self.app.as_ref()).get("autonomy").cloned().unwrap_or(Value::Null)
    }

    fn connected(&self) -> bool {
        self.app.github_token().is_some()
    }

    fn tasks(&mut self) -> Result<Vec<Value>, String> {
        tasks(self.engine.as_ref())
    }

    fn repo_folder(&self) -> Option<PathBuf> {
        project(&settings(self.app.as_ref()))
    }

    /// The engine's `ciFix`; while the engine does not do it, the refusal is the answer.
    fn ci_fix(&mut self, task_id: &str, note: &str) -> Result<(), String> {
        method(self.engine.as_ref(), "ciFix", vec![Value::text(task_id), Value::text(note)]).map(drop).map_err(|e| e.error)
    }

    fn paths(&self) -> (Vec<String>, Vec<String>) {
        let mut s = settings(self.app.as_ref());
        // The app's loop takes the saved lists or its defaults, never folders found in the project.
        if let Value::Obj(members) = &mut s {
            members.retain(|(k, _)| k != "detectPaths");
            members.push(("detectPaths".to_string(), Value::Bool(false)));
        }
        let d = Defaults::from_settings(&s);
        (d.allowed, d.forbidden)
    }

    fn self_work(&self) -> Option<Value> {
        self.app.ask("selfWork.current", object(Vec::new())).ok().filter(|v| matches!(v, Value::Obj(_)))
    }

    /// Only the app's `null` or empty text lets a release go on.
    fn release_hold(&self) -> Option<String> {
        match self.app.ask("releaseHold", object(Vec::new())) {
            Ok(Value::Null) => None,
            Ok(Value::Str(why)) => Some(why),
            _ => Some("The app could not be asked whether an update was rolled back.".to_string()),
        }
    }

    fn pr_for(&mut self, slug: &str, branch: &str) -> Result<Option<Value>, String> {
        self.github(|gh| Ok(gh.pr_for(slug, branch)?.map(|p| p.json())))
    }

    fn create_pr(&mut self, slug: &str, head: &str, base: &str, title: &str, body: &str) -> Result<Value, String> {
        self.github(|gh| Ok(gh.create_pr(slug, head, base, title, body, false)?.json()))
    }

    fn pr(&mut self, slug: &str, number: f64) -> Result<Value, String> {
        let number = whole(number)?;
        self.github(|gh| Ok(gh.pr(slug, number)?.json()))
    }

    fn checks(&mut self, slug: &str, sha: &str) -> Result<Value, String> {
        self.github(|gh| {
            let runs = gh.checks(slug, sha)?;
            Ok(members(vec![("state", Value::text(checks_state(&runs))), ("runs", Value::Arr(runs.iter().map(run_json).collect()))]))
        })
    }

    fn failed_logs(&mut self, slug: &str, run: f64, max: usize) -> Result<String, String> {
        let run = whole(run)?;
        self.github(|gh| gh.failed_logs_capped(slug, run, max))
    }

    fn recent_runs(&mut self, slug: &str) -> Option<Result<Vec<Value>, String>> {
        Some(self.github(|gh| Ok(gh.recent_runs(slug, "main")?.iter().map(run_json).collect())))
    }

    fn merge(&mut self, slug: &str, number: f64, sha: Option<&str>) -> Result<(), String> {
        let number = whole(number)?;
        self.github(|gh| gh.merge(slug, number, sha.unwrap_or_default()))
    }

    fn close(&mut self, slug: &str, number: f64) -> Result<(), String> {
        let number = whole(number)?;
        self.github(|gh| gh.close(slug, number))
    }

    fn git(&mut self, cwd: &Path, args: &[&str], timeout_ms: Option<u64>) -> (i32, String) {
        run_git(self.git.as_ref(), cwd, args, timeout_ms.map_or(GIT, Duration::from_millis))
    }

    fn has_ask(&self) -> bool {
        true
    }

    /// The app's helper model (the local one first), never told it may train on the text.
    fn ask(&mut self, system: &str, prompt: &str) -> Option<String> {
        let args = object(vec![("system", Value::text(system)), ("prompt", Value::text(prompt)), ("canTrain", Value::Bool(false))]);
        let answer = self.app.ask_within("helpers.ask", args, MODEL).ok()?;
        Some(word(&answer, "text")).filter(|t| !t.is_empty()).map(str::to_string)
    }

    fn may_review(&mut self) -> bool {
        matches!(self.app.ask("busy", object(Vec::new())), Ok(Value::Bool(false)))
    }

    fn notify(&mut self, title: &str, body: &str, path: &str) {
        let lang = self.lang();
        let title = if lang.as_deref() == Some("en") { title.replace(CODE_PREFIX, "🧩 Code:") } else { title.to_string() };
        notify(self.app.as_ref(), &title, &one_language(body, lang.as_deref()), vec![("path", Value::text(path)), ("kind", Value::text("code"))]);
    }

    fn alerts_on(&self) -> Option<bool> {
        Some(settings(self.app.as_ref()).get("leadAlerts").and_then(|a| a.get("on")) == Some(&Value::Bool(true)))
    }

    fn alert(&mut self, kind: &str, text: &str) {
        for_claude(self.app.as_ref(), kind, text);
    }

    fn me(&self) -> (Option<String>, Option<String>) {
        me(self.app.as_ref())
    }

    fn temp_dir(&mut self) -> Result<PathBuf, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!("kesher-release-{}-{}-{}", std::process::id(), now_ms() as u64, NEXT.fetch_add(1, Ordering::Relaxed));
        let dir = self.temp.join(name);
        // `create_dir`: a folder somebody else made is never used.
        std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
        self.made.insert(dir.clone());
        Ok(dir)
    }

    fn remove_folder(&mut self, dir: &Path) {
        // `remove_dir_all` removes a link inside, never what it points at.
        if self.made.remove(dir) && std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    fn now_ms(&self) -> f64 {
        now_ms()
    }

    fn zone(&self, _at: f64) -> i32 {
        CopyZone::of(self.app.copy().as_ref()).0 as i32
    }
}

/// A host over `client` for GitHub and `temp` for release copies.
fn host(engine: Arc<dyn Engine>, app: Arc<dyn AppPort>, git: Arc<dyn Git + Send + Sync>, client: Box<dyn Requests + Send>, temp: PathBuf) -> AutonomyHost {
    AutonomyHost { engine, app, git, client, temp, made: HashSet::new() }
}

/// What the review list's routes do (`port/autonomy.rs`).
pub trait Desk: Send + Sync {
    /// The review list, the settings and the release state.
    fn view(&self) -> Value;
    /// Merge or Close of one pull request.
    ///
    /// # Errors
    /// (status, message), as the loop refuses, or 409 while a pass is running.
    fn act(&self, number: f64, merge: bool) -> Result<Value, Refused>;
    /// The release plan for the current main; publishes nothing.
    ///
    /// # Errors
    /// As [`Desk::act`].
    fn plan_now(&self) -> Result<Value, Refused>;
    /// Closes every stale pull request: (closed, refused).
    ///
    /// # Errors
    /// As [`Desk::act`].
    fn close_stale(&self) -> Result<(usize, usize), Refused>;
}

/// How long the owner's tap waits for a running pass before it is refused, nothing done.
const TAP_WAIT: Duration = Duration::from_secs(60);

/// The one loop that writes `autonomy.json`, shared by its clock and the routes. `view` reads the saved file through a
/// loop of its own, so a long pass never holds the list back.
pub struct SharedLoop<D: Deps> {
    writer: Mutex<AutonomyLoop<D>>,
    reader: Box<dyn Fn() -> AutonomyLoop<D> + Send + Sync>,
    wait: Duration,
}

impl<D: Deps> SharedLoop<D> {
    pub fn new(reader: impl Fn() -> AutonomyLoop<D> + Send + Sync + 'static) -> Self {
        SharedLoop { writer: Mutex::new(reader()), reader: Box::new(reader), wait: TAP_WAIT }
    }

    /// One pass.
    pub fn tick(&self) {
        self.writer.lock().unwrap_or_else(PoisonError::into_inner).tick();
    }

    /// The app may run the loop again: what is kept is dropped. A running pass is left alone.
    pub fn forget(&self) {
        if let Ok(mut writer) = self.writer.try_lock() {
            writer.forget();
        }
    }

    fn tapped(&self) -> Result<MutexGuard<'_, AutonomyLoop<D>>, Refused> {
        let until = Instant::now() + self.wait;
        loop {
            match self.writer.try_lock() {
                Ok(writer) => return Ok(writer),
                Err(TryLockError::Poisoned(e)) => return Ok(e.into_inner()),
                Err(TryLockError::WouldBlock) if Instant::now() < until => std::thread::sleep(Duration::from_millis(100)),
                Err(TryLockError::WouldBlock) => return Err((409, "The autonomy loop is in a pass. Try again in a few minutes.".to_string())),
            }
        }
    }
}

impl<D: Deps + Send> Desk for SharedLoop<D> {
    fn view(&self) -> Value {
        (self.reader)().view()
    }

    fn act(&self, number: f64, merge: bool) -> Result<Value, Refused> {
        self.tapped()?.act(number, merge)
    }

    fn plan_now(&self) -> Result<Value, Refused> {
        self.tapped()?.plan_now()
    }

    fn close_stale(&self) -> Result<(usize, usize), Refused> {
        self.tapped()?.close_stale()
    }
}

/// [`SharedLoop`] over the app's `autonomy.json` in `data`.
///
/// # Errors
/// When the computer's certificate verifier cannot be set up.
pub fn shared_loop(data: &Path, engine: Arc<dyn Engine>, app: Arc<dyn AppPort>, git: Arc<dyn Git + Send + Sync>) -> Result<Arc<SharedLoop<AutonomyHost>>, String> {
    let https = Https::system()?;
    let data = data.to_path_buf();
    Ok(Arc::new(SharedLoop::new(move || {
        let host = host(Arc::clone(&engine), Arc::clone(&app), Arc::clone(&git), Box::new(System(https)), std::env::temp_dir());
        AutonomyLoop::new(data.join("autonomy.json"), host)
    })))
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::super::fakes;
    use super::super::shared::AppGit;
    use super::*;
    use crate::tasks::app_link::{Secret, Unanswered};
    use crate::tasks::engine_api::Refusal;

    /// GitHub as a list of answers by (method, part of the address).
    #[derive(Default, Clone)]
    struct Web {
        answers: Vec<(&'static str, &'static str, &'static str)>,
        seen: Arc<Mutex<Vec<(String, String, String)>>>,
    }

    impl Web {
        fn answer(&self, method: &str, url: &str, body: &[u8]) -> Result<HttpResponse, String> {
            self.seen.lock().unwrap().push((method.to_string(), url.to_string(), String::from_utf8_lossy(body).into_owned()));
            let found = self.answers.iter().find(|(m, part, _)| *m == method && url.contains(part)).ok_or("no answer")?;
            Ok(HttpResponse { status: 200, headers: Vec::new(), body: found.2.as_bytes().to_vec() })
        }
    }

    impl Requests for Web {
        fn get(&self, url: &str, _: &[(&str, &str)], _: Limits) -> Result<HttpResponse, String> {
            self.answer("GET", url, b"")
        }

        fn write(&self, method: &str, url: &str, _: &[(&str, &str)], body: &[u8], _: Limits) -> Result<HttpResponse, String> {
            self.answer(method, url, body)
        }
    }

    struct SignedIn(Arc<fakes::App>);

    impl AppPort for SignedIn {
        fn copy(&self) -> Option<Value> {
            self.0.copy()
        }
        fn tell(&self, name: &str, args: Value) -> bool {
            self.0.tell(name, args)
        }
        fn ask(&self, name: &str, args: Value) -> Result<Value, Unanswered> {
            self.0.ask(name, args)
        }
        fn github_token(&self) -> Option<Secret> {
            // The app's link alone makes a `Secret`, so one is taken from a link of the test's own.
            let link = crate::tasks::app_link::AppLink::new();
            link.exchange(&Value::parse(r#"{"github":"made-up"}"#).unwrap(), Duration::ZERO);
            link.github_token()
        }
    }

    fn tasks_engine() -> Arc<fakes::Tasks> {
        fakes::Tasks::new(|_| Err(Refusal::new(501, "not here")))
    }

    fn with(app: Arc<dyn AppPort>, web: Web, temp: PathBuf) -> AutonomyHost {
        host(tasks_engine(), app.clone(), Arc::new(AppGit(app)), Box::new(web), temp)
    }

    #[test]
    fn github_is_asked_in_the_apps_words_and_a_merge_names_the_checked_commit() {
        let app = fakes::App::with("{}");
        let web = Web {
            answers: vec![
                ("GET", "/pulls/7", r#"{"number":7,"html_url":"u","title":"t","state":"open","head":{"ref":"claude/x","sha":"abc"},"base":{"ref":"main"}}"#),
                ("GET", "head_sha=abc", r#"{"workflow_runs":[{"id":3,"name":"ci","status":"completed","conclusion":"success"}]}"#),
                ("PUT", "/pulls/7/merge", "{}"),
                ("PATCH", "/pulls/7", "{}"),
            ],
            ..Web::default()
        };
        let mut h = with(Arc::new(SignedIn(app)), web.clone(), fakes::temp("gh"));
        assert!(h.connected());
        assert_eq!(word(&h.pr("o/r", 7.0).unwrap(), "sha"), "abc");
        assert_eq!(word(&h.checks("o/r", "abc").unwrap(), "state"), "success");
        h.merge("o/r", 7.0, Some("abc")).unwrap();
        h.close("o/r", 7.0).unwrap();
        assert!(h.merge("o/r", 7.5, None).is_err() && h.pr("../x", 7.0).is_err());
        let seen = web.seen.lock().unwrap();
        assert!(seen.iter().any(|(m, _, body)| m == "PUT" && body.contains(r#""sha":"abc""#) && body.contains("squash")));
        assert!(seen.iter().all(|(_, url, _)| url.starts_with("https://api.github.com/repos/o/r/")), "{seen:?}");
    }

    #[test]
    fn without_the_app_nothing_is_released_reviewed_or_signed_in() {
        let app = fakes::App::with(r#"{"settings":{"enabled":true,"paused":false}}"#);
        let mut h = with(app.clone(), Web::default(), fakes::temp("strict"));
        assert!(!h.connected());
        assert!(h.release_hold().is_some() && !h.may_review() && h.self_work().is_none() && h.ask("s", "p").is_none());
        app.answer("releaseHold", "null");
        app.answer("busy", "false");
        app.answer("helpers.ask", r#"{"text":"ok","model":"m"}"#);
        assert!(h.release_hold().is_none() && h.may_review());
        assert_eq!(h.ask("s", "p").as_deref(), Some("ok"));
        let asked = app.asked.lock().unwrap();
        assert_eq!(asked.last().unwrap().1.get("canTrain"), Some(&Value::Bool(false)));
        assert!(may_pass(app.as_ref()));
        assert!(!may_pass(&fakes::App::default()));
    }

    #[test]
    fn only_a_release_folder_it_made_is_removed() {
        let root = fakes::temp("folders");
        let mut h = with(fakes::App::with("{}"), Web::default(), root.clone());
        let kept = root.join("kept");
        std::fs::create_dir(&kept).unwrap();
        h.remove_folder(&kept);
        assert!(kept.exists());
        let dir = h.temp_dir().unwrap();
        std::fs::write(dir.join("f"), "x").unwrap();
        h.remove_folder(&dir);
        assert!(!dir.exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_tap_during_a_pass_is_refused_and_the_list_is_still_read() {
        let root = fakes::temp("shared");
        let file = root.join("autonomy.json");
        std::fs::write(&file, r#"{"since":1,"prs":[],"mergedSinceRelease":3}"#).unwrap();
        let mut shared = SharedLoop::new(move || AutonomyLoop::new(file.clone(), with(fakes::App::with("{}"), Web::default(), std::env::temp_dir())));
        shared.wait = Duration::ZERO;
        let pass = shared.writer.lock().unwrap();
        assert_eq!(shared.act(7.0, true).unwrap_err().0, 409);
        assert_eq!(shared.view().get("mergedSinceRelease").and_then(Value::as_f64), Some(3.0));
        drop(pass);
        assert_eq!(shared.act(7.0, true).unwrap_err().0, 404);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_pass_reads_the_policy_of_main_in_the_project() {
        let root = fakes::temp("view");
        let (work, _) = fakes::project(&root, &[(".kesher/automerge.yml", "version: 1\nmax_files: 2\n")]);
        fakes::git(&work, &["remote", "set-url", "origin", "https://github.com/o/r.git"]);
        let app = fakes::App::with(&fakes::copy_for(&work, ""));
        let h = with(Arc::new(SignedIn(app)), Web::default(), root.clone());
        let mut auto = AutonomyLoop::new(root.join("autonomy.json"), h);
        let view = auto.view();
        assert!(view.get("blocked").is_none(), "{}", view.write());
        assert_eq!(view.get("policy").and_then(|p| p.get("maxFiles")).and_then(Value::as_f64), Some(2.0));
        let _ = std::fs::remove_dir_all(root);
    }
}
