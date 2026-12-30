//! The host of the work feeder ([`crate::work_feeder_2`], UA-04 and UA-05): the engine's board, the lists on the
//! project's `main`, the leak guard and the app's settings copy.
//!
//! The feeder looks only while the app answers `draining`, `lowSpace` (both `false`) and `claude.agents` (the lead's
//! running cloud agents, so that nothing they build is added twice). What the executors have left comes from
//! `inbox.lanes`; without it no lane is open. `claude.agents` and `inbox.lanes` are not in
//! [`crate::tasks::app_link::CALLS`] yet, so with the real link it adds nothing.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use super::shared::{for_claude, notify, one_language, project, settings, tasks, word};
use super::{now_ms, object, AppPort, CopyZone};
use crate::json::Value;
use crate::local_time::local;
use crate::one_list_inputs::{held_drafts, open_work_items, work_list_lines, RollupTask};
use crate::tasks::engine_api::{Call, Engine};
use crate::tasks::policy::scan_diff;
use crate::tasks::task_file::Defaults;
use crate::tasks::worktree::Git;
use crate::work_feeder::{Draft, FeedPick, OpenItem, WorkLine, WorkSize};
use crate::work_feeder_2::{feed_add_input, feeder_on, AddError, Deps, Docs, Lists, WorkFeeder};

/// An agent not heard of for this long stopped; it does not work.
const AGENT_STALE_MS: f64 = 3.0 * 3_600_000.0;

/// Fetches `origin/main`.
pub(super) fn fetch_main(git: &dyn Git, repo: &Path) -> Result<(), String> {
    let out = git.git(repo, &["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
    if out.ok() { Ok(()) } else { Err("main could not be fetched".to_string()) }
}

/// A file of `docs/` as `origin/main` holds it, never as a work folder does.
pub(super) fn on_main(git: &dyn Git, repo: &Path, name: &str) -> Option<String> {
    let out = git.git(repo, &["show", &format!("refs/remotes/origin/main:docs/{name}")]);
    out.ok().then_some(out.stdout)
}

/// The commands a task may run when the user never changed the list (`INBOX_DEFAULTS.commands`).
const COMMANDS: [&str; 12] = [
    "pnpm -s typecheck",
    "pnpm -s lint",
    "node --test",
    "node --conditions=source --import tsx --test",
    "node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test",
    "node tools/check-temp-leaks.mjs",
    "git status",
    "git diff",
    "git log",
    "git show",
    "rg",
    "ls",
];

/// The settings with the unset lists filled in, as the app's own state holds them.
fn with_defaults(mut settings: Value) -> Value {
    let d = Defaults::from_settings(&settings);
    let list = |v: Vec<String>| Value::Arr(v.into_iter().map(Value::Str).collect());
    let filled = [("allowedPaths", list(d.allowed)), ("forbiddenPaths", list(d.forbidden)), ("commands", list(COMMANDS.map(String::from).to_vec()))];
    if let Value::Obj(members) = &mut settings {
        for (key, value) in filled {
            if !members.iter().any(|(k, _)| k == key) {
                members.push((key.to_string(), value));
            }
        }
    }
    settings
}

pub struct FeederHost {
    data: PathBuf,
    engine: Arc<dyn Engine>,
    app: Arc<dyn AppPort>,
    git: Arc<dyn Git + Send + Sync>,
    /// The cloud agents' titles, as read when the look began.
    busy: Mutex<Vec<String>>,
}

impl FeederHost {
    fn lang(&self) -> Option<String> {
        super::shared::copied(self.app.as_ref(), "lang")
    }

    fn is_no(&self, name: &str) -> bool {
        matches!(self.app.ask(name, object(Vec::new())), Ok(Value::Bool(false)))
    }

    /// The titles of the running agents; `None` when the app cannot say.
    fn agents(&self) -> Option<Vec<String>> {
        let Ok(Value::Arr(all)) = self.app.ask("claude.agents", object(Vec::new())) else { return None };
        let now = now_ms();
        let fresh = |a: &&Value| {
            let at = a.get("updatedAt").or_else(|| a.get("startedAt")).and_then(Value::as_f64);
            word(a, "state") == "running" && at.is_some_and(|at| now - at < AGENT_STALE_MS)
        };
        Some(all.iter().filter(fresh).map(|a| word(a, "title").to_string()).collect())
    }
}

impl Deps for FeederHost {
    fn file(&self) -> Option<PathBuf> {
        Some(self.data.join("work-feeder.json"))
    }

    fn now_ms(&self) -> f64 {
        now_ms()
    }

    fn local_day(&self, ms: f64) -> String {
        let at = local(&CopyZone::of(self.app.copy().as_ref()), ms);
        format!("{:04}-{:02}-{:02}", at.year, at.month, at.day)
    }

    fn enabled(&self) -> bool {
        if !feeder_on(&settings(self.app.as_ref())) || !self.is_no("draining") || !self.is_no("lowSpace") {
            return false;
        }
        let Some(agents) = self.agents() else { return false };
        *self.busy.lock().unwrap_or_else(PoisonError::into_inner) = agents;
        true
    }

    fn project_there(&self) -> bool {
        project(&settings(self.app.as_ref())).is_some_and(|repo| repo.join(".git").exists())
    }

    fn holds_private(&self, text: &str) -> bool {
        let (username, home) = super::shared::me(self.app.as_ref());
        let added: Vec<String> = text.split('\n').map(|l| format!("+{l}")).collect();
        !scan_diff(&added.join("\n"), username.as_deref(), home.as_deref()).is_empty()
    }

    fn state(&self) -> Result<Value, String> {
        let mut state = vec![("settings", with_defaults(settings(self.app.as_ref()))), ("tasks", Value::Arr(tasks(self.engine.as_ref())?))];
        if let Ok(lanes) = self.app.ask("inbox.lanes", object(Vec::new())) {
            for name in ["codex", "ghostcli", "claude"] {
                if let Some(lane) = lanes.get(name) {
                    state.push((name, lane.clone()));
                }
            }
        }
        Ok(object(state))
    }

    fn docs(&self) -> Result<Docs, String> {
        let repo = project(&settings(self.app.as_ref())).ok_or("no project folder is chosen")?;
        let git = self.git.as_ref();
        fetch_main(git, &repo)?;
        Ok(Docs { work_list: on_main(git, &repo, "WORK_LIST.md"), kesherd: on_main(git, &repo, "KESHERD.md"), ready: on_main(git, &repo, "READY_TASKS.md") })
    }

    fn lists(&self, work_list: &str, tasks: &[Value]) -> Lists {
        let items = open_work_items(work_list);
        let board: Vec<RollupTask> = tasks
            .iter()
            .map(|t| RollupTask {
                id: word(t, "id").into(),
                status: word(t, "status").into(),
                title: word(t, "title").into(),
                goal: Some(word(t, "goal").to_string()),
                size: String::new(),
                provider: String::new(),
                note: t.get("note").and_then(Value::as_str).map(str::to_string),
                waits_for_owner: None,
                category: None,
                run_minutes: None,
            })
            .collect();
        let size = |s: &str| match s {
            "S" => WorkSize::S,
            "L" => WorkSize::L,
            _ => WorkSize::M,
        };
        Lists {
            lines: work_list_lines(work_list, false).into_iter().map(|l| WorkLine { id: l.id, title: l.title, status: l.status.to_string() }).collect(),
            drafts: held_drafts(&items, &board)
                .into_iter()
                .map(|d| Draft { size: size(&d.size), item_id: d.item_id, title: d.title, goal: d.goal, category: d.category })
                .collect(),
            items: items.into_iter().map(|i| OpenItem { id: i.id, name: i.name, text: i.text, waits: i.waits }).collect(),
        }
    }

    fn category_of_title(&self, title: &str) -> Option<String> {
        crate::port::category_from_title(title).map(str::to_string)
    }

    /// The engine's own "add", with its checks of the paths.
    fn add(&self, pick: &FeedPick) -> Result<String, AddError> {
        match self.engine.call(Call::Add { input: feed_add_input(pick) }) {
            Ok(task) => Ok(word(&task, "id").to_string()),
            Err(e) if e.code == 400 => Err(AddError::Refused),
            Err(_) => Err(AddError::Fault),
        }
    }

    fn busy_titles(&self) -> Vec<String> {
        self.busy.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn notify(&self, title: &str, body: &str) {
        let lang = self.lang();
        let opts = vec![("path", Value::text("#/task-inbox")), ("tags", Value::Arr(vec![Value::text("robot")]))];
        notify(self.app.as_ref(), &one_language(title, lang.as_deref()), &one_language(body, lang.as_deref()), opts);
        for_claude(self.app.as_ref(), "question", &format!("{title}: {body}"));
    }
}

/// The feeder over the engine, writing the app's `work-feeder.json` in `data`.
pub fn work_feeder(data: &Path, engine: Arc<dyn Engine>, app: Arc<dyn AppPort>, git: Arc<dyn Git + Send + Sync>) -> WorkFeeder<FeederHost> {
    WorkFeeder::new(FeederHost { data: data.to_path_buf(), engine, app, git, busy: Mutex::default() })
}

#[cfg(test)]
mod tests {
    use super::super::fakes;
    use super::super::shared::AppGit;
    use super::*;

    const READY: &str = "# Ready\n\n## Tasks\n\n### RT-7: Sort the list\n\nSize S · Paths docs/list.md\nCheck: pnpm -s typecheck\n\nAdd a sort.\n";

    fn engine() -> Arc<fakes::Tasks> {
        fakes::Tasks::new(|call| match call {
            Call::Method { name: "list", .. } => Ok(Value::Arr(Vec::new())),
            Call::Add { .. } => Ok(Value::parse(r#"{"id":"r-1"}"#).unwrap()),
            _ => Err(crate::tasks::engine_api::Refusal::new(501, "not here")),
        })
    }

    #[test]
    fn it_adds_a_ready_task_of_main_only_when_the_app_says_all_is_clear() {
        let root = fakes::temp("feeder");
        let (work, _) = fakes::project(&root, &[("docs/WORK_LIST.md", "## Next\n"), ("docs/READY_TASKS.md", READY)]);
        let app = fakes::App::with(&fakes::copy_for(&work, r#","enabled":true,"feeder":true,"codex":{"enabled":true}"#));
        let engine = engine();
        let mut feeder = work_feeder(&root, engine.clone(), app.clone(), Arc::new(AppGit(app.clone())));
        app.answer("inbox.lanes", r#"{"codex":{"used":0}}"#);
        assert_eq!(feeder.tick(), Ok(0), "the app has not said");
        assert!(engine.calls.lock().unwrap().is_empty());
        app.answer("draining", "false");
        app.answer("lowSpace", "false");
        app.answer("claude.agents", "[]");
        assert_eq!(feeder.tick(), Ok(1));
        let calls = engine.calls.lock().unwrap();
        let Some(Call::Add { input }) = calls.iter().find(|c| matches!(c, Call::Add { .. })) else { panic!("{calls:?}") };
        assert_eq!((word(input, "executor"), word(input, "risk")), ("codex", "medium"));
        assert!(word(input, "goal").contains("RT-7"));
        assert!(root.join("work-feeder.json").exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn private_words_and_the_drafts_of_the_list_are_found() {
        let app = fakes::App::with(&fakes::copy_for(Path::new("x"), ""));
        let host = FeederHost { data: PathBuf::new(), engine: engine(), app: app.clone(), git: Arc::new(AppGit(app)), busy: Mutex::default() };
        assert!(host.holds_private("see /home/dana/notes.txt"));
        assert!(!host.holds_private("Add a sort button"));
        let lists = host.lists("## Next\n\n- ⬜ **0a Add the sorting button.** In the list page.\n", &[]);
        assert_eq!(lists.drafts.len(), 1);
        assert!(lists.drafts[0].title.starts_with("17 – עתיד: ") && lists.drafts[0].goal.contains("WORK_LIST item: w-"), "{:?}", lists.drafts);
    }
}
