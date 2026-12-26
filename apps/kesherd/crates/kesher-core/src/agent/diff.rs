//! The line diffs of the file tools and undo, as tools.ts `makeDiff` and `undoHunk` make them with the `diff` package
//! (9.0): its Myers search with the same tie-breaking, its hunks with 3 lines of context, and its file-name quoting.

/// What happened to a stretch of lines.
#[derive(Clone, Copy, PartialEq)]
enum Op {
    Same,
    Added,
    Removed,
}

/// A link of a path's components, newest first.
struct Node {
    count: usize,
    op: Op,
    previous: Option<usize>,
}

#[derive(Clone, Copy)]
struct Path {
    old_pos: isize,
    last: Option<usize>,
}

struct Search<'a> {
    old: Vec<&'a str>,
    new: Vec<&'a str>,
    nodes: Vec<Node>,
}

impl Search<'_> {
    fn node(&mut self, count: usize, op: Op, previous: Option<usize>) -> Option<usize> {
        self.nodes.push(Node { count, op, previous });
        Some(self.nodes.len() - 1)
    }

    fn add(&mut self, path: Path, op: Op, step: isize) -> Path {
        let last = match path.last.map(|i| (self.nodes[i].count, self.nodes[i].op, self.nodes[i].previous)) {
            Some((count, same, previous)) if same == op => self.node(count + 1, op, previous),
            _ => self.node(1, op, path.last),
        };
        Path { old_pos: path.old_pos + step, last }
    }

    /// Follows the equal lines; the new position reached.
    fn common(&mut self, path: &mut Path, diagonal: isize) -> isize {
        let (mut old_pos, mut new_pos, mut n) = (path.old_pos, path.old_pos - diagonal, 0);
        while new_pos + 1 < self.new.len() as isize && old_pos + 1 < self.old.len() as isize && self.old[(old_pos + 1) as usize] == self.new[(new_pos + 1) as usize] {
            new_pos += 1;
            old_pos += 1;
            n += 1;
        }
        if n > 0 {
            path.last = self.node(n, Op::Same, path.last);
        }
        path.old_pos = old_pos;
        new_pos
    }

    /// The last link of the shortest edit path (`None` inside: nothing to say, both texts are empty); `None` when
    /// more than [`MAX_DIFF_EDITS`] lines would be added and removed.
    fn run(&mut self) -> Option<Option<usize>> {
        let (old_len, new_len) = (self.old.len() as isize, self.new.len() as isize);
        let max = old_len + new_len;
        let mut best: Vec<Option<Path>> = vec![None; (2 * max + 3) as usize];
        let at = |d: isize| (d + max + 1) as usize;
        let mut first = Path { old_pos: -1, last: None };
        let new_pos = self.common(&mut first, 0);
        if first.old_pos + 1 >= old_len && new_pos + 1 >= new_len {
            return Some(first.last);
        }
        best[at(0)] = Some(first);
        let (mut low, mut high) = (isize::MIN, isize::MAX);
        for edits in 1..=max.min(MAX_DIFF_EDITS) {
            let mut d = low.max(-edits);
            while d <= high.min(edits) {
                let remove = if d > -edits { best[at(d - 1)].take() } else { None };
                let add = if d < edits { best[at(d + 1)] } else { None };
                let can_add = add.is_some_and(|p| (0..new_len).contains(&(p.old_pos - d)));
                let can_remove = remove.is_some_and(|p| p.old_pos + 1 < old_len);
                let mut path = match (remove, add) {
                    (_, Some(a)) if can_add && (!can_remove || remove.is_some_and(|r| r.old_pos < a.old_pos)) => self.add(a, Op::Added, 0),
                    (Some(r), _) if can_remove => self.add(r, Op::Removed, 1),
                    _ => {
                        best[at(d)] = None;
                        d += 2;
                        continue;
                    }
                };
                let new_pos = self.common(&mut path, d);
                if path.old_pos + 1 >= old_len && new_pos + 1 >= new_len {
                    return Some(path.last);
                }
                best[at(d)] = Some(path);
                if path.old_pos + 1 >= old_len {
                    high = high.min(d - 1);
                }
                if new_pos + 1 >= new_len {
                    low = low.max(d + 1);
                }
                d += 2;
            }
        }
        None
    }

    /// Everything between the first and the last line that differ, removed and added (`linePatch`, line-patch.ts),
    /// as runs in order.
    fn middle(&self) -> Vec<(Op, usize)> {
        let (a, b) = (&self.old, &self.new);
        let head = a.iter().zip(b).take_while(|(x, y)| x == y).count();
        let tail = a[head..].iter().rev().zip(b[head..].iter().rev()).take_while(|(x, y)| x == y).count();
        let runs = [(Op::Same, head), (Op::Removed, a.len() - head - tail), (Op::Added, b.len() - head - tail), (Op::Same, tail)];
        runs.into_iter().filter(|run| run.1 > 0).collect()
    }
}

/// One hunk of a patch; each line starts with ` `, `+`, `-` or `\`.
struct Hunk {
    old_start: usize,
    old_lines: usize,
    new_start: usize,
    new_lines: usize,
    lines: Vec<String>,
}

const CONTEXT: usize = 3;
/// The most added plus removed lines the search looks for (`MAX_DIFF_EDITS`, line-patch.ts: change both together).
const MAX_DIFF_EDITS: isize = 2000;

fn hunks(before: &str, after: &str) -> Vec<Hunk> {
    let mut search = Search { old: before.split_inclusive('\n').collect(), new: after.split_inclusive('\n').collect(), nodes: Vec::new() };
    let parts = match search.run() {
        Some(mut last) => {
            let mut parts = Vec::new();
            while let Some(i) = last {
                parts.push((search.nodes[i].op, search.nodes[i].count));
                last = search.nodes[i].previous;
            }
            parts.reverse();
            parts
        }
        None => search.middle(),
    };
    let (mut old_at, mut new_at) = (0, 0);
    let mut changes: Vec<(Op, &[&str])> = parts
        .iter()
        .map(|&(op, count)| {
            let lines = if op == Op::Removed { &search.old[old_at..old_at + count] } else { &search.new[new_at..new_at + count] };
            old_at += if op == Op::Added { 0 } else { count };
            new_at += if op == Op::Removed { 0 } else { count };
            (op, lines)
        })
        .collect();
    changes.push((Op::Same, &[]));

    let mut out = Vec::new();
    let (mut old_start, mut new_start, mut range) = (0usize, 0usize, Vec::<String>::new());
    let (mut old_line, mut new_line) = (1, 1);
    let context = |lines: &[&str]| lines.iter().map(|l| format!(" {l}")).collect::<Vec<_>>();
    for (i, &(op, lines)) in changes.iter().enumerate() {
        if op != Op::Same {
            if old_start == 0 {
                (old_start, new_start) = (old_line, new_line);
                if i > 0 {
                    let previous = changes[i - 1].1;
                    range = context(&previous[previous.len().saturating_sub(CONTEXT)..]);
                    old_start -= range.len();
                    new_start -= range.len();
                }
            }
            let sign = if op == Op::Added { '+' } else { '-' };
            range.extend(lines.iter().map(|l| format!("{sign}{l}")));
            if op == Op::Added {
                new_line += lines.len();
            } else {
                old_line += lines.len();
            }
        } else {
            if old_start != 0 {
                if lines.len() <= CONTEXT * 2 && i + 2 < changes.len() {
                    range.extend(context(lines));
                } else {
                    let size = lines.len().min(CONTEXT);
                    range.extend(context(&lines[..size]));
                    out.push(Hunk { old_start, old_lines: old_line - old_start + size, new_start, new_lines: new_line - new_start + size, lines: std::mem::take(&mut range) });
                    (old_start, new_start) = (0, 0);
                }
            }
            old_line += lines.len();
            new_line += lines.len();
        }
    }
    for hunk in &mut out {
        let mut lines = Vec::with_capacity(hunk.lines.len());
        for mut line in std::mem::take(&mut hunk.lines) {
            let ends = line.ends_with('\n');
            if ends {
                line.pop();
            }
            lines.push(line);
            if !ends {
                lines.push("\\ No newline at end of file".to_string());
            }
        }
        hunk.lines = lines;
    }
    out
}

/// A file name as the patch header writes it: quoted, with octal escapes, when it has other than printable ASCII.
fn quoted(name: &str) -> String {
    if name.bytes().all(|b| (0x20..=0x7e).contains(&b) && b != b'"' && b != b'\\') {
        return name.to_string();
    }
    let mut out = String::from("\"");
    for b in name.bytes() {
        match b {
            0x07 => out.push_str("\\a"),
            0x08 => out.push_str("\\b"),
            b'\t' => out.push_str("\\t"),
            b'\n' => out.push_str("\\n"),
            0x0b => out.push_str("\\v"),
            0x0c => out.push_str("\\f"),
            b'\r' => out.push_str("\\r"),
            b'"' => out.push_str("\\\""),
            b'\\' => out.push_str("\\\\"),
            0x20..=0x7e => out.push(char::from(b)),
            _ => out.push_str(&format!("\\{b:03o}")),
        }
    }
    out.push('"');
    out
}

/// A unified diff between two versions of a file (`before` `None`: a new file).
pub fn make_diff(path: &str, before: Option<&str>, after: &str) -> String {
    let old_name = before.map_or_else(|| "/dev/null".to_string(), |_| format!("a/{path}"));
    let mut out = format!("--- {}\n+++ {}\n", quoted(&old_name), quoted(&format!("b/{path}")));
    for h in hunks(before.unwrap_or_default(), after) {
        let old_start = if h.old_lines == 0 { h.old_start - 1 } else { h.old_start };
        let new_start = if h.new_lines == 0 { h.new_start - 1 } else { h.new_start };
        out.push_str(&format!("@@ -{old_start},{} +{new_start},{} @@\n", h.old_lines, h.new_lines));
        for line in h.lines {
            out.push_str(&line);
            out.push('\n');
        }
    }
    out
}

/// `now` with hunk `index` of the diff from `before` to `now` put back; `None` when there is no such hunk.
pub fn undo_hunk(before: &str, now: &str, index: usize) -> Option<String> {
    let all = hunks(before, now);
    let hunk = all.get(index)?;
    let mut lines: Vec<&str> = now.split('\n').collect();
    // Which side lacked the last line break ("\ No newline at end of file" after its line).
    let (mut now_lacks, mut before_lacks) = (false, false);
    let mut previous = ' ';
    for line in &hunk.lines {
        if line.starts_with('\\') {
            now_lacks |= previous == '+';
            before_lacks |= previous == '-';
        }
        previous = line.chars().next().unwrap_or(' ');
    }
    let ends_empty = lines.last() == Some(&"");
    match (now_lacks, before_lacks) {
        // Put back: the old side lacks the break the new one has, or the other way round.
        (false, true) => {
            if !ends_empty {
                return None;
            }
            lines.pop();
        }
        (true, false) => {
            if ends_empty {
                return None;
            }
            lines.push("");
        }
        (true, true) if ends_empty => return None,
        _ => {}
    }
    let start = hunk.new_start.saturating_sub(1).min(lines.len());
    let mut out: Vec<&str> = lines[..start].to_vec();
    let mut at = start;
    // Reversed: the diff's added lines are taken away and its removed lines come back.
    for line in hunk.lines.iter().filter(|l| !l.starts_with('\\')) {
        let (sign, content) = line.split_at(line.len().min(1));
        match sign {
            "-" => out.push(content),
            _ => {
                if lines.get(at) != Some(&content) {
                    return None;
                }
                if sign != "+" {
                    out.push(content);
                }
                at += 1;
            }
        }
    }
    out.extend_from_slice(&lines[at.min(lines.len())..]);
    Some(out.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_files_have_no_hunks() {
        let diff = make_diff("f.txt", Some("a\nb\n"), "a\nb\n");
        assert_eq!(diff, "--- a/f.txt\n+++ b/f.txt\n");
    }

    #[test]
    fn new_file_diff_uses_dev_null() {
        let diff = make_diff("new.txt", None, "hello\n");
        assert!(diff.starts_with("--- /dev/null\n+++ b/new.txt\n"));
        assert!(diff.contains("@@ -0,0 +1,1 @@\n+hello\n"));
    }

    #[test]
    fn changed_line_shows_removal_and_addition() {
        let diff = make_diff("f.txt", Some("one\ntwo\nthree\n"), "one\nTWO\nthree\n");
        assert!(diff.contains("-two\n"));
        assert!(diff.contains("+TWO\n"));
        assert!(diff.contains("@@ -1,3 +1,3 @@"));
    }

    #[test]
    fn undo_hunk_restores_the_before_text() {
        let before = "one\ntwo\nthree\n";
        let now = "one\nTWO\nthree\n";
        assert_eq!(undo_hunk(before, now, 0).as_deref(), Some(before));
    }

    #[test]
    fn undo_hunk_out_of_range_is_none() {
        assert_eq!(undo_hunk("a\n", "b\n", 5), None);
    }

    #[test]
    fn quoted_escapes_non_ascii_names() {
        assert_eq!(quoted("plain.txt"), "plain.txt");
        assert_eq!(quoted("a\"b"), "\"a\\\"b\"");
        assert!(quoted("héllo").starts_with('"'));
    }
}
