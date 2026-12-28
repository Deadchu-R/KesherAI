//! Which of Antigravity's models a task runs on, and what comes after it, as packages/shared/src/inbox-models.ts
//! (`familyOf`, `defaultFamilyFor`, `matchModel`, `modelChain`, `isModelUnavailable`): change both together.

use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::acp::Model;
use super::claude_run::{head, matches};
use crate::agent_rules::pattern;

macro_rules! rx {
    ($source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        CELL.get_or_init(|| pattern($source, true))
    }};
}

/// The model families, in the order they are fallen back through.
pub const FAMILIES: [&str; 3] = ["opus", "sonnet", "flash"];

/// The family of a model's name; `None` for others (GPT-OSS, Gemini Pro…).
pub fn family_of(name: &str) -> Option<&'static str> {
    if matches(rx!(r"(?-u:\b)opus(?-u:\b)"), name) {
        Some("opus")
    } else if matches(rx!(r"(?-u:\b)sonnet(?-u:\b)"), name) {
        Some("sonnet")
    } else if matches(rx!(r"(?-u:\b)flash(?-u:\b)"), name) && !matches(rx!(r"(?-u:\b)lite(?-u:\b)"), name) {
        Some("flash")
    } else {
        None
    }
}

/// What picks the default family of a task with no `model:` of its own.
#[derive(Debug, Clone, Default)]
pub struct Work<'a> {
    /// code, research, design.
    pub kind: &'a str,
    /// Its title.
    pub title: &'a str,
    /// Its goal.
    pub goal: &'a str,
    /// Its check.
    pub check: &'a str,
    /// The paths it may change.
    pub allowed_paths: &'a [String],
    /// Its file limit.
    pub max_files: f64,
}

/// `opus` for research and code that builds, tests or converts; `flash` for small text work.
pub fn default_family_for(w: &Work<'_>) -> &'static str {
    if w.kind == "research" {
        return "opus";
    }
    let text = format!("{}\n{}", w.title, head(w.goal, 400));
    if matches(rx!(r"(?-u:\b)(convert|conversion|port|porting|migrate)(?-u:\b)|המר|העבר"), &text) {
        return "opus";
    }
    let docs = rx!(r"^(docs/|README|CHANGELOG|.*\.(md|txt)$)");
    let docs_only = !w.allowed_paths.is_empty() && w.allowed_paths.iter().all(|p| matches(docs, p));
    if docs_only || (w.check.trim().is_empty() && w.max_files <= 2.0) {
        "flash"
    } else {
        "opus"
    }
}

/// Finds an available, unpaid model by its id or name, a part of them, or a family.
pub fn match_model<'a>(list: &'a [Model], want: &str) -> Option<&'a Model> {
    let w = want.trim().to_lowercase();
    if w.is_empty() {
        return None;
    }
    let paid = rx!(r"(?-u:\b)(credit|credits|overage|pay[- ]as[- ]you[- ]go|billing|paid)(?-u:\b)");
    let ok = || list.iter().filter(|m| m.available && !matches(paid, &m.name));
    ok().find(|m| m.id.to_lowercase() == w || m.name.to_lowercase() == w)
        .or_else(|| ok().find(|m| m.name.to_lowercase().contains(&w) || m.id.to_lowercase().contains(&w)))
        .or_else(|| family_of(&w).and_then(|f| ok().find(|m| family_of(&m.name) == Some(f))))
}

/// The models to try, in order: the wanted one (else the family's), then the families after it. A model outside the
/// three families falls back to Flash. Empty when the agent lists none.
pub fn model_chain<'a>(list: &'a [Model], want: &str, family: &str) -> Vec<&'a Model> {
    let first = match_model(list, want).or_else(|| match_model(list, family));
    let from = match first {
        Some(m) => family_of(&m.name),
        None => FAMILIES.iter().find(|f| **f == family).copied(),
    };
    let after: &[&str] = match from.and_then(|f| FAMILIES.iter().position(|x| *x == f)) {
        Some(at) => &FAMILIES[at + 1..],
        None => &FAMILIES[2..],
    };
    let mut chain: Vec<&Model> = Vec::new();
    for m in first.into_iter().chain(after.iter().filter_map(|f| match_model(list, f))) {
        if !chain.iter().any(|x| x.id == m.id) {
            chain.push(m);
        }
    }
    chain
}

/// Whether an agent's error says the model cannot run now, so the next one may be tried.
pub fn is_model_unavailable(msg: &str) -> bool {
    let words = rx!(r"(?-u:\b)(429|RESOURCE_EXHAUSTED|quota|rate.?limit|usage limit|limit (reached|exceeded)|exhausted|unavailable|not available|model.*not (found|supported|allowed))(?-u:\b)");
    matches(words, msg)
}
