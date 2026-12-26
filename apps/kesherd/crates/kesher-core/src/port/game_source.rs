//! `GET /api/games/source/files`, `/definition` (K68) and `/api/games/search` (K67): a game project's code files, and where a name is defined in
//! them, as packages/core/src/routes/game-source.ts (`listSource`) and `definitionsOf` of game-index.ts answer them;
//! read-only. Change both sides together. The app has found the project before it asks and names its folder in
//! `x-kesher-folder`; it orders the file list by name itself. A list cut at its cap is declined.

use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use crate::agent::code_intel::{list_assets, symbols_with_lines};
use crate::api::{Host, Json, Request, Response};
use crate::games::index::{definitions_of, game_files, search, Asset, HIT_KINDS};
use crate::games::unreal_assets::with_unreal_kinds;
use crate::store_files::list_folder;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/games/source/files", handle: |req, host| files(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/games/source/file", handle: |req, host| read_file(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/games/search", handle: |req, host| search_project(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/games/source/definition", handle: |req, host| definition(req, host).unwrap_or_else(Response::declined) },
];

/// `MAX_FILES` of game-source.ts.
const MAX_FILES: usize = 3000;
const MAX_TIME: Duration = Duration::from_secs(8);
/// `SKIP`: engine caches and builds, in any letter case.
const SKIP: [&str; 12] = ["intermediate", "binaries", "saved", "deriveddatacache", "library", "temp", "logs", "obj", "build", "builds", "node_modules", "addons_cache"];

/// An engine's code folders (none: the whole project) and code files.
fn rules(engine: &str) -> Option<(&'static [&'static str], &'static [&'static str])> {
    Some(match engine {
        "unity" => (&["Assets"], &["cs"]),
        "unreal" => (&["Source", "Config", "Plugins", "Content"], &["h", "hpp", "cpp", "inl", "cs", "ini", "verse"]),
        "godot" => (&[], &["gd", "cs", "gdshader"]),
        _ => return None,
    })
}

/// The language of a file, by its extension (lower case).
fn language(ext: &str) -> &'static str {
    match ext {
        "cs" => "csharp",
        "gd" => "gdscript",
        "verse" => "verse",
        "ini" => "ini",
        "gdshader" => "shader",
        _ => "cpp",
    }
}

struct Walk<'a> {
    root: &'a Path,
    engine: &'a str,
    kinds: &'static [&'static str],
    deadline: Instant,
    out: Vec<Json>,
}

impl Walk<'_> {
    fn go(&mut self, rel: &str, depth: usize) -> Option<()> {
        if Instant::now() > self.deadline {
            return None;
        }
        let dir = self.root.join(rel);
        if !dir.is_dir() {
            return Some(());
        }
        for (name, kind) in list_folder(&dir)? {
            if self.out.len() >= MAX_FILES {
                return None;
            }
            if name.starts_with('.') {
                continue;
            }
            let at = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if kind.is_dir() {
                if depth < 10 && !SKIP.iter().any(|s| name.eq_ignore_ascii_case(s)) {
                    self.go(&at, depth + 1)?;
                }
                continue;
            }
            // The extension with its dot, so a file named `.cs` alone is none (it was skipped above anyway).
            let Some(ext) = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()) else { continue };
            if !kind.is_file() || !self.kinds.contains(&ext.as_str()) {
                continue;
            }
            // Under Unreal's Content/ only Verse is the project's code.
            if self.engine == "unreal" && at.starts_with("Content/") && !at.to_ascii_lowercase().ends_with(".verse") {
                continue;
            }
            let Ok(meta) = fs::metadata(self.root.join(&at)) else { continue };
            self.out.push(Json::Obj(vec![("path".into(), Json::text(at)), ("size".into(), Json::number(meta.len() as f64)), ("lang".into(), Json::text(language(&ext)))]));
        }
        Some(())
    }
}

/// The files of `listSource`; `compile` is the app's to add.
fn files(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = super::folder(req)?;
    let engine = req.query("engine").ok()??;
    let (roots, kinds) = rules(&engine)?;
    let mut walk = Walk { root: &root, engine: &engine, kinds, deadline: Instant::now() + MAX_TIME, out: Vec::new() };
    if roots.is_empty() {
        walk.go("", 0)?;
    } else {
        for folder in roots {
            walk.go(folder, 0)?;
        }
    }
    Some(Response::ok(&Json::Obj(vec![("files".into(), Json::Arr(walk.out))])))
}

/// One project of `GET /api/games/search` (`searchGameProject`); the app asks once for each project it searches.
/// Declined when not every package header was read in time.
fn search_project(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = super::folder(req)?;
    let query = req.query("q").ok()??;
    let kind = req.query("kind").ok()?;
    let limit: usize = req.query("limit").ok()??.parse().ok()?;
    let files = game_files(&root);
    let mut assets: Vec<Asset> = list_assets(&root).into_iter().map(|(path, kind)| Asset { path, kind, parent: None }).collect();
    if !with_unreal_kinds(&root, &mut assets, MAX_TIME / 2).0 {
        return None;
    }
    let found = search(&files, &assets, &query, kind.as_deref(), limit.min(200));
    let n = |x: usize| Json::number(x as f64);
    let hits = found.hits.into_iter().map(|h| {
        let mut out = vec![("kind".into(), Json::text(h.kind)), ("name".into(), Json::text(h.name)), ("path".into(), Json::text(h.path))];
        out.extend(h.line.map(|line| ("line".into(), n(line))));
        out.push(("detail".into(), Json::text(h.detail)));
        out.push(("score".into(), n(h.score as usize)));
        Json::Obj(out)
    });
    let counts = HIT_KINDS.iter().zip(found.counts).map(|(kind, count)| (kind.to_string(), n(count))).collect();
    Some(Response::ok(&Json::Obj(vec![("hits".into(), Json::Arr(hits.collect())), ("counts".into(), Json::Obj(counts)), ("files".into(), n(found.files)), ("assets".into(), n(found.assets))])))
}

/// `MAX` of game-source.ts: a file over it is not opened in the editor.
const MAX_READ: u64 = 400_000;

/// `GET /api/games/source/file`: one code file's text, time and outline. The app has checked the project and the path
/// (`sourcePath`: code folders, code files, no hidden or cache folder) and sends the relative path in `path`; it adds
/// `path` and `lang` itself. Declined when the file is over 400 KB or not UTF-8 (the app reads it then). Saving stays.
fn read_file(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = super::folder(req)?;
    let rel = req.query("path").ok()??;
    Some(Response::ok(&read_code(&root, &rel)?))
}

/// The answer of [`read_file`] for the file at `rel` under `root`.
fn read_code(root: &Path, rel: &str) -> Option<Json> {
    let (abs, meta) = super::inside_file(root, rel)?;
    if meta.len() > MAX_READ {
        return None;
    }
    let text = String::from_utf8(fs::read(&abs).ok()?).ok()?;
    let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs_f64() * 1000.0;
    // The extension with its dot, as `extname` gives it.
    let ext = rel.rfind('.').map_or("", |at| &rel[at..]);
    let outline = symbols_with_lines(&text, ext, 40)
        .into_iter()
        .map(|(symbol, line)| Json::Obj(vec![("symbol".into(), Json::text(symbol)), ("line".into(), Json::number(line as f64))]))
        .collect();
    Some(Json::Obj(vec![("text".into(), Json::text(text)), ("mtime".into(), Json::number(mtime)), ("outline".into(), Json::Arr(outline))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_file_is_read_with_its_outline_and_big_or_outside_ones_are_declined() {
        let dir = std::env::temp_dir().join(format!("kesher-game-source-{}", std::process::id()));
        fs::create_dir_all(dir.join("Assets")).unwrap();
        fs::write(dir.join("Assets/Player.cs"), "public class Player {\n  void Jump() {}\n}\n").unwrap();
        fs::write(dir.join("Assets/Big.cs"), "a".repeat(MAX_READ as usize + 1)).unwrap();
        let got = read_code(&dir, "Assets/Player.cs").unwrap().write();
        assert!(got.contains("\"text\":\"public class Player") && got.contains("\"mtime\":") && got.contains("\"symbol\""), "{got}");
        assert!(read_code(&dir, "Assets/Big.cs").is_none());
        assert!(read_code(&dir, "../x.cs").is_none());
        assert!(read_code(&dir, "Assets/Missing.cs").is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}

fn definition(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = super::folder(req)?;
    let name: String = req.query("name").ok()??.chars().take(120).collect();
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == ':') {
        return None;
    }
    let files = game_files(&root);
    let found = definitions_of(&files, &name)
        .into_iter()
        .map(|(path, line, symbol)| Json::Obj(vec![("path".into(), Json::text(path)), ("line".into(), Json::number(line as f64)), ("symbol".into(), Json::text(symbol))]))
        .collect();
    Some(Response::ok(&Json::Obj(vec![("definitions".into(), Json::Arr(found))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_of_each_engine() {
        assert_eq!(rules("unity"), Some((&["Assets"][..], &["cs"][..])));
        assert_eq!(rules("godot"), Some((&[][..], &["gd", "cs", "gdshader"][..])));
        assert_eq!(rules("unreal").map(|(dirs, _)| dirs.len()), Some(4));
    }

    #[test]
    fn unknown_engine_has_no_rules() {
        assert_eq!(rules("source"), None);
        assert_eq!(rules(""), None);
    }

    #[test]
    fn language_by_extension() {
        assert_eq!(language("cs"), "csharp");
        assert_eq!(language("gd"), "gdscript");
        assert_eq!(language("gdshader"), "shader");
        assert_eq!(language("verse"), "verse");
    }

    #[test]
    fn unknown_extension_is_cpp() {
        assert_eq!(language("h"), "cpp");
        assert_eq!(language("xyz"), "cpp");
    }
}
