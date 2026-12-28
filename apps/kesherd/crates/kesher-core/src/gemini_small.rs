//! Two small Gemini helpers: which model the inbox's small research tasks run on and how they move on
//! (packages/core/src/gemini-research.ts), and the reports and designs found in a research agent's chat text
//! (gemini-agent-chats.ts). Library only: the app still does both. The page text is from outside: it is only cut up,
//! and a design's HTML stays unsanitized for the proposal store to sanitize, as in the app.

use std::collections::HashSet;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{head, len, pattern, trim};

use crate::engines::router::is_model_gone;

/// The part of a listed model this needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedModel {
    pub id: String,
    pub provider_model_id: String,
    pub category: Option<String>,
}

/// The groups of the first match: all of it, then each group.
fn groups<'a>(re: &RegexMatcher, s: &'a str) -> Option<Vec<Option<&'a str>>> {
    let mut found = re.new_captures().ok()?;
    if !re.captures(s.as_bytes(), &mut found).ok()? {
        return None;
    }
    Some((0..found.len()).map(|i| found.get(i).and_then(|m| s.get(m.start()..m.end()))).collect())
}

fn has(re: &RegexMatcher, s: &str) -> bool {
    re.is_match(s.as_bytes()).unwrap_or(false)
}

/// `geminiResearchOrder`: the models to try, best first. `gone` says whether a model is marked retired or out of quota.
pub fn gemini_research_order<'a>(models: &'a [ListedModel], gone: &mut dyn FnMut(&str) -> bool) -> Vec<&'a ListedModel> {
    let other = pattern("image|tts|live|preview|exp|embed", true);
    let chat: Vec<&ListedModel> = models.iter().filter(|m| m.category.as_deref() == Some("chat") && !has(&other, &m.provider_model_id) && !gone(&m.id)).collect();
    let version_of = pattern(r"(?:gemini|gemma)-([0-9]+(?:\.[0-9]+)?)", false);
    let size_of = pattern("([0-9]+)(?i-u:b)(?:-|$)", false);
    let number = |re: &RegexMatcher, m: &ListedModel| groups(re, &m.provider_model_id).and_then(|g| g[1]?.parse::<f64>().ok()).unwrap_or(0.0);
    let (flash_like, lite, gemma_like) = (pattern("flash", true), pattern("lite", true), pattern("gemma", true));
    let (latest, lite_latest) = (pattern("flash-latest$", true), pattern("flash-lite-latest$", true));
    let flash: Vec<&ListedModel> = chat.iter().copied().filter(|m| has(&flash_like, &m.provider_model_id) && !has(&lite, &m.provider_model_id)).collect();
    let mut newest = flash.clone();
    newest.sort_by(|x, y| number(&version_of, y).total_cmp(&number(&version_of, x)));
    let mut gemma: Vec<&ListedModel> = chat.iter().copied().filter(|m| has(&gemma_like, &m.provider_model_id)).collect();
    gemma.sort_by(|x, y| number(&version_of, y).total_cmp(&number(&version_of, x)).then(number(&size_of, y).total_cmp(&number(&size_of, x))));
    let picks = [
        flash.iter().copied().find(|m| has(&latest, &m.provider_model_id)),
        newest.first().copied(),
        chat.iter().copied().find(|m| has(&lite_latest, &m.provider_model_id)),
        gemma.first().copied(),
        chat.first().copied(),
    ];
    let mut seen = HashSet::new();
    picks.into_iter().flatten().filter(|m| seen.insert(m.id.as_str())).collect()
}

/// `tryGeminiModels`: a busy answer or a retired model (also marked gone) moves on to the next; any other error, or a
/// stopped task, ends it.
///
/// # Errors
/// The first error that is not busy or gone, the last one when every model failed, or that there is no model.
pub fn try_gemini_models<R>(
    order: &[&ListedModel],
    attempt: &mut dyn FnMut(&ListedModel) -> Result<R, String>,
    aborted: &dyn Fn() -> bool,
    mark_gone: &mut dyn FnMut(&str),
) -> Result<R, String> {
    let busy = pattern("{B}(500|502|503|504){B}|UNAVAILABLE|overloaded", true);
    let mut last = "The Gemini connection lists no chat model.".to_string();
    for pick in order {
        match attempt(pick) {
            Ok(answer) => return Ok(answer),
            Err(error) => {
                let gone = is_model_gone(&error);
                if gone {
                    mark_gone(&pick.id);
                }
                if aborted() || !(gone || has(&busy, &error)) {
                    return Err(error);
                }
                last = error;
            }
        }
    }
    Err(last)
}

/// One report found in an agent's chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentReport {
    pub id: u32,
    pub title: String,
    pub report: String,
}

/// One design found in an agent's chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentDesign {
    pub id: String,
    pub title: String,
    pub notes: String,
    /// Each variant's HTML, unsanitized.
    pub pages: Vec<String>,
}

/// `text.split(/\r?\n/)`.
fn lines_of(text: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = text.split('\n').collect();
    let last = lines.len() - 1;
    lines[..last].iter_mut().for_each(|l| *l = l.strip_suffix('\r').unwrap_or(l));
    lines
}

/// A new run's prompt (`^(?:schedule this task:|open this link:)`, any case).
fn run_prompt(line: &str) -> bool {
    ["schedule this task:", "open this link:"].iter().any(|p| line.get(..p.len()).is_some_and(|start| start.eq_ignore_ascii_case(p)))
}

/// A title line: `<mark>#<id> …`, maybe as a markdown heading or in bold. Groups: the title, the id.
fn title_line(mark: &str, id: &str) -> RegexMatcher {
    pattern(&format!(r"^(?:#{{1,6}}{{S}}*)?(?:\*\*|__)?{{S}}*((?i-u:{mark})#({id}){{B}}[^\n]*?){{S}}*(?:\*\*|__)?{{S}}*$"), false)
}

/// The id line, maybe in bold or code.
fn id_line(mark: &str, id: &str, end: &str) -> RegexMatcher {
    pattern(&format!(r"^[*_`\s\x{{FEFF}}]*(?i-u:{mark}){{S}}*({id}){end}"), false)
}

struct Start {
    id: u32,
    title: Option<String>,
    from: usize,
    to: usize,
}

/// `agentReports`: the reports in an agent chat's text, one per id (the longest), in page order. `labels` are the
/// sidebar's chat titles in lower case.
pub fn agent_reports(text: &str, labels: &HashSet<String>) -> Vec<AgentReport> {
    let lines = lines_of(text);
    let title = title_line("kesherai", "[0-9]{1,6}");
    let by_id = id_line("KESHER-RESEARCH-ID:", "[0-9]{1,6}", "{B}");
    let mut found: Vec<Start> = Vec::new();
    // Whether the last of `found` is still open.
    let mut open = false;
    let close = |found: &mut Vec<Start>, open: &mut bool, at: usize| {
        if let (true, Some(last)) = (*open, found.last_mut()) {
            last.to = at;
        }
        *open = false;
    };
    for (i, raw) in lines.iter().enumerate() {
        let line = trim(raw);
        if run_prompt(line) {
            close(&mut found, &mut open, i);
            continue;
        }
        let t = groups(&title, line);
        let written = match &t {
            Some(g) => g[2],
            None => groups(&by_id, line).and_then(|g| g[1]),
        };
        let Some(id) = written.and_then(|n| n.parse::<u32>().ok()) else { continue };
        if t.is_some() && labels.contains(&line.to_lowercase()) {
            continue;
        }
        let name = t.and_then(|g| g[1]).map(|n| trim(n).to_string());
        match found.last_mut().filter(|s| open && s.id == id) {
            // The same research again: still the same report.
            Some(same) => {
                if same.title.is_none() {
                    same.title = name;
                }
            }
            None => {
                close(&mut found, &mut open, i);
                found.push(Start { id, title: name, from: i, to: lines.len() });
                open = true;
            }
        }
    }
    let mut best: Vec<(usize, AgentReport)> = Vec::new();
    for f in found {
        let report = trim(&lines[f.from..f.to].join("\n")).to_string();
        let at = best.iter().position(|(_, r)| r.id == f.id);
        if at.is_some_and(|at| len(&report) <= len(&best[at].1.report)) {
            continue;
        }
        let title = f.title.or_else(|| at.map(|at| best[at].1.title.clone())).unwrap_or_else(|| format!("KesherAI#{}", f.id));
        let entry = (f.from, AgentReport { id: f.id, title, report });
        match at {
            Some(at) => best[at] = entry,
            None => best.push(entry),
        }
    }
    best.sort_by_key(|(at, _)| *at);
    best.into_iter().map(|(_, r)| r).collect()
}

struct Draft {
    id: String,
    title: Option<String>,
    notes: Vec<String>,
    pages: Vec<String>,
    at: usize,
}

/// `agentDesigns`: the designs in an agent chat's text, one per id (the one with the most pages, then the longest), in
/// page order. A design with no page is not one.
pub fn agent_designs(text: &str, labels: &HashSet<String>) -> Vec<AgentDesign> {
    let title = title_line("kesherai-d", r"[A-Za-z0-9_-]{1,64}");
    let by_id = id_line("KESHER-DESIGN-ID:", r"[A-Za-z0-9_-]{1,64}", "");
    let fence = pattern("^{S}*```", false);
    let opening = pattern("^{S}*```{S}*(?i-u:html|xml)?{S}*$", false);
    let markup = pattern("<(?i-u:!doctype|html|body|div|main|section|style|svg){B}", false);
    let page_start = pattern("^<(?i-u:!doctype html|html){B}", false);
    let ends = |raw: &str| raw.to_ascii_lowercase().contains("</html>");
    let mut found: Vec<Draft> = Vec::new();
    // Whether the last of `found` takes what comes next.
    let mut open = false;
    let mut block: Option<Vec<&str>> = None;
    // True while a page runs without a fence: it ends at `</html>`.
    let mut bare = false;
    for (i, raw) in lines_of(text).into_iter().enumerate() {
        let line = trim(raw);
        if let Some(lines) = &mut block {
            if if bare { ends(raw) } else { has(&fence, raw) } {
                if bare {
                    lines.push(raw);
                }
                bare = false;
                let html = trim(&lines.join("\n")).to_string();
                if let Some(cur) = found.last_mut().filter(|_| open && has(&markup, &html)) {
                    cur.pages.push(html);
                }
                block = None;
            } else {
                lines.push(raw);
            }
            continue;
        }
        if run_prompt(line) {
            open = false;
            continue;
        }
        let t = groups(&title, line);
        let id = match &t {
            Some(g) => g[2],
            None => groups(&by_id, line).and_then(|g| g[1]),
        };
        if let Some(id) = id.filter(|_| !(t.is_some() && labels.contains(&line.to_lowercase()))) {
            let name = t.and_then(|g| g[1]).map(|n| trim(n).to_string());
            match found.last_mut().filter(|d| open && d.id == id) {
                Some(same) => {
                    if same.title.is_none() {
                        same.title = name;
                    }
                }
                None => {
                    found.push(Draft { id: id.to_string(), title: name, notes: Vec::new(), pages: Vec::new(), at: i });
                    open = true;
                }
            }
            continue;
        }
        if has(&fence, raw) && has(&opening, raw) {
            block = Some(Vec::new());
            continue;
        }
        let Some(cur) = found.last_mut().filter(|_| open) else { continue };
        if has(&page_start, line) {
            bare = !ends(raw);
            if bare {
                block = Some(vec![raw]);
            } else {
                cur.pages.push(trim(raw).to_string());
            }
            continue;
        }
        if cur.pages.is_empty() && !line.is_empty() {
            cur.notes.push(line.to_string());
        }
    }
    let size = |d: &Draft| d.pages.iter().fold(d.pages.len() * 10_000_000, |n, p| n + len(p));
    let mut best: Vec<Draft> = Vec::new();
    for mut f in found {
        if f.pages.is_empty() {
            continue;
        }
        match best.iter().position(|d| d.id == f.id) {
            Some(at) => {
                if size(&f) > size(&best[at]) {
                    f.title = f.title.or_else(|| best[at].title.clone());
                    best[at] = f;
                }
            }
            None => best.push(f),
        }
    }
    best.sort_by_key(|d| d.at);
    best.into_iter()
        .map(|d| AgentDesign {
            title: d.title.unwrap_or_else(|| format!("KesherAI-D#{}", d.id)),
            notes: head(&d.notes.join("\n"), 4000).to_string(),
            id: d.id,
            pages: d.pages,
        })
        .collect()
}
