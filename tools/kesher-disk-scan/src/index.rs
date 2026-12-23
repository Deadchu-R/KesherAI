//! The in-memory table of every MFT record and its compaction into KesherAI's `DiskIndex` JSON.
//!
//! The JSON has exactly the shape `packages/core/src/disk-index.ts` writes (`compact()` there is the model for
//! `build()` here: same limits, same "the rest" sums), so the server and the phone read it without knowing which
//! engine made it. Only folders and large files keep a name, which keeps memory near 25 bytes per record.

use crate::mft::{FileName, Record, NS_DOS};
use std::collections::HashMap;
use std::fmt::Write as _;

/// Files at least this large are kept by name (`KEEP_FILE_BYTES` in disk-index.ts).
pub const KEEP_FILE_BYTES: u64 = 16 * 1024 * 1024;
/// Folders at least this large are kept by name (`KEEP_FOLDER_BYTES`).
pub const KEEP_FOLDER_BYTES: u64 = 8 * 1024 * 1024;
/// Most sub-folders and files kept per folder (as in disk-index.ts).
const MAX_KIDS: usize = 300;
const MAX_FILES: usize = 40;
/// The root folder's record number on every NTFS volume.
pub const ROOT: u32 = 5;
/// Records below this are NTFS's own metafiles ($MFT, $Bitmap, …), which no folder listing shows.
const FIRST_USER_RECORD: u32 = 16;
const NONE: u32 = u32::MAX;

const IN_USE: u8 = 1;
const DIR: u8 = 2;
const LINK: u8 = 4;
/// The name held is the DOS 8.3 alias, so a long name that comes later replaces it.
const DOS_NAMED: u8 = 8;

/// Every record of the volume, by record number.
#[derive(Default)]
pub struct Table {
    parent: Vec<u32>,
    size: Vec<u64>,
    modified: Vec<i64>,
    flags: Vec<u8>,
    names: HashMap<u32, Box<str>>,
    /// Records the MFT scan may number (set by `with_capacity`; 0: no limit). A damaged extension record whose base
    /// number is past it is ignored, so it cannot make the table grow to billions of slots.
    limit: usize,
}

/// A file kept by name (`IndexFile`).
#[derive(Debug, PartialEq)]
pub struct BigFile {
    pub n: String,
    pub b: u64,
    pub m: i64,
}

/// A folder in the index (`IndexNode`).
#[derive(Debug, PartialEq, Default)]
pub struct Node {
    pub n: String,
    pub b: u64,
    pub c: u64,
    pub k: Vec<Node>,
    pub f: Vec<BigFile>,
    pub o: Option<(u64, u64)>,
}

impl Table {
    /// An empty table with room for `records` records.
    pub fn with_capacity(records: usize) -> Self {
        // At most 16 M slots up front; a larger MFT still grows as its records are read.
        let reserve = records.min(1 << 24);
        Table { parent: Vec::with_capacity(reserve), size: Vec::with_capacity(reserve), modified: Vec::with_capacity(reserve), flags: Vec::with_capacity(reserve), names: HashMap::new(), limit: records }
    }

    fn ensure(&mut self, i: usize) {
        if i >= self.flags.len() {
            self.parent.resize(i + 1, NONE);
            self.size.resize(i + 1, 0);
            self.modified.resize(i + 1, 0);
            self.flags.resize(i + 1, 0);
        }
    }

    /// Adds one parsed MFT record (a base record, or an extension record carrying its base's name or size).
    pub fn add_record(&mut self, no: u64, r: &Record) {
        if r.base != 0 {
            if let Ok(base) = u32::try_from(r.base) {
                if base == NONE || (self.limit > 0 && base as usize >= self.limit) || (r.size.is_none() && r.name.is_none()) {
                    return;
                }
                self.ensure(base as usize);
                if let Some(s) = r.size {
                    self.size[base as usize] = s;
                }
                // A record that overflowed (many hard links) can keep every name here. The base may be read
                // later, so whether it is a folder or a large file is not known yet: the name is kept.
                if let Some(f) = &r.name {
                    self.set_name(base, f, true);
                }
            }
            return;
        }
        let Ok(i) = u32::try_from(no) else { return };
        if i == NONE {
            return;
        }
        self.ensure(i as usize);
        let at = i as usize;
        self.flags[at] = (self.flags[at] & DOS_NAMED) | IN_USE | if r.is_dir { DIR } else { 0 } | if r.is_link() { LINK } else { 0 };
        if let Some(s) = r.size {
            self.size[at] = s;
        }
        if let Some(m) = r.modified {
            self.modified[at] = m;
        }
        if let Some(f) = &r.name {
            // Small files are only summed, so their names are not kept. A file whose size may sit in an extension
            // record keeps its name, as does any file that is already large.
            let keep = r.is_dir || r.has_attr_list || r.size.unwrap_or(0) >= KEEP_FILE_BYTES;
            self.set_name(i, f, keep);
        }
    }

    /// Takes a record's name and parent: the first one seen, except that a long name replaces a DOS alias.
    fn set_name(&mut self, no: u32, f: &FileName, keep: bool) {
        let at = no as usize;
        let dos = f.namespace == NS_DOS;
        if self.parent[at] != NONE && (dos || self.flags[at] & DOS_NAMED == 0) {
            return;
        }
        self.parent[at] = u32::try_from(f.parent).unwrap_or(NONE);
        self.flags[at] = if dos { self.flags[at] | DOS_NAMED } else { self.flags[at] & !DOS_NAMED };
        if keep {
            self.names.insert(no, f.name.as_str().into());
        }
    }

    /// Sets what the USN journal says about one record: it now exists under `parent` (name when known).
    pub fn upsert(&mut self, no: u32, parent: u32, name: Option<&str>, is_dir: bool) {
        if no == NONE {
            return;
        }
        self.ensure(no as usize);
        let at = no as usize;
        self.flags[at] = (self.flags[at] & LINK) | IN_USE | if is_dir { DIR } else { 0 };
        self.parent[at] = parent;
        if let Some(n) = name {
            self.names.insert(no, n.into());
        }
    }

    /// Sets a file's size and modified time. @returns the change in bytes.
    pub fn set_size(&mut self, no: u32, size: u64, modified: i64) -> i64 {
        if no as usize >= self.flags.len() {
            return 0;
        }
        let old = self.size[no as usize];
        self.size[no as usize] = size;
        self.modified[no as usize] = modified;
        size.min(i64::MAX as u64) as i64 - old.min(i64::MAX as u64) as i64
    }

    /// Forgets a deleted record. @returns its size before.
    pub fn remove(&mut self, no: u32) -> u64 {
        let at = no as usize;
        if at >= self.flags.len() {
            return 0;
        }
        let old = self.size[at];
        self.flags[at] = 0;
        self.size[at] = 0;
        self.parent[at] = NONE;
        self.names.remove(&no);
        old
    }

    /// A record's size in bytes (0 when unknown).
    pub fn size(&self, no: u32) -> u64 {
        self.size.get(no as usize).copied().unwrap_or(0)
    }

    /// Whether the record is a folder (used by the tests).
    #[cfg(test)]
    pub fn is_dir(&self, no: u32) -> bool {
        self.flags.get(no as usize).is_some_and(|f| f & DIR != 0)
    }

    /// The full path of a record under `root` (like `C:\Users\x\big.iso`), when every folder on the way is known.
    pub fn path_of(&self, no: u32, root: &str) -> Option<String> {
        let mut parts: Vec<&str> = Vec::new();
        let mut at = no;
        for _ in 0..4096 {
            if at == ROOT {
                parts.reverse();
                let mut p = root.trim_end_matches('\\').to_string();
                for s in parts {
                    p.push('\\');
                    p.push_str(s);
                }
                return Some(if p.len() == 2 { p + "\\" } else { p });
            }
            parts.push(self.names.get(&at)?);
            at = *self.parent.get(at as usize)?;
        }
        None
    }

    /// Compacts the table into the index tree under the root folder. @returns the tree and the entries counted.
    pub fn build(&self, root_name: &str) -> (Node, u64) {
        let n = self.flags.len();
        let mut agg = Agg::default();
        let usable = |i: u32| (i == ROOT || i >= FIRST_USER_RECORD) && (i as usize) < n && self.flags[i as usize] & IN_USE != 0;
        let root_slot = agg.slot(ROOT);
        for i in FIRST_USER_RECORD..n as u32 {
            let at = i as usize;
            let f = self.flags[at];
            if f & IN_USE == 0 {
                continue;
            }
            let p = self.parent[at];
            if p == i || !usable(p) || self.flags[p as usize] & DIR == 0 {
                continue; // orphan, or a damaged parent link
            }
            let ps = agg.slot(p);
            agg.ents[ps] += 1;
            if f & LINK != 0 {
                continue; // listed, not followed or counted (as the walker does)
            }
            if f & DIR != 0 {
                let ks = agg.slot(i);
                agg.kids[ps].push(ks);
                agg.dir[ks] = i;
            } else {
                let s = self.size[at];
                agg.own[ps] = agg.own[ps].saturating_add(s);
                agg.files[ps] += 1;
                if s >= KEEP_FILE_BYTES {
                    if let Some(name) = self.names.get(&i) {
                        agg.big[ps].push(BigFile { n: name.to_string(), b: s, m: self.modified[at] });
                    }
                }
            }
        }
        agg.dir[root_slot] = ROOT;

        // Post-order over the folders reachable from the root, iterative (a deep tree must not overflow the stack);
        // `seen` also stops a damaged volume's parent loop.
        let mut seen = vec![false; agg.own.len()];
        let mut order = Vec::with_capacity(agg.own.len());
        let mut todo = vec![root_slot];
        seen[root_slot] = true;
        while let Some(s) = todo.pop() {
            order.push(s);
            for &k in &agg.kids[s] {
                if !seen[k] {
                    seen[k] = true;
                    todo.push(k);
                }
            }
        }
        let mut done: Vec<Option<Node>> = (0..agg.own.len()).map(|_| None).collect();
        let mut entries = 0u64;
        for &s in order.iter().rev() {
            entries += agg.ents[s];
            let mut ks: Vec<Node> = agg.kids[s].iter().filter_map(|&k| done[k].take()).collect();
            let mut bytes = agg.own[s];
            let mut count = agg.files[s];
            for k in &ks {
                bytes = bytes.saturating_add(k.b);
                count += k.c;
            }
            ks.retain(|k| k.b >= KEEP_FOLDER_BYTES);
            ks.sort_by_key(|k| std::cmp::Reverse(k.b));
            ks.truncate(MAX_KIDS);
            let mut fs = std::mem::take(&mut agg.big[s]);
            fs.sort_by_key(|f| std::cmp::Reverse(f.b));
            fs.truncate(MAX_FILES);
            let rest = bytes as i128 - ks.iter().map(|k| k.b as i128).sum::<i128>() - fs.iter().map(|f| f.b as i128).sum::<i128>();
            let rest_count = count as i128 - ks.iter().map(|k| k.c as i128).sum::<i128>() - fs.len() as i128;
            let name = if s == root_slot { root_name.to_string() } else { self.names.get(&agg.dir[s]).map(|n| n.to_string()).unwrap_or_default() };
            let o = (rest > 0 || rest_count > 0).then(|| (rest.max(0) as u64, rest_count.max(0) as u64));
            done[s] = Some(Node { n: name, b: bytes, c: count, k: ks, f: fs, o });
        }
        (done[root_slot].take().unwrap_or_default(), entries)
    }
}

/// Per-folder sums while building (indexed by a dense slot, not the record number, to stay small).
#[derive(Default)]
struct Agg {
    slots: HashMap<u32, usize>,
    dir: Vec<u32>,
    own: Vec<u64>,
    files: Vec<u64>,
    ents: Vec<u64>,
    big: Vec<Vec<BigFile>>,
    kids: Vec<Vec<usize>>,
}

impl Agg {
    fn slot(&mut self, d: u32) -> usize {
        if let Some(&s) = self.slots.get(&d) {
            return s;
        }
        let s = self.own.len();
        self.slots.insert(d, s);
        self.dir.push(d);
        self.own.push(0);
        self.files.push(0);
        self.ents.push(0);
        self.big.push(Vec::new());
        self.kids.push(Vec::new());
        s
    }
}

/// Appends `s` as a JSON string.
pub fn json_str(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// Appends a node as JSON with the short keys of `IndexNode`.
fn node_json(out: &mut String, n: &Node) {
    out.push_str("{\"n\":");
    json_str(out, &n.n);
    let _ = write!(out, ",\"b\":{},\"c\":{}", n.b, n.c);
    if !n.k.is_empty() {
        out.push_str(",\"k\":[");
        for (i, k) in n.k.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            node_json(out, k);
        }
        out.push(']');
    }
    if !n.f.is_empty() {
        out.push_str(",\"f\":[");
        for (i, f) in n.f.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"n\":");
            json_str(out, &f.n);
            let _ = write!(out, ",\"b\":{},\"m\":{}}}", f.b, f.m);
        }
        out.push(']');
    }
    if let Some((b, c)) = n.o {
        let _ = write!(out, ",\"o\":{{\"b\":{b},\"c\":{c}}}");
    }
    out.push('}');
}

/// The whole `DiskIndex` JSON. `at_ms` is when the scan started, `ms` how long it took.
pub fn index_json(root: &str, at_ms: i64, ms: u64, entries: u64, tree: &Node) -> String {
    let mut out = String::with_capacity(64 * 1024);
    out.push_str("{\"at\":");
    json_str(&mut out, &iso_utc(at_ms));
    let _ = write!(out, ",\"ms\":{ms},\"root\":");
    json_str(&mut out, root);
    let _ = write!(out, ",\"engine\":\"mft\",\"entries\":{entries},\"partial\":false,\"tree\":");
    node_json(&mut out, tree);
    out.push('}');
    out
}

/// Milliseconds since 1970 as an ISO-8601 UTC time, like JavaScript's `toISOString()`.
pub fn iso_utc(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    // Howard Hinnant's days-to-civil.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mft::FileName;

    fn rec(parent: u64, name: &str, dir: bool, size: Option<u64>) -> Record {
        Record { name: Some(FileName { parent, name: name.into(), namespace: 1 }), is_dir: dir, size, modified: Some(1000), ..Default::default() }
    }

    const MB: u64 = 1024 * 1024;

    /// C:\ with Users\a (big.iso 20 MB + 3 small files), Small (1 MB), a junction, an orphan and a metafile.
    fn sample() -> Table {
        let mut t = Table::default();
        t.add_record(5, &rec(5, ".", true, None));
        t.add_record(0, &rec(5, "$MFT", false, Some(900 * MB)));
        t.add_record(16, &rec(5, "Users", true, None));
        t.add_record(17, &rec(16, "a", true, None));
        t.add_record(18, &rec(17, "big.iso", false, Some(20 * MB)));
        for i in 0..3u64 {
            t.add_record(19 + i, &rec(17, "s.txt", false, Some(3 * MB)));
        }
        t.add_record(22, &rec(5, "Small", true, None));
        t.add_record(23, &rec(22, "x", false, Some(MB)));
        let mut junction = rec(5, "Documents and Settings", true, None);
        junction.reparse_tag = Some(crate::mft::IO_REPARSE_TAG_MOUNT_POINT);
        t.add_record(24, &junction);
        t.add_record(25, &rec(999, "lost", false, Some(50 * MB)));
        t
    }

    #[test]
    fn build_matches_the_walker_shape() {
        let (tree, entries) = sample().build("C:\\");
        assert_eq!(entries, 9); // Users, Small, junction, a, big.iso, 3 small, x
        assert_eq!((tree.n.as_str(), tree.b, tree.c), ("C:\\", 30 * MB, 5));
        assert_eq!(tree.k.len(), 1); // Small (1 MB) is folded into the rest
        assert_eq!(tree.o, Some((MB, 1)));
        let a = &tree.k[0].k[0];
        assert_eq!((a.n.as_str(), a.b, a.c), ("a", 29 * MB, 4));
        assert_eq!(a.f, vec![BigFile { n: "big.iso".into(), b: 20 * MB, m: 1000 }]);
        assert_eq!(a.o, Some((9 * MB, 3)));
        assert_eq!(tree.k[0].o, None);
    }

    #[test]
    fn extension_records_and_usn_updates() {
        let mut t = sample();
        // A fragmented file: the base record has no $DATA, its extension record (base 26) has it.
        let mut base = rec(17, "frag.vhdx", false, None);
        base.has_attr_list = true;
        t.add_record(26, &base);
        t.add_record(40, &Record { base: 26, size: Some(100 * MB), ..Default::default() });
        assert_eq!(t.path_of(26, "C:\\").as_deref(), Some("C:\\Users\\a\\frag.vhdx"));
        assert_eq!(t.build("C:\\").0.b, 130 * MB);
        // The journal says: a new file in Small grew to 40 MB, big.iso was deleted.
        t.upsert(41, 22, Some("log.txt"), false);
        assert_eq!(t.set_size(41, 40 * MB, 5), 40 * MB as i64);
        assert_eq!(t.remove(18), 20 * MB);
        let (tree, _) = t.build("C:\\");
        assert_eq!(tree.b, 150 * MB);
        assert_eq!(tree.k[0].n, "Users");
        assert_eq!(tree.k[1].f[0].n, "log.txt");
        assert_eq!(t.path_of(5, "C:\\").as_deref(), Some("C:\\"));
    }

    #[test]
    fn parent_loops_do_not_hang() {
        let mut t = Table::default();
        t.add_record(5, &rec(5, ".", true, None));
        t.add_record(16, &rec(17, "a", true, None));
        t.add_record(17, &rec(16, "b", true, None));
        let (tree, entries) = t.build("D:\\");
        assert_eq!((tree.b, entries), (0, 0));
        assert_eq!(t.path_of(16, "D:\\"), None);
    }

    #[test]
    fn json_and_time() {
        assert_eq!(iso_utc(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_utc(1_764_892_800_123), "2025-12-05T00:00:00.123Z");
        assert_eq!(iso_utc(951_782_400_000), "2000-02-29T00:00:00.000Z");
        let mut s = String::new();
        json_str(&mut s, "a\"b\\c\nד");
        assert_eq!(s, r#""a\"b\\c\u000aד""#);
        let tree = Node { n: "C:\\".into(), b: 5, c: 1, o: Some((5, 1)), ..Default::default() };
        assert_eq!(index_json("C:\\", 0, 7, 1, &tree), r#"{"at":"1970-01-01T00:00:00.000Z","ms":7,"root":"C:\\","engine":"mft","entries":1,"partial":false,"tree":{"n":"C:\\","b":5,"c":1,"o":{"b":5,"c":1}}}"#);
    }

    #[test]
    fn a_name_kept_in_an_extension_record_is_used() {
        // A record that overflowed (many hard links) keeps its $FILE_NAME in an extension record, in either order.
        for ext_first in [false, true] {
            let mut t = sample();
            let base = Record { is_dir: true, has_attr_list: true, ..Default::default() };
            let mut ext = rec(16, "linked", false, None);
            ext.base = 30;
            let file = rec(30, "in.iso", false, Some(20 * MB));
            if ext_first {
                t.add_record(29, &ext);
                t.add_record(30, &base);
            } else {
                t.add_record(30, &base);
                t.add_record(50, &ext);
            }
            t.add_record(51, &file);
            assert_eq!(t.path_of(51, "C:\\").as_deref(), Some("C:\\Users\\linked\\in.iso"), "extension first: {ext_first}");
            assert_eq!(t.build("C:\\").0.b, 50 * MB);
        }
    }

    #[test]
    fn a_dos_alias_does_not_replace_the_long_name() {
        for ext_first in [false, true] {
            let mut t = sample();
            let mut long = rec(5, "Long name.bin", false, Some(20 * MB));
            long.has_attr_list = true;
            let mut dos = rec(5, "LONGNA~1.BIN", false, None);
            dos.name.as_mut().unwrap().namespace = 2;
            // Each of the two may be the one in the extension record.
            for (base, mut ext) in [(long.clone(), dos.clone()), (dos, long)] {
                ext.base = 30;
                if ext_first {
                    t.add_record(29, &ext);
                    t.add_record(30, &base);
                } else {
                    t.add_record(30, &base);
                    t.add_record(50, &ext);
                }
                assert_eq!(t.path_of(30, "C:\\").as_deref(), Some("C:\\Long name.bin"), "extension first: {ext_first}");
                t.remove(30);
            }
        }
    }

    #[test]
    fn damaged_sizes_do_not_overflow() {
        let mut t = sample();
        t.add_record(30, &rec(17, "bad1", false, Some(u64::MAX)));
        t.add_record(31, &rec(5, "bad2", false, Some(u64::MAX)));
        assert_eq!(t.build("C:\\").0.b, u64::MAX);
        t.set_size(30, 1, 0);
    }
}
