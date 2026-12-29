//! hub_accept.rs against the TypeScript (tools/identity/fixtures/hub-accept.ts): what it refuses is refused here, and
//! the refusals of its own.

mod golden;

use kesher_core::hub::{seal, DeviceKey, Envelope, SealTo};
use kesher_core::hub_accept::*;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

#[test]
fn what_typescript_refuses_is_refused() {
    let mut replay = Replay::default();
    let (mut replays, mut ages, mut ways) = (0, 0, 0);
    for (line, case) in golden::cases("hub-accept") {
        let out = case.get("out") == Some(&Value::Bool(true));
        match text(&case, "fn") {
            // The TypeScript forgets an id after its ttl; here it stays.
            "first" => {
                let got = replay.first(text(&case, "id"));
                assert!(!got || out, "{line}");
                replays += 1;
            }
            "stale" => {
                let body = num(&case, "at").map_or("{}".to_string(), |at| format!("{{\"at\":{at}}}"));
                assert_eq!(stale(text(&case, "kind"), &body, num(&case, "now").unwrap() as u64), out, "{line}");
                ages += 1;
            }
            "fromRelay" => {
                let env = Envelope { id: "m".into(), from: text(&case, "from").into(), to: text(&case, "to").into(), kind: "cancel".into(), ttl: 60, iv: String::new(), ct: String::new() };
                let peer = case.get("channel").and_then(Value::as_str);
                let got = addressed(&env, text(&case, "own"), Came::Relay(peer));
                // A message from this computer's own id is refused here even on such a channel.
                assert_eq!(got, out && env.from != text(&case, "own"), "{line}");
                ways += 1;
            }
            other => panic!("unknown {other}"),
        }
    }
    assert!(replays > 5 && ages > 10 && ways > 5, "{replays} {ages} {ways}");
}

fn keys() -> (DeviceKey, DeviceKey) {
    let v = Value::parse(include_str!("fixtures/hub-vectors.json")).unwrap();
    let key = |name: &str| DeviceKey::from_jwk(&v.get(name).unwrap().write()).unwrap();
    (key("a"), key("b"))
}

#[test]
fn only_a_pinned_sender_once_and_in_time() {
    let (pc, phone_key) = keys();
    let now = 1_800_000_000_000u64;
    let phone = Peer { id: "phone".into(), kind: "phone".into(), key: phone_key.public.clone() };
    let mut gate = Gate { own_id: "pc".into(), ..Gate::default() };
    let sealed = |kind: &str, body: &str, from: &str| seal(&SealTo { from, to: "pc", kind, ..SealTo::default() }, body, &phone_key, &pc.public).unwrap();
    let cancel = sealed("cancel", r#"{"type":"cancel","taskId":"t"}"#, "phone");
    // A device the hub lists is not yet one of the owner's here.
    assert_eq!(gate.accept(&cancel, &phone, &pc, Came::Hub, now), Err(Dropped::Unpinned));
    assert_eq!(gate.pins.key_for("phone"), None);
    assert_eq!(gate.pins.waiting(), std::slice::from_ref(&phone));
    assert!(gate.pins.approve(&phone));
    assert!(gate.accept(&cancel, &phone, &pc, Came::Hub, now).is_ok());
    assert_eq!(gate.accept(&cancel, &phone, &pc, Came::Relay(Some("phone")), now), Err(Dropped::Replayed));
    // And not after a restart, however long after.
    let mut again = Gate::from_json(&gate.to_json()).unwrap();
    assert_eq!(again.accept(&cancel, &phone, &pc, Came::Hub, now + 30 * 86_400_000), Err(Dropped::Replayed));
    for bad in ["", "{}", "{\"ownId\":\"pc\",\"pinned\":[{}],\"waiting\":[],\"seen\":[]}"] {
        assert!(Gate::from_json(bad).is_err(), "{bad}");
    }
    // Another key from the hub waits; the pinned one stays.
    let swapped = Peer { key: pc.public.clone(), ..phone.clone() };
    let next = sealed("cancel", r#"{"type":"cancel","taskId":"t"}"#, "phone");
    assert_eq!(gate.accept(&next, &swapped, &pc, Came::Hub, now), Err(Dropped::Unpinned));
    assert_eq!(gate.pins.key_for("phone"), Some(phone.key.as_str()));
    assert!(!gate.pins.approve(&phone), "only what was shown");
    assert!(gate.accept(&next, &phone, &pc, Came::Hub, now).is_ok());
    // Recipient, channel, hub-only kinds.
    let other = sealed("cancel", r#"{"type":"cancel","taskId":"t"}"#, "phone");
    for (env, came) in [(Envelope { to: "laptop".into(), ..other.clone() }, Came::Hub), (other.clone(), Came::Relay(Some("tablet"))), (other.clone(), Came::Relay(None))] {
        assert_eq!(gate.accept(&env, &phone, &pc, came, now), Err(Dropped::Address));
    }
    let query = sealed("connector_query", r#"{"type":"connector_query","at":1}"#, "phone");
    assert_eq!(gate.accept(&query, &phone, &pc, Came::Hub, now), Err(Dropped::Address), "only the hub asks");
    // A changed message records nothing.
    let changed = Envelope { kind: "task".into(), ..other.clone() };
    assert_eq!(gate.accept(&changed, &phone, &pc, Came::Hub, now), Err(Dropped::Sealed));
    assert!(gate.accept(&other, &phone, &pc, Came::Hub, now).is_ok());
    // An old ask, and one from a device that is no phone.
    let ask = |at: u64| sealed("taskchat", &format!(r#"{{"type":"taskchat","at":{at}}}"#), "phone");
    assert_eq!(gate.accept(&ask(now - 301_000), &phone, &pc, Came::Hub, now), Err(Dropped::Stale));
    assert!(gate.accept(&ask(now - 299_000), &phone, &pc, Came::Hub, now).is_ok());
    let tablet = Peer { id: "tablet".into(), kind: "pc".into(), key: phone_key.public.clone() };
    gate.pins.check(&tablet);
    assert!(gate.pins.approve(&tablet));
    let command = sealed("command", r#"{"type":"command"}"#, "tablet");
    assert_eq!(gate.accept(&command, &tablet, &pc, Came::Hub, now), Err(Dropped::NotAPhone));
    // A removed device gets nothing and gives nothing.
    gate.pins.remove("phone");
    assert_eq!(gate.pins.key_for("phone"), None);
    assert_eq!(gate.accept(&ask(now), &phone, &pc, Came::Hub, now), Err(Dropped::Unpinned));
}

#[test]
fn the_oldest_ids_make_room() {
    let mut replay = Replay::default();
    assert!((0..20_001).all(|n| replay.first(&n.to_string())));
    assert!(replay.first("0") && !replay.first("20000"));
}
