//! Unity YAML documents and prefab instances, as packages/core/src/unity-prefabs.ts reads them; the hand-written
//! matchers follow that file's patterns. Line ends are `\n` only here (the reader has split them).

use std::collections::{HashMap, HashSet};

/// `\s` and `String.prototype.trim` of JavaScript.
pub(crate) fn is_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

pub(crate) fn trim(s: &str) -> &str {
    s.trim_matches(is_space)
}

pub(crate) fn trim_start(s: &str) -> &str {
    s.trim_start_matches(is_space)
}

/// JavaScript's `Number(text)`.
pub(crate) fn number(text: &str) -> f64 {
    let s = trim(text);
    if s.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if s.get(..2).is_some_and(|p| p.eq_ignore_ascii_case(prefix)) {
            let digits = &s[2..];
            if digits.is_empty() {
                return f64::NAN;
            }
            return digits.chars().try_fold(0.0, |n, c| Some(n * f64::from(radix) + f64::from(c.to_digit(radix)?))).unwrap_or(f64::NAN);
        }
    }
    let unsigned = s.strip_prefix(['+', '-']).unwrap_or(s);
    if unsigned == "Infinity" {
        return if s.starts_with('-') { f64::NEG_INFINITY } else { f64::INFINITY };
    }
    // Rust also reads "inf" and "nan", which JavaScript does not.
    if !unsigned.bytes().all(|b| b.is_ascii_digit() || b".eE+-".contains(&b)) {
        return f64::NAN;
    }
    s.parse().unwrap_or(f64::NAN)
}

fn digits(s: &str) -> usize {
    s.bytes().take_while(u8::is_ascii_digit).count()
}

fn signed(s: &str) -> Option<usize> {
    let sign = usize::from(s.starts_with('-'));
    let n = digits(&s[sign..]);
    (n > 0).then_some(sign + n)
}

/// The length of the file id (`-?\d+(?:~-?\d+)*`) at the start.
pub(crate) fn file_id_len(s: &str) -> Option<usize> {
    let mut at = signed(s)?;
    while s[at..].starts_with('~') {
        let Some(n) = signed(&s[at + 1..]) else { break };
        at += 1 + n;
    }
    Some(at)
}

/// The 32 lowercase hex digits of a GUID at the start.
pub(crate) fn guid_at(s: &str) -> Option<&str> {
    let g = s.get(..32)?;
    g.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)).then_some(g)
}

/// Every place `key` occurs, with the text after it.
pub(crate) fn after<'a>(s: &'a str, key: &'a str) -> impl Iterator<Item = (usize, &'a str)> + 'a {
    s.match_indices(key).map(move |(i, _)| (i, &s[i + key.len()..]))
}

/// `field`: the text after `key:` on the first line that has it after some white space.
pub(crate) fn field<'a>(body: &'a str, key: &str) -> Option<&'a str> {
    let mut blank_before = false;
    for line in body.split('\n') {
        let start = trim_start(line);
        if let Some(rest) = start.strip_prefix(key).and_then(|r| r.strip_prefix(':')) {
            if blank_before || start.len() < line.len() {
                return Some(rest.trim_start_matches([' ', '\t']));
            }
        }
        blank_before = start.is_empty();
    }
    None
}

/// A reference: its file id, and the asset's GUID when it names one.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Ref {
    pub file_id: String,
    pub guid: Option<String>,
}

/// `ref`: `{fileID: 123, guid: abc, type: 3}`.
pub(crate) fn reference(s: Option<&str>) -> Option<Ref> {
    for (_, rest) in after(s?, "fileID:") {
        let rest = trim_start(rest);
        let Some(n) = file_id_len(rest) else { continue };
        let guid = rest[n..].strip_prefix(',').map(trim_start).and_then(|r| r.strip_prefix("guid:")).and_then(|r| guid_at(trim_start(r)));
        return Some(Ref { file_id: rest[..n].to_string(), guid: guid.map(str::to_string) });
    }
    None
}

/// The `fileID` and GUID of `{fileID: N, guid: …}` right at the start.
pub(crate) fn asset_ref(s: &str) -> Option<(&str, &str)> {
    let s = trim_start(trim_start(s).strip_prefix('{')?.strip_prefix("fileID:")?);
    let n = signed(s)?;
    let rest = trim_start(s[n..].strip_prefix(',')?).strip_prefix("guid:")?;
    Some((&s[..n], guid_at(trim_start(rest))?))
}

/// `prefabSources`: the GUIDs of the prefabs a file places, each once, in order.
pub(crate) fn prefab_sources(text: &str) -> Vec<String> {
    let mut found: Vec<(usize, &str)> = ["m_SourcePrefab:", "m_ParentPrefab:"].iter().flat_map(|key| after(text, key)).filter_map(|(i, rest)| Some((i, asset_ref(rest)?.1))).collect();
    found.sort_by_key(|f| f.0);
    let mut seen = HashSet::new();
    found.into_iter().filter(|f| seen.insert(f.1)).map(|f| f.1.to_string()).collect()
}

/// One YAML document: `--- !u!<class> &<id>[ stripped]` and its text.
#[derive(Debug, Clone, Default)]
pub(crate) struct Doc {
    pub cls: String,
    pub id: String,
    pub stripped: bool,
    pub body: String,
    pub keys: Vec<String>,
    pub instance_root: Option<String>,
    pub root_source: Option<String>,
}

/// `parseDocs`.
pub(crate) fn parse_docs(text: &str) -> Vec<Doc> {
    let mut starts: Vec<usize> = text.match_indices("--- !u!").map(|(i, _)| i).filter(|&i| i == 0 || text.as_bytes()[i - 1] == b'\n').collect();
    starts.push(text.len());
    starts.windows(2).filter_map(|w| doc(&text[w[0] + 7..w[1]])).collect()
}

fn doc(d: &str) -> Option<Doc> {
    let c = digits(d);
    let rest = d[c..].strip_prefix(" &").filter(|_| c > 0)?;
    let n = signed(rest)?;
    let tail = &rest[n..];
    let body = tail.find('\n').map_or("", |i| &tail[i + 1..]);
    Some(Doc { cls: d[..c].into(), id: rest[..n].into(), stripped: tail.starts_with(" stripped"), body: body.into(), ..Doc::default() })
}

pub(crate) fn indent_of(line: &str) -> usize {
    line.len() - trim_start(line).len()
}

/// YAML's double-quoted escapes; `None` for what a Rust string cannot hold as JavaScript does.
fn unescape(s: &str) -> Option<String> {
    let mut units: Vec<u16> = Vec::new();
    let mut chars = s.chars();
    let mut buf = [0u16; 2];
    while let Some(c) = chars.next() {
        if c != '\\' {
            units.extend_from_slice(c.encode_utf16(&mut buf));
            continue;
        }
        let Some(e) = chars.next() else {
            units.push(u16::from(b'\\'));
            break;
        };
        let width = match e {
            'u' => 4,
            'U' => 8,
            'x' => 2,
            _ => 0,
        };
        let hex = chars.as_str().get(..width).filter(|h| width > 0 && h.bytes().all(|b| b.is_ascii_hexdigit()));
        if let Some(hex) = hex {
            let code = u32::from_str_radix(hex, 16).ok()?;
            chars = chars.as_str()[width..].chars();
            match u16::try_from(code) {
                Ok(unit) => units.push(unit),
                Err(_) => units.extend_from_slice(char::from_u32(code)?.encode_utf16(&mut buf)),
            }
            continue;
        }
        let simple = match e {
            'n' => '\n',
            't' => '\t',
            'r' => '\r',
            '0' => '\0',
            '_' => '\u{a0}',
            'N' => '\u{85}',
            'L' => '\u{2028}',
            'P' => '\u{2029}',
            'e' => '\u{1b}',
            'a' => '\u{7}',
            'b' => '\u{8}',
            other => other,
        };
        units.extend_from_slice(simple.encode_utf16(&mut buf));
    }
    String::from_utf16(&units).ok()
}

/// Lines of a flow scalar folded as YAML does.
fn fold(first: &str, more: &[&str], escaped: bool) -> String {
    let mut out = first.to_string();
    let mut after_empty = false;
    for line in more {
        let l = trim(line);
        if escaped && out.bytes().rev().take_while(|&b| b == b'\\').count() % 2 == 1 {
            out.pop();
            out.push_str(l);
            after_empty = false;
        } else if l.is_empty() {
            out.push('\n');
            after_empty = true;
        } else {
            if !after_empty {
                out.push(' ');
            }
            out.push_str(l);
            after_empty = false;
        }
    }
    out
}

fn parse_scalar(rest: &str, more: &[&str]) -> Option<String> {
    if let Some(quoted) = rest.strip_prefix('"') {
        let all = fold(quoted, more, true);
        let mut end = all.len();
        let mut chars = all.char_indices();
        while let Some((i, c)) = chars.next() {
            if c == '\\' {
                chars.next();
            } else if c == '"' {
                end = i;
                break;
            }
        }
        return unescape(&all[..end]);
    }
    if let Some(quoted) = rest.strip_prefix('\'') {
        let all = fold(quoted, more, false);
        let mut end = all.len();
        let mut chars = all.char_indices().peekable();
        while let Some((i, c)) = chars.next() {
            if c != '\'' {
                continue;
            }
            if chars.next_if(|&(_, next)| next == '\'').is_none() {
                end = i;
                break;
            }
        }
        return Some(all[..end].replace("''", "'"));
    }
    let block = rest.strip_prefix(['|', '>']).is_some_and(|r| matches!(r, "" | "-" | "+"));
    if block {
        let lines: Vec<&str> = more.iter().map(|l| l.trim_end_matches(is_space)).collect();
        let cut = lines.iter().filter(|l| !l.is_empty()).map(|l| indent_of(l)).min().unwrap_or(0);
        let body: Vec<&str> = lines.iter().map(|l| l.get(cut..).unwrap_or("")).collect();
        let joined = body.join(if rest.starts_with('|') { "\n" } else { " " });
        return Some(joined.trim_end_matches('\n').to_string());
    }
    Some(trim(&fold(rest, more, false)).to_string())
}

/// `yamlScalar`: `Some(None)` when the document has no such field, `None` when it cannot be read as the app would.
pub(crate) fn scalar(body: &str, key: &str) -> Option<Option<String>> {
    let lines: Vec<&str> = body.split('\n').collect();
    for (i, line) in lines.iter().enumerate() {
        let Some(tail) = trim_start(line).strip_prefix(key).and_then(|r| r.strip_prefix(':')) else { continue };
        if !(tail.is_empty() || tail.starts_with([' ', '\t'])) {
            continue;
        }
        let indent = indent_of(line);
        let mut more: Vec<&str> = lines[i + 1..].iter().copied().take_while(|l| trim(l).is_empty() || indent_of(l) > indent).collect();
        while more.last().is_some_and(|l| trim(l).is_empty()) {
            more.pop();
        }
        let rest = tail.trim_start_matches([' ', '\t']).trim_end_matches(is_space);
        return parse_scalar(rest, &more).map(Some);
    }
    Some(None)
}

fn word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// A value as a YAML scalar: numbers and simple words as they are, anything else double-quoted.
fn scalar_text(v: &str) -> String {
    if v.bytes().all(|b| word(b) || b"-+.".contains(&b)) {
        v.to_string()
    } else {
        crate::api::Json::text(v).write()
    }
}

/// `key:` of a line with its indent and value, as `^(\s*)(\w+):(?:[ \t]+(.*))?$`.
fn key_line(line: &str) -> Option<(&str, &str, &str)> {
    let start = trim_start(line);
    let n = start.bytes().take_while(|&b| word(b)).count();
    let tail = start[n..].strip_prefix(':').filter(|_| n > 0)?;
    (tail.is_empty() || tail.starts_with([' ', '\t'])).then(|| (&line[..line.len() - start.len()], &start[..n], tail.trim_start_matches([' ', '\t'])))
}

/// An inline map with one key's value changed; `None` when it has no such key.
fn set_inline(map: &str, key: &str, value: &str) -> Option<String> {
    let b = map.as_bytes();
    for (i, _) in map.match_indices(['{', ',']) {
        let rest = trim_start(&map[i + 1..]);
        let Some(tail) = rest.strip_prefix(key).and_then(|r| r.strip_prefix(':')) else { continue };
        let mut from = map.len() - trim_start(tail).len();
        let to = from + b[from..].iter().position(|&c| c == b',' || c == b'}').unwrap_or(b.len() - from);
        from = from.min(to);
        return Some(format!("{}{}{}", &map[..from], scalar_text(value), &map[to..]));
    }
    None
}

/// `setProp`: one override applied to a document's text; the same text when the path is not found.
pub(crate) fn set_prop(body: &str, path: &str, value: &str, object: Option<&str>) -> String {
    try_set(body, path, value, object).unwrap_or_else(|| body.to_string())
}

fn try_set(body: &str, path: &str, value: &str, object: Option<&str>) -> Option<String> {
    let segs: Vec<&str> = path.split('.').collect();
    if segs.iter().any(|s| s.is_empty() || !s.bytes().all(word) || *s == "Array") {
        return None;
    }
    let mut lines: Vec<String> = body.split('\n').map(str::to_string).collect();
    let (mut from, mut end) = (0, lines.len());
    let mut parent: Option<usize> = None;
    for (s, seg) in segs.iter().enumerate() {
        let (at, indent, rest) = (from..end).find_map(|i| {
            let (indent, key, rest) = key_line(&lines[i])?;
            (key == *seg && parent.is_none_or(|p| indent.len() > p)).then(|| (i, indent.to_string(), trim(rest).to_string()))
        })?;
        let width = indent.len();
        let mut block_end = at + 1;
        while block_end < end {
            let l = &lines[block_end];
            let inside = trim(l).is_empty() || indent_of(l) > width || (rest.is_empty() && indent_of(l) == width && trim_start(l).starts_with("- "));
            if !inside {
                break;
            }
            block_end += 1;
        }
        if rest.starts_with('{') && s + 2 == segs.len() {
            let changed = set_inline(&rest, segs[s + 1], value)?;
            lines[at] = format!("{indent}{seg}: {changed}");
            return Some(lines.join("\n"));
        }
        if s + 1 == segs.len() {
            if rest.is_empty() && lines[at + 1..block_end].iter().any(|l| !trim(l).is_empty()) {
                return None;
            }
            let v = match object {
                Some(o) if value.is_empty() && o.contains("fileID") => trim(o).to_string(),
                _ => scalar_text(value),
            };
            lines.splice(at..block_end, [format!("{indent}{seg}: {v}")]);
            return Some(lines.join("\n"));
        }
        from = at + 1;
        end = block_end;
        parent = Some(width);
    }
    None
}

/// One override of a prefab instance.
#[derive(Debug, Clone)]
pub(crate) struct Override {
    pub file_id: String,
    pub guid: Option<String>,
    pub path: String,
    pub value: String,
    pub object: Option<String>,
}

/// `modsOf`.
pub(crate) fn mods_of(body: &str) -> Option<Vec<Override>> {
    let lines: Vec<&str> = body.split('\n').collect();
    let Some(start) = lines.iter().position(|l| trim(l) == "m_Modifications:") else { return Some(Vec::new()) };
    let key_indent = indent_of(lines[start]);
    let mut items: Vec<Vec<String>> = Vec::new();
    for l in &lines[start + 1..] {
        if !trim(l).is_empty() && indent_of(l) <= key_indent && !trim_start(l).starts_with("- ") {
            break;
        }
        if trim_start(l).starts_with("- target:") {
            items.push(vec![l.replacen("- ", "  ", 1)]);
        } else if let Some(item) = items.last_mut() {
            item.push((*l).to_string());
        }
    }
    let mut out = Vec::new();
    for item in items {
        let chunk = item.join("\n");
        let target = reference(field(&chunk, "target"));
        let path = field(&chunk, "propertyPath").map(trim).filter(|p| !p.is_empty());
        let (Some(t), Some(path)) = (target, path) else { continue };
        let object = field(&chunk, "objectReference").map(trim).filter(|o| !o.is_empty()).map(str::to_string);
        out.push(Override { file_id: t.file_id, guid: t.guid, path: path.to_string(), value: scalar(&chunk, "value")?.unwrap_or_default(), object });
    }
    Some(out)
}

/// `fileIdOf`: Unity names an object of a nested prefab (instance ^ source) & 2^63-1.
pub(crate) fn file_id_of(id: &str) -> Option<String> {
    let Some((head, tail)) = id.split_once('~') else { return Some(id.to_string()) };
    // Past i128 the app's BigInt would differ: declined.
    let a: i128 = head.parse().ok()?;
    let b: i128 = file_id_of(tail)?.parse().ok()?;
    Some(((a ^ b) & i128::from(i64::MAX)).to_string())
}

/// Every `{fileID: N}` of a text renamed by `name` (which keeps it with `None`).
fn rename_refs(body: &str, name: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::new();
    let mut copied = 0;
    for (i, rest) in after(body, "{fileID: ") {
        let Some(n) = file_id_len(rest) else { continue };
        if !rest[n..].starts_with('}') {
            continue;
        }
        let Some(new) = name(&rest[..n]) else { continue };
        let at = i + "{fileID: ".len();
        out.push_str(&body[copied..at]);
        out.push_str(&new);
        copied = at + n;
    }
    out.push_str(&body[copied..]);
    out
}

/// How deep prefabs inside prefabs are expanded.
pub(crate) const PREFAB_DEPTH: usize = 6;
const MAX_EXPANDED_DOCS: usize = 150_000;
/// The most text all expanded copies may hold here.
const MAX_EXPANDED_BYTES: usize = 512 * 1024 * 1024;

fn is_transform(d: &Doc) -> bool {
    d.cls == "4" || d.cls == "224"
}

struct Expander<'a> {
    prefabs: &'a HashMap<String, String>,
    memo: HashMap<String, Option<std::rc::Rc<Vec<Doc>>>>,
    added: usize,
    bytes: usize,
}

impl Expander<'_> {
    fn load(&mut self, guid: &str, stack: &mut Vec<String>) -> Option<Option<std::rc::Rc<Vec<Doc>>>> {
        if stack.iter().any(|g| g == guid) || stack.len() >= PREFAB_DEPTH {
            return Some(None);
        }
        if let Some(done) = self.memo.get(guid) {
            return Some(done.clone());
        }
        let prefabs = self.prefabs;
        let inner = match prefabs.get(guid).filter(|t| !t.is_empty()) {
            Some(text) => {
                stack.push(guid.to_string());
                let mut docs = self.file(parse_docs(text), stack)?;
                stack.pop();
                for d in &mut docs {
                    d.instance_root = None;
                    d.root_source = None;
                }
                Some(std::rc::Rc::new(docs))
            }
            None => None,
        };
        self.memo.insert(guid.to_string(), inner.clone());
        Some(inner)
    }

    fn file(&mut self, list: Vec<Doc>, stack: &mut Vec<String>) -> Option<Vec<Doc>> {
        // The copies in the order their instances first appear.
        let mut copies: Vec<(String, Vec<Doc>)> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        for pi in &list {
            if pi.cls != "1001" || pi.stripped {
                continue;
            }
            let src = reference(field(&pi.body, "m_SourcePrefab")).or_else(|| reference(field(&pi.body, "m_ParentPrefab")));
            let Some(guid) = src.and_then(|s| s.guid) else { continue };
            let Some(inner) = self.load(&guid, stack)? else { continue };
            if self.added + inner.len() > MAX_EXPANDED_DOCS {
                continue;
            }
            self.added += inner.len();
            let mut copy = Vec::with_capacity(inner.len());
            for d in inner.iter() {
                let body = rename_refs(&d.body, |x| (x != "0").then(|| format!("{}~{x}", pi.id)));
                self.bytes += body.len();
                if self.bytes > MAX_EXPANDED_BYTES {
                    return None;
                }
                let mut keys = d.keys.clone();
                keys.push(format!("{guid}:{}", file_id_of(&d.id)?));
                copy.push(Doc { cls: d.cls.clone(), id: format!("{}~{}", pi.id, d.id), stripped: d.stripped, body, keys, ..Doc::default() });
            }
            let mut by_key: HashMap<String, Vec<usize>> = HashMap::new();
            for (i, d) in copy.iter().enumerate() {
                for k in &d.keys {
                    by_key.entry(k.clone()).or_default().push(i);
                }
            }
            for m in mods_of(&pi.body)? {
                let key = format!("{}:{}", m.guid.as_deref().unwrap_or(&guid), m.file_id);
                for &i in by_key.get(&key).map_or(&[][..], Vec::as_slice) {
                    copy[i].body = set_prop(&copy[i].body, &m.path, &m.value, m.object.as_deref());
                }
            }
            // The prefab's root Transform hangs where the instance was placed.
            let root = copy.iter().position(|d| is_transform(d) && !d.stripped && reference(field(&d.body, "m_Father")).is_some_and(|r| r.file_id == "0"));
            if let Some(i) = root {
                let parent = reference(field(&pi.body, "m_TransformParent")).map_or_else(|| "0".to_string(), |r| r.file_id);
                let root = &mut copy[i];
                root.body = set_prop(&root.body, "m_Father", "", Some(&format!("{{fileID: {parent}}}")));
                root.instance_root = Some(pi.id.clone());
                root.root_source = Some(file_id_of(&root.id[pi.id.len() + 1..])?);
            }
            match at.get(&pi.id) {
                Some(&i) => copies[i].1 = copy,
                None => {
                    at.insert(pi.id.clone(), copies.len());
                    copies.push((pi.id.clone(), copy));
                }
            }
        }
        if copies.is_empty() {
            return Some(list);
        }
        // Stripped stand-ins of expanded objects point at the expanded objects.
        let mut firsts: Vec<HashMap<&str, &str>> = vec![HashMap::new(); copies.len()];
        for (i, (_, copy)) in copies.iter().enumerate() {
            for d in copy {
                for k in &d.keys {
                    firsts[i].entry(k.as_str()).or_insert(d.id.as_str());
                }
            }
        }
        let mut renamed: HashMap<String, String> = HashMap::new();
        for d in list.iter().filter(|d| d.stripped) {
            let pi = reference(field(&d.body, "m_PrefabInstance"));
            let src = reference(field(&d.body, "m_CorrespondingSourceObject"));
            let (Some(pi), Some(src)) = (pi, src) else { continue };
            let Some(&i) = at.get(&pi.file_id) else { continue };
            let key = format!("{}:{}", src.guid.as_deref().unwrap_or("undefined"), src.file_id);
            if let Some(hit) = firsts[i].get(key.as_str()) {
                renamed.insert(d.id.clone(), (*hit).to_string());
            }
        }
        let mut out: Vec<Doc> = list.into_iter().filter(|d| !((d.cls == "1001" && at.contains_key(&d.id)) || renamed.contains_key(&d.id))).collect();
        out.extend(copies.into_iter().flat_map(|c| c.1));
        if !renamed.is_empty() {
            for d in &mut out {
                d.body = rename_refs(&d.body, |x| renamed.get(x).cloned());
            }
        }
        Some(out)
    }
}

/// `expandPrefabs`: every prefab instance expanded into the prefab's documents, overrides applied.
pub(crate) fn expand_prefabs(docs: Vec<Doc>, prefabs: &HashMap<String, String>) -> Option<Vec<Doc>> {
    Expander { prefabs, memo: HashMap::new(), added: 0, bytes: 0 }.file(docs, &mut Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_as_the_app_does() {
        assert_eq!(field("m_Name: no\n  m_Name:  yes", "m_Name"), Some("yes"));
        assert_eq!(field("m_Name: no", "m_Name"), None);
        assert_eq!(scalar("  m_text: \"\\u05D0 a\n    b\"", "m_text"), Some(Some("א a b".into())));
        assert_eq!(scalar("  m_text: 'it''s'", "m_text"), Some(Some("it's".into())));
        assert_eq!(scalar("  m_text: \"\\uD800\"", "m_text"), None, "half a pair is left to the app");
        assert_eq!(set_prop("  p: {x: 1, y: 2}", "p.y", "5", None), "  p: {x: 1, y: 5}");
        assert_eq!(file_id_of("1~3").as_deref(), Some("2"));
        assert!(number("inf").is_nan() && number(" ") == 0.0 && number("0x1F") == 31.0);
    }
}
