//! What the app says about sign-ins (SIGN-04; the app side is packages/core/src/kesherd-signins.ts). One JSON command in,
//! one answer out; `port/connectors_sign_ins.rs` carries them. A token is in an answer only for `changes`, which the app seals. No error
//! repeats what was sent.

use super::tokens::{Holder, SignIn};
use crate::json::Value;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// - `{"op":"hand","signIns":{id: SavedAuth}}`: every sign-in the app has.
/// - `{"op":"changes"}`: what changed here and waits to be sealed (`signIn` null: forget it); `at` says of which
///   sign-in, `spent` the refresh tokens the change used up.
/// - `{"op":"sealed","id","version"}`, `{"op":"signOut","id"}`, `{"op":"stop"}`.
///
/// # Errors
/// Not one of these.
pub fn handle(holder: &Holder, command: &str) -> Result<String, &'static str> {
    const BAD: &str = "not a sign-in command";
    let command = Value::parse(command).ok_or(BAD)?;
    let id = || command.get("id").and_then(Value::as_str).filter(|i| !i.is_empty()).ok_or(BAD);
    let mut answer = vec![("ok", Value::Bool(true))];
    match command.get("op").and_then(Value::as_str).ok_or(BAD)? {
        "hand" => {
            let Some(Value::Obj(all)) = command.get("signIns") else { return Err(BAD) };
            let read: Vec<(&str, SignIn)> = all.iter().filter_map(|(id, v)| Some((id.as_str(), SignIn::from_value(v)?))).collect();
            holder.keep_only(&read.iter().map(|(id, _)| *id).collect::<Vec<_>>());
            read.into_iter().for_each(|(id, sign_in)| holder.hand(id, sign_in));
        }
        "changes" => {
            let changes = holder.changes().into_iter().map(|c| {
                object(vec![
                    ("id", Value::Str(c.id)),
                    ("version", Value::number(c.version as f64)),
                    ("at", c.at.map_or(Value::Null, Value::number)),
                    ("signIn", c.sign_in.map_or(Value::Null, |s| s.to_value())),
                    ("spent", Value::Arr(c.spent.into_iter().map(Value::Str).collect())),
                ])
            });
            answer.push(("changes", Value::Arr(changes.collect())));
        }
        "sealed" => {
            let version = command.get("version").and_then(Value::as_f64).ok_or(BAD)?;
            holder.sealed(id()?, version as u64);
        }
        "signOut" => holder.remove(id()?),
        "stop" => holder.stop(),
        _ => return Err(BAD),
    }
    Ok(object(answer).write())
}
