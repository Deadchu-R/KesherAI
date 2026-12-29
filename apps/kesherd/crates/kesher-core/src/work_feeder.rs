//! The work feeder's decisions (UA2): which open items of the work list and the ready tasks become tasks now, for which
//! executor, and why the others were left. As the pure functions of packages/core/src/work-feeder.ts (`itemKey`,
//! `itemAfter`, `kesherdRows`, `readyTasks`, `pathsOutside`, `planFeed`): change them together. Library only, nothing
//! calls it yet.
//!
//! The lists' own parsing (`workListLines`, `openWorkItems`, `heldDrafts`, `categoryFromTitle` of `@kesher/shared`) is not
//! here: the caller passes what they gave ([`WorkLine`], [`OpenItem`], [`Draft`], [`FeedInput::category_of_title`]).
//! The regular expressions that need a look-behind are written by hand; the rest are fixed patterns of the crate.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;
use kesher_base::js;

use crate::agent_rules::{found, js_space, pattern};
use crate::tasks::policy::matches_any;
use crate::tasks::sensitivity::{task_sensitivity, Task};

/// The feeder's numbers that the decisions use.
pub struct Feed;

impl Feed {
    /// The category that goes before the usual order (Roee 23.12: the Rust work first, until it ends).
    pub const FIRST: &'static str = "redesign";
}

/// The id of the "split the list" task in the feeder's memory.
pub const SPLIT_ID: &str = "split";

/// The Rust check of a kesherd item, when the owner put `cargo test` on the allowed command list.
const RUST_CHECK: &str = "cargo test --manifest-path apps/kesherd/Cargo.toml --workspace --locked";

/// What every fed task is told besides the item's own text.
const FEED_RULES: &str = "Before you start, search whether this is already in the code (the list can lag behind it). If it is all there, change nothing and say so. If it is bigger than one run, build one complete part with its tests and say exactly what is left.";

/// The executors the feeder makes tasks for, in the order they are tried.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FeedExecutor {
    Codex,
    Ghostcli,
    Claude,
}

impl FeedExecutor {
    /// The name the inbox uses.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Ghostcli => "ghostcli",
            Self::Claude => "claude",
        }
    }
}

/// One executor's room now.
#[derive(Debug, Clone, Copy)]
pub struct FeedLane {
    pub executor: FeedExecutor,
    /// New tasks it can use now (0: full or closed).
    pub room: usize,
    /// It may take work (on, signed in, under its cap and quota).
    pub open: bool,
}

/// Why an open item is not ready for an agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum FeedSkip {
    Owner,
    Building,
    Built,
    After,
    Runtime,
    Unclear,
    Tried,
    Large,
    Paths,
    ClaudeOnly,
}

impl FeedSkip {
    /// The word the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Building => "building",
            Self::Built => "built",
            Self::After => "after",
            Self::Runtime => "runtime",
            Self::Unclear => "unclear",
            Self::Tried => "tried",
            Self::Large => "large",
            Self::Paths => "paths",
            Self::ClaudeOnly => "claude-only",
        }
    }
}

/// An item's size.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkSize {
    S,
    M,
    L,
}

impl WorkSize {
    /// `S`, `M` or `L`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::S => "S",
            Self::M => "M",
            Self::L => "L",
        }
    }
}

/// One line of the work list (`workListLines`): its id, title and status (`next` is the one that may be started).
#[derive(Debug, Clone)]
pub struct WorkLine {
    pub id: String,
    pub title: String,
    pub status: String,
}

/// One open item (`openWorkItems`).
#[derive(Debug, Clone)]
pub struct OpenItem {
    pub id: String,
    pub name: String,
    pub text: String,
    /// It waits for the owner.
    pub waits: bool,
}

/// One held draft (`heldDrafts`), in the category order it gives.
#[derive(Debug, Clone)]
pub struct Draft {
    pub item_id: String,
    pub title: String,
    pub goal: String,
    pub category: String,
    pub size: WorkSize,
}

/// What is read of a task on the board.
#[derive(Debug, Clone, Default)]
pub struct BoardTask {
    pub goal: String,
    pub note: String,
}

/// One task to make.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeedPick {
    /// The item's id: `w-…` of the work list, `RT-…` of the ready tasks, [`SPLIT_ID`] for the split.
    pub item_id: String,
    pub executor: FeedExecutor,
    pub title: String,
    pub goal: String,
    pub category: String,
    pub size: WorkSize,
    /// Only for a ready task: narrower than the inbox's allowed paths.
    pub paths: Option<Vec<String>>,
    pub check: Option<String>,
}

/// What [`plan_feed`] reads.
pub struct FeedInput<'a> {
    pub work_list_lines: &'a [WorkLine],
    pub items: &'a [OpenItem],
    pub drafts: &'a [Draft],
    /// docs/READY_TASKS.md ("" when there is none).
    pub ready: &'a str,
    /// docs/KESHERD.md ("" when there is none).
    pub kesherd: &'a str,
    pub tasks: &'a [BoardTask],
    /// Items the feeder already made a task for.
    pub made: &'a HashSet<String>,
    pub lanes: &'a [FeedLane],
    /// Titles of agents that run elsewhere: an item they name is being built.
    pub busy_titles: &'a [String],
    pub allowed_paths: &'a [String],
    pub commands: &'a [String],
    /// At most this many picks.
    pub limit: usize,
    /// Whether a text holds private data: such a task goes only to Claude Code.
    pub holds_private: Option<&'a dyn Fn(&str) -> bool>,
    /// `categoryFromTitle`.
    pub category_of_title: &'a dyn Fn(&str) -> Option<String>,
}

/// What [`plan_feed`] decides.
#[derive(Debug, Default)]
pub struct FeedPlan {
    /// The picks, in the order to make them.
    pub picks: Vec<FeedPick>,
    /// How many more are ready and only wait for a free lane.
    pub ready: usize,
    /// A count per reason, in the order each reason was first met (the TypeScript's object).
    pub skipped: Vec<(FeedSkip, usize)>,
    /// The items to split when nothing is ready.
    pub split: Vec<String>,
}

impl FeedPlan {
    /// How many items were left for this reason.
    pub fn count(&self, why: FeedSkip) -> usize {
        self.skipped.iter().find(|(w, _)| *w == why).map_or(0, |(_, n)| *n)
    }

    fn add(&mut self, why: FeedSkip, more: usize) {
        match self.skipped.iter_mut().find(|(w, _)| *w == why) {
            Some((_, n)) => *n += more,
            None => self.skipped.push((why, more)),
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Small readers of the text, as JavaScript's regular expressions would see it.

/// JavaScript's `\w` for one character (ASCII only).
fn word(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// What `^` and `$` of a multi-line expression see as a line end.
fn terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn at_line_start(s: &str, i: usize) -> bool {
    i == 0 || s[..i].chars().next_back().is_some_and(terminator)
}

fn next_char(s: &str, i: usize) -> usize {
    i + s[i..].chars().next().map_or(1, char::len_utf8)
}

/// The ends (in bytes), best first, of the ways `[A-Z]{1,3}-?[A-Z]?\d{1,4}` matches at the start of `s`.
fn key_ends(s: &str) -> Vec<usize> {
    let b = s.as_bytes();
    let run = |from: usize, f: fn(&u8) -> bool| b[from..].iter().take_while(|c| f(c)).count();
    let mut ends = Vec::new();
    for letters in (1..=run(0, u8::is_ascii_uppercase).min(3)).rev() {
        for dash in [true, false] {
            let mut p = letters;
            if dash {
                if b.get(p) != Some(&b'-') {
                    continue;
                }
                p += 1;
            }
            for letter in [true, false] {
                let mut q = p;
                if letter {
                    if !b.get(q).is_some_and(u8::is_ascii_uppercase) {
                        continue;
                    }
                    q += 1;
                }
                for digits in (1..=run(q, u8::is_ascii_digit).min(4)).rev() {
                    ends.push(q + digits);
                }
            }
        }
    }
    ends
}

/// The end of a key at the start of `s` that stands alone (`\b` after it).
fn key_at(s: &str) -> Option<usize> {
    key_ends(s).into_iter().find(|&e| !word(s[e..].chars().next()))
}

/// Every key in the text (`/\b[A-Z]{1,3}-?[A-Z]?\d{1,4}\b/g`).
fn keys_in(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < text.len() {
        if !word(text[..i].chars().next_back()) {
            if let Some(e) = key_at(&text[i..]) {
                out.push(text[i..i + e].to_string());
                i += e;
                continue;
            }
        }
        i = next_char(text, i);
    }
    out
}

/// An item's own key at the start of its name (`[M] K38: …` → `K38`, `K-G5: …` → `K-G5`).
pub fn item_key(name: &str) -> Option<String> {
    let name = name.trim_matches(js_space);
    let prefixed = name
        .strip_prefix('[')
        .and_then(|r| r.strip_prefix(['S', 'M', 'L']))
        .and_then(|r| r.strip_prefix(']'))
        .map(|r| r.trim_start_matches(js_space));
    [prefixed, Some(name)].into_iter().flatten().find_map(|s| key_at(s).map(|e| s[..e].to_string()))
}

/// The keys an item says it comes after (`After: K30, K-G7.`).
pub fn item_after(text: &str) -> Vec<String> {
    let mut from = 0;
    while let Some(at) = text[from..].find("After:") {
        let start = from + at;
        from = start + 1;
        if word(text[..start].chars().next_back()) {
            continue;
        }
        let rest = &text[start + "After:".len()..];
        // `\s*` gives back what the list needs: at least one character that is not a `.` or a line end.
        let spaces = rest.len() - rest.trim_start_matches(js_space).len();
        let ok = |c: Option<char>| c.is_some_and(|c| c != '.' && c != '\n');
        let begin = (0..=spaces).rev().filter(|&k| rest.is_char_boundary(k)).find(|&k| ok(rest[k..].chars().next()));
        if let Some(k) = begin {
            let list = &rest[k..];
            let end = list.find(['.', '\n']).unwrap_or(list.len());
            return keys_in(&list[..end]);
        }
    }
    Vec::new()
}

/// What docs/KESHERD.md says of its rows.
#[derive(Debug, Default)]
pub struct KesherdRows {
    pub built: HashSet<String>,
    pub blocked: HashSet<String>,
    pub row: HashMap<String, String>,
}

fn matcher(cell: &'static OnceLock<RegexMatcher>, source: &str, any_case: bool) -> &'static RegexMatcher {
    cell.get_or_init(|| pattern(source, any_case))
}

/// What docs/KESHERD.md says of its rows: a line with "(built" is finished ("(part built" is not); the "What is left"
/// table says what a row still waits for (one owner per store D2, the runtime D5: a bigger move, not one agent's task);
/// and each row's own line names the files and the test for whoever builds it.
pub fn kesherd_rows(md: &str) -> KesherdRows {
    static BLOCKED: OnceLock<RegexMatcher> = OnceLock::new();
    static BUILT: OnceLock<RegexMatcher> = OnceLock::new();
    let blocked_re = matcher(&BLOCKED, r"{B}D[245]{B}|{B}TLS{B}|{B}stays? in the app{B}|{B}stay{B}", false);
    let built_re = matcher(&BUILT, r"\(built{B}", true);
    let mut out = KesherdRows::default();
    for line in md.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let Some((key, hours)) = row_head(line) else { continue };
        // A row of the "left" table starts with its hours.
        let numeric = {
            let (whole, frac) = hours.split_once('.').map_or((hours, None), |(w, f)| (w, Some(f)));
            let digits = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit());
            digits(whole) && frac.is_none_or(digits)
        };
        if numeric {
            if hours.parse::<f64>().is_ok_and(|h| h == 0.0) {
                out.built.insert(key);
            } else if found(blocked_re, line) {
                out.blocked.insert(key);
            }
            continue;
        }
        if found(built_re, line) {
            out.built.insert(key.clone());
        }
        let longer = js::len(line) > out.row.get(&key).map_or(0, |r| js::len(r));
        if longer {
            out.row.insert(key, line.trim_matches(js_space).to_string());
        }
    }
    out
}

/// `^\|\s*(KEY)\s*\|\s*([^|]*?)\s*\|`: the key and the second cell of a table row.
fn row_head(line: &str) -> Option<(String, &str)> {
    let rest = line.strip_prefix('|')?.trim_start_matches(js_space);
    let end = key_ends(rest).into_iter().find(|&e| rest[e..].trim_start_matches(js_space).starts_with('|'))?;
    let after = rest[end..].trim_start_matches(js_space).strip_prefix('|')?.trim_start_matches(js_space);
    let cell = &after[..after.find('|')?];
    Some((rest[..end].to_string(), cell.trim_end_matches(js_space)))
}

/// One task of docs/READY_TASKS.md.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadyTask {
    pub id: String,
    pub title: String,
    pub text: String,
    pub size: WorkSize,
    /// Only Claude Code may take it.
    pub claude: bool,
    pub paths: Option<Vec<String>>,
    pub check: Option<String>,
}

/// The text from the first line that is `## Tasks`.
fn tasks_from(md: &str) -> Option<&str> {
    let mut i = 0;
    while i < md.len() {
        if at_line_start(md, i) {
            if let Some(rest) = md[i..].strip_prefix("##") {
                let after = rest.trim_start_matches(js_space);
                if after.len() < rest.len() {
                    if let Some(r) = after.strip_prefix("Tasks") {
                        if !word(r.chars().next()) {
                            return Some(&md[i..]);
                        }
                    }
                }
            }
        }
        i = next_char(md, i);
    }
    None
}

/// `s.split(/^###\s+/m)`.
fn split_blocks(s: &str) -> Vec<&str> {
    let mut blocks = Vec::new();
    let (mut last, mut i) = (0, 0);
    while i < s.len() {
        if at_line_start(s, i) {
            if let Some(rest) = s[i..].strip_prefix("###") {
                let after = rest.trim_start_matches(js_space);
                if after.len() < rest.len() {
                    blocks.push(&s[last..i]);
                    last = s.len() - after.len();
                    i = last;
                    continue;
                }
            }
        }
        i = next_char(s, i);
    }
    blocks.push(&s[last..]);
    blocks
}

/// `block.split(/^##\s/m)[0]`.
fn before_heading(block: &str) -> &str {
    let mut i = 0;
    while i < block.len() {
        if at_line_start(block, i) && block[i..].strip_prefix("##").and_then(|r| r.chars().next()).is_some_and(js_space) {
            return &block[..i];
        }
        i = next_char(block, i);
    }
    block
}

/// `^(RT-\d{1,5})\s*[:—–-]+\s*(.{4,180}?)\s*$`: the id and the title of a task's head line.
fn ready_head(head: &str) -> Option<(String, String)> {
    let rest = head.strip_prefix("RT-")?;
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if !(1..=5).contains(&digits) {
        return None;
    }
    let after = rest[digits..].trim_start_matches(js_space);
    let after = after.trim_start_matches([':', '—', '–', '-']);
    if after.len() == rest[digits..].trim_start_matches(js_space).len() {
        return None;
    }
    let lead = after.len() - after.trim_start_matches(js_space).len();
    let body = after.trim_matches(js_space);
    if body.is_empty() || head.contains(terminator) {
        return None;
    }
    // The leading space gives back what the title needs to reach four characters.
    let give = 4usize.saturating_sub(js::len(body)).min(lead);
    let title: String = after.chars().take(give).chain(body.chars()).collect();
    let units = js::len(&title);
    ((4..=180).contains(&units)).then(|| (format!("RT-{}", &rest[..digits]), title))
}

/// The first place in `s` where `word` stands as a word and `ok` takes what follows; `ok` gives the match's end.
fn word_then(s: &str, w: &str, ok: impl Fn(&str) -> Option<usize>) -> Option<usize> {
    let mut from = 0;
    while let Some(at) = s[from..].find(w) {
        let start = from + at;
        from = start + 1;
        if !word(s[..start].chars().next_back()) {
            if let Some(end) = ok(&s[start + w.len()..]) {
                return Some(start + w.len() + end);
            }
        }
    }
    None
}

/// The line of a task's text that starts with `Size`.
fn size_line(text: &str) -> &str {
    text.split(terminator).find(|l| l.strip_prefix("Size").is_some_and(|r| !word(r.chars().next()))).unwrap_or("")
}

fn meta_paths(meta: &str) -> Vec<String> {
    let mut from = 0;
    let list = loop {
        let Some(at) = meta[from..].find("Paths") else { break None };
        let start = from + at;
        from = start + 1;
        let after = &meta[start + "Paths".len()..];
        let spaces = after.len() - after.trim_start_matches(js_space).len();
        let rest = &after[spaces..];
        if word(meta[..start].chars().next_back()) || spaces == 0 {
            continue;
        }
        if !rest.is_empty() && !rest.starts_with('·') {
            break Some(rest.split('·').next().unwrap_or(""));
        }
        if spaces > 1 {
            break Some("");
        }
    };
    list.unwrap_or("").split(',').map(|p| p.trim_matches(js_space).to_string()).filter(|p| !p.is_empty()).collect()
}

fn meta_size(meta: &str) -> WorkSize {
    let size = word_then(meta, "Size", |r| {
        let rest = r.trim_start_matches(js_space);
        rest.chars().next().filter(|c| r.len() > rest.len() && matches!(c, 'S' | 'M' | 'L'))?;
        (!word(rest[1..].chars().next())).then(|| r.len() - rest.len() + 1)
    })
    .and_then(|end| meta[..end].chars().next_back());
    match size {
        Some('M') => WorkSize::M,
        Some('L') => WorkSize::L,
        _ => WorkSize::S,
    }
}

/// `/^Check:\s*(.+)$/m` without the back quotes, trimmed; `None` when it is empty.
fn check_of(text: &str) -> Option<String> {
    let mut i = 0;
    while i < text.len() {
        if at_line_start(text, i) {
            if let Some(rest) = text[i..].strip_prefix("Check:") {
                let body = rest.trim_start_matches(js_space);
                if !body.is_empty() {
                    let line = &body[..body.find(terminator).unwrap_or(body.len())];
                    let out = line.replace('`', "");
                    let out = out.trim_matches(js_space);
                    return (!out.is_empty()).then(|| out.to_string());
                }
                // Nothing after the spaces: `.+` takes a space that is not a line end, if there is one.
                if rest.chars().any(|c| !terminator(c)) {
                    return None;
                }
            }
        }
        i = next_char(text, i);
    }
    None
}

/// Reads docs/READY_TASKS.md: one block per task under `## Tasks`. `### RT-12: Title`, then a line
/// `Size S · Who ANY · Paths apps/kesherd/**, docs/KESHERD.md` (each part optional; `Who CLAUDE`: only Claude Code), an
/// optional line `Check: <command> && <command>`, then what to build. Blocks that start with DONE are left out.
pub fn ready_tasks(md: &str) -> Vec<ReadyTask> {
    static WHO: OnceLock<RegexMatcher> = OnceLock::new();
    let who = matcher(&WHO, r"{B}Who{S}+CLAUDE{B}", true);
    let Some(from) = tasks_from(md) else { return Vec::new() };
    let mut out = Vec::new();
    for block in split_blocks(from).into_iter().skip(1) {
        let lines: Vec<&str> = before_heading(block).split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
        let text = lines[1..].join("\n");
        let text = text.trim_matches(js_space);
        let Some((id, title)) = ready_head(lines[0]) else { continue };
        if text.is_empty() || text.strip_prefix("DONE").is_some_and(|r| !word(r.chars().next())) {
            continue;
        }
        let meta = size_line(text);
        let paths = meta_paths(meta);
        out.push(ReadyTask {
            id,
            title,
            text: text.to_string(),
            size: meta_size(meta),
            claude: found(who, meta),
            paths: (!paths.is_empty()).then_some(paths),
            check: check_of(text),
        });
    }
    out
}

/// The first folders of this repository a task may be asked to write in: another word with a slash is not a path.
const REPO_TOPS: [&str; 10] = ["apps/", "packages/", "plugins/", "docs/", "tools/", "native/", "integrations/", "scripts/", "services/", ".github/"];

fn path_char(c: char, at_end: bool) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-' || (!at_end && c == '@')
}

/// The end of a path word at the start of `s`: `(?:[\w.@-]+\/)+(?:[\w.-]+\.[a-z]{1,5}|(?=[\s,;:)`]|$))`.
fn path_end(s: &str) -> Option<usize> {
    // The folders, each ending at a slash; fewer of them are tried when the end does not fit.
    let mut folders = Vec::new();
    let mut p = 0;
    loop {
        let len = s[p..].find(|c| !path_char(c, false)).unwrap_or(s.len() - p);
        if len == 0 || !s[p + len..].starts_with('/') {
            break;
        }
        p += len + 1;
        folders.push(p);
    }
    folders.into_iter().rev().find_map(|p| {
        let name = &s[p..];
        let run = name.find(|c| !path_char(c, true)).unwrap_or(name.len());
        // The last dot of the run (not its first character) with a lower-case letter after it.
        let ext = name[..run].bytes().enumerate().rev().find(|&(at, c)| at >= 1 && c == b'.' && name.as_bytes().get(at + 1).is_some_and(u8::is_ascii_lowercase));
        if let Some((at, _)) = ext {
            let letters = name[at + 1..].bytes().take_while(u8::is_ascii_lowercase).count().min(5);
            return Some(p + at + 1 + letters);
        }
        name.chars().next().is_none_or(|c| js_space(c) || matches!(c, ',' | ';' | ':' | ')' | '`')).then_some(p)
    })
}

/// The files or folders a task's text names that lie outside what it may change. A run that needs one of them loses all
/// its work at the end ("outside the allowed paths"), so such an item is not started.
pub fn paths_outside(text: &str, allowed: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i < text.len() {
        let before = text[..i].chars().next_back();
        if before.is_none_or(|c| !(path_char(c, false) || c == '/')) {
            if let Some(end) = path_end(&text[i..]) {
                let p = &text[i..i + end];
                let probe = if p.ends_with('/') { format!("{p}x") } else { p.to_string() };
                if REPO_TOPS.iter().any(|t| p.starts_with(t)) && !matches_any(&probe, allowed) && !out.iter().any(|o| o == p) {
                    out.push(p.to_string());
                }
                i += end;
                continue;
            }
        }
        i = next_char(text, i);
    }
    out
}

/// Words that say an item cannot be done by an agent alone: it needs the owner's word, a key, a download, an install or a
/// release. Wide on purpose: an item left out by mistake waits for a person, one handed out by mistake does harm.
fn needs_owner(text: &str) -> bool {
    static CELL: OnceLock<RegexMatcher> = OnceLock::new();
    let re = matcher(
        &CELL,
        concat!(
            r"{B}(?:api[ -]?keys?|(?:needs?|with|(?:owner|roee)'?s) (?:an? |the |his )?(?:[A-Za-z0-9_-]+ )?(?:key|token|password|credential)s?|downloads?|downloading|installs?|installing|(?:npm|pnpm|pip|apt|winget) (?:add|i)|new (?:dependenc(?:y|ies)|crates?)|releases?|publish(?:es|ing)?|approval|approves?|approved|(?:owner|roee) (?:decides?|chooses?|must|has to)|(?:owner|roee)'s (?:ok|yes|choice|decision)){B}",
            r"|להוריד|הורדה|מפתח API|באישור|אישור (?:של|מ)|שחרור גרסה|התקנ[הת]"
        ),
        true,
    );
    found(re, text)
}

/// A text names an id as a whole word (`(?<![\w-])id(?![\w-])`).
fn names_id(text: &str, id: &str) -> bool {
    let edge = |c: Option<char>| c.is_some_and(|c| word(Some(c)) || c == '-');
    !id.is_empty() && text.match_indices(id).any(|(at, _)| !edge(text[..at].chars().next_back()) && !edge(text[at + id.len()..].chars().next()))
}

/// The item's text with its date and `cat N` prefix cut off: `^\d{1,2}\.\d{1,2}(?:\.\d{2,4})?\s+(?:cat\s+\w+\s+)?`.
fn without_date(title: &str) -> &str {
    let digits = |s: &str| s.bytes().take_while(u8::is_ascii_digit).count();
    let first = digits(title);
    if !(1..=2).contains(&first) || !title[first..].starts_with('.') {
        return title;
    }
    let s = &title[first + 1..];
    let second = digits(s);
    if !(1..=2).contains(&second) {
        return title;
    }
    let s = &s[second..];
    let year = s.strip_prefix('.').map(digits).filter(|n| (2..=4).contains(n) && s[1 + n..].chars().next().is_some_and(js_space));
    let s = &s[year.map_or(0, |n| n + 1)..];
    let spaced = s.trim_start_matches(js_space);
    if spaced.len() == s.len() {
        return title;
    }
    let cat = spaced.get(..3).filter(|c| c.eq_ignore_ascii_case("cat")).map(|_| &spaced[3..]).and_then(|r| {
        let r2 = r.trim_start_matches(js_space);
        let w = r2.bytes().take_while(|c| c.is_ascii_alphanumeric() || *c == b'_').count();
        let r3 = r2[w..].trim_start_matches(js_space);
        (r2.len() < r.len() && w > 0 && r3.len() < r2.len() - w).then_some(r3)
    });
    cat.unwrap_or(spaced)
}

/// One thing that could be handed out, from either list.
struct Candidate {
    id: String,
    title: String,
    goal: String,
    category: String,
    size: WorkSize,
    claude: bool,
    paths: Option<Vec<String>>,
    check: Option<String>,
}

/// Which tasks to make now, and why the other open items were left.
pub fn plan_feed(i: &FeedInput<'_>) -> FeedPlan {
    static ANOTHER: OnceLock<RegexMatcher> = OnceLock::new();
    static KESHERD: OnceLock<RegexMatcher> = OnceLock::new();
    let another = matcher(&ANOTHER, r"{B}another agent{B}", true);
    let kesherd_word = matcher(&KESHERD, r"{B}kesherd{B}", true);
    let KesherdRows { mut built, blocked, row } = kesherd_rows(i.kesherd);
    let status: HashMap<&str, &str> = i.work_list_lines.iter().map(|l| (l.id.as_str(), l.status.as_str())).collect();
    let mut plan = FeedPlan::default();
    // A finished line counts as built too, for the items that come after it.
    for l in i.work_list_lines.iter().filter(|l| l.status == "done") {
        if let Some(key) = item_key(without_date(&l.title)) {
            built.insert(key);
        }
    }
    let busy_keys: HashSet<String> = i.busy_titles.iter().flat_map(|t| keys_in(t)).collect();
    let board_text = format!("{}\n", i.tasks.iter().map(|t| format!("{}\n{}", t.goal, t.note)).collect::<Vec<_>>().join("\n"));
    let sensitive = |title: &str, goal: &str, paths: &[String]| {
        task_sensitivity(&Task { risk: "medium".into(), allowed_paths: paths.to_vec(), title: title.into(), goal: goal.into(), ..Task::default() }).sensitive
    };
    let tried = |id: &str| i.made.contains(id) || names_id(&board_text, id);
    let private = |text: &str| i.holds_private.is_some_and(|f| f(text));

    let mut todo: Vec<Candidate> = Vec::new();
    for t in ready_tasks(i.ready) {
        let skip = if tried(&t.id) {
            Some(FeedSkip::Tried)
        } else if busy_keys.contains(&t.id) {
            Some(FeedSkip::Building)
        } else if needs_owner(&format!("{}\n{}", t.title, t.text)) {
            Some(FeedSkip::Owner)
        } else {
            None
        };
        if let Some(why) = skip {
            plan.add(why, 1);
            continue;
        }
        todo.push(Candidate {
            goal: format!("{}\n\nReady task: {} (docs/READY_TASKS.md)\n\n{FEED_RULES}", js::head(&t.text, 4500), t.id),
            category: (i.category_of_title)(&t.title).unwrap_or_else(|| Feed::FIRST.to_string()),
            id: t.id,
            title: t.title,
            size: t.size,
            claude: t.claude,
            paths: t.paths,
            check: t.check,
        });
    }
    let by_id: HashMap<&str, &OpenItem> = i.items.iter().map(|x| (x.id.as_str(), x)).collect();
    let waits = i.items.iter().filter(|x| x.waits).count();
    if waits > 0 {
        plan.add(FeedSkip::Owner, waits);
    }
    // The drafts come in the category order; the sort is stable, so only the first category moves up.
    let mut drafts: Vec<&Draft> = i.drafts.iter().collect();
    drafts.sort_by_key(|d| d.category != Feed::FIRST);
    let rust = found(kesherd_word, i.kesherd) && i.commands.iter().any(|c| matches!(c.trim_matches(js_space), "cargo test" | "cargo"));
    for d in drafts {
        let Some(item) = by_id.get(d.item_id.as_str()) else { continue };
        let key = item_key(&item.name);
        if status.get(d.item_id.as_str()) != Some(&"next") || found(another, &item.text) || key.as_ref().is_some_and(|k| busy_keys.contains(k)) {
            skip(&mut plan, FeedSkip::Building);
            continue;
        }
        if key.as_ref().is_some_and(|k| built.contains(k)) {
            skip(&mut plan, FeedSkip::Built);
            continue;
        }
        if tried(&d.item_id) {
            skip(&mut plan, FeedSkip::Tried);
            continue;
        }
        if needs_owner(&item.text) {
            skip(&mut plan, FeedSkip::Owner);
            continue;
        }
        // An item is split once, and a sensitive or private one never: its split would be for whoever is free.
        let for_split =|plan: &mut FeedPlan, why: FeedSkip| {
            skip(plan, why);
            let line = format!("{}: {}", d.item_id, js::head(&d.title, 160));
            if plan.split.len() < 8 && !i.made.contains(&format!("{SPLIT_ID}:{}", d.item_id)) && !sensitive(&line, &item.text, &[]) && !private(&line) {
                plan.split.push(line);
            }
        };
        let Some(about) = key.as_ref().and_then(|k| row.get(k)) else {
            for_split(&mut plan, FeedSkip::Unclear);
            continue;
        };
        if key.as_ref().is_some_and(|k| blocked.contains(k)) {
            for_split(&mut plan, FeedSkip::Runtime);
            continue;
        }
        if item_after(&item.text).iter().any(|k| !built.contains(k)) {
            skip(&mut plan, FeedSkip::After);
            continue;
        }
        if d.size == WorkSize::L {
            for_split(&mut plan, FeedSkip::Large);
            continue;
        }
        todo.push(Candidate {
            id: d.item_id.clone(),
            title: d.title.clone(),
            category: d.category.clone(),
            size: d.size,
            claude: item_says_claude(&item.text),
            goal: [js::head(&d.goal, 4000), &format!("Its row in docs/KESHERD.md:\n{}", js::head(about, 1200)), FEED_RULES].join("\n\n"),
            paths: None,
            check: rust.then(|| RUST_CHECK.to_string()),
        });
    }

    let mut room: HashMap<FeedExecutor, usize> = i.lanes.iter().filter(|l| l.open).map(|l| (l.executor, l.room)).collect();
    for c in todo {
        let outside = !paths_outside(&format!("{}\n{}", c.title, c.goal), i.allowed_paths).is_empty()
            || c.paths.iter().flatten().any(|p| !matches_any(&collapse_stars(p), i.allowed_paths));
        if outside {
            plan.add(FeedSkip::Paths, 1);
            continue;
        }
        let for_claude = c.claude || sensitive(&c.title, &c.goal, c.paths.as_deref().unwrap_or(i.allowed_paths)) || private(&format!("{}\n{}", c.title, c.goal));
        if for_claude && !room.contains_key(&FeedExecutor::Claude) {
            plan.add(FeedSkip::ClaudeOnly, 1);
            continue;
        }
        // Codex first (the best rate of finished tasks), then GhostCLI; Claude Code keeps its room for what only it may do.
        let order: &[FeedExecutor] = if for_claude { &[FeedExecutor::Claude] } else { &[FeedExecutor::Codex, FeedExecutor::Ghostcli, FeedExecutor::Claude] };
        let to = order.iter().copied().find(|e| room.get(e).copied().unwrap_or(0) > 0);
        let Some(to) = to.filter(|_| plan.picks.len() < i.limit) else {
            plan.ready += 1;
            continue;
        };
        if let Some(n) = room.get_mut(&to) {
            *n -= 1;
        }
        plan.picks.push(FeedPick { item_id: c.id, executor: to, title: c.title, goal: c.goal, category: c.category, size: c.size, paths: c.paths, check: c.check });
    }
    plan
}

fn skip(plan: &mut FeedPlan, why: FeedSkip) {
    plan.add(why, 1);
}

/// `/\bh,\s*Claude\b/`: the list's "~6 h, Claude" says only Claude Code may take it.
fn item_says_claude(text: &str) -> bool {
    word_then(text, "h,", |r| {
        let r = r.trim_start_matches(js_space);
        r.strip_prefix("Claude").filter(|rest| !word(rest.chars().next())).map(|rest| r.len() - rest.len())
    })
    .is_some()
}

/// `p.replace(/\*+/g, "x")`.
fn collapse_stars(p: &str) -> String {
    let mut out = String::with_capacity(p.len());
    let mut stars = false;
    for c in p.chars() {
        if c != '*' {
            out.push(c);
        } else if !stars {
            out.push('x');
        }
        stars = c == '*';
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    const KESHERD: &str = "| Item | Hours left | Crate | Needs |\n| K5 | 6 | - | live chats (D5) |\n| K1 | Server | shared reader (built) | S | 2 | GhostCLI | - |\n| K2 | Server | one module for each page | M | 4 | GhostCLI | K1 |\n| K3 | Scan | the folder scan | M | 4 | GhostCLI | K9 |\n| K4 | Files | the reader of big files (part built) | M | 4 | GhostCLI | K1 |\n| K5 | Chats | the running chats | M | 6 | Claude | - |\n| K7 | Notes | the writes of the notes store | M | 4 | Claude | - |";

    struct Spec {
        key: &'static str,
        mark: &'static str,
        size: WorkSize,
        text: &'static str,
        what: &'static str,
    }

    fn list() -> Vec<Spec> {
        let s = |key, mark, size, what, text| Spec { key, mark, size, text, what };
        vec![
            s("K1", "next", WorkSize::S, "shared reader for the lists.", "shared reader for the lists. ~2 h, GhostCLI."),
            s("K2", "next", WorkSize::M, "one module for each page.", "one module for each page. ~4 h, GhostCLI. After: K1."),
            s("K3", "next", WorkSize::M, "the folder scan as a module.", "the folder scan as a module. ~4 h, GhostCLI/Codex. After: K9."),
            s("K4", "next", WorkSize::M, "the reader of big files.", "the reader of big files. ~4 h, GhostCLI. After: K1."),
            s("K5", "next", WorkSize::M, "the running chats move over.", "the running chats move over. ~6 h, Claude."),
            s("K6", "doing", WorkSize::M, "someone is on it already.", "someone is on it already. ~6 h, Claude."),
            s("K7", "next", WorkSize::M, "the writes of the notes store.", "the writes of the notes store. ~4 h, Claude."),
            s("K8", "owner", WorkSize::M, "the owner decides about it first.", "the owner decides about it first. ~4 h, Claude."),
            s("", "next", WorkSize::S, "A note about the picture editor that no one wrote as a task yet.", "A note about the picture editor that no one wrote as a task yet."),
        ]
    }

    /// The list's parts as the shared helpers would give them.
    struct Lists {
        lines: Vec<WorkLine>,
        items: Vec<OpenItem>,
        drafts: Vec<Draft>,
    }

    fn lists(specs: &[Spec], edit: impl Fn(&str) -> String) -> Lists {
        let mut out = Lists { lines: Vec::new(), items: Vec::new(), drafts: Vec::new() };
        for (n, s) in specs.iter().enumerate() {
            let id = format!("w-{}", if s.key.is_empty() { format!("note{n}") } else { s.key.to_lowercase() });
            let name = if s.key.is_empty() { s.what.to_string() } else { format!("[{}] {}: {}", s.size.as_str(), s.key, s.what) };
            let text = edit(s.text);
            let name = edit(&name);
            out.lines.push(WorkLine { id: id.clone(), title: name.clone(), status: if s.mark == "owner" { "next".into() } else { s.mark.into() } });
            out.items.push(OpenItem { id: id.clone(), name: name.clone(), text: text.clone(), waits: s.mark == "owner" });
            if s.mark != "owner" {
                out.drafts.push(Draft { item_id: id.clone(), title: name, goal: format!("WORK_LIST item: {id}\n{text}"), category: "redesign".into(), size: s.size });
            }
        }
        out
    }

    fn lane(executor: FeedExecutor, room: usize, open: bool) -> FeedLane {
        FeedLane { executor, room, open }
    }

    fn strings(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    struct Rig {
        lists: Lists,
        kesherd: String,
        ready: String,
        made: HashSet<String>,
        tasks: Vec<BoardTask>,
        busy: Vec<String>,
        commands: Vec<String>,
        allowed: Vec<String>,
    }

    fn rig() -> Rig {
        Rig {
            lists: lists(&list(), str::to_string),
            kesherd: KESHERD.into(),
            ready: String::new(),
            made: HashSet::new(),
            tasks: Vec::new(),
            busy: Vec::new(),
            commands: strings(&["pnpm"]),
            allowed: strings(&["apps/**", "packages/core/**", "docs/**"]),
        }
    }

    fn plan(r: &Rig, lanes: &[FeedLane], private: Option<&dyn Fn(&str) -> bool>) -> FeedPlan {
        plan_feed(&FeedInput {
            work_list_lines: &r.lists.lines,
            items: &r.lists.items,
            drafts: &r.lists.drafts,
            ready: &r.ready,
            kesherd: &r.kesherd,
            tasks: &r.tasks,
            made: &r.made,
            lanes,
            busy_titles: &r.busy,
            allowed_paths: &r.allowed,
            commands: &r.commands,
            limit: 9,
            holds_private: private,
            category_of_title: &|_| None,
        })
    }

    fn names(p: &FeedPlan) -> Vec<String> {
        p.picks.iter().map(|p| format!("{}>{}", p.item_id.trim_start_matches("w-").to_uppercase(), p.executor.as_str())).collect()
    }

    fn all_lanes(codex: usize, ghost: usize, claude: usize) -> Vec<FeedLane> {
        vec![lane(FeedExecutor::Codex, codex, true), lane(FeedExecutor::Ghostcli, ghost, true), lane(FeedExecutor::Claude, claude, true)]
    }

    #[test]
    fn keys_what_an_item_comes_after_and_the_rust_tables_rows() {
        assert_eq!(item_key("[M] K38: chat queue").as_deref(), Some("K38"));
        assert_eq!(item_key("K-G5: the header").as_deref(), Some("K-G5"));
        assert_eq!(item_key("Add a loader"), None);
        assert_eq!(item_after("x. ~3 h, GhostCLI. After: K30, K-G5, K-G7. One at a time."), ["K30", "K-G5", "K-G7"]);
        let r = kesherd_rows(KESHERD);
        assert_eq!(r.built, HashSet::from(["K1".to_string()]));
        assert_eq!(r.blocked, HashSet::from(["K5".to_string()]));
        assert!(r.row["K5"].contains("the running chats"));
    }

    #[test]
    fn gives_only_what_is_ready_to_an_executor_that_may_do_it_and_counts_why_the_rest_stayed() {
        let r = rig();
        let p = plan(&r, &all_lanes(1, 1, 1), None);
        assert_eq!(names(&p), ["K2>codex", "K4>ghostcli", "K7>claude"]);
        let skipped: BTreeMap<_, _> = p.skipped.iter().map(|(k, v)| (k.as_str(), *v)).collect();
        assert_eq!(skipped, BTreeMap::from([("owner", 1), ("building", 1), ("built", 1), ("after", 1), ("runtime", 1), ("unclear", 1)]));
        assert_eq!(p.split.len(), 2, "the big move and the unwritten note are what a split may take");
        assert!(p.picks[0].goal.contains("WORK_LIST item: w-k2"));
        assert!(p.picks[0].goal.contains("Its row in docs/KESHERD.md:\n| K2 "));
    }

    #[test]
    fn what_the_list_gives_to_claude_never_goes_to_another_executor() {
        let mut r = rig();
        let lanes = [lane(FeedExecutor::Codex, 5, true), lane(FeedExecutor::Ghostcli, 5, true), lane(FeedExecutor::Claude, 0, false)];
        let p = plan(&r, &lanes, None);
        assert_eq!(names(&p), ["K2>codex", "K4>codex"]);
        assert_eq!(p.count(FeedSkip::ClaudeOnly), 1);
        // Security words in the text do the same, whatever the list says.
        r.lists = lists(&list(), |s| s.replace("one module for each page", "check the passwords of each page"));
        assert_eq!(names(&plan(&r, &lanes[..1], None)), ["K4>codex"]);
    }

    #[test]
    fn an_item_is_made_once() {
        let mut r = rig();
        let lanes = [lane(FeedExecutor::Codex, 5, true)];
        r.made.insert("w-k2".into());
        assert_eq!(names(&plan(&r, &lanes, None)), ["K4>codex"]);
        r.made.clear();
        r.tasks.push(BoardTask { goal: "WORK_LIST item: w-k2".into(), note: String::new() });
        assert_eq!(names(&plan(&r, &lanes, None)), ["K4>codex"]);
        r.tasks.clear();
        r.busy.push("Rust K2 and K9".into());
        assert_eq!(names(&plan(&r, &lanes, None)), ["K4>codex"]);
    }

    #[test]
    fn an_item_that_names_a_file_outside_the_allowed_paths_is_not_started() {
        let allowed = strings(&["apps/**", "packages/core/**", "docs/**"]);
        assert_eq!(paths_outside("change packages/companion/native/src/main.rs and apps/web/src/a.ts, and/or x/y", &allowed), ["packages/companion/native/src/main.rs"]);
        let mut r = rig();
        r.lists = lists(&list(), |s| s.replace("one module for each page.", "one module for each page in tools/identity/run.mjs."));
        let p = plan(&r, &[lane(FeedExecutor::Codex, 5, true)], None);
        assert_eq!(names(&p), ["K4>codex"]);
        assert_eq!(p.count(FeedSkip::Paths), 1);
    }

    #[test]
    fn the_rust_check_is_added_only_when_the_owner_allowed_cargo_test() {
        let mut r = rig();
        r.kesherd = format!("{KESHERD}\nkesherd");
        let lanes = [lane(FeedExecutor::Codex, 1, true)];
        assert_eq!(plan(&r, &lanes, None).picks[0].check, None);
        r.commands.push("cargo test".into());
        assert!(plan(&r, &lanes, None).picks[0].check.as_deref().unwrap().starts_with("cargo test --manifest-path apps/kesherd"));
    }

    const READY: &str = "# Ready\n```\n### RT-99: An example in the head\nx\n```\n## Tasks\n\n### RT-1: Tests for the week view\nSize S · Who ANY · Paths apps/web/**, docs/x.md\nCheck: pnpm -s typecheck\nAdd tests for the week view.\n\n### RT-2: The delete dialog\nSize M · Who CLAUDE\nBuild it.\n\n### RT-3: Old one\nDONE in 0.6.688\n";

    #[test]
    fn ready_tasks_are_read_with_their_parts_come_before_the_work_list_and_keep_inside_their_own_paths() {
        let got: Vec<_> = ready_tasks(READY).into_iter().map(|t| (t.id, t.size, t.claude, t.paths, t.check)).collect();
        assert_eq!(
            got,
            [
                ("RT-1".to_string(), WorkSize::S, false, Some(strings(&["apps/web/**", "docs/x.md"])), Some("pnpm -s typecheck".to_string())),
                ("RT-2".to_string(), WorkSize::M, true, None, None)
            ]
        );
        let mut r = rig();
        r.ready = READY.into();
        let lanes = [lane(FeedExecutor::Codex, 1, true), lane(FeedExecutor::Claude, 1, true)];
        let p = plan(&r, &lanes, None);
        let got: Vec<_> = p.picks.iter().map(|p| (p.item_id.as_str(), p.executor, p.paths.clone())).collect();
        assert_eq!(got, [("RT-1", FeedExecutor::Codex, Some(strings(&["apps/web/**", "docs/x.md"]))), ("RT-2", FeedExecutor::Claude, None)]);
        r.ready = READY.replace("apps/web/**", ".github/**");
        assert_eq!(plan(&r, &lanes[..1], None).count(FeedSkip::Paths), 1);
    }

    #[test]
    fn what_needs_the_owner_a_key_a_download_or_a_release_is_never_handed_out() {
        let lanes = [lane(FeedExecutor::Codex, 9, true), lane(FeedExecutor::Claude, 9, true)];
        for need in ["with an API key", "after you download the model", "with npm install of a package", "then release it", "once approved", "and the owner decides the colours", "with a new dependency", "להוריד את הקובץ"] {
            let mut r = rig();
            r.lists = lists(&list(), |s| s.replace("one module for each page", &format!("one module for each page {need}")));
            r.ready = format!("## Tasks\n\n### RT-7: A small job here\nSize S\nDo it {need}.\n");
            let p = plan(&r, &lanes, None);
            assert!(!p.picks.iter().any(|p| p.item_id == "RT-7" || p.title.contains("K2:")), "{need}");
            assert!(!p.split.iter().any(|x| x.contains("w-k2")), "{need}");
        }
    }

    #[test]
    fn private_data_goes_only_to_claude_code() {
        let r = rig();
        let private = |t: &str| t.contains("each page");
        let p = plan(&r, &[lane(FeedExecutor::Codex, 5, true), lane(FeedExecutor::Claude, 1, true)], Some(&private));
        assert_eq!(&names(&p)[..2], ["K2>claude", "K4>codex"]);
        assert!(!plan(&r, &[lane(FeedExecutor::Codex, 5, true)], Some(&private)).picks.iter().any(|p| p.item_id == "w-k2"));
    }

    #[test]
    fn a_finished_line_counts_as_built_for_the_items_after_it() {
        let mut r = rig();
        r.lists.lines.push(WorkLine { id: "w-done".into(), title: "23.12 cat 16 K1: shared reader".into(), status: "done".into() });
        r.kesherd = "| K2 | Server | row | S | 1 | GhostCLI | - |\n".into();
        let p = plan(&r, &[lane(FeedExecutor::Codex, 5, true)], None);
        assert_eq!(names(&p), ["K2>codex"]);
    }
}
