//! `POST /api/skills` (K53): the skills behind `GET /api/skills` (`discoverSkills` in packages/skills/src/index.ts);
//! read-only. The app names the folders in order (its own, then the plugins'), then orders the list by name and marks its
//! own. Only the frontmatter is read. Change both sides together. Anything the app might read otherwise is declined.

use std::collections::HashSet;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use crate::api::{Json, Request, Response};
use crate::store_files::list_folder;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/skills", handle: |req, _| skills(req).unwrap_or_else(Response::declined) }];

/// `MAX_SKILL_BYTES`, `HEAD_BYTES` and `MAX_DESCRIPTION_CHARS`.
const MAX_SKILL: u64 = 64 * 1024;
const HEAD: u64 = 8 * 1024;
const MAX_DESCRIPTION: usize = 1024;
const MAX_ROOTS: usize = 200;
const MAX_SKILLS: usize = 2000;

/// The white space of JavaScript's `\s` and `trim`.
fn space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// The frontmatter's keys and values in order, a repeat taking the first one's place. `Some(empty)` without one.
fn frontmatter(head: &[u8]) -> Option<Vec<(String, String)>> {
    let Some(rest) = head.strip_prefix(b"---\n").or_else(|| head.strip_prefix(b"---\r\n")) else { return Some(Vec::new()) };
    let Some(end) = rest.windows(4).position(|w| w == b"\n---") else { return Some(Vec::new()) };
    let block = std::str::from_utf8(&rest[..end]).ok()?;
    let block = block.strip_suffix('\r').unwrap_or(block);
    if block.contains(['\u{2028}', '\u{2029}', '\u{fffd}']) {
        return None;
    }
    let mut out: Vec<(String, String)> = Vec::new();
    for line in block.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.contains('\r') {
            return None;
        }
        let Some((key, value)) = line.split_once(':') else { continue };
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
            continue;
        }
        // A plain object moves array indexes to the front and takes `__proto__` for its prototype.
        if key == "__proto__" || key.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let mut value = value.trim_matches(space);
        if value.len() >= 2 && ((value.starts_with('"') && value.ends_with('"')) || (value.starts_with('\'') && value.ends_with('\''))) {
            value = &value[1..value.len() - 1];
        }
        match out.iter_mut().find(|(k, _)| k == key) {
            Some(old) => old.1 = value.to_string(),
            None => out.push((key.to_string(), value.to_string())),
        }
    }
    Some(out)
}

/// `description.slice(0, 1024)`, in UTF-16 units; `None` when the cut would halve a character.
fn cut(text: &str) -> Option<&str> {
    let mut units = 0;
    for (at, c) in text.char_indices() {
        if units == MAX_DESCRIPTION {
            return Some(&text[..at]);
        }
        units += c.len_utf16();
        if units > MAX_DESCRIPTION {
            return None;
        }
    }
    Some(text)
}

/// The head of a skill folder's `SKILL.md`; `Some(None)` for a folder that is no skill.
fn head(dir: &Path) -> Option<Option<Vec<u8>>> {
    let file = dir.join("SKILL.md");
    let meta = match fs::symlink_metadata(&file) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Some(None),
        Err(_) => return None,
    };
    // A link, and a file over the budget (the app says so in its log), are left to the app.
    if meta.is_symlink() || meta.len() > MAX_SKILL {
        return None;
    }
    if !meta.is_file() {
        return Some(None);
    }
    let mut bytes = Vec::new();
    fs::File::open(&file).ok()?.take(HEAD).read_to_end(&mut bytes).ok()?;
    Some(Some(bytes))
}

fn skills(req: &Request<'_>) -> Option<Response> {
    let body = req.json()?;
    let Json::Arr(roots) = body.get("roots")? else { return None };
    if roots.len() > MAX_ROOTS {
        return None;
    }
    let mut names = HashSet::new();
    let mut out = Vec::new();
    for (index, root) in roots.iter().enumerate() {
        let root = PathBuf::from(root.as_str()?);
        if !root.is_absolute() {
            return None;
        }
        let mut here = HashSet::new();
        for (folder, kind) in list_folder(&root)? {
            if !kind.is_dir() {
                continue;
            }
            let Some(bytes) = head(&root.join(&folder))? else { continue };
            let meta = frontmatter(&bytes)?;
            let value = |key: &str| meta.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str());
            let name = value("name").filter(|n| !n.is_empty()).unwrap_or(&folder).to_string();
            let description = value("description").unwrap_or("");
            if description.is_empty() {
                continue;
            }
            // Two of one name in one folder: which wins depends on the order the system lists them in.
            if !here.insert(name.clone()) {
                return None;
            }
            if !names.insert(name.clone()) {
                continue;
            }
            if out.len() >= MAX_SKILLS {
                return None;
            }
            let rest = meta.iter().filter(|(k, _)| k != "name" && k != "description").map(|(k, v)| (k.clone(), Json::text(v.as_str())));
            out.push(Json::Obj(vec![
                ("name".into(), Json::text(name)),
                ("description".into(), Json::text(cut(description)?)),
                ("meta".into(), Json::Obj(rest.collect())),
                ("root".into(), Json::number(index as f64)),
                ("folder".into(), Json::text(folder)),
            ]));
        }
    }
    Some(Response::ok(&Json::Obj(vec![("skills".into(), Json::Arr(out))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_as_the_app_reads_it() {
        let got = frontmatter(b"---\r\nname:  \"a\"\r\nextra: 'b\r\nnot a line\r\nname: c\r\n---\r\nbody").unwrap();
        assert_eq!(got, [("name".to_string(), "c".to_string()), ("extra".to_string(), "'b".to_string())]);
        assert!(frontmatter(b"---\n---").unwrap().is_empty());
        assert!(frontmatter(b"---\n1: x\n---\n").is_none());
    }

    #[test]
    fn a_description_is_cut_in_utf16_units() {
        assert_eq!(cut(&"a".repeat(1030)).unwrap().len(), 1024);
        assert!(cut(&format!("{}\u{1f600}", "a".repeat(1023))).is_none());
    }
}
