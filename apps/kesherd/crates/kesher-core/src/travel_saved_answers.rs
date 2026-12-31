//! R341: what the saved travel routes answer for `GET`, `POST` and `DELETE /api/travel/saved` (packages/core/src/routes/
//! travel-saved.ts), with the tracking left out (it needs prices from the network). Plain functions over the group's
//! `SavedTravel` store: the parsed body and the path part in, the status and the JSON out. Not mounted: no `Route`
//! entry, nothing in `port/`, `endpoints/`, `guard.rs` or `guard_rules/`; mounting waits for the access review.
//!
//! The `SavedTravel` store keeps the items as `Value`s, so the answers are built from the same values the store
//! returns: a `GET` is `{ "saved": [...] }` with each item as stored, a `POST` is `{ "saved": item }` or
//! `{ "error": ... }`, and a `DELETE` is `{ "ok": true }` or the 404 refusal. The store's own errors (a damaged
//! file) are not answers of the routes, so they come back as `Err` and stay with the caller.

use crate::json::Value;
use crate::travel_saved::SavedTravel;

/// One answer of the saved routes: the status and the JSON body.
#[derive(Debug, PartialEq)]
pub struct Answer {
    /// The HTTP status.
    pub status: u16,
    /// The JSON body.
    pub body: Value,
}

/// `GET /api/travel/saved`: every saved option, newest first.
pub fn get_saved<D: crate::travel_saved::SavedDisk>(saved: &mut SavedTravel<D>) -> Result<Answer, String> {
    Ok(Answer { status: 200, body: Value::Obj(vec![("saved".into(), Value::Arr(saved.all()?))]) })
}

/// `POST /api/travel/saved`: saves the body, or the store's refusal.
pub fn post_saved<D: crate::travel_saved::SavedDisk>(saved: &mut SavedTravel<D>, body: &Value) -> Result<Answer, String> {
    match saved.add(body) {
        Ok(item) => Ok(Answer { status: 200, body: Value::Obj(vec![("saved".into(), item)]) }),
        Err(error) => Ok(Answer { status: 400, body: Value::Obj(vec![("error".into(), Value::text(error))]) }),
    }
}

/// `DELETE /api/travel/saved/:id`: removes the option, or the 404 refusal when it is gone.
pub fn delete_saved<D: crate::travel_saved::SavedDisk>(saved: &mut SavedTravel<D>, id: &str) -> Result<Answer, String> {
    if saved.remove(id)? {
        Ok(Answer { status: 200, body: Value::Obj(vec![("ok".into(), Value::Bool(true))]) })
    } else {
        Ok(Answer { status: 404, body: Value::Obj(vec![("error".into(), Value::text("This saved option is gone."))]) })
    }
}
