//! `GET /api/conversations/:id/commands/:cid/output` (K46): the end of a background command's output, as `tail` and
//! `tailLines` of packages/core/src/background-commands.ts give it from `background/<cid>.log`; read-only. Change both
//! sides together. The app has found the chat's command in its own list before it asks; the list, stopping a command
//! and moving one to the background stay in the app (they act on running processes).

use std::io::{ErrorKind, Read};

use crate::api::{Host, Json, Request, Response};
use crate::store_files::is_id;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route {
    method: "GET",
    pattern: "/api/conversations/:id/commands/:cid/output",
    handle: |req, host| output(req, host).unwrap_or_else(Response::declined),
}];

/// The app keeps a log at about 5 MB (`OUTPUT_CAP`); a much larger one is left to it.
const MAX_LOG: u64 = 16 * 1024 * 1024;
/// `WAKE_TAIL_LINES` and `MAX_TAIL_LINES`.
const DEFAULT_LINES: usize = 30;
const MAX_LINES: usize = 200;
/// The most of one line, in UTF-16 units.
const MAX_LINE: usize = 500;

fn output(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let id = req.param("cid").filter(|id| is_id(id, 64))?;
    let count = match req.query("tail").ok()? {
        None => DEFAULT_LINES,
        // Other spellings of a number are read by `Number` in the app.
        Some(t) if !t.is_empty() && t.len() <= 9 && t.bytes().all(|b| b.is_ascii_digit()) => match t.parse().ok()? {
            0 => DEFAULT_LINES,
            n => MAX_LINES.min(n),
        },
        Some(_) => return None,
    };
    let text = match std::fs::File::open(host.data_dir()?.join("background").join(format!("{id}.log"))) {
        Ok(file) => {
            let mut bytes = Vec::new();
            file.take(MAX_LOG + 1).read_to_end(&mut bytes).ok()?;
            if bytes.len() as u64 > MAX_LOG {
                return None;
            }
            String::from_utf8_lossy(&bytes).into_owned()
        }
        Err(e) if e.kind() == ErrorKind::NotFound => String::new(),
        Err(_) => return None,
    };
    Some(Response::ok(&Json::Obj(vec![("output".into(), Json::text(tail(&text, count)?))])))
}

/// The last `count` lines, long ones cut. `None` when a cut would split a surrogate pair.
fn tail(text: &str, count: usize) -> Option<String> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<&str> = text.split('\n').collect();
    if lines.last() == Some(&"") {
        lines.pop();
    }
    let kept: Option<Vec<String>> = lines[lines.len().saturating_sub(count)..].iter().map(|l| short(l)).collect();
    Some(kept?.join("\n"))
}

fn short(line: &str) -> Option<String> {
    let mut units = 0;
    for (at, c) in line.char_indices() {
        if units == MAX_LINE {
            return Some(format!("{}…", &line[..at]));
        }
        units += c.len_utf16();
        if units > MAX_LINE {
            return None;
        }
    }
    Some(line.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_lines_with_long_ones_cut() {
        assert_eq!(tail("a\r\nb\rc\n", 2).unwrap(), "b\nc");
        assert_eq!(tail("", 30).unwrap(), "");
        let long = "x".repeat(MAX_LINE + 1);
        assert_eq!(tail(&long, 1).unwrap(), format!("{}…", "x".repeat(MAX_LINE)));
        assert!(tail(&format!("{}😀", "x".repeat(MAX_LINE - 1)), 1).is_none());
    }
}
