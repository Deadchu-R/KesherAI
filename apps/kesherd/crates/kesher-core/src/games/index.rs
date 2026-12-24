//! The project index's search (K146), as game-index.ts does it: classes, functions, scripts and assets of one game
//! project, best first. The files are read by the code index (`agent::code_intel`), and an Unreal asset's kind and parent
//! from its package header (`unreal_assets`). Change them together; `tests/games_index.rs` replays what the
//! TypeScript writes. Library only, no endpoint.

use std::path::Path;
use std::time::Duration;

use crate::agent::code_intel::{bare, compare, index_project, list_assets, Indexed};
use crate::games::unreal_assets;

/// The kinds of results, in the order the search sheet shows them.
pub const HIT_KINDS: [&str; 5] = ["code", "script", "scene", "prefab", "asset"];

/// One asset of the project.
#[derive(Debug, Clone)]
pub struct Asset {
    /// Relative to the project, with `/`.
    pub path: String,
    /// `level`, `Blueprint`, `material`…
    pub kind: String,
    /// An Unreal Blueprint's parent.
    pub parent: Option<String>,
}

/// One search result.
#[derive(Debug, Clone)]
pub struct Hit {
    /// One of [`HIT_KINDS`].
    pub kind: &'static str,
    /// What it is called.
    pub name: String,
    /// Its file.
    pub path: String,
    /// The definition's line (symbols only).
    pub line: Option<usize>,
    /// A short kind word.
    pub detail: String,
    /// How well it matched.
    pub score: u32,
}

/// A project's search answer.
#[derive(Debug, Clone, Default)]
pub struct Search {
    /// Best first.
    pub hits: Vec<Hit>,
    /// How many matched of each of [`HIT_KINDS`].
    pub counts: [usize; 5],
    /// Source files looked at.
    pub files: usize,
    /// Assets looked at.
    pub assets: usize,
}

const HE_WORDS: [(&str, &str); 19] = [("סצנ", "scene"), ("שלב", "level"), ("מפה", "level"), ("פריפאב", "prefab"), ("פרפאב", "prefab"), ("בלופרינט", "blueprint"), ("חומר", "material"), ("טקסטור", "texture"), ("מרקם", "texture"), ("סקריפט", "script"), ("מחלק", "class"), ("פונקצי", "function"), ("אנימצי", "animation"), ("צליל", "sound"), ("סאונד", "sound"), ("ווידג", "widget"), ("ממשק", "ui"), ("רשת", "mesh"), ("מודל", "mesh")];

/// The words of a search, Hebrew kind words turned into the English ones the results carry.
pub fn search_words(query: &str) -> Vec<String> {
    query
        .to_lowercase()
        .split(|c: char| !(c.is_alphanumeric() || c == '_'))
        .filter(|w| w.encode_utf16().count() > 1)
        .map(|w| {
            let he = HE_WORDS.iter().chain(&[("שיידר", "shader")]).find(|(he, _)| w.contains(he));
            he.map_or(w, |(_, en)| en).to_string()
        })
        .collect()
}

/// Which group an asset kind goes in.
pub fn asset_group(kind: &str) -> &'static str {
    match kind {
        "scene" | "level" => "scene",
        "prefab" | "Blueprint" | "widget" | "anim Blueprint" => "prefab",
        _ => "asset",
    }
}

fn extension(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.rfind('.').filter(|at| *at > 0).map_or_else(String::new, |at| name[at..].to_lowercase())
}

/// The file name of a path, without its last extension.
fn stem(name: &str) -> &str {
    name.rfind('.').filter(|at| at + 1 < name.len()).map_or(name, |at| &name[..at])
}

fn language(path: &str) -> &'static str {
    match extension(path).as_str() {
        ".cs" => "C#",
        ".cpp" | ".cc" | ".h" | ".hpp" => "C++",
        ".gd" => "GDScript",
        ".verse" => "Verse",
        _ => "code",
    }
}

fn game_code(path: &str) -> bool {
    let low = path.to_ascii_lowercase();
    [".cs", ".cpp", ".cc", ".h", ".hpp", ".gd", ".verse"].iter().any(|e| low.ends_with(e))
}

fn score_of(words: &[String], name: &str, path: &str, detail: &str) -> u32 {
    let (n, p, d) = (name.to_lowercase(), path.to_lowercase(), detail.to_lowercase());
    let mut score = 0;
    for w in words {
        score += if n == *w {
            100
        } else if n.starts_with(w.as_str()) {
            60
        } else if n.contains(w.as_str()) {
            30
        } else if d == *w || d.split(' ').any(|x| x == w) || (w == "script" && game_code(&p)) {
            15
        } else if p.contains(w.as_str()) {
            10
        } else {
            return 0;
        };
    }
    score
}

/// Searches an index that was already read. No words: only the counts.
pub fn search(files: &[Indexed], assets: &[Asset], query: &str, kind: Option<&str>, limit: usize) -> Search {
    let words = search_words(query);
    let mut out = Search { files: files.len(), assets: assets.len(), ..Search::default() };
    let slot = |k: &str| HIT_KINDS.iter().position(|x| *x == k).unwrap_or(4);
    let add = |out: &mut Search, hit: Hit| {
        out.counts[slot(hit.kind)] += 1;
        if kind.is_none_or(|k| k == hit.kind) {
            out.hits.push(hit);
        }
    };
    if words.is_empty() {
        for f in files {
            out.counts[1] += 1;
            out.counts[0] += f.symbols.len();
        }
        for a in assets {
            out.counts[slot(asset_group(&a.kind))] += 1;
        }
    } else {
        for f in files {
            let lang = language(&f.path);
            let file = f.path.rsplit('/').next().unwrap_or(&f.path);
            let score = score_of(&words, stem(file), &f.path, lang);
            if score > 0 {
                add(&mut out, Hit { kind: "script", name: file.into(), path: f.path.clone(), line: None, detail: lang.into(), score });
            }
            for (symbol, line) in &f.symbols {
                let name = bare(symbol);
                let detail = if symbol.ends_with("()") { "function" } else { symbol.split_whitespace().next().unwrap_or_default() };
                let score = score_of(&words, name, &f.path, detail);
                if score > 0 {
                    add(&mut out, Hit { kind: "code", name: name.into(), path: f.path.clone(), line: Some(*line), detail: format!("{detail} · {lang}"), score: score + 5 });
                }
            }
        }
        for a in assets {
            let name = stem(a.path.rsplit('/').next().unwrap_or(&a.path));
            let detail = a.parent.as_ref().filter(|p| !p.is_empty()).map_or_else(|| a.kind.clone(), |p| format!("{} · {p}", a.kind));
            let score = score_of(&words, name, &a.path, &detail);
            if score > 0 {
                add(&mut out, Hit { kind: asset_group(&a.kind), name: name.into(), path: a.path.clone(), line: None, detail, score });
            }
        }
    }
    let length = |s: &str| s.encode_utf16().count();
    out.hits.sort_by(|a, b| b.score.cmp(&a.score).then(length(&a.name).cmp(&length(&b.name))).then_with(|| compare(&a.path, &b.path)));
    out.hits.truncate(limit);
    out
}

/// A project's game sources, read now.
pub fn game_files(root: &Path) -> Vec<Indexed> {
    index_project(root, root).into_iter().filter(|f| game_code(&f.path)).collect()
}

/// A project's game sources and assets, read now.
pub fn read_index(root: &Path) -> (Vec<Indexed>, Vec<Asset>) {
    let files = game_files(root);
    let mut assets: Vec<Asset> = list_assets(root).into_iter().map(|(path, kind)| Asset { path, kind, parent: None }).collect();
    unreal_assets::with_unreal_kinds(root, &mut assets, Duration::from_millis(2500));
    (files, assets)
}

/// Where a class or function is defined, at most 20.
pub fn definitions_of<'a>(files: &'a [Indexed], name: &str) -> Vec<(&'a str, usize, &'a str)> {
    let want = name.strip_suffix("()").unwrap_or(name).rsplit("::").next().unwrap_or_default().trim();
    if want.is_empty() {
        return Vec::new();
    }
    files.iter().flat_map(|f| f.symbols.iter().filter(move |(s, _)| bare(s) == want).map(move |(s, line)| (f.path.as_str(), *line, s.as_str()))).take(20).collect()
}

/// The results as text for the model.
pub fn hits_text(r: &Search) -> String {
    r.hits.iter().map(|h| format!("{:<6} {} ({})  {}{}", h.kind, h.name, h.detail, h.path, h.line.map_or_else(String::new, |l| format!(":{l}")))).collect::<Vec<_>>().join("\n")
}
