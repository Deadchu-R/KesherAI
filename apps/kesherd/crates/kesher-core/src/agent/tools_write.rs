//! The `write_file` and `edit_file` tools (tools.ts, workspace.ts): the same paths as the read tools
//! ([`Roots`]), the same answers and refusals. Stricter than the TypeScript: only a regular file is written over.
//! Not here: the privacy of a run's earlier files (the caller keeps what `before` says).

use std::fs;
use std::io::ErrorKind;
use std::path::PathBuf;

use super::api::ToolOutput;
use super::diff::make_diff;
use super::js::{js_space, trim};
use super::text::line_delta;
use crate::agent_files::{display_path, Roots};
use crate::json::{Value, Wire};

/// A file that was changed, and what it held.
#[derive(Debug, Clone, PartialEq)]
pub struct Written {
    /// The tool's output and diff.
    pub output: ToolOutput,
    /// The file.
    pub path: PathBuf,
    /// Its text before; `None` when new.
    pub before: Option<String>,
}

/// SHA-256 (FIPS 180-4), fed in parts.
pub(crate) struct Sha256 {
    k: [u32; 64],
    h: [u32; 8],
    /// The bytes that do not fill a block yet.
    rest: Vec<u8>,
    len: u64,
}

impl Sha256 {
    pub(crate) fn new() -> Self {
        let primes: Vec<u64> = (2..312u64).filter(|n| (2..*n).all(|d| n % d != 0)).collect();
        // The first 32 bits of the fractional parts of the square and cube roots of the primes.
        let fraction = |x: f64| ((x - x.floor()) * 4_294_967_296.0) as u32;
        let (mut k, mut h) = ([0; 64], [0; 8]);
        for (k, p) in k.iter_mut().zip(&primes) {
            *k = fraction((*p as f64).cbrt());
        }
        for (h, p) in h.iter_mut().zip(&primes) {
            *h = fraction((*p as f64).sqrt());
        }
        Sha256 { k, h, rest: Vec::with_capacity(64), len: 0 }
    }

    pub(crate) fn update(&mut self, mut data: &[u8]) {
        self.len += data.len() as u64;
        if !self.rest.is_empty() {
            let take = data.len().min(64 - self.rest.len());
            self.rest.extend_from_slice(&data[..take]);
            data = &data[take..];
            if self.rest.len() < 64 {
                return;
            }
            let block = std::mem::take(&mut self.rest);
            self.block(&block);
        }
        let mut blocks = data.chunks_exact(64);
        for block in &mut blocks {
            self.block(block);
        }
        self.rest.extend_from_slice(blocks.remainder());
    }

    #[allow(clippy::needless_range_loop)] // the schedule reads its earlier words
    fn block(&mut self, block: &[u8]) {
        let mut w = [0u32; 64];
        for i in 0..64 {
            w[i] = if i < 16 {
                u32::from_be_bytes([block[4 * i], block[4 * i + 1], block[4 * i + 2], block[4 * i + 3]])
            } else {
                let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
                let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
                w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1)
            };
        }
        let mut v = self.h;
        for i in 0..64 {
            let [a, b, c, d, e, f, g, last] = v;
            let t1 = last.wrapping_add(e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25)).wrapping_add((e & f) ^ (!e & g)).wrapping_add(self.k[i]).wrapping_add(w[i]);
            let t2 = (a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22)).wrapping_add((a & b) ^ (a & c) ^ (b & c));
            v = [t1.wrapping_add(t2), a, b, c, d.wrapping_add(t1), e, f, g];
        }
        for (h, v) in self.h.iter_mut().zip(v) {
            *h = h.wrapping_add(v);
        }
    }

    /// The hash as 64 hex characters.
    pub(crate) fn hex(mut self) -> String {
        let bits = (self.len * 8).to_be_bytes();
        let mut end = vec![0x80];
        while (self.rest.len() + end.len()) % 64 != 56 {
            end.push(0);
        }
        end.extend_from_slice(&bits);
        self.update(&end);
        self.h.iter().map(|x| format!("{x:08x}")).collect()
    }
}

/// SHA-256 as 64 hex characters.
pub(crate) fn sha256(data: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(data);
    hash.hex()
}

/// The size and hash of the new content, and the lines changed.
pub fn change_summary(before: Option<&str>, after: &str) -> String {
    let bytes = after.len();
    // `toFixed(1)` rounds half up; format! rounds half to even, which differs only on exact halves.
    let size = if bytes < 1024 { format!("{bytes} B") } else { format!("{:.1} KB", (bytes as f64 * 10.0 / 1024.0).round() / 10.0) };
    let start = format!("{size}, sha256 {}", &sha256(after.as_bytes())[..8]);
    match before {
        None => start,
        Some(before) => {
            let (added, removed) = line_delta(before, after);
            format!("{start}, +{added} −{removed} lines")
        }
    }
}

/// Refuses replacing a big file with much less.
pub fn guard_rewrite(path: &str, before: Option<&str>, content: &str) -> Result<(), String> {
    let Some(before) = before else { return Ok(()) };
    let lines = |t: &str| t.split('\n').count();
    let (was, now) = (lines(before), lines(content));
    if was > 300 && (now as f64) < was as f64 * 0.8 {
        return Err(format!("write_file would replace {path} ({was} lines) with {now} lines, removing {}. Change the part you need with edit_file instead (read that part with read_file offset/limit first). If removing them is really intended, delete them with edit_file.", was - now));
    }
    Ok(())
}

fn placeholders(text: &str) -> usize {
    ["private key ", "key ", "password ", "email ", "phone ", "ID ", "card ", "home ", "user ", ""].iter().map(|kind| text.matches(&format!("[{kind}hidden]")).count()).sum()
}

/// Refuses a write that adds the privacy guard's placeholders.
pub fn guard_placeholders(path: &str, before: Option<&str>, after: &str) -> Result<(), String> {
    if placeholders(after) > placeholders(before.unwrap_or_default()) {
        return Err(format!("The new content of {path} holds a placeholder such as [key hidden]: a value the privacy guard hid from you. Do not write placeholders into files; change only the lines you need with edit_file and leave the lines with hidden values as they are."));
    }
    Ok(())
}

/// A line number as read_file shows it: what follows it.
fn after_number(line: &str) -> Option<&str> {
    let l = line.trim_start_matches(js_space);
    let digits = l.bytes().take_while(u8::is_ascii_digit).count();
    l[digits..].strip_prefix("  ").filter(|_| digits > 0)
}

fn lines_of(text: &str) -> Vec<&str> {
    text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

/// An edit whose `old_text` differs from the file only in indentation or copied line numbers, when it fits one place.
pub fn loose_edit(before: &str, old: &str, new: &str, eol: &str) -> Option<String> {
    let (mut olds, mut news) = (lines_of(old), lines_of(new));
    // A last line without `\n` keeps a `\r` it has.
    for (lines, text) in [(&mut olds, old), (&mut news, new)] {
        if text.ends_with('\r') {
            if let Some(last) = lines.last_mut() {
                *last = &text[text.rfind('\n').map_or(0, |i| i + 1)..];
            }
        }
    }
    let numbered = |ls: &[&str]| ls.iter().any(|l| !trim(l).is_empty()) && ls.iter().filter(|l| !trim(l).is_empty()).all(|l| after_number(l).is_some());
    if numbered(&olds) {
        olds = olds.iter().map(|l| after_number(l).unwrap_or(l)).collect();
        if numbered(&news) {
            news = news.iter().map(|l| after_number(l).unwrap_or(l)).collect();
        }
    }
    let skip = olds.iter().take_while(|l| trim(l).is_empty()).count();
    olds.drain(..skip);
    while olds.last().is_some_and(|l| trim(l).is_empty()) {
        olds.pop();
    }
    if olds.is_empty() {
        return None;
    }
    let lines = lines_of(before);
    let hits: Vec<usize> = (0..(lines.len() + 1).saturating_sub(olds.len())).filter(|i| olds.iter().enumerate().all(|(j, o)| trim(o) == trim(lines[i + j]))).take(2).collect();
    let [at] = hits[..] else { return None };
    let indent = |s: &str| s[..s.len() - s.trim_start_matches(js_space).len()].to_string();
    let (file, model) = (indent(lines[at]), indent(olds[0]));
    let moved = news.iter().map(|l| {
        if trim(l).is_empty() {
            l.to_string()
        } else {
            match l.strip_prefix(model.as_str()) {
                Some(rest) => format!("{file}{rest}"),
                None => format!("{file}{}", l.trim_start_matches(js_space)),
            }
        }
    });
    let mut out: Vec<String> = lines[..at].iter().map(|l| l.to_string()).collect();
    out.extend(moved);
    out.extend(lines[at + olds.len()..].iter().map(|l| l.to_string()));
    Some(out.join(eol))
}

/// The file's text, `None` when there is none. A byte that is not UTF-8 reads as U+FFFD, as Node reads it.
fn read_text(path: &PathBuf) -> Result<Option<String>, String> {
    match fs::metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
        Ok(m) if !m.is_file() => Err(format!("{} is not a file.", path.display())),
        Ok(_) => fs::read(path).map(|b| Some(String::from_utf8_lossy(&b).into_owned())).map_err(|e| e.to_string()),
    }
}

/// An edit worked out but not written.
struct Change {
    path: PathBuf,
    before: Option<String>,
    after: String,
    shown: String,
}

fn argument<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> {
    input.get(key).and_then(Value::as_str).ok_or_else(|| format!("Missing \"{key}\"."))
}

fn place(roots: &Roots, path: &str) -> Result<(PathBuf, String), String> {
    let workspace = roots.workspace.as_ref().ok_or("No project folder is open. Ask the user to open one.")?;
    let target = roots.resolve(path)?;
    let shown = display_path(workspace, &target);
    Ok((target, shown))
}

fn whole(roots: &Roots, input: &Value) -> Result<Change, String> {
    let given = argument(input, "path")?;
    let (path, shown) = place(roots, given)?;
    let before = read_text(&path)?;
    let content = argument(input, "content")?;
    guard_rewrite(given, before.as_deref(), content)?;
    guard_placeholders(given, before.as_deref(), content)?;
    Ok(Change { path, before, after: content.to_string(), shown })
}

fn part(roots: &Roots, input: &Value) -> Result<Change, String> {
    let given = argument(input, "path")?;
    let (path, shown) = place(roots, given)?;
    let before = read_text(&path)?.ok_or_else(|| format!("{given} does not exist. Use write_file to create it."))?;
    let (old, new) = (argument(input, "old_text")?, argument(input, "new_text")?);
    if old.is_empty() {
        return Err("old_text is empty.".to_string());
    }
    let eol = if before.contains("\r\n") { "\r\n" } else { "\n" };
    let with_eol = |t: &str| t.replace("\r\n", "\n").replace('\n', eol);
    let needle = if before.contains(old) { old.to_string() } else { with_eol(old) };
    let replacement = if needle == old { new.to_string() } else { with_eol(new) };
    let count = before.matches(needle.as_str()).count();
    let all = input.get("replace_all") == Some(&Value::Bool(true));
    let after = if count == 0 {
        loose_edit(&before, old, new, eol).ok_or("old_text was not found in the file. Read the file again and copy the exact text, including spaces.")?
    } else if count > 1 && !all {
        return Err(format!("old_text appears {count} times. Add more surrounding lines so it is unique, or set replace_all."));
    } else if all {
        before.replace(needle.as_str(), &replacement)
    } else {
        before.replacen(needle.as_str(), &replacement, 1)
    };
    guard_placeholders(given, Some(&before), &after)?;
    Ok(Change { path, before: Some(before), after, shown })
}

fn change(roots: &Roots, name: &str, input: &Value) -> Result<Change, String> {
    match name {
        "write_file" => whole(roots, input),
        "edit_file" => part(roots, input),
        other => Err(format!("{other} is not a write tool.")),
    }
}

/// The diff the approval card shows.
pub fn preview(roots: &Roots, name: &str, input: &Value) -> Result<String, String> {
    let c = change(roots, name, input)?;
    Ok(make_diff(&c.shown, c.before.as_deref(), &c.after))
}

/// Runs `write_file` or `edit_file`.
pub fn run(roots: &Roots, name: &str, input: &Value) -> Result<Written, String> {
    let c = change(roots, name, input)?;
    if let (true, Some(folder)) = (name == "write_file", c.path.parent()) {
        fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    fs::write(&c.path, &c.after).map_err(|e| e.to_string())?;
    let summary = change_summary(c.before.as_deref(), &c.after);
    let said = if name == "edit_file" {
        format!("Edited {}.\nNow {summary}.", c.shown)
    } else {
        let verb = if c.before.is_none() { "Created" } else { "Wrote" };
        format!("{verb} {} ({} lines).\nNow {summary}.", c.shown, c.after.split('\n').count())
    };
    let diff = make_diff(&c.shown, c.before.as_deref(), &c.after);
    let output = ToolOutput::from_value(&Value::Obj(vec![("output".into(), Value::text(said)), ("diff".into(), Value::text(diff))])).ok_or("The answer could not be built.")?;
    Ok(Written { output, path: c.path, before: c.before })
}
