//! `/v1/chat-search`: the ranking of the search across every conversation (`ConversationSearch` in
//! packages/core/src/conversation-search.ts with `rank` and `words` of knowledge.ts, the fallback): BM25 over each
//! chat's title, tags and the parts of what the user wrote and was answered. The TypeScript cuts every passage into
//! words again at each search, on the app's event loop; here the files are read and ranked on other threads.
//! Read-only: it never follows a link. The same rules on both sides: change them together.

use crate::v8_math;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};

use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks::Bytes, SearcherBuilder};

use crate::gzip::gunzip;
use crate::protocol::{error_body, json_string, Request};
use crate::json::{Bad, Json};

/// A passage's length and step, in UTF-16 units.
const PART: usize = 1400;
const STEP: usize = 1200;
/// How many passages are ranked before they are thinned to one per chat.
const TOP: usize = 400;
const MAX_LIMIT: usize = 50;
/// The biggest chat file read, and what it may unpack to.
const MAX_FILE: usize = 256 * 1024 * 1024;
/// How many files are read at once.
const THREADS: usize = 4;
/// How long one search may take; the caller then searches by itself.
const MAX_TIME: Duration = Duration::from_secs(10);

/// What to search, checked.
#[derive(Debug, PartialEq)]
pub struct ChatSearchRequest {
    /// The library folder (the one with `conversations` in it), a full path.
    pub dir: PathBuf,
    /// The words, as typed (trimmed by the caller).
    pub query: String,
    /// Chats left out (the incognito ones).
    pub skip: HashSet<String>,
    /// The most chats, 1 to 50.
    pub limit: usize,
}

impl ChatSearchRequest {
    /// Reads `dir`, `q`, `skip` (ids with commas) and `limit`; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let dir = req.query_value("dir").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("dir must be a full path")?;
        let query = req.query_value("q").filter(|q| !q.is_empty()).ok_or("q is missing")?;
        let limit = req.query_value("limit").and_then(|l| l.parse().ok()).filter(|l| (1..=MAX_LIMIT).contains(l)).ok_or("limit must be 1 to 50")?;
        let skip = req.query_value("skip").unwrap_or_default().split(',').filter(|s| !s.is_empty()).map(str::to_string).collect();
        Ok(ChatSearchRequest { dir, query, skip, limit })
    }
}

/// The status and body that answer a chat search.
pub fn chat_search_reply(request: &ChatSearchRequest) -> (u16, String) {
    match search_chats(request, Instant::now() + MAX_TIME) {
        Ok(found) => (200, found.to_json()),
        Err(ChatSearchError::Unreadable) => (404, error_body("the folder cannot be read")),
        Err(ChatSearchError::Unsure) => (503, error_body("a chat cannot be read the way the app would")),
    }
}

/// Why a search gave no answer.
#[derive(Debug, PartialEq)]
pub enum ChatSearchError {
    /// There is no such folder.
    Unreadable,
    /// Too slow, a link, or a file this reader does not take; the app searches by itself.
    Unsure,
}

/// One chat's best passage.
#[derive(Debug, PartialEq)]
pub struct ChatHit {
    /// The chat.
    pub id: String,
    /// The event the passage came from (0: the title or the tags).
    pub seq: f64,
    /// Whether the user wrote it (else the assistant).
    pub user: bool,
    /// Its BM25 score.
    pub score: f64,
    /// The passage.
    pub text: String,
    /// The guest who wrote it, else empty.
    pub guest: String,
}

/// The answer: how many chats were ranked, and the hits, best first.
#[derive(Debug, PartialEq)]
pub struct Found {
    /// The chats that were searched.
    pub chats: usize,
    /// At most `limit` of them, and any that score the same as the last.
    pub hits: Vec<ChatHit>,
}

impl Found {
    fn to_json(&self) -> String {
        let hits: Vec<String> = self
            .hits
            .iter()
            .map(|h| format!("{{\"id\":{},\"seq\":{},\"role\":\"{}\",\"score\":{},\"text\":{},\"guest\":{}}}", json_string(&h.id), h.seq, if h.user { "user" } else { "assistant" }, h.score, json_string(&h.text), json_string(&h.guest)))
            .collect();
        format!("{{\"chats\":{},\"hits\":[{}]}}", self.chats, hits.join(","))
    }
}

/// Which characters are `\p{L}` or `\p{N}` (std only knows the wider "alphabetic"): asked once of the regular
/// expression library the code search uses, over every character.
fn letters() -> &'static [u64] {
    static SET: OnceLock<Vec<u64>> = OnceLock::new();
    SET.get_or_init(|| {
        let mut set = vec![0u64; 0x11_0000 / 64];
        let mut all = String::with_capacity(5 << 20);
        for c in (0..0x11_0000).filter_map(char::from_u32).filter(|&c| c != '\n') {
            all.push(c);
            all.push('\n');
        }
        let matcher = RegexMatcherBuilder::new().line_terminator(Some(b'\n')).build(r"[\p{L}\p{N}]").expect("a fixed pattern");
        let sink = Bytes(|_, line| {
            if let Some(c) = std::str::from_utf8(line).ok().and_then(|l| l.chars().next()) {
                set[c as usize / 64] |= 1 << (c as usize % 64);
            }
            Ok(true)
        });
        SearcherBuilder::new().bom_sniffing(false).build().search_slice(&matcher, all.as_bytes(), sink).expect("a search in memory");
        set
    })
}

pub(crate) fn is_letter(c: char) -> bool {
    if c.is_ascii() {
        c.is_ascii_alphanumeric()
    } else {
        letters()[c as usize / 64] & (1 << (c as usize % 64)) != 0
    }
}

/// `words` of knowledge.ts: each word of the lower-cased text, and a Hebrew word also without its prefixes.
pub(crate) fn each_word(lower: &str, word: &mut dyn FnMut(&str)) {
    let mut chars = lower.char_indices().peekable();
    while let Some((start, first)) = chars.next() {
        if !is_letter(first) {
            continue;
        }
        let mut end = start + first.len_utf8();
        let mut units = first.len_utf16();
        while let Some((i, c)) = chars.next_if(|&(_, c)| is_letter(c) || matches!(c, '\'' | '_' | '-')) {
            end = i + c.len_utf8();
            units += c.len_utf16();
        }
        if !(2..=40).contains(&units) {
            continue;
        }
        let mut rest = &lower[start..end];
        word(rest);
        for _ in 0..2 {
            let prefixed = rest.starts_with(['ו', 'ה', 'ב', 'ל', 'מ', 'ש', 'כ']);
            if !(prefixed && units > 3 && rest.chars().all(|c| ('\u{590}'..='\u{5ff}').contains(&c))) {
                break;
            }
            rest = &rest[2..];
            units -= 1;
            word(rest);
        }
    }
}

/// The query as it is matched.
pub(crate) struct Query {
    /// Its words, each once, in order.
    pub(crate) words: Vec<String>,
    /// The whole of it in lower case, when it has more than one word.
    pub(crate) phrase: Option<String>,
}

impl Query {
    pub(crate) fn new(query: &str) -> Query {
        let mut words: Vec<String> = Vec::new();
        each_word(&query.to_lowercase(), &mut |w| {
            if !words.iter().any(|have| have == w) {
                words.push(w.to_string());
            }
        });
        let phrase = (words.len() > 1).then(|| query.to_lowercase());
        Query { words, phrase }
    }
}

/// A passage that has one of the words.
struct Match {
    /// Its words.
    length: usize,
    /// How often each word of the query is in it.
    tf: Vec<u32>,
    phrase: bool,
    seq: f64,
    user: bool,
    text: String,
    guest: String,
}

/// One chat, measured.
#[derive(Default)]
struct Chat {
    id: String,
    updated: String,
    passages: usize,
    words: usize,
    matches: Vec<Match>,
}

impl Chat {
    fn add(&mut self, query: &Query, text: &str, seq: f64, user: bool, guest: &str) {
        let lower = text.to_lowercase();
        let mut tf = vec![0u32; query.words.len()];
        let mut length = 0;
        each_word(&lower, &mut |w| {
            length += 1;
            if let Some(i) = query.words.iter().position(|q| q == w) {
                tf[i] += 1;
            }
        });
        if tf.iter().any(|&n| n > 0) {
            let phrase = query.phrase.as_ref().is_some_and(|p| lower.contains(p.as_str()));
            self.matches.push(Match { length, tf, phrase, seq, user, text: text.to_string(), guest: guest.to_string() });
        }
        self.passages += 1;
        self.words += length;
    }
}

/// `guestLabelOf` of shared-chat.ts: `[Guest: <1 to 40 units>]` and a new line before a guest's words.
fn guest_label(text: &str) -> Option<(&str, &str)> {
    let rest = text.strip_prefix("[Guest: ")?;
    let close = rest.find([']', '\n'])?;
    let (name, after) = rest.split_at(close);
    let words = after.strip_prefix("]\n")?;
    (1..=40).contains(&name.encode_utf16().count()).then_some((name, words))
}

/// JavaScript's `trim` leaves nothing.
fn blank(text: &str) -> bool {
    text.chars().all(|c| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// The text cut as the app cuts it: `PART` units from every `STEP`th. A character a cut would halve is left out.
/// No table of the offsets is built: a chat can hold hundreds of megabytes of text, and a release build aborts when
/// memory runs out.
fn parts(text: &str) -> impl Iterator<Item = &str> {
    // The next passage's start in UTF-16 units, and the units and bytes before the first character at or past it.
    let (mut from, mut units, mut start) = (0, 0, 0);
    std::iter::from_fn(move || {
        let mut chars = text[start..].chars();
        while units < from {
            let c = chars.next()?;
            units += c.len_utf16();
            start += c.len_utf8();
        }
        if units == from && start == text.len() {
            return None;
        }
        let (mut upto, mut end) = (units, start);
        for c in text[start..].chars() {
            upto += c.len_utf16();
            if upto > from + PART {
                break;
            }
            end += c.len_utf8();
        }
        from += STEP;
        Some(&text[start..end])
    })
}

/// One event of a chat: what the user or the assistant said.
#[derive(Default)]
struct Event {
    kind: String,
    seq: f64,
    text: String,
}

/// A saved chat, as far as the search reads it; `None` for one with no id.
fn read_chat(bytes: &[u8], query: &Query) -> Result<Option<Chat>, Bad> {
    let mut chat = Chat::default();
    let mut title = String::new();
    let mut tags: Vec<String> = Vec::new();
    let mut events: Vec<Event> = Vec::new();
    let mut json = Json { b: bytes, at: 0, depth: 0 };
    json.object(&mut |json, key| {
        match key {
            "id" => chat.id = json.text()?.unwrap_or_default().into_owned(),
            "updatedAt" => chat.updated = json.text()?.unwrap_or_default().into_owned(),
            "title" => title = json.text()?.unwrap_or_default().into_owned(),
            "tags" if json.peek() == Some(b'[') => {
                tags.clear();
                json.array(&mut |json| {
                    tags.push(json.text()?.ok_or(Bad::Syntax)?.into_owned());
                    Ok(())
                })?;
            }
            "events" if json.peek() == Some(b'[') => {
                events.clear();
                json.array(&mut |json| {
                    if json.peek() != Some(b'{') {
                        return json.skip();
                    }
                    let mut event = Event::default();
                    json.object(&mut |json, key| {
                        match key {
                            "type" => event.kind = json.text()?.unwrap_or_default().into_owned(),
                            "seq" => event.seq = json.number()?,
                            "text" => event.text = json.text()?.unwrap_or_default().into_owned(),
                            _ => json.skip()?,
                        }
                        Ok(())
                    })?;
                    if matches!(event.kind.as_str(), "user" | "assistant") {
                        events.push(event);
                    }
                    Ok(())
                })?;
            }
            _ => json.skip()?,
        }
        Ok(())
    })?;
    if json.peek().is_some() {
        return Err(Bad::Syntax);
    }
    if chat.id.is_empty() {
        return Ok(None);
    }
    chat.add(query, &title, 0.0, true, "");
    if !tags.is_empty() {
        chat.add(query, &tags.join(" "), 0.0, true, "");
    }
    for event in events {
        if blank(&event.text) {
            continue;
        }
        let user = event.kind == "user";
        let (guest, text) = user.then(|| guest_label(&event.text)).flatten().unwrap_or(("", &event.text));
        for part in parts(text) {
            chat.add(query, part, event.seq, user, guest);
        }
    }
    Ok(Some(chat))
}

/// A chat file's content. `Ok(None)`: the app reads no chat from it either.
fn load(path: &Path, query: &Query) -> Result<Option<Chat>, ChatSearchError> {
    let meta = fs::symlink_metadata(path).map_err(|_| ChatSearchError::Unsure)?;
    if !meta.is_file() || meta.len() > MAX_FILE as u64 {
        return Err(ChatSearchError::Unsure);
    }
    let mut bytes = fs::read(path).map_err(|_| ChatSearchError::Unsure)?;
    if bytes.starts_with(&[0x1f, 0x8b]) {
        bytes = gunzip(&bytes, MAX_FILE).ok_or(ChatSearchError::Unsure)?;
    }
    let chat = read_chat(&bytes, query).map_err(|_| ChatSearchError::Unsure)?;
    // The app opens a chat by its id: a copy under another name ("id (1).json") is not it.
    Ok(chat.filter(|c| path.file_stem().is_some_and(|stem| stem == c.id.as_str())))
}

/// Ranks every chat of the library against the query.
pub fn search_chats(request: &ChatSearchRequest, deadline: Instant) -> Result<Found, ChatSearchError> {
    let query = Query::new(&request.query);
    let files: Vec<PathBuf> = fs::read_dir(request.dir.join("conversations"))
        .map_err(|_| ChatSearchError::Unreadable)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json") && !p.file_stem().and_then(|s| s.to_str()).is_some_and(|s| request.skip.contains(s)))
        .collect();
    let next = AtomicUsize::new(0);
    let read = || -> Result<Vec<Chat>, ChatSearchError> {
        let mut chats = Vec::new();
        while let Some(path) = files.get(next.fetch_add(1, Ordering::Relaxed)) {
            if Instant::now() > deadline {
                return Err(ChatSearchError::Unsure);
            }
            chats.extend(load(path, &query)?);
        }
        Ok(chats)
    };
    let mut chats = thread::scope(|scope| {
        let threads: Vec<_> = (0..THREADS).map(|_| scope.spawn(read)).collect();
        let mut chats = Vec::new();
        for t in threads {
            chats.extend(t.join().map_err(|_| ChatSearchError::Unsure)??);
        }
        Ok::<_, ChatSearchError>(chats)
    })?;
    // The app's list order: newest first.
    chats.sort_by(|a, b| b.updated.cmp(&a.updated).then_with(|| a.id.cmp(&b.id)));
    Ok(rank(&chats, &query, request.limit))
}

/// `rank` of knowledge.ts, then the best passage of each chat among the first `TOP`.
fn rank(chats: &[Chat], query: &Query, limit: usize) -> Found {
    let total: usize = chats.iter().map(|c| c.passages).sum();
    let words: usize = chats.iter().map(|c| c.words).sum();
    let average = if words == 0 { 1.0 } else { words as f64 / total as f64 };
    let mut df = vec![0usize; query.words.len()];
    for m in chats.iter().flat_map(|c| &c.matches) {
        for (n, &tf) in df.iter_mut().zip(&m.tf) {
            *n += usize::from(tf > 0);
        }
    }
    let (k1, b, n) = (1.4, 0.75, total as f64);
    let mut scored: Vec<(f64, usize, usize)> = Vec::new();
    for (c, chat) in chats.iter().enumerate() {
        for (i, m) in chat.matches.iter().enumerate() {
            let mut score = 0.0;
            for (&tf, &docs) in m.tf.iter().zip(&df) {
                if tf == 0 {
                    continue;
                }
                let (tf, docs) = (f64::from(tf), docs as f64);
                let idf = v8_math::ln(1.0 + (n - docs + 0.5) / (docs + 0.5));
                score += (idf * tf * (k1 + 1.0)) / (tf + k1 * (1.0 - b + (b * m.length as f64) / average));
            }
            if m.phrase {
                score *= 1.5;
            }
            if score > 0.0 {
                scored.push((score, c, i));
            }
        }
    }
    // Stable: equal scores stay in list order.
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut seen = vec![false; chats.len()];
    let mut hits: Vec<ChatHit> = Vec::new();
    for &(score, c, i) in scored.iter().take(TOP) {
        if std::mem::replace(&mut seen[c], true) {
            continue;
        }
        if hits.len() >= limit && hits.last().is_some_and(|h| h.score > score) {
            break;
        }
        let m = &chats[c].matches[i];
        hits.push(ChatHit { id: chats[c].id.clone(), seq: m.seq, user: m.user, score, text: m.text.clone(), guest: m.guest.clone() });
    }
    Found { chats: chats.len(), hits }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(text: &str) -> Vec<String> {
        let mut out = Vec::new();
        each_word(&text.to_lowercase(), &mut |w| out.push(w.to_string()));
        out
    }

    #[test]
    fn words_as_the_app_cuts_them() {
        assert_eq!(words("The C# x_y-z isn't 42!"), ["the", "x_y-z", "isn't", "42"]);
        assert_eq!(words("והמשחק בית"), ["והמשחק", "המשחק", "משחק", "בית"]);
        // A vowel point is a mark, not a letter (std's "alphabetic" would keep the word whole).
        assert_eq!(words("ab\u{5b7}cd ΟΔΟΣ"), ["ab", "cd", "οδος"]);
    }

    #[test]
    fn parts_labels_and_blanks() {
        let text = "a".repeat(1199) + "😀" + &"b".repeat(1300);
        let cut: Vec<&str> = parts(&text).collect();
        assert_eq!(cut.len(), 3);
        assert_eq!(cut[0].encode_utf16().count(), 1400);
        assert!(cut[1].starts_with('b'), "the halved character is left out");
        assert_eq!(cut[2].len(), 101);
        assert_eq!(parts("").count(), 0);
        // The last cut falls inside the last character: the app has a passage there, with nothing left in it.
        let tail = "a".repeat(1199) + "😀";
        assert_eq!(parts(&tail).map(str::len).collect::<Vec<_>>(), [1203, 0]);
        assert_eq!(parts(&"a".repeat(STEP)).count(), 1);
        assert_eq!(guest_label("[Guest: Dana #3f9a]\nhi"), Some(("Dana #3f9a", "hi")));
        assert_eq!(guest_label("[Guest: ]\nhi"), None);
        assert_eq!(guest_label("[Guest: a] hi"), None);
        assert!(blank(" \u{feff}\n") && !blank("\u{85}"));
    }

    #[test]
    fn ranks_the_chats_of_a_folder() {
        let dir = std::env::temp_dir().join(format!("kesherd-chats-{}", std::process::id()));
        let conversations = dir.join("conversations");
        fs::create_dir_all(&conversations).unwrap();
        let chat = |id: &str, updated: &str, text: &str| format!("{{\"id\":\"{id}\",\"title\":\"T\",\"updatedAt\":\"{updated}\",\"tags\":[\"trip\"],\"events\":[{{\"seq\":7,\"type\":\"assistant\",\"text\":\"{text}\"}},{{\"type\":\"tool_call\",\"input\":{{\"text\":\"rome\"}}}}]}}");
        fs::write(conversations.join("old.json"), chat("old", "2026-01-01", "off to Rome")).unwrap();
        fs::write(conversations.join("new.json"), chat("new", "2026-02-01", "off to Rome")).unwrap();
        fs::write(conversations.join("hidden.json"), chat("hidden", "2026-03-01", "Rome Rome")).unwrap();
        fs::write(conversations.join("copy (1).json"), chat("old", "2026-01-01", "off to Rome")).unwrap();
        let mut request = ChatSearchRequest { dir: dir.clone(), query: "rome".into(), skip: HashSet::from(["hidden".to_string()]), limit: 1 };
        let deadline = Instant::now() + MAX_TIME;
        let found = search_chats(&request, deadline).unwrap();
        assert_eq!(found.chats, 2);
        // Both score the same, so both are answered although one was asked for, newest first.
        assert_eq!(found.hits.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), ["new", "old"]);
        assert_eq!((found.hits[0].seq, found.hits[0].user), (7.0, false));
        request.query = "trip".into();
        assert_eq!(search_chats(&request, deadline).unwrap().hits[0].seq, 0.0);
        fs::write(conversations.join("bad.json"), "{\"id\":").unwrap();
        assert_eq!(search_chats(&request, deadline), Err(ChatSearchError::Unsure));
        request.dir = dir.join("nowhere");
        assert_eq!(search_chats(&request, deadline), Err(ChatSearchError::Unreadable));
        fs::remove_dir_all(dir).unwrap();
    }
}
