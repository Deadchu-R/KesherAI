//! A small HNSW (Hierarchical Navigable Small World) index for cosine search.
//!
//! The vectors themselves live in SQLite (see `store.rs`); this index is rebuilt from them when the daemon starts,
//! so it is never a second source of truth. Vectors are normalized on insert, so distance = 1 - dot product.

use std::cmp::{Ordering, Reverse};
use std::collections::{BinaryHeap, HashMap, HashSet};

/// A distance and a node index, ordered by distance (then index, so the order is total).
#[derive(Clone, Copy, PartialEq, Debug)]
struct D(f32, usize);
impl Eq for D {}
impl PartialOrd for D {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for D {
    fn cmp(&self, o: &Self) -> Ordering {
        self.0.total_cmp(&o.0).then(self.1.cmp(&o.1))
    }
}

struct Node {
    id: i64,
    v: Vec<f32>,
    /// Neighbours per level (0 = the bottom level that holds every node).
    links: Vec<Vec<usize>>,
}

pub struct Hnsw {
    dim: usize,
    m: usize,
    ef_construction: usize,
    ef_search: usize,
    nodes: Vec<Node>,
    ids: HashMap<i64, usize>,
    entry: Option<usize>,
    max_level: usize,
    seed: u64,
}

const MAX_LEVEL: usize = 16;

fn normalize(v: &[f32]) -> Vec<f32> {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if n == 0.0 || !n.is_finite() {
        return v.to_vec();
    }
    v.iter().map(|x| x / n).collect()
}

fn dist(a: &[f32], b: &[f32]) -> f32 {
    1.0 - a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>()
}

impl Hnsw {
    /// A new, empty index for vectors of `dim` numbers.
    pub fn new(dim: usize) -> Self {
        Hnsw { dim, m: 16, ef_construction: 100, ef_search: 64, nodes: Vec::new(), ids: HashMap::new(), entry: None, max_level: 0, seed: 0x9E37_79B9_7F4A_7C15 }
    }

    pub fn dim(&self) -> usize {
        self.dim
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    fn random_level(&mut self) -> usize {
        // xorshift64: deterministic, so a rebuilt index has the same shape.
        let mut x = self.seed;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.seed = x;
        let u = ((x >> 11) as f64 + 1.0) / ((1u64 << 53) as f64 + 1.0);
        let ml = 1.0 / (self.m as f64).ln();
        ((-u.ln() * ml).floor() as usize).min(MAX_LEVEL)
    }

    fn search_layer(&self, q: &[f32], eps: &[usize], ef: usize, level: usize) -> Vec<D> {
        let mut visited = HashSet::new();
        let mut cand: BinaryHeap<Reverse<D>> = BinaryHeap::new();
        let mut res: BinaryHeap<D> = BinaryHeap::new();
        for &e in eps {
            if visited.insert(e) {
                let d = D(dist(q, &self.nodes[e].v), e);
                cand.push(Reverse(d));
                res.push(d);
            }
        }
        while let Some(Reverse(c)) = cand.pop() {
            let worst = res.peek().map(|d| d.0).unwrap_or(f32::INFINITY);
            if res.len() >= ef && c.0 > worst {
                break;
            }
            if let Some(links) = self.nodes[c.1].links.get(level) {
                for &n in links {
                    if !visited.insert(n) {
                        continue;
                    }
                    let d = D(dist(q, &self.nodes[n].v), n);
                    let worst = res.peek().map(|d| d.0).unwrap_or(f32::INFINITY);
                    if res.len() < ef || d.0 < worst {
                        cand.push(Reverse(d));
                        res.push(d);
                        if res.len() > ef {
                            res.pop();
                        }
                    }
                }
            }
        }
        let mut v = res.into_vec();
        v.sort();
        v
    }

    fn prune(&mut self, n: usize, level: usize, max: usize) {
        let base = &self.nodes[n].v;
        let mut ls: Vec<D> = self.nodes[n].links[level].iter().map(|&x| D(dist(base, &self.nodes[x].v), x)).collect();
        ls.sort();
        ls.truncate(max);
        self.nodes[n].links[level] = ls.into_iter().map(|d| d.1).collect();
    }

    /// Adds one vector under `id`. Errors on a wrong length or an id that is already in.
    pub fn insert(&mut self, id: i64, v: &[f32]) -> Result<(), String> {
        if v.len() != self.dim {
            return Err(format!("vector has {} numbers, the index holds {}", v.len(), self.dim));
        }
        if self.ids.contains_key(&id) {
            return Err(format!("id {id} is already indexed"));
        }
        let q = normalize(v);
        let level = self.random_level();
        let idx = self.nodes.len();
        self.nodes.push(Node { id, v: q.clone(), links: vec![Vec::new(); level + 1] });
        self.ids.insert(id, idx);
        let Some(mut ep) = self.entry else {
            self.entry = Some(idx);
            self.max_level = level;
            return Ok(());
        };
        let top = self.max_level;
        // Greedy descent through the levels above the new node's own.
        for l in (level + 1..=top).rev() {
            ep = self.search_layer(&q, &[ep], 1, l)[0].1;
        }
        let mut eps = vec![ep];
        for l in (0..=level.min(top)).rev() {
            let found = self.search_layer(&q, &eps, self.ef_construction, l);
            let max = if l == 0 { self.m * 2 } else { self.m };
            let neigh: Vec<usize> = found.iter().filter(|d| d.1 != idx).take(self.m).map(|d| d.1).collect();
            self.nodes[idx].links[l] = neigh.clone();
            for &n in &neigh {
                self.nodes[n].links[l].push(idx);
                if self.nodes[n].links[l].len() > max {
                    self.prune(n, l, max);
                }
            }
            eps = found.iter().map(|d| d.1).collect();
        }
        if level > top {
            self.entry = Some(idx);
            self.max_level = level;
        }
        Ok(())
    }

    /// The `k` nearest ids to `q` with their cosine distance (0 = same direction), nearest first.
    pub fn search(&self, q: &[f32], k: usize) -> Result<Vec<(i64, f32)>, String> {
        if q.len() != self.dim {
            return Err(format!("query has {} numbers, the index holds {}", q.len(), self.dim));
        }
        let Some(mut ep) = self.entry else { return Ok(Vec::new()) };
        let q = normalize(q);
        for l in (1..=self.max_level).rev() {
            ep = self.search_layer(&q, &[ep], 1, l)[0].1;
        }
        let ef = self.ef_search.max(k);
        Ok(self.search_layer(&q, &[ep], ef, 0).into_iter().take(k).map(|d| (self.nodes[d.1].id, d.0)).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_nearest_vectors_first() {
        let mut h = Hnsw::new(3);
        h.insert(1, &[1.0, 0.0, 0.0]).unwrap();
        h.insert(2, &[0.0, 1.0, 0.0]).unwrap();
        h.insert(3, &[0.9, 0.1, 0.0]).unwrap();
        let r = h.search(&[1.0, 0.05, 0.0], 2).unwrap();
        assert_eq!(r.iter().map(|x| x.0).collect::<Vec<_>>(), vec![1, 3]);
        assert!(h.insert(1, &[1.0, 0.0, 0.0]).is_err());
        assert!(h.search(&[1.0], 1).is_err());
    }

    #[test]
    fn recall_on_many_points_matches_brute_force() {
        let mut h = Hnsw::new(8);
        let mut s = 7u64;
        let mut pts = Vec::new();
        for id in 0..500i64 {
            let v: Vec<f32> = (0..8)
                .map(|_| {
                    s ^= s << 13;
                    s ^= s >> 7;
                    s ^= s << 17;
                    (s % 1000) as f32 / 1000.0 - 0.5
                })
                .collect();
            h.insert(id, &v).unwrap();
            pts.push((id, normalize(&v)));
        }
        let q = normalize(&pts[42].1);
        let mut brute: Vec<(i64, f32)> = pts.iter().map(|(id, v)| (*id, dist(&q, v))).collect();
        brute.sort_by(|a, b| a.1.total_cmp(&b.1));
        let got: HashSet<i64> = h.search(&q, 10).unwrap().into_iter().map(|x| x.0).collect();
        let hits = brute.iter().take(10).filter(|x| got.contains(&x.0)).count();
        assert!(hits >= 9, "recall {hits}/10");
        assert_eq!(h.search(&q, 1).unwrap()[0].0, 42);
    }
}
