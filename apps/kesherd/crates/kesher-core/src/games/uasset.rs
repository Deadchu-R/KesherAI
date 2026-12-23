//! Unreal package header reader: a port of the byte parsing in `packages/core/src/uasset.ts`.
//!
//! What a `.uasset` or `.umap` holds, read from its header with no engine: the package summary (file and engine
//! versions, flags), the name map, the import and export tables, the asset registry tags, the thumbnail count and the
//! packages it uses (hard: imported; soft: soft references). Library only, std only.
//!
//! The input is untrusted: every offset and count is bounds-checked, every loop is capped by a count limit and by the
//! bytes there are, and nothing is allocated from a length before those bytes are known to exist. Nothing panics;
//! corrupt input gives `ok: false` or a list of `problems`, the same as the TypeScript.

const PACKAGE_TAG: u32 = 0x9e2a_83c1;
const PACKAGE_TAG_SWAPPED: u32 = 0xc183_2a9e;
const PKG_CONTAINS_MAP: u32 = 0x20000;
const PKG_UNVERSIONED: u32 = 0x2000;
const PKG_FILTER_EDITOR_ONLY: u32 = 0x8000_0000;

// UE4 file versions where the layout changes.
const UE4_SERIALIZE_TEXT: i64 = 459;
const UE4_COMPATIBLE_ENGINE_VERSION: i64 = 444;
const UE4_ENGINE_VERSION_OBJECT: i64 = 336;
const UE4_LOAD_FOR_EDITOR_GAME: i64 = 365;
const UE4_SOFT_PACKAGE_REFS: i64 = 384;
const UE4_COOKED_ASSETS_IN_EDITOR: i64 = 485;
const UE4_NAME_HASHES: i64 = 504;
const UE4_PRELOAD_DEPENDENCIES: i64 = 507;
const UE4_TEMPLATE_INDEX: i64 = 508;
const UE4_SEARCHABLE_NAMES: i64 = 510;
const UE4_EXPORT_64BIT: i64 = 511;
const UE4_SOFT_OBJECT_PATH: i64 = 514;
const UE4_LOCALIZATION_ID: i64 = 516;
const UE4_PACKAGE_OWNER: i64 = 518;
const UE4_NON_OUTER_PACKAGE_IMPORT: i64 = 520;
const UE4_ASSETREGISTRY_DEPENDENCYFLAGS: i64 = 521;
const UE4_LATEST: i64 = 522;
// UE5 file versions where the layout changes.
const UE5_REMOVE_EXPORT_PACKAGE_GUID: i64 = 1005;
const UE5_OPTIONAL_RESOURCES: i64 = 1003;
const UE5_EXPORT_IS_INHERITED: i64 = 1006;
const UE5_SOFT_OBJECT_PATH_LIST: i64 = 1008;
const UE5_SCRIPT_SERIALIZATION_OFFSET: i64 = 1010;
const UE5_METADATA_OFFSET: i64 = 1014;
const UE5_VERSE_CELLS: i64 = 1015;
const UE5_PACKAGE_SAVED_HASH: i64 = 1016;
const UE5_IMPORT_TYPE_HIERARCHIES: i64 = 1018;
const UE5_LATEST: i64 = 1018;
/// The newest legacy package format known (-9: SavedHash and TotalHeaderSize before the custom versions).
const LEGACY_LATEST: i64 = -9;
/// Legacy formats below this are not taken for packages at all.
const LEGACY_FLOOR: i64 = -32;

const MAX_NAMES: i64 = 500_000;
const MAX_TABLE: i64 = 200_000;
const MAX_STRING: i64 = 1 << 20;
const MAX_TAG_OBJECTS: i64 = 2000;
const MAX_TAGS: i64 = 5000;
/// Tag values longer than this (in UTF-16 units) are cut.
const TAG_VALUE_CHARS: usize = 400;
/// Largest integer a JavaScript number holds exactly (an i64 beyond it is "NaN" in the TypeScript).
const MAX_SAFE: i64 = 9_007_199_254_740_991;

/// One imported object: something of another package this one uses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UassetImport {
    pub class_package: String,
    pub class_name: String,
    pub object_name: String,
    /// The import or export it sits in (<0 import, >0 export, 0 none).
    pub outer: i64,
}

/// One exported object: something this package holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UassetExport {
    pub class_name: String,
    /// For a class: its parent class's name.
    pub super_name: Option<String>,
    pub object_name: String,
    pub outer: i64,
    pub serial_size: i64,
    pub is_asset: bool,
}

/// One object's asset registry tags (insertion order, first value of a key wins).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UassetTags {
    pub object: String,
    pub class_name: String,
    pub tags: Vec<(String, String)>,
}

impl UassetTags {
    /// The value of a tag.
    pub fn get(&self, key: &str) -> Option<&str> {
        self.tags.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }
}

/// What a package header says.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct UassetHeader {
    /// False when not even the summary could be read (see `error`).
    pub ok: bool,
    pub error: Option<String>,
    /// Parts that could not be read (the rest is still there).
    pub problems: Vec<String>,
    /// Soft notes that do not stop the read.
    pub warnings: Vec<String>,
    pub legacy_version: Option<i64>,
    pub file_version_ue4: Option<i64>,
    pub file_version_ue5: Option<i64>,
    pub licensee_version: Option<i64>,
    pub unversioned: bool,
    pub engine: Option<String>,
    pub package_name: Option<String>,
    pub package_flags: u32,
    pub is_map: bool,
    pub cooked: bool,
    pub total_header_size: Option<i64>,
    pub names: Vec<String>,
    pub imports: Vec<UassetImport>,
    pub exports: Vec<UassetExport>,
    pub hard_packages: Vec<String>,
    pub soft_packages: Vec<String>,
    pub tags: Vec<UassetTags>,
    pub thumbnails: i64,
}

/// Why a read stopped: the bytes ended, or the content makes no sense.
#[derive(Debug)]
enum Fail {
    Short,
    Bad(&'static str),
}

type R<T> = Result<T, Fail>;

/// A little-endian cursor that returns `Fail::Short` instead of reading past the end.
struct Cursor<'a> {
    bytes: &'a [u8],
    pos: i64,
}

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8], pos: i64) -> Self {
        Cursor { bytes, pos }
    }

    /// Takes `n` bytes; the slice is inside `bytes` or it is `Short`.
    fn take(&mut self, n: i64) -> R<&'a [u8]> {
        let len = self.bytes.len() as i64;
        if n < 0 || self.pos < 0 || n > len || self.pos > len - n {
            return Err(Fail::Short);
        }
        let at = self.pos as usize;
        self.pos += n;
        Ok(&self.bytes[at..at + n as usize])
    }

    fn i32(&mut self) -> R<i64> {
        let b = self.take(4)?;
        Ok(i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as i64)
    }

    fn u32(&mut self) -> R<u32> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn u16(&mut self) -> R<u16> {
        let b = self.take(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    /// An i64; one beyond the exact range of a JS number is `i64::MIN` (the TypeScript's NaN: fails `>= 0`).
    fn i64(&mut self) -> R<i64> {
        let b = self.take(8)?;
        let v = i64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]);
        Ok(if !(-MAX_SAFE..=MAX_SAFE).contains(&v) { i64::MIN } else { v })
    }

    fn skip(&mut self, n: i64) -> R<()> {
        self.take(n).map(|_| ())
    }

    /// An FString: length (negative: UTF-16), the characters, a trailing NUL.
    fn fstring(&mut self) -> R<String> {
        let len = self.i32()?;
        if len == 0 {
            return Ok(String::new());
        }
        if len > 0 {
            if len > MAX_STRING {
                return Err(Fail::Bad("string too long"));
            }
            let b = self.take(len)?;
            let text = b.strip_suffix(&[0]).ok_or(Fail::Bad("Missing string terminator."))?;
            return Ok(text.iter().map(|&c| c as char).collect());
        }
        if len < -MAX_STRING {
            return Err(Fail::Bad("string too long"));
        }
        let n = -len;
        let b = self.take(n * 2)?;
        let text = b.strip_suffix(&[0, 0]).ok_or(Fail::Bad("Missing string terminator."))?;
        let units: Vec<u16> = text.as_chunks::<2>().0.iter().copied().map(u16::from_le_bytes).collect();
        Ok(String::from_utf16_lossy(&units))
    }
}

/// The summary's fields this reader uses.
struct Summary {
    legacy: i64,
    layout: i64,
    saved_ue4: i64,
    saved_ue5: i64,
    ue4: i64,
    ue5: i64,
    licensee: i64,
    unversioned: bool,
    total_header_size: i64,
    package_name: String,
    flags: u32,
    name_count: i64,
    name_offset: i64,
    export_count: i64,
    export_offset: i64,
    import_count: i64,
    import_offset: i64,
    soft_ref_count: i64,
    soft_ref_offset: i64,
    thumbnail_offset: i64,
    engine: Option<String>,
    asset_registry_offset: i64,
    end: i64,
}

impl Summary {
    fn editor_only(&self) -> bool {
        self.flags & PKG_FILTER_EDITOR_ONLY == 0
    }
}

/// One layout to try: file versions and, for a legacy format newer than known, the known format to read it as.
#[derive(Clone, Copy)]
struct Guess {
    ue4: i64,
    ue5: i64,
    layout: Option<i64>,
}

/// "5.3.2" from an FEngineVersion, or None when it is empty.
fn engine_version(c: &mut Cursor) -> R<Option<String>> {
    let major = c.u16()?;
    let minor = c.u16()?;
    let patch = c.u16()?;
    c.u32()?; // changelist
    c.fstring()?; // branch
    Ok(if major != 0 { Some(format!("{major}.{minor}.{patch}")) } else { None })
}

fn read_summary(bytes: &[u8], guess: Option<Guess>) -> R<Summary> {
    let mut c = Cursor::new(bytes, 0);
    let tag = c.u32()?;
    if tag == PACKAGE_TAG_SWAPPED {
        return Err(Fail::Bad("This package was saved byte-swapped (a console build): not read here."));
    }
    if tag != PACKAGE_TAG {
        return Err(Fail::Bad("Not an Unreal package (.uasset/.umap)."));
    }
    let legacy = c.i32()?;
    if !(LEGACY_FLOOR..0).contains(&legacy) {
        return Err(Fail::Bad("Unknown package format."));
    }
    let layout = if legacy < LEGACY_LATEST { guess.and_then(|g| g.layout).unwrap_or(LEGACY_LATEST) } else { legacy };
    if layout != -4 {
        c.i32()?; // LegacyUE3Version
    }
    let mut ue4 = c.i32()?;
    let mut ue5 = if layout <= -8 { c.i32()? } else { 0 };
    let licensee = c.i32()?;
    let saved_ue4 = ue4;
    let saved_ue5 = ue5;
    let mut total_header_size = 0;
    if layout <= -9 {
        c.skip(20)?; // SavedHash
        total_header_size = c.i32()?;
    }
    if layout <= -2 {
        let n = c.i32()?;
        if !(0..=10_000).contains(&n) {
            return Err(Fail::Bad("Bad custom version count."));
        }
        for _ in 0..n {
            if layout < -5 {
                c.skip(20)?;
            } else if layout < -2 {
                c.skip(20)?;
                c.fstring()?;
            } else {
                c.skip(8)?;
            }
        }
    }
    let unversioned = ue4 == 0 && ue5 == 0 && licensee == 0;
    if unversioned {
        ue4 = guess.map_or(UE4_LATEST, |g| g.ue4);
        ue5 = if layout <= -8 { guess.map_or(UE5_LATEST, |g| g.ue5) } else { 0 };
    } else if let Some(g) = guess {
        ue4 = g.ue4;
        ue5 = g.ue5;
    }
    if layout > -9 {
        if ue5 >= UE5_PACKAGE_SAVED_HASH {
            c.skip(20)?;
        }
        total_header_size = c.i32()?;
    }
    let package_name = c.fstring()?;
    let flags = c.u32()?;
    let editor_only = flags & PKG_FILTER_EDITOR_ONLY == 0;
    let name_count = c.i32()?;
    let name_offset = c.i32()?;
    if ue5 >= UE5_SOFT_OBJECT_PATH_LIST {
        c.skip(8)?;
    }
    if editor_only && ue4 >= UE4_LOCALIZATION_ID {
        c.fstring()?;
    }
    if ue4 >= UE4_SERIALIZE_TEXT {
        c.skip(8)?;
    }
    let export_count = c.i32()?;
    let export_offset = c.i32()?;
    let import_count = c.i32()?;
    let import_offset = c.i32()?;
    if ue5 >= UE5_VERSE_CELLS {
        c.skip(16)?;
    }
    if ue5 >= UE5_METADATA_OFFSET {
        c.skip(4)?;
    }
    c.i32()?; // DependsOffset
    let (mut soft_ref_count, mut soft_ref_offset) = (0, 0);
    if ue4 >= UE4_SOFT_PACKAGE_REFS {
        soft_ref_count = c.i32()?;
        soft_ref_offset = c.i32()?;
    }
    if ue4 >= UE4_SEARCHABLE_NAMES {
        c.skip(4)?;
    }
    let thumbnail_offset = c.i32()?;
    if ue5 >= UE5_IMPORT_TYPE_HIERARCHIES {
        c.skip(8)?;
    }
    if ue5 < UE5_PACKAGE_SAVED_HASH {
        c.skip(16)?; // Guid
    }
    if editor_only && ue4 >= UE4_PACKAGE_OWNER {
        c.skip(16)?; // PersistentGuid
        if ue4 < UE4_NON_OUTER_PACKAGE_IMPORT {
            c.skip(16)?;
        }
    }
    let generations = c.i32()?;
    if !(0..=100_000).contains(&generations) {
        return Err(Fail::Bad("Bad generation count."));
    }
    c.skip(generations * 8)?;
    let mut engine = None;
    if ue4 >= UE4_ENGINE_VERSION_OBJECT {
        engine = engine_version(&mut c)?;
    } else {
        c.skip(4)?;
    }
    if ue4 >= UE4_COMPATIBLE_ENGINE_VERSION {
        let compatible = engine_version(&mut c)?;
        engine = engine.or(compatible);
    }
    c.u32()?; // CompressionFlags
    if c.i32()? != 0 {
        return Err(Fail::Bad("This package is compressed (an old cook): not read here."));
    }
    c.u32()?; // PackageSource
    let extra = c.i32()?;
    if !(0..=10_000).contains(&extra) {
        return Err(Fail::Bad("Bad package list."));
    }
    for _ in 0..extra {
        c.fstring()?;
    }
    if layout > -7 {
        c.skip(4)?;
    }
    let asset_registry_offset = c.i32()?;
    Ok(Summary {
        legacy,
        layout,
        saved_ue4,
        saved_ue5,
        ue4,
        ue5,
        licensee,
        unversioned,
        total_header_size,
        package_name,
        flags,
        name_count,
        name_offset,
        export_count,
        export_offset,
        import_count,
        import_offset,
        soft_ref_count,
        soft_ref_offset,
        thumbnail_offset,
        engine,
        asset_registry_offset,
        end: c.pos,
    })
}

/// The bytes one import takes, for a version.
fn import_size(s: &Summary) -> i64 {
    let mut n = 8 + 8 + 4 + 8;
    if s.ue4 >= UE4_NON_OUTER_PACKAGE_IMPORT && s.editor_only() {
        n += 8;
    }
    if s.ue5 >= UE5_OPTIONAL_RESOURCES {
        n += 4;
    }
    n
}

/// The bytes one export takes, for a version.
fn export_size(s: &Summary) -> i64 {
    let mut n = 4 + 4 + 4 + 8 + 4;
    if s.ue4 >= UE4_TEMPLATE_INDEX {
        n += 4;
    }
    n += if s.ue4 >= UE4_EXPORT_64BIT { 16 } else { 8 };
    n += 12;
    if s.ue5 < UE5_REMOVE_EXPORT_PACKAGE_GUID {
        n += 16;
    }
    if s.ue5 >= UE5_EXPORT_IS_INHERITED {
        n += 4;
    }
    n += 4;
    if s.ue4 >= UE4_LOAD_FOR_EDITOR_GAME {
        n += 4;
    }
    if s.ue4 >= UE4_COOKED_ASSETS_IN_EDITOR {
        n += 4;
    }
    if s.ue5 >= UE5_OPTIONAL_RESOURCES {
        n += 4;
    }
    if s.ue4 >= UE4_PRELOAD_DEPENDENCIES {
        n += 20;
    }
    if s.ue5 >= UE5_SCRIPT_SERIALIZATION_OFFSET {
        n += 16;
    }
    n
}

struct Tables {
    names: Vec<String>,
    imports: Vec<UassetImport>,
    exports: Vec<UassetExport>,
}

/// Whether a name looks like a real FName (printable, not empty, not huge).
fn good_name(n: &str) -> bool {
    !n.is_empty() && n.encode_utf16().count() < 1024 && !n.chars().any(|c| (c as u32) < 0x20)
}

/// `names[i]` or `names[i]_{num-1}`; Err when the index is out of range.
fn name_at(names: &[String], i: i64, num: i64) -> R<String> {
    if i < 0 || i as u64 >= names.len() as u64 || num < 0 {
        return Err(Fail::Bad("Name index out of range."));
    }
    let n = &names[i as usize];
    Ok(if num > 0 { format!("{n}_{}", num - 1) } else { n.clone() })
}

fn read_tables(bytes: &[u8], s: &Summary) -> R<Tables> {
    let header = s.total_header_size.min(bytes.len() as i64);
    let (isz, esz) = (import_size(s), export_size(s));
    let in_header = |off: i64, count: i64, size: i64| count == 0 || (off >= s.end && off + count * size <= s.total_header_size);
    if s.total_header_size < s.end || !(0..=MAX_NAMES).contains(&s.name_count) || !(0..=MAX_TABLE).contains(&s.import_count) || !(0..=MAX_TABLE).contains(&s.export_count) {
        return Err(Fail::Bad("Bad table counts."));
    }
    if !in_header(s.name_offset, s.name_count, 5) || !in_header(s.import_offset, s.import_count, isz) || !in_header(s.export_offset, s.export_count, esz) {
        return Err(Fail::Bad("Table outside the header."));
    }
    if header < s.total_header_size && s.name_offset.max(s.import_offset + s.import_count * isz).max(s.export_offset + s.export_count * esz) > header {
        return Err(Fail::Short);
    }

    let mut c = Cursor::new(bytes, s.name_offset);
    let mut names: Vec<String> = Vec::new();
    for _ in 0..s.name_count {
        let n = c.fstring()?;
        if !good_name(&n) {
            return Err(Fail::Bad("Bad name."));
        }
        names.push(n);
        if s.ue4 >= UE4_NAME_HASHES {
            c.skip(4)?;
        }
    }
    let fname = |cur: &mut Cursor| -> R<String> {
        let i = cur.i32()?;
        let num = cur.i32()?;
        name_at(&names, i, num)
    };
    let in_range = |idx: i64| if idx < 0 { -idx - 1 < s.import_count } else { idx == 0 || idx - 1 < s.export_count };

    let mut imports: Vec<UassetImport> = Vec::new();
    c.pos = s.import_offset;
    for _ in 0..s.import_count {
        let start = c.pos;
        let class_package = fname(&mut c)?;
        let class_name = fname(&mut c)?;
        let outer = c.i32()?;
        let object_name = fname(&mut c)?;
        if !in_range(outer) {
            return Err(Fail::Bad("Import outer out of range."));
        }
        imports.push(UassetImport { class_package, class_name, object_name, outer });
        c.pos = start + isz;
    }

    let mut raw: Vec<(i64, i64, UassetExport)> = Vec::new();
    c.pos = s.export_offset;
    for _ in 0..s.export_count {
        let start = c.pos;
        let class_index = c.i32()?;
        let super_index = c.i32()?;
        if s.ue4 >= UE4_TEMPLATE_INDEX {
            c.skip(4)?;
        }
        let outer = c.i32()?;
        let object_name = fname(&mut c)?;
        c.u32()?; // object flags
        let serial_size;
        if s.ue4 >= UE4_EXPORT_64BIT {
            serial_size = c.i64()?;
            c.i64()?;
        } else {
            serial_size = c.i32()?;
            c.i32()?;
        }
        c.skip(12)?;
        if s.ue5 < UE5_REMOVE_EXPORT_PACKAGE_GUID {
            c.skip(16)?;
        }
        if s.ue5 >= UE5_EXPORT_IS_INHERITED {
            c.skip(4)?;
        }
        c.skip(4)?;
        if s.ue4 >= UE4_LOAD_FOR_EDITOR_GAME {
            c.skip(4)?;
        }
        let is_asset = if s.ue4 >= UE4_COOKED_ASSETS_IN_EDITOR { c.i32()? != 0 } else { false };
        if !in_range(class_index) || !in_range(super_index) || !in_range(outer) || serial_size < 0 {
            return Err(Fail::Bad("Export fields out of range."));
        }
        raw.push((class_index, super_index, UassetExport { class_name: String::new(), super_name: None, object_name, outer, serial_size, is_asset }));
        c.pos = start + esz;
    }
    // Class and parent names: an import's object name, or another export's.
    let name_of = |idx: i64| -> Option<String> {
        if idx < 0 {
            imports.get((-idx - 1) as usize).map(|i| i.object_name.clone())
        } else if idx > 0 {
            raw.get((idx - 1) as usize).map(|e| e.2.object_name.clone())
        } else {
            None
        }
    };
    let resolved: Vec<UassetExport> = raw
        .iter()
        .map(|(ci, si, e)| {
            let super_name = name_of(*si).filter(|n| !n.is_empty());
            UassetExport { class_name: name_of(*ci).unwrap_or_else(|| "Class".to_string()), super_name, ..e.clone() }
        })
        .collect();
    Ok(Tables { names, imports, exports: resolved })
}

/// The candidate layouts for a package whose layout is unknown or did not check out, newest first.
fn guesses(legacy: i64) -> Vec<Guess> {
    const UE4: [i64; 10] = [522, 518, 516, 514, 511, 510, 508, 507, 504, 459];
    const UE5: [i64; 16] = [1018, 1017, 1016, 1015, 1014, 1012, 1010, 1009, 1008, 1006, 1005, 1004, 1003, 1002, 1001, 1000];
    let as_ue5 = |layout: Option<i64>| UE5.iter().map(move |&v| Guess { ue4: UE4_LATEST, ue5: v, layout }).collect::<Vec<_>>();
    if legacy < LEGACY_LATEST {
        let mut v = as_ue5(Some(LEGACY_LATEST));
        v.extend(as_ue5(Some(-8)));
        return v;
    }
    if legacy <= -8 {
        as_ue5(None)
    } else {
        UE4.iter().map(|&v| Guess { ue4: v, ue5: 0, layout: None }).collect()
    }
}

fn newer_warnings(s: &Summary) -> Vec<String> {
    let mut out = Vec::new();
    if s.legacy < LEGACY_LATEST {
        out.push(format!("Saved by a newer Unreal (package format {}): read as format {}.", s.legacy, s.layout));
    }
    if s.saved_ue5 > UE5_LATEST || s.saved_ue4 > UE4_LATEST {
        let v = if s.saved_ue5 > UE5_LATEST { s.saved_ue5 } else { s.saved_ue4 };
        out.push(format!("Saved by a newer Unreal (file version {v}): read with the newest known layout."));
    }
    out
}

fn read_soft_refs(bytes: &[u8], s: &Summary, names: &[String]) -> R<Vec<String>> {
    if s.soft_ref_count == 0 || s.soft_ref_offset <= 0 {
        return Ok(Vec::new());
    }
    if !(0..=MAX_TABLE).contains(&s.soft_ref_count) {
        return Err(Fail::Bad("Bad soft reference count."));
    }
    let mut c = Cursor::new(bytes, s.soft_ref_offset);
    let mut out: Vec<String> = Vec::new();
    for _ in 0..s.soft_ref_count {
        let name = if s.ue4 >= UE4_SOFT_OBJECT_PATH {
            let idx = c.i32()?;
            let num = c.i32()?;
            if idx < 0 || idx as u64 >= names.len() as u64 {
                return Err(Fail::Bad("Soft reference out of range."));
            }
            name_at(names, idx, num.max(0))?
        } else {
            c.fstring()?
        };
        if name.starts_with('/') && !out.contains(&name) {
            out.push(name);
        }
    }
    Ok(out)
}

fn read_tags(bytes: &[u8], s: &Summary) -> R<Vec<UassetTags>> {
    if s.asset_registry_offset <= 0 {
        return Ok(Vec::new());
    }
    let mut c = Cursor::new(bytes, s.asset_registry_offset);
    if s.ue4 >= UE4_ASSETREGISTRY_DEPENDENCYFLAGS && s.editor_only() {
        c.i64()?;
    }
    let count = c.i32()?;
    if !(0..=MAX_TAG_OBJECTS).contains(&count) {
        return Err(Fail::Bad("Bad tag object count."));
    }
    let mut out = Vec::new();
    for _ in 0..count {
        let object = c.fstring()?;
        let class_name = c.fstring()?;
        let n = c.i32()?;
        if !(0..=MAX_TAGS).contains(&n) {
            return Err(Fail::Bad("Bad tag count."));
        }
        let mut tags: Vec<(String, String)> = Vec::new();
        for _ in 0..n {
            let k = c.fstring()?;
            let v = c.fstring()?;
            if !k.is_empty() && !tags.iter().any(|(e, _)| *e == k) {
                let units: Vec<u16> = v.encode_utf16().collect();
                let v = if units.len() > TAG_VALUE_CHARS { format!("{}…", String::from_utf16_lossy(&units[..TAG_VALUE_CHARS])) } else { v };
                tags.push((k, v));
            }
        }
        out.push(UassetTags { object, class_name, tags });
    }
    Ok(out)
}

fn read_thumbnails(bytes: &[u8], s: &Summary) -> R<i64> {
    if s.thumbnail_offset <= 0 {
        return Ok(0);
    }
    let n = Cursor::new(bytes, s.thumbnail_offset).i32()?;
    Ok(if n > 0 && n < 100_000 { n } else { 0 })
}

/// Reads a package header from its first bytes. Never panics: a file that is not a package, or is cut or corrupt,
/// gives `ok: false` with `error`, or what could be read with the rest named in `problems`.
pub fn parse_uasset_header(bytes: &[u8]) -> UassetHeader {
    let mut s: Option<Summary> = None;
    let mut first_error: Option<String> = None;
    match read_summary(bytes, None) {
        Ok(v) => s = Some(v),
        Err(Fail::Short) => first_error = Some("The file is cut short: not a whole Unreal package header.".to_string()),
        Err(Fail::Bad(m)) => first_error = Some(m.to_string()),
    }
    let legacy = match &s {
        Some(v) => v.legacy,
        None if bytes.len() >= 8 => i32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as i64,
        None => 0,
    };
    let mut tables: Option<Tables> = None;
    let mut short = false;
    let tries: Vec<Option<Guess>> = if s.as_ref().is_none_or(|v| v.unversioned) { guesses(legacy).into_iter().map(Some).collect() } else { std::iter::once(None).chain(guesses(legacy).into_iter().map(Some)).collect() };
    for g in tries {
        let attempt = match g {
            Some(g) => read_summary(bytes, Some(g)).and_then(|sum| read_tables(bytes, &sum).map(|t| (sum, t))),
            None => match s.take() {
                // The first summary is kept when its tables fail.
                Some(sum) => {
                    let r = read_tables(bytes, &sum);
                    match r {
                        Ok(t) => Ok((sum, t)),
                        Err(e) => {
                            s = Some(sum);
                            Err(e)
                        }
                    }
                }
                None => Err(Fail::Bad("no summary")),
            },
        };
        match attempt {
            Ok((sum, t)) => {
                s = Some(sum);
                tables = Some(t);
                break;
            }
            Err(Fail::Short) => {
                short = true;
                if g.is_none() {
                    break;
                }
            }
            Err(Fail::Bad(_)) => {}
        }
    }
    let Some(s) = s else {
        return UassetHeader { error: Some(first_error.unwrap_or_else(|| "Not an Unreal package (.uasset/.umap).".to_string())), ..Default::default() };
    };
    let engine = s.engine.clone().or_else(|| {
        if s.unversioned {
            None
        } else if s.ue5 != 0 {
            Some(format!("UE5 (file {})", s.ue5))
        } else {
            Some(format!("UE4 (file {})", s.ue4))
        }
    });
    let mut head = UassetHeader {
        ok: true,
        legacy_version: Some(s.legacy),
        file_version_ue4: Some(if s.unversioned { 0 } else { s.ue4 }),
        file_version_ue5: if s.legacy <= -8 { Some(if s.unversioned { 0 } else { s.ue5 }) } else { None },
        licensee_version: Some(s.licensee),
        unversioned: s.unversioned || s.flags & PKG_UNVERSIONED != 0,
        engine,
        package_name: if !s.package_name.is_empty() && s.package_name != "None" { Some(s.package_name.clone()) } else { None },
        package_flags: s.flags,
        is_map: s.flags & PKG_CONTAINS_MAP != 0,
        cooked: s.flags & PKG_FILTER_EDITOR_ONLY != 0,
        total_header_size: Some(s.total_header_size),
        warnings: newer_warnings(&s),
        ..Default::default()
    };
    let Some(tables) = tables else {
        head.problems.push(if short { "The header is longer than the bytes read." } else { "The name, import and export tables could not be read." }.to_string());
        return head;
    };
    for i in &tables.imports {
        if i.outer == 0 && i.class_name == "Package" && i.object_name.starts_with('/') && !head.hard_packages.contains(&i.object_name) {
            head.hard_packages.push(i.object_name.clone());
        }
    }
    match read_soft_refs(bytes, &s, &tables.names) {
        Ok(v) => head.soft_packages = v,
        Err(_) => head.problems.push("soft references".to_string()),
    }
    match read_tags(bytes, &s) {
        Ok(v) => head.tags = v,
        Err(_) => head.problems.push("asset registry tags".to_string()),
    }
    match read_thumbnails(bytes, &s) {
        Ok(v) => head.thumbnails = v,
        Err(_) => head.problems.push("thumbnails".to_string()),
    }
    head.names = tables.names;
    head.imports = tables.imports;
    head.exports = tables.exports;
    head
}

/// How many bytes from the start hold the whole header (the summary's TotalHeaderSize), or None when the summary
/// cannot be read from these bytes.
pub fn header_bytes_needed(first: &[u8]) -> Option<i64> {
    read_summary(first, None).ok().map(|s| s.total_header_size).filter(|&n| n > 0)
}

/// Unreal classes as the kind words the project index uses.
fn class_kind(class: &str) -> Option<&'static str> {
    Some(match class {
        "Blueprint" | "BlueprintGeneratedClass" => "Blueprint",
        "WidgetBlueprint" | "EditorUtilityWidgetBlueprint" => "widget",
        "AnimBlueprint" => "anim Blueprint",
        "World" => "level",
        "StaticMesh" => "static mesh",
        "SkeletalMesh" => "skeletal mesh",
        "Skeleton" => "skeleton",
        "PhysicsAsset" => "physics asset",
        "Material" => "material",
        "MaterialInstanceConstant" => "material instance",
        "MaterialFunction" => "material function",
        "MaterialParameterCollection" => "material parameters",
        "Texture2D" | "TextureCube" | "TextureRenderTarget2D" => "texture",
        "SoundWave" | "SoundCue" | "MetaSoundSource" => "sound",
        "NiagaraSystem" | "NiagaraEmitter" => "Niagara",
        "ParticleSystem" => "particles",
        "AnimSequence" | "AnimMontage" | "BlendSpace" | "BlendSpace1D" => "animation",
        "DataTable" | "CurveTable" => "data table",
        "DataAsset" | "PrimaryDataAsset" => "data asset",
        "UserDefinedEnum" => "enum",
        "UserDefinedStruct" => "struct",
        "InputAction" | "InputMappingContext" => "input",
        "LevelSequence" => "sequence",
        "BehaviorTree" => "behavior tree",
        "BlackboardData" => "blackboard",
        "Font" | "FontFace" => "font",
        _ => return None,
    })
}

/// The main asset of a package, its class, and (Blueprints) its parent class.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct UassetSummary {
    pub name: Option<String>,
    pub class_name: Option<String>,
    /// A kind word for the index; None for an unknown class.
    pub kind: Option<String>,
    /// Blueprints: the class it extends.
    pub parent: Option<String>,
}

/// The last word of a class path from a tag ("/Script/CoreUObject.Class'/Script/Engine.Actor'" gives "Actor").
fn class_from_tag(v: &str) -> Option<String> {
    let s = v.trim_end_matches('\'');
    let s = s.trim_end_matches(char::is_whitespace);
    let s = s.strip_suffix('"').unwrap_or(s);
    let s = s.strip_suffix('\'').unwrap_or(s);
    let start = s.rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).map_or(0, |i| i + s[i..].chars().next().map_or(1, char::len_utf8));
    let word = &s[start..];
    if word.is_empty() {
        return None;
    }
    Some(word.strip_suffix("_C").unwrap_or(word).to_string())
}

/// The main asset of a read header: the export marked as the asset, else the top-level export named as the package,
/// else the first top-level one; for a Blueprint also its parent class.
pub fn uasset_summary(h: &UassetHeader, file_name: Option<&str>) -> UassetSummary {
    let top: Vec<&UassetExport> = h.exports.iter().filter(|e| e.outer == 0).collect();
    let main = h
        .exports
        .iter()
        .find(|e| e.is_asset)
        .or_else(|| top.iter().copied().find(|e| Some(e.object_name.as_str()) == file_name))
        .or_else(|| if h.is_map { top.iter().copied().find(|e| e.class_name == "World") } else { None })
        .or_else(|| top.first().copied());
    let from_tags = h
        .tags
        .iter()
        .find(|t| main.is_none_or(|m| t.object.ends_with(&format!(".{}", m.object_name)) || t.object == m.object_name))
        .or_else(|| h.tags.first());
    let class_name = main.map(|m| m.class_name.clone()).or_else(|| from_tags.and_then(|t| t.class_name.rsplit(['.', '/']).next().filter(|s| !s.is_empty()).map(str::to_string)));
    let Some(class_name) = class_name else {
        return UassetSummary::default();
    };
    let name = main.map(|m| m.object_name.clone()).or_else(|| from_tags.map(|t| t.object.rsplit('.').next().unwrap_or("").to_string()));
    let mut parent: Option<String> = None;
    if class_name.ends_with("Blueprint") {
        let want = format!("{}_C", name.as_deref().unwrap_or("undefined"));
        let gen_super = h.exports.iter().find(|e| e.object_name == want).and_then(|e| e.super_name.as_ref());
        parent = match gen_super {
            Some(sn) => Some(sn.strip_suffix("_C").unwrap_or(sn).to_string()),
            None => from_tags.and_then(|t| t.get("ParentClass").or_else(|| t.get("NativeParentClass"))).and_then(class_from_tag),
        };
    }
    let kind = class_kind(&class_name).map(str::to_string).or_else(|| if h.is_map { Some("level".to_string()) } else { None });
    UassetSummary { name: name.filter(|n| !n.is_empty()), class_name: Some(class_name), kind, parent: parent.filter(|p| !p.is_empty()) }
}

/// A package's name from its file in the project (Content/Props/SM_Rock.uasset gives /Game/Props/SM_Rock).
pub fn package_name_of(rel: &str) -> Option<String> {
    let rel = rel.replace('\\', "/");
    let head = rel.get(..8)?;
    if !head.eq_ignore_ascii_case("Content/") {
        return None;
    }
    let rest = &rel[8..];
    let cut = [".uasset", ".umap"].iter().find_map(|ext| {
        let at = rest.len().checked_sub(ext.len())?;
        rest.get(at..).filter(|t| t.eq_ignore_ascii_case(ext)).map(|_| at)
    })?;
    let mid = &rest[..cut];
    if mid.is_empty() || mid.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
        return None;
    }
    Some(format!("/Game/{mid}"))
}

/// The file of a /Game package in the project (/Game/Props/SM_Rock gives Content/Props/SM_Rock, no extension).
pub fn package_file_of(pkg: &str) -> Option<String> {
    let rest = pkg.strip_prefix("/Game/")?;
    if rest.is_empty() || rest.contains(['.', ':']) || rest.split('/').any(|p| p == "..") {
        return None;
    }
    Some(format!("Content/{rest}"))
}
