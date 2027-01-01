//! Invites, joining, who has access, removing and banning (routes/guests.ts): the owner's routes and the invite link's.

use kesher_base::date::iso;
use kesher_base::js;

use crate::appauth::device_keys::DeviceKeys;
use crate::appauth::guards::guest_of;
use crate::json::Value;
use crate::port::{guest_name, lock_command, reserved_guest_name, to_number, Invites, Random};

use super::{bare, error, json, member, num, obj, ok, refuse_guest, s, text_of, Asked, GuestFront, Host, Notice, Reply, SignIn};

const GONE: &str = "This invite link was used already or has ended. Ask for a new one.";
const DEVICE_URL: &str = "https://oauth2.googleapis.com/device/code";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";

fn invites(host: &dyn Host) -> Invites {
    Invites::new(&host.data_dir().join("guest-invites.json"))
}

/// A name no other guest has, so two people never share one label.
fn free_name(devices: &DeviceKeys, name: &str) -> String {
    let taken = |free: &str| devices.list.iter().any(|d| member(d, "name") == Some(&format!("{free} (guest)")));
    let mut free = name.to_string();
    let mut n = 2;
    while taken(&free) {
        free = format!("{name} {n}");
        n += 1;
    }
    free
}

/// The guests of a project: (id, record, edit).
fn people<'a>(devices: &'a DeviceKeys, project: &'a str) -> impl Iterator<Item = (&'a str, &'a Value, bool)> {
    devices.list.iter().filter_map(move |d| {
        let (of, edit) = guest_of(member(d, "scope")?)?;
        (of == project).then_some((member(d, "id")?, d, edit))
    })
}

fn banned_list(host: &mut dyn Host) -> Value {
    Value::Arr(host.guests().banned.iter().map(Value::text).collect())
}

fn google_client_shaped(id: &str, secret: &str) -> bool {
    let word = |t: &str, min: usize, max: usize| (min..=max).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    id.strip_suffix(".apps.googleusercontent.com").is_some_and(|i| word(i, 5, 100)) && word(secret, 10, 100)
}

/// The claims of an ID token (its middle part).
fn claims(token: &str) -> Option<Value> {
    let part = token.split('.').nth(1).filter(|p| !p.is_empty())?;
    let (mut bytes, mut acc, mut bits) = (Vec::new(), 0u32, 0u8);
    for c in part.trim_end_matches('=').bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return None,
        };
        acc = (acc << 6 | u32::from(v)) & 0x3fff;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((acc >> bits) as u8);
        }
    }
    Value::parse(&String::from_utf8(bytes).ok()?)
}

/// Who signed in, or why not yet.
enum Poll {
    Wait,
    Gone,
    Who { email: String, name: String },
}

/// `googlePoll`: the answer comes straight from Google, so its claims are read; the audience and the verified email are
/// checked.
fn google_poll(host: &mut dyn Host, client: &(String, String), device_code: &str) -> Poll {
    let form = [("client_id", client.0.as_str()), ("client_secret", client.1.as_str()), ("code", device_code), ("grant_type", "http://oauth.net/grant_type/device/1.0")];
    let Some((fine, j)) = host.post(TOKEN_URL, &form) else { return Poll::Wait };
    if matches!(member(&j, "error"), Some("authorization_pending" | "slow_down")) {
        return Poll::Wait;
    }
    let who = || {
        let c = claims(member(&j, "id_token").filter(|_| fine)?)?;
        let email = member(&c, "email")?;
        if member(&c, "aud") != Some(&client.0) || c.get("email_verified") != Some(&Value::Bool(true)) || member(&c, "sub").is_none() {
            return None;
        }
        let name = member(&c, "name").unwrap_or_else(|| email.split('@').next().unwrap_or(""));
        Some(Poll::Who { email: email.to_lowercase(), name: name.to_string() })
    };
    who().unwrap_or(Poll::Gone)
}

impl GuestFront {
    pub(super) fn people(&mut self, host: &mut dyn Host, a: &Asked<'_>) -> Option<Reply> {
        Some(match (a.method, a.parts.as_slice()) {
            ("POST", ["api", "projects", id, "invites"]) => invite(host, id, &a.body),
            ("GET", ["api", "projects", id, "guests"]) => self.access(host, id),
            ("DELETE", ["api", "projects", _, "invites", invite_id]) => match invites(host).cancel(invite_id, host.now()) {
                Some(true) => ok(vec![("ok", Value::Bool(true))]),
                Some(false) => error(404, "No such invite."),
                None => error(503, "The invites could not be saved."),
            },
            ("PUT", ["api", "guests", "settings"]) => settings(host, &a.body),
            ("PUT", ["api", "guests", "google"]) => google_client(host, &a.body),
            ("DELETE", ["api", "guests", "banned", email]) => {
                let email = email.to_lowercase();
                host.guests().banned.retain(|e| *e != email);
                host.save();
                ok(vec![("banned", banned_list(host))])
            }
            ("DELETE", ["api", "projects", id, "guests", guest]) => self.remove(host, id, guest, false),
            ("POST", ["api", "projects", id, "guests", guest, "ban"]) => self.remove(host, id, guest, true),
            ("GET", ["api", "join", token]) => what_for(host, token),
            ("POST", ["api", "join", token]) => join(host, token, &a.body),
            ("POST", ["api", "join", token, "google"]) => self.sign_in(host, token, &a.body),
            ("GET", ["api", "guest", "me"]) => {
                let Some(g) = &a.guest else { return Some(refuse_guest()) };
                let limit = host.guests().daily_limit;
                let day = iso(host.now());
                let left = self.quota.left(&g.id, limit, &day[..10]);
                let project = host.project(&g.project_id).map_or_else(String::new, |p| p.name);
                ok(vec![("name", s(bare(&g.name))), ("project", s(project)), ("role", s(g.role())), ("left", num(left)), ("dailyLimit", num(limit))])
            }
            _ => return None,
        })
    }

    fn access(&mut self, host: &mut dyn Host, project: &str) -> Reply {
        if host.project(project).is_none() {
            return error(404, "No such project.");
        }
        let limit = host.guests().daily_limit;
        let day = iso(host.now());
        let list = people(host.devices(), project)
            .map(|(id, d, edit)| {
                let text = |k: &str| d.get(k).cloned().unwrap_or(Value::Null);
                let mut person = vec![
                    ("id", s(id)),
                    ("name", text("name")),
                    ("role", s(if edit { "edit" } else { "read" })),
                    ("joinedAt", text("createdAt")),
                    ("lastSeen", text("lastSeen")),
                    ("left", num(self.quota.left(id, limit, &day[..10]))),
                ];
                if let Some(email) = member(d, "email").filter(|e| !e.is_empty()) {
                    person.push(("email", s(email)));
                }
                obj(person)
            })
            .collect();
        let invited = invites(host).list(project);
        let banned = banned_list(host);
        let g = host.guests();
        let (night, google) = (g.night_alert, g.google.is_some());
        ok(vec![("people", Value::Arr(list)), ("invites", Value::Arr(invited)), ("dailyLimit", num(limit)), ("nightAlert", Value::Bool(night)), ("google", Value::Bool(google)), ("banned", banned)])
    }

    /// Removes a guest (their key stops at once), or bans them too.
    fn remove(&mut self, host: &mut dyn Host, project: &str, guest: &str, ban: bool) -> Reply {
        let found = people(host.devices(), project).find(|(id, _, _)| *id == guest).map(|(_, d, _)| member(d, "email").map(str::to_string));
        let Some(email) = found else { return error(404, "No such guest.") };
        let email = email.filter(|e| !e.is_empty());
        if let (true, Some(e)) = (ban, &email) {
            if !host.guests().banned.contains(e) {
                host.guests().banned.push(e.clone());
            }
        }
        host.devices().remove(guest);
        host.drop_device(guest);
        host.save();
        let now = host.now();
        self.rooms.command(&obj(vec![("op", s("kick")), ("device", s(guest))]), now);
        lock_command(&host.data_dir(), &obj(vec![("op", s("releaseAll")), ("owner", s(guest))]), &|| now);
        if ban {
            ok(vec![("ok", Value::Bool(true)), ("banned", email.map_or(Value::Null, Value::Str))])
        } else {
            ok(vec![("ok", Value::Bool(true))])
        }
    }

    /// Google sign-in for an email invite: "start" gives the code, "check" asks Google at its own pace.
    fn sign_in(&mut self, host: &mut dyn Host, token: &str, body: &Value) -> Reply {
        let client = host.guests().google.clone();
        let now = host.now();
        let invite = invites(host).open(token, now);
        let project = invite.as_ref().and_then(|i| host.project(member(i, "projectId")?));
        let email = invite.as_ref().and_then(|i| member(i, "email")).filter(|e| !e.is_empty()).map(str::to_string);
        let (Some(project), Some(email), Some(client)) = (project, email, client) else { return error(404, GONE) };
        if member(body, "op") == Some("start") {
            return self.sign_in_start(host, token, &client.0);
        }
        let Some(w) = self.sign_ins.get_mut(token).filter(|w| now <= w.expires_at) else { return error(410, "The sign-in code ended. Start again.") };
        let waiting = || ok(vec![("waiting", Value::Bool(true))]);
        // Google's own pace: asking faster than its interval only earns "slow down".
        if now - w.asked < w.interval * 1000.0 {
            return waiting();
        }
        w.asked = now;
        let code = w.device_code.clone();
        let (who_email, who_name) = match google_poll(host, &client, &code) {
            Poll::Wait => return waiting(),
            Poll::Gone => {
                self.sign_ins.remove(token);
                return error(410, "Google did not confirm the sign-in. Start again.");
            }
            Poll::Who { email, name } => (email, name),
        };
        self.sign_ins.remove(token);
        if host.guests().banned.contains(&who_email) {
            return error(403, "This account cannot join.");
        }
        if who_email != email {
            return error(403, format!("You signed in as {who_email}, but this invite is for another account. Start again and pick the invited account."));
        }
        let now = host.now();
        let Some(used) = invites(host).take(token, &who_name, now) else { return error(404, GONE) };
        let (Some(project_id), Some(role)) = (member(&used, "projectId"), member(&used, "role")) else { return error(404, GONE) };
        let shown = guest_name(&who_name);
        let label = if shown.is_empty() || reserved_guest_name(&shown) { "Guest" } else { &shown };
        let name = format!("{} (guest)", free_name(host.devices(), label));
        let key = host.devices().issue(&name, Some(&format!("project:{project_id}:{role}")), Some(&who_email), now as u64);
        host.save();
        joined(host, &format!("{who_name} ({who_email})"), &project.name, role);
        ok(vec![("waiting", Value::Bool(false)), ("key", s(key)), ("project", s(project.name)), ("role", s(role))])
    }

    fn sign_in_start(&mut self, host: &mut dyn Host, token: &str, client_id: &str) -> Reply {
        let Some((fine, j)) = host.post(DEVICE_URL, &[("client_id", client_id), ("scope", "email profile")]) else { return error(502, "fetch failed") };
        let (Some(device_code), Some(user_code)) = (member(&j, "device_code").filter(|_| fine), member(&j, "user_code")) else {
            let why = member(&j, "error").map_or_else(String::new, |e| format!(" ({e})"));
            return error(502, format!("Google refused to start the sign-in{why}. Check the client in Settings."));
        };
        let url = member(&j, "verification_url")
            .filter(|u| matches!(*u, "https://google.com/device" | "https://www.google.com/device"))
            .unwrap_or("https://www.google.com/device");
        let seconds = |k: &str, otherwise: f64| j.get(k).map(to_number).filter(|n| n.is_finite() && *n != 0.0).unwrap_or(otherwise);
        let expires_at = host.now() + seconds("expires_in", 1800.0).min(1800.0) * 1000.0;
        let sign_in = SignIn { device_code: device_code.to_string(), interval: seconds("interval", 5.0).max(5.0), expires_at, asked: 0.0 };
        let now = host.now();
        self.sign_ins.retain(|_, w| now <= w.expires_at);
        self.sign_ins.insert(token.to_string(), sign_in);
        ok(vec![("userCode", s(js::head(user_code, 20))), ("url", s(url)), ("expiresAt", s(iso(expires_at)))])
    }
}

fn invite(host: &mut dyn Host, project: &str, body: &Value) -> Reply {
    if host.project(project).is_none() {
        return error(404, "No such project.");
    }
    let email = member(body, "email").map(|e| js::trim(e).to_lowercase()).filter(|e| !e.is_empty());
    if let Some(e) = &email {
        if host.guests().google.is_none() {
            return error(400, "Set up Google sign-in first (below), so only that account can accept.");
        }
        if host.guests().banned.contains(e) {
            return error(400, "That email is banned. Lift the ban first.");
        }
    }
    let role = match body.get("role") {
        None | Some(Value::Null) => "read".to_string(),
        _ => text_of(body, "role"),
    };
    let hours = body.get("hours").filter(|h| **h != Value::Null).map_or(if email.is_some() { 720.0 } else { 24.0 }, to_number);
    let mut random = Random { token: [0; 32], id: [0; 16] };
    host.random(&mut random.token);
    host.random(&mut random.id);
    let now = host.now();
    match invites(host).create(project, &role, hours, email.as_deref(), &random, now) {
        Ok((token, invite)) => {
            let text = |k: &str| invite.get(k).cloned().unwrap_or(Value::Null);
            let mut answer = vec![("token", s(token)), ("expiresAt", text("expiresAt")), ("role", text("role"))];
            if let Some(e) = member(&invite, "email") {
                answer.push(("email", s(e)));
            }
            ok(answer)
        }
        Err(e) => error(400, e),
    }
}

fn settings(host: &mut dyn Host, body: &Value) -> Reply {
    let limit = body.get("dailyLimit").map(to_number);
    if limit.is_some_and(|n| n.fract() != 0.0 || !(1.0..=10_000.0).contains(&n)) {
        return error(400, "Answers a day: 1 to 10,000.");
    }
    if let Some(n) = limit {
        host.guests().daily_limit = n as u32;
    }
    if let Some(Value::Bool(on)) = body.get("nightAlert") {
        host.guests().night_alert = *on;
    }
    host.save();
    let g = host.guests();
    let (limit, night) = (g.daily_limit, g.night_alert);
    ok(vec![("dailyLimit", num(limit)), ("nightAlert", Value::Bool(night))])
}

fn google_client(host: &mut dyn Host, body: &Value) -> Reply {
    if *body == Value::Null {
        host.guests().google = None;
    } else {
        let trimmed = |k: &str| js::trim(&text_of(body, k)).to_string();
        let (id, secret) = (trimmed("clientId"), trimmed("clientSecret"));
        if !google_client_shaped(&id, &secret) {
            return error(400, "The client ID ends with .apps.googleusercontent.com, and the secret is the client's secret (both from Google Cloud → Credentials).");
        }
        host.guests().google = Some((id, secret));
    }
    host.save();
    let set = host.guests().google.is_some();
    ok(vec![("google", Value::Bool(set))])
}

/// What the link is for, before the guest writes a name.
fn what_for(host: &mut dyn Host, token: &str) -> Reply {
    let now = host.now();
    let Some(i) = invites(host).open(token, now) else { return error(404, GONE) };
    let Some(p) = member(&i, "projectId").and_then(|id| host.project(id)) else { return error(404, GONE) };
    let email = member(&i, "email").filter(|e| !e.is_empty());
    let text = |k: &str| i.get(k).cloned().unwrap_or(Value::Null);
    let mut answer = vec![("project", s(p.name)), ("role", text("role")), ("expiresAt", text("expiresAt")), ("google", Value::Bool(email.is_some()))];
    // An email invite: the address is shown half hidden.
    if let Some(e) = email {
        let hint = e.rfind('@').and_then(|at| {
            let mut local = e[..at].chars();
            let first = local.next()?;
            Some(format!("{first}{}{}", "•".repeat(local.as_str().chars().count().min(8)), &e[at..]))
        });
        answer.push(("emailHint", s(hint.unwrap_or_else(|| e.to_string()))));
    }
    ok(answer)
}

fn joined(host: &mut dyn Host, who: &str, project: &str, role: &str) {
    let (he, en) = if role == "edit" { ("קריאה וכתיבה", "read and write") } else { ("קריאה", "read") };
    let body = host.words(format!("{who} הצטרף לפרויקט \"{project}\" ({he})."), format!("{who} joined the project \"{project}\" ({en})."));
    host.notify(Notice { title: "KesherAI".into(), body, tag: "busts_in_silhouette", priority: None });
}

/// Joins: the guest's own key (given once), and the owner is told.
fn join(host: &mut dyn Host, token: &str, body: &Value) -> Reply {
    let name = guest_name(&text_of(body, "name"));
    if name.is_empty() {
        return error(400, "Write your name.");
    }
    if reserved_guest_name(&name) {
        return error(400, "Choose another name: this one would look like the owner or KesherAI.");
    }
    let now = host.now();
    if invites(host).open(token, now).is_some_and(|i| member(&i, "email").is_some_and(|e| !e.is_empty())) {
        return error(403, "This invite is for one Google account: sign in with Google.");
    }
    let Some(i) = invites(host).take(token, &name, now) else { return error(404, GONE) };
    let (Some(project_id), Some(role)) = (member(&i, "projectId"), member(&i, "role")) else { return error(404, GONE) };
    let Some(p) = host.project(project_id) else { return error(404, GONE) };
    let full = format!("{} (guest)", free_name(host.devices(), &name));
    let key = host.devices().issue(&full, Some(&format!("project:{project_id}:{role}")), None, now as u64);
    host.save();
    joined(host, &name, &p.name, role);
    json(200, obj(vec![("key", s(key)), ("project", s(p.name)), ("role", s(role))]))
}
