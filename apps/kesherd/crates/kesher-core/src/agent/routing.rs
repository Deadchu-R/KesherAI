//! Which tools a message gets (session.ts `loadTool`, `loadToolsFor`, `specs`, `askGate`, `routeMessage`, budget.ts
//! `capTools`, and search-query.ts): the loaded tools and their order, the list sent to the model, the router's answer
//! applied to the messages, and the search query of a message.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::AtomicBool;
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::api::{AgentMessage, ModelReply, ModelRequest, ModelTurn, Role, ToolSpec};
use super::js::{found, head, js_space, len, one_space, pattern, trim};
use super::text::{gate_view, sort_specs};
use super::usage::size_of;
use crate::json::Value;

/// The tool that loads the others when tool search is on.
pub const FIND_TOOLS_TOOL: &str = "more_tools";
/// The per-turn cap on tools sent in full.
pub const DEFAULT_TOOL_CAP: usize = 24;
const MIN_EXTRA_TOOLS: usize = 6;
/// The file and command tools: as core tools they never leave the request (budget.ts `FILE_TOOLS`).
const FILE_TOOLS: [&str; 6] = ["read_file", "write_file", "edit_file", "list_files", "search", "run_command"];
const SMALL_TURN_CHARS: usize = 16_000;

const COMMON_TOOL_WORDS: &str = "make get set list read write edit find open run use add file files the new change graph graphs status tool tools web search fetch computer app unity unreal project code check";

/// The tools loaded in full so far, and when each was loaded.
#[derive(Debug, Default, Clone)]
pub struct Loaded {
    names: HashSet<String>,
    rank: HashMap<String, i64>,
    tick: i64,
    since: i64,
}

impl Loaded {
    /// Loads a tool and makes it the newest.
    pub fn load(&mut self, name: &str) {
        self.names.insert(name.to_string());
        self.tick += 1;
        self.rank.insert(name.to_string(), self.tick);
    }

    /// A new user message: what is loaded after this ranks above the rest.
    pub fn new_message(&mut self) {
        self.since = self.tick;
    }

    /// Whether a tool is loaded.
    pub fn has(&self, name: &str) -> bool {
        self.names.contains(name)
    }

    /// Loads the tools the text names (by name or a telling word of it); those already used stay loaded.
    /// `tools` in registry order.
    pub fn load_for(&mut self, text: &str, tools: &[&str], used: &HashSet<&str>) {
        static WORD: OnceLock<RegexMatcher> = OnceLock::new();
        let letter = WORD.get_or_init(|| pattern(r"[\p{L}\p{N}]", false));
        let lower = text.to_lowercase();
        let words: HashSet<&str> = lower.split(|c: char| if c.is_ascii() { !c.is_ascii_alphanumeric() } else { !found(letter, c.encode_utf8(&mut [0; 4])) }).filter(|w| !w.is_empty()).collect();
        for name in tools {
            let mut own = name.split('_').filter(|w| len(w) > 2 && !COMMON_TOOL_WORDS.split(' ').any(|c| c == *w));
            if lower.contains(name) || own.any(|w| words.contains(w)) {
                self.load(name);
            } else if used.contains(name) {
                self.names.insert(name.to_string());
            }
        }
    }
}

/// The tools kept in full under the cap, and the names of those left out.
fn cap_tools<'a>(full: &[&'a ToolSpec], core: &[String], loaded: &Loaded, cap: usize, keep_core: bool) -> (Vec<&'a ToolSpec>, Vec<&'a str>) {
    let is_core = |t: &ToolSpec| core.contains(&t.name);
    let rank = |name: &str| loaded.rank.get(name).copied().unwrap_or(-1);
    let kept: HashSet<&str> = if keep_core {
        let room = MIN_EXTRA_TOOLS.max(cap.saturating_sub(full.iter().filter(|t| is_core(t)).count()));
        let mut extra: Vec<&ToolSpec> = full.iter().copied().filter(|t| !is_core(t)).collect();
        extra.sort_by_key(|t| std::cmp::Reverse(rank(&t.name)));
        full.iter().copied().filter(|t| is_core(t)).chain(extra.into_iter().take(room)).map(|t| t.name.as_str()).collect()
    } else {
        let limit = 1.max(cap).max(full.iter().filter(|t| is_core(t)).count());
        if full.len() <= limit {
            return (full.to_vec(), Vec::new());
        }
        let files = full.iter().filter(|t| is_core(t) && FILE_TOOLS.contains(&t.name.as_str())).count();
        let keep_files = files + MIN_EXTRA_TOOLS <= limit;
        let score = |name: &str| {
            let r = rank(name);
            let place = core.iter().position(|c| c == name).map(|i| i as i64);
            match place {
                Some(i) if keep_files && FILE_TOOLS.contains(&name) => 3_000_000_000 - i,
                _ if r > loaded.since => 2_000_000_000 + r,
                Some(i) => 1_000_000_000 - i,
                None => r,
            }
        };
        let mut sorted = full.to_vec();
        sorted.sort_by_key(|t| std::cmp::Reverse(score(&t.name)));
        sorted.into_iter().take(limit).map(|t| t.name.as_str()).collect()
    };
    let keep = full.iter().copied().filter(|t| kept.contains(t.name.as_str())).collect();
    let over = full.iter().filter(|t| !kept.contains(t.name.as_str())).map(|t| t.name.as_str()).collect();
    (keep, over)
}

/// What the list of tools depends on.
pub struct ToolList<'a> {
    /// The registry's tools.
    pub tools: &'a [ToolSpec],
    /// The session's own specs that come first: `ask_user`, `request_access`.
    pub always: &'a [ToolSpec],
    /// The ones that depend on the chat, in order: todo, present_plan, tool_output, full_output, as they apply.
    pub extra: &'a [ToolSpec],
    /// Names held back for this message.
    pub hidden: &'a HashSet<String>,
    /// Tool search's core tools; empty when tool search is off.
    pub core: &'a [String],
    /// The cap on tools sent in full.
    pub cap: usize,
    /// Whether the start of the request is kept stable (core tools never leave, nothing is hidden).
    pub stable_prefix: bool,
}

/// Whether the task list tool is offered: a list is open, or a tool that does work with steps is there.
pub fn offers_todo(names: &[&str], list_open: bool) -> bool {
    const PREFIXES: [&str; 5] = ["browser_", "computer_", "unity_", "unreal_", "godot_"];
    const STARTS: [&str; 4] = ["write_file", "edit_file", "run_command", "build_executable"];
    list_open || names.iter().any(|n| STARTS.iter().chain(&PREFIXES).any(|p| n.starts_with(p)) || ["document", "sheet", "slides", "delegate"].contains(n))
}

/// The first sentence of a description, at most 90 characters.
fn short(description: &str) -> &str {
    let end = description.match_indices('.').map(|(i, _)| i + 1).find(|i| description[*i..].starts_with(js_space));
    head(end.map_or(description, |i| &description[..i]), 90)
}

/// The tools sent with a request, and the characters the cap left out.
pub fn specs(list: &ToolList, loaded: &Loaded) -> (Vec<ToolSpec>, usize) {
    let all: Vec<ToolSpec> = sort_specs(list.tools).into_iter().filter(|t| list.stable_prefix || !list.hidden.contains(&t.name)).collect();
    let mut out: Vec<ToolSpec> = list.always.to_vec();
    if list.core.is_empty() {
        out.extend(all);
        out.extend_from_slice(list.extra);
        return (out, 0);
    }
    let is_core = |t: &ToolSpec| list.core.contains(&t.name);
    let offered: Vec<&ToolSpec> = all.iter().filter(|t| is_core(t)).chain(all.iter().filter(|t| !is_core(t) && loaded.has(&t.name))).collect();
    let (full, over) = cap_tools(&offered, list.core, loaded, list.cap, list.stable_prefix);
    let capped = if over.is_empty() {
        0
    } else {
        let left: Vec<ToolSpec> = offered.iter().filter(|t| over.contains(&t.name.as_str())).map(|t| (*t).clone()).collect();
        len(&crate::json::Wire::to_value(&left).write())
    };
    out.extend(full.iter().filter(|t| is_core(t)).map(|t| (*t).clone()));
    let loaded_full = full.iter().filter(|t| !is_core(t)).map(|t| (*t).clone());
    if all.iter().any(|t| !full.iter().any(|f| f.name == t.name)) {
        let catalogue: Vec<String> = all.iter().map(|t| format!("{} ({})", t.name, short(&t.description))).collect();
        let schema = r#"{"type":"object","properties":{"names":{"type":"array","items":{"type":"string"},"description":"Tool names from the list."}},"required":["names"]}"#;
        out.push(ToolSpec {
            name: FIND_TOOLS_TOOL.to_string(),
            description: format!("Load more tools before using them (their full instructions come with the next step; the ones already in your list are loaded). Available: {}", catalogue.join("; ")),
            input_schema: Value::parse(schema).unwrap_or(Value::Null),
            defer_loading: None,
        });
    }
    out.extend_from_slice(list.extra);
    out.extend(loaded_full);
    (out, capped)
}

/// One step of the gate's small model with only its own tools; `None` when the main model should take over.
pub fn ask_gate(model: &mut dyn ModelTurn, allowed: &HashSet<String>, registry: &[ToolSpec], conversation: &[AgentMessage], stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Option<ModelReply> {
    let tools: Vec<ToolSpec> = sort_specs(registry).into_iter().filter(|t| allowed.contains(&t.name)).collect();
    let request = ModelRequest { messages: gate_view(conversation), tools, max_tokens: None, json_schema: None, thinking_budget: None, temperature: None };
    let reply = model.turn(&request, stop, on_text).ok()?;
    if stop.load(std::sync::atomic::Ordering::Relaxed) || (trim(&reply.text).is_empty() && reply.tool_calls.is_empty()) {
        return None;
    }
    let ours = reply.tool_calls.iter().all(|c| request.tools.iter().any(|t| t.name == c.name));
    ours.then_some(reply)
}

/// What the router answered for one message.
#[derive(Debug, Clone, Default)]
pub struct Route {
    /// The tools to load, the first pick first.
    pub tools: Vec<String>,
    /// A note added to the message.
    pub note: String,
    /// Tools held back.
    pub hide: HashSet<String>,
    /// The smaller model for a simple turn.
    pub small: Option<String>,
    /// The gate's English for the message.
    pub input: String,
}

/// What applying a route did.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Routed {
    /// The text of the `gate_input` event, when the message was replaced.
    pub gate_input: Option<String>,
    /// The smaller model that answers this turn.
    pub small: Option<String>,
}

/// Applies the router's answer to the message `send` just added (`text` is the user's own words).
pub fn apply_route(route: &Route, text: &str, messages: &mut [AgentMessage], registry: &[&str], loaded: &mut Loaded) -> Routed {
    let mut out = Routed::default();
    let count = messages.len();
    if let Some(m) = messages.last_mut().filter(|m| m.role == Role::User && !route.input.is_empty()) {
        if let Some(rest) = m.content.strip_prefix(text) {
            m.content = format!("{}{rest}", route.input);
            out.gate_input = Some(route.input.clone());
        }
    }
    for name in route.tools.iter().rev().filter(|n| registry.contains(&n.as_str())) {
        loaded.load(name);
    }
    let pictures = count > 0 && messages[count - 1].images.as_ref().is_some_and(|i| !i.is_empty());
    if route.small.is_some() && size_of(messages) <= SMALL_TURN_CHARS && !pictures {
        out.small = route.small.clone();
    }
    if let Some(m) = messages.last_mut().filter(|m| m.role == Role::User && !route.note.is_empty()) {
        m.content = format!("{}\n\n{}", m.content, route.note);
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------------
// search-query.ts

const EN_STOP: &str = "what whats what's which who whom whose when where why how is are was were be been am do does did can could would should will shall may might please pls tell me us my i we you your the a an of for about to on in at is it its this that these those there any some give show find look up search google check know want need like let lets let's just hey hi hello thanks thank";
const HE_STOP: &str = "מה מהו מהי מהם מהן איך איזה איזו אילו מתי איפה היכן כמה האם למה מדוע מי מיהו מי־ תגיד תגידי תגיד־לי תספר תספרי תראה תראי תחפש תחפשי חפש חפשי תמצא תמצאי מצא אפשר בבקשה לי לנו אותי את אתה אתם יש אם זה זו זאת הזה הזאת";
const HE_PLACES: &str = "חיפה תל ירושלים אילת נתניה אשדוד אשקלון רמת הרצליה חולון פתח ראשון רחובות טבריה נצרת עכו קריות קיסריה עפולה כרמיאל בית באר מודיעין בני כפר הוד רעננה נהריה צפת דימונה לונדון פריז ברלין רומא ניו אמסטרדם ברצלונה מדריד וינה פראג אתונה איסטנבול דובאי בודפשט";

fn listed(list: &str, word: &str) -> bool {
    list.split(' ').any(|w| w == word)
}

/// A place with its preposition ("בחיפה") without it.
fn hebrew_word(w: &str) -> &str {
    let count = len(w);
    let mut chars = w.chars();
    if !chars.next().is_some_and(|c| "בלמ".contains(c)) {
        return w;
    }
    let one = chars.as_str();
    if count >= 3 && listed(HE_PLACES, one) {
        return one;
    }
    match one.strip_prefix('ה') {
        Some(two) if count >= 5 && listed(HE_PLACES, two) => two,
        _ => w,
    }
}

/// The search query of a message, by rules.
pub fn search_query_of(typed: &str) -> String {
    static LETTER: OnceLock<RegexMatcher> = OnceLock::new();
    let letter = LETTER.get_or_init(|| pattern(r"[\p{L}0-9]", false));
    // Addresses and punctuation off.
    let text: String = typed.split_inclusive(js_space).map(|w| match w.find("http://").or_else(|| w.find("https://")) {
        Some(at) if !w[at..].trim_end_matches(js_space).ends_with("//") => format!("{} {}", &w[..at], &w[w.trim_end_matches(js_space).len()..]),
        _ => w.to_string(),
    }).collect();
    let chars: Vec<char> = text.chars().map(|c| if "?!؟\"“”„«»()[]{}<>,;".contains(c) { ' ' } else { c }).collect();
    let digit = |i: Option<usize>, v: &[char]| i.and_then(|i| v.get(i)).is_some_and(char::is_ascii_digit);
    // A dot, colon or slash stays only between digits.
    let chars: Vec<char> = chars.iter().enumerate().map(|(i, &c)| if ".:/".contains(c) && !(digit(i.checked_sub(1), &chars) && digit(Some(i + 1), &chars)) { ' ' } else { c }).collect();
    // A hyphen stays only inside a word.
    let inside = |i: Option<usize>| i.and_then(|i| chars.get(i)).is_some_and(|c| found(letter, c.encode_utf8(&mut [0; 4])));
    let text: String = chars.iter().enumerate().map(|(i, &c)| if c == '-' && !(inside(i.checked_sub(1)) && inside(Some(i + 1))) { ' ' } else { c }).collect();
    let spaced = one_space(&text);
    let clean = trim(&spaced);
    let kept: Vec<&str> = clean
        .split(' ')
        .filter(|w| !w.is_empty())
        .filter(|w| !listed(EN_STOP, &w.to_lowercase().replace('’', "'")) && !listed(HE_STOP, w))
        .map(|w| if w.chars().any(|c| ('\u{590}'..='\u{5ff}').contains(&c)) { hebrew_word(w) } else { w })
        // "מזג האוויר" is searched as "מזג אוויר".
        .map(|w| match w {
            "האוויר" => "אוויר",
            "המזג" => "מזג",
            w => w,
        })
        .take(12)
        .collect();
    let out = kept.join(" ");
    if !out.is_empty() {
        out
    } else if !clean.is_empty() {
        head(clean, 200).to_string()
    } else {
        head(trim(typed), 200).to_string()
    }
}

/// What the small model is asked for a long message's query.
pub const QUERY_SYSTEM: &str = "Write one short web-search query (2 to 7 key words, same language as the message, no punctuation, keep names, places and dates) for the user's message. Reply with the query only.";

/// The small model asked for a query: the system words and the message.
pub type AskQuery<'a> = dyn Fn(&str, &str) -> Option<String> + 'a;

/// The query and who wrote it: the model's when the rules' one is long and its answer is a short line. The time budget
/// is the model's to keep.
pub fn search_query_for(typed: &str, ask: Option<&AskQuery<'_>>) -> (String, &'static str) {
    let rules = search_query_of(typed);
    let long = rules.split(' ').count() > 3;
    if let Some(raw) = ask.filter(|_| long).and_then(|ask| ask(QUERY_SYSTEM, head(typed, 300))) {
        let quotes = |c: char| js_space(c) || matches!(c, '"' | '\'' | '`');
        let line = raw.trim_matches(quotes).split('\n').next().unwrap_or_default();
        let spaced = one_space(line);
        let q = trim(&spaced);
        if !q.is_empty() && q.split(' ').count() <= 9 && len(q) <= 100 {
            return (q.to_string(), "model");
        }
    }
    (rules, "rules")
}
