//! `GeminiReader`'s saving of one research answer (`saveResearch`, `submitted`, `saveSubmitted`,
//! `adoptInboxTasks`). Library only: nothing calls it yet.

use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use kesher_base::js;
use kesher_base::json::Value;

use crate::gemini_reader_2::{chat_kind, has_prefix, strip, MAX_WAITING_PROMPTS};
use crate::gemini_reader_4::{hash_text, scrub};
use crate::gate_plan::AskJson;
use crate::gemini_reader_5::{split_tasks, top_links};
use crate::gemini_reader_6::{add_to_work_list, log_entry, research_file_text, submission_tasks, submission_text, task_line, Asked, SaveVia, Submission};
use crate::gemini_reader_refill::RefillStore;
use crate::gemini_reader_repair::Layout;
use crate::gemini_reader_state::{field, queue_value, set, GeminiReader};
use crate::hash::sha256;
use crate::research_adopt::{inbox_id_of, inbox_ref, needing_prompt, AdoptTask};
use crate::research_close::{close_in_queue, request_for_report, OpenRequest};
use crate::research_queue;
use crate::research_refill::{day_of, NEXT_REF};
use crate::research_tasks::{prompt_id_of, report_parts, report_tasks, ReportTask};
use crate::tasks::state::slug_of;
use crate::tasks::task_file::{classify_category, CATEGORIES};

/// The most tasks taken from one report (`MAX_TASKS`).
const MAX_TASKS: usize = 12;

/// What saving needs beyond the refill.
pub trait SaveStore: RefillStore {
    /// Adds text at a file's end, making it first.
    fn append(&mut self, path: &Path, text: &str) -> Result<(), String>;
    /// Adds the finished item to the inbox.
    fn record(&mut self, title: &str, summary: &str, source: Option<&str>) -> Result<(), String>;
    /// The local model that splits a report with no task lines, when one is there.
    fn ask(&self) -> Option<&dyn AskJson> {
        None
    }
    /// A submitted research was saved (the caller's notification).
    fn research_saved(&mut self, _title: &str, _tasks: usize) {}
    /// The inbox's research tasks; `None` when no inbox is wired.
    fn inbox_research(&mut self) -> Option<Result<Vec<AdoptTask>, String>> {
        None
    }
    /// Takes an inbox task off its queue; a failure is ignored.
    fn close_inbox_task(&mut self, _id: &str, _note: &str) {}
}

/// A research result sent through the connector (`ResearchSubmission`, already checked).
pub struct Sent {
    pub title: String,
    pub research_id: Option<String>,
    pub body: Submission,
}

/// What a connector's report brings with it.
struct Given {
    tasks: Vec<(String, String, &'static str)>,
    raw: Vec<ReportTask>,
    links: Vec<String>,
    research_id: Option<String>,
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn cut(s: &str, max: usize) -> String {
    js::head(s, max).to_owned()
}

fn list(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

fn last(mut v: Vec<Value>, max: usize) -> Value {
    Value::Arr(v.split_off(v.len().saturating_sub(max)))
}

/// The title without a leading "KesherAI#7".
fn without_id(title: &str) -> &str {
    let Some(rest) = title.get(..9).filter(|p| p.eq_ignore_ascii_case("kesherai#")).map(|_| &title[9..]) else { return title };
    let after = rest.trim_start_matches(|c: char| c.is_ascii_digit());
    if after.len() == rest.len() {
        return title;
    }
    after.trim_start_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

impl<S: SaveStore> GeminiReader<S> {
    fn saved_request(&self, key: &str) -> Option<Value> {
        field(&self.saved, "requests")?.get(key).cloned()
    }

    /// Changes one request in place.
    fn edit_request(&mut self, key: &str, edit: impl FnOnce(&mut Vec<(String, Value)>)) {
        let mut requests = self.members("requests");
        if let Some((_, Value::Obj(r))) = requests.iter_mut().find(|(k, _)| k == key) {
            edit(r);
            set(&mut self.saved, "requests", Value::Obj(requests));
        }
    }

    /// Saves one research answer: its file, log entry, tasks and request. The title.
    pub fn save_research(&mut self, chat_title: &str, body: &str, stop: &AtomicBool, read_by_agent: bool) -> Result<String, String> {
        self.save_one(chat_title, body, stop, read_by_agent, None)
    }

    fn save_one(&mut self, chat_title: &str, body: &str, stop: &AtomicBool, read_by_agent: bool, given: Option<Given>) -> Result<String, String> {
        let s = self.settings();
        // The request this report answers: the id in its title first, then the connector's research_id, else its topic.
        let id_in_title = chat_kind(chat_title, &s.prefix, s.plan_on, &s.plan_prefix).and_then(|k| k.id).map(u64::from);
        let mut key = id_in_title.map(|i| i.to_string()).filter(|k| self.saved_request(k).is_some());
        if key.is_none() {
            let open: Vec<(String, OpenRequest)> = self
                .members("requests")
                .iter()
                .map(|(k, r)| (k.clone(), OpenRequest { id: r.get("id").and_then(Value::as_f64).unwrap_or_default() as u64, kind: text(r, "kind").to_owned(), title: text(r, "title").to_owned(), topic: text(r, "topic").to_owned(), status: text(r, "status").to_owned() }))
                .collect();
            let research_id = given.as_ref().and_then(|g| g.research_id.as_deref());
            key = request_for_report(&open, chat_title, research_id).map(|r| r.id.to_string());
        }
        let req = key.as_deref().and_then(|k| self.saved_request(k));
        let req_id = req.as_ref().and_then(|r| r.get("id")).and_then(Value::as_f64).map(|x| x as u64).or(id_in_title);
        // The title without its prefix or id; a bare "KesherAI#7" takes the topic the prompt was made for.
        let shown = if req_id.is_some() {
            without_id(&strip(chat_title)).to_owned()
        } else if has_prefix(chat_title, &s.prefix) {
            let skip = js::len(&strip(&s.prefix));
            let all = strip(chat_title);
            all[js::head(&all, skip).len()..].to_owned()
        } else {
            chat_title.to_owned()
        };
        let mut title = strip(&shown);
        if title.is_empty() {
            title = req.as_ref().map(|r| text(r, "topic")).filter(|t| !t.is_empty()).unwrap_or(chat_title).to_owned();
        }
        let date = day_of(self.store.now());
        let (dir, repo) = self.target();
        let lay = Layout::new(&dir, repo);
        // A Hebrew-only title has no letters for a slug: a short hash of it names the file instead.
        let slug = slug_of(&title);
        let base = format!("gemini-{date}-{}", if slug == "task" { hash_text(&title)[..6].to_owned() } else { slug });
        // A second answer the same day gets its own file, never over the first.
        let mut name = format!("{base}.md");
        let mut n = 2;
        while n < 100 && self.store.exists(&lay.research.join(&name)) {
            name = format!("{base}-{n}.md");
            n += 1;
        }
        let via = || match (&given, read_by_agent) {
            (Some(_), _) => Some(SaveVia::Connector),
            (None, true) => Some(SaveVia::ReaderAgent),
            (None, false) => None,
        };
        self.store.write(&lay.research.join(&name), &research_file_text(&title, &date, body, via()))?;
        let file = lay.rel(&name);
        // The report's own task lines first; the local model splits the text only when it has none.
        let own: Vec<ReportTask> = match &given {
            Some(g) => g.raw.clone(),
            None => report_tasks(&report_parts(body).report).into_iter().take(MAX_TASKS * 2).collect(),
        };
        let tasks: Vec<(String, String, String)> = match &given {
            Some(g) => g.tasks.iter().map(|(t, size, c)| (t.clone(), size.clone(), (*c).to_owned())).collect(),
            None if !own.is_empty() => own
                .iter()
                .map(|t| {
                    let done = if t.check.is_empty() { String::new() } else { format!(" (done when: {})", t.check) };
                    (cut(&scrub(&format!("{}{done}", t.title)), 400), t.size.clone(), "from Gemini".to_owned())
                })
                .collect(),
            None => self.store.ask().map(|ask| split_tasks(ask, &title, body, stop).into_iter().map(|t| (t.title, t.size.to_owned(), t.category)).collect()).unwrap_or_default(),
        };
        let links = given.as_ref().map_or_else(|| top_links(body, 5), |g| g.links.clone());
        let asked = req_id.map(|id| Asked { id, reference: req.as_ref().map(|r| text(r, "ref")).filter(|r| !r.is_empty()) });
        self.store.append(&lay.log, &log_entry(&title, &date, &file, &links, tasks.len(), asked, via()))?;
        if !tasks.is_empty() {
            let work = self.store.read(&lay.work_list).unwrap_or_default();
            let id = req_id.map(|i| format!("KesherAI#{i}"));
            let lines: Vec<String> = tasks.iter().map(|(t, size, category)| task_line(size, t, category, &date, &file, id.as_deref())).collect();
            self.store.write(&lay.work_list, &add_to_work_list(&work, &lines))?;
        }
        let count = tasks.len();
        let some = if count == 0 { String::new() } else { format!(" ({})", cut(&tasks.iter().take(3).map(|t| t.0.as_str()).collect::<Vec<_>>().join("; "), 300)) };
        let summary = format!("{title}: saved to {file}; {count} task{}{some}.", if count == 1 { "" } else { "s" });
        let source = file.strip_prefix("docs/research/").is_some_and(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_alphanumeric() || b"_./-".contains(&b))).then_some(file.as_str());
        if let Err(e) = self.store.record(&format!("Gemini research: {title}"), &summary, source) {
            self.store.log(&format!("inbox item failed: {e}"));
        }
        // Every report turns into runnable inbox work: its own task lines, else the model's split.
        let queued = if own.is_empty() { tasks.iter().map(|(t, size, _)| ReportTask { size: size.clone(), title: cut(t, 300), check: String::new() }).collect() } else { own };
        let category = req.as_ref().map(|r| match Some(text(r, "category")).filter(|c| CATEGORIES.contains(c)) {
            Some(c) => c.to_owned(),
            None => classify_category(text(r, "topic"), text(r, "ref"), "").to_owned(),
        });
        if let Err(e) = self.queue_tasks(&name[..name.len() - 3], &title, &file, &queued, category.as_deref()) {
            self.store.log(&format!("inbox tasks failed: {e}"));
        }
        if let Some(key) = key.as_deref().filter(|_| req.is_some()) {
            let now = self.store.now();
            self.edit_request(key, |r| {
                set(r, "status", Value::text("done"));
                set(r, "file", Value::text(file.clone()));
                set(r, "doneAt", Value::number(now));
            });
            // Its lease ends with its report.
            if let (Some(q), Some(id)) = (field(&self.saved, "queue"), req.as_ref().and_then(|r| r.get("id")).and_then(Value::as_f64)) {
                let next = queue_value(&close_in_queue(&research_queue::clean(q), id as u64));
                set(&mut self.saved, "queue", next);
            }
        }
        let mut result = Vec::new();
        if let Some(id) = req_id {
            result.push(("reqId".to_owned(), Value::number(id as f64)));
        }
        result.push(("title".to_owned(), Value::text(title.clone())));
        result.push(("at".to_owned(), Value::number(self.store.now())));
        result.push(("file".to_owned(), Value::text(file)));
        result.push(("tasks".to_owned(), Value::number(count as f64)));
        let mut results = list(field(&self.saved, "results"));
        results.push(Value::Obj(result));
        set(&mut self.saved, "results", last(results, 10));
        self.store.agents_changed();
        Ok(title)
    }

    /// A research result from the connector; one delivered before is not saved again. `&mut self` keeps it one at a time.
    pub fn submitted(&mut self, sub: &Sent) -> Result<Value, String> {
        let done = self.save_submitted(sub)?;
        self.store.agents_changed();
        Ok(done)
    }

    fn save_submitted(&mut self, sub: &Sent) -> Result<Value, String> {
        self.load();
        let key = sha256(format!("{}\n{}", sub.title.to_lowercase(), sub.body.report_markdown).as_bytes());
        let answer = |saved: bool, title: &str| vec![("saved".to_owned(), Value::Bool(saved)), ("title".to_owned(), Value::text(title))];
        let mut keys = list(field(&self.saved, "submitted"));
        if keys.contains(&Value::text(key.clone())) {
            return Ok(Value::Obj(answer(false, &sub.title)));
        }
        let tasks = submission_tasks(&sub.body);
        let count = tasks.len();
        let given = Given {
            tasks,
            raw: sub.body.tasks.iter().map(|(size, task, done)| ReportTask { size: size.clone(), title: cut(&scrub(task), 300), check: cut(&scrub(done.as_deref().unwrap_or_default()), 300) }).collect(),
            links: sub.body.sources.iter().take(5).map(|(_, url)| url.clone()).collect(),
            research_id: sub.research_id.clone().filter(|i| !i.is_empty()),
        };
        let title = self.save_one(&scrub(&sub.title), &submission_text(&sub.body), &AtomicBool::new(false), false, Some(given))?;
        let file = list(field(&self.saved, "results")).last().and_then(|r| r.get("file")).and_then(Value::as_str).filter(|f| !f.is_empty()).map(str::to_owned);
        // The prompt this answers: by research_id, else by the "KesherAI#<n>" its title starts with.
        let by_id = sub.research_id.as_deref().filter(|i| (1..=9).contains(&i.len()) && i.bytes().all(|b| b.is_ascii_digit()));
        let req_key = by_id.filter(|k| self.saved_request(k).is_some()).map(str::to_owned).or_else(|| prompt_id_of(&sub.title).map(|i| i.to_string()).filter(|k| self.saved_request(k).is_some()));
        let mut next_topics = false;
        if let Some(req_key) = &req_key {
            let now = self.store.now();
            self.edit_request(req_key, |r| {
                if field(r, "status").and_then(Value::as_str) != Some("done") {
                    set(r, "status", Value::text("done"));
                    set(r, "doneAt", Value::number(now));
                    if let Some(file) = &file {
                        set(r, "file", Value::text(file.clone()));
                    }
                }
                // The reader stays the backup but does not save the chat's copy again.
                set(r, "connectorAt", Value::number(now));
                next_topics = field(r, "ref").and_then(Value::as_str) == Some(NEXT_REF);
            });
        }
        // A "what to research next" report: its tasks are the next research topics.
        if next_topics {
            let state = self.refill_state();
            let mut next: Vec<Value> = state.next.iter().map(|t| Value::text(t.clone())).collect();
            next.extend(sub.body.tasks.iter().map(|(_, task, _)| cut(&scrub(task), 300)).filter(|t| !t.is_empty()).map(Value::text));
            let next = last(next, 20);
            let mut refill = match field(&self.saved, "refill") {
                Some(Value::Obj(o)) => o.clone(),
                _ => vec![("on".to_owned(), Value::Bool(state.on)), ("day".to_owned(), Value::text(state.day)), ("addedToday".to_owned(), Value::number(state.added_today))],
            };
            set(&mut refill, "next", next);
            set(&mut self.saved, "refill", Value::Obj(refill));
        }
        keys = list(field(&self.saved, "submitted"));
        keys.push(Value::text(key));
        set(&mut self.saved, "submitted", last(keys, 100));
        let before = field(&self.saved, "connector").and_then(|c| c.get("count")).and_then(Value::as_f64).unwrap_or(0.0);
        let connector = vec![("lastAt".to_owned(), Value::number(self.store.now())), ("count".to_owned(), Value::number(before + 1.0)), ("lastTitle".to_owned(), Value::text(title.clone()))];
        set(&mut self.saved, "connector", Value::Obj(connector));
        self.save()?;
        self.store.research_saved(&title, count);
        self.store.log(&format!("gemini connector: saved a research ({count} tasks)"));
        // Right after a submission the queue may be low: refill now.
        if let Err(e) = self.refill() {
            self.store.log(&format!("research refill failed: {e}"));
        }
        let mut done = answer(true, &title);
        if let Some(file) = file {
            done.push(("file".to_owned(), Value::text(file)));
        }
        Ok(Value::Obj(done))
    }

    /// Makes a prompt for every waiting inbox research task that has none, and takes a task off the queue once its
    /// prompt was sent by hand. Never fails: a failing inbox leaves the prompts as they are.
    pub fn adopt_inbox_tasks(&mut self) {
        let Some(tasks) = self.store.inbox_research() else { return };
        if let Err(e) = tasks.and_then(|t| self.adopt(&t)) {
            self.store.log(&format!("research prompts for inbox tasks: {e}"));
        }
    }

    fn adopt(&mut self, tasks: &[AdoptTask]) -> Result<(), String> {
        let mut linked: Vec<(String, Value)> = Vec::new();
        for (_, r) in self.members("requests") {
            if let Some(id) = inbox_id_of(r.get("ref").and_then(Value::as_str)).filter(|i| !i.is_empty()).map(str::to_owned) {
                set(&mut linked, &id, r);
            }
        }
        let known: HashSet<String> = linked.iter().map(|(id, _)| id.clone()).collect();
        for t in needing_prompt(tasks, &known) {
            if self.asked_count() >= MAX_WAITING_PROMPTS {
                break;
            }
            // Same privacy scan as the refill: such a title makes no prompt (the task stays in the inbox).
            if self.leaks(&t.title) {
                continue;
            }
            self.make_prompt(&Value::Obj(vec![("topic".to_owned(), Value::text(t.title.clone())), ("ref".to_owned(), Value::text(inbox_ref(&t.id)))]))?;
        }
        let chats = self.chat_records();
        for t in tasks {
            if let Some(r) = field(&linked, &t.id) {
                if self.status_of(r, &chats) != "not-sent" {
                    let note = format!("Sent to Gemini by hand as KesherAI#{}.", r.get("id").and_then(Value::as_f64).unwrap_or_default());
                    self.store.close_inbox_task(&t.id, &note);
                }
            }
        }
        Ok(())
    }
}
