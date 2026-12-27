//! Unreal C++ mistakes found without building (unreal-cpp-check.ts).

use std::collections::BTreeMap;
use std::path::Path;

use kesher_base::scan::{is_word, Cur};

/// Every place `needle` starts, with a cursor after it. `bound`: not inside a longer word.
fn each<'a>(text: &'a str, needle: &'static str, bound: bool) -> impl Iterator<Item = (usize, Cur<'a>)> {
    text.match_indices(needle).filter(move |(i, _)| !bound || !text[..*i].ends_with(is_word)).map(move |(i, _)| (i, Cur::new(&text[i + needle.len()..])))
}

/// `PREFIX\w*\(\s*(\w+)`: the offset and name.
fn declared<'a>(text: &'a str, prefix: &'static str) -> Vec<(usize, &'a str)> {
    each(text, prefix, false)
        .filter_map(|(i, mut c)| {
            c.word();
            c.lit("(").then(|| c.space())?;
            Some((i, c.word()?))
        })
        .collect()
}

/// `^\s*PREFIX`: where the match starts (the blank lines before count, as in JavaScript) when only space precedes it.
fn at_line_start(text: &str, i: usize) -> Option<usize> {
    let before = text[..i].trim_end_matches(kesher_base::js::js_space);
    let gap = &text[before.len()..i];
    if before.is_empty() {
        Some(0)
    } else {
        gap.find('\n').map(|n| before.len() + n + 1)
    }
}

fn line_of(text: &str, index: usize) -> usize {
    text[..index].matches('\n').count() + 1
}

fn called(mut c: Cur) -> bool {
    c.space();
    c.lit("(")
}

/// Offset, name, base and the start of the body.
type TypeDecl<'a> = (usize, &'a str, Option<&'a str>, String);

/// A class or struct declared with `UCLASS`/`USTRUCT`: its offset, name, base and the start of its body.
fn types(text: &str) -> Vec<TypeDecl<'_>> {
    let mut out = Vec::new();
    let mut from = 0;
    let mut marks: Vec<(usize, Cur)> = each(text, "UCLASS", true).chain(each(text, "USTRUCT", true)).collect();
    marks.sort_by_key(|m| m.0);
    for (i, mut c) in marks {
        if i < from {
            continue;
        }
        c.space();
        if !c.lit("(") || c.until(')').is_none() {
            continue;
        }
        c.space();
        if !(c.keyword("class") || c.keyword("struct")) {
            continue;
        }
        let mut api = c;
        if api.word().is_some_and(|w| w.len() > 4 && w.ends_with("_API")) && api.space() {
            c = api;
        }
        let Some(name) = c.word() else { continue };
        c.space();
        let mut inherits = c;
        let base = (inherits.lit(":") && {
            inherits.space();
            inherits.keyword("public")
        })
        .then(|| inherits.word())
        .flatten();
        let Some((_, body)) = c.rest.split_once('{') else { continue };
        let body = kesher_base::js::head(body, 400).to_string();
        from = text.len() - c.rest.split_once('{').map_or(0, |b| b.1.len()) + body.len();
        out.push((i, name, base, body));
    }
    out
}

fn prefix_free(name: &str) -> &str {
    let b = name.as_bytes();
    if b.len() > 1 && b"uafst".contains(&b[0]) && b[1].is_ascii_lowercase() {
        &name[1..]
    } else {
        name
    }
}

/// The problems of the files (relative path to text), given the header names of the project in lower case.
pub fn unreal_cpp_problems(files: &[(String, String)], known: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let multicast: Vec<&str> = files.iter().flat_map(|f| declared(&f.1, "DECLARE_DYNAMIC_MULTICAST_DELEGATE")).map(|d| d.1).collect();
    let single: Vec<&str> = files.iter().flat_map(|f| declared(&f.1, "DECLARE_DYNAMIC_DELEGATE")).map(|d| d.1).collect();
    for (path, text) in files {
        let name = path.rsplit('/').next().unwrap_or(path);
        let lower = name.to_lowercase();
        let header = lower.ends_with(".h") || lower.ends_with(".hpp");
        let stem = if header || lower.ends_with(".cpp") { name.rsplit_once('.').map_or(name, |s| s.0) } else { name };
        let uses = ["UCLASS", "USTRUCT", "UENUM", "GENERATED_BODY"].into_iter().any(|m| each(text, m, true).any(|(_, c)| called(c)));
        if header && uses {
            let includes: Vec<(usize, Cur)> = each(text, "#include", false).collect();
            let generated: Vec<(usize, &str)> = includes
                .iter()
                .filter_map(|(i, c)| {
                    let mut c = *c;
                    (c.space() && c.lit("\"")).then_some(())?;
                    Some((*i, c.until('"')?.strip_suffix(".generated.h").filter(|g| !g.is_empty())?))
                })
                .collect();
            if generated.is_empty() {
                out.push(format!("{path}:1: error: a header with UCLASS/USTRUCT needs #include \"{stem}.generated.h\" as its last include."));
            }
            let mut say = |at: usize, what: String| out.push(format!("{path}:{}: error: {what}", line_of(text, at)));
            for (i, g) in &generated {
                if *g != stem {
                    say(*i, format!("#include \"{g}.generated.h\" must be \"{stem}.generated.h\" (the header's own file name)."));
                }
            }
            let last = includes
                .iter()
                .rev()
                .find_map(|(i, c)| {
                    let start = at_line_start(text, *i)?;
                    let mut c = *c;
                    (c.space() && (c.lit("\"") || c.lit("<"))).then_some(())?;
                    let end = c.rest.find(['"', '>']).filter(|e| *e > 0)?;
                    Some((start, &c.rest[..=end]))
                });
            if let Some((start, _)) = last.filter(|l| !generated.is_empty() && !l.1.contains(".generated.h")) {
                say(start, "the .generated.h include must be the last #include.".to_string());
            }
        }
        let mut say_at = |at: usize, kind: &str, what: String| out.push(format!("{path}:{}: {kind}: {what}", line_of(text, at)));
        for (i, class, base, body) in types(text) {
            let generated = ["GENERATED_BODY", "GENERATED_UCLASS_BODY", "GENERATED_USTRUCT_BODY"].iter().any(|g| body.match_indices(g).any(|(at, _)| called(Cur::new(&body[at + g.len()..]))));
            if !generated {
                say_at(i, "error", format!("{class} needs GENERATED_BODY() as the first line inside the class."));
            }
            let Some(base) = base else { continue };
            let second_upper = |s: &str| s.as_bytes().get(1).is_some_and(u8::is_ascii_uppercase);
            let actor = (base.starts_with('A') && second_upper(base)) || ["AActor", "APawn", "ACharacter"].contains(&base);
            if actor && !class.starts_with('A') {
                say_at(i, "error", format!("{class} derives from {base}, so its name must start with A (e.g. A{}).", class.strip_prefix(['U', 'F']).unwrap_or(class)));
            }
            if base.starts_with('U') && second_upper(base) && !class.starts_with('U') {
                say_at(i, "error", format!("{class} derives from {base}, so its name must start with U (e.g. U{}).", class.strip_prefix(['A', 'F']).unwrap_or(class)));
            }
        }
        for (i, mut c) in each(text, "#include", false) {
            let Some(start) = at_line_start(text, i) else { continue };
            if !(c.space() && c.lit("\"")) {
                continue;
            }
            let Some(inc) = c.until('"').filter(|n| n.len() > 2 && n.ends_with(".h") && !n.contains(['/', '\\'])) else { continue };
            let engine = ["CoreMinimal", "Engine", "EngineMinimal", "TimerManager", "DrawDebugHelpers", "UObject"].iter().any(|e| inc.strip_suffix(".h") == Some(e));
            let low = inc.to_lowercase();
            if inc.ends_with(".generated.h") || engine || known.contains(&low) {
                continue;
            }
            let without_u = low.strip_prefix('u').unwrap_or(&low);
            let guess = known.iter().find(|k| prefix_free(k) == prefix_free(&low)).or_else(|| known.iter().find(|k| low.ends_with(k.as_str()) || k.ends_with(without_u)));
            let hint = match guess {
                Some(g) => format!(" (did you mean \"{g}\"? header names have no U/A prefix: UHealthComponent lives in HealthComponent.h)"),
                None => " (Unreal header names have no U/A prefix: UHealthComponent lives in HealthComponent.h)".to_string(),
            };
            say_at(start, "error", format!("#include \"{inc}\" — no such file in the project{hint}."));
        }
        for (i, mut c) in each(text, "UPROPERTY", false) {
            c.space();
            if !c.lit("(") || !c.until(')').is_some_and(|a| a.contains("BlueprintAssignable")) {
                continue;
            }
            c.space();
            let Some(kind) = c.word() else { continue };
            let spaced = c.space();
            let ended = c.word().is_some() && {
                c.space();
                c.lit(";")
            };
            if spaced && ended && single.contains(&kind) && !multicast.contains(&kind) {
                say_at(i, "error", format!("{kind} is used with BlueprintAssignable, so declare it with DECLARE_DYNAMIC_MULTICAST_DELEGATE… (not DECLARE_DYNAMIC_DELEGATE)."));
            }
        }
        for (i, n) in declared(text, "DECLARE_DYNAMIC_DELEGATE") {
            let Some(start) = at_line_start(text, i) else { continue };
            let broadcast = |t: &str| t.match_indices(".Broadcast").any(|(at, m)| t[..at].ends_with(is_word) && called(Cur::new(&t[at + m.len()..])));
            let member = |t: &str| {
                t.match_indices(n).any(|(at, _)| {
                    let mut c = Cur::new(&t[at + n.len()..]);
                    !t[..at].ends_with(is_word) && c.space() && c.word().is_some() && {
                        c.space();
                        c.lit(";")
                    }
                })
            };
            if files.iter().any(|f| broadcast(&f.1) && member(&f.1)) && !multicast.contains(&n) {
                say_at(start, "error", format!("{n} is broadcast (.Broadcast), which only MULTICAST delegates have: use DECLARE_DYNAMIC_MULTICAST_DELEGATE… (or call .ExecuteIfBound)."));
            }
        }
        for (i, c) in each(text, "IsPendingKill", true) {
            if called(c) {
                say_at(i, "warning", "IsPendingKill() was removed in Unreal 5: use IsValid(Actor) instead.".to_string());
            }
        }
        for (i, mut c) in each(text, "GetComponentByClass", true) {
            if !spaced_lit(&mut c, "(") {
                continue;
            }
            c.space();
            let Some(class) = c.word() else { continue };
            if ["::StaticClass", "(", ")", ")"].iter().all(|s| spaced_lit(&mut c, s)) {
                say_at(i, "warning", format!("prefer FindComponentByClass<{class}>() (typed, no Cast)."));
            }
        }
    }
    let mut seen = BTreeMap::new();
    out.retain(|line| seen.insert(line.clone(), ()).is_none());
    out
}

/// `\s*` and the literal.
fn spaced_lit(c: &mut Cur, s: &str) -> bool {
    c.space();
    c.lit(s)
}

/// The problems of a folder's C++; `None` when it holds no Unreal code.
pub fn check_unreal_folder(root: &Path) -> Option<Vec<String>> {
    const SKIP: &str = "intermediate binaries saved deriveddatacache plugins .git .vs node_modules build";
    let (mut files, mut known): (Vec<(String, String)>, Vec<String>) = (vec![], vec![]);
    let mut stack = vec![root.to_path_buf()];
    let mut seen = 0;
    while let Some(dir) = stack.pop().filter(|_| seen < 5000) {
        let mut entries: Vec<_> = std::fs::read_dir(&dir).into_iter().flatten().filter_map(Result::ok).collect();
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for e in entries {
            seen += 1;
            let name = e.file_name().to_string_lossy().into_owned();
            let lower = name.to_lowercase();
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_dir() {
                if !SKIP.split(' ').any(|s| s == lower) && !name.starts_with('.') {
                    stack.push(e.path());
                }
                continue;
            }
            let header = lower.ends_with(".h") || lower.ends_with(".hpp");
            if !header && !lower.ends_with(".cpp") {
                continue;
            }
            if header {
                known.push(lower);
            }
            // Only a plain file: a link could lead out of the folder.
            if files.len() < 400 && kind.is_file() && e.metadata().is_ok_and(|m| m.len() <= 400_000) {
                let path = e.path();
                let relative = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
                files.push((relative, String::from_utf8_lossy(&std::fs::read(&path).unwrap_or_default()).into_owned()));
            }
        }
    }
    let unreal = files.iter().any(|f| ["UCLASS", "USTRUCT", "GENERATED_BODY", "_API"].iter().any(|m| f.1.match_indices(m).any(|(i, _)| (*m == "_API" || !f.1[..i].ends_with(is_word)) && (*m != "_API" || !f.1[i + 4..].starts_with(is_word)))));
    unreal.then(|| unreal_cpp_problems(&files, &known))
}
