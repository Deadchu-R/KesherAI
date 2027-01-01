//! `GeminiBatches.entries` (packages/core/src/gemini-batch.ts, R336): every item of every kind, in list order —
//! designs, research, deep research, code. The design queue is the ported `buildDesignQueue` (design_queue.rs); the
//! research and code queues come in as the sources already read. Library only, nothing wired.

use crate::design_queue::{self, Board, Proposal, Task};
use crate::gemini_batch::GEMINI_BATCH_LIST_MAX;
use crate::gemini_batch_2::Entry;
use crate::tasks::task_file;

/// The slow sources one press reads (the inbox, the proposals and the boards).
pub struct Source<'a> {
    pub tasks: &'a [Task],
    pub proposals: &'a [Proposal],
    pub boards: Option<&'a [Board]>,
}

/// One research prompt the reader offers (`BatchResearchSource.items`).
#[derive(Debug, Clone, PartialEq)]
pub struct ResearchItem {
    pub id: i64,
    pub title: String,
    pub category: String,
    pub deep: bool,
    pub prompt: String,
    /// When the source itself knows it was sent (ms); `None` when not sent.
    pub sent_at: Option<f64>,
}

/// The research prompts not sent yet (normal and deep), as the reader offers them.
pub struct ResearchSource {
    pub items: Vec<ResearchItem>,
    pub context: String,
    pub rule: String,
}

/// A task's category: the user's own pick, else the number its title starts with, else the file's, else the guess
/// (shared `categoryOf`).
fn category_of(t: &Task) -> String {
    let own = t.category.as_deref().filter(|c| task_file::is_category(c));
    if let Some(own) = own.filter(|_| t.category_manual) {
        return own.to_owned();
    }
    task_file::category_from_title(&t.title)
        .map(str::to_owned)
        .or_else(|| own.map(str::to_owned))
        .unwrap_or_else(|| task_file::classify_category(&t.title, t.source.as_deref().unwrap_or(""), t.goal.as_deref().unwrap_or("")).to_owned())
}

/// `new Date(ms).toISOString()`, for any ms (the base `date::iso` clamps negatives to the epoch).
fn iso_ms(ms: f64) -> String {
    let ms = ms as i64;
    let (days, rest) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60, rest % 1000)
}

/// Every item of every kind, in list order: designs, research, deep research, code. `research` is `None` when the PC
/// has no research source; `codes` is the Gemini code queue (empty when there is none).
pub fn collect_entries(src: &Source<'_>, research: Option<&ResearchSource>, codes: &[design_queue::Item]) -> Vec<Entry> {
    let (designs, _) = design_queue::build_design_queue(&design_queue::Input {
        tasks: src.tasks,
        proposals: src.proposals,
        boards: src.boards,
        leaks: &|_| false,
        done: &[],
        limit: GEMINI_BATCH_LIST_MAX,
        rules: &|| String::new(),
    });
    let cat: std::collections::HashMap<&str, String> = src.tasks.iter().map(|t| (t.id.as_str(), t.category.clone().unwrap_or_else(|| category_of(t)))).collect();
    let mut out = Vec::new();
    for i in &designs {
        out.push(Entry {
            kind: "design".into(),
            id: i.id.clone(),
            title: i.title.clone(),
            prompt: i.prompt.clone(),
            category: if i.id.starts_with(design_queue::REVISION_PREFIX) {
                "rev".into()
            } else {
                cat.get(i.id.as_str()).cloned().unwrap_or_default()
            },
            sent_at: None,
        });
    }
    if let Some(research) = research {
        for deep in [false, true] {
            for r in &research.items {
                if r.deep != deep {
                    continue;
                }
                let sent_at = r.sent_at.filter(|ms| *ms != 0.0 && ms.is_finite()).map(iso_ms);
                out.push(Entry {
                    kind: if deep { "deep" } else { "research" }.into(),
                    id: r.id.to_string(),
                    title: r.title.clone(),
                    prompt: r.prompt.clone(),
                    category: r.category.clone(),
                    sent_at,
                });
            }
        }
    }
    for c in codes.iter().take(GEMINI_BATCH_LIST_MAX) {
        let base = c.id.strip_suffix("-r2").unwrap_or(&c.id);
        out.push(Entry {
            kind: "code".into(),
            id: c.id.clone(),
            title: c.title.clone(),
            prompt: c.prompt.clone(),
            category: cat.get(base).cloned().unwrap_or_default(),
            sent_at: None,
        });
    }
    out
}
