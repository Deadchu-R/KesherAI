//! What the app reads from the engine and the small changes it makes through it: the calls of `TaskEngine` of
//! packages/core/src/inbox-runner.ts, and the parts of `state()` beyond the tasks (`runningTask`, `openAsks`,
//! `limitsView`, the agents' cards and so on). Change them together: `tests/task_app_reads.rs` and
//! packages/core/src/kesherd-task-reads.test.ts hold both to the same made-up data.

use std::path::PathBuf;

use super::runs::{number, object};
use super::{locked, members_of, set, word, yes, TaskEngine, MOVING};
use crate::dispatch_runs::{parse_log_row, parse_run_row, summarize_runs};
use crate::json::Value;
use crate::research_tasks::title_key;
use crate::tasks::engine_api::Refusal;
use crate::tasks::schedule::{in_window, Facts, Settings};
use crate::tasks::state::{day, Day, State};
use crate::tasks::task_file::{self, Defaults, Spec};

/// The most rows of the two dispatch stores (`RUNS_CAP`, `LOG_CAP`).
const RUNS_CAP: usize = 2000;
const LOG_CAP: usize = 1000;
/// The longest a remembered limit lasts (`MAX_WAIT_MS`).
const MAX_WAIT_MS: f64 = 7.0 * 86_400_000.0;
/// The shortest time between two sweeps for space (`SPACE_CLEAN_GAP_MS`).
const SPACE_GAP_MS: f64 = 10.0 * 60_000.0;
/// The names of the models before Antigravity has been asked once (`KNOWN_MODELS`).
const KNOWN_MODELS: [&str; 3] = ["Claude Opus 4.6 (Thinking)", "Claude Sonnet 4.6 (Thinking)", "Gemini 3.8 Flash (Medium)"];
/// A model whose name says it costs more (`PAID`).
const PAID: [&str; 5] = ["credit", "credits", "overage", "billing", "paid"];
/// The free services (`FREE_PROVIDERS`): id, name, whether the free tier may train on data, the daily limit.
const FREE: [(&str, &str, bool, Option<f64>); 10] = [
    ("zai", "Z.ai", false, None),
    ("openrouter", "OpenRouter", false, Some(50.0)),
    ("cloudflare-ai", "Cloudflare", false, None),
    ("gemini", "Gemini", true, None),
    ("mistral", "Mistral", true, None),
    ("nvidia-nim", "NVIDIA", true, None),
    ("opencode-go", "OpenCode Contributor", true, None),
    ("fc-zhipu", "Z.ai (free cloud)", false, None),
    ("fc-openrouter", "OpenRouter (free cloud)", false, None),
    ("fc-cloudflare", "Cloudflare (free cloud)", false, None),
];

fn list(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn pairs(value: Option<&Value>) -> &[(String, Value)] {
    match value {
        Some(Value::Obj(m)) => m,
        _ => &[],
    }
}

/// `PAID`: one of the words, whole, or "pay as you go".
fn paid(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let words: Vec<&str> = lower.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).filter(|w| !w.is_empty()).collect();
    let pay = lower.replace('-', " ").contains("pay as you go");
    pay || words.iter().any(|w| PAID.contains(w))
}

/// `pickableModels`: the available free-of-charge ones, else the known names.
fn pickable(models: Option<&Value>) -> Vec<Value> {
    let ok: Vec<Value> = list(models).iter().filter(|m| yes(m, "available") && !paid(word(m, "name"))).cloned().collect();
    if !ok.is_empty() {
        return ok;
    }
    KNOWN_MODELS.iter().map(|n| object(vec![("id", Value::text(*n)), ("name", Value::text(*n)), ("available", Value::Bool(true))])).collect()
}

/// `limitRows`: the limits still ahead, the earliest first.
fn limit_rows(mem: Option<&Value>, now: f64) -> Vec<Value> {
    let mut rows: Vec<(f64, Value)> = Vec::new();
    for (provider, e) in pairs(mem) {
        let (Some(until), kind) = (number(e, "until"), word(e, "kind")) else { continue };
        if until <= now || until - now > MAX_WAIT_MS || !["rate", "quota", "session"].contains(&kind) {
            continue;
        }
        let estimated = !matches!(e.get("estimated"), None | Some(Value::Null | Value::Bool(false)));
        rows.push((until, object(vec![
            ("provider", Value::text(provider)),
            ("name", Value::text(crate::tasks::schedule::executor_name(provider))),
            ("kind", Value::text(kind)),
            ("until", Value::number(until)),
            ("estimated", Value::Bool(estimated)),
        ])));
    }
    rows.sort_by(|a, b| a.0.total_cmp(&b.0));
    rows.into_iter().map(|r| r.1).collect()
}

/// The lines of a JSONL store that read as rows, the newest last.
fn rows_of(path: &std::path::Path, parse: fn(&str) -> Option<Value>, cap: usize) -> Vec<Value> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let mut rows: Vec<Value> = text.split('\n').filter_map(parse).collect();
    rows.drain(..rows.len().saturating_sub(cap));
    rows
}

impl TaskEngine {
    /// The calls of this module; `None` for any other name.
    pub(super) fn read_method(&self, name: &str, args: &Value) -> Option<Result<Value, Refusal>> {
        let first = match args {
            Value::Arr(a) => a.first(),
            _ => None,
        };
        let text = |n: usize| match args {
            Value::Arr(a) => a.get(n).and_then(Value::as_str).unwrap_or_default().to_string(),
            _ => String::new(),
        };
        Some(match name {
            "runningTask" => self.running_task(),
            "openAsks" => self.open_asks_view(),
            "openSteps" => self.open_steps(),
            "limitsView" => self.change(|st| Ok(Value::Arr(limit_rows(st.member("limits"), self.host.now())))),
            "modelNames" => self.change(|st| Ok(Value::Arr(pickable(st.member("models")).iter().map(|m| Value::text(word(m, "name"))).collect()))),
            "researchBacklog" => self.change(|st| Ok(backlog(st))),
            "agQuotaSummary" => self.change(|st| Ok(quota_summary(st, self.host.now()))),
            "lastCleanup" => self.change(|st| Ok(st.member("cleanup").cloned().unwrap_or(Value::Null))),
            "quotaMoves" => self.change(|st| Ok(moves(st))),
            "usageLog" => self.usage_log(first.unwrap_or(&Value::Null)),
            "dispatchStats" => Ok(Value::Arr(summarize_runs(&rows_of(&self.data.join("dispatch-runs.jsonl"), parse_run_row, RUNS_CAP)))),
            "dispatchLogRows" => {
                let mut rows = rows_of(&self.data.join("dispatch-log.jsonl"), parse_log_row, LOG_CAP);
                rows.reverse();
                rows.truncate(first.and_then(Value::as_f64).unwrap_or(100.0).floor().clamp(1.0, LOG_CAP as f64) as usize);
                Ok(Value::Arr(rows))
            }
            "unskip" => {
                let id = text(0);
                self.edit(&id, |st| st.unskip(&id))
            }
            "recordResearch" => self.record_research(first.unwrap_or(&Value::Null)),
            "dropResearch" => self.drop_research(list(first)),
            "addResearchTasks" => self.add_research_tasks(list(first), &text(1), &text(2)),
            "fromHub" => self.hub_task(first.unwrap_or(&Value::Null), &text(1)),
            "fromDrive" => self.device_task(first.unwrap_or(&Value::Null)),
            "handToChat" => self.hand_to_chat(&text(0), &text(1)),
            "spaceStatus" => self.space_status(),
            "sweepWorktreesOnce" => self.sweep_now(true).map(Value::Arr),
            "cleanForSpace" => self.sweep_now(first == Some(&Value::Bool(true))).map(|_| Value::Null),
            "recoverForChat" => self.recover_for_chat(&text(0)),
            _ => return None,
        })
    }

    /// `runningTask`: the task Antigravity holds.
    fn running_task(&self) -> Result<Value, Refusal> {
        let mut slots = locked(&self.scheduler).slots();
        slots.sort_by_key(|(by, _)| *by != "antigravity");
        let held = slots.into_iter().next().map(|(_, id)| id);
        let Some(id) = held else { return Ok(Value::Null) };
        self.change(|st| {
            Ok(st.task(&id).map_or(Value::Null, |t| object(vec![("id", Value::text(&id)), ("title", Value::text(word(t, "title")))])))
        })
    }

    /// `openAsks`: the Run questions of the tasks, then the chats' message asks.
    fn open_asks_view(&self) -> Result<Value, Refusal> {
        self.expire_messages();
        let now = self.host.now();
        let mut scheduler = locked(&self.scheduler);
        let mut asks = self.change(|st| {
            st.expire_asks(&mut scheduler.lines, now);
            let card = |t: &Value| {
                let ask = t.get("runAsk")?;
                Some(object(vec![("title", Value::text(word(t, "title"))), ("text", Value::text(word(t, "goal"))), ("where", Value::text(word(t, "branch"))), ("ask", ask.clone())]))
            };
            Ok(st.tasks().iter().filter_map(card).collect::<Vec<_>>())
        })?;
        asks.extend(self.message_cards());
        Ok(Value::Arr(asks))
    }

    /// `openSteps`: the steps that wait for a yes.
    fn open_steps(&self) -> Result<Value, Refusal> {
        let now = self.host.now();
        self.change(|st| {
            let step = |t: &Value| {
                let pending = t.get("pending").filter(|p| number(p, "until").is_some_and(|u| u > now))?;
                (word(t, "status") == "needs-approval").then(|| object(vec![("id", Value::text(word(t, "id"))), ("title", Value::text(word(t, "title"))), ("pending", pending.clone())]))
            };
            Ok(Value::Arr(st.tasks().iter().filter_map(step).collect()))
        })
    }

    /// `usageLog`: what `POST /api/usage-log` answers.
    fn usage_log(&self, query: &Value) -> Result<Value, Refusal> {
        crate::port::usage_log_of(&self.data, query).ok_or_else(|| Refusal::new(500, "The usage log could not be read."))
    }

    /// `recordResearch`: a research that ran elsewhere, as a done item.
    fn record_research(&self, input: &Value) -> Result<Value, Refusal> {
        let now = self.host.now();
        let short = |key: &str, max: usize| word(input, key).trim().chars().take(max).collect::<String>();
        let source = word(input, "source");
        let fits = (1..=200).contains(&source.len()) && !source.contains("..") && source.chars().all(|c| c.is_ascii_alphanumeric() || "_./-".contains(c));
        self.change(|st| {
            let id = st.next_task_id(now);
            let title = short("title", 200);
            let summary = short("summary", 2000);
            let none = || Value::Arr(Vec::new());
            let mut t = vec![
                ("id", Value::text(&id)), ("title", Value::text(if title.is_empty() { &id } else { &title })), ("executor", Value::text("gemini")), ("kind", Value::text("research")),
                ("size", Value::text("S")), ("risk", Value::text("low")), ("from", Value::text("self-work")), ("base", Value::text("origin/main")), ("allowedPaths", none()),
                ("forbiddenPaths", none()), ("check", Value::text("")), ("maxMinutes", Value::number(0.0)), ("maxFiles", Value::number(1.0)),
                ("goal", Value::text("Gemini scheduled research (read by KesherAI's research reader).")),
            ];
            if fits {
                t.push(("source", Value::text(source)));
            }
            t.extend([
                ("status", Value::text("done")), ("runBy", Value::text("gemini")), ("branch", Value::text("")), ("addedAt", Value::number(now)), ("startedAt", Value::number(now)),
                ("endedAt", Value::number(now)), ("summary", Value::text(&summary)), ("researchReport", Value::text(&summary)),
                ("note", Value::text("Read from Gemini's scheduled research; nothing ran here.")), ("resultWritten", Value::Bool(true)),
            ]);
            let task = object(t);
            st.parts().1.push(task.clone());
            st.trim(now);
            Ok(task)
        })
    }

    /// `dropResearch`: the items `recordResearch` made for these saved files.
    fn drop_research(&self, sources: &[Value]) -> Result<Value, Refusal> {
        let gone: Vec<&str> = sources.iter().filter_map(Value::as_str).collect();
        let file_of = |t: &Value| -> Option<String> {
            if word(t, "executor") != "gemini" || word(t, "kind") != "research" {
                return None;
            }
            if t.get("source").is_some() {
                return Some(word(t, "source").to_string());
            }
            // Without a source the summary names the file: "<title>: saved to <file>; …".
            let (_, after) = word(t, "summary").split_once(": saved to ")?;
            let end = after.find(|c: char| c == ';' || c.is_whitespace())?;
            (end > 0 && after[end..].starts_with(';')).then(|| after[..end].to_string())
        };
        self.change(|st| {
            let tasks = st.parts().1;
            let before = tasks.len();
            tasks.retain(|t| !file_of(t).is_some_and(|f| gone.contains(&f.as_str())));
            Ok(Value::number((before - tasks.len()) as f64))
        })
    }

    /// A spec of the app's own code, with the settings' paths and limits.
    #[allow(clippy::too_many_arguments)]
    fn made_spec(&self, id: &str, title: &str, executor: &str, risk: &str, from: &str, goal: &str, files: f64, more: Vec<(&str, Value)>) -> Spec {
        let defaults = Defaults::from_settings(&self.host.settings());
        let strings = |v: &[String]| Value::Arr(v.iter().map(Value::text).collect());
        let mut spec: Spec = [
            ("id", Value::text(id)), ("title", Value::text(title)), ("executor", Value::text(executor)), ("risk", Value::text(risk)), ("from", Value::text(from)),
            ("base", Value::text("origin/main")), ("allowedPaths", strings(&defaults.allowed)), ("forbiddenPaths", strings(&defaults.forbidden)), ("check", Value::text("")),
            ("maxMinutes", Value::number(defaults.max_minutes)), ("maxFiles", Value::number(files)), ("goal", Value::text(goal)),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
        spec.extend(more.into_iter().map(|(k, v)| (k.to_string(), v)));
        spec
    }

    /// Whether a task of this id is in the list.
    fn has_task(&self, id: &str) -> Result<bool, Refusal> {
        self.change(|st| Ok(st.task(id).is_some()))
    }

    /// `fromHub`: a hub task, for Antigravity, linked to its board item.
    fn hub_task(&self, task: &Value, board: &str) -> Result<Value, Refusal> {
        let slug: String = crate::tasks::state::slug_of(word(task, "taskId")).chars().take(40).collect();
        let id = format!("h-{slug}");
        if !task_file::valid_task_id(&id) || self.has_task(&id)? {
            return Ok(Value::Null);
        }
        let title: String = word(task, "title").chars().take(200).collect();
        let goal: String = word(task, "spec").chars().take(6000).collect();
        let spec = self.made_spec(&id, &title, "antigravity", "medium", "hub", &goal, 15.0, Vec::new());
        self.enqueue(spec, false, false)?;
        if !board.is_empty() {
            self.change(|st| {
                if let Some(t) = st.task_mut(&id) {
                    crate::tasks::state::put_text(t, "boardId", board);
                }
                Ok(())
            })?;
        }
        Ok(Value::Null)
    }

    /// `fromDrive`: a task a device wrote, checked as a task file is.
    fn device_task(&self, task: &Value) -> Result<Value, Refusal> {
        let id = word(task, "id").to_string();
        if !task_file::valid_task_id(&id) || self.has_task(&id)? {
            return Ok(Value::Bool(false));
        }
        let executor = if matches!(word(task, "executor"), "claude" | "opus") { "opus" } else { "antigravity" };
        let title: String = word(task, "title").trim().chars().take(200).collect();
        let goal: String = word(task, "goal").trim().chars().take(6000).collect();
        let goal = if goal.is_empty() { title.clone() } else { goal };
        let title = if title.is_empty() { "Task".to_string() } else { title };
        let spec = self.made_spec(&id, &title, executor, "medium", "device", &goal, 15.0, Vec::new());
        let defaults = Defaults::from_settings(&self.host.settings());
        let Ok(parsed) = task_file::parse_task_file(&task_file::task_file_text(&spec), &id, &defaults) else { return Ok(Value::Bool(false)) };
        self.enqueue(parsed, false, false)?;
        Ok(Value::Bool(true))
    }

    /// `addResearchTasks`: the tasks of one saved report, at most 8, none twice.
    fn add_research_tasks(&self, items: &[Value], source: &str, category: &str) -> Result<Value, Refusal> {
        let src = ((1..=200).contains(&source.len()) && !source.contains("..") && source.chars().all(|c| c.is_ascii_alphanumeric() || "_./-".contains(c))).then_some(source);
        // What the report already made, or what an inbox task covers, is marked and left out.
        let fresh = self.change(|st| {
            let mut made: Vec<String> = list(st.member("researchMade")).iter().filter_map(Value::as_str).map(str::to_string).collect();
            let mut fresh: Vec<(String, Value)> = Vec::new();
            for item in items {
                let key = title_key(word(item, "title"));
                if key.is_empty() {
                    continue;
                }
                let mark = format!("{source}#{key}");
                if made.contains(&mark) {
                    continue;
                }
                let same = st.parts().1.iter_mut().find(|t| !(word(t, "kind") == "research" && word(t, "executor") == "gemini") && title_key(word(t, "title")) == key);
                if let Some(t) = same {
                    made.push(mark);
                    if !["done", "skipped", "declined", "failed"].contains(&word(t, "status")) {
                        let from = if source.is_empty() { "another report" } else { source };
                        let more = format!("Also in {from}.");
                        let note = word(t, "note");
                        if !note.contains(&more) {
                            let joined: String = if note.is_empty() { more.clone() } else { format!("{note} {more}") }.chars().take(500).collect();
                            set(t, "note", Value::Str(joined));
                        }
                    }
                    continue;
                }
                if !fresh.iter().any(|(k, _)| *k == key) {
                    fresh.push((key, item.clone()));
                }
            }
            fresh.truncate(8);
            made.extend(fresh.iter().map(|(key, _)| format!("{source}#{key}")));
            made.drain(..made.len().saturating_sub(3000));
            st.set_member("researchMade", Value::Arr(made.iter().map(Value::text).collect()));
            Ok(fresh)
        })?;
        let now = self.host.now();
        let (mut out, mut files) = (Vec::new(), Vec::new());
        let defaults = Defaults::from_settings(&self.host.settings());
        for (_, item) in fresh {
            let id = self.change(|st| Ok(st.next_task_id(now)))?;
            let size = word(&item, "size");
            let title: String = word(&item, "title").trim().chars().take(200).collect();
            let goal: String = word(&item, "goal").trim().chars().take(6000).collect();
            let check: String = word(&item, "check").trim().chars().take(3000).collect();
            let mut more = vec![("size", Value::text(size))];
            if word(&item, "kind") == "research" {
                more.push(("kind", Value::text("research")));
            }
            if !check.is_empty() {
                more.push(("acceptance", Value::Str(check)));
            }
            if let Some(src) = src {
                more.push(("source", Value::text(src)));
            }
            if task_file::is_category(category) {
                more.push(("category", Value::text(category)));
            }
            let executor = word(&item, "executor").to_string();
            let spec = self.made_spec(&id, &title, &executor, if size == "S" { "low" } else { "medium" }, "self-work", &goal, match size { "S" => 3.0, "M" => 15.0, _ => 30.0 }, more);
            match task_file::parse_task_file(&task_file::task_file_text(&spec), &id, &defaults) {
                Ok(parsed) => {
                    files.push((format!("tasks/{id}.md"), task_file::task_file_text(&parsed)));
                    out.push(self.enqueue(parsed, false, true)?);
                }
                Err(why) => eprintln!("[tasks] research task refused: {why}"),
            }
        }
        if !out.is_empty() {
            let count = out.len();
            let titles = out.iter().map(|t| word(t, "title")).collect::<Vec<_>>().join("; ");
            let one = count == 1;
            let many = if self.host.hebrew() {
                if one { "משימה אחת".to_string() } else { format!("{count} משימות") }
            } else {
                format!("{count} task{}", if one { "" } else { "s" })
            };
            let body: String = format!("{many}: {titles}").chars().take(300).collect();
            self.host.notify(self.en_unless_hebrew("📥 משימות חדשות מהמחקר", "📥 New tasks from research"), &body);
            let settings = self.host.settings();
            if yes(&settings, "enabled") && !word(&settings, "repo").is_empty() {
                if let Err(why) = self.write_files(&files, format!("inbox: {count} task{} from research", if one { "" } else { "s" })) {
                    eprintln!("[tasks] the research tasks were not written to the inbox branch: {why}");
                }
            }
        }
        Ok(Value::Arr(out))
    }

    /// `handToChat`: the task is set aside, the app opens the chat, and the task says where it went. A chat that did
    /// not open leaves the task as it was.
    fn hand_to_chat(&self, id: &str, who: &str) -> Result<Value, Refusal> {
        let now = self.host.now();
        let before = self.change(|st| {
            let task = st.task(id).cloned().ok_or_else(|| Refusal::new(404, "No such task."))?;
            if matches!(word(&task, "status"), "running" | "needs-approval") {
                return Err(Refusal::new(409, "Stop it first."));
            }
            if word(&task, "note") == MOVING {
                return Err(Refusal::new(409, "This task changed just now and was not moved."));
            }
            if let Some(t) = st.task_mut(id) {
                crate::tasks::state::put_text(t, "status", "skipped");
                crate::tasks::state::put_number(t, "endedAt", now);
                crate::tasks::state::put_text(t, "note", MOVING);
                crate::tasks::state::unset(t, "runAsk");
            }
            Ok(task)
        })?;
        let chat = match self.host.open_chat(id) {
            Ok(chat) => chat,
            Err(why) => {
                self.change(|st| {
                    if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                        *t = before.clone();
                    }
                    Ok(())
                })?;
                return Err(Refusal::new(400, &why));
            }
        };
        let note: String = format!("Moved: to {who} in the chat \"{chat}\"").chars().take(300).collect();
        let mut scheduler = locked(&self.scheduler);
        self.change(|st| {
            // Only the line: the task is ended already.
            scheduler.queue_remove(st, id).ok();
            if let Some(t) = st.task_mut(id) {
                crate::tasks::state::put_text(t, "status", "skipped");
                crate::tasks::state::put_text(t, "note", &note);
            }
            Ok(())
        })?;
        drop(scheduler);
        let item = word(&before, "boardId");
        if let (false, Some(board)) = (item.is_empty(), self.host.board()) {
            let op = object(vec![("op", Value::text("block")), ("id", Value::text(item)), ("result", Value::text(&note))]);
            if let Err(why) = board.change("roee", Value::Arr(vec![op])) {
                eprintln!("[tasks] {id}: the board item was not updated: {why}");
            }
        }
        Ok(Value::Str(chat))
    }

    /// A sweep of the finished work folders now (`sweepWorktreesOnce`), or only when the last one is old enough.
    pub(super) fn sweep_now(&self, force: bool) -> Result<Vec<Value>, Refusal> {
        let settings = self.host.settings();
        if word(&settings, "repo").is_empty() || self.host.game_running() {
            return Ok(Vec::new());
        }
        let (repo, _): (PathBuf, String) = Self::project(&settings)?;
        let now = self.host.now();
        {
            let mut last = locked(&self.swept_at);
            if !force && now - *last < SPACE_GAP_MS {
                return Ok(Vec::new());
            }
            *last = now;
        }
        Ok(self.sweep_folders(&repo)?.into_iter().map(Value::Str).collect())
    }

    /// `recoverForChat`: the worktree of a branch is made again.
    fn recover_for_chat(&self, branch: &str) -> Result<Value, Refusal> {
        let (repo, _): (PathBuf, String) = Self::project(&self.host.settings())?;
        let open: Vec<String> = self
            .tasks()?
            .iter()
            .filter(|t| ["running", "needs-approval", "waiting", "queued", "deferred-quota"].contains(&word(t, "status")))
            .map(|t| format!("-{}-", word(t, "id")))
            .collect();
        let busy = |path: &std::path::Path| {
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            open.iter().any(|id| format!("-{name}-").contains(id.as_str())) || self.pool.is_busy(path)
        };
        let answer = |ok: bool, more: Vec<(&str, Value)>| {
            let mut out = vec![("ok", Value::Bool(ok)), ("branch", Value::text(branch))];
            out.extend(more);
            object(out)
        };
        Ok(match self.folders().recover(&repo, branch, &busy) {
            Ok((path, local)) => {
                let path = path.to_string_lossy().into_owned();
                let name = path.rsplit(['/', '\\']).next().unwrap_or_default();
                self.log_cleanup("info", &format!("Recovered worktree {name} ({branch}, asked in chat)."));
                answer(true, vec![("path", Value::text(&path)), ("from", Value::text(if local { "local" } else { "remote" }))])
            }
            Err(why) => answer(false, vec![("reason", Value::Str(why))]),
        })
    }

    /// What `state()` adds to the tasks and the lanes.
    pub(super) fn page_members(&self, here: bool) -> Result<Vec<(String, Value)>, Refusal> {
        let raw = self.host.settings();
        let settings = Settings::from_value(&raw);
        let facts: Facts = self.facts();
        let now = facts.now;
        // The app is asked before any lock is taken.
        let busy = self.host.busy_view();
        let coder = self.host.coder();
        let coder_ready = coder.as_ref().is_some_and(|c| c.ready());
        let coder_models = coder.as_ref().filter(|_| coder_ready).map(|c| c.models()).unwrap_or_default();
        let gemini = coder.as_ref().map(|c| c.has_key("gemini"));
        let free: Vec<&(&str, &str, bool, Option<f64>)> = FREE.iter().filter(|f| coder.as_ref().is_some_and(|c| c.has_key(f.0))).collect();
        if let Some(coder) = coder.as_ref() {
            for service in &free {
                self.sync_free_usage(coder.as_ref(), service.0);
            }
        }
        let inbox_on = yes(&raw, "enabled") && !yes(&raw, "paused");
        let open = in_window(settings.autonomous_hours.as_ref(), now, facts.utc_offset_min);
        let mut out: Vec<(String, Value)> = Vec::new();
        let mut put = |key: &str, value: Value| out.push((key.to_string(), value));
        put("busy", busy);
        put("runHere", Value::Bool(here));
        let repo = word(&raw, "repo");
        if let Some(name) = repo.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().filter(|n| !n.is_empty()) {
            put("project", Value::text(name));
        }
        let detected = crate::tasks::gate::detect_project_checks((!repo.is_empty()).then(|| std::path::Path::new(repo)), cfg!(windows));
        put("detectedCheck", Value::Str(detected.join(" && ")));
        let mut scheduler = locked(&self.scheduler);
        self.change(|st| {
            st.expire_asks(&mut scheduler.lines, now);
            let used = st.used(Day::Today, now);
            put("today", object(vec![("date", Value::Str(day(now))), ("used", Value::number(used))]));
            if crate::tasks::worktree::remove::drive_stopped().is_some() {
                put("cleanupPaused", Value::Bool(true));
            }
            // The relay's and Codex's attempts, from which the app makes the page's reports and hour bands.
            for key in ["relayLog", "relayHealth", "relayHours", "codexLog", "lastFetch", "lastError", "agQuota", "agQuotaWhy", "cleanup"] {
                if let Some(v) = st.member(key).filter(|v| !matches!(v, Value::Null)) {
                    put(key, v.clone());
                }
            }
            if let Some(quota) = st.member("quota").filter(|q| number(q, "until").is_some_and(|u| u > now)) {
                put("quota", quota.clone());
            }
            // The Batch API's open batches and counters, while it is on or has something to show.
            let batch = crate::batch_runner::clean_batch_saved(st.member("batch").unwrap_or(&Value::Null));
            let seen = crate::batch_runner::view(&batch);
            if yes(&raw, "batchApi") || ["open", "batchTokens"].iter().any(|k| number(&seen, k).is_some_and(|n| n > 0.0)) {
                put("batch", seen);
            }
            let limits = limit_rows(st.member("limits"), now);
            if !limits.is_empty() {
                put("limits", Value::Arr(limits));
            }
            let rules = st.step_rules();
            if !rules.is_empty() {
                put("stepRules", Value::Arr(rules.iter().map(|r| r.to_value()).collect()));
            }
            put("models", Value::Arr(pickable(st.member("models"))));
            let cooling = |st: &State, key: &str| -> Vec<(String, Value)> {
                pairs(st.member(key).and_then(|d| d.get("modelUntil"))).iter().filter(|(_, u)| u.as_f64().is_some_and(|u| u > now)).cloned().collect()
            };
            let mut card = vec![("ready", Value::Bool(coder_ready)), ("used", Value::number(st.used(Day::Opencode, now)))];
            let cooldowns = cooling(st, "opencode");
            if !cooldowns.is_empty() {
                card.push(("cooldowns", Value::Obj(cooldowns)));
            }
            if let Some(until) = super::free::all_cooling_until(st, &raw, now) {
                card.insert(2, ("until", Value::number(until)));
            }
            card.push(("models", Value::Arr(coder_models.iter().take(100).map(Value::text).collect())));
            put("opencode", object(card));
            if let Some(ready) = gemini {
                let mut card = vec![("ready", Value::Bool(ready)), ("used", Value::number(st.used(Day::GeminiCode, now)))];
                if let Some(until) = cooling(st, "geminiCode").iter().filter_map(|(_, u)| u.as_f64()).reduce(f64::min) {
                    card.push(("until", Value::number(until)));
                }
                put("geminiCode", object(card));
            }
            let offered = st.tasks().iter().filter(|t| word(t, "runBy") == "gemini-chat" && word(t, "status") == "waiting").count();
            put("geminiChat", object(vec![("used", Value::number(st.used(Day::GeminiChat, now))), ("offered", Value::number(offered as f64))]));
            if !free.is_empty() {
                let rows = free.iter().map(|(id, name, trains, limit)| {
                    let d = st.member("free").and_then(|f| f.get(id));
                    let today = d.filter(|d| word(d, "date") == day(now));
                    let mut row = vec![("id", Value::text(*id)), ("name", Value::text(*name)), ("used", Value::number(today.and_then(|d| number(d, "used")).unwrap_or(0.0)))];
                    if let Some(limit) = today.and_then(|d| number(d, "limit")).or(*limit) {
                        row.push(("limit", Value::number(limit)));
                    }
                    if let Some(until) = d.and_then(|d| number(d, "until")).filter(|u| *u > now) {
                        row.push(("until", Value::number(until)));
                    }
                    row.push(("trainsOnData", Value::Bool(*trains)));
                    object(row)
                });
                put("free", Value::Arr(rows.collect()));
            }
            put("loop", loop_now(st, &raw, inbox_on, used >= settings.daily_cap, now, facts.utc_offset_min));
            Ok(())
        })?;
        if settings.autonomous_hours.as_ref().is_some_and(|h| yes(h, "enabled")) {
            let mut window = vec![("open", Value::Bool(open))];
            if let Some(at) = (!open).then(|| resume_at(settings.autonomous_hours.as_ref(), now, facts.utc_offset_min)).flatten() {
                window.push(("resumeAt", Value::Str(at)));
            }
            put("window", object(window));
        }
        Ok(out)
    }
}

/// The task list of `state()`: newest first, without the diffs and the reports' full text.
pub(super) fn page_tasks(tasks: Vec<Value>) -> Vec<Value> {
    tasks
        .into_iter()
        .rev()
        .map(|t| Value::Obj(members_of(&t).iter().filter(|(k, _)| k != "diff" && k != "researchReport").cloned().collect()))
        .collect()
}

/// `researchBacklog`.
fn backlog(st: &State) -> Value {
    let research = st.member("research");
    let mut by_who: Vec<(String, f64)> = Vec::new();
    let mut lead = Vec::new();
    for t in list(research.and_then(|r| r.get("backlog"))) {
        let who = word(t, "who");
        match by_who.iter_mut().find(|(w, _)| w == who) {
            Some(found) => found.1 += 1.0,
            None => by_who.push((who.to_string(), 1.0)),
        }
        if who == "lead" {
            lead.push(object(vec![("key", Value::text(word(t, "key"))), ("title", Value::text(word(t, "title"))), ("source", Value::text(word(t, "source")))]));
        }
    }
    let made = list(research.and_then(|r| r.get("made"))).len();
    object(vec![("byWho", Value::Obj(by_who.into_iter().map(|(k, n)| (k, Value::number(n))).collect())), ("lead", Value::Arr(lead)), ("made", Value::number(made as f64))])
}

/// `agQuotaSummary`: the last reading, when it is under an hour old.
fn quota_summary(st: &State, now: f64) -> Value {
    let Some(q) = st.member("agQuota").filter(|q| number(q, "at").is_some_and(|at| now - at < 3_600_000.0)) else { return Value::Null };
    let models = list(q.get("models"));
    let left = models.iter().filter_map(|m| number(m, "left")).fold(0.0, f64::max);
    let mut out = vec![("left", Value::number(left))];
    let resets = models.iter().filter(|m| number(m, "left").is_some_and(|l| l <= 0.0)).filter_map(|m| number(m, "resetAt")).filter(|r| *r != 0.0);
    if let Some(at) = resets.reduce(f64::min).filter(|_| left <= 0.0) {
        out.push(("resetAt", Value::number(at)));
    }
    object(out)
}

/// `quotaMoves`.
fn moves(st: &State) -> Value {
    let mut moved: Vec<(f64, Value)> = st
        .tasks()
        .iter()
        .filter(|t| !["done", "partial", "failed", "skipped", "declined", "rejected"].contains(&word(t, "status")))
        .filter_map(|t| {
            let m = t.get("movedFrom")?;
            Some((number(m, "at").unwrap_or(0.0), object(vec![("from", Value::text(word(m, "from"))), ("to", Value::text(word(t, "runBy")))])))
        })
        .collect();
    moved.sort_by(|a, b| b.0.total_cmp(&a.0));
    Value::Arr(moved.into_iter().take(40).map(|m| m.1).collect())
}

/// `loopState` (work-loop.ts).
fn loop_now(st: &State, raw: &Value, inbox_on: bool, capped: bool, now: f64, offset_min: i32) -> Value {
    let state = |s: &str| object(vec![("state", Value::text(s))]);
    if matches!(raw.get("loop"), Some(Value::Bool(false))) || !inbox_on {
        return state("off");
    }
    let mut reasons: Vec<(&str, f64)> = Vec::new();
    if let Some(until) = st.member("quota").and_then(|q| number(q, "until")).filter(|u| *u > now) {
        reasons.push(("quota", until));
    }
    let ends: Vec<f64> = ["opus", "sonnet", "flash"].iter().map(|f| st.member("familyUntil").and_then(|u| number(u, f)).unwrap_or(0.0)).collect();
    if ends.iter().all(|u| *u > now) {
        reasons.push(("models", ends.iter().copied().fold(f64::INFINITY, f64::min)));
    }
    if capped {
        let local = now + f64::from(offset_min) * 60_000.0;
        reasons.push(("cap", (local / 86_400_000.0).floor() * 86_400_000.0 + 86_400_000.0 - f64::from(offset_min) * 60_000.0));
    }
    let Some((why, until)) = reasons.into_iter().reduce(|a, b| if b.1 > a.1 { b } else { a }) else { return state("running") };
    object(vec![("state", Value::text("paused")), ("until", Value::number(until)), ("why", Value::text(why))])
}

/// When the work hours open next, as the page shows it: `08:00`, or `Sun 08:00` on another day.
fn resume_at(schedule: Option<&Value>, now: f64, offset_min: i32) -> Option<String> {
    let start = (now / 60_000.0).floor() as i64;
    let local = |minute: i64| minute + i64::from(offset_min);
    let at = (start + 1..start + 9 * 1440).find(|m| in_window(schedule, *m as f64 * 60_000.0, offset_min))?;
    let (day_of, minute) = (local(at).div_euclid(1440), local(at).rem_euclid(1440));
    let time = format!("{:02}:{:02}", minute / 60, minute % 60);
    // 1.1.1970 was a Thursday.
    let weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][(day_of + 4).rem_euclid(7) as usize];
    Some(if day_of == local(start).div_euclid(1440) { time } else { format!("{weekday} {time}") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_paid_word_is_whole() {
        for (name, is) in [("Claude (uses credits)", true), ("Pay-as-you-go Opus", true), ("Paidmodel", false), ("Gemini Flash", false)] {
            assert_eq!(paid(name), is, "{name}");
        }
    }

    #[test]
    fn the_next_opening_names_another_day() {
        // Sunday 2026-12-27 10:00 UTC; the window is 23:00-08:00 every day.
        let hours = Value::parse(r#"{"enabled":true,"from":"23:00","to":"08:00"}"#).unwrap();
        let now = 1_798_365_600_000.0;
        assert_eq!(resume_at(Some(&hours), now, 0).as_deref(), Some("23:00"));
        let monday = Value::parse(r#"{"enabled":true,"rows":[{"days":[1],"from":"09:00","to":"10:00"}]}"#).unwrap();
        assert_eq!(resume_at(Some(&monday), now, 0).as_deref(), Some("Mon 09:00"));
    }
}
