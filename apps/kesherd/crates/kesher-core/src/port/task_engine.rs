//! The task engine's routes (docs/KESHERD.md, "The engine's routes"; WORK_PARTS TR8): `/api/task-engine/…` mirrors
//! `/api/task-inbox/…` of packages/core's routes/task-inbox.ts, with its guards, words and statuses. They have their own
//! prefix, so nothing the app asks today changes. With no engine seated (`tasks/engine_api.rs`) each one declines.
//!
//! kesherd cannot check a paired phone's key itself, so the app names whom it verified in [`BY`] (`pc`, or the device's
//! id), never copied from the caller's request. Where the TypeScript route refuses an unverified caller, a request
//! without it is refused here the same way. What the app's route adds around the runner stays in the app: the light and
//! changed-only list, labels, estimates, the pull request of a review, the rate limit of chat code.

use std::sync::atomic::{AtomicBool, Ordering};

use crate::api::{Json, Request, Response};
use crate::tasks::app_link::APP;
use crate::tasks::engine_api::{seated, Call, Engine, Refusal, RunDecision, StepDecision};
use crate::tasks::worktree::valid_branch;

use super::settings::body_of;
use super::{header_text, Route};

/// The header the app names the verified caller in.
pub(crate) const BY: &str = "x-kesher-by";

/// The methods of `TaskEngine` that `routes/task-inbox.ts` does not carry (or carries only as part of an answer), for the
/// app's own code on this computer (docs, "Calls into the engine that are not in routes").
const METHODS: &[&str] = &[
    "addResearchTasks", "agQuotaSummary", "askMessage", "busyNow", "cancelMessage", "chatCodeAdd", "chatCodeCheck", "chatCodeLeases",
    "chatCodeQueue", "chatCodeReoffer", "chatCodeRelease", "chatCodeSubmit", "chatCodeView", "ciFix", "claudeIdle", "cleanForSpace", "coderLog", "coderStep",
    "dispatchLogRows", "dispatchPreview", "dispatchStats", "docFiles", "dropResearch", "executorOpen", "flushCommits", "fromDrive",
    "fromHub", "handToChat", "lastCleanup", "limitsView", "list", "localQueuedCount", "modelNames", "openAsks", "openSteps",
    "quotaMoves", "recheckSensitivity", "recordClaudeQuota", "recordResearch", "recoverForChat", "releaseLocalQueue", "releaseStuckBusy", "repoFolder",
    "researchBacklog", "restoreTask", "runningTask", "savingsPass", "setPriority", "spaceStatus", "start", "startOnClaude",
    "stopAll", "sweepWorktreesOnce", "unskip", "usageLog", "workList",
];

const REASSIGN: [&str; 9] = ["local", "opus", "antigravity", "gemini", "opencode", "ghostcli", "gemini-code", "claude", "codex"];

type Served = Result<Json, Refusal>;
type Handler = fn(&Request<'_>, &dyn Engine) -> Served;

/// The answer of one route: declined with no engine; a refusal with its own status (400 when it has none).
fn served(req: &Request<'_>, handle: Handler) -> Response {
    let Some(engine) = seated() else { return Response::declined() };
    match handle(req, engine.as_ref()) {
        Ok(value) => Response::ok(&value),
        Err(no) => Response::error(if (400..600).contains(&no.code) { no.code } else { 400 }, &no.error),
    }
}

macro_rules! routes {
    ($(($method:literal, $pattern:literal, $handle:expr)),+ $(,)?) => {
        pub(super) static ROUTES: &[Route] = &[$(Route { method: $method, pattern: $pattern, handle: |req, _| served(req, $handle) }),+];
    };
}

routes![
    ("GET", "/api/task-engine", state),
    ("GET", "/api/task-engine/tasks/:id", |req, e| e.call(Call::Task { id: id(req) })),
    ("POST", "/api/task-engine/tasks", add),
    ("GET", "/api/task-engine/tasks/:id/review", review),
    ("POST", "/api/task-engine/tasks/:id/review/:decision", decide),
    ("GET", "/api/task-engine/failures", failures),
    ("POST", "/api/task-engine/sync", sync),
    ("POST", "/api/task-engine/tasks/:id/release", release),
    ("POST", "/api/task-engine/tasks/:id/run", run),
    ("POST", "/api/task-engine/tasks/:id/stop", stop),
    ("POST", "/api/task-engine/tasks/:id/queue", queue),
    ("POST", "/api/task-engine/tasks/:id/unqueue", |req, e| e.call(Call::QueueRemove { id: id(req) })),
    ("POST", "/api/task-engine/tasks/:id/ask", |req, e| e.call(Call::AskRun { id: id(req) })),
    ("POST", "/api/task-engine/run-answer", run_answer),
    ("PUT", "/api/task-engine/tasks/:id/model", set_model),
    ("PUT", "/api/task-engine/tasks/:id/category", set_category),
    ("PUT", "/api/task-engine/tasks/:id/paths", set_paths),
    ("PUT", "/api/task-engine/tasks/:id/only-this", set_only_this),
    ("POST", "/api/task-engine/claude/check", |_, e| check(e, Call::CheckClaude, "Claude Code is not available here.")),
    ("POST", "/api/task-engine/codex/check", |_, e| check(e, Call::CheckCodex, "Codex is not available here.")),
    ("POST", "/api/task-engine/tasks/:id/built", built),
    ("POST", "/api/task-engine/tasks/:id/skip", skip),
    ("POST", "/api/task-engine/tasks/:id/reassign", reassign),
    ("POST", "/api/task-engine/tasks/:id/answer", answer),
    ("GET", "/api/task-engine/step-rules", |_, e| rules(e)),
    ("DELETE", "/api/task-engine/step-rules", remove_rule),
    ("POST", "/api/task-engine/worktree-cleanup", cleanup),
    ("PUT", "/api/task-engine/settings", settings),
    ("POST", "/api/task-engine/call/:name", method),
];

fn no(code: u16, error: &str) -> Refusal {
    Refusal::new(code, error)
}

fn obj(members: Vec<(&str, Json)>) -> Json {
    Json::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn id(req: &Request<'_>) -> String {
    req.param("id").unwrap_or_default().to_string()
}

/// Whom the app verified: `pc` or a device's id; `None` for no header or one that is not such a name.
fn verified_by(req: &Request<'_>) -> Option<String> {
    header_text(req.head, BY).filter(|by| (1..=128).contains(&by.len()) && by.bytes().all(|b| b.is_ascii_graphic()))
}

fn here(req: &Request<'_>) -> bool {
    verified_by(req).as_deref() == Some("pc")
}

fn verified(req: &Request<'_>, words: &str) -> Result<String, Refusal> {
    verified_by(req).ok_or_else(|| no(403, words))
}

/// The body as an object with no name twice; none at all is an empty one.
fn body(req: &Request<'_>) -> Result<Json, Refusal> {
    if req.body.is_empty() {
        return Ok(Json::Obj(Vec::new()));
    }
    body_of(req).ok_or_else(|| no(400, "the body is a JSON object"))
}

fn text<'a>(body: &'a Json, key: &str) -> &'a str {
    body.get(key).and_then(Json::as_str).unwrap_or_default()
}

fn is_true(body: &Json, key: &str) -> bool {
    matches!(body.get(key), Some(Json::Bool(true)))
}

fn query(req: &Request<'_>, name: &str) -> Option<String> {
    req.query(name).ok().flatten()
}

fn number(req: &Request<'_>, name: &str) -> Option<f64> {
    query(req, name).and_then(|v| v.parse::<f64>().ok()).filter(|n| n.is_finite())
}

fn tz(req: &Request<'_>) -> Option<f64> {
    number(req, "tz").filter(|n| n.abs() <= 900.0)
}

fn state(req: &Request<'_>, engine: &dyn Engine) -> Served {
    engine.call(Call::State { here: here(req), tz: tz(req) })
}

/// The "+ Task" form's words, as the app's route passes them.
const FORM: [&str; 8] = ["title", "goal", "executor", "risk", "check", "acceptance", "kind", "priority"];
/// What only the app's own code sends: paths, size and source of a made task, and whether it is held or quiet.
const MADE: [&str; 8] = ["paths", "extraPaths", "maxFiles", "size", "source", "category", "held", "quiet"];

/// Whether a field of the app's own code has the type `TaskEngine.add` gives it.
fn made_fits(key: &str, value: &Json) -> bool {
    match key {
        "paths" | "extraPaths" => matches!(value, Json::Arr(a) if a.iter().all(|v| v.as_str().is_some())),
        "maxFiles" => value.as_f64().is_some(),
        "held" | "quiet" => matches!(value, Json::Bool(_)),
        _ => value.as_str().is_some(),
    }
}

fn add(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let body = body(req)?;
    let mut input: Vec<(&str, Json)> = FORM.iter().map(|k| (*k, Json::text(text(&body, k)))).filter(|(_, v)| v.as_str() != Some("")).collect();
    for key in MADE {
        // A field that narrows or holds a task is never dropped: it is taken as it is, or the add is refused.
        let Some(value) = body.get(key) else { continue };
        if !here(req) {
            return Err(no(403, "Only the app on this computer adds a task with these fields."));
        }
        if !made_fits(key, value) {
            return Err(no(400, &format!("{key} is not as a task takes it.")));
        }
        input.push((key, value.clone()));
    }
    engine.call(Call::Add { input: obj(input) })
}

/// Run. Without `approved` this is a press, "here" only from `pc`. With it the app says an ask was answered by the
/// device it names (the app's `approvedBy`): the same rules as there, and never "here".
fn run(req: &Request<'_>, engine: &dyn Engine) -> Served {
    if !is_true(&body(req)?, "approved") {
        return engine.call(Call::Run { id: id(req), here: here(req) });
    }
    let by = verified(req, "On the phone, Run answers the PC's ask: tap Run on its card.")?;
    // The line's own start and the automatic one are the engine's to decide.
    if by == "queue" || by == "auto" {
        return Err(no(403, "On the phone, Run answers the PC's ask: tap Run on its card."));
    }
    engine.call(Call::RunApproved { id: id(req), by })
}

/// Skip. The note is the app's own reason (a replaced task names its replacement), so only the app may send one.
fn skip(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let note = body(req)?.get("note").and_then(Json::as_str).map(str::to_string);
    if note.is_some() && !here(req) {
        return Err(no(403, "Only the app on this computer words a skip."));
    }
    engine.call(Call::Skip { id: id(req), note })
}

fn review(req: &Request<'_>, engine: &dyn Engine) -> Served {
    engine.call(Call::Review { id: id(req), open_pr: number(req, "openPr") })
}

/// The app checks first that the task takes the answer and merges or closes its pull request.
fn decide(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let by = verified(req, "Only your paired phone or this computer can answer a review.")?;
    let decision = match req.param("decision") {
        Some("approve") => "approved",
        Some("reject") => "rejected",
        Some("changes") => "changes",
        _ => return Err(no(400, "Answer approve, reject or changes.")),
    };
    let body = body(req)?;
    let note = body.get("note").cloned().unwrap_or(Json::Null);
    let pr = body.get("prNumber").and_then(Json::as_f64);
    engine.call(Call::Decide { id: id(req), decision, by, note, pr })?;
    engine.call(Call::Review { id: id(req), open_pr: None })
}

fn failures(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let days = number(req, "days").map(f64::round).filter(|n| *n != 0.0).unwrap_or(7.0);
    engine.call(Call::Failures { days: days.clamp(1.0, 90.0) })
}

fn sync(req: &Request<'_>, engine: &dyn Engine) -> Served {
    engine.call(Call::Sync { fresh: is_true(&body(req)?, "fresh") })?;
    Ok(obj(vec![("ok", Json::Bool(true))]))
}

fn release(req: &Request<'_>, engine: &dyn Engine) -> Served {
    verified(req, "Only your paired phone or this computer can release a task.")?;
    engine.call(Call::Release { id: id(req) })
}

fn stop(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let stopped = engine.call(Call::Stop { id: id(req) })?;
    Ok(obj(vec![("stopped", stopped)]))
}

fn queue(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let by = verified(req, "Only your paired phone or this computer can queue a task.")?;
    engine.call(Call::QueueAdd { id: id(req), by })
}

/// One answer, one ask. A chat agent's message first, as the app does; anything not `allow`, `skip` or `clear` is no.
fn run_answer(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let by = verified(req, "Only your paired phone or this computer can answer.")?;
    let body = body(req)?;
    let request = text(&body, "requestId").to_string();
    let decision = match text(&body, "decision") {
        "allow" => RunDecision::Allow,
        "skip" => RunDecision::Skip,
        "clear" => RunDecision::Clear,
        _ => RunDecision::Deny,
    };
    let message = Call::AnswerMessage { request: request.clone(), allow: decision == RunDecision::Allow, by: by.clone() };
    if engine.call(message)? == Json::Bool(true) {
        return Ok(obj(vec![("ok", Json::Bool(true))]));
    }
    match engine.call(Call::AnswerRun { request, decision, by })? {
        Json::Null => Err(no(410, "That ask has expired or was already answered. Ask again.")),
        task => Ok(task),
    }
}

fn set_model(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let body = body(req)?;
    // The app keeps 80 UTF-16 units.
    let mut units = 0;
    let fits = |c: &char| {
        units += c.len_utf16();
        units <= 80
    };
    let model = text(&body, "model").chars().take_while(fits).collect::<String>();
    engine.call(Call::SetModel { id: id(req), model })
}

fn set_category(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let category = text(&body(req)?, "category").to_string();
    engine.call(Call::SetCategory { id: id(req), category })
}

fn set_paths(req: &Request<'_>, engine: &dyn Engine) -> Served {
    verified(req, "Only on this computer or a paired device.")?;
    let paths = body(req)?.get("paths").cloned().unwrap_or(Json::Null);
    engine.call(Call::SetAllowedPaths { id: id(req), paths })
}

fn set_only_this(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let on = is_true(&body(req)?, "on");
    engine.call(Call::SetOnlyThis { id: id(req), on })
}

fn check(engine: &dyn Engine, call: Call, missing: &str) -> Served {
    match engine.call(call)? {
        Json::Null => Err(no(404, missing)),
        found => Ok(found),
    }
}

fn built(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let note = body(req)?.get("note").and_then(Json::as_str).map(str::to_string);
    engine.call(Call::MarkBuilt { id: id(req), note })
}

fn reassign(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let body = body(req)?;
    let to = REASSIGN.iter().find(|x| **x == text(&body, "to")).ok_or_else(|| no(400, &format!("to is {}.", REASSIGN.join(", "))))?;
    engine.call(Call::Reassign { id: id(req), to, again: matches!(body.get("again"), Some(Json::Bool(true))) })
}

/// A step's card: anything that is not a known word is no.
fn answer(req: &Request<'_>, engine: &dyn Engine) -> Served {
    verified(req, "Only your paired phone or this computer can answer.")?;
    let body = body(req)?;
    let request = text(&body, "requestId").to_string();
    let gone = || no(410, "That step is no longer waiting.");
    let ok = obj(vec![("ok", Json::Bool(true))]);
    let decision = match text(&body, "decision") {
        "edit" => {
            let edited = body.get("edited").cloned().unwrap_or(Json::Null);
            engine.call(Call::EditStep { id: id(req), request, edited })?;
            return Ok(ok);
        }
        "allow" => StepDecision::Allow,
        "allow-always" => StepDecision::AllowAlways,
        "deny-always" => StepDecision::DenyAlways,
        _ => StepDecision::Deny,
    };
    match engine.call(Call::AnswerStep { id: id(req), request, decision }) {
        Ok(Json::Bool(true)) => Ok(ok),
        _ => Err(gone()),
    }
}

fn rules(engine: &dyn Engine) -> Served {
    Ok(obj(vec![("rules", engine.call(Call::StepRules)?)]))
}

fn remove_rule(req: &Request<'_>, engine: &dyn Engine) -> Served {
    verified(req, "Only your paired phone or this computer can change this.")?;
    let key = query(req, "key").unwrap_or_default();
    if key.is_empty() || key.encode_utf16().count() > 120 {
        return Err(no(400, "Which rule?"));
    }
    if engine.call(Call::RemoveStepRule { key })? != Json::Bool(true) {
        return Err(no(404, "There is no such rule."));
    }
    rules(engine)
}

/// One cleanup at a time; dropped when it ends, however it ends.
struct Cleaning;

static CLEANING: AtomicBool = AtomicBool::new(false);

impl Drop for Cleaning {
    fn drop(&mut self) {
        CLEANING.store(false, Ordering::SeqCst);
    }
}

/// A folder's name alone: no paths go back.
fn name_of(path: &str) -> &str {
    path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or_default()
}

fn cleanup(req: &Request<'_>, engine: &dyn Engine) -> Served {
    verified(req, "Only your paired phone or this computer can clean worktrees.")?;
    let dry_run = !matches!(body(req)?.get("remove"), Some(Json::Bool(true)));
    if CLEANING.swap(true, Ordering::SeqCst) {
        return Err(no(409, "A cleanup is already running."));
    }
    let _cleaning = Cleaning;
    let result = engine.call(Call::Cleanup { dry_run })?;
    // Whole paths only to the app on this computer (its own `cleanupForChat`); a device sees names, as in the app.
    let whole = here(req);
    let removed = match result.get("removed") {
        Some(Json::Arr(items)) => items
            .iter()
            .map(|i| {
                let mut out = vec![("name", Json::text(name_of(text(i, "path")))), ("reason", i.get("reason").cloned().unwrap_or(Json::Null))];
                if !text(i, "branch").is_empty() {
                    out.push(("branch", Json::text(text(i, "branch"))));
                }
                if whole {
                    out.push(("path", Json::text(text(i, "path"))));
                }
                obj(out)
            })
            .collect(),
        _ => Vec::new(),
    };
    let take = |k: &str| result.get(k).cloned().unwrap_or(Json::Null);
    Ok(obj(vec![("dryRun", take("dryRun")), ("kept", take("kept")), ("removed", Json::Arr(removed))]))
}

/// Whether any object in the value, however deep, has one name twice.
fn repeats_a_name(value: &Json) -> bool {
    match value {
        Json::Obj(pairs) => pairs.iter().enumerate().any(|(i, (key, inner))| pairs[..i].iter().any(|(k, _)| k == key) || repeats_a_name(inner)),
        Json::Arr(items) => items.iter().any(repeats_a_name),
        _ => false,
    }
}

/// The app sends the settings it has checked and saved (it stays their only writer, and checks their values): on
/// connect and at each change. Here the two rules of its route that guard what a run touches are held again: the
/// project folder changes only from this computer, and the inbox branch is never a main branch.
fn settings(req: &Request<'_>, engine: &dyn Engine) -> Served {
    let copy = body(req)?;
    let Some(settings @ Json::Obj(_)) = copy.get("settings") else { return Err(no(400, "settings is an object")) };
    // Here a name counts the first time it is written, the engine's gates read the last: neither is let through.
    if repeats_a_name(settings) {
        return Err(no(400, "settings names each of its members once"));
    }
    if let Some(branch) = settings.get("branch") {
        let fits = branch.as_str().is_some_and(|b| valid_branch(b) && !b.contains('/') && !["main", "master", "release"].contains(&b));
        if !fits {
            return Err(no(400, "That branch name is not allowed for the inbox."));
        }
    }
    let before = APP.copy();
    if settings.get("repo") != before.as_ref().and_then(|c| c.get("settings")?.get("repo")) && !here(req) {
        return Err(no(403, "The project folder is chosen on the computer."));
    }
    APP.set_copy(copy);
    engine.call(Call::Settings { here: here(req), tz: tz(req) })
}

fn method(req: &Request<'_>, engine: &dyn Engine) -> Served {
    if !here(req) {
        return Err(no(403, "Only the app on this computer calls this."));
    }
    let name = METHODS.iter().find(|m| Some(**m) == req.param("name")).ok_or_else(|| no(404, "no such method"))?;
    engine.call(Call::Method { name, args: body(req)? })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_twice_is_found_at_any_depth() {
        let parsed = |text: &str| Json::parse(text).unwrap();
        for twice in [r#"{"repo":"a","repo":"b"}"#, r#"{"codex":{"enabled":true,"enabled":false}}"#, r#"{"commands":[{"a":1,"a":2}]}"#] {
            assert!(repeats_a_name(&parsed(twice)), "{twice}");
        }
        assert!(!repeats_a_name(&parsed(r#"{"repo":"a","codex":{"repo":"b"},"commands":["a","a"]}"#)));
    }

    #[test]
    fn every_method_the_app_names_may_be_called() {
        let text = include_str!("../../../../../../packages/core/src/kesherd-task-engine.ts");
        for marker in ["this.call", "read<"] {
            for (at, _) in text.match_indices(marker) {
                let Some(open) = text[at..].find("(\"") else { continue };
                let rest = &text[at + open + 2..];
                let name = &rest[..rest.find('"').unwrap_or_default()];
                assert!(METHODS.contains(&name), "{name} is not in METHODS");
            }
        }
    }

    #[test]
    fn only_a_folders_name_goes_back() {
        for (path, name) in [("/home/u/w/task-1", "task-1"), (r"C:\Users\u\w\task-2\", "task-2"), ("task-3", "task-3"), ("", "")] {
            assert_eq!(name_of(path), name);
        }
    }

    #[test]
    fn a_method_with_a_route_of_its_own_is_not_callable_by_name() {
        for name in ["run", "queueAdd", "release", "answer", "answerRun", "answerMessage", "editStep", "removeStepRule", "reviewDecide", "setAllowedPaths", "cleanupForChat", "add", "reassign"] {
            assert!(!METHODS.contains(&name), "{name} would step round its route's guard");
        }
    }
}
