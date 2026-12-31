//! Deep research (MD-27): the pure parts of `packages/core/src/deep-research.ts`: change both together. Not ported:
//! `deepResearchTool` and `researchReport`, which run the agents. Library only, nothing calls it yet.

use std::collections::HashSet;
use std::sync::LazyLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{self, pattern};

use crate::agent_rules::js_space;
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
