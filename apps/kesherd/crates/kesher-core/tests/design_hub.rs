//! SD5.6: the design hub's decisions are the TypeScript's (packages/core/src/design-hub.identity.test.ts writes the
//! fixture; made-up data only). Each answer is compared as written, so the order of the members counts too.

mod same;

use std::path::MAIN_SEPARATOR;

use kesher_core::design_hub::{self as hub, HubFiles};
use kesher_core::json::Value;
use same::{list, num, object, s, text};

const ROOT: &str = "/made-up/site";

/// The made-up site, in memory. Every path outside it is a file, so an escape from the folder would show.
struct Fake {
    files: Vec<String>,
    unreadable: bool,
}

impl Fake {
    fn name(&self, path: &str) -> Option<String> {
        let base = self.resolve_root(ROOT);
        path.strip_prefix(&base)?.strip_prefix(MAIN_SEPARATOR).map(|p| p.replace(MAIN_SEPARATOR, "/"))
    }
}

impl hub::HubFiles for Fake {
    fn resolve_root(&self, root: &str) -> String {
        hub::DiskFiles.resolve_root(root)
    }

    fn is_file(&self, path: &str) -> bool {
        let base = self.resolve_root(ROOT);
        match self.name(path) {
            Some(name) => self.files.contains(&name),
            None => path != base && path != format!("{base}{MAIN_SEPARATOR}js"),
        }
    }

    fn read(&self, path: &str) -> Option<Vec<u8>> {
        (!self.unreadable).then(|| format!("body of {}", self.name(path).expect("inside")).into_bytes())
    }
}

struct Net(Option<u16>);

impl hub::HubNet for Net {
    fn listen(&mut self, host: &str, port: u16) -> Result<Option<u16>, String> {
        assert_eq!((host, port), ("127.0.0.1", 0));
        Ok(self.0)
    }
}

fn constant(name: &str) -> Value {
    match name {
        "HUB_PUBLIC" => s(hub::HUB_PUBLIC),
        "FAKE_VAPID" => s(&hub::fake_vapid()),
        "PC_OPT_IN" => hub::pc_opt_in(),
        "HUB_DEVICE_ID" => s(hub::HUB_DEVICE_ID),
        "HUB_SEED_JS" => s(hub::HUB_SEED_JS),
        "HUB_PUSH_JS" => s(hub::HUB_PUSH_JS),
        "HUB_PUBLIC_ORIGIN" => s(hub::HUB_PUBLIC_ORIGIN),
        "HUB_ORIGIN_JS" => s(hub::HUB_ORIGIN_JS),
        other => panic!("unknown: {other}"),
    }
}

/// The file found, relative to the root as it was given.
fn found(files: &Fake, suffix: &str, path: &str) -> Value {
    let base = files.resolve_root(ROOT);
    // The JavaScript side gives the answer relative to the site, whatever the root's spelling.
    hub::hub_static_file(files, &format!("{ROOT}{suffix}"), path).map_or(Value::Null, |f| s(&f.strip_prefix(&base).expect("inside").trim_start_matches(MAIN_SEPARATOR).replace(MAIN_SEPARATOR, "/")))
}

fn served(reply: hub::HubReply) -> Value {
    let header = |name: &str| reply.headers.iter().find(|h| h.0 == name).map_or(Value::Null, |h| s(h.1));
    object(vec![("status", Value::number(reply.status.into())), ("type", header("content-type")), ("cache", header("cache-control")), ("body", s(std::str::from_utf8(&reply.body).expect("text")))])
}

fn answer(files: &Fake, name: &str, i: &Value) -> Value {
    let part = |key: &str| i.get(key).unwrap_or_else(|| panic!("{key}"));
    match name {
        "static" => found(files, text(i, "suffix"), text(i, "path")),
        "start" => s(&hub::start_hub_server(&mut Net(Some(4321))).expect("a port").replace("4321", "PORT")),
        "serve" => served(hub::hub_answer(files, ROOT, i.as_str())),
        "constant" => constant(i.as_str().expect("a name")),
        "publicDir" => s(&hub::hub_public_dir(i.as_str().expect("a folder")).replace(MAIN_SEPARATOR, "/")),
        "owner" => hub::hub_owner_state(part("seed"), list(i, "presence")),
        "tasks" => Value::Arr(hub::hub_tasks(part("seed"), num(i, "now"))),
        "agent" => hub::hub_agent_state(part("s"), text(i, "runId"), num(i, "now")),
        "plan" => {
            let got = hub::hub_plan(part("seed"), num(i, "now"));
            object(vec![("ok", got.as_ref().map_or(Value::Null, Clone::clone)), ("error", got.err().map_or(Value::Null, |e| s(&e)))])
        }
        other => panic!("unknown: {other}"),
    }
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let mut files = Fake { files: Vec::new(), unreadable: false };
    let mut count = 0;
    for line in include_str!("fixtures/design_hub.jsonl").lines() {
        let case = Value::parse(line).expect("JSON");
        let (name, i) = (text(&case, "fn"), case.get("i").expect("in"));
        if name == "site" {
            let Value::Arr(names) = i else { panic!("names") };
            files.files = names.iter().map(|n| n.as_str().expect("a name").to_string()).collect();
            continue;
        }
        assert_eq!(answer(&files, name, i).write(), case.get("o").expect("out").write(), "{line}");
        count += 1;
    }
    assert!(count > 150, "{count}");
}

#[test]
fn an_unreadable_file_and_a_missing_port_are_errors() {
    let files = Fake { files: vec!["index.html".into()], unreadable: true };
    let reply = hub::hub_answer(&files, ROOT, None);
    assert_eq!((reply.status, reply.headers.len(), reply.body.as_slice()), (500, 0, b"error".as_slice()));
    assert_eq!(hub::start_hub_server(&mut Net(None)), Err("no port for the hub server".into()));
}
