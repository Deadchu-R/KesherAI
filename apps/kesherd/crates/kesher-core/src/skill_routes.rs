//! `/api/skills…` (routes/skills.ts): list, read, write, install from GitHub and delete. Installing and deleting are for
//! this computer only. Library only: nothing mounts it. The disk and the network are the store's [`Host`].
//!
//! `POST /api/skills` here is the app's "write a skill". kesherd's route of the same name is the record list the app
//! asks for (`{ roots }`): this one must not be mounted or forwarded over it.

use crate::json::Value;
use crate::mcp::Caller;
use crate::providers::local::percent_decode;
use crate::skill_store::{Host, Listed, SkillStore};

const LOCAL_ONLY: &str = "Skills can be installed only on this computer.";
/// The store's refusal of a name with nothing in it.
const NO_NAME: &str = "Give the skill a name.";

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, text: impl Into<String>) -> (u16, Value) {
    (status, object(vec![("error", Value::Str(text.into()))]))
}

/// A listed skill as the page gets it: without its folder.
fn public(listed: &Listed) -> Value {
    match listed.to_value() {
        Value::Obj(mut members) => {
            members.retain(|(k, _)| k != "dir");
            Value::Obj(members)
        }
        other => other,
    }
}

/// A member of the body to be saved: missing and null are "", anything but a text is refused as the TypeScript's
/// `.trim()` of it fails.
fn member<'a>(body: &'a Value, key: &str) -> Result<&'a str, String> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(""),
        Some(Value::Str(s)) => Ok(s),
        Some(_) => Err(format!("input.{key}.trim is not a function")),
    }
}

fn read_one<H: Host>(store: &mut SkillStore<H>, name: &str) -> (u16, Value) {
    let Some(listed) = store.list(None).into_iter().find(|l| l.skill.name == name) else { return error(404, "Skill not found") };
    match store.load_body(&listed.skill) {
        Ok(body) => {
            let mut out = public(&listed);
            if let Value::Obj(members) = &mut out {
                members.push(("body".to_string(), Value::Str(body)));
            }
            (200, out)
        }
        // A handler that throws, as Fastify answers it.
        Err(e) => (500, object(vec![("statusCode", Value::number(500.0)), ("error", Value::text("Internal Server Error")), ("message", Value::Str(e))])),
    }
}

/// The members are looked at in the TypeScript's order: the name, then the description, then the body. A save with an
/// empty description only ever answers the store's refusal, so it writes nothing.
fn save<H: Host>(store: &mut SkillStore<H>, body: &Value) -> Result<(), String> {
    let name = member(body, "name")?;
    let refusal = |store: &mut SkillStore<H>, description| store.save(name, description, "").map(drop);
    let description = match member(body, "description") {
        Ok(description) if !kesher_base::js::trim(description).is_empty() => description,
        Ok(description) => return refusal(store, description),
        Err(wrong) => {
            return match refusal(store, "") {
                // The name is refused first.
                Err(why) if why == NO_NAME => Err(why),
                _ => Err(wrong),
            };
        }
    };
    let text = match member(body, "body") {
        Ok(text) => text,
        Err(wrong) => {
            return match refusal(store, "") {
                Err(why) if why == NO_NAME => Err(why),
                _ => Err(wrong),
            };
        }
    };
    store.save(name, description, text).map(drop)
}

fn install<H: Host>(store: &mut SkillStore<H>, body: &Value) -> (u16, Value) {
    let source = match body.get("source") {
        None | Some(Value::Null) => String::new(),
        Some(v) => crate::js_coerce::string(v),
    };
    match store.install(&source) {
        Ok(names) => (200, object(vec![("installed", Value::Arr(names.into_iter().map(Value::Str).collect()))])),
        Err(e) => error(400, e),
    }
}

/// Answers a route of this module, or `None` for one it does not serve. `target` is the path with its query. The caller
/// leaves the module out when the skills feature is off.
pub fn handle<H: Host>(store: &mut SkillStore<H>, caller: Caller, method: &str, target: &str, body: &Value) -> Option<(u16, Value)> {
    let path = target.split_once('?').map_or(target, |(path, _)| path);
    let parts: Vec<&str> = path.strip_prefix("/api/")?.split('/').collect();
    Some(match (method, parts.as_slice()) {
        ("GET", ["skills"]) => (200, Value::Arr(store.list(None).iter().map(public).collect())),
        ("GET", ["skills", name]) => read_one(store, &percent_decode(name)),
        ("POST", ["skills"]) => match save(store, body) {
            Ok(()) => (200, object(vec![("ok", Value::Bool(true))])),
            Err(e) => error(400, e),
        },
        ("POST", ["skills", "install"]) | ("DELETE", ["skills", _]) if !caller.local => error(403, LOCAL_ONLY),
        ("POST", ["skills", "install"]) => install(store, body),
        ("DELETE", ["skills", name]) => match store.remove(&percent_decode(name)) {
            Ok(()) => (200, object(vec![("ok", Value::Bool(true))])),
            Err(e) => error(404, e),
        },
        _ => return None,
    })
}
