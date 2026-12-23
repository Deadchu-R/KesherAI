//! `GET /api/project-facts` (K92), as packages/core/src/routes/project-facts.ts answers it from `project-facts.json`;
//! read-only. Change both sides together. Whatever the app would refuse, or a folder name it might spell otherwise
//! (`path.normalize`), is declined, so the app answers it itself.

use std::fs;

use crate::agent::tools_write::sha256;
use crate::api::{Host, Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/project-facts", handle: |req, host| facts(req, host).unwrap_or_else(Response::declined) }];

/// The folder as `path.normalize` writes it, only when that takes no work (on Windows: `/` turned to `\`).
pub(super) fn normal(path: &str) -> Option<String> {
    let windows = cfg!(windows);
    let path = if windows { path.replace('/', "\\") } else { path.to_string() };
    let separator = if windows { '\\' } else { '/' };
    let parts: Vec<&str> = path.split(separator).collect();
    let last = parts.len().checked_sub(1)?;
    let plain = parts.iter().enumerate().all(|(i, part)| !matches!(*part, "." | "..") && (!part.is_empty() || i == 0 || i == last));
    // A UNC path, a drive alone or a stream name is read in ways of its own.
    let odd = windows && (path.starts_with('\\') || path.len() < 3 || path.get(2..).is_none_or(|rest| rest.contains(':')));
    (plain && !odd).then_some(path)
}

/// `factText`.
fn fact_text(family: &str, a: &str, b: &str, error: &str) -> String {
    let said = if error == "module missing" { "a missing module" } else { "\"not recognized\" / \"not found\"" };
    let code = |s: &str| {
        let units: Vec<u16> = s.replace('`', "'").encode_utf16().take(80).collect();
        format!("`{} …`", String::from_utf16_lossy(&units))
    };
    if family == "form_repair" {
        format!("{} fails here ({said}); {} works.", code(a), code(b))
    } else {
        format!("{} is not installed here ({said}), and no other way to run it has worked.", code(a))
    }
}

fn facts(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let asked = req.query("workspace").ok()??;
    let workspace = asked.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if workspace.is_empty() || workspace.encode_utf16().count() > 1000 {
        return None;
    }
    let key = &sha256(normal(workspace)?.to_lowercase().as_bytes())[..24];
    let text = match fs::read_to_string(host.data_dir()?.join("project-facts.json")) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "{}".to_string(),
        Err(_) => return None,
    };
    let all = Json::parse(&text)?;
    let Json::Obj(_) = all else { return None };
    let found = match all.get(key) {
        Some(Json::Obj(facts)) => facts.as_slice(),
        None => &[],
        Some(_) => return None,
    };
    let mut out = Vec::new();
    for (_, fact) in found {
        let text_of = |name: &str| fact.get(name).and_then(Json::as_str);
        let state = text_of("state")?;
        if state == "removed" {
            continue;
        }
        let (family, a) = (text_of("family")?, text_of("a")?);
        let Some(Json::Obj(chats)) = fact.get("chats") else { return None };
        let confirmations = chats.iter().filter(|(_, v)| v.as_str() == Some("confirm")).count();
        out.push(Json::Obj(vec![
            ("id".into(), Json::text(text_of("id")?)),
            ("family".into(), Json::text(family)),
            ("text".into(), Json::text(fact_text(family, a, text_of("b").unwrap_or(""), text_of("error")?))),
            ("state".into(), Json::text(state)),
            ("confirmations".into(), Json::number(confirmations as f64)),
        ]));
    }
    Some(Response::ok(&Json::Obj(vec![("facts".into(), Json::Arr(out))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_folder_that_needs_no_normalizing_is_answered() {
        for bad in ["/a//b", "/a/./b", "/a/..", "../a"] {
            assert_eq!(normal(bad), None, "{bad}");
        }
        if !cfg!(windows) {
            assert_eq!(normal("/a/b/").as_deref(), Some("/a/b/"));
        }
    }
}
