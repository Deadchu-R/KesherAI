//! The entries offered by the Gemini batch sources, in list order.

use std::collections::HashMap;

use crate::design_queue::{self, Board, Proposal, Task, REVISION_PREFIX};
use crate::gemini_batch::GEMINI_BATCH_LIST_MAX;
use crate::gemini_batch_2::Entry;
use crate::json::Value;
use crate::local_time;
use crate::research_queue::PromptItem;
use crate::tasks::task_file::classify_category;

/// A research prompt with the batch source's category and sent mark.
pub struct ResearchItem {
    pub prompt: PromptItem,
    pub category: String,
    /// Normal research is false, deep research is true. A missing or non-boolean flag offers no entry.
    pub deep: Option<bool>,
    /// The source's sent mark in Unix milliseconds.
    pub sent_at: Option<f64>,
}

fn sent_time(ms: f64) -> Result<Option<String>, &'static str> {
    if ms == 0.0 || ms.is_nan() {
        return Ok(None);
    }
    if ms.abs() > 8.64e15 {
        return Err("Invalid time value");
    }
    let iso = local_time::iso(ms.trunc());
    // Positive years past 9999 use a sign and six digits in Date.toISOString().
    if ms >= 0.0 && iso.len() > 24 {
        let (year, rest) = iso.split_once('-').expect("ISO date has a month");
        return Ok(Some(format!("+{year:0>6}-{rest}")));
    }
    Ok(Some(iso))
}

/// Collect designs, normal research, deep research, and code in that order.
///
/// Research takes the queue's text ids and code takes the objects produced by the code queue.
/// An unavailable optional queue is passed as an empty slice.
/// Returns an error when an offered research item has a sent mark outside JavaScript's date range.
/// A code item whose id cannot be used for the category lookup also returns an error.
pub fn entries(
    tasks: &[Task],
    proposals: &[Proposal],
    boards: Option<&[Board]>,
    research: &[ResearchItem],
    codes: &[Value],
) -> Result<Vec<Entry>, &'static str> {
    let (designs, _) = design_queue::build_design_queue(&design_queue::Input {
        tasks,
        proposals,
        boards,
        leaks: &|_| false,
        done: &[],
        limit: GEMINI_BATCH_LIST_MAX,
        rules: &String::new,
    });
    let categories: HashMap<_, _> = tasks.iter().map(|task| {
        let category = task.category.as_deref().unwrap_or_else(|| {
            classify_category(&task.title, task.source.as_deref().unwrap_or(""), task.goal.as_deref().unwrap_or(""))
        });
        (task.id.as_str(), category)
    }).collect();
    let category = |id: &str| categories.get(id).copied().unwrap_or("");

    let mut out = Vec::new();
    for design in designs {
        out.push(Entry {
            kind: "design".into(),
            category: if design.id.starts_with(REVISION_PREFIX) { "rev" } else { category(design.id.as_str()) }.into(),
            id: design.id,
            title: design.title,
            prompt: design.prompt,
            sent_at: None,
        });
    }
    for (deep, kind) in [(false, "research"), (true, "deep")] {
        for item in research.iter().filter(|item| item.deep == Some(deep)) {
            out.push(Entry {
                kind: kind.into(),
                id: item.prompt.id.clone(),
                title: item.prompt.title.clone(),
                prompt: item.prompt.prompt.clone(),
                category: item.category.clone(),
                sent_at: sent_time(item.sent_at.unwrap_or_default())?,
            });
        }
    }
    for code in codes.iter().take(GEMINI_BATCH_LIST_MAX) {
        let id = match code.get("id") {
            Some(Value::Str(id)) => id.as_str(),
            Some(Value::Null) => return Err("Cannot read properties of null (reading 'replace')"),
            Some(_) => return Err("c.id.replace is not a function"),
            None if matches!(code, Value::Null) => return Err("Cannot read properties of null (reading 'id')"),
            None => return Err("Cannot read properties of undefined (reading 'replace')"),
        };
        let text = |key| code.get(key).and_then(Value::as_str).unwrap_or_default();
        out.push(Entry {
            kind: "code".into(),
            id: id.into(),
            title: text("title").into(),
            prompt: text("prompt").into(),
            category: category(id.strip_suffix("-r2").unwrap_or(id)).into(),
            sent_at: None,
        });
    }
    Ok(out)
}
