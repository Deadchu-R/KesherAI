//! MD2.3: the cluster nodes and link probes give what the TypeScript gives
//! (tools/identity/fixtures/cluster-nodes.ts writes the fixture; made-up data only).

mod golden;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use kesher_core::cluster_nodes as c;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).expect("a text")
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

struct Answers {
    ok: bool,
    fail: bool,
    now: Arc<AtomicU64>,
    seen: Arc<Mutex<Vec<Value>>>,
}

impl c::Fetch for Answers {
    fn get(&self, url: &str, authorization: &str, _: u32) -> Result<bool, String> {
        *self.seen.lock().unwrap() = vec![Value::text(url), Value::text(authorization)];
        self.now.fetch_add(725, Ordering::SeqCst);
        if self.fail {
            Err("down".to_string())
        } else {
            Ok(self.ok)
        }
    }
}

fn pinged(input: &Value) -> Value {
    // The clock counts hundredths of a millisecond.
    let now = Arc::new(AtomicU64::new(10_000));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let fetch = Answers { ok: input.get("ok") == Some(&Value::Bool(true)), fail: input.get("fail") == Some(&Value::Bool(true)), now: now.clone(), seen: seen.clone() };
    let ping = c::http_ping(text(input, "url"), text(input, "token"), fetch, move || now.load(Ordering::SeqCst) as f64 / 100.0);
    let result = ping(500);
    let seen = Value::Arr(seen.lock().unwrap().clone());
    match result {
        Ok(ms) => object(vec![("seen", seen), ("ms", Value::number(ms))]),
        Err(error) => object(vec![("seen", seen), ("error", Value::text(error))]),
    }
}

fn built(input: &Value) -> Value {
    let own = c::ClusterNode { id: "me".into(), name: Some("Desk".into()), online: true, free_vram_gb: 8.0, free_ram_gb: 16.0, light: false, busy: false, link: "self".into(), rtt_ms: None };
    assert_eq!(own.to_value().write(), input.get("self").expect("self").write());
    let clock = Arc::new(AtomicU64::new(0));
    let time = clock.clone();
    let probes = c::LinkProbes::new(move || time.load(Ordering::SeqCst) as f64, c::LINK_TTL_MS);
    let trips = input.get("trips").expect("trips");
    let steps = items(input.get("at").expect("at")).iter().map(|at| {
        clock.store(at.as_f64().expect("a time") as u64, Ordering::SeqCst);
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let nodes = c::build_cluster_nodes(
            own.clone(),
            items(input.get("views").expect("views")),
            |id| {
                let times: Vec<Option<f64>> = items(trips.get(id)?).iter().map(Value::as_f64).collect();
                let (id, seen, next) = (id.to_string(), seen.clone(), AtomicU64::new(0));
                Some(Box::new(move |_| {
                    seen.lock().unwrap().push(id.clone());
                    times[next.fetch_add(1, Ordering::SeqCst) as usize].ok_or_else(|| "lost".to_string())
                }) as c::Ping)
            },
            &probes,
        );
        let mut seen = seen.lock().unwrap().clone();
        seen.sort();
        object(vec![("pinged", Value::Arr(seen.into_iter().map(Value::Str).collect())), ("nodes", Value::Arr(nodes.iter().map(c::ClusterNode::to_value).collect()))])
    });
    Value::Arr(steps.collect())
}

#[test]
fn the_cluster_nodes_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("cluster-nodes") {
        let input = case.get("in").expect("in");
        let got = match text(&case, "fn") {
            "const" => Value::Arr(vec![Value::number(c::LINK_TTL_MS)]),
            "ping" => pinged(input),
            "classify" => {
                let samples: Vec<f64> = items(input.get("samples").expect("samples")).iter().filter_map(Value::as_f64).collect();
                c::classify_link(&samples, input.get("sent").and_then(Value::as_f64).expect("sent") as usize).to_value()
            }
            "node" => c::node_from_view(input).to_value(),
            "build" => built(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 15, "{checked}");
}
