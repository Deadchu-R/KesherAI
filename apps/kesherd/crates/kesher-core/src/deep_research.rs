//! Deep research (MD-27): the pure parts of `packages/core/src/deep-research.ts`: change both together. `deepResearchTool`
//! is [`run_research_tool`] over [`ToolDeps`]. Library only, nothing calls it yet.

use std::collections::HashSet;
use std::sync::LazyLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{self, pattern};

use crate::agent_rules::js_space;
use crate::json::Value;
use crate::net::url::Url;

pub const RESEARCH_PARTS: usize = 5;
pub const RESEARCH_MINUTES: u32 = 15;
pub const REPORT_INCOMPLETE: &str = "<!-- kesher:report-incomplete -->";
const NO_SEARCH_START: &str = "Web search returned nothing";
pub const NO_SEARCH_NOTE: &str = "Web search returned nothing; no report written";
const MAX_SOURCES: usize = 40;
const FINDING_CHARS: usize = 8000;

macro_rules! fixed {
    ($name:ident, $source:expr, $any_case:expr) => {
        static $name: LazyLock<RegexMatcher> = LazyLock::new(|| pattern($source, $any_case));
    };
}

fixed!(HEBREW, r"[\x{0590}-\x{05FF}]", false);
fixed!(WEB, r"^https?://[^\s\x{FEFF}/]+\.[^\s\x{FEFF}]+", true);
fixed!(MD_LINK, r"\[([^\]]{1,200})\]\((https?://[^\s\x{FEFF})]+)\)", false);
fixed!(ANY_MD_LINK, r"\[[^\]]*\]\(https?://[^\s\x{FEFF})]+\)", false);
fixed!(BARE_LINK, r#"https?://[^\s\x{FEFF}<>"'`]+"#, false);
fixed!(TITLE_DASH, r"{S}[—–:-]{S}*$", false);
fixed!(HAS_LINK, r"https?://", false);
fixed!(BULLET, r"^{S}*(?:[-*•]|(?-u:\d)+[.)]){S}*", false);
fixed!(END_DASH, r"{S}*[—–:-]{S}*$", false);
fixed!(SOURCES_WORD, r"^sources?:{S}*", true);
// JavaScript's `m` flag: a line starts after, and ends before, any of its four line ends.
fixed!(OWN_SOURCES, r"(?:\A|[\n\r\x{2028}\x{2029}])#{1,6}{S}*(?:sources|references|מקורות){S}*(?:\z|[\n\r\x{2028}\x{2029}])", true);
fixed!(TITLE_LINE, r"(?:\A|[\n\r\x{2028}\x{2029}])#{S}+([^\n\r\x{2028}\x{2029}]+)", false);
fixed!(WORDS, r"((?-u:\d)[0-9,.]{2,6}){S}*(?:words|מילים)", true);
fixed!(TASKS, r"##{S}*Tasks{B}", true);
fixed!(HEADING, r"^#{1,6}{S}", false);
fixed!(CUT_MARK, r"[,;:(\[\-–—]$", false);
fixed!(DANGLING, r"{B}(to|the|a|an|and|or|of|in|on|for|with|by|as|is|are|that|from|at|into|using)$", true);
fixed!(SECTION, r"^##{S}+[^\s\x{FEFF}]", false);
fixed!(HASHES, r"^#+{S}*", false);
fixed!(FULL_LINK, r"https?://([^/\s\x{FEFF}?#]+)[^\s\x{FEFF}]*", false);
fixed!(SECRET, r"{B}(key|token|api[_-]?key|access_token|auth)=[^\s\x{FEFF}]+", true);

fn is(re: &RegexMatcher, text: &str) -> bool {
    re.is_match(text.as_bytes()).expect("a fixed pattern matches")
}

/// Every match: where it starts and ends, and its first two groups.
fn matches<'a>(re: &RegexMatcher, text: &'a str) -> Vec<(usize, usize, [&'a str; 2])> {
    let mut caps = re.new_captures().expect("captures");
    let mut all = Vec::new();
    re.captures_iter(text.as_bytes(), &mut caps, |c| {
        let whole = c.get(0).expect("a match");
        all.push((whole.start(), whole.end(), [1, 2].map(|i| c.get(i).map_or("", |m| &text[m.start()..m.end()]))));
        true
    })
    .expect("a fixed pattern matches");
    all
}

fn replace(re: &RegexMatcher, text: &str, with: impl Fn([&str; 2]) -> String) -> String {
    let mut out = String::new();
    let mut at = 0;
    for (start, end, groups) in matches(re, text) {
        out.push_str(&text[at..start]);
        out.push_str(&with(groups));
        at = end;
    }
    out.push_str(&text[at..]);
    out
}

fn without(re: &RegexMatcher, text: &str) -> String {
    replace(re, text, |_| String::new())
}

pub fn is_hebrew(text: &str) -> bool {
    is(&HEBREW, text)
}

pub fn research_task(question: &str, sub: &str) -> String {
    [
        format!("Research this sub-question: {sub}"),
        format!("(It is part of a bigger question: {question})"),
        "Search the web (web_search) and read the best 2 to 4 sources in full (web_fetch, or browser_read for a page that needs a browser). Prefer primary and recent sources; note dates.".into(),
        "Report: the findings as short bullet points with exact facts, numbers and quotes; say where sources disagree.".into(),
        "End with a line \"Sources:\" and one line per source you used: \"- Title — https://full.url\". Only pages you actually read.".into(),
    ]
    .join("\n")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub n: usize,
    pub url: String,
    pub title: String,
}

fn url_key(url: &str) -> String {
    let url = url.split('#').next().unwrap_or_default();
    url.trim_end_matches(['/', '.', ',', ';', ':', ')']).to_lowercase()
}

/// The sources the findings name, once each, at most 40. A source without a title takes its host; an address
/// [`Url`] will not read (user name, non-ASCII or encoded host) takes its whole text, where TypeScript shows the host.
pub fn collect_sources(texts: &[String]) -> Vec<Source> {
    let mut out: Vec<Source> = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |url: &str, title: &str| {
        let clean = url.trim_end_matches([')', ']', '.', ',', ';', ':', '\'', '"', '»']);
        if !is(&WEB, clean) || out.len() >= MAX_SOURCES || !seen.insert(url_key(clean)) {
            return;
        }
        let mut title = js::head(js::trim(&js::one_space(title)), 160).to_owned();
        if title.is_empty() {
            title = Url::parse(clean).map_or_else(|| clean.to_owned(), |u| u.host);
        }
        out.push(Source { n: out.len() + 1, url: clean.to_owned(), title });
    };
    for line in texts.iter().flat_map(|t| t.split('\n')) {
        for (_, _, [title, url]) in matches(&MD_LINK, line) {
            add(url, title);
        }
        let rest = without(&ANY_MD_LINK, line);
        for (start, end, _) in matches(&BARE_LINK, &rest) {
            let head = &rest[..start];
            let title = if is(&TITLE_DASH, head) && !is(&HAS_LINK, head) {
                without(&SOURCES_WORD, &without(&END_DASH, &without(&BULLET, head)))
            } else {
                String::new()
            };
            add(&rest[start..end], &title);
        }
    }
    out
}

/// The report without the writer's own sources list, then the numbered sources.
pub fn assemble_report(body: &str, sources: &[Source], he: bool) -> String {
    let own = OWN_SOURCES.find(body.as_bytes()).expect("a fixed pattern matches");
    let text = js::trim(own.map_or(body, |m| &body[..m.start()]));
    if sources.is_empty() {
        return text.to_owned();
    }
    let list: Vec<String> = sources.iter().map(|s| format!("{}. [{}]({})", s.n, s.title.replace(['[', ']'], ""), s.url)).collect();
    format!("{text}\n\n## {}\n\n{}", if he { "מקורות" } else { "Sources" }, list.join("\n"))
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReportWants {
    pub words: Option<u32>,
    pub tasks: bool,
}

pub fn report_wants(question: &str) -> ReportWants {
    let number = matches(&WORDS, question).first().map(|(_, _, [n, _])| n.replace([',', '.'], ""));
    let words = number.and_then(|n| n.parse().ok()).filter(|w| (100..=8000).contains(w));
    ReportWants { words, tasks: is(&TASKS, question) }
}

/// The report writer's two messages: the system's and the user's. `findings` are (sub-question, text).
pub fn writer_messages(question: &str, findings: &[(String, String)], sources: &[Source], want: ReportWants) -> [(&'static str, String); 2] {
    let length = match want.words.filter(|w| *w > 0) {
        Some(words) => format!(" Keep it to about {words} words, and finish every section: never stop in the middle of a sentence or leave a heading empty."),
        None => " Finish every section: never stop in the middle of a sentence or leave a heading empty.".into(),
    };
    let tasks = if want.tasks {
        " The question asks for tasks: after the conclusion write a `## Tasks` section (every finding the project should act on, as tasks: for each an id like T1, a title, what to build in 2-5 lines, size S/M/L); write `no tasks` with the reason only if nothing applies. Always write it, in English headings."
    } else {
        ""
    };
    let system = format!("You write research reports from the findings of research agents. Write in the language of the question. Markdown: a # title line, a short summary (3-5 lines) first, then ## sections by theme (not by agent), with the facts, numbers and where sources disagree, and a short ## conclusion. Cite sources by their number in square brackets, like [2], right after the fact. Use only the findings given; say what is unknown. Cite only the numbered sources you were given, and never invent a source or write placeholders such as [Findings N]. Do not write a sources list (it is added after your text).{length}{tasks}");
    let cited: Vec<String> = sources.iter().map(|s| format!("[{}] {} — {}", s.n, s.title, s.url)).collect();
    let cited = if cited.is_empty() { "(none)".to_owned() } else { cited.join("\n") };
    let found: Vec<String> = findings.iter().enumerate().map(|(i, (sub, text))| format!("### Findings {}: {sub}\n{}", i + 1, js::head(text, FINDING_CHARS))).collect();
    let user = format!("Question: {question}\n\nSources (cite by number):\n{cited}\n\n{}", found.join("\n\n"));
    [("system", system), ("user", user)]
}

pub fn report_title(body: &str, question: &str) -> String {
    let heading = matches(&TITLE_LINE, body).first().map(|(_, _, [h, _])| *h);
    let title = heading.unwrap_or(question).replace(['*', '_', '`'], "");
    js::head(js::trim(&title), 160).to_owned()
}

/// How many tokens the writer may use.
pub fn writer_budget(words: u32, he: bool) -> u32 {
    let tokens = (f64::from(words) * if he { 3.5 } else { 2.0 }).ceil() + 3500.0;
    tokens.clamp(6000.0, 24_000.0) as u32
}

fn lines(body: &str) -> impl Iterator<Item = &str> {
    body.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l))
}

/// Whether the report stops in the middle of a sentence.
pub fn ends_cut(body: &str) -> bool {
    let last = lines(body.trim_end_matches(js_space)).last().map_or("", js::trim);
    !last.is_empty() && !is(&HEADING, last) && (is(&CUT_MARK, last) || is(&DANGLING, last))
}

/// The titles of the `##` sections with nothing under them.
pub fn empty_sections(body: &str) -> Vec<String> {
    let all: Vec<&str> = lines(body).collect();
    let mut out = Vec::new();
    for (i, line) in all.iter().enumerate() {
        if !is(&SECTION, js::trim(line)) {
            continue;
        }
        let next = all[i + 1..].iter().map(|l| js::trim(l)).find(|l| !l.is_empty());
        if next.is_none_or(|n| is(&HEADING, n)) {
            out.push(js::trim(&without(&HASHES, line)).to_owned());
        }
    }
    out
}

/// A failure's words without full addresses or keys.
pub fn clean_reason(reason: &str) -> String {
    let hosts = replace(&FULL_LINK, reason, |[host, _]| host.to_owned());
    let hidden = replace(&SECRET, &hosts, |[name, _]| format!("{name}=…"));
    js::trim(&js::one_space(&hidden)).to_owned()
}

fn shortened(text: String, max: usize) -> String {
    if js::len(&text) > max {
        format!("{}…", js::head(&text, max - 1))
    } else {
        text
    }
}

pub fn no_search_note(failures: &[String]) -> String {
    let parts: Vec<String> = failures.iter().map(|f| clean_reason(f)).filter(|r| !r.is_empty()).map(|r| shortened(r, 70)).collect();
    if parts.is_empty() {
        return NO_SEARCH_NOTE.to_owned();
    }
    format!("{NO_SEARCH_START} ({}); no report written", shortened(parts.join("; "), 260))
}

const SMALL_PARTS: usize = 3;
const DEFAULT_WORDS: u32 = 1200;
const EXTRA_PASSES: usize = 2;

/// One search result.
#[derive(Debug, Clone)]
pub struct Found {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

/// A model's answer: its text, and whether the token limit cut it.
#[derive(Debug, Clone)]
pub struct Reply {
    pub text: String,
    pub truncated: bool,
}

/// What [`research_report`] needs from the outside.
pub trait ReportDeps {
    /// The research and writer model; `messages` are (role, content).
    fn model(&self, messages: &[(&str, &str)], max_tokens: u32) -> Result<Reply, String>;
    /// A web search; a failure gives its reasons, one line per backend.
    fn search(&self, query: &str) -> Result<Vec<Found>, Vec<String>>;
    /// A page's text.
    fn read(&self, url: &str) -> Result<String, String>;
    /// The reason to stop, once the caller aborted.
    fn aborted(&self) -> Option<String>;
    /// A line for KesherAI's main log.
    fn log(&self, line: &str);
}

/// `text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim()`
fn without_thinking(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("<think>") {
        let Some(end) = rest[start + 7..].find("</think>") else { break };
        out.push_str(&rest[..start]);
        rest = rest[start + 7 + end + 8..].trim_start_matches(js_space);
    }
    out.push_str(rest);
    js::trim(&out).to_owned()
}

fn ask(deps: &dyn ReportDeps, messages: &[(&str, &str)], max_tokens: u32) -> Result<(String, bool), String> {
    let reply = deps.model(messages, max_tokens)?;
    Ok((without_thinking(&reply.text), reply.truncated))
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `/^##\s*Tasks\b/im`
fn has_tasks_section(body: &str) -> bool {
    let starts = std::iter::once(0).chain(body.match_indices(['\n', '\r', '\u{2028}', '\u{2029}']).map(|(at, mark)| at + mark.len()));
    starts.into_iter().any(|at| {
        let Some(rest) = body[at..].strip_prefix("##") else { return false };
        let rest = rest.trim_start_matches(js_space);
        rest.get(..5).is_some_and(|w| w.eq_ignore_ascii_case("tasks")) && !rest[5..].starts_with(word)
    })
}

/// A short queries list from the planner's answer, else the whole question.
fn planned_parts(planned: &str, question: &str) -> Vec<String> {
    let squeezed = |text: &str| js::head(js::trim(&js::one_space(text)), 200).to_owned();
    let json = match (planned.find('{'), planned.rfind('}')) {
        (Some(a), Some(b)) if a < b => &planned[a..=b],
        _ => "{}",
    };
    let mut parts: Vec<String> = Vec::new();
    if let Some(Value::Arr(items)) = Value::parse(json).as_ref().and_then(|j| j.get("parts")) {
        for part in items.iter().filter_map(Value::as_str).filter(|p| !js::trim(p).is_empty()).map(squeezed) {
            if !parts.contains(&part) && parts.len() < SMALL_PARTS {
                parts.push(part);
            }
        }
    }
    if parts.is_empty() {
        parts.push(squeezed(question));
    }
    parts
}

/// The continuation of a cut report: as it is, or after a space when the cut left a finished word.
fn joined(body: &str, more: &str) -> String {
    let as_is = more.starts_with(js_space) || body.ends_with(js_space) || more.starts_with(['.', ',', ';', ':', '!', '?', ')']);
    let finished = body.ends_with(|c| word(c) || ".,;:!?)]".contains(c));
    let new_word = more.starts_with(|c| word(c) || "([`*".contains(c));
    let gap = if !as_is && finished && new_word { " " } else { "" };
    format!("{body}{gap}{more}")
}

/// A small research with one model: plan the searches, read the results, write a cited report.
pub fn research_report(question: &str, deps: &dyn ReportDeps) -> Result<String, String> {
    let system = format!("Split the research question into at most {SMALL_PARTS} separate, specific web-search queries. Reply with JSON only: {{\"parts\": [\"...\", \"...\"]}}.");
    let (planned, _) = ask(deps, &[("system", &system), ("user", question)], 1024)?;
    // (sub-question, text), and whether any page was read.
    let mut findings: Vec<(String, String)> = Vec::new();
    let mut read_any = false;
    // Why searches failed: the first reason of each backend, logged once per run.
    let mut failed: Vec<(String, String)> = Vec::new();
    for sub in planned_parts(&planned, question) {
        if let Some(why) = deps.aborted() {
            return Err(why);
        }
        let results = deps.search(&sub).unwrap_or_else(|lines| {
            for line in lines {
                let name = line
                    .split_once(':')
                    .map(|(name, _)| name)
                    .filter(|n| !n.is_empty() && n.chars().all(|c| word(c) || c == '.' || c == '-'))
                    .unwrap_or("search")
                    .to_owned();
                if failed.iter().any(|(n, _)| *n == name) {
                    continue;
                }
                deps.log(&format!("[research] search failed: {}", js::head(&clean_reason(&line), 300)));
                failed.push((name, line));
            }
            Vec::new()
        });
        let mut pages: Vec<String> = Vec::new();
        for r in results.iter().take(2) {
            let text = deps.read(&r.url).unwrap_or_default();
            if !js::trim(&text).is_empty() {
                pages.push(format!("## {}\n{}", r.title, js::head(&js::one_space(&text), 6000)));
            }
        }
        let list: Vec<String> = results.iter().take(8).map(|r| format!("- {} — {}\n  {}", r.title, r.url, r.snippet)).collect();
        read_any |= !pages.is_empty();
        findings.push((sub, format!("{}\n\nSources:\n{}", pages.join("\n\n"), list.join("\n"))));
    }
    let texts: Vec<String> = findings.iter().map(|(_, text)| text.clone()).collect();
    let sources = collect_sources(&texts);
    // Nothing usable (no page read, no result): a report would be made up, so there is none.
    if sources.is_empty() || !read_any {
        if !sources.is_empty() {
            let line = "pages: None of the results could be read.".to_owned();
            match failed.iter_mut().find(|(n, _)| n == "pages") {
                Some(entry) => entry.1 = line,
                None => failed.push(("pages".into(), line)),
            }
        }
        let reasons: Vec<String> = failed.into_iter().map(|(_, line)| line).collect();
        return Err(no_search_note(&reasons));
    }
    let he = is_hebrew(question);
    let mut want = report_wants(question);
    let budget = writer_budget(want.words.unwrap_or(DEFAULT_WORDS), he);
    want.words = want.words.or(Some(DEFAULT_WORDS));
    let base = writer_messages(question, &findings, &sources, want);
    let base: Vec<(&str, &str)> = base.iter().map(|(role, content)| (*role, content.as_str())).collect();
    let (mut body, mut cut) = ask(deps, &base, budget)?;
    if body.is_empty() {
        return Err("The model wrote no report.".into());
    }
    let mut pass = 0;
    // A report that stops, lacks the Tasks the question asks for, or has empty sections gets a few more asks; what is
    // still wrong after that is marked.
    let flaw = loop {
        let empty = empty_sections(&body);
        let stopped = cut || ends_cut(&body);
        let no_tasks = want.tasks && !has_tasks_section(&body);
        let flaw = if stopped {
            "it stops in the middle".to_owned()
        } else if no_tasks {
            "no Tasks section".to_owned()
        } else if !empty.is_empty() {
            format!("empty sections ({})", empty.iter().take(3).cloned().collect::<Vec<_>>().join(", "))
        } else {
            String::new()
        };
        if flaw.is_empty() || pass >= EXTRA_PASSES {
            break flaw;
        }
        pass += 1;
        let again = if stopped {
            format!(
                "Your report stopped before the end. Continue exactly from where it stopped (finish the sentence, no repeating, no new title), complete the remaining sections{}",
                if want.tasks { " and end with the `## Tasks` section." } else { "." }
            )
        } else if no_tasks {
            "The report has no `## Tasks` section. Write only that section now, starting with the line `## Tasks`.".to_owned()
        } else {
            format!("These sections are empty: {}. Write only those sections, each starting with its `##` heading and filled with the facts from the findings.", empty.join(", "))
        };
        let mut messages = base.clone();
        messages.push(("assistant", &body));
        messages.push(("user", &again));
        let (more, more_cut) = ask(deps, &messages, budget)?;
        if more.is_empty() {
            break flaw;
        }
        body = if stopped {
            joined(&body, &more)
        } else if !no_tasks && !empty.is_empty() {
            // The empty headings are dropped; the new text brings them back with their text.
            let kept: Vec<&str> = lines(&body)
                .filter(|l| {
                    let title = js::trim(l.trim_start_matches('#').trim_start_matches(js_space));
                    let title = if l.starts_with('#') { title } else { js::trim(l) };
                    let heading = js::trim(l).strip_prefix("##").is_some_and(|rest| rest.starts_with(js_space));
                    !heading || !empty.iter().any(|e| e == title)
                })
                .collect();
            format!("{}\n\n{more}", js::trim(&kept.join("\n")))
        } else {
            format!("{body}\n\n{more}")
        };
        cut = more_cut;
    };
    let report = assemble_report(&body, &sources, he);
    Ok(if flaw.is_empty() { report } else { format!("{report}\n\n{REPORT_INCOMPLETE} {flaw}") })
}

/// Steps of a research helper without a limit of the user's (`HELPER_STEPS.research`).
const RESEARCH_STEPS: f64 = 20.0;

/// The `deep_research` tool as the model sees it: `{name, description, inputSchema}`.
pub fn research_tool_spec() -> Value {
    let parts = RESEARCH_PARTS;
    let description = format!("Deep research: research sub-agents look into 2 to {parts} sub-questions at the same time (the web and pages in the browser), then a report with headings, findings and a numbered Sources list with links is written as a document the user sees beside the chat. Use it when the user asks to research a topic deeply, compare options from many sources, or picks \"Research deeply\". Plan the sub-questions yourself: each one separate and specific, together covering the question. Takes a few minutes (up to {RESEARCH_MINUTES}). Afterwards tell the user in 2-3 lines what it found; do not repeat the report.");
    let question = object(vec![("type", string("string")), ("description", string("The whole question, in the user's language."))]);
    let list = object(vec![
        ("type", string("array")),
        ("maxItems", number(parts)),
        ("items", object(vec![("type", string("string"))])),
        ("description", string(format!("2 to {parts} sub-questions, each complete on its own."))),
    ]);
    let schema = object(vec![
        ("type", string("object")),
        ("properties", object(vec![("question", question), ("parts", list)])),
        ("required", Value::Arr(vec![string("question"), string("parts")])),
    ]);
    object(vec![("name", string("deep_research")), ("description", string(description)), ("inputSchema", schema)])
}

fn string(text: impl Into<String>) -> Value {
    Value::text(text.into())
}

fn number(n: impl ToString) -> Value {
    Value::Num(n.to_string())
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

/// The model a research helper runs with.
#[derive(Debug, Clone, Default)]
pub struct HelperModel {
    pub model_id: String,
    pub label: String,
    pub local: bool,
    pub note: Option<String>,
    pub note_he: Option<String>,
    pub cloud: bool,
}

/// A helper run after the wait.
#[derive(Debug, Clone)]
pub struct Ended {
    pub title: String,
    pub state: String,
    pub error: Option<String>,
    pub report: Option<String>,
    pub full: Option<String>,
}

/// What [`run_research_tool`] needs from the chat that calls the tool.
pub trait ToolDeps {
    /// Whether there is a chat with helper runs.
    fn in_chat(&self) -> bool;
    fn current_model(&self) -> Option<String>;
    /// The user's limit in minutes and in research steps.
    fn limits(&self) -> (Option<f64>, Option<f64>);
    /// The research role's model; `None` when Settings has no chooser (the chat's model is used).
    fn model_for(&self) -> Option<Result<Option<HelperModel>, String>>;
    fn new_plan_id(&self) -> String;
    /// Starts a helper run (`info` is what `runs.start` gets, without its work) and gives its id.
    fn start(&self, info: Value, model: &HelperModel) -> String;
    /// Waits for the runs. Stops them all on the chat's Stop, or after `cap_ms`.
    fn wait(&self, ids: &[String], cap_ms: u64);
    fn aborted(&self) -> bool;
    fn get(&self, id: &str) -> Option<Ended>;
    fn revise_plan(&self, plan_id: &str, change: Value);
    fn progress(&self, text: &str);
    /// One turn of `model` without tools; `messages` are (role, content).
    fn write(&self, model: &str, messages: &[(&str, &str)]) -> Result<String, String>;
    /// Saves the report as a document: its id and version. `None` when the chat keeps none.
    fn save(&self, title: &str, text: &str) -> Option<(String, u32)>;
}

fn cleaned(text: &str, max: usize) -> String {
    js::head(js::trim(&js::one_space(text)), max).to_owned()
}

fn helper_model(deps: &dyn ToolDeps, lead: Option<&str>) -> Result<HelperModel, String> {
    let model = match deps.model_for() {
        Some(chosen) => chosen?,
        None => lead.map(|id| HelperModel { model_id: id.to_owned(), label: id.rsplit('/').next().unwrap_or(id).to_owned(), ..HelperModel::default() }),
    };
    model.ok_or_else(|| "No model to research with.".to_owned())
}

/// The tool's `run`: research helpers on the sub-questions, then one report with its sources.
pub fn run_research_tool(input: &Value, call_id: Option<&str>, deps: &dyn ToolDeps) -> Result<String, String> {
    if !deps.in_chat() {
        return Err("Deep research runs only in a chat.".into());
    }
    let question = input.get("question").and_then(Value::as_str).map(|q| cleaned(q, 600)).unwrap_or_default();
    if question.is_empty() {
        return Err("Give the question.".into());
    }
    let mut subs: Vec<String> = Vec::new();
    if let Some(Value::Arr(parts)) = input.get("parts") {
        for sub in parts.iter().filter_map(Value::as_str).map(|p| cleaned(p, 400)) {
            if !sub.is_empty() && subs.len() < RESEARCH_PARTS && !subs.contains(&sub) {
                subs.push(sub);
            }
        }
    }
    if subs.is_empty() {
        subs.push(question.clone());
    }
    let lead = deps.current_model().filter(|m| !m.is_empty());
    let (minutes, steps) = deps.limits();
    let minutes = minutes.unwrap_or(10.0).min(f64::from(RESEARCH_MINUTES));
    let max_steps = steps.unwrap_or(RESEARCH_STEPS);
    let plan_id = deps.new_plan_id();
    let plan = object(vec![("id", string(plan_id.as_str())), ("kind", string("research")), ("goal", string(question.as_str())), ("phase", string("researching"))]);
    let mut ids = Vec::new();
    for sub in &subs {
        let model = helper_model(deps, lead.as_deref())?;
        let task = research_task(&question, sub);
        let mut info = vec![("kind", string("research")), ("title", string(js::head(sub, 120)))];
        if let Some(call) = call_id.filter(|c| !c.is_empty()) {
            info.push(("callId", string(call)));
        }
        info.extend([
            ("background", Value::Bool(false)),
            ("maxSteps", number(max_steps)),
            ("timeMs", number(minutes * 60_000.0)),
            ("local", Value::Bool(model.local)),
            ("model", string(model.label.as_str())),
        ]);
        if let Some(note) = model.note.as_deref().filter(|n| !n.is_empty()) {
            info.push(("modelNote", string(note)));
        }
        if let Some(note) = model.note_he.as_deref().filter(|n| !n.is_empty()) {
            info.push(("modelNoteHe", string(note)));
        }
        if model.cloud {
            info.push(("cloud", Value::Bool(true)));
        }
        info.push(("plan", plan.clone()));
        info.push(("resume", object(vec![("task", string(task)), ("kind", string("research")), ("maxSteps", number(max_steps)), ("write", Value::Bool(false))])));
        ids.push(deps.start(object(info), &model));
    }
    deps.wait(&ids, u64::from(RESEARCH_MINUTES) * 60_000);
    let phase = |name: &str| object(vec![("phase", string(name))]);
    let failed = || deps.revise_plan(&plan_id, phase("failed"));
    if deps.aborted() {
        failed();
        return Err("Stopped.".into());
    }
    let ended: Vec<Ended> = ids.iter().filter_map(|id| deps.get(id)).collect();
    let said = |r: &Ended| r.full.clone().or_else(|| r.report.clone()).unwrap_or_default();
    let why = |r: &Ended| r.error.clone().unwrap_or_else(|| r.state.clone());
    let found: Vec<String> = ended.iter().filter(|r| r.state == "done").map(said).filter(|t| !js::trim(t).is_empty()).collect();
    if found.is_empty() {
        failed();
        let reasons = ended.iter().map(|r| format!("{}: {}", r.title, why(r))).collect::<Vec<_>>().join("; ");
        return Ok(format!("No sub-agent found anything ({reasons}). Tell the user, and offer to try again or narrow the question."));
    }
    let findings: Vec<(String, String)> =
        ended.iter().map(|r| (r.title.clone(), if r.state == "done" { said(r) } else { format!("(no findings: {})", why(r)) })).collect();
    let sources = collect_sources(&found);
    deps.revise_plan(&plan_id, phase("writing"));
    deps.progress("Writing the report…\n");
    let written = lead.ok_or_else(|| "No model to write the report.".to_owned()).and_then(|model| {
        let messages = writer_messages(&question, &findings, &sources, ReportWants::default());
        let body = without_thinking(&deps.write(&model, &[(messages[0].0, &messages[0].1), (messages[1].0, &messages[1].1)])?);
        if body.is_empty() { Err("The model wrote no report.".to_owned()) } else { Ok(body) }
    });
    let body = written.inspect_err(|_| failed())?;
    let title = report_title(&body, &question);
    let text = assemble_report(&body, &sources, is_hebrew(&question));
    let doc = deps.save(&title, &text);
    let mut done = vec![("phase", string("done"))];
    if let Some((id, ver)) = &doc {
        done.push(("doc", object(vec![("id", string(id.as_str())), ("title", string(title.as_str())), ("ver", number(ver))])));
    }
    deps.revise_plan(&plan_id, object(done));
    let tally = format!("{} of {} sub-agents, {} sources", found.len(), ended.len(), sources.len());
    Ok(match doc {
        Some((id, ver)) => {
            let words = text.split(js_space).filter(|w| !w.is_empty()).count();
            format!("Saved v{ver} ({words} words). The user sees it at #/docs/{id}.\n({tally}.) The report, for your short answer (do not repeat it):\n\n{}", js::head(&body, 1500))
        }
        None => format!("({tally}; this chat keeps no documents, so give the user the report below as your answer.)\n\n{text}"),
    })
}
