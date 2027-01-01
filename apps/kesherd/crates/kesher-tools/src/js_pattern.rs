//! The `search` tool's JavaScript regular expression (flag `i`, one line at a time) as Rust's engine reads it:
//! `rustPattern` of packages/core/src/kesherd-search.ts (change both together), and the expressions JavaScript refuses.

/// The same expression in Rust's syntax, or `None` when the two could find different lines (look-around, back
/// references, …). Whether it matches an empty line is the caller's to check.
#[must_use]
pub fn rust_pattern(source: &str) -> Option<String> {
    let chars: Vec<char> = source.chars().collect();
    if chars.iter().any(|c| c.len_utf16() > 1) {
        return None;
    }
    let mut out = String::new();
    let mut in_class = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        if c == '\\' {
            i += 1;
            let n = *chars.get(i)?;
            // JavaScript's \d and \w are ASCII only; Rust's are not.
            let set = match n.to_ascii_lowercase() {
                'd' => Some("0-9"),
                'w' => Some("0-9A-Za-z_"),
                _ => None,
            };
            match set {
                Some(set) if n.is_ascii_lowercase() && in_class => out.push_str(set),
                Some(set) if n.is_ascii_lowercase() => out.push_str(&format!("[{set}]")),
                Some(set) if !in_class => out.push_str(&format!("[^{set}]")),
                _ if n == 'b' && !in_class => out.push_str("(?-u:\\b)"),
                _ if matches!(n, 's' | 'S' | 't') || (n.is_ascii_punctuation() && !matches!(n, '<' | '>')) => {
                    out.push('\\');
                    out.push(n);
                }
                _ => return None,
            }
        } else if in_class {
            // Nested classes and set operators mean something only in Rust.
            if c == '[' || (matches!(c, '&' | '-' | '~') && next == Some(c)) {
                return None;
            }
            in_class = c != ']';
            out.push(c);
        } else if c == '[' {
            let negated = next == Some('^');
            if chars.get(i + 1 + usize::from(negated)) == Some(&']') {
                return None;
            }
            in_class = true;
            out.push_str(if negated { "[^" } else { "[" });
            i += usize::from(negated);
        } else if (c == '(' && next == Some('?') && chars.get(i + 2) != Some(&':')) || (c == '{' && count(&chars[i..]).is_none()) {
            // Look-around and named groups; a `{` that is the character itself.
            return None;
        } else if c == '.' {
            // JavaScript's "." stops at these too.
            out.push_str("[^\\r\\n\\x{2028}\\x{2029}]");
        } else {
            out.push(c);
        }
        i += 1;
    }
    Some(out)
}

/// A `{n}`, `{n,}` or `{n,m}` at the start: its length in characters, and whether its numbers are in order.
fn count(chars: &[char]) -> Option<(usize, bool)> {
    let end = chars.iter().position(|c| *c == '}')?;
    let body: String = chars.get(1..end)?.iter().collect();
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (low, high) = body.split_once(',').unwrap_or((&body, ""));
    if !digits(low) || !(high.is_empty() || digits(high)) {
        return None;
    }
    let number = |s: &str| s.parse::<u64>().unwrap_or(u64::MAX);
    Some((end + 1, high.is_empty() || number(low) <= number(high)))
}

/// Whether `new RegExp` surely refuses this: an unmatched bracket or parenthesis, a lone `\` at the end, or a repeat
/// of nothing. False for what it may accept.
#[must_use]
pub fn js_refuses(source: &str) -> bool {
    let chars: Vec<char> = source.chars().collect();
    let (mut depth, mut in_class, mut can_repeat, mut repeated) = (0usize, false, false, false);
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        i += 1;
        if c == '\\' {
            let Some(n) = chars.get(i) else { return true };
            i += 1;
            (can_repeat, repeated) = (!matches!(n, 'b' | 'B'), false);
            continue;
        }
        if in_class {
            in_class = c != ']';
            can_repeat = !in_class;
            continue;
        }
        let counted = (c == '{').then(|| count(&chars[i - 1..])).flatten();
        match c {
            '[' => (in_class, repeated) = (true, false),
            '(' => {
                depth += 1;
                if chars.get(i) == Some(&'?') {
                    i += 2;
                }
                (can_repeat, repeated) = (false, false);
            }
            ')' => {
                let Some(less) = depth.checked_sub(1) else { return true };
                depth = less;
                (can_repeat, repeated) = (true, false);
            }
            '|' | '^' | '$' => (can_repeat, repeated) = (false, false),
            // The `?` that makes a repeat lazy.
            '?' if repeated => repeated = false,
            '*' | '+' | '?' => {
                if !can_repeat {
                    return true;
                }
                (can_repeat, repeated) = (false, true);
            }
            '{' if counted.is_some() => {
                let (length, ordered) = counted.unwrap_or_default();
                if !can_repeat || !ordered {
                    return true;
                }
                i += length - 1;
                (can_repeat, repeated) = (false, true);
            }
            _ => (can_repeat, repeated) = (true, false),
        }
    }
    in_class || depth > 0
}
