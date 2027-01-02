//! `web_search` and `web_fetch` of a hosted chat, with the chat's web settings as the app applies them
//! (`withFilter`, `searchWeb`, `searchBackends` of the TypeScript): only or never these sites, how deep, safe search,
//! the chosen engine. The settings are read at every call, so a change counts at once; where they cannot be read,
//! neither tool is offered. Every page goes through the same public-address check as `web_fetch`.
//!
//! Less than the app: no keyed search (the keys stay with the app), no DuckDuckGo Lite (it takes a POST), no Tor.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use kesher_base::json::{Value, Wire};
use kesher_core::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};
use kesher_core::agent::command_api::{CommandHost, CommandSpec, ShellResult};
use kesher_core::agent::execute::CallInfo;
use kesher_core::agent_files::Roots;
use kesher_core::model_hosts::tools::{HostedTool, Runners};
use kesher_core::net::url::Url;

use crate::chat_hosts::SystemWeb;
use crate::registry;
use crate::system_tools::{fetch_public, site_name, system_specs, SystemTools, Web, WebPrefs};
use crate::web_parse::{looks_blocked, parse_bing, parse_ecosia, parse_mojeek, parse_search_results, parse_startpage, parse_yahoo, relevant_hits, Hit};

/// The most words a search query may have.
const MAX_QUERY_WORDS: usize = 12;
const SHORT_QUERY: &str = "Write a short search query of the key words, or skip searching if it isn't needed.";
const MAX_RESULTS_PAGE: u64 = 2 << 20;
const BACKEND_TIMEOUT_MS: u64 = 12_000;
const REMEMBER: Duration = Duration::from_secs(30 * 60);
const BLOCK_COOLDOWN: Duration = Duration::from_secs(30 * 60);
const BROWSER: [(&str, &str); 3] = [
    ("user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
    ("accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
    ("accept-language", "en-US,en;q=0.9,he;q=0.8"),
];
const BACKENDS: [&str; 6] = ["duckduckgo", "yahoo", "startpage", "mojeek", "ecosia", "bing"];

/// A chat's web settings with the settings page's filter.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ChatPrefs {
    /// Search and read only these sites.
    pub only: Vec<String>,
    /// Never these.
    pub never: Vec<String>,
    /// `quick`, `deep`, or else normal.
    pub depth: String,
    /// `strict`, `off`, or else moderate.
    pub safe: String,
    /// The engine chosen in Settings.
    pub engine: String,
}

fn read(file: PathBuf) -> Option<Value> {
    std::fs::read_to_string(file).ok().and_then(|text| Value::parse(&text))
}

fn texts(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

/// The web settings of a chat of `data`; `None` when its record or the settings cannot be read.
pub fn chat_prefs(data: &Path, chat: &str) -> Option<ChatPrefs> {
    if chat.is_empty() || !chat.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return None;
    }
    let record = read(data.join("library/conversations").join(format!("{chat}.json")))?;
    let settings = read(data.join("config.json"))?;
    let web = record.get("web");
    let filter = settings.get("webFilter");
    let said = |of: Option<&Value>, key: &str| of.and_then(|v| v.get(key)).and_then(Value::as_str).unwrap_or_default().to_string();
    let mut never = texts(web.and_then(|w| w.get("never")));
    never.extend(texts(filter.and_then(|f| f.get("blocked"))));
    Some(ChatPrefs {
        only: texts(web.and_then(|w| w.get("only"))),
        never,
        depth: said(web, "depth"),
        safe: said(filter, "safeSearch"),
        engine: settings.get("webEngine").and_then(Value::as_str).unwrap_or_default().to_string(),
    })
}

/// How many results, and what to do with them.
fn depth(name: &str) -> (usize, &'static str) {
    match name {
        "quick" => (5, "Answer from these results; open at most one page if you must."),
        "deep" => (20, "Research deeply: open at least 5 different pages with web_fetch (different sites where you can), compare them, then answer."),
        _ => (10, "Open the 2-3 most useful pages with web_fetch before answering."),
    }
}

/// Whether the text is a search and not a sentence or a command to the assistant.
fn is_search_query(query: &str) -> bool {
    const ENGLISH: [&str; 9] = ["create", "make", "write", "generate", "draw", "compose", "design", "build", "produce"];
    const HEBREW: [&str; 12] = ["תיצור", "צור", "תעשה", "עשה", "תכתוב", "כתוב", "תצייר", "צייר", "תכין", "הכן", "תבנה", "בנה"];
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    let first = words.iter().find(|w| !matches!(w.as_str(), "please" | "pls"));
    let command = first.is_some_and(|w| {
        let word: String = w.chars().take_while(|c| c.is_alphabetic()).collect();
        ENGLISH.contains(&word.as_str()) || HEBREW.contains(&word.as_str()) || matches!(word.as_str(), "תלחין" | "תחבר")
    });
    words.len() <= MAX_QUERY_WORDS && !command
}

fn encoded(text: &str) -> String {
    text.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

fn address(backend: &str, query: &str, safe: &str, page: u32) -> String {
    let q = encoded(query);
    match backend {
        "duckduckgo" => {
            let kp = match safe {
                "strict" => "1",
                "off" => "-2",
                _ => "-1",
            };
            let more = if page > 1 { "&s=30&dc=31" } else { "" };
            format!("https://html.duckduckgo.com/html/?q={q}&kp={kp}{more}")
        }
        "yahoo" => format!("https://search.yahoo.com/search?p={q}"),
        "startpage" => format!("https://www.startpage.com/sp/search?query={q}"),
        "mojeek" => format!("https://www.mojeek.com/search?q={q}{}", if safe == "strict" { "&safe=1" } else { "" }),
        "ecosia" => format!("https://www.ecosia.org/search?q={q}"),
        _ => {
            let adult = match safe {
                "strict" => "&adlt=strict",
                "off" => "&adlt=off",
                _ => "",
            };
            format!("https://www.bing.com/search?q={q}&setlang=en{adult}")
        }
    }
}

fn parse(backend: &str, html: &str) -> Vec<Hit> {
    match backend {
        "duckduckgo" => parse_search_results(html),
        "yahoo" => parse_yahoo(html),
        "startpage" => parse_startpage(html),
        "mojeek" => parse_mojeek(html),
        "ecosia" => parse_ecosia(html),
        _ => parse_bing(html),
    }
}

/// The engine that answered last, and those that blocked lately (until when, and how many times in a row).
#[derive(Default)]
struct Memory {
    good: Option<(&'static str, Instant)>,
    cooling: HashMap<&'static str, (Instant, u32)>,
}

fn memory() -> std::sync::MutexGuard<'static, Memory> {
    static MEMORY: OnceLock<Mutex<Memory>> = OnceLock::new();
    MEMORY.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner)
}

/// The engines in the order to try: the chosen one, the one that answered lately, then the rest.
fn order(chosen: &str, memory: &Memory) -> Vec<&'static str> {
    let good = memory.good.filter(|(_, at)| at.elapsed() < REMEMBER).map(|(name, _)| name);
    let mut all = BACKENDS.to_vec();
    all.sort_by_key(|name| (*name != chosen, Some(*name) != good));
    all
}

fn results_page(web: &mut dyn Web, backend: &str, url: &str, stop: &AtomicBool) -> Result<Vec<Hit>, String> {
    let url = Url::parse(url).ok_or("Invalid URL")?;
    let (response, _) = fetch_public(web, &url, &BROWSER, BACKEND_TIMEOUT_MS, stop).map_err(|e| e.why())?;
    if matches!(response.status, 202 | 403 | 429) {
        return Err(format!("Search answered {} (a bot check or rate limit).", response.status));
    }
    if !(200..300).contains(&response.status) {
        return Err(format!("Search answered {}.", response.status));
    }
    let mut body = Vec::new();
    response.body.take(MAX_RESULTS_PAGE).read_to_end(&mut body).map_err(|e| e.to_string())?;
    let html = String::from_utf8_lossy(&body);
    let hits = parse(backend, &html);
    if hits.is_empty() {
        return Err(if looks_blocked(&html) { "Answered a bot-check page." } else { "No results on the page." }.to_string());
    }
    Ok(hits)
}

fn on_one_of(url: &str, sites: &[String]) -> bool {
    let Some(host) = Url::parse(url).map(|u| u.host.to_ascii_lowercase()) else { return false };
    let host = host.strip_prefix("www.").unwrap_or(&host);
    sites.iter().any(|site| host == site || host.ends_with(&format!(".{site}")))
}

/// The search itself: its results and the engine that gave them.
fn search(web: &mut dyn Web, prefs: &ChatPrefs, query: &str, stop: &AtomicBool) -> Result<(Vec<Hit>, &'static str), String> {
    let sites = |list: &[String], most: usize| list.iter().map(|s| site_name(s)).filter(|s| !s.is_empty()).take(most).collect::<Vec<_>>();
    let (only, never) = (sites(&prefs.only, 10), sites(&prefs.never, 30));
    let (most, _) = depth(&prefs.depth);
    let asked = if only.is_empty() { query.to_string() } else { format!("{query} {}", only.iter().map(|d| format!("site:{d}")).collect::<Vec<_>>().join(" OR ")) };
    let first = order(&prefs.engine, &memory());
    let (mut failures, mut empty) = (Vec::new(), false);
    for name in first {
        if stop.load(std::sync::atomic::Ordering::Relaxed) {
            return Err("Stopped.".to_string());
        }
        if memory().cooling.get(name).is_some_and(|(until, _)| Instant::now() < *until) {
            failures.push(format!("{name}: Skipped, blocked lately."));
            continue;
        }
        let read = results_page(web, name, &address(name, &asked, &prefs.safe, 1), stop).and_then(|hits| {
            let (kept, irrelevant) = relevant_hits(&asked, &hits);
            if irrelevant {
                Err(format!("Irrelevant results ({} of {} match the query), likely a bot page.", kept.len(), hits.len()))
            } else {
                Ok(kept)
            }
        });
        match read {
            Ok(mut hits) => {
                {
                    let mut memory = memory();
                    memory.good = Some((name, Instant::now()));
                    memory.cooling.remove(name);
                }
                if most > 10 && name == "duckduckgo" && hits.len() >= 8 {
                    let more = results_page(web, name, &address(name, &asked, &prefs.safe, 2), stop).unwrap_or_default();
                    hits.extend(relevant_hits(&asked, &more).0);
                }
                let mut seen = std::collections::HashSet::new();
                hits.retain(|h| (only.is_empty() || on_one_of(&h.url, &only)) && !on_one_of(&h.url, &never) && seen.insert(h.url.clone()));
                hits.truncate(most);
                return Ok((hits, name));
            }
            Err(why) => {
                if why.starts_with("Search answered 202") || why.starts_with("Search answered 403") || why.starts_with("Search answered 429") || why.starts_with("Answered a bot-check") {
                    let mut memory = memory();
                    let strikes = memory.cooling.get(name).map_or(0, |(_, n)| *n) + 1;
                    let pause = (BLOCK_COOLDOWN * (1 << (strikes - 1).min(3))).min(BLOCK_COOLDOWN * 8);
                    memory.cooling.insert(name, (Instant::now() + pause, strikes));
                }
                empty |= ["No results", "Answered a bot", "Irrelevant"].iter().any(|w| why.starts_with(w));
                failures.push(format!("{name}: {why}"));
            }
        }
    }
    if empty {
        return Ok((Vec::new(), ""));
    }
    Err(format!("Web search failed on every backend. {}", failures.join(" ")))
}

/// `web_search`'s answer.
fn answer(web: &mut dyn Web, prefs: &ChatPrefs, query: &str, stop: &AtomicBool) -> Result<String, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("Give a search query.".to_string());
    }
    if !is_search_query(query) {
        return Err(SHORT_QUERY.to_string());
    }
    let (hits, engine) = search(web, prefs, query, stop)?;
    if hits.is_empty() {
        return Ok(if prefs.only.is_empty() { "No results.".to_string() } else { format!("No results on {} (this chat searches only there).", prefs.only.join(", ")) });
    }
    let mut limits = Vec::new();
    if !prefs.only.is_empty() {
        limits.push(format!("This chat searches only: {}.", prefs.only.join(", ")));
    }
    if !prefs.never.is_empty() {
        limits.push(format!("Never use: {}.", prefs.never.join(", ")));
    }
    limits.push(depth(&prefs.depth).1.to_string());
    let rows: Vec<String> = hits.iter().enumerate().map(|(i, h)| format!("{}. {}\n   {}\n   {}", i + 1, h.title, h.url, h.snippet)).collect();
    let by = if engine.is_empty() { String::new() } else { format!(" Answered by: {engine}.") };
    Ok(format!("{}\n\n({}{by})", rows.join("\n"), limits.join(" ")))
}

/// No program is run for a page.
struct NoCommands;

impl CommandHost for NoCommands {
    fn run(&mut self, _: &CommandSpec, _: &AtomicBool, _: &mut dyn FnMut(&str)) -> ShellResult {
        ShellResult { output: String::new(), code: kesher_base::json::Nullable(None), status: "Nothing is run here.".to_string() }
    }
}

/// `web_fetch` over `web`, within the chat's sites.
fn page<W: Web>(web: &mut W, prefs: &ChatPrefs, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
    let (mut commands, mut changed) = (NoCommands, |_: PathBuf, _: Option<String>| {});
    let prefs = WebPrefs { only: prefs.only.clone(), never: prefs.never.clone(), onion: false };
    let mut tools = SystemTools { roots: Roots { workspace: None, extra: Vec::new() }, platform: "linux", cwd: String::new(), commands: &mut commands, web, prefs, changed: &mut changed };
    tools.call(call, stop)
}

/// The two tools of one run.
struct ChatWeb<W> {
    data: PathBuf,
    chat: String,
    web: W,
}

impl<W: Web + Send> ChatWeb<W> {
    fn prefs(&self) -> Option<ChatPrefs> {
        chat_prefs(&self.data, &self.chat)
    }
}

impl<W: Web + Send> ToolRunner for ChatWeb<W> {
    fn specs(&self) -> Vec<ToolSpec> {
        if self.prefs().is_none() {
            return Vec::new();
        }
        let mut specs: Vec<ToolSpec> = registry::own("web_search").map(|t| t.spec).into_iter().collect();
        specs.extend(system_specs().into_iter().filter(|s| s.name == "web_fetch"));
        specs
    }

    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        let prefs = self.prefs().ok_or("The web settings cannot be read, so nothing is opened.")?;
        match call.name.as_str() {
            "web_search" => {
                let query = call.arguments.get("query").and_then(Value::as_str).unwrap_or_default();
                let text = answer(&mut self.web, &prefs, query, stop)?;
                ToolOutput::from_value(&Value::Obj(vec![("output".to_string(), Value::Str(text))])).ok_or_else(|| "no output".to_string())
            }
            "web_fetch" => page(&mut self.web, &prefs, call, stop),
            name => Err(format!("There is no tool called \"{name}\".")),
        }
    }
}

impl<W: Web + Send> HostedTool for ChatWeb<W> {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        matches!(call.name.as_str(), "web_search" | "web_fetch").then(|| CallInfo { risk: "read".to_string(), ..CallInfo::default() })
    }
}

/// The two web tools of one run of a chat of `data`, over `web`.
pub fn web_runner<W: Web + Send + 'static>(data: &Path, chat: &str, web: W) -> Box<dyn HostedTool> {
    Box::new(ChatWeb { data: data.to_path_buf(), chat: chat.to_string(), web })
}

/// The runners of `make`, with the two web tools for every chat of `data` whose web settings can be read.
pub fn with_web(make: Box<Runners>, data: &Path) -> Box<Runners> {
    let data = data.to_path_buf();
    Box::new(move |chat, folder| {
        let mut runners = make(chat, folder);
        runners.push(web_runner(&data, chat, SystemWeb));
        runners
    })
}
