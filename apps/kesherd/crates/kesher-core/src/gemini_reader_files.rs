//! `GeminiReader`'s report files and their inbox tasks (`researchDir`, `saveInboxReport`, `queueTasks`, `reportLinks`,
//! `allReportLinks`, `backfillTasks`). Library only: nothing calls it yet.

use std::path::{Path, PathBuf};

use kesher_base::json::Value;

use crate::gemini_reader_repair::{Layout, RepairStore};
use crate::gemini_reader_state::{as_parsed, field, set, GeminiReader, Obj};
use crate::research_tasks::{library_entry, report_parts, report_tasks, research_queue_plan, PlanItem, ReportTask};

const TASKS_BACKFILL: &str = "queue-report-tasks-1";
/// The most inbox tasks one report makes.
const MAX_TASKS: usize = 8;

/// What the report files need beyond the repairs: a file test and the task inbox.
pub trait FilesStore: RepairStore {
    /// Whether anything is at the path (`stat` succeeds).
    fn exists(&self, path: &Path) -> bool;
    /// Whether a task inbox is wired.
    fn has_queue(&self) -> bool;
    /// The titles already in the task inbox.
    fn inbox_titles(&mut self) -> Vec<String>;
    /// Adds tasks to the inbox; their ids.
    fn queue(&mut self, items: &[PlanItem], source: Option<&str>, category: Option<&str>) -> Result<Vec<String>, String>;
}

/// `/^[\w][\w.-]{0,120}$/` and no "..": a plain name, so the report stays in the folder.
fn safe_name(name: &str) -> bool {
    let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    name.len() <= 121 && name.bytes().next().is_some_and(word) && name.bytes().all(|b| word(b) || b".-".contains(&b)) && !name.contains("..")
}

/// `/^(?:RESEARCH_LOG|…|README)\.md$/i`.
fn not_report(name: &str) -> bool {
    ["RESEARCH_LOG", "WORK_LIST", "PLAN_SUGGESTIONS", "GEMINI_RESEARCH_PROMPTS", "BACKLOG", "README"].iter().any(|n| name.eq_ignore_ascii_case(&format!("{n}.md")))
}

/// `/^docs\/research\/[\w./-]+$/`.
fn repo_file(file: &str) -> bool {
    file.strip_prefix("docs/research/").is_some_and(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_alphanumeric() || b"_./-".contains(&b)))
}

impl<S: FilesStore> GeminiReader<S> {
    fn layout_now(&self) -> Layout {
        let (dir, repo) = self.target();
        Layout::new(&dir, repo)
    }

    /// The folder the saved reports are in.
    pub fn research_dir(&mut self) -> PathBuf {
        self.load();
        self.layout_now().research
    }

    /// Puts a report the task inbox wrote into the research folder; never overwrites. Whether a new file was written.
    pub fn save_inbox_report(&mut self, name: &str, text: &str) -> Result<bool, String> {
        if !safe_name(name) {
            return Ok(false);
        }
        let file = self.research_dir().join(format!("{name}.md"));
        if self.store.exists(&file) {
            return Ok(false);
        }
        let end = if text.ends_with('\n') { "" } else { "\n" };
        self.store.write(&file, &format!("{text}{end}"))?;
        Ok(true)
    }

    /// Queues a saved report's tasks in the inbox and remembers which it made.
    pub(crate) fn queue_tasks(&mut self, id: &str, title: &str, file: &str, tasks: &[ReportTask], category: Option<&str>) -> Result<Option<Value>, String> {
        if !self.store.has_queue() {
            return Ok(None);
        }
        let titles = self.store.inbox_titles();
        let (queue, owner) = research_queue_plan(tasks, &titles, title, id, MAX_TASKS);
        let ids = if queue.is_empty() { Vec::new() } else { self.store.queue(&queue, repo_file(file).then_some(file), category)? };
        let made = ids.len();
        let links = Value::Obj(vec![
            ("ids".to_owned(), Value::Arr(ids.into_iter().map(Value::text).collect())),
            ("needsRoee".to_owned(), Value::Arr(owner.iter().map(|t| Value::text(t.title.clone())).collect())),
            ("at".to_owned(), Value::number(self.store.now())),
        ]);
        let mut all = self.members("links");
        set(&mut all, id, links.clone());
        let Value::Obj(mut all) = as_parsed(Value::Obj(all)) else { return Err("links".to_owned()) };
        // The newest 300 reports are kept.
        let at = |v: &Value| v.get("at").and_then(Value::as_f64).unwrap_or(0.0);
        all.sort_by(|a, b| at(&a.1).total_cmp(&at(&b.1)));
        let all: Obj = all.split_off(all.len().saturating_sub(300));
        set(&mut self.saved, "links", as_parsed(Value::Obj(all)));
        if made > 0 || !owner.is_empty() {
            self.store.log(&format!("report {id}: {made} inbox task{}, {} for the owner", if made == 1 { "" } else { "s" }, owner.len()));
        }
        Ok(Some(links))
    }

    /// The inbox tasks a saved report made and its tasks for the owner.
    pub fn report_links(&mut self, id: &str) -> Option<Value> {
        self.load();
        field(&self.saved, "links")?.get(id).cloned()
    }

    /// Every saved report's made and owner tasks, by report id.
    pub fn all_report_links(&mut self) -> Value {
        self.load();
        Value::Obj(self.members("links"))
    }

    /// Once: the saved reports that made no inbox tasks get them now. How many reports made tasks.
    pub fn backfill_tasks(&mut self) -> Result<usize, String> {
        self.load();
        let mut fixes = match field(&self.saved, "fixes") {
            Some(Value::Arr(a)) => a.clone(),
            _ => Vec::new(),
        };
        if !self.store.has_queue() || fixes.contains(&Value::text(TASKS_BACKFILL)) {
            return Ok(0);
        }
        let lay = self.layout_now();
        let mut names: Vec<String> = self.store.list(&lay.research).into_iter().filter(|n| n.ends_with(".md") && !not_report(n)).collect();
        names.sort_by_key(|n| n.encode_utf16().collect::<Vec<u16>>());
        let mut made = 0;
        for n in names {
            let id = &n[..n.len() - 3];
            if field(&self.saved, "links").and_then(|l| l.get(id)).is_some_and(|l| *l != Value::Null) {
                continue;
            }
            let text = self.store.read(&lay.research.join(&n)).unwrap_or_default();
            let tasks = report_tasks(&report_parts(&text).report);
            let links = self.queue_tasks(id, &library_entry(id, &text).title, &lay.rel(&n), &tasks, None)?;
            if links.as_ref().and_then(|l| l.get("ids")).is_some_and(|i| matches!(i, Value::Arr(i) if !i.is_empty())) {
                made += 1;
            }
        }
        fixes.push(Value::text(TASKS_BACKFILL));
        let mut once: Vec<Value> = Vec::new();
        for f in fixes {
            if !once.contains(&f) {
                once.push(f);
            }
        }
        set(&mut self.saved, "fixes", Value::Arr(once));
        self.save()?;
        if made > 0 {
            self.store.log(&format!("task backfill: {made} report{} made inbox tasks", if made == 1 { "" } else { "s" }));
        }
        Ok(made)
    }
}
