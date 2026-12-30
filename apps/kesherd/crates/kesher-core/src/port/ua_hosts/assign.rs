//! The host of [`crate::task_assign`] (UA-02, "who does it"): the seated task engine and the work list on `main`. Handing
//! a task to a chat stays the app's: kesherd cannot take the task for a chat yet, so it refuses, and offers no chat for a
//! work-list item either.

use std::sync::Arc;

use super::feeder::{fetch_main, on_main};
use super::{object, project, settings, word};
use crate::json::Value;
use crate::one_list_inputs::work_list_lines;
use crate::task_assign::{AssignDeps, AssignTask, WorkItem};
use crate::tasks::engine_api::{Call, Engine};
use crate::tasks::worktree::Git;
use crate::work::AppPort;

const REASSIGN: [&str; 9] = ["local", "opus", "antigravity", "gemini", "opencode", "ghostcli", "gemini-code", "claude", "codex"];

pub(crate) struct AssignHost {
    engine: Arc<dyn Engine>,
    app: Arc<dyn AppPort>,
    git: Arc<dyn Git + Send + Sync>,
}

impl AssignHost {
    pub(crate) fn new(engine: Arc<dyn Engine>, app: Arc<dyn AppPort>, git: Arc<dyn Git + Send + Sync>) -> AssignHost {
        AssignHost { engine, app, git }
    }
}

impl AssignDeps for AssignHost {
    fn task(&self, id: &str) -> Result<Option<AssignTask>, String> {
        // As the app: a task that cannot be read is one this computer does not have.
        let Ok(t) = self.engine.call(Call::Task { id: id.to_string() }) else { return Ok(None) };
        if word(&t, "id").is_empty() {
            return Ok(None);
        }
        let run_by = Some(word(&t, "runBy")).filter(|r| !r.is_empty()).map(str::to_string);
        Ok(Some(AssignTask { title: word(&t, "title").into(), goal: word(&t, "goal").into(), status: word(&t, "status").into(), run_by }))
    }

    fn work_item(&self, id: &str) -> Result<Option<WorkItem>, String> {
        let Some(repo) = project(&settings(self.app.as_ref())) else { return Ok(None) };
        // Offline: the list as last fetched.
        let _ = fetch_main(self.git.as_ref(), &repo);
        let Some(list) = on_main(self.git.as_ref(), &repo, "WORK_LIST.md") else { return Ok(None) };
        Ok(work_list_lines(&list, false).into_iter().find(|i| i.id == id).map(|i| WorkItem { title: i.title, text: i.text }))
    }

    fn stop(&self, id: &str) -> Result<bool, String> {
        Ok(self.engine.call(Call::Stop { id: id.to_string() }).map_err(|e| e.error)? == Value::Bool(true))
    }

    fn reassign(&self, id: &str, executor: Option<&str>, again: bool) -> Result<(), String> {
        let to = executor.and_then(|e| REASSIGN.iter().find(|x| **x == e)).ok_or("That is not an executor.")?;
        self.engine.call(Call::Reassign { id: id.to_string(), to, again }).map(drop).map_err(|e| e.error)
    }

    fn add(&self, title: &str, goal: &str, executor: Option<&str>) -> Result<String, String> {
        let mut input = vec![("title", Value::text(title)), ("goal", Value::text(goal))];
        if let Some(executor) = executor {
            input.push(("executor", Value::text(executor)));
        }
        let task = self.engine.call(Call::Add { input: object(input) }).map_err(|e| e.error)?;
        Ok(word(&task, "id").to_string())
    }

    fn hand_to_chat(&self, _id: &str, _who: &str, _open: &mut dyn FnMut() -> Result<String, String>) -> Result<String, String> {
        Err("Sending a task to a chat is done in the app.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::super::fakes;
    use super::super::AppGit;
    use super::*;
    use crate::task_assign::assign_task;
    use crate::tasks::engine_api::Refusal;

    fn host(engine: Arc<fakes::Tasks>, app: Arc<fakes::App>) -> AssignHost {
        AssignHost::new(engine, app.clone(), Arc::new(AppGit(app)))
    }

    #[test]
    fn a_running_task_is_stopped_and_moved_only_after_a_confirm() {
        let engine = fakes::Tasks::new(|call| match call {
            Call::Task { id } if id == "r-1" => Ok(Value::parse(r#"{"id":"r-1","title":"T","goal":"G","status":"running","runBy":"codex"}"#).unwrap()),
            Call::Task { .. } => Err(Refusal::new(404, "No such task.")),
            Call::Stop { .. } => Ok(Value::Bool(true)),
            _ => Ok(Value::Null),
        });
        let d = host(engine.clone(), fakes::App::with("{}"));
        assert_eq!(assign_task(&d, "r-1", "claude-code", false).ask, Some("running"));
        assert!(assign_task(&d, "r-1", "claude-code", true).ok);
        let calls = engine.calls.lock().unwrap();
        assert!(calls.contains(&Call::Stop { id: "r-1".into() }));
        assert_eq!(calls.last(), Some(&Call::Reassign { id: "r-1".into(), to: "claude", again: true }));
        drop(calls);
        assert!(!assign_task(&d, "r-2", "codex", true).ok);
        assert!(!assign_task(&d, "r-1", "helper:tester", true).ok, "no chat from here");
    }

    #[test]
    fn a_work_list_item_of_main_is_added_to_the_inbox() {
        let root = fakes::temp("assign");
        let (work, _) = fakes::project(&root, &[("docs/WORK_LIST.md", "## Next\n\n- ⬜ **Add the sorting button.** In the list page.\n")]);
        let engine = fakes::Tasks::new(|_| Ok(Value::parse(r#"{"id":"r-9"}"#).unwrap()));
        let d = host(engine.clone(), fakes::App::with(&fakes::copy_for(&work, "")));
        let items = work_list_lines(&std::fs::read_to_string(work.join("docs/WORK_LIST.md")).unwrap(), false);
        let answer = assign_task(&d, &items[0].id, "codex", false);
        assert!(answer.ok && answer.write_json().contains("r-9"), "{}", answer.write_json());
        let calls = engine.calls.lock().unwrap();
        let Some(Call::Add { input }) = calls.last() else { panic!("{calls:?}") };
        assert_eq!(word(input, "executor"), "codex");
        assert!(word(input, "goal").contains("sorting"));
        let _ = std::fs::remove_dir_all(root);
    }
}
