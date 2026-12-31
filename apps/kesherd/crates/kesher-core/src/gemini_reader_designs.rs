//! `GeminiReader`'s design boards, batch answers and plan (`designIncomingDir`, `saveDesign`, `markAgentDone`,
//! `saveBatch`, `savePlan`). Library only: nothing calls it yet.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use kesher_base::js;
use kesher_base::json::Value;

use crate::gate_plan::AskJson;
use crate::gemini_mega::design_boards;
use crate::gemini_reader_2::{chat_kind, strip};
use crate::gemini_reader_4::{hash_text, scrub};
use crate::gemini_reader_5::plan_items;
use crate::gemini_reader_6::plan_file_text;
use crate::gemini_reader_repair::Layout;
use crate::gemini_reader_save::SaveStore;
use crate::gemini_reader_state::{field, queue_value, set, GeminiReader};
use crate::research_adopt::{self, split_batch, split_batch_with_model, BatchItem};
use crate::research_notify::{design_note, Lang};
use crate::research_queue::{self, apply, order, Event, Kind};
use crate::research_refill::day_of;

const MIN_TEXT: usize = 200;
const MAX_TEXT: usize = 60_000;

/// What the boards, batches and plan need beyond saving.
pub trait DesignStore: SaveStore {
    /// Writes a new file (making its folder); `Ok(false)` when the name exists.
    fn create(&mut self, path: &Path, text: &str) -> Result<bool, String>;
    /// Shows a note to the person.
    fn notify_design(&mut self, title: &str, body: &str, path: &str);
    /// The chosen interface language.
    fn lang(&self) -> Option<Lang> {
        None
    }
    /// The processor's small model, for a batch answer without headings.
    fn batch_ask(&mut self) -> Option<Box<research_adopt::AskJson<'static>>> {
        None
    }
    /// The model that orders a plan, and whether it is the processor's.
    fn plan_ask(&self) -> Option<(&dyn AskJson, bool)> {
        None
    }
}

/// What a batch answer gave.
#[derive(Debug, PartialEq, Eq)]
pub struct Batch {
    pub made: Vec<String>,
    /// No headings and no model now: read again later.
    pub later: bool,
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

impl<S: DesignStore> GeminiReader<S> {
    fn tell(&mut self, title: &str, body: &str, path: &str) {
        if self.settings().notify_on {
            self.store.notify_design(title, body, path);
        }
    }

    /// Where design boards from Gemini go.
    pub fn design_incoming_dir(&self) -> PathBuf {
        let (dir, repo) = self.target();
        if repo {
            dir.join("tools").join("design").join("incoming")
        } else {
            dir.join("design-incoming")
        }
    }

    /// Saves a design answer's HTML boards, never over an existing file. How many.
    pub fn save_design(&mut self, title: &str, report: &str) -> Result<usize, String> {
        let dir = self.design_incoming_dir();
        let (mut saved, mut partial, mut skipped) = (0, 0, 0);
        for b in design_boards(report) {
            // A board's name is a plain file name; anything else is not written.
            if b.too_big || b.slug.contains(['/', '\\']) {
                skipped += 1;
                continue;
            }
            let ext = if b.partial { ".PARTIAL.html" } else { ".html" };
            for n in 1..1000 {
                let number = if n > 1 { format!("-{n}") } else { String::new() };
                if self.store.create(&dir.join(format!("{}{number}{ext}", b.slug)), &scrub(&b.html))? {
                    break;
                }
            }
            saved += 1;
            partial += usize::from(b.partial);
        }
        self.store.log(&format!("design boards from Gemini: {saved} saved ({partial} partial), {skipped} too big"));
        let note = design_note(self.store.lang(), title, saved as i64, partial as i64, skipped as i64);
        self.tell(&note.title, &note.body, note.path);
        Ok(saved)
    }

    /// A research agent finished a prompt: the queue records it.
    pub fn mark_agent_done(&mut self, agent: &str, id: u64, title: &str) {
        let waiting = self.waiting_prompts();
        let now = self.store.now();
        let left = |q: &research_queue::Queue| order(q, &waiting).into_iter().filter(|w| w.id != id && !q.paused.contains(&w.id) && q.leases.get(&w.id.to_string()).is_none_or(|l| l.until <= now)).count();
        let letter = if matches!(agent.as_bytes(), [b'A'..=b'H']) { agent } else { "?" };
        let event = Event { kind: Kind::Done, agent: letter.to_owned(), at: now, id: Some(id.to_string()), title: Some(title.to_owned()), until: None };
        let (queue, notes) = apply(&self.queue_state(), &[event], &left);
        set(&mut self.saved, "queue", queue_value(&queue));
        for n in notes {
            self.tell(&n.title, &n.body, &n.path);
        }
    }

    /// Saves each research of a batch answer.
    pub fn save_batch(&mut self, ids: &[u64], answer: &str, stop: &AtomicBool, run_reports: &mut HashSet<String>) -> Result<Batch, String> {
        let requests = self.members("requests");
        let items: Vec<BatchItem> = ids
            .iter()
            .map(|id| {
                let r = field(&requests, &id.to_string());
                let title = r.and_then(|r| r.get("title")).and_then(Value::as_str).map_or_else(|| format!("KesherAI#{id}"), str::to_owned);
                BatchItem { id: *id as i64, title, topic: r.map(|r| text(r, "topic")).unwrap_or_default().to_owned() }
            })
            .collect();
        let exact = split_batch(answer, &items);
        let has_exact = exact.is_some();
        let sections = match exact {
            Some(sections) => sections,
            None => {
                let Some(mut ask) = self.store.batch_ask() else {
                    self.store.log(&format!("batch of {}: no headings and no CPU model now; read again later", items.len()));
                    return Ok(Batch { made: Vec::new(), later: true });
                };
                split_batch_with_model(&mut *ask, answer, &items, &|| stop.load(Ordering::Relaxed))
            }
        };
        let mut made = Vec::new();
        for sec in &sections {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            if self.members("requests").iter().any(|(k, r)| *k == sec.id.to_string() && text(r, "status") == "done") {
                continue;
            }
            let hash = hash_text(&strip(&scrub(&sec.text)));
            let mut hashes = match field(&self.saved, "reportHashes") {
                Some(Value::Arr(a)) => a.clone(),
                _ => Vec::new(),
            };
            if js::len(&sec.text) < MIN_TEXT || run_reports.contains(&hash) || hashes.contains(&Value::text(hash.clone())) {
                continue;
            }
            let page = format!("You said\n{}\nGemini said\n{}", sec.title, sec.text);
            made.push(self.save_research(&sec.title, js::head(&page, MAX_TEXT), stop, false)?);
            hashes.push(Value::text(hash.clone()));
            run_reports.insert(hash);
            set(&mut self.saved, "reportHashes", Value::Arr(hashes.split_off(hashes.len().saturating_sub(20))));
        }
        self.store.log(&format!("batch of {}: {} sections found{}, {} saved", items.len(), sections.len(), if has_exact { "" } else { " (CPU model)" }, made.len()));
        Ok(Batch { made, later: false })
    }

    /// Writes a plan chat's proposal as the suggestions file. A short line, or `None` when nothing was made.
    pub fn save_plan(&mut self, chat_title: &str, body: &str, stop: &AtomicBool) -> Result<Option<String>, String> {
        let Some((ask, cpu)) = self.store.plan_ask() else { return Ok(None) };
        let items = plan_items(ask, chat_title, body, stop);
        if items.is_empty() {
            return Ok(None);
        }
        let now = self.store.now();
        let (dir, repo) = self.target();
        let plan = Layout::new(&dir, repo).plan;
        // Overwritten each time; WORK_LIST.md is never touched here.
        self.store.write(&plan, &plan_file_text(&day_of(now), chat_title, cpu, &items))?;
        let file = plan.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let s = self.settings();
        if let Some(id) = chat_kind(chat_title, &s.prefix, s.plan_on, &s.plan_prefix).and_then(|k| k.id) {
            let mut requests = self.members("requests");
            if let Some((_, Value::Obj(r))) = requests.iter_mut().find(|(k, _)| *k == id.to_string()) {
                set(r, "status", Value::text("done"));
                set(r, "file", Value::text(file.clone()));
                set(&mut self.saved, "requests", Value::Obj(requests));
            }
        }
        let note = vec![
            ("title".to_owned(), Value::text(chat_title)),
            ("at".to_owned(), Value::number(now)),
            ("file".to_owned(), Value::text(file)),
            ("model".to_owned(), Value::text(if cpu { "cpu" } else { "gpu" })),
            ("items".to_owned(), Value::number(items.len() as f64)),
        ];
        set(&mut self.saved, "plan", Value::Obj(note));
        Ok(Some(format!("plan: {} items", items.len())))
    }
}
