//! BM25 over passages, and the search of the knowledge bases' indexes: `rank` and `search` of knowledge.ts.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::chat_search::each_word;
use crate::v8_math;

use super::store::{self, Manifest, Stored};
use super::{Base, Embedder, Hit, Kind};

const K1: f64 = 1.4;
const B: f64 = 0.75;

/// One passage's score: for each query word, how often it is here and in how many of the `n` passages.
pub(crate) fn bm25(words: impl Iterator<Item = (usize, usize)>, n: f64, length: usize, average: f64) -> f64 {
    let mut score = 0.0;
    for (tf, docs) in words {
        if tf == 0 || docs == 0 {
            continue;
        }
        let (tf, docs) = (tf as f64, docs as f64);
        let idf = v8_math::ln(1.0 + (n - docs + 0.5) / (docs + 0.5));
        score += (idf * tf * (K1 + 1.0)) / (tf + K1 * (1.0 - B + (B * length as f64) / average));
    }
    score
}

/// `words` of knowledge.ts: the search words of a text, lower-cased, a Hebrew word also without its prefixes.
pub fn words(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    each_word(&text.to_lowercase(), &mut |w| out.push(w.to_string()));
    out
}

/// The words of a question, each once, in order.
fn query_words(query: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    words(query).into_iter().filter(|w| seen.insert(w.clone())).collect()
}

/// How often each query word is in a text, and how many words the text has.
fn counts(lower: &str, words: &[String]) -> (Vec<usize>, usize) {
    let mut tf = vec![0; words.len()];
    let mut length = 0;
    each_word(lower, &mut |w| {
        length += 1;
        if let Some(t) = words.iter().position(|q| q == w) {
            tf[t] += 1;
        }
    });
    (tf, length)
}

/// The best `k` of these texts for a question, as (place, score); a text with the whole phrase counts for more.
pub fn rank(texts: &[&str], query: &str, k: usize) -> Vec<(usize, f64)> {
    let words = query_words(query);
    if words.is_empty() || texts.is_empty() {
        return Vec::new();
    }
    let lower: Vec<String> = texts.iter().map(|t| t.to_lowercase()).collect();
    let counted: Vec<(Vec<usize>, usize)> = lower.iter().map(|t| counts(t, &words)).collect();
    let total: usize = counted.iter().map(|c| c.1).sum();
    let average = if total == 0 { 1.0 } else { total as f64 / texts.len() as f64 };
    let df: Vec<usize> = (0..words.len()).map(|t| counted.iter().filter(|c| c.0[t] > 0).count()).collect();
    let phrase = kesher_base::js::trim(&query.to_lowercase()).to_string();
    let mut scored: Vec<(usize, f64)> = counted
        .iter()
        .enumerate()
        .map(|(i, (tf, length))| {
            let mut score = bm25(tf.iter().copied().zip(df.iter().copied()), texts.len() as f64, *length, average);
            if words.len() > 1 && lower[i].contains(&phrase) {
                score *= 1.5;
            }
            (i, score)
        })
        .filter(|s| s.1 > 0.0)
        .collect();
    scored.sort_by(|a, b| b.1.total_cmp(&a.1));
    scored.truncate(k);
    scored
}

/// A vector of length one, as it is stored.
pub fn normalize(v: &[f64]) -> Vec<f32> {
    unit(v).into_iter().map(|x| x as f32).collect()
}

fn unit(v: &[f64]) -> Vec<f64> {
    let n = v.iter().fold(0.0, |a, x| a + x * x).sqrt();
    let n = if n > 0.0 { n } else { 1.0 };
    v.iter().map(|x| x / n).collect()
}

/// A passage's place: base, file, passage.
type Place = (usize, usize, usize);

/// A passage with one of the words.
struct Match {
    place: Place,
    length: usize,
    tf: Vec<usize>,
    phrase: bool,
    score: f64,
}

/// The nearest passages by meaning, as (base, vector's place).
fn nearest(dir: &Path, bases: &[(Base, Manifest)], embedder: &dyn Embedder, query: &str, want: usize) -> Option<Vec<(usize, usize)>> {
    let id = embedder.id();
    let with: Vec<usize> = (0..bases.len()).filter(|&i| bases[i].1.dim > 0 && bases[i].1.vec_model.as_ref() == Some(&id) && bases[i].1.files.iter().any(|f| f.1.nvec > 0)).collect();
    if with.is_empty() {
        return None;
    }
    let question = unit(embedder.embed(&[query], Kind::Query).ok()?.first().map_or(&[][..], Vec::as_slice));
    let mut near: Vec<(usize, usize, f64)> = Vec::new();
    let best = |near: &mut Vec<(usize, usize, f64)>| {
        near.sort_by(|a, b| b.2.total_cmp(&a.2));
        near.truncate(want);
    };
    for i in with {
        let (base, m) = &bases[i];
        if m.dim != question.len() {
            continue;
        }
        store::vectors(dir, &base.id, m, |at, v| {
            near.push((i, at, question.iter().zip(v).fold(0.0, |s, (a, b)| s + a * f64::from(*b))));
            if near.len() > want * 4 {
                best(&mut near);
            }
        });
    }
    best(&mut near);
    Some(near.into_iter().map(|n| (n.0, n.1)).collect())
}

/// Math.round to two decimals.
fn hundredths(x: f64) -> f64 {
    (x * 100.0 + 0.5).floor() / 100.0
}

pub(super) fn search(dir: &Path, bases: &[(Base, Manifest)], embedder: Option<&dyn Embedder>, query: &str, k: usize) -> Vec<Hit> {
    let want = (k * 4).max(30);
    let words = query_words(query);
    let near = embedder.and_then(|e| nearest(dir, bases, e, query, want));
    if words.is_empty() && near.is_none() {
        return Vec::new();
    }
    let by_meaning = near.is_some();
    let place_of: HashMap<(usize, usize), usize> = near.iter().flatten().enumerate().map(|(i, n)| (*n, i)).collect();
    let mut near_hit: Vec<Option<Place>> = vec![None; place_of.len()];
    let mut matches: Vec<Match> = Vec::new();
    let mut df = vec![0; words.len()];
    let (mut n, mut total) = (0usize, 0usize);
    let phrase = kesher_base::js::trim(&query.to_lowercase()).to_string();
    for (b, (base, m)) in bases.iter().enumerate() {
        store::records(dir, &base.id, m, |file, passages| {
            for (i, p) in passages.into_iter().enumerate() {
                let place = (b, file, i);
                if let Some(&at) = p.vi.and_then(|vi| place_of.get(&(b, vi))) {
                    near_hit[at] = Some(place);
                }
                if !words.is_empty() {
                    let lower = p.text.to_lowercase();
                    let (tf, length) = counts(&lower, &words);
                    n += 1;
                    total += length;
                    if tf.iter().any(|&c| c > 0) {
                        for (docs, &c) in df.iter_mut().zip(&tf) {
                            *docs += usize::from(c > 0);
                        }
                        matches.push(Match { place, length, tf, phrase: words.len() > 1 && lower.contains(&phrase), score: 0.0 });
                    }
                }
            }
        });
    }
    let average = if total == 0 { 1.0 } else { total as f64 / n as f64 };
    for c in &mut matches {
        c.score = bm25(c.tf.iter().copied().zip(df.iter().copied()), n as f64, c.length, average);
        if c.phrase {
            c.score *= 1.5;
        }
    }
    matches.retain(|c| c.score > 0.0);
    // Stable: equal scores stay in the order of the bases, files and passages.
    matches.sort_by(|a, b| b.score.total_cmp(&a.score));
    matches.truncate(want);

    let best: Vec<(Place, f64)> = if by_meaning {
        let mut fused: Vec<(Place, f64)> = Vec::new();
        let ranked = matches.iter().enumerate().map(|(i, c)| (c.place, i));
        for (place, at) in ranked.chain(near_hit.iter().enumerate().filter_map(|(i, p)| p.map(|p| (p, i)))) {
            let add = 1.0 / (60.0 + at as f64);
            match fused.iter_mut().find(|f| f.0 == place) {
                Some(f) => f.1 += add,
                None => fused.push((place, add)),
            }
        }
        fused.sort_by(|a, b| b.1.total_cmp(&a.1));
        fused.into_iter().take(k).map(|(p, s)| (p, (s * 10_000.0 + 0.5).floor() / 100.0)).collect()
    } else {
        matches.into_iter().take(k).map(|c| (c.place, hundredths(c.score))).collect()
    };
    answered(dir, bases, &best)
}

/// The winners' text, read back from their files' lines: a search holds the matches' numbers, not the base.
fn answered(dir: &Path, bases: &[(Base, Manifest)], best: &[(Place, f64)]) -> Vec<Hit> {
    let mut lines: HashMap<(usize, usize), Option<Vec<Stored>>> = HashMap::new();
    best.iter()
        .filter_map(|&((b, file, passage), score)| {
            let (base, m) = &bases[b];
            let p = lines.entry((b, file)).or_insert_with(|| store::passages_at(dir, &base.id, m, file)).as_ref()?.get(passage)?;
            Some(Hit { base: base.name.clone(), source: p.source.clone(), page: p.page, text: p.text.clone(), score })
        })
        .collect()
}
