//! Guards for removing work folders, as packages/core/src/worktree-safety.ts: change them together. Text only, no disk
//! is read. Library only, nothing calls it yet.

/// `/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i`.
fn reserved(name: &str) -> bool {
    let (stem, rest) = name.split_once('.').map_or((name, ""), |(a, b)| (a, b));
    let s = stem.to_ascii_lowercase();
    let numbered = s.len() == 4 && (s.starts_with("com") || s.starts_with("lpt")) && matches!(s.as_bytes()[3], b'1'..=b'9');
    (["con", "prn", "aux", "nul"].contains(&s.as_str()) || numbered) && !rest.contains(['\n', '\r', '\u{2028}', '\u{2029}'])
}

/// Whether a single folder name is unusable on Windows.
pub fn is_windows_unsafe_name(name: &str) -> bool {
    name.is_empty()
        || reserved(name)
        || name.ends_with(['.', ' '])
        || name.contains(['<', '>', ':', '"', '|', '?', '*', '\\', '/'])
        || name.chars().any(|c| u32::from(c) < 32)
}

/// The parts of a path with `.` and `..` resolved; `above` keeps a `..` that leaves the start (relative paths only).
fn resolve<'a>(parts: impl Iterator<Item = &'a str>, above: bool) -> Vec<&'a str> {
    let mut out: Vec<&str> = Vec::new();
    for part in parts {
        match part {
            "" | "." => {}
            ".." if out.last().is_some_and(|l| *l != "..") => {
                out.pop();
            }
            ".." if above => out.push(".."),
            ".." => {}
            _ => out.push(part),
        }
    }
    out
}

/// Node's `win32.normalize` for a path that starts with a drive and a separator, or with `\\`; separators come out as `/`.
fn normalize_windows(p: &str) -> String {
    let sep = |c: char| c == '\\' || c == '/';
    let (root, rest) = if p.starts_with("\\\\") {
        let after = &p[2..];
        let server = after.find(sep).filter(|i| *i > 0);
        let share = server.and_then(|i| {
            let tail = after[i..].trim_start_matches(sep);
            let end = tail.find(sep).unwrap_or(tail.len());
            (end > 0).then(|| (format!("//{}/{}/", &after[..i], &tail[..end]), &tail[end..]))
        });
        // Without both a server and a share it is only a path from the root.
        share.unwrap_or_else(|| ("/".to_string(), p))
    } else {
        (format!("{}/", &p[..2]), &p[2..])
    };
    format!("{root}{}", resolve(rest.split(sep), false).join("/"))
}

/// Node's `posix.normalize`, without the trailing slash.
fn normalize_posix(p: &str) -> String {
    let absolute = p.starts_with('/');
    let joined = resolve(p.split('/'), !absolute).join("/");
    match (absolute, joined.is_empty()) {
        (true, _) => format!("/{joined}"),
        (false, true) => ".".to_string(),
        (false, false) => joined,
    }
}

fn without_long_prefix(p: &str) -> String {
    let unc = p.get(..8).is_some_and(|h| h.eq_ignore_ascii_case(r"\\?\UNC\"));
    let p = if unc { format!(r"\\{}", &p[8..]) } else { p.to_string() };
    p.strip_prefix(r"\\?\").map(String::from).unwrap_or(p)
}

/// A path in one comparable form: `/` separators, `.` and `..` resolved, no trailing slash, no `\\?\` prefix, and lower
/// case when the file system ignores case.
pub fn comparable_path(p: &str, ignore_case: bool) -> String {
    let p = without_long_prefix(p);
    let b = p.as_bytes();
    let drive = b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/');
    let n = if drive || p.starts_with(r"\\") { normalize_windows(&p) } else { normalize_posix(&p) };
    let n = n.trim_end_matches('/');
    if ignore_case { n.to_lowercase() } else { n.to_string() }
}

/// Whether `path` is strictly inside one of `roots`: never the root itself, a sibling, a parent or a drive root.
pub fn is_inside_any_root(path: &str, roots: &[String], ignore_case: bool) -> bool {
    let p = comparable_path(path, ignore_case);
    roots.iter().any(|r| {
        let root = comparable_path(r, ignore_case);
        !root.is_empty() && p.len() > root.len() && p.strip_prefix(root.as_str()).is_some_and(|t| t.starts_with('/'))
    })
}

/// Names that differ only by case, in groups.
pub fn case_collisions(names: &[String]) -> Vec<Vec<String>> {
    let mut by: Vec<(String, Vec<String>)> = Vec::new();
    for n in names {
        let key = n.to_lowercase();
        match by.iter_mut().find(|(k, _)| *k == key) {
            Some((_, group)) if !group.contains(n) => group.push(n.clone()),
            Some(_) => {}
            None => by.push((key, vec![n.clone()])),
        }
    }
    by.into_iter().map(|(_, g)| g).filter(|g| g.len() > 1).collect()
}
