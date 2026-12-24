//! `POST /api/journal/search` (K52): the chats half of `GET /api/journal/search` (packages/core/src/routes/journal.ts),
//! which reads every chat until 30 hold all the words; read-only. The app sends the lower-case words and its chats' ids
//! in its list's order, keeps the journal half, and puts its own titles and times on the hits. Change both sides
//! together. Declined: a chat that cannot be read, and a snippet with half an emoji cut into it.

use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use crate::api::{Host, Json, Request, Response};
use crate::store::chats::read_loosely;
use crate::store_files::is_id;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/journal/search", handle: |req, host| search(req, host).unwrap_or_else(Response::declined) }];

const MAX_HITS: usize = 30;
const MAX_CHATS: usize = 20_000;
const THREADS: usize = 4;
const MAX_TIME: Duration = Duration::from_secs(10);

/// JavaScript's `\s`.
fn space(c: u16) -> bool {
    matches!(c, 9..=13 | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

/// The hit's snippet: `Ok(None)` when not every word is there.
fn snippet(body: &str, words: &[&str]) -> Result<Option<String>, ()> {
    let low = body.to_lowercase();
    if !words.iter().all(|w| low.contains(w)) {
        return Ok(None);
    }
    cut(body, &low, words).map(Some)
}

/// 200 units of the text from 60 before where the first word is in its lower-case form, white space runs as one space.
pub(super) fn cut(body: &str, low: &str, words: &[&str]) -> Result<String, ()> {
    // Where the first word is, in UTF-16 units of the lower-case text; the same place is cut from the text as it is.
    let at = words.first().and_then(|w| low.find(w)).map_or(0, |byte| low[..byte].encode_utf16().count());
    let from = at.saturating_sub(60);
    let mut units = Vec::new();
    let mut in_space = false;
    for unit in body.encode_utf16().skip(from).take(200) {
        if space(unit) {
            if !in_space {
                units.push(u16::from(b' '));
            }
            in_space = true;
        } else {
            units.push(unit);
            in_space = false;
        }
    }
    let text = String::from_utf16(&units).map_err(|_| ())?;
    if text.contains('\u{fffd}') {
        return Err(());
    }
    Ok(format!("{}{text}", if from > 0 { "…" } else { "" }))
}

/// One chat's hit; `None` to decline.
fn hit(data: &Path, id: &str, words: &[&str]) -> Option<Option<String>> {
    let chat = read_loosely(data, id)?;
    let mut body = chat.get("title")?.as_str()?.to_string();
    body.push('\n');
    let messages = match chat.get("messages") {
        None | Some(Json::Null) => &[][..],
        Some(Json::Arr(messages)) => messages.as_slice(),
        Some(_) => return None,
    };
    for (i, m) in messages.iter().enumerate() {
        if i > 0 {
            body.push('\n');
        }
        body.push_str(m.get("content").and_then(Json::as_str).unwrap_or(""));
    }
    snippet(&body, words).ok()
}

fn search(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let library = host.data_dir()?.join("library");
    let data = library.as_path();
    let body = req.json()?;
    let strings = |key: &str| match body.get(key)? {
        Json::Arr(items) => items.iter().map(Json::as_str).collect::<Option<Vec<&str>>>(),
        _ => None,
    };
    let words = strings("words")?;
    let ids = strings("ids")?;
    if words.is_empty() || ids.len() > MAX_CHATS || !ids.iter().all(|id| is_id(id, 100)) {
        return None;
    }
    let deadline = Instant::now() + MAX_TIME;
    let mut hits = Vec::new();
    for few in ids.chunks(THREADS) {
        if hits.len() >= MAX_HITS {
            break;
        }
        if Instant::now() > deadline {
            return None;
        }
        let words = words.as_slice();
        let read: Vec<Option<Option<String>>> = thread::scope(|scope| {
            let handles: Vec<_> = few.iter().map(|id| scope.spawn(move || hit(data, id, words))).collect();
            handles.into_iter().map(|h| h.join().ok().flatten()).collect()
        });
        for (id, found) in few.iter().zip(read) {
            if hits.len() >= MAX_HITS {
                break;
            }
            if let Some(snippet) = found? {
                hits.push(Json::Obj(vec![("id".into(), Json::text(*id)), ("snippet".into(), Json::text(snippet))]));
            }
        }
    }
    Some(Response::ok(&Json::Obj(vec![("conversations".into(), Json::Arr(hits))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_snippet_is_cut_around_the_first_word() {
        assert_eq!(snippet("T\nאחד  two\tthree", &["two"]), Ok(Some("T אחד two three".to_string())));
        assert_eq!(snippet(&format!("{} Word", "x".repeat(100)), &["word"]).map(|s| s.map(|s| s.starts_with('…'))), Ok(Some(true)));
        assert_eq!(snippet("abc", &["abc", "d"]), Ok(None));
    }
}
