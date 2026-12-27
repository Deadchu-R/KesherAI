//! Prefab instances of a Unity scene (`packages/core/src/unity-prefabs.ts`; change them together): each
//! PrefabInstance document is expanded into the prefab's own documents with the overrides applied to their text, so
//! [`super::unity_scene`] sees one flat list. An object from a prefab gets the id "<instance>~<id in the prefab>".
//! `tests/games_unity_scene.rs` replays what the TypeScript writes. Nothing is read from disk or written here.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use super::unity_scene::{field, file_id_end, indent_of, mods_of, parse_docs, parse_ref, Doc};
use kesher_core::json::Value;

/// How deep prefabs inside prefabs are expanded (a deeper one stays a placeholder).
pub const PREFAB_DEPTH: usize = 6;
/// The most documents all expansions of one scene may add.
pub const MAX_EXPANDED_DOCS: usize = 150_000;

/// The GUIDs of the prefabs a file places (m_SourcePrefab; older projects m_ParentPrefab), each once, in file order.
pub fn prefab_sources(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    for key in ["m_SourcePrefab:", "m_ParentPrefab:"] {
        for (at, _) in text.match_indices(key) {
            let rest = text[at + key.len()..].trim_start();
            let Some(rest) = rest.strip_prefix('{').map(str::trim_start).and_then(|r| r.strip_prefix("fileID:")) else { continue };
            let rest = rest.trim_start();
            let digits = rest.strip_prefix('-').unwrap_or(rest);
            let after = digits.trim_start_matches(|c: char| c.is_ascii_digit());
            if after.len() == digits.len() {
                continue;
            }
            let Some(rest) = after.strip_prefix(',').map(str::trim_start).and_then(|r| r.strip_prefix("guid:")) else { continue };
            if let Some(hex) = rest.trim_start().get(..32) {
                if hex.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
                    found.push((at, hex.to_string()));
                }
            }
        }
    }
    found.sort();
    let mut seen = HashSet::new();
    found.into_iter().map(|(_, g)| g).filter(|g| seen.insert(g.clone())).collect()
}

/// A value as a YAML scalar: numbers and simple words as they are, anything else double-quoted.
fn scalar_text(v: &str) -> String {
    if v.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'+' | b'_' | b'.')) {
        v.to_string()
    } else {
        Value::text(v).write()
    }
}

fn is_name(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

/// A line `<indent><key>:[ <rest>]` as (indent, key, rest). A carriage return in the rest does not match, as in
/// JavaScript.
fn key_line(line: &str) -> Option<(&str, &str, &str)> {
    let t = line.trim_start();
    let indent = &line[..line.len() - t.len()];
    let (key, after) = t.split_once(':')?;
    let spaced = after.is_empty() || after.starts_with([' ', '\t']);
    (is_name(key) && spaced && !after.contains(['\r', '\u{2028}', '\u{2029}'])).then(|| (indent, key, after.trim()))
}

/// Where `{k:` or `, k:` of an inline map has its value: from after the colon's spaces to the next `,` or `}`.
fn inline_value(map: &str, k: &str) -> Option<(usize, usize)> {
    map.match_indices(['{', ',']).find_map(|(at, _)| {
        let t = map[at + 1..].trim_start();
        let rest = t.strip_prefix(k)?.strip_prefix(':')?.trim_start();
        let from = map.len() - rest.len();
        Some((from, from + rest.find([',', '}']).unwrap_or(rest.len())))
    })
}

/// One override applied to a document's text (`setProp`): `m_LocalPosition.x` sets one key of an inline map, `m_Name`
/// a whole field, an object reference its `{fileID…}`. Array elements are not applied; `None` when nothing changes.
fn set_prop(body: &str, path: &str, value: &str, obj_ref: Option<&str>) -> Option<String> {
    let segs: Vec<&str> = path.split('.').collect();
    if segs.iter().any(|s| !is_name(s) || *s == "Array") {
        return None;
    }
    let mut lines: Vec<String> = body.split('\n').map(str::to_string).collect();
    let (mut from, mut end, mut parent_indent) = (0, lines.len(), None);
    for (s, seg) in segs.iter().enumerate() {
        let (at, indent, rest) = (from..end).find_map(|i| {
            let (ind, key, rest) = key_line(&lines[i])?;
            let n = ind.chars().count();
            (key == *seg && parent_indent.is_none_or(|p| n > p)).then(|| (i, ind.to_string(), rest.to_string()))
        })?;
        let width = indent.chars().count();
        let mut block_end = at + 1;
        // A block: more-indented lines, and for a list Unity's "- " items at the key's own indent.
        while block_end < end {
            let l = &lines[block_end];
            let item = rest.is_empty() && indent_of(l) == width && l.trim_start().starts_with("- ");
            if !(l.trim().is_empty() || indent_of(l) > width || item) {
                break;
            }
            block_end += 1;
        }
        if rest.starts_with('{') && s + 2 == segs.len() {
            let (a, b) = inline_value(&rest, segs[s + 1])?;
            lines[at] = format!("{indent}{seg}: {}{}{}", &rest[..a], scalar_text(value), &rest[b..]);
            return Some(lines.join("\n"));
        }
        if s + 1 == segs.len() {
            // A block (a nested map or a list) is never replaced by a scalar.
            if rest.is_empty() && lines[at + 1..block_end].iter().any(|l| !l.trim().is_empty()) {
                return None;
            }
            let v = match obj_ref {
                Some(r) if value.is_empty() && r.contains("fileID") => r.trim().to_string(),
                _ => scalar_text(value),
            };
            lines.splice(at..block_end, [format!("{indent}{seg}: {v}")]);
            return Some(lines.join("\n"));
        }
        (from, end, parent_indent) = (at + 1, block_end, Some(width));
    }
    None
}

/// A "~" id's fileID in the file that holds it: Unity names an object of a nested prefab (instance ^ source) & 2^63-1.
fn file_id_of(id: &str) -> String {
    let Some((outer, inner)) = id.split_once('~') else { return id.to_string() };
    match (outer.parse::<i128>(), file_id_of(inner).parse::<i128>()) {
        (Ok(a), Ok(b)) => ((a ^ b) & i128::from(i64::MAX)).to_string(),
        _ => id.to_string(),
    }
}

/// Every `{fileID: <id>}` of a text, the id replaced by what `rename` answers.
fn rename_refs(body: &str, rename: impl Fn(&str) -> Option<String>) -> String {
    const OPEN: &str = "{fileID: ";
    let mut out = String::with_capacity(body.len());
    let mut copied = 0;
    for (at, _) in body.match_indices(OPEN) {
        let from = at + OPEN.len();
        let Some(end) = file_id_end(body.as_bytes(), from) else { continue };
        if body.as_bytes().get(end) != Some(&b'}') {
            continue;
        }
        if let Some(new) = rename(&body[from..end]) {
            out.push_str(&body[copied..from]);
            out.push_str(&new);
            copied = end;
        }
    }
    out.push_str(&body[copied..]);
    out
}

/// A prefab's document copied into the file that placed it as instance `pi` (its id and local references renamed).
fn remap<'a>(d: &Doc<'_>, pi: &str, guid: &str) -> Doc<'a> {
    let mut keys = d.keys.clone();
    keys.push(format!("{guid}:{}", file_id_of(&d.id)));
    Doc {
        cls: Cow::Owned(d.cls.to_string()),
        id: Cow::Owned(format!("{pi}~{}", d.id)),
        stripped: d.stripped,
        body: Cow::Owned(rename_refs(&d.body, |x| (x != "0").then(|| format!("{pi}~{x}")))),
        keys,
        instance_root: None,
        root_source: None,
    }
}

struct Expansion<'p> {
    prefabs: &'p HashMap<String, String>,
    max_depth: usize,
    max_docs: usize,
    added: usize,
    /// Each prefab expanded once (its own ids), then copied per instance.
    memo: HashMap<String, Option<Rc<Vec<Doc<'p>>>>>,
}

impl<'p> Expansion<'p> {
    fn load(&mut self, guid: &str, stack: &mut Vec<String>) -> Option<Rc<Vec<Doc<'p>>>> {
        if stack.iter().any(|g| g == guid) || stack.len() >= self.max_depth {
            return None;
        }
        if let Some(known) = self.memo.get(guid) {
            return known.clone();
        }
        let prefabs = self.prefabs;
        let inner = prefabs.get(guid).filter(|t| !t.is_empty()).map(|text| {
            stack.push(guid.to_string());
            let mut docs = self.file(parse_docs(text), stack);
            stack.pop();
            for d in &mut docs {
                (d.instance_root, d.root_source) = (None, None);
            }
            Rc::new(docs)
        });
        self.memo.insert(guid.to_string(), inner.clone());
        inner
    }

    fn file<'a>(&mut self, list: Vec<Doc<'a>>, stack: &mut Vec<String>) -> Vec<Doc<'a>> {
        // The instances' copies, in the order the instances come.
        let mut copies: Vec<(String, Vec<Doc<'a>>)> = Vec::new();
        let mut copy_of: HashMap<String, usize> = HashMap::new();
        for pi in &list {
            if pi.cls != "1001" || pi.stripped {
                continue;
            }
            let Some(guid) = parse_ref(field(&pi.body, "m_SourcePrefab")).or_else(|| parse_ref(field(&pi.body, "m_ParentPrefab"))).and_then(|r| r.guid) else { continue };
            let Some(inner) = self.load(&guid, stack) else { continue };
            if self.added + inner.len() > self.max_docs {
                continue;
            }
            self.added += inner.len();
            let mut copy: Vec<Doc<'a>> = inner.iter().map(|d| remap(d, &pi.id, &guid)).collect();
            let mut by_key: HashMap<String, Vec<usize>> = HashMap::new();
            for (i, d) in copy.iter().enumerate() {
                for k in &d.keys {
                    by_key.entry(k.clone()).or_default().push(i);
                }
            }
            for m in mods_of(&pi.body) {
                let key = format!("{}:{}", m.guid.as_deref().unwrap_or(&guid), m.file_id);
                for &i in by_key.get(&key).map_or(&[][..], Vec::as_slice) {
                    if let Some(changed) = set_prop(&copy[i].body, &m.path, &m.value, m.obj_ref.as_deref()) {
                        copy[i].body = Cow::Owned(changed);
                    }
                }
            }
            // The prefab's root Transform hangs where the instance was placed.
            let root = copy.iter_mut().find(|d| (d.cls == "4" || d.cls == "224") && !d.stripped && parse_ref(field(&d.body, "m_Father")).is_some_and(|r| r.file_id == "0"));
            if let Some(root) = root {
                let parent = parse_ref(field(&pi.body, "m_TransformParent")).map_or_else(|| "0".to_string(), |r| r.file_id);
                if let Some(changed) = set_prop(&root.body, "m_Father", "", Some(&format!("{{fileID: {parent}}}"))) {
                    root.body = Cow::Owned(changed);
                }
                root.instance_root = Some(pi.id.to_string());
                root.root_source = Some(file_id_of(root.id.get(pi.id.len() + 1..).unwrap_or_default()));
            }
            match copy_of.get(pi.id.as_ref()) {
                Some(&at) => copies[at].1 = copy,
                None => {
                    copy_of.insert(pi.id.to_string(), copies.len());
                    copies.push((pi.id.to_string(), copy));
                }
            }
        }
        if copies.is_empty() {
            return list;
        }
        // Stripped stand-ins of expanded objects → the expanded objects.
        let mut renamed: HashMap<String, String> = HashMap::new();
        for d in &list {
            if !d.stripped {
                continue;
            }
            let pi = parse_ref(field(&d.body, "m_PrefabInstance"));
            let src = parse_ref(field(&d.body, "m_CorrespondingSourceObject"));
            let (Some(pi), Some(src)) = (pi, src) else { continue };
            let (Some(&at), Some(guid)) = (copy_of.get(&pi.file_id), src.guid) else { continue };
            let key = format!("{guid}:{}", src.file_id);
            if let Some(hit) = copies[at].1.iter().find(|c| c.keys.contains(&key)) {
                renamed.insert(d.id.to_string(), hit.id.to_string());
            }
        }
        let mut out: Vec<Doc<'a>> = list.into_iter().filter(|d| !(d.cls == "1001" && copy_of.contains_key(d.id.as_ref())) && !renamed.contains_key(d.id.as_ref())).collect();
        for (_, c) in copies {
            out.extend(c);
        }
        if !renamed.is_empty() {
            for d in &mut out {
                d.body = Cow::Owned(rename_refs(&d.body, |x| renamed.get(x).cloned()));
            }
        }
        out
    }
}

/// `expandPrefabs`: every prefab instance of a file expanded, up to `max_depth` (never a prefab inside itself) and at
/// most `max_docs` documents added. An instance whose prefab is not given stays as its PrefabInstance document.
pub(super) fn expand_prefabs<'a>(docs: Vec<Doc<'a>>, prefabs: &HashMap<String, String>, max_depth: usize, max_docs: usize) -> Vec<Doc<'a>> {
    Expansion { prefabs, max_depth, max_docs, added: 0, memo: HashMap::new() }.file(docs, &mut Vec::new())
}
