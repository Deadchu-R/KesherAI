//! `POST /store/knowledge-search` (K53): the search by words of the knowledge bases (`search` of `Knowledge` in
//! packages/core/src/knowledge.ts, the fallback): BM25 over the passages of each base's index, with `words` of the chat
//! search. The app asks only when no vectors take part, and names each base as it holds it; a base whose manifest says
//! otherwise, or anything that cannot be read, leaves the search to the app. Read-only: it never follows a link.
//! Half a character (a passage cut inside an emoji) is answered as U+FFFD. Change both sides together.

use std::fs::File;
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::api::{Host, Json, Request, Response};
use crate::chat_search::{each_word, Query};
use crate::json::Json as Reader;
use crate::store_files::read_text;
use crate::v8_math;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/store/knowledge-search", handle: |req, host| search(req, host).unwrap_or_else(Response::declined) }];

const MAX_TIME: Duration = Duration::from_secs(10);
const MAX_LIMIT: f64 = 50.0;
const MAX_MANIFEST: u64 = 64 * 1024 * 1024;
/// The longest line of an index (one file's passages).
const MAX_LINE: u64 = 256 * 1024 * 1024;

/// One base's index: its open `.idx` and where each file's line is, in the manifest's order.
struct Base {
    idx: File,
    lines: Vec<(u64, u64)>,
}

/// A passage that has one of the words.
struct Match {
    base: usize,
    line: usize,
    passage: usize,
    length: usize,
    tf: Vec<u32>,
    phrase: bool,
}

struct Passage {
    source: String,
    page: f64,
    text: String,
}

fn plain_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
}

/// `Some(None)`: the base has nothing to search. `None`: not as the app holds it.
fn open_base(dir: &Path, named: &Json) -> Option<Option<Base>> {
    let id = named.get("id")?.as_str()?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
        return None;
    }
    let (generation, files) = (named.get("gen")?.as_f64()?, named.get("files")?.as_f64()?);
    if files == 0.0 {
        return Some(None);
    }
    let manifest = dir.join(format!("{id}.man.json"));
    if !plain_file(&manifest) {
        return None;
    }
    let manifest = Json::parse(&read_text(&manifest, MAX_MANIFEST)?)?;
    let Json::Arr(entries) = manifest.get("files")? else { return None };
    if manifest.get("v")?.as_f64()? != 2.0 || manifest.get("gen")?.as_f64()? != generation || entries.len() as f64 != files {
        return None;
    }
    let lines = entries
        .iter()
        .map(|entry| {
            let Json::Arr(e) = entry else { return None };
            let (off, len) = (e.get(5)?.as_f64()?, e.get(6)?.as_f64()?);
            (off >= 0.0 && len >= 0.0 && len <= MAX_LINE as f64).then_some((off as u64, len as u64))
        })
        .collect::<Option<Vec<_>>>()?;
    let path = dir.join(format!("{id}.{generation}.idx"));
    match std::fs::symlink_metadata(&path) {
        // The app finds nothing in a base whose index is gone.
        Err(e) if e.kind() == ErrorKind::NotFound => Some(None),
        Ok(m) if m.is_file() => Some(Some(Base { idx: File::open(&path).ok()?, lines })),
        _ => None,
    }
}

/// The passages of one line; `Some(None)` for a line cut short, which the app passes over.
fn passages(base: &mut Base, line: usize, buffer: &mut Vec<u8>) -> Option<Option<Vec<Passage>>> {
    let (off, len) = *base.lines.get(line)?;
    base.idx.seek(SeekFrom::Start(off)).ok()?;
    buffer.clear();
    (&mut base.idx).take(len).read_to_end(buffer).ok()?;
    if (buffer.len() as u64) < len {
        return Some(None);
    }
    let mut out = Vec::new();
    let mut found = false;
    let mut json = Reader { b: buffer, at: 0, depth: 0 };
    json.object(&mut |json, key| {
        if key != "passages" {
            return json.skip();
        }
        found = true;
        out.clear();
        json.array(&mut |json| {
            let (mut source, mut page, mut text) = (None, None, None);
            json.object(&mut |json, key| {
                match key {
                    "source" => source = json.text()?.map(|s| s.into_owned()),
                    "page" => page = Some(json.number()?),
                    "text" => text = json.text()?.map(|s| s.into_owned()),
                    _ => json.skip()?,
                }
                Ok(())
            })?;
            let (Some(source), Some(page), Some(text)) = (source, page, text) else { return Err(crate::json::Bad::Syntax) };
            out.push(Passage { source, page, text });
            Ok(())
        })
    })
    .ok()?;
    (found && json.peek().is_none()).then_some(Some(out))
}

fn search(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let until = Instant::now() + MAX_TIME;
    let body = req.json()?;
    let limit = body.get("limit")?.as_f64()?;
    if !(1.0..=MAX_LIMIT).contains(&limit) {
        return None;
    }
    let query = Query::new(body.get("q")?.as_str()?);
    let Json::Arr(named) = body.get("bases")? else { return None };
    let dir: PathBuf = host.data_dir()?.join("knowledge");
    let mut bases = named.iter().map(|b| open_base(&dir, b)).collect::<Option<Vec<_>>>()?;

    let mut buffer = Vec::new();
    let mut matches: Vec<Match> = Vec::new();
    let mut df = vec![0usize; query.words.len()];
    let (mut count, mut total) = (0usize, 0usize);
    for (b, base) in bases.iter_mut().enumerate() {
        let Some(base) = base else { continue };
        for line in 0..base.lines.len() {
            if Instant::now() > until {
                return None;
            }
            let Some(found) = passages(base, line, &mut buffer)? else { continue };
            for (i, p) in found.iter().enumerate() {
                let lower = p.text.to_lowercase();
                let mut tf = vec![0u32; query.words.len()];
                let mut length = 0;
                each_word(&lower, &mut |w| {
                    length += 1;
                    if let Some(t) = query.words.iter().position(|q| q == w) {
                        tf[t] += 1;
                    }
                });
                count += 1;
                total += length;
                if tf.iter().all(|&n| n == 0) {
                    continue;
                }
                for (docs, &n) in df.iter_mut().zip(&tf) {
                    *docs += usize::from(n > 0);
                }
                let phrase = query.phrase.as_ref().is_some_and(|p| lower.contains(p.as_str()));
                matches.push(Match { base: b, line, passage: i, length, tf, phrase });
            }
        }
    }

    let average = if total == 0 { 1.0 } else { total as f64 / count as f64 };
    let (k1, b, n) = (1.4, 0.75, count as f64);
    let mut scored: Vec<(f64, &Match)> = Vec::new();
    for m in &matches {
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
            scored.push((score, m));
        }
    }
    // Stable: equal scores stay in the order of the bases, files and passages.
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));

    let mut hits = Vec::new();
    for &(score, m) in scored.iter().take(limit as usize) {
        let mut found = passages(bases[m.base].as_mut()?, m.line, &mut buffer)??;
        let p = (m.passage < found.len()).then(|| found.swap_remove(m.passage))?;
        hits.push(Json::Obj(vec![
            ("base".into(), Json::number(m.base as f64)),
            ("source".into(), Json::text(p.source)),
            ("page".into(), Json::number(p.page)),
            ("text".into(), Json::text(p.text)),
            ("score".into(), Json::number(score)),
        ]));
    }
    Some(Response::ok(&Json::Obj(vec![("hits".into(), Json::Arr(hits))])))
}
