use kesher_core::games::uasset::{
    header_bytes_needed, parse_uasset_header, UassetExport, UassetHeader, UassetImport, UassetTags,
};

const HEADER_SIZE: usize = 375;
const NAMES: usize = 156;
const WIDE_NAME: usize = 183;
const IMPORTS: usize = 199;
const EXPORTS: usize = 227;
const SOFT_REFS: usize = 331;
const THUMBNAILS: usize = 339;
const REGISTRY: usize = 343;
const TAG_COUNT: usize = 359;

const SHORT_SUMMARY: &str = "The file is cut short: not a whole Unreal package header.";
const SHORT_TABLES: &str = "The header is longer than the bytes read.";
const BAD_TABLES: &str = "The name, import and export tables could not be read.";

fn put_i32(bytes: &mut [u8], at: usize, value: i32) {
    bytes[at..at + 4].copy_from_slice(&value.to_le_bytes());
}

// A cooked UE4 package with one row in each table, three names, and no asset payload.
// Zero bytes supply the unused summary fields, name hashes, and padding.
fn package() -> [u8; HEADER_SIZE] {
    let mut bytes = [0; HEADER_SIZE];
    bytes[..4].copy_from_slice(&0x9e2a83c1_u32.to_le_bytes());
    bytes[32..36].copy_from_slice(&0x80000000_u32.to_le_bytes());
    for (at, value) in [
        (4, -7),
        (12, 522),
        (24, HEADER_SIZE as i32),
        (36, 3),
        (40, NAMES as i32),
        (52, 1),
        (56, EXPORTS as i32),
        (60, 1),
        (64, IMPORTS as i32),
        (72, 1),
        (76, SOFT_REFS as i32),
        (84, THUMBNAILS as i32),
        (152, REGISTRY as i32),
        (IMPORTS, 1),        // Class package FName index.
        (IMPORTS + 8, 1),    // Class FName index.
        (EXPORTS, -1),       // Class resolves to the first import.
        (EXPORTS + 16, 2),   // Object FName index.
        (EXPORTS + 28, 100), // Low word of the serial size.
        (EXPORTS + 80, 1),   // IsAsset.
        (THUMBNAILS, 1),
        (REGISTRY, 1),
        (TAG_COUNT, 1),
    ] {
        put_i32(&mut bytes, at, value);
    }
    for (at, text) in [
        (NAMES, "/P"),
        (NAMES + 11, "Package"),
        (REGISTRY + 4, "O"),
        (REGISTRY + 10, "C"),
        (TAG_COUNT + 4, "K"),
        (TAG_COUNT + 10, "V"),
    ] {
        put_i32(&mut bytes, at, text.len() as i32 + 1);
        bytes[at + 4..at + 4 + text.len()].copy_from_slice(text.as_bytes());
    }
    put_i32(&mut bytes, WIDE_NAME, -4);
    for (pair, unit) in bytes[WIDE_NAME + 4..WIDE_NAME + 12]
        .as_chunks_mut::<2>()
        .0
        .iter_mut()
        .zip("名😀".encode_utf16().chain([0]))
    {
        pair.copy_from_slice(&unit.to_le_bytes());
    }
    bytes
}

// Expected results captured from parseUassetHeader and headerBytesNeeded in
// packages/core/src/uasset.ts, run with Node and tsx on the same byte fixtures.
fn summary(size: i64) -> UassetHeader {
    UassetHeader {
        ok: true,
        legacy_version: Some(-7),
        file_version_ue4: Some(522),
        licensee_version: Some(0),
        engine: Some("UE4 (file 522)".into()),
        cooked: true,
        package_flags: 0x80000000,
        total_header_size: Some(size),
        ..Default::default()
    }
}

fn complete() -> UassetHeader {
    UassetHeader {
        names: vec!["/P".into(), "Package".into(), "名😀".into()],
        imports: vec![UassetImport {
            class_package: "Package".into(),
            class_name: "Package".into(),
            object_name: "/P".into(),
            outer: 0,
        }],
        exports: vec![UassetExport {
            class_name: "/P".into(),
            super_name: None,
            object_name: "名😀".into(),
            outer: 0,
            serial_size: 100,
            is_asset: true,
        }],
        hard_packages: vec!["/P".into()],
        soft_packages: vec!["/P".into()],
        tags: vec![UassetTags {
            object: "O".into(),
            class_name: "C".into(),
            tags: vec![("K".into(), "V".into())],
        }],
        thumbnails: 1,
        ..summary(HEADER_SIZE as i64)
    }
}

fn assert_header(bytes: &[u8], expected: UassetHeader, case: &str) {
    assert_eq!(
        header_bytes_needed(bytes),
        expected.total_header_size.filter(|&n| n > 0),
        "{case}"
    );
    assert_eq!(parse_uasset_header(bytes), expected, "{case}");
}

fn assert_main_tables_fail(bytes: &[u8], size: i64, problem: &str, case: &str) {
    assert_header(
        bytes,
        UassetHeader {
            problems: vec![problem.into()],
            ..summary(size)
        },
        case,
    );
}

fn assert_summary_fails(bytes: &[u8], error: &str) {
    assert_header(
        bytes,
        UassetHeader {
            error: Some(error.into()),
            ..Default::default()
        },
        error,
    );
}

#[test]
fn utf16_name_resolves_in_the_export() {
    assert_header(&package(), complete(), "UTF-16 including a surrogate pair");
}

#[test]
fn cuts_in_the_summary_and_main_tables() {
    let bytes = package();
    assert_summary_fails(&bytes[..NAMES - 2], SHORT_SUMMARY);
    for (end, case) in [
        (WIDE_NAME + 8, "name payload"),
        (IMPORTS + 15, "import FName"),
        (EXPORTS + 43, "export serial offset"),
    ] {
        assert_main_tables_fail(&bytes[..end], HEADER_SIZE as i64, SHORT_TABLES, case);
    }

    let mut names_only = bytes;
    for at in [52, 56, 60, 64] {
        put_i32(&mut names_only, at, 0);
    }
    for (end, case) in [
        (WIDE_NAME + 8, "UTF-16 units"),
        (IMPORTS - 2, "name hash"),
    ] {
        assert_main_tables_fail(&names_only[..end], HEADER_SIZE as i64, SHORT_TABLES, case);
    }
}

#[test]
fn cuts_in_optional_tables_preserve_main_tables() {
    let bytes = package();
    for (end, problems) in [
        (
            SOFT_REFS + 4,
            &["soft references", "asset registry tags", "thumbnails"][..],
        ),
        (THUMBNAILS + 2, &["asset registry tags", "thumbnails"]),
        (HEADER_SIZE - 1, &["asset registry tags"]),
    ] {
        let mut expected = complete();
        expected.problems = problems.iter().map(|&s| s.into()).collect();
        expected.tags.clear();
        if end < THUMBNAILS + 4 {
            expected.thumbnails = 0;
        }
        if end < SOFT_REFS + 8 {
            expected.soft_packages.clear();
        }
        assert_header(&bytes[..end], expected, "cut optional table");
    }
}

#[test]
fn main_table_counts_and_offsets_outside_the_file() {
    for (at, value, case) in [
        (36, i32::MAX, "name count"),
        (40, i32::MAX, "name offset"),
        (52, i32::MAX, "export count"),
        (56, i32::MAX, "export offset"),
        (60, i32::MAX, "import count"),
        (64, i32::MAX, "import offset"),
        (36, -1, "negative name count"),
    ] {
        let mut bytes = package();
        put_i32(&mut bytes, at, value);
        assert_main_tables_fail(&bytes, HEADER_SIZE as i64, BAD_TABLES, case);
    }

    for (at, case) in [(60, "import count"), (64, "import offset")] {
        let mut bytes = package();
        put_i32(&mut bytes, 24, i32::MAX);
        put_i32(&mut bytes, at, 1_000);
        assert_main_tables_fail(&bytes, i32::MAX.into(), SHORT_TABLES, case);
    }
}

#[test]
fn optional_table_counts_and_offsets_outside_the_file() {
    for (at, case) in [(72, "soft count"), (76, "soft offset")] {
        let mut bytes = package();
        put_i32(&mut bytes, at, i32::MAX);
        let mut expected = complete();
        expected.soft_packages.clear();
        expected.problems.push("soft references".into());
        assert_header(&bytes, expected, case);
    }
    for (at, case) in [
        (152, "registry offset"),
        (REGISTRY, "registry count"),
        (TAG_COUNT, "tag count"),
    ] {
        let mut bytes = package();
        put_i32(&mut bytes, at, i32::MAX);
        let mut expected = complete();
        expected.tags.clear();
        expected.problems.push("asset registry tags".into());
        assert_header(&bytes, expected, case);
    }
    for (at, problems) in [(84, vec!["thumbnails".into()]), (THUMBNAILS, vec![])] {
        let mut bytes = package();
        put_i32(&mut bytes, at, i32::MAX);
        assert_header(
            &bytes,
            UassetHeader {
                problems,
                thumbnails: 0,
                ..complete()
            },
            "thumbnail count or offset",
        );
    }
}

#[test]
fn negative_header_and_export_sizes() {
    let mut bytes = package();
    put_i32(&mut bytes, 24, -1);
    assert_main_tables_fail(&bytes, -1, BAD_TABLES, "negative header size");

    let mut bytes = package();
    // This valid outer index also prevents older layouts from accepting the row
    // by reading that field as an FName index.
    put_i32(&mut bytes, EXPORTS + 12, -1);
    bytes[EXPORTS + 28..EXPORTS + 36].copy_from_slice(&(-1_i64).to_le_bytes());
    assert_main_tables_fail(&bytes, HEADER_SIZE as i64, BAD_TABLES, "negative serial size");
}

#[test]
fn empty_and_oversized_names() {
    for (length, problem) in [
        (0, BAD_TABLES),
        (1, BAD_TABLES),
        (i32::MAX, SHORT_TABLES),
        (i32::MIN, SHORT_TABLES),
    ] {
        let mut bytes = package();
        put_i32(&mut bytes, WIDE_NAME, length);
        assert_main_tables_fail(
            &bytes,
            HEADER_SIZE as i64,
            problem,
            &format!("name length {length}"),
        );
    }
    let mut bytes = package();
    put_i32(&mut bytes, 28, i32::MAX);
    assert_summary_fails(&bytes, SHORT_SUMMARY);
}

#[test]
fn unknown_format_and_future_file_version() {
    let mut bytes = package();
    put_i32(&mut bytes, 4, -33);
    assert_summary_fails(&bytes, "Unknown package format (-33).");

    let mut bytes = package();
    put_i32(&mut bytes, 12, 999);
    assert_header(
        &bytes,
        UassetHeader {
            file_version_ue4: Some(999),
            engine: Some("UE4 (file 999)".into()),
            warnings: vec![
                "Saved by a newer Unreal (file version 999): read with the newest known layout."
                    .into(),
            ],
            ..complete()
        },
        "future UE4 file version",
    );
}
