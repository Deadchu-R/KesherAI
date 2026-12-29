//! Where one job runs and what the "My computers" card shows: `shared/cluster-placement.ts`, `cluster-choice.ts` and
//! `cluster-status.ts`. Pure; change both sides together.

use crate::cluster_nodes::ClusterNode;
use crate::json::Value;

const SPLIT_MAX_RTT_MS: f64 = 5.0;
const SELF_NODE_ID: &str = "this";

/// What to run.
pub(crate) struct ClusterJob {
    pub model_gb: f64,
    pub heavy: bool,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Placement {
    Single(String, &'static str),
    Split(Vec<String>),
    None(&'static str),
}

fn capacity(n: &ClusterNode) -> f64 {
    (if n.free_vram_gb > 0.0 { n.free_vram_gb } else { n.free_ram_gb }).max(0.0)
}

fn eligible(n: &ClusterNode, job: &ClusterJob) -> bool {
    n.online && !(job.heavy && (n.light || n.busy))
}

fn split_link(n: &ClusterNode) -> bool {
    n.link == "self" || (n.link == "wired" && n.rtt_ms.is_some_and(|rtt| rtt <= SPLIT_MAX_RTT_MS))
}

/// Most room first, then by id.
fn biggest_first(nodes: &mut [&ClusterNode]) {
    nodes.sort_by(|a, b| capacity(b).total_cmp(&capacity(a)).then_with(|| a.id.cmp(&b.id)));
}

pub(crate) fn plan_placement(nodes: &[ClusterNode], job: &ClusterJob) -> Placement {
    let online: Vec<&ClusterNode> = nodes.iter().filter(|n| n.online).collect();
    if online.is_empty() {
        return Placement::None("no-computer-online");
    }
    let ok: Vec<&ClusterNode> = online.iter().copied().filter(|n| eligible(n, job)).collect();
    if ok.is_empty() {
        return Placement::None(if online.iter().any(|n| n.busy) { "game-running" } else { "light-only" });
    }
    let mut fits: Vec<&ClusterNode> = ok.iter().copied().filter(|n| capacity(n) >= job.model_gb).collect();
    if let Some(own) = fits.iter().find(|n| n.link == "self") {
        return Placement::Single(own.id.clone(), "fits");
    }
    biggest_first(&mut fits);
    if let Some(best) = fits.first() {
        return Placement::Single(best.id.clone(), "only-fit");
    }
    let mut pool: Vec<&ClusterNode> = ok.iter().copied().filter(|n| split_link(n)).collect();
    biggest_first(&mut pool);
    let (mut picked, mut total) = (Vec::new(), 0.0);
    for n in pool {
        if total >= job.model_gb {
            break;
        }
        total += capacity(n);
        picked.push(n.id.clone());
    }
    if picked.len() >= 2 && total >= job.model_gb {
        return Placement::Split(picked);
    }
    let all: f64 = ok.iter().map(|n| capacity(n)).sum();
    Placement::None(if all >= job.model_gb && ok.len() >= 2 { "split-needs-wired-link" } else { "too-big" })
}

/// `cleanRunChoice`: `here` or a `device-…` id; anything else is auto.
pub(crate) fn clean_run_choice(x: &str) -> Option<&str> {
    let device = x.strip_prefix("device-").is_some_and(|id| (1..=80).contains(&id.len()) && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'));
    (x == "here" || device).then_some(x)
}

/// `planWithChoice`: the placement, and why a pinned computer was refused.
fn plan_with_choice(nodes: &[ClusterNode], job: &ClusterJob, choice: Option<&str>) -> (Placement, Option<&'static str>) {
    let Some(choice) = choice else { return (plan_placement(nodes, job), None) };
    let node = if choice == "here" {
        nodes.iter().find(|n| n.id == SELF_NODE_ID || n.link == "self")
    } else {
        nodes.iter().find(|n| format!("device-{}", n.id.chars().take(8).collect::<String>()) == choice)
    };
    let refuse = |refused: &'static str| {
        let why = match refused {
            "too-small" => "too-big",
            "game-running" => "game-running",
            "light" => "light-only",
            _ => "no-computer-online",
        };
        (Placement::None(why), Some(refused))
    };
    let Some(node) = node else { return refuse("unknown-computer") };
    if !node.online {
        return refuse("offline");
    }
    if !eligible(node, job) {
        return refuse(if node.busy { "game-running" } else { "light" });
    }
    if capacity(node) < job.model_gb {
        return refuse("too-small");
    }
    (Placement::Single(node.id.clone(), "fits"), None)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

impl Placement {
    fn to_value(&self) -> Value {
        match self {
            Placement::Single(node, why) => obj(vec![("kind", Value::text("single")), ("node", Value::text(node.as_str())), ("why", Value::text(*why))]),
            Placement::Split(nodes) => obj(vec![("kind", Value::text("split")), ("nodes", Value::Arr(nodes.iter().map(|n| Value::text(n.as_str())).collect())), ("why", Value::text("pooled-wired"))]),
            Placement::None(why) => obj(vec![("kind", Value::text("none")), ("why", Value::text(*why))]),
        }
    }
}

/// `clusterStatus`: this computer first, then the online ones by room, then the offline ones.
pub(crate) fn cluster_status(nodes: &[ClusterNode], job: &ClusterJob, pick: Option<&str>) -> Value {
    let (placement, refused) = plan_with_choice(nodes, job, pick);
    let role = |id: &str| match &placement {
        Placement::Single(node, _) if node == id => "runs",
        Placement::Split(nodes) if nodes.iter().any(|n| n == id) => "part",
        _ => "idle",
    };
    let state = |n: &ClusterNode| if n.online { n.link.clone() } else { "offline".to_string() };
    // `Math.round(max(0, n) * 10) / 10`.
    let room = |n: &ClusterNode| (capacity(n) * 10.0 + 0.5).floor() / 10.0;
    let rank = |n: &ClusterNode| match state(n).as_str() {
        "self" => 0,
        "offline" => 2,
        _ => 1,
    };
    let mut sorted: Vec<&ClusterNode> = nodes.iter().collect();
    sorted.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| room(b).total_cmp(&room(a))).then_with(|| a.id.cmp(&b.id)));
    let rows = sorted
        .into_iter()
        .map(|n| {
            let mut row = vec![("id", Value::text(n.id.as_str()))];
            if let Some(name) = n.name.as_deref().filter(|n| !n.is_empty()) {
                row.push(("name", Value::text(name)));
            }
            row.extend([("state", Value::text(state(n))), ("role", Value::text(role(&n.id))), ("capacityGb", Value::number(room(n))), ("light", Value::Bool(n.light)), ("busy", Value::Bool(n.busy))]);
            if let Some(rtt) = n.rtt_ms.filter(|_| n.online && n.link != "self") {
                row.push(("rttMs", Value::number((rtt + 0.5).floor())));
            }
            obj(row)
        })
        .collect();
    let mut out = vec![("rows", Value::Arr(rows)), ("placement", placement.to_value()), ("choice", Value::text(pick.unwrap_or("auto")))];
    if let Some(refused) = refused {
        out.push(("refused", Value::text(refused)));
    }
    out.push(("multi", Value::Bool(nodes.len() > 1)));
    obj(out)
}
