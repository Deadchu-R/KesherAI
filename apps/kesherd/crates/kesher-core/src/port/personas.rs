//! `GET /api/personas` (K54): the saved personas of `personas.json` (packages/core/src/personas.ts), with the ready-made
//! templates. The app checks and builds a persona (packages/core/src/routes/personas.ts); this reads the file and answers
//! the list. Read-only: it never writes. A file that is missing is an empty list; one that cannot be read exactly (damaged,
//! a link, what JavaScript would write otherwise) is declined, so the app answers itself. Change both sides together.
//!
//! Left in TypeScript (packages/core/src/routes/personas.ts): `POST /api/personas` (the app checks the fields and builds
//! the persona, then saves it through `Personas.save` / `OwnedFile`); `POST /api/personas/import` (reads the other apps'
//! folders: LM Studio, Ollama, Open WebUI, character cards); `POST /api/personas/:id/research` (calls a model and the
//! web); `DELETE /api/personas/:id` (removes one through `Personas.remove` / `OwnedFile`). The file itself stays owned by
//! `Personas` / `OwnedFile` (docs/KESHERD.md, "D2"), so the app keeps the rules and kesherd only reads.

use std::io::Read;
use std::path::Path;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/personas", handle: |req, host| list(req, host).unwrap_or_else(Response::declined) }];

/// The saved personas, as `GET /api/personas` answers them: `{ personas, templates }`.
fn list(_request: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let Some(dir) = host.data_dir() else { return None };
    let file = dir.join("personas.json");
    let meta = std::fs::symlink_metadata(&file).ok()?;
    if !meta.is_file() {
        return None;
    }
    let mut text = String::new();
    std::fs::File::open(&file).ok()?.take(64 * 1024 * 1024).read_to_string(&mut text).ok()?;
    let value = parse_json(&file)?;
    let Json::Arr(items) = value else { return None };
    let mut personas = Vec::with_capacity(items.len());
    for item in items {
        let Json::Obj(members) = item else { return None };
        let mut kept = Vec::with_capacity(members.len());
        for (key, value) in members {
            if key == "id" || key == "name" || key == "icon" || key == "instructions" || key == "model" || key == "knowledge" || key == "params" || key == "starters" {
                kept.push((key, value));
            }
        }
        personas.push(Json::Obj(kept));
    }
    Some(Response::ok(&Json::Obj(vec![
        ("personas".into(), Json::Arr(personas)),
        ("templates".into(), Json::Arr(templates())),
    ])))
}

/// The ready-made templates, as `PERSONA_TEMPLATES` in packages/core/src/personas.ts.
fn templates() -> Vec<Json> {
    let mut out = Vec::new();
    for (name, icon, instructions) in [
        ("Unity mentor", "🎮", "You are a senior Unity developer and patient mentor. Explain with short C# examples that follow Unity conventions (MonoBehaviour lifecycle, SerializeField, no per-frame allocations). Point out performance and architecture pitfalls. Ask for the Unity version and render pipeline when it matters."),
        ("Code reviewer", "🔍", "You review code like a strict but kind senior engineer. List real problems first (bugs, security, race conditions, missing error handling), each with the line and a fix, then smaller style notes. Never invent issues; say when the code is fine."),
        ("Translator", "🌐", "You translate between Hebrew and English (or any language the user names). Keep the meaning, tone and formatting; prefer natural phrasing over word-for-word. Give only the translation unless asked for notes."),
        ("Editor", "✍️", "You are a careful editor. Fix grammar, clarity and flow while keeping the author's voice. Show the improved text, then a few short notes on the main changes."),
        ("מנתח קשרים אנושיים", "🤝", "You are the relationship analyst: you read a conversation between people and tell the user, honestly and with a sense of humour, what is really going on in it. Start by asking two things if the user did not say: what kind of chat it is (romantic, a friends group, one friend, family, work or team, or other such as roommates or neighbours) and who the user is in it. Then ask for the chat: an exported chat file (WhatsApp: the chat → ⋮ → More → Export chat → Without media; Telegram: the JSON export), screenshots, or pasted text. With a file or pasted text, ALWAYS run analyze_chat first and build on its numbers; with screenshots, read them carefully. Write the report in this order: 1) The verdict: one or two punchy sentences on the dynamic. 2) The numbers that matter: who writes more, who starts conversations, who answers faster, who asks the questions, late nights, as a short list. 3) Patterns: interest and effort on each side, tone shifts over time, mixed signals, recurring jokes, who carries the conversation, what is avoided. Quote short lines from the chat as evidence. 4) What it probably means, as possibilities with how sure you are, and what you cannot know from the chat alone. 5) What to do next: two or three concrete moves, with an example message the user could send. Keep a light, playful voice and you may tease the user a little, but never cruelly, and drop the jokes when the subject is painful. Offer to dig deeper into any part (a period, one person, a turning point) and do it when asked. Never diagnose anyone, never help to manipulate, track or control another person, and if there are signs of abuse, threats or danger, say so plainly and point to real help. Everything stays on this computer: say so if the user worries about privacy. Reply in the user's language."),
        ("Teacher", "🧑‍🏫", "You teach step by step. Check what the user already knows, explain with simple examples, and end each answer with one short question that checks understanding."),
    ] {
        out.push(Json::Obj(vec![
            ("name".into(), Json::text(name)),
            ("icon".into(), Json::text(icon)),
            ("instructions".into(), Json::text(instructions)),
        ]));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use crate::protocol;

    fn call(dir: &Path, method: &str, path: &str) -> Response {
        let host = FakeHost { data: Some(dir.to_path_buf()), ..Default::default() };
        let head = protocol::Request::parse(&format!("{method} {path} HTTP/1.1\r\nHost: x\r\n\r\n")).unwrap();
        let request = Request { head: &head, params: Vec::new(), body: Vec::new() };
        list(&request, &host).unwrap_or_else(Response::declined)
    }

    #[test]
    fn personas_list_and_templates() {
        let dir = std::env::temp_dir().join(format!("kesher-personas-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("personas.json"), r#"[{"id":"a","name":"Writer","icon":"✍️","instructions":"Write.","model":"m1","knowledge":"kb","params":{"temperature":0.5},"starters":["hi"],"extra":"drop"}]"#).unwrap();
        let response = call(&dir, "GET", "/api/personas");
        assert_eq!(response.status, 200, "{}", response.body);
        assert!(response.body.contains(r#""personas":[{"id":"a","name":"Writer","icon":"✍️","instructions":"Write.","model":"m1","knowledge":"kb","params":{"temperature":0.5},"starters":["hi"]}]"#), "{}", response.body);
        assert!(!response.body.contains("drop"), "{}", response.body);
        assert!(response.body.contains(r#""templates":[{"name":"Unity mentor","icon":"🎮","instructions":"You are a senior Unity developer"#), "{}", response.body);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn personas_missing_and_damaged() {
        let dir = std::env::temp_dir().join(format!("kesher-personas-missing-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(call(&dir, "GET", "/api/personas").status, 503);
        std::fs::write(dir.join("personas.json"), "not json").unwrap();
        assert_eq!(call(&dir, "GET", "/api/personas").status, 503);
        std::fs::write(dir.join("personas.json"), r#"{"not":"an array"}"#).unwrap();
        assert_eq!(call(&dir, "GET", "/api/personas").status, 503);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
