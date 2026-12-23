//! What the model is told and what the app makes of its answers: the system prompt (prompt.ts), path rules
//! (path-rules.ts), made-up links (answer-links.ts) and the files sent to the chat (send-file.ts).

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::sync::OnceLock;

use grep_regex::{RegexMatcher, RegexMatcherBuilder};

use super::js::{found, head, js_space, one_space, pattern, trim};
use super::prompt_text::{FIXED, OUTPUTS, TODO_PROMPT_TEXT, WORKSPACE};
use crate::code_search::glob_regex;
use crate::json::Value;

/// prompt.ts `TODO_PROMPT`.
pub const TODO_PROMPT: &str = TODO_PROMPT_TEXT;

/// Where the fixed part of the prompt ends and the chat's own part begins.
pub const CHAT_CONTEXT_MARK: &str = "\n\n\u{2063}kesher:chat-context\u{2063}\n\n";

/// The fixed part and the chat's own part.
pub fn split_prompt(prompt: &str) -> (String, String) {
    match prompt.split_once(CHAT_CONTEXT_MARK) {
        Some((fixed, chat)) => (fixed.to_string(), chat.replace(CHAT_CONTEXT_MARK, "\n\n")),
        None => (prompt.to_string(), String::new()),
    }
}

/// What the system prompt is built from. Empty texts count as absent.
#[derive(Debug, Clone, Default)]
pub struct PromptOptions<'a> {
    /// The app's name.
    pub product_name: &'a str,
    /// The operating system, as the prompt names it (`Windows`, `macOS`, `Linux`).
    pub os: &'a str,
    /// The project folder.
    pub workspace: &'a str,
    /// The project's AGENTS.md as `read_project_guide` reads it (cleaned by the caller).
    pub guide: &'a str,
    /// The chat's private folder for files.
    pub outputs_folder: &'a str,
    /// Lines the tools add.
    pub tool_notes: &'a [String],
    /// The project's instructions.
    pub project_instructions: &'a str,
    /// The persona.
    pub persona: &'a str,
}

/// The system prompt: the fixed part, then, behind the mark, what is this chat's.
pub fn build_system_prompt(o: &PromptOptions) -> String {
    let fixed = FIXED.replacen("{product}", o.product_name, 1).replacen("({os})", &format!("({})", o.os), 1);
    let mut parts = Vec::new();
    if !o.workspace.is_empty() {
        parts.push(WORKSPACE.replacen("{workspace}", o.workspace, 1));
        if !o.guide.is_empty() {
            parts.push(format!("Project instructions from AGENTS.md:\n{}", o.guide));
        }
    }
    if !o.outputs_folder.is_empty() {
        parts.push(OUTPUTS.replacen("{folder}", o.outputs_folder, 1));
    }
    if !o.tool_notes.is_empty() {
        parts.push(o.tool_notes.join("\n"));
    }
    if !o.project_instructions.is_empty() {
        parts.push(format!("Instructions for this project:\n{}", o.project_instructions));
    }
    if !o.persona.is_empty() {
        parts.push(o.persona.to_string());
    }
    if parts.is_empty() {
        fixed
    } else {
        format!("{fixed}{CHAT_CONTEXT_MARK}{}", parts.join("\n\n"))
    }
}

/// The folders a project's path rules live in.
pub const RULE_DIRS: [&str; 3] = [".kesher/rules", ".claude/rules", "docs/rules"];

fn unquote(s: &str) -> String {
    let s = trim(s);
    let s = s.strip_prefix(['"', '\'']).unwrap_or(s);
    trim(s.strip_suffix(['"', '\'']).unwrap_or(s)).to_string()
}

/// The `paths:` of a rule file's front matter and its body.
pub fn parse_rule(text: &str) -> Option<(Vec<String>, String)> {
    let after = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n"))?;
    let end = after.find("\n---")?;
    let front = after[..end].strip_suffix('\r').unwrap_or(&after[..end]);
    let body = &after[end + 4..];
    let body = body.strip_prefix('\r').unwrap_or(body);
    let body = body.strip_prefix('\n').unwrap_or(body);
    let lines: Vec<&str> = front.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let value = |l: &str| l.strip_prefix("paths").and_then(|r| r.trim_start_matches(js_space).strip_prefix(':')).map(|r| trim(r).to_string());
    let (at, inline) = lines.iter().enumerate().find_map(|(i, l)| value(l).map(|v| (i, v)))?;
    let paths: Vec<String> = if inline.is_empty() {
        lines[at + 1..]
            .iter()
            .map_while(|l| l.trim_start_matches(js_space).strip_prefix('-').filter(|r| r.starts_with(js_space) && r.chars().count() > 1))
            .map(unquote)
            .collect()
    } else {
        let inline = inline.strip_prefix('[').unwrap_or(&inline);
        inline.strip_suffix(']').unwrap_or(inline).split(',').map(unquote).collect()
    };
    let paths: Vec<String> = paths.into_iter().filter(|p| !p.is_empty()).collect();
    (!paths.is_empty()).then(|| (paths, trim(body).to_string()))
}

struct Rule {
    file: String,
    paths: Vec<String>,
    body: String,
    warning: String,
    matchers: Vec<RegexMatcher>,
}

/// A project's rules, each told once, with the first file that touches its paths.
pub struct PathRules {
    rules: Vec<Rule>,
    told: BTreeSet<String>,
}

impl PathRules {
    /// Reads the rule files; `clean` takes a file's text and name and gives the safe text and a warning ("" for none).
    pub fn load(workspace: &Path, clean: &dyn Fn(&str, &str) -> (String, String)) -> PathRules {
        let mut rules = Vec::new();
        for dir in RULE_DIRS {
            let mut names: Vec<String> = fs::read_dir(workspace.join(dir)).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            names.retain(|n| n.to_lowercase().ends_with(".md"));
            names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            for name in names {
                let file = format!("{dir}/{name}");
                let raw = fs::read(workspace.join(dir).join(&name)).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
                let (text, warning) = clean(&raw, &file);
                let Some((paths, body)) = parse_rule(head(&text, 20_000)) else { continue };
                let compiled: Result<Vec<_>, _> = paths.iter().map(|g| RegexMatcherBuilder::new().case_insensitive(true).build(&glob_regex(g))).collect();
                // As the TypeScript: one glob that does not compile (an inline list splits `{a,b}` at its comma) leaves
                // the project with no rules at all.
                let Ok(matchers) = compiled else { return PathRules { rules: Vec::new(), told: BTreeSet::new() } };
                rules.push(Rule { file, paths, body, warning, matchers });
            }
        }
        PathRules { rules, told: BTreeSet::new() }
    }

    /// The rules to add for a file, given by its path in the project with `/` between its parts.
    pub fn note_for(&mut self, rel: &str) -> String {
        if rel.is_empty() || rel.starts_with("..") || rel.starts_with('/') {
            return String::new();
        }
        let folder = format!("{rel}/");
        let mut notes = Vec::new();
        for r in &self.rules {
            if self.told.contains(&r.file) || !r.matchers.iter().any(|m| found(m, rel) || found(m, &folder)) {
                continue;
            }
            self.told.insert(r.file.clone());
            let warning = if r.warning.is_empty() { String::new() } else { format!("[KesherAI security note: {} Tell the user about this once.]\n", r.warning) };
            notes.push(format!("{warning}[Project rules for {} ({}); follow them while working there]\n{}", r.paths.join(", "), r.file, r.body));
        }
        notes.join("\n\n")
    }
}

/// `[0-9a-f]{8}-…`: a stored file's id.
fn uuid(text: &str) -> bool {
    let parts: Vec<&str> = text.split('-').collect();
    parts.len() == 5 && parts.iter().zip([8, 4, 4, 4, 12]).all(|(p, n)| p.len() == n && p.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// The length of `[a-z][a-z0-9+.-]*:` at the start, or 0.
fn scheme(text: &str) -> usize {
    let n = text.bytes().take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-')).count();
    if text.starts_with(|c: char| c.is_ascii_alphabetic()) && text[n..].starts_with(':') {
        n + 1
    } else {
        0
    }
}

/// Whether the app can open this link target.
fn real_target(target: &str, exists: &dyn Fn(&str) -> bool) -> bool {
    if target.is_empty() {
        return false;
    }
    let low = target.to_ascii_lowercase();
    if ["http://", "https://", "mailto:", "tel:"].iter().any(|s| low.starts_with(s)) {
        return true;
    }
    if let Some(id) = low.strip_prefix("/api/assets/").or_else(|| low.strip_prefix("attachment:")).filter(|id| uuid(id)) {
        return exists(id);
    }
    if target.starts_with("#/docs/") {
        // The chat's own document is `chat-<chat id>`.
        let id = &low["#/docs/".len()..];
        let ok = |id: &str| (8..=64).contains(&id.len()) && id.chars().all(|c| word(c) || c == '-');
        return ok(id) || id.strip_prefix("chat-").is_some_and(ok);
    }
    target.starts_with('#') || scheme(target) == 0
}

/// `!?[label](target "title")` at the start: its length, the label and the target.
fn link(text: &str) -> Option<(usize, &str, &str)> {
    let body = text.strip_prefix('!').unwrap_or(text).strip_prefix('[')?;
    let end = body.find([']', '\n']).filter(|i| body[*i..].starts_with(']'))?;
    let label = &body[..end];
    let rest = body[end + 1..].strip_prefix('(')?.trim_start_matches(js_space);
    let rest = rest.strip_prefix('<').unwrap_or(rest);
    let n = rest.find(|c| js_space(c) || matches!(c, '(' | ')' | '>')).unwrap_or(rest.len());
    let (target, mut rest) = rest.split_at(n);
    rest = rest.strip_prefix('>').unwrap_or(rest);
    let spaced = rest.trim_start_matches(js_space);
    if spaced.len() < rest.len() {
        if let Some(title) = spaced.strip_prefix('"') {
            rest = &title[title.find('"')? + 1..];
        }
    }
    let rest = rest.trim_start_matches(js_space).strip_prefix(')')?;
    Some((text.len() - rest.len(), label, target))
}

/// The length of an invented address written without a link, at byte `at` of `text`.
fn bare(text: &str, at: usize) -> usize {
    let rest = &text[at..];
    let low: String = rest.chars().take(16).collect::<String>().to_ascii_lowercase();
    let tail = |from: usize| rest[from..].find(|c| js_space(c) || matches!(c, ')' | ']' | '>' | '"' | '\'')).unwrap_or(rest.len() - from);
    if low.starts_with("#/docs/") {
        return 7 + tail(7);
    }
    if text[..at].chars().next_back().is_some_and(word) {
        return 0;
    }
    for name in ["download", "sandbox", "computer", "file", "attachment", "blob", "data"] {
        if low.strip_prefix(name).is_some_and(|r| r.starts_with(':')) {
            let from = name.len() + 1;
            let n = tail(from);
            return if n > 0 { from + n } else { 0 };
        }
    }
    0
}

/// `](…)` at the start: its length.
fn link_end(text: &str) -> usize {
    text.strip_prefix("](").and_then(|r| r.find(')')).map_or(0, |n| n + 3)
}

fn neutralize_part(part: &str, exists: &dyn Fn(&str) -> bool) -> String {
    // Whole links first, each replaced everywhere it is written the same.
    let mut swaps = Vec::new();
    let mut at = 0;
    while at < part.len() {
        match link(&part[at..]) {
            Some((n, label, target)) => {
                if !real_target(target, exists) {
                    swaps.push((part[at..at + n].to_string(), label.to_string()));
                }
                at += n;
            }
            None => at += part[at..].chars().next().map_or(1, char::len_utf8),
        }
    }
    let mut part = part.to_string();
    for (from, to) in swaps {
        part = part.replace(&from, &to);
    }
    let mut out = String::new();
    let mut at = 0;
    while at < part.len() {
        let kept = link_end(&part[at..]);
        if kept > 0 {
            out.push_str(&part[at..at + kept]);
            at += kept;
            continue;
        }
        let dropped = bare(&part, at);
        if dropped > 0 {
            at += dropped;
            continue;
        }
        let c = part[at..].chars().next().unwrap_or_default();
        out.push(c);
        at += c.len_utf8();
    }
    out
}

/// Takes the links the app cannot open out of an answer; code is left as it is. `exists` checks a stored file's id.
pub fn neutralize_links(text: &str, exists: &dyn Fn(&str) -> bool) -> String {
    if !(text.contains(['[', '(', ':']) || text.contains("#/docs/")) {
        return text.to_string();
    }
    let mut out = String::new();
    let mut plain = 0;
    let mut at = 0;
    while let Some(tick) = text[at..].find('`').map(|i| at + i) {
        let fence = text[tick..].starts_with("```").then(|| text[tick + 3..].find("```").map(|i| tick + i + 6)).flatten();
        let inline = || text[tick + 1..].find(['`', '\n']).map(|i| tick + 1 + i).filter(|i| text[*i..].starts_with('`')).map(|i| i + 1);
        match fence.or_else(inline) {
            Some(end) => {
                out.push_str(&neutralize_part(&text[plain..tick], exists));
                out.push_str(&text[tick..end]);
                (plain, at) = (end, end);
            }
            None => at = tick + 1,
        }
    }
    out.push_str(&neutralize_part(&text[plain..], exists));
    // `[ \t]{2,}` to one space, then no spaces before a line break.
    let mut tidy = String::new();
    let mut gap = String::new();
    for c in out.chars() {
        if c == ' ' || c == '\t' {
            gap.push(c);
            continue;
        }
        if c != '\n' && !gap.is_empty() {
            tidy.push_str(if gap.len() > 1 { " " } else { &gap });
        }
        gap.clear();
        tidy.push(c);
    }
    tidy.push_str(if gap.len() > 1 { " " } else { &gap });
    tidy
}

/// The kind of a file card, from the file's name.
pub fn file_card_kind(name: &str) -> &'static str {
    const BY_EXT: [(&str, &str); 12] = [
        ("image", "png jpg jpeg webp gif bmp svg"),
        ("pdf", "pdf"),
        ("markdown", "md markdown"),
        ("html", "html htm"),
        ("text", "txt log"),
        ("code", "json yaml yml toml xml ini css js mjs ts tsx jsx py cs cpp h hpp c java kt go rs rb php sh bat ps1 sql lua gd usf"),
        ("table", "csv tsv xlsx"),
        ("archive", "zip 7z rar tar gz tgz"),
        ("audio", "mp3 wav m4a ogg flac opus aac"),
        ("video", "mp4 webm mov m4v mkv"),
        ("model", "glb gltf"),
        ("document", "docx pptx odt odp epub"),
    ];
    let Some((_, ext)) = name.rsplit_once('.') else { return "other" };
    let ext = ext.to_ascii_lowercase();
    BY_EXT.iter().find(|(_, all)| all.split(' ').any(|e| e == ext)).map_or("other", |k| k.0)
}

/// The most files one turn may send.
pub const MAX_FILE_CARDS_PER_TURN: usize = 20;

/// The card of a sent file (`rel` with `/`), and what the model is told.
pub fn file_card(rel: &str, size: u64, caption: &str, attach: bool) -> (String, Value) {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    let spaced = one_space(caption);
    let caption = head(trim(&spaced), 300);
    let mut card = vec![
        ("path".to_string(), Value::text(rel)),
        ("name".to_string(), Value::text(name)),
        ("size".to_string(), Value::number(size as f64)),
        ("kind".to_string(), Value::text(file_card_kind(name))),
        ("display".to_string(), Value::text(if attach { "attach" } else { "render" })),
    ];
    if !caption.is_empty() {
        card.push(("caption".to_string(), Value::text(caption)));
    }
    (format!("Sent {rel} ({size} bytes) to the chat as a card. The user can preview and download it; do not paste its content."), Value::Obj(card))
}

/// Whether `open_in_chat` may open this address.
pub fn item_address(item: &str) -> bool {
    static ITEM: OnceLock<RegexMatcher> = OnceLock::new();
    let item_ref = ITEM.get_or_init(|| {
        let w = "[0-9A-Za-z_-]";
        let end = "[0-9A-Za-z_]";
        let last = format!("{end}(?:[0-9A-Za-z_.-]{{0,78}}{w})?");
        let pages = "usage|health|logs|updates|downloads|task-inbox|runs|tasks|self-work|scheduled|archived|chat-reports|day|memory|knowledge|libraries|personas|prompts|translate|compare|pipelines|nodes|batch|bank|lens|ideas|design|models|parts|connections|plugins|remote|games|stremio|unreal|unity|godot|training|community|apps|watch|inbox";
        let settings = "general|chats|agents|approvals|inbox|study|scheduled|travel|notifications|appearance|keyboard|computer|privacy|phone|accounts|business|developers";
        let slug = "[a-z0-9-]{1,60}";
        pattern(
            &format!("^(#/(docs|sheets|slides)/{w}{{1,80}}|#/study(/{last}){{0,4}}|#/canvas/{w}{{1,80}}|#/({pages}|settings(?:/(?:{settings}))?)|#/(p|panel)/{slug}/{slug}|#/s/{slug}/{slug}/{last})$"),
            false,
        )
    });
    !item.contains('\n') && found(item_ref, item)
}
