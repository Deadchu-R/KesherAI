//! DH6.2: Wake-on-LAN as the TypeScript recorded it (tools/identity/fixtures/wake.ts writes `wake.jsonl`; made-up
//! addresses). The network is a stand-in: nothing is sent.

mod golden;
mod same;

use kesher_core::json::Value;
use kesher_core::wake_on_lan::{adapters_from, magic_packet, wake_adapters, wake_destinations, Interface, LocalInterface, Peer, Peers, WakeHost, Waker};
use same::{flag, list, num, object, s, strings, text};

const T0: u64 = 1_798_459_200_000;

#[derive(Default)]
struct Net {
    interfaces: Vec<Interface>,
    failing: Vec<String>,
    sent: Vec<Value>,
    now: u64,
}

impl WakeHost for Net {
    fn interfaces(&mut self) -> Vec<Interface> {
        self.interfaces.clone()
    }
    fn broadcast(&mut self, source: &str, to: &str, port: u16, packet: &[u8]) -> Result<(), String> {
        let row = vec![("source", s(source)), ("to", s(to)), ("port", Value::number(f64::from(port))), ("broadcasting", Value::Bool(true)), ("packet", s(&hex(packet)))];
        self.sent.push(object(row));
        match self.failing.iter().any(|f| f == source) {
            true => Err("no route".into()),
            false => Ok(()),
        }
    }
    fn now_ms(&self) -> u64 {
        self.now
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn interfaces(v: &Value) -> Vec<Interface> {
    let one = |a: &Value| Interface { address: text(a, "address").into(), netmask: text(a, "netmask").into(), mac: text(a, "mac").into(), ipv4: text(a, "family") == "IPv4", internal: flag(a, "internal") };
    list(v, "interfaces").iter().map(one).collect()
}

fn part(name: &str) -> Value {
    golden::cases("wake").into_iter().map(|(_, c)| c).find(|c| text(c, "part") == name).unwrap_or_else(|| panic!("{name}"))
}

#[test]
fn magic_packets_are_built_as_recorded() {
    for case in list(&part("packet"), "cases") {
        let made = match magic_packet(text(case, "mac")) {
            Ok(packet) => object(vec![("mac", s(text(case, "mac"))), ("packet", s(&hex(&packet)))]),
            Err(e) => object(vec![("mac", s(text(case, "mac"))), ("error", s(&e.to_string()))]),
        };
        assert_eq!(made.write(), case.write());
    }
}

#[test]
fn the_same_interfaces_wake_the_same_computers() {
    let case = part("destinations");
    let mut net = Net { interfaces: interfaces(&case), ..Net::default() };
    let published = wake_adapters(&mut net);
    let rows = published.iter().map(|a| object(vec![("address", s(&a.address)), ("mac", s(&a.mac))])).collect();
    assert_eq!(Value::Arr(rows).write(), case.get("published").expect("published").write());
    // The recording's destinations use the interfaces that qualify, as the TypeScript does by default.
    let local: Vec<LocalInterface> = net
        .interfaces
        .iter()
        .filter(|i| i.ipv4 && !i.internal && published.iter().any(|p| p.address == i.address))
        .map(|i| LocalInterface { address: i.address.clone(), netmask: i.netmask.clone() })
        .collect();
    for one in list(&case, "cases") {
        let out = wake_destinations(&adapters_from(one.get("adapters")), &local);
        let rows = out.iter().map(|d| object(vec![("mac", s(&d.mac)), ("source", s(&d.source)), ("broadcast", s(&d.broadcast))])).collect();
        assert_eq!(Value::Arr(rows).write(), one.get("out").expect("out").write());
    }
}

struct List {
    views: Vec<Value>,
    entries: Vec<Value>,
}

impl List {
    fn adapters(&self, id: &str) -> Vec<kesher_core::wake_on_lan::WakeAdapter> {
        adapters_from(self.entries.iter().find(|e| text(e, "id") == id).and_then(|e| e.get("wakeAdapters")))
    }
}

impl Peers for List {
    fn peer(&self, id: &str) -> Option<Peer> {
        let view = self.views.iter().find(|v| text(v, "id") == id && !flag(v, "me"))?;
        Some(Peer { online: flag(view, "online"), adapters: self.adapters(id) })
    }
    fn status(&mut self, waker: &Waker, host: &mut dyn WakeHost) -> Value {
        let rows = self.views.iter().map(|view| {
            let mut row = view.clone();
            waker.decorate(&mut row, &self.adapters(text(view, "id")), host);
            row
        });
        object(vec![("devices", Value::Arr(rows.collect()))])
    }
}

#[test]
fn the_wake_route_answers_and_sends_as_recorded() {
    let case = part("route");
    let mut net = Net { interfaces: interfaces(&case), ..Net::default() };
    let mut peers = List { views: list(&case, "views").to_vec(), entries: list(&case, "entries").to_vec() };
    let mut waker = Waker::default();
    for step in list(&case, "steps") {
        (net.now, net.failing, net.sent) = (T0 + num(step, "at") as u64, strings(step, "fail"), Vec::new());
        let path = format!("/api/devices/{}/wake", text(step, "id"));
        let (status, answer) = waker.route("POST", &path, &mut peers, &mut net).expect("the route");
        assert_eq!(f64::from(status), num(step, "status"), "{path}");
        assert_eq!(answer.write(), step.get("answer").expect("answer").write(), "{path}");
        assert_eq!(Value::Arr(std::mem::take(&mut net.sent)).write(), step.get("sent").expect("sent").write(), "{path}");
    }
    assert_eq!(waker.route("GET", "/api/devices/asleep/wake", &mut peers, &mut net), None);
    assert_eq!(waker.route("POST", "/api/devices/a/b/wake", &mut peers, &mut net), None);
}

#[test]
fn a_packet_goes_only_to_a_private_network_s_own_broadcast() {
    let local = |address: &str, netmask: &str| [LocalInterface { address: address.into(), netmask: netmask.into() }];
    let target = |address: &str| adapters_from(Some(&Value::Arr(vec![object(vec![("address", s(address)), ("mac", s("02:00:00:00:00:01"))])])));
    // A public sender, a public target, and masks so wide that the broadcast leaves the private range.
    for (own, mask, to) in [("203.0.113.5", "255.255.255.0", "203.0.113.9"), ("192.168.1.2", "255.255.255.0", "203.0.113.9"), ("10.1.2.3", "240.0.0.0", "10.9.9.9"), ("192.168.1.2", "128.0.0.0", "192.168.1.3")] {
        assert!(wake_destinations(&target(to), &local(own, mask)).is_empty(), "{own} {mask}");
    }
}
