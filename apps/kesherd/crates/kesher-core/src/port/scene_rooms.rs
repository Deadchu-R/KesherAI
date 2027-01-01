//! The live rooms of open scenes (K44), for packages/core/src/scene-rooms.ts, scene-edits.ts and scene-holder.ts; change
//! both sides together. Unlike the other `/store` routes nothing is a file: this is the one holder of the state while the
//! app asks here, for the owner's and the guests' routes alike. The app decides who asks, hashes the room's key, names
//! the member, limits a guest's beats and takes out what a lock holds; nothing here is a path.

use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::BuildHasher;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::hash::sha256;
use crate::api::{Host, Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/store/rooms", handle: |req, host| change(req, host).unwrap_or_else(Response::declined) }];

const MAX_MEMBERS: usize = 12;
const MAX_GUESTS: usize = 6;
const MAX_ROOMS: usize = 50;
const STALE_MS: f64 = 6000.0;
const DRAG_TTL_MS: f64 = 5000.0;
const OPS_PER_CALL: usize = 50;
const PROPS_PER_ROOM: usize = 2000;
const EDIT_ROOMS: usize = 50;
const COLOURS: [&str; 12] = ["#ff6b6b", "#4dabf7", "#69db7c", "#ffd43b", "#da77f2", "#ff922b", "#3bc9db", "#f783ac", "#a9e34b", "#9775fa", "#20c997", "#e599f7"];

fn obj(members: Vec<(&str, Json)>) -> Json {
    Json::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The first `n` UTF-16 units, as JavaScript's `slice` cuts.
fn head(text: &str, n: usize) -> String {
    String::from_utf16_lossy(&text.encode_utf16().take(n).collect::<Vec<_>>())
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

struct Member {
    id: String,
    name: String,
    colour: &'static str,
    camera: Option<Json>,
    selection: Vec<String>,
    seen: f64,
    guest: bool,
}

struct Drag {
    object: String,
    holder: String,
    colour: &'static str,
    expires_at: f64,
    member: String,
}

impl Drag {
    /// The lock as everyone sees it: without the member's id.
    fn shown(&self) -> Json {
        obj(vec![("object", Json::text(&self.object)), ("holder", Json::text(&self.holder)), ("colour", Json::text(self.colour)), ("expiresAt", Json::number(self.expires_at))])
    }
}

struct Prop {
    object: String,
    property: String,
    rev: u64,
    edit: Json,
}

/// One scene's registers and drag locks; the writes are in revision order.
#[derive(Default)]
struct Edits {
    key: String,
    props: Vec<Prop>,
    drags: Vec<Drag>,
    used: f64,
}

impl Edits {
    fn sweep(&mut self, now: f64) {
        self.drags.retain(|d| d.expires_at > now);
    }

    fn drag(&self, object: &str) -> Option<&Drag> {
        self.drags.iter().find(|d| d.object == object)
    }

    /// Takes or renews a lock, in the place the object's lock already has.
    fn hold(&mut self, lock: Drag) {
        match self.drags.iter_mut().find(|d| d.object == lock.object) {
            Some(old) => *old = lock,
            None => self.drags.push(lock),
        }
    }
}

/// Who a write or a drag lock is shown as.
struct Who {
    name: String,
    colour: &'static str,
    guest: bool,
}

/// The rooms of one app.
#[derive(Default)]
pub(crate) struct Rooms {
    salt: String,
    rooms: Vec<(String, Vec<Member>)>,
    edits: Vec<Edits>,
    rev: u64,
}

/// An object id the app accepts.
fn object_id(text: &str) -> bool {
    !text.is_empty() && units(text) <= 300 && !text.chars().any(|c| c < ' ' || c == '\u{7f}')
}

fn property_name(text: &str) -> bool {
    let mut bytes = text.bytes();
    text.len() <= 40 && bytes.next().is_some_and(|b| b.is_ascii_alphabetic()) && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.')
}

fn finite(value: &Json) -> bool {
    value.as_f64().is_some_and(f64::is_finite)
}

/// One write, checked: the object, the property and the value.
fn clean_op(op: &Json) -> Option<(&str, &str, &Json)> {
    let object = op.get("object")?.as_str().filter(|o| object_id(o))?;
    let property = op.get("property")?.as_str().filter(|p| property_name(p))?;
    let value = op.get("value")?;
    let ok = match value {
        Json::Num(_) => finite(value),
        Json::Bool(_) => true,
        Json::Str(s) => units(s) <= 500,
        Json::Arr(list) => !list.is_empty() && list.len() <= 16 && list.iter().all(finite),
        _ => false,
    };
    ok.then_some((object, property, value))
}

/// A camera as the app keeps it: two points and a field of view, each within its limits.
fn camera(value: &Json) -> Option<Json> {
    let number = |v: &Json, low: f64, high: f64| v.as_f64().filter(|x| x.is_finite()).map(|x| x.clamp(low, high));
    let point = |key: &str| match value.get(key)? {
        Json::Arr(list) if list.len() == 3 => list.iter().map(|x| number(x, -1e6, 1e6).map(Json::number)).collect::<Option<Vec<_>>>().map(Json::Arr),
        _ => None,
    };
    Some(obj(vec![("p", point("p")?), ("t", point("t")?), ("fov", Json::number(number(value.get("fov")?, 1.0, 179.0)?))]))
}

impl Rooms {
    /// Rooms whose shown member ids are made with `salt` (random for each run).
    pub(crate) fn salted(salt: String) -> Self {
        Self { salt, ..Self::default() }
    }

    fn members(&mut self, room: &str) -> Option<&mut Vec<Member>> {
        self.rooms.iter_mut().find(|(k, _)| k == room).map(|(_, m)| m)
    }

    fn sweep(&mut self, now: f64) {
        for (_, members) in &mut self.rooms {
            members.retain(|m| now - m.seen <= STALE_MS);
        }
        self.rooms.retain(|(_, m)| !m.is_empty());
    }

    /// The room's registers, made (in place of the one used longest ago) when there are none.
    fn edits_of(&mut self, room: &str, now: f64) -> &mut Edits {
        let at = self.edits.iter().position(|e| e.key == room).unwrap_or_else(|| {
            if self.edits.len() >= EDIT_ROOMS {
                if let Some(oldest) = (0..self.edits.len()).min_by(|&a, &b| self.edits[a].used.total_cmp(&self.edits[b].used)) {
                    self.edits.remove(oldest);
                }
            }
            self.edits.push(Edits { key: room.to_string(), ..Edits::default() });
            self.edits.len() - 1
        });
        let edits = &mut self.edits[at];
        edits.used = now;
        edits
    }

    fn drags(&mut self, room: &str, now: f64) -> Json {
        let Some(edits) = self.edits.iter_mut().find(|e| e.key == room) else { return Json::Arr(Vec::new()) };
        edits.sweep(now);
        Json::Arr(edits.drags.iter().map(Drag::shown).collect())
    }

    /// Lets go of a member's drag locks in a room: the named objects, or all of them.
    fn release(&mut self, room: &str, member: &str, objects: Option<&[&str]>) {
        if let Some(edits) = self.edits.iter_mut().find(|e| e.key == room) {
            edits.drags.retain(|d| d.member != member || objects.is_some_and(|o| !o.contains(&d.object.as_str())));
        }
    }

    fn leave(&mut self, room: &str, member: &str) {
        self.release(room, member, None);
        if let Some(members) = self.members(room) {
            members.retain(|m| m.id != member);
        }
        self.rooms.retain(|(_, m)| !m.is_empty());
    }

    /// Takes a device (members are `<device>:<tab>`) out of every room at once.
    fn kick(&mut self, device: &str) {
        let prefix = format!("{device}:");
        for edits in &mut self.edits {
            edits.drags.retain(|d| !d.member.starts_with(&prefix));
        }
        for (_, members) in &mut self.rooms {
            members.retain(|m| !m.id.starts_with(&prefix));
        }
        self.rooms.retain(|(_, m)| !m.is_empty());
    }

    fn opaque(&self, room: &str, member: &str) -> String {
        head(&sha256(format!("{}|{room}|{member}", self.salt).as_bytes()), 16)
    }

    /// A member's beat: the others there now and whether they just came, or why not.
    fn beat(&mut self, room: &str, member: &str, name: &str, data: &Json, role: Option<&str>, now: f64) -> Result<(Json, bool), (&'static str, String)> {
        let guest = role.is_some();
        self.sweep(now);
        let there = self.members(room);
        // A guest only joins where the owner (or a paired device) already is, and leaves when the last of them does.
        if guest && !there.as_ref().is_some_and(|m| m.iter().any(|m| !m.guest)) {
            self.leave(room, member);
            return Err(("not-open", "Nobody of the project's owner has this scene open now.".into()));
        }
        if there.is_none() {
            if self.rooms.len() >= MAX_ROOMS {
                return Err(("rooms", "Too many scenes are shared at once.".into()));
            }
            self.rooms.push((room.to_string(), Vec::new()));
        }
        let at = self.rooms.iter().position(|(k, _)| k == room).unwrap_or(0);
        let members = &mut self.rooms[at].1;
        let joined = !members.iter().any(|m| m.id == member);
        if joined && guest && members.iter().filter(|m| m.guest).count() >= MAX_GUESTS {
            return Err(("full", format!("At most {MAX_GUESTS} guests in one scene.")));
        }
        if joined && members.len() >= MAX_MEMBERS {
            // The owner's own device always gets a seat: the guest who came last makes room.
            match members.iter().rposition(|m| m.guest).filter(|_| !guest) {
                Some(last) => members.remove(last),
                None => return Err(("full", format!("At most {MAX_MEMBERS} people in one scene."))),
            };
        }
        // A read guest sees and is seen, but does not choose anything for the others to see.
        let selection = match data.get("selection") {
            Some(Json::Arr(list)) if role != Some("read") => list.iter().filter_map(Json::as_str).take(50).map(|s| head(s, 300)).collect(),
            _ => Vec::new(),
        };
        let kept = members.iter().find(|m| m.id == member).map(|m| m.colour);
        let taken: Vec<&str> = members.iter().filter(|m| m.id != member).map(|m| m.colour).collect();
        let colour = kept.or_else(|| COLOURS.into_iter().find(|c| !taken.contains(c))).unwrap_or(COLOURS[members.len() % COLOURS.len()]);
        let next = Member { id: member.to_string(), name: head(name, 60), colour, camera: data.get("camera").and_then(camera), selection, seen: now, guest };
        match members.iter_mut().find(|m| m.id == member) {
            Some(old) => *old = next,
            None => members.push(next),
        }
        let others = self.rooms[at].1.iter().filter(|m| m.id != member).map(|m| {
            let mut shown = vec![("name", Json::text(&m.name)), ("colour", Json::text(m.colour))];
            if let Some(camera) = &m.camera {
                shown.push(("camera", camera.clone()));
            }
            shown.push(("selection", Json::Arr(m.selection.iter().map(Json::text).collect())));
            shown.push(("id", Json::text(self.opaque(room, &m.id))));
            if m.guest {
                shown.push(("guest", Json::Bool(true)));
            }
            obj(shown)
        });
        Ok((Json::Arr(others.collect()), joined))
    }

    fn who(&mut self, room: &str, member: &str, now: f64) -> Option<Who> {
        self.sweep(now);
        self.members(room)?.iter().find(|m| m.id == member).map(|m| Who { name: m.name.clone(), colour: m.colour, guest: m.guest })
    }

    /// Takes or renews a drag lock without writing; the HTTP status and body the app answers.
    fn grab(&mut self, room: &str, member: &str, who: &Who, object: &str, now: f64) -> (u16, Json) {
        if !object_id(object) {
            return (400, obj(vec![("error", Json::text("the object id is not allowed"))]));
        }
        let edits = self.edits_of(room, now);
        edits.sweep(now);
        if let Some(held) = edits.drag(object).filter(|d| d.member != member) {
            let body = vec![
                ("error", Json::text(format!("{} is moving it.", held.holder))),
                ("code", Json::text("clash")),
                ("ok", Json::Bool(false)),
                ("heldBy", Json::text(&held.holder)),
                ("colour", Json::text(held.colour)),
                ("expiresAt", Json::number(held.expires_at)),
            ];
            return (409, obj(body));
        }
        let lock = Drag { object: object.to_string(), holder: who.name.clone(), colour: who.colour, expires_at: now + DRAG_TTL_MS, member: member.to_string() };
        let shown = lock.shown();
        edits.hold(lock);
        (200, obj(vec![("lock", shown), ("drags", self.drags(room, now))]))
    }

    /// A member's writes: the latest accepted write of a property wins; an object someone else drags is a clash.
    fn apply(&mut self, room: &str, member: &str, who: &Who, ops: &Json, drag: bool, now: f64) -> Vec<(&'static str, Json)> {
        let mut rev = self.rev;
        let edits = self.edits_of(room, now);
        edits.sweep(now);
        let list: &[Json] = match ops {
            Json::Arr(list) => list,
            _ => &[],
        };
        let (mut accepted, mut clashes) = (Vec::new(), Vec::new());
        let mut rejected = list.len().saturating_sub(OPS_PER_CALL);
        for raw in list.iter().take(OPS_PER_CALL) {
            let Some((object, property, value)) = clean_op(raw) else {
                rejected += 1;
                continue;
            };
            if let Some(held) = edits.drag(object).filter(|d| d.member != member) {
                clashes.push(obj(vec![("object", Json::text(object)), ("heldBy", Json::text(&held.holder))]));
                continue;
            }
            let at = edits.props.iter().position(|p| p.object == object && p.property == property);
            if at.is_none() && edits.props.len() >= PROPS_PER_ROOM {
                rejected += 1;
                continue;
            }
            if drag {
                edits.hold(Drag { object: object.to_string(), holder: who.name.clone(), colour: who.colour, expires_at: now + DRAG_TTL_MS, member: member.to_string() });
            }
            rev += 1;
            let edit = obj(vec![("object", Json::text(object)), ("property", Json::text(property)), ("value", value.clone()), ("rev", Json::number(rev as f64)), ("author", Json::text(&who.name)), ("at", Json::number(now))]);
            if let Some(i) = at {
                edits.props.remove(i);
            }
            edits.props.push(Prop { object: object.to_string(), property: property.to_string(), rev, edit: edit.clone() });
            accepted.push(edit);
        }
        self.rev = rev;
        vec![("accepted", Json::Arr(accepted)), ("clashes", Json::Arr(clashes)), ("rejected", Json::number(rejected as f64)), ("rev", Json::number(rev as f64))]
    }

    /// The accepted writes after a revision, the latest of each property.
    fn since(&self, room: &str, after: f64) -> Json {
        let props = self.edits.iter().find(|e| e.key == room).map_or(&[][..], |e| &e.props);
        Json::Arr(props.iter().filter(|p| p.rev as f64 > after).map(|p| p.edit.clone()).collect())
    }

    /// The owner's edit route: its HTTP status and body.
    fn edit(&mut self, room: &str, member: &str, body: &Json, now: f64) -> (u16, Json) {
        let refused = |status: u16, members: Vec<(&str, Json)>| (status, obj(members));
        let Some(who) = self.who(room, member, now) else {
            return refused(409, vec![("error", Json::text("Open the scene first (no beat from this tab).")), ("code", Json::text("not-in-room"))]);
        };
        if who.guest {
            return refused(403, vec![("error", Json::text("Guests look and follow only."))]);
        }
        if let Some(object) = body.get("grab").and_then(Json::as_str) {
            return self.grab(room, member, &who, object, now);
        }
        let drag = body.get("drag") == Some(&Json::Bool(true));
        let mut answer = match body.get("ops") {
            Some(ops) => self.apply(room, member, &who, ops, drag, now),
            None => vec![("accepted", Json::Arr(Vec::new())), ("clashes", Json::Arr(Vec::new())), ("rejected", Json::number(0.0)), ("rev", Json::number(self.rev as f64))],
        };
        match body.get("release") {
            Some(Json::Bool(true)) => self.release(room, member, None),
            Some(Json::Arr(list)) => {
                let objects: Vec<&str> = list.iter().filter_map(Json::as_str).take(50).collect();
                self.release(room, member, Some(&objects));
            }
            _ => {}
        }
        answer.push(("drags", self.drags(room, now)));
        refused(200, answer)
    }

    /// Whether someone who is not a guest is in the room.
    fn open(&mut self, room: &str, now: f64) -> bool {
        self.sweep(now);
        self.members(room).is_some_and(|m| m.iter().any(|m| !m.guest))
    }

    /// One command of the app.
    pub(crate) fn command(&mut self, body: &Json, now: f64) -> Option<Json> {
        let text = |k: &str| body.get(k).and_then(Json::as_str);
        let op = text("op")?;
        // What the app has already seen: a kesherd started again goes on from there, so pages miss no write.
        if let Some(after) = body.get("after").and_then(Json::as_f64) {
            self.rev = self.rev.max(after as u64);
        }
        if op == "kick" {
            self.kick(text("device").filter(|d| !d.is_empty() && !d.contains(':'))?);
            return Some(obj(vec![("ok", Json::Bool(true))]));
        }
        if op == "open" {
            let Some(Json::Arr(list)) = body.get("rooms") else { return None };
            let open = list.iter().map(|room| Json::Bool(room.as_str().is_some_and(|r| self.open(r, now)))).collect();
            return Some(obj(vec![("open", Json::Arr(open))]));
        }
        let room = text("room").filter(|r| r.len() == 32 && r.bytes().all(|b| b.is_ascii_hexdigit()))?;
        let member = text("member").filter(|m| m.len() <= 200)?;
        match op {
            "beat" => {
                let role = text("guest");
                if body.get("guest").is_some() && !matches!(role, Some("read" | "edit")) {
                    return None;
                }
                Some(match self.beat(room, member, text("name")?, body, role, now) {
                    Err((code, error)) => obj(vec![("error", Json::text(error)), ("code", Json::text(code))]),
                    Ok((others, joined)) => {
                        let mut answer = vec![("others", others), ("joined", Json::Bool(joined)), ("drags", self.drags(room, now))];
                        if let Some(after) = body.get("since").and_then(Json::as_f64) {
                            answer.push(("edits", self.since(room, after)));
                            answer.push(("rev", Json::number(self.rev as f64)));
                        }
                        obj(answer)
                    }
                })
            }
            "edit" => {
                let (status, answer) = self.edit(room, member, body, now);
                Some(obj(vec![("status", Json::number(f64::from(status))), ("body", answer)]))
            }
            "leave" => {
                self.leave(room, member);
                Some(obj(vec![("ok", Json::Bool(true))]))
            }
            _ => None,
        }
    }
}

/// The rooms of each app (its data folder), for as long as kesherd runs.
fn all() -> MutexGuard<'static, HashMap<PathBuf, Rooms>> {
    static ALL: OnceLock<Mutex<HashMap<PathBuf, Rooms>>> = OnceLock::new();
    ALL.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner)
}

/// `{"op": "beat"|"edit"|"leave"|"kick", …}` (packages/core/src/scene-holder.ts).
fn change(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let body = req.json()?;
    let data = host.data_dir()?.to_path_buf();
    let mut all = all();
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_millis() as f64;
    let rooms = match all.get_mut(&data) {
        Some(rooms) => rooms,
        None => {
            // New on each start, so a member's shown id says nothing outside this run and this room.
            // The hasher's keys are the system's randomness.
            let salt = format!("{:016x}{:016x}", RandomState::new().hash_one(1), RandomState::new().hash_one(2));
            all.entry(data).or_insert(Rooms { salt, ..Rooms::default() })
        }
    };
    Some(Response::ok(&rooms.command(&body, now)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOM: &str = "0123456789abcdef0123456789abcdef";

    fn send(rooms: &mut Rooms, body: &str, now: f64) -> String {
        rooms.command(&Json::parse(&body.replace("ROOM", ROOM)).expect(body), now).map_or_else(|| "declined".into(), |a| a.write())
    }

    #[test]
    fn a_guest_joins_only_where_the_owner_is_and_leaves_with_them() {
        let mut rooms = Rooms::default();
        let guest = r#"{"op":"beat","room":"ROOM","member":"g:1","name":"Noa","guest":"read","selection":["a"]}"#;
        assert!(send(&mut rooms, guest, 0.0).contains(r#""code":"not-open""#));
        send(&mut rooms, r#"{"op":"beat","room":"ROOM","member":"pc:1","name":"PC"}"#, 0.0);
        assert!(send(&mut rooms, guest, 1.0).contains(r#""joined":true"#));
        assert_eq!(send(&mut rooms, r#"{"op":"open","rooms":["ROOM","x"]}"#, 1.0), r#"{"open":[true,false]}"#);
        let seen = send(&mut rooms, r#"{"op":"beat","room":"ROOM","member":"pc:1","name":"PC"}"#, 2.0);
        assert!(seen.contains(r#""selection":[]"#) && seen.contains(r#""guest":true"#) && !seen.contains("g:1"), "{seen}");
        assert!(send(&mut rooms, r#"{"op":"edit","room":"ROOM","member":"g:1","ops":[]}"#, 3.0).contains(r#""status":403"#));
        assert!(send(&mut rooms, guest, STALE_MS + 100.0).contains(r#""code":"not-open""#));
        assert!(rooms.rooms.is_empty());
    }

    #[test]
    fn a_dragged_object_is_its_members_until_they_go() {
        let mut rooms = Rooms::default();
        for member in ["pc:1", "d2:1"] {
            send(&mut rooms, &format!(r#"{{"op":"beat","room":"ROOM","member":"{member}","name":"{member}"}}"#), 0.0);
        }
        let write = |member: &str| format!(r#"{{"op":"edit","room":"ROOM","member":"{member}","ops":[{{"object":"Crate","property":"position","value":[1,2,3]}},null],"drag":true}}"#);
        assert!(send(&mut rooms, &write("d2:1"), 1.0).contains(r#""rejected":1,"rev":1"#));
        assert!(send(&mut rooms, &write("pc:1"), 2.0).contains(r#""clashes":[{"object":"Crate","heldBy":"d2:1"}]"#));
        send(&mut rooms, r#"{"op":"kick","device":"d2"}"#, 3.0);
        assert!(send(&mut rooms, &write("pc:1"), 4.0).contains(r#""rev":2"#));
        assert_eq!(send(&mut rooms, r#"{"op":"leave","room":"../x","member":"pc:1"}"#, 5.0), "declined");
        // A kesherd started again goes on from the revision the app has seen.
        let mut again = Rooms::default();
        send(&mut again, r#"{"op":"beat","room":"ROOM","member":"pc:1","name":"PC","after":7}"#, 0.0);
        assert!(send(&mut again, &write("pc:1"), 1.0).contains(r#""rev":8"#));
    }
}
