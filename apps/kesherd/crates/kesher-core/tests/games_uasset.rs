//! The same cases as `packages/core/src/uasset.test.ts`, with the bytes built the way `uasset-fake.test.ts` builds them.

// The test builder describes a whole package in plain tuples.
#![allow(clippy::type_complexity)]

use kesher_core::games::uasset::{header_bytes_needed, package_file_of, package_name_of, parse_uasset_header, uasset_summary, UassetSummary};

const EDITOR_ONLY: u32 = 0x8000_0000;

/// Little-endian byte writer.
#[derive(Default)]
struct W(Vec<u8>);

impl W {
    fn len(&self) -> usize {
        self.0.len()
    }
    fn u8s(&mut self, b: &[u8]) -> &mut Self {
        self.0.extend_from_slice(b);
        self
    }
    fn i32(&mut self, v: i64) -> &mut Self {
        self.u8s(&(v as i32).to_le_bytes())
    }
    fn u32(&mut self, v: u32) -> &mut Self {
        self.u8s(&v.to_le_bytes())
    }
    fn u16(&mut self, v: u16) -> &mut Self {
        self.u8s(&v.to_le_bytes())
    }
    fn i64(&mut self, v: i64) -> &mut Self {
        self.u8s(&v.to_le_bytes())
    }
    fn zeros(&mut self, n: usize) -> &mut Self {
        self.0.extend(std::iter::repeat_n(0u8, n));
        self
    }
    fn str(&mut self, s: &str) -> &mut Self {
        if s.is_empty() {
            return self.i32(0);
        }
        let units: Vec<u16> = s.encode_utf16().collect();
        if units.iter().all(|&u| u < 0x100) {
            self.i32(units.len() as i64 + 1);
            for u in units {
                self.0.push(u as u8);
            }
            self.0.push(0);
        } else {
            self.i32(-(units.len() as i64 + 1));
            for u in units {
                self.u16(u);
            }
            self.u16(0);
        }
        self
    }
}

#[derive(Clone)]
struct Spec {
    legacy: i64,
    ue4: i64,
    ue5: i64,
    unversioned: bool,
    flags: u32,
    engine: Option<[u16; 3]>,
    names: Vec<String>,
    imports: Vec<[i64; 4]>,
    exports: Vec<(i64, i64, i64, i64, bool)>,
    soft: Vec<i64>,
    thumbnails: i64,
    tags: Option<Vec<(String, String, Vec<(String, String)>)>>,
}

fn build(spec: &Spec) -> Vec<u8> {
    let (ue4, ue5, flags) = (spec.ue4, spec.ue5, spec.flags);
    let editor = flags & EDITOR_ONLY == 0;
    let summary = |o: &[i64; 7]| -> W {
        let [total, names, exports, imports, soft, thumbs, registry] = *o;
        let mut w = W::default();
        w.u32(0x9e2a_83c1).i32(spec.legacy);
        let layout = spec.legacy.max(-9);
        if layout != -4 {
            w.i32(864);
        }
        w.i32(if spec.unversioned { 0 } else { ue4 });
        if layout <= -8 {
            w.i32(if spec.unversioned { 0 } else { ue5 });
        }
        w.i32(0);
        if layout <= -9 {
            w.zeros(20).i32(total);
        }
        w.i32(if spec.unversioned { 0 } else { 1 });
        if !spec.unversioned {
            w.zeros(16).i32(3);
        }
        if layout > -9 {
            if ue5 >= 1016 {
                w.zeros(20);
            }
            w.i32(total);
        }
        w.str("None").u32(flags).i32(spec.names.len() as i64).i32(names);
        if ue5 >= 1008 {
            w.i32(0).i32(0);
        }
        if editor && ue4 >= 516 {
            w.str("");
        }
        if ue4 >= 459 {
            w.i32(0).i32(0);
        }
        w.i32(spec.exports.len() as i64).i32(exports).i32(spec.imports.len() as i64).i32(imports);
        if ue5 >= 1015 {
            w.zeros(16);
        }
        if ue5 >= 1014 {
            w.i32(0);
        }
        w.i32(0);
        if ue4 >= 384 {
            w.i32(spec.soft.len() as i64).i32(soft);
        }
        if ue4 >= 510 {
            w.i32(0);
        }
        w.i32(thumbs);
        if ue5 >= 1018 {
            w.i32(0).i32(0);
        }
        if ue5 < 1016 {
            w.zeros(16);
        }
        if editor && ue4 >= 518 {
            w.zeros(16);
        }
        w.i32(1).i32(spec.exports.len() as i64).i32(spec.names.len() as i64);
        let [ma, mi, pa] = spec.engine.unwrap_or([0, 0, 0]);
        w.u16(ma).u16(mi).u16(pa).u32(123).str("++UE+Release");
        w.u16(ma).u16(mi).u16(pa).u32(123).str("++UE+Release");
        w.u32(0).i32(0).u32(0).i32(0);
        if layout > -7 {
            w.i32(0);
        }
        w.i32(registry).i64(total).i32(0).i32(0).i32(0).i32(0);
        if ue5 >= 1001 {
            w.i32(0);
        }
        if ue5 >= 1002 {
            w.i64(0);
        }
        if ue5 >= 1009 {
            w.i32(-1);
        }
        w
    };
    let head = summary(&[0; 7]).len();
    let mut body = W::default();
    let at = |b: &W| (head + b.len()) as i64;
    let names_at = at(&body);
    for n in &spec.names {
        body.str(n);
        if ue4 >= 504 {
            body.u16(0).u16(0);
        }
    }
    let imports_at = at(&body);
    for [cp, cn, outer, name] in &spec.imports {
        body.i32(*cp).i32(0).i32(*cn).i32(0).i32(*outer).i32(*name).i32(0);
        if ue4 >= 520 && editor {
            body.i32(0).i32(0);
        }
        if ue5 >= 1003 {
            body.i32(0);
        }
    }
    let exports_at = at(&body);
    for (cls, sup, outer, name, is_asset) in &spec.exports {
        body.i32(*cls).i32(*sup);
        if ue4 >= 508 {
            body.i32(0);
        }
        body.i32(*outer).i32(*name).i32(0).u32(0);
        if ue4 >= 511 {
            body.i64(100).i64(0);
        } else {
            body.i32(100).i32(0);
        }
        body.i32(0).i32(0).i32(0);
        if ue5 < 1005 {
            body.zeros(16);
        }
        if ue5 >= 1006 {
            body.i32(0);
        }
        body.u32(0);
        if ue4 >= 365 {
            body.i32(0);
        }
        if ue4 >= 485 {
            body.i32(i64::from(*is_asset));
        }
        if ue5 >= 1003 {
            body.i32(0);
        }
        if ue4 >= 507 {
            body.zeros(20);
        }
        if ue5 >= 1010 {
            body.zeros(16);
        }
    }
    let soft_at = if spec.soft.is_empty() { 0 } else { at(&body) };
    for s in &spec.soft {
        body.i32(*s).i32(0);
    }
    let thumbs_at = if spec.thumbnails > 0 { at(&body) } else { 0 };
    if spec.thumbnails > 0 {
        body.i32(spec.thumbnails);
        for _ in 0..spec.thumbnails {
            body.str("Blueprint").str("BP_Door").i32(0);
        }
    }
    let registry_at = if spec.tags.is_some() { at(&body) } else { 0 };
    if let Some(tags) = &spec.tags {
        if ue4 >= 521 && editor {
            body.i64(0);
        }
        body.i32(tags.len() as i64);
        for (object, cls, kv) in tags {
            body.str(object).str(cls).i32(kv.len() as i64);
            for (k, v) in kv {
                body.str(k).str(v);
            }
        }
    }
    let total = at(&body);
    let sum = summary(&[total, names_at, exports_at, imports_at, soft_at, thumbs_at, registry_at]);
    assert_eq!(sum.len(), head);
    let mut out = sum.0;
    out.extend_from_slice(&body.0);
    out
}

fn door_spec(legacy: i64, ue4: i64, ue5: i64) -> Spec {
    let names = ["/Script/CoreUObject", "/Script/Engine", "Class", "Package", "Blueprint", "BlueprintGeneratedClass", "Actor", "BP_Door", "BP_Door_C", "/Game/Props/SM_Door", "StaticMesh", "SM_Door", "/Game/Audio/S_Creak", "Default__BP_Door_C"];
    Spec {
        legacy,
        ue4,
        ue5,
        unversioned: false,
        flags: 0,
        engine: Some(if ue5 != 0 { [5, 3, 2] } else { [4, 27, 2] }),
        names: names.iter().map(|s| s.to_string()).collect(),
        imports: vec![[0, 3, 0, 1], [0, 2, -1, 4], [0, 2, -1, 5], [0, 2, -1, 6], [0, 3, 0, 9], [1, 10, -5, 11]],
        exports: vec![(-2, 0, 0, 7, true), (-3, -4, 0, 8, false), (2, 0, 0, 13, false)],
        soft: vec![12],
        thumbnails: 1,
        tags: Some(vec![("/Game/BP/BP_Door.BP_Door".into(), "/Script/Engine.Blueprint".into(), vec![("ParentClass".into(), "/Script/CoreUObject.Class'/Script/Engine.Actor'".into()), ("BlueprintType".into(), "BPTYPE_Normal".into())])]),
    }
}

fn summary_of(name: &str, class: &str, kind: &str, parent: Option<&str>) -> UassetSummary {
    UassetSummary { name: Some(name.into()), class_name: Some(class.into()), kind: Some(kind.into()), parent: parent.map(str::to_string) }
}

fn export_names(h: &kesher_core::games::uasset::UassetHeader) -> Vec<&str> {
    h.exports.iter().map(|e| e.object_name.as_str()).collect()
}

#[test]
fn reads_a_ue53_blueprint_header() {
    let h = parse_uasset_header(&build(&door_spec(-8, 522, 1010)));
    assert!(h.ok);
    assert!(h.problems.is_empty());
    assert_eq!(h.engine.as_deref(), Some("5.3.2"));
    assert_eq!(h.file_version_ue5, Some(1010));
    assert!(!h.unversioned);
    let ex: Vec<(&str, &str, &str)> = h.exports.iter().map(|e| (e.object_name.as_str(), e.class_name.as_str(), e.super_name.as_deref().unwrap_or(""))).collect();
    assert_eq!(ex, vec![("BP_Door", "Blueprint", ""), ("BP_Door_C", "BlueprintGeneratedClass", "Actor"), ("Default__BP_Door_C", "BP_Door_C", "")]);
    assert_eq!(h.hard_packages, vec!["/Script/Engine", "/Game/Props/SM_Door"]);
    assert_eq!(h.soft_packages, vec!["/Game/Audio/S_Creak"]);
    assert_eq!(h.thumbnails, 1);
    assert_eq!(h.tags[0].get("BlueprintType"), Some("BPTYPE_Normal"));
    assert_eq!(uasset_summary(&h, Some("BP_Door")), summary_of("BP_Door", "Blueprint", "Blueprint", Some("Actor")));
}

#[test]
fn reads_ue427_ue50_and_ue54_layouts() {
    for (legacy, ue4, ue5) in [(-7, 522, 0), (-8, 522, 1004), (-8, 522, 1012), (-8, 522, 1017)] {
        let h = parse_uasset_header(&build(&door_spec(legacy, ue4, ue5)));
        assert!(h.ok, "{ue4}/{ue5}");
        assert!(h.problems.is_empty(), "{ue4}/{ue5}");
        assert_eq!(uasset_summary(&h, Some("BP_Door")).parent.as_deref(), Some("Actor"), "{ue4}/{ue5}");
        assert_eq!(h.hard_packages.len(), 2);
    }
    assert_eq!(parse_uasset_header(&build(&door_spec(-7, 522, 0))).engine.as_deref(), Some("4.27.2"));
}

#[test]
fn reads_ue58_packages_format_minus_9() {
    let mut spec = door_spec(-9, 522, 1018);
    spec.engine = Some([5, 8, 4]);
    let bytes = build(&spec);
    let h = parse_uasset_header(&bytes);
    assert!(h.ok);
    assert!(h.problems.is_empty());
    assert!(h.warnings.is_empty());
    assert_eq!(h.engine.as_deref(), Some("5.8.4"));
    assert_eq!(h.legacy_version, Some(-9));
    assert_eq!(h.file_version_ue5, Some(1018));
    assert_eq!(h.soft_packages, vec!["/Game/Audio/S_Creak"]);
    assert_eq!(h.thumbnails, 1);
    assert_eq!(uasset_summary(&h, Some("BP_Door")), summary_of("BP_Door", "Blueprint", "Blueprint", Some("Actor")));
    assert_eq!(header_bytes_needed(&bytes), Some(bytes.len() as i64));
    spec.unversioned = true;
    spec.flags = EDITOR_ONLY | 0x2000;
    spec.tags = None;
    let cooked = parse_uasset_header(&build(&spec));
    assert_eq!(export_names(&cooked), vec!["BP_Door", "BP_Door_C", "Default__BP_Door_C"]);
}

#[test]
fn a_newer_unreal_reads_with_a_soft_warning() {
    for (legacy, ue5, warnings) in [(-9, 1021, 1), (-10, 1018, 1), (-11, 1025, 2)] {
        let mut spec = door_spec(legacy, 522, ue5);
        spec.engine = Some([5, 9, 0]);
        let h = parse_uasset_header(&build(&spec));
        assert!(h.ok, "{legacy}/{ue5}");
        assert!(h.problems.is_empty(), "{legacy}/{ue5}");
        assert_eq!(h.warnings.len(), warnings, "{legacy}/{ue5}");
        assert!(h.warnings[0].contains("newer Unreal"));
        assert_eq!(uasset_summary(&h, Some("BP_Door")).parent.as_deref(), Some("Actor"));
    }
    let mut junk = build(&door_spec(-9, 522, 1018));
    junk[4..8].copy_from_slice(&(-1000i32).to_le_bytes());
    assert!(!parse_uasset_header(&junk).ok);
}

#[test]
fn an_older_ue4_file_still_reads() {
    let mut spec = door_spec(-7, 508, 0);
    spec.soft = vec![];
    spec.tags = None;
    let h = parse_uasset_header(&build(&spec));
    assert!(h.ok);
    assert!(h.problems.is_empty());
    assert_eq!(h.exports[1].super_name.as_deref(), Some("Actor"));
}

#[test]
fn unversioned_packages_guess_the_layout() {
    for ue5 in [1004, 1009, 1012] {
        let mut spec = door_spec(-8, 522, ue5);
        spec.unversioned = true;
        spec.flags = EDITOR_ONLY | 0x2000;
        spec.tags = None;
        let h = parse_uasset_header(&build(&spec));
        assert!(h.ok);
        assert!(h.unversioned);
        assert!(h.cooked);
        assert_eq!(export_names(&h), vec!["BP_Door", "BP_Door_C", "Default__BP_Door_C"], "ue5 {ue5}");
    }
}

#[test]
fn a_level_has_world_as_its_class() {
    let names = ["/Script/Engine", "Package", "Class", "World", "Level", "L_Main", "PersistentLevel", "StaticMeshActor", "Rock_1"];
    let spec = Spec {
        legacy: -8,
        ue4: 522,
        ue5: 1009,
        unversioned: false,
        flags: 0x20000,
        engine: Some([5, 3, 2]),
        names: names.iter().map(|s| s.to_string()).collect(),
        imports: vec![[0, 1, 0, 0], [0, 2, -1, 3], [0, 2, -1, 4], [0, 2, -1, 7]],
        exports: vec![(-2, 0, 0, 5, true), (-3, 0, 1, 6, false), (-4, 0, 2, 8, false)],
        soft: vec![],
        thumbnails: 0,
        tags: None,
    };
    let h = parse_uasset_header(&build(&spec));
    assert!(h.is_map);
    assert_eq!(uasset_summary(&h, Some("L_Main")), summary_of("L_Main", "World", "level", None));
    assert_eq!(h.exports[2].object_name, "Rock_1");
}

#[test]
fn utf16_names() {
    let mut spec = door_spec(-8, 522, 1010);
    spec.names[7] = "BP_דלת".into();
    let h = parse_uasset_header(&build(&spec));
    assert_eq!(h.exports[0].object_name, "BP_דלת");
}

#[test]
fn unterminated_names_are_reported_as_corrupt() {
    for name in ["BP_TestDoor", "BP_TestDoor_\u{2603}"] {
        let mut spec = door_spec(-8, 522, 1010);
        spec.names[7] = name.into();
        let mut bytes = build(&spec);
        let mut encoded = W::default();
        encoded.str(name);
        let start = bytes.windows(encoded.len()).position(|window| window == encoded.0.as_slice()).unwrap();
        bytes[start + encoded.len() - 1] = 1;

        let header = parse_uasset_header(&bytes);
        assert!(header.error.is_some() || !header.problems.is_empty(), "accepted {name} without a terminator");
        assert!(header.exports.is_empty());
    }
}

#[test]
fn not_a_package_byte_swapped_or_empty() {
    assert!(!parse_uasset_header(&[]).ok);
    let h = parse_uasset_header(b"hello world, this is not a package at all");
    assert!(h.error.unwrap_or_default().contains("Not an Unreal package"));
    let mut w = W::default();
    w.u32(0xc183_2a9e).zeros(64);
    assert!(parse_uasset_header(&w.0).error.unwrap_or_default().contains("byte-swapped"));
}

#[test]
fn every_truncation_returns_without_panicking() {
    let good = build(&door_spec(-8, 522, 1010));
    for n in 0..good.len() {
        let h = parse_uasset_header(&good[..n]);
        assert!(!h.ok || !h.problems.is_empty() || h.exports.len() == 3, "cut at {n}");
        let _ = header_bytes_needed(&good[..n]);
    }
    assert!(parse_uasset_header(&good).problems.is_empty());
    // Every other layout too.
    for (l, a, b) in [(-7, 522, 0), (-8, 522, 1018), (-9, 522, 1018)] {
        let g = build(&door_spec(l, a, b));
        for n in 0..g.len() {
            let _ = parse_uasset_header(&g[..n]);
        }
    }
}

#[test]
fn corruption_and_random_bytes_do_not_panic() {
    let good = build(&door_spec(-8, 522, 1010));
    let mut seed: u64 = 12345;
    let mut rnd = move || {
        seed = (seed.wrapping_mul(1_103_515_245).wrapping_add(12345)) & 0x7fff_ffff;
        seed as usize
    };
    for _ in 0..3000 {
        let mut b = good.clone();
        for _ in 0..1 + rnd() % 8 {
            let i = rnd() % b.len();
            b[i] = (rnd() % 256) as u8;
        }
        let _ = parse_uasset_header(&b);
    }
    for i in 0..500 {
        let mut b: Vec<u8> = (0..rnd() % 2048).map(|_| (rnd() % 256) as u8).collect();
        if i % 2 == 1 && b.len() >= 4 {
            b[..4].copy_from_slice(&[0xc1, 0x83, 0x2a, 0x9e]);
        }
        let _ = parse_uasset_header(&b);
    }
}

#[test]
fn huge_counts_and_lengths_are_refused() {
    let good = build(&door_spec(-8, 522, 1010));
    // Every 4-byte word set to a huge value in turn.
    for at in (0..good.len().saturating_sub(4)).step_by(4) {
        for v in [i32::MAX, i32::MIN, -1] {
            let mut b = good.clone();
            b[at..at + 4].copy_from_slice(&v.to_le_bytes());
            let _ = parse_uasset_header(&b);
        }
    }
}

#[test]
fn package_names_and_files() {
    assert_eq!(package_name_of("Content/Props/SM_Rock.uasset").as_deref(), Some("/Game/Props/SM_Rock"));
    assert_eq!(package_name_of("Content\\Maps\\L_Main.UMAP").as_deref(), Some("/Game/Maps/L_Main"));
    assert_eq!(package_name_of("Source/X.cpp"), None);
    assert_eq!(package_name_of("Content/.uasset"), None);
    assert_eq!(package_name_of("é"), None);
    assert_eq!(package_file_of("/Game/Props/SM_Rock").as_deref(), Some("Content/Props/SM_Rock"));
    assert_eq!(package_file_of("/Script/Engine"), None);
    assert_eq!(package_file_of("/Game/../x"), None);
}

// ---------------------------------------------------------------------------------------------------------------
// Golden: what tools/identity/fixtures/uasset.ts wrote from the TypeScript.
// ---------------------------------------------------------------------------------------------------------------

use kesher_core::games::uasset::UassetHeader;
use kesher_core::json::Value;

fn obj(members: Vec<(&str, Option<Value>)>) -> Value {
    Value::Obj(members.into_iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), v))).collect())
}

fn texts(v: &[String]) -> Value {
    Value::Arr(v.iter().map(Value::text).collect())
}

fn int(v: i64) -> Value {
    Value::Num(v.to_string())
}

/// The header with the TypeScript's member names (a member it leaves out is left out).
fn header_value(h: &UassetHeader) -> Value {
    let imports = h.imports.iter().map(|i| {
        obj(vec![("classPackage", Some(Value::text(&i.class_package))), ("className", Some(Value::text(&i.class_name))), ("objectName", Some(Value::text(&i.object_name))), ("outer", Some(int(i.outer)))])
    });
    let exports = h.exports.iter().map(|e| {
        obj(vec![
            ("className", Some(Value::text(&e.class_name))),
            ("superName", e.super_name.as_ref().map(Value::text)),
            ("objectName", Some(Value::text(&e.object_name))),
            ("outer", Some(int(e.outer))),
            ("serialSize", Some(int(e.serial_size))),
            ("isAsset", Some(Value::Bool(e.is_asset))),
        ])
    });
    let tags = h.tags.iter().map(|t| {
        let map = t.tags.iter().map(|(k, v)| (k.clone(), Value::text(v))).collect();
        obj(vec![("object", Some(Value::text(&t.object))), ("className", Some(Value::text(&t.class_name))), ("tags", Some(Value::Obj(map)))])
    });
    obj(vec![
        ("ok", Some(Value::Bool(h.ok))),
        ("error", h.error.as_ref().map(Value::text)),
        ("problems", Some(texts(&h.problems))),
        ("warnings", Some(texts(&h.warnings))),
        ("legacyVersion", h.legacy_version.map(int)),
        ("fileVersionUE4", h.file_version_ue4.map(int)),
        ("fileVersionUE5", h.file_version_ue5.map(int)),
        ("licenseeVersion", h.licensee_version.map(int)),
        ("unversioned", Some(Value::Bool(h.unversioned))),
        ("engine", h.engine.as_ref().map(Value::text)),
        ("packageName", h.package_name.as_ref().map(Value::text)),
        ("packageFlags", Some(int(i64::from(h.package_flags)))),
        ("isMap", Some(Value::Bool(h.is_map))),
        ("cooked", Some(Value::Bool(h.cooked))),
        ("totalHeaderSize", h.total_header_size.map(int)),
        ("names", Some(texts(&h.names))),
        ("imports", Some(Value::Arr(imports.collect()))),
        ("exports", Some(Value::Arr(exports.collect()))),
        ("hardPackages", Some(texts(&h.hard_packages))),
        ("softPackages", Some(texts(&h.soft_packages))),
        ("tags", Some(Value::Arr(tags.collect()))),
        ("thumbnails", Some(int(h.thumbnails))),
    ])
}

/// Member order is not compared: the TypeScript adds optional members after the fixed ones.
fn sorted(v: &Value) -> Value {
    match v {
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        Value::Arr(a) => Value::Arr(a.iter().map(sorted).collect()),
        other => other.clone(),
    }
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn golden_headers_and_names_match_the_typescript() {
    let mut wrong = Vec::new();
    for line in include_str!("fixtures/games-uasset.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let text = |k: &str| case.get(k).and_then(Value::as_str).unwrap_or_default();
        match text("fn") {
            "header" => {
                let bytes = unhex(text("hex"));
                let h = parse_uasset_header(&bytes);
                let needed = header_bytes_needed(&bytes).map_or(Value::Null, int);
                if text("name") == "corrupt 7" {
                    // This fixture has an unterminated FString that the TypeScript reader accepts.
                    assert!(!h.ok);
                    assert_eq!(h.error.as_deref(), Some("Missing string terminator."));
                    assert_eq!(needed, Value::Null);
                    continue;
                }
                if sorted(&header_value(&h)) != sorted(case.get("header").unwrap()) || &needed != case.get("needed").unwrap() {
                    wrong.push(format!("{}\n  rust {}\n  ts   {}", text("name"), header_value(&h).write(), case.get("header").unwrap().write()));
                }
                let s = uasset_summary(&h, Some("BP_Door.uasset"));
                let want = case.get("summary").unwrap();
                let have = |k: &str| want.get(k).and_then(Value::as_str);
                if (have("name"), have("className"), have("kind"), have("parent")) != (s.name.as_deref(), s.class_name.as_deref(), s.kind.as_deref(), s.parent.as_deref()) {
                    wrong.push(format!("{}: summary {s:?} vs {}", text("name"), want.write()));
                }
            }
            "name" => assert_eq!(package_name_of(text("path")).map_or(Value::Null, Value::text), case.get("out").cloned().unwrap(), "{}", text("path")),
            _ => assert_eq!(package_file_of(text("pkg")).map_or(Value::Null, Value::text), case.get("out").cloned().unwrap(), "{}", text("pkg")),
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(4).cloned().collect::<Vec<_>>().join("\n"));
}
