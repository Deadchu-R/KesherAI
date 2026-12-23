//! The project context an outside editor gets (acp-server.ts): the project guide (prompt.ts `readProjectGuide`), the
//! path rules and the skills, all with hidden characters removed (shared `sanitizeInstructionText`). Stricter than
//! the TypeScript: a link that leads out of the project is not read. Change both sides together.

use std::fs;
use std::path::{Path, PathBuf};

use super::js::{head, trim};
use super::prompt::parse_rule;
use crate::agent_files::resolve_in_workspace;
use crate::json::Value;

const MAX_SKILL_BYTES: u64 = 64 * 1024;
const RULE_DIRS: [&str; 3] = [".kesher/rules", ".claude/rules", "docs/rules"];

fn hidden_kind(c: char) -> Option<&'static str> {
    Some(match c {
        '\u{E0000}'..='\u{E007F}' => "tag",
        '\u{200B}'..='\u{200D}' | '\u{2060}' => "zero-width",
        '\u{200E}' | '\u{200F}' => "direction-mark",
        '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' => "bidi",
        '\u{FEFF}' => "bom",
        _ => return None,
    })
}

/// An instruction file's text without hidden characters, and the warning ("" when it was clean).
pub fn sanitize_instruction_text(text: &str, file: &str) -> (String, String) {
    let body = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let mut kinds: Vec<(&str, usize)> = Vec::new();
    for kind in body.chars().filter_map(hidden_kind) {
        match kinds.iter_mut().find(|k| k.0 == kind) {
            Some(k) => k.1 += 1,
            None => kinds.push((kind, 1)),
        }
    }
    let count: usize = kinds.iter().map(|k| k.1).sum();
    if count == 0 {
        return (body.to_string(), String::new());
    }
    let list: Vec<String> = kinds.iter().map(|(k, n)| format!("{n} {k}")).collect();
    let marks = if kinds.iter().any(|k| k.0 == "direction-mark") { " (direction marks U+200E/U+200F can be legitimate in Hebrew text, but are removed from instruction files)" } else { "" };
    let plural = if count == 1 { "" } else { "s" };
    let warning = format!("Removed {count} hidden character{plural} from {file} ({}){marks}: hidden text in an instruction file can be a \"Rules File Backdoor\" attack; check the file.", list.join(", "));
    (body.chars().filter(|c| hidden_kind(*c).is_none()).collect(), warning)
}

/// A file of the project, only when it really is inside it.
fn read_inside(workspace: &Path, rel: &str) -> Option<String> {
    let file = resolve_in_workspace(workspace, rel).ok()?;
    fs::read(file).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// AGENTS.md (or CLAUDE.md), cut to 20000 characters, with a note first when something was removed.
pub fn read_project_guide(workspace: &Path) -> Option<String> {
    let (raw, name) = ["AGENTS.md", "CLAUDE.md"].into_iter().find_map(|name| Some((read_inside(workspace, name).filter(|t| !t.is_empty())?, name)))?;
    let (text, warning) = sanitize_instruction_text(&raw, name);
    let text = head(&text, 20_000);
    Some(if warning.is_empty() { text.to_string() } else { format!("[KesherAI security note: {warning} Tell the user about this once.]\n{text}") })
}

fn sorted_names(folder: &Path) -> Vec<(String, bool)> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    let mut names: Vec<(String, bool)> = entries.map(|e| (e.file_name().to_string_lossy().into_owned(), e.file_type().is_ok_and(|t| t.is_dir()))).collect();
    names.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    names
}

fn text_object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The path rules as `loadPathRules` lists them.
fn path_rules(workspace: &Path) -> Vec<Value> {
    let mut rules = Vec::new();
    for dir in RULE_DIRS {
        for (name, _) in sorted_names(&workspace.join(dir)) {
            if !name.to_lowercase().ends_with(".md") {
                continue;
            }
            let file = format!("{dir}/{name}");
            let (text, warning) = sanitize_instruction_text(&read_inside(workspace, &file).unwrap_or_default(), &file);
            let Some((paths, body)) = parse_rule(head(&text, 20_000)) else { continue };
            let mut rule = vec![("file", Value::Str(file)), ("paths", Value::Arr(paths.into_iter().map(Value::Str).collect())), ("body", Value::Str(body))];
            if !warning.is_empty() {
                rule.push(("warning", Value::Str(warning)));
            }
            rules.push(text_object(rule));
        }
    }
    rules
}

/// `key: value` lines between `---` fences at the start.
fn front_matter(text: &str) -> Vec<(String, String)> {
    let Some(rest) = text.strip_prefix("---\r\n").or_else(|| text.strip_prefix("---\n")) else { return vec![] };
    let Some(end) = rest.find("\n---") else { return vec![] };
    rest[..end]
        .split('\n')
        .filter_map(|line| {
            let (key, value) = line.strip_suffix('\r').unwrap_or(line).split_once(':')?;
            if key.is_empty() || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
                return None;
            }
            let value = trim(value);
            let unquoted = ['"', '\''].into_iter().find_map(|q| value.strip_prefix(q)?.strip_suffix(q));
            Some((key.to_string(), unquoted.unwrap_or(value).to_string()))
        })
        .collect()
}

/// Name and description of each skill, by name. The first of a name wins.
fn skills(workspace: &Path, extra_roots: &[PathBuf]) -> Vec<Value> {
    let mut seen: Vec<(String, String)> = Vec::new();
    let extra = extra_roots.iter().map(|r| (r.clone(), false));
    let own = ["docs/skills", ".claude/skills"].map(|d| (workspace.join(d), true));
    for (root, inside) in extra.chain(own) {
        for (folder, is_dir) in sorted_names(&root) {
            if !is_dir {
                continue;
            }
            let mut file = root.join(&folder).join("SKILL.md");
            if inside {
                let Ok(checked) = resolve_in_workspace(workspace, &file.to_string_lossy()) else { continue };
                file = checked;
            }
            if fs::metadata(&file).is_ok_and(|m| m.len() > MAX_SKILL_BYTES) {
                continue;
            }
            let Some(text) = fs::read(&file).ok().filter(|b| !b.is_empty()) else { continue };
            let (text, _) = sanitize_instruction_text(&String::from_utf8_lossy(&text), &format!("{folder}/SKILL.md"));
            let matter = front_matter(&text);
            let value = |key: &str| matter.iter().rev().find(|m| m.0 == key).map(|m| m.1.as_str()).filter(|v| !v.is_empty());
            let name = value("name").unwrap_or(&folder).to_string();
            let Some(description) = value("description") else { continue };
            if !seen.iter().any(|s| s.0 == name) {
                seen.push((name, description.to_string()));
            }
        }
    }
    // As `localeCompare` orders plain names: letters before their case.
    seen.sort_by_cached_key(|s| (s.0.to_lowercase(), s.0.chars().map(char::is_uppercase).collect::<Vec<_>>()));
    seen.into_iter().map(|(name, description)| text_object(vec![("name", Value::Str(name)), ("description", Value::Str(description))])).collect()
}

/// `readAcpProjectContext`: what an outside editor's session starts with.
pub fn project_context(workspace: &Path, extra_skill_roots: &[PathBuf]) -> Value {
    let mut members = vec![("workspace", Value::text(workspace.to_string_lossy()))];
    members.extend(read_project_guide(workspace).map(|guide| ("agentsMd", Value::Str(guide))));
    members.push(("pathRules", Value::Arr(path_rules(workspace))));
    members.push(("skills", Value::Arr(skills(workspace, extra_skill_roots))));
    text_object(members)
}
