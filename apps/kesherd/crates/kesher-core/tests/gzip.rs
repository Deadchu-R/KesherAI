//! Integration tests for `kesher_core::gzip::gunzip`.
//!
//! Fixtures are byte arrays made once with Node's `zlib.gzipSync` (level 0 for the
//! stored block, level 9 for the fixed block, level 6 for the dynamic block).
//! No dev-dependencies: the expected texts are rebuilt here, not stored.

use kesher_core::gzip::gunzip;

/// `gzipSync("stored block, no compression at all", { level: 0 })`: a stored block.
const STORED: [u8; 58] = [31, 139, 8, 0, 0, 0, 0, 0, 4, 10, 1, 35, 0, 220, 255, 115, 116, 111, 114, 101, 100, 32, 98, 108, 111, 99, 107, 44, 32, 110, 111, 32, 99, 111, 109, 112, 114, 101, 115, 115, 105, 111, 110, 32, 97, 116, 32, 97, 108, 108, 27, 23, 253, 173, 35, 0, 0, 0];
/// `gzipSync("hello hello ...", { level: 9 })`: a fixed-Huffman block with back references.
const FIXED: [u8; 29] = [31, 139, 8, 0, 0, 0, 0, 0, 2, 10, 203, 72, 205, 201, 201, 87, 200, 32, 150, 4, 0, 106, 118, 44, 185, 47, 0, 0, 0];
/// `gzipSync` (level 6) of `dynamic_text()`: a dynamic-Huffman block.
const DYNAMIC: [u8; 155] = [31, 139, 8, 0, 0, 0, 0, 0, 0, 10, 237, 202, 201, 21, 130, 48, 20, 5, 208, 86, 158, 13, 120, 28, 112, 234, 194, 5, 13, 0, 9, 36, 36, 240, 33, 16, 32, 84, 239, 194, 22, 92, 121, 222, 93, 223, 220, 104, 140, 209, 86, 14, 101, 144, 181, 71, 45, 27, 218, 216, 13, 19, 100, 209, 1, 179, 209, 240, 197, 158, 160, 164, 57, 34, 103, 102, 102, 102, 102, 102, 254, 175, 252, 46, 42, 135, 46, 161, 148, 13, 171, 157, 13, 106, 187, 104, 40, 217, 117, 15, 111, 199, 40, 1, 109, 108, 166, 3, 35, 35, 227, 55, 158, 206, 151, 107, 118, 187, 63, 158, 47, 20, 101, 165, 116, 221, 24, 219, 58, 223, 245, 50, 140, 97, 154, 227, 178, 110, 105, 231, 226, 226, 226, 250, 209, 250, 0, 158, 82, 174, 18, 176, 14, 0, 0];

/// The text `DYNAMIC` was gzipped from.
fn dynamic_text() -> String {
    let mut text = String::new();
    for _ in 0..40 {
        text.push_str("The quick brown fox jumps over the lazy dog. ");
    }
    for _ in 0..20 {
        text.push_str("Pack my box with five dozen liquor jugs! ");
    }
    for _ in 0..30 {
        text.push_str("0123456789 abcdefghijklmnopqrstuvwxyz ");
    }
    text
}

#[test]
fn reads_stored_fixed_and_dynamic_blocks() {
    assert_eq!(
        gunzip(&STORED, 100).as_deref(),
        Some(&b"stored block, no compression at all"[..])
    );
    assert_eq!(
        gunzip(&FIXED, 100).as_deref(),
        Some(&b"hello hello hello hello hello hello hello hello"[..])
    );
    assert_eq!(gunzip(&DYNAMIC, 10_000).as_deref(), Some(dynamic_text().as_bytes()));
}

#[test]
fn wrong_magic_is_refused() {
    assert_eq!(gunzip(&[], 100), None);
    assert_eq!(gunzip(&[31], 100), None);
    assert_eq!(gunzip(&[31, 139], 100), None);
    assert_eq!(gunzip(&[31, 139, 8], 100), None, "header cut short");
    let mut bad = STORED;
    bad[0] = 30;
    assert_eq!(gunzip(&bad, 100), None);
    let mut bad = STORED;
    bad[1] = 138;
    assert_eq!(gunzip(&bad, 100), None);
    let mut bad = STORED;
    bad[2] = 7;
    assert_eq!(gunzip(&bad, 100), None, "not DEFLATE");
    let mut bad = STORED;
    bad[3] = 0x20;
    assert_eq!(gunzip(&bad, 100), None, "reserved flag bit");
    assert_eq!(gunzip(b"{\"id\":1}  ", 100), None);
}

#[test]
fn truncated_at_every_length_never_panics() {
    for fixture in [&STORED[..], &FIXED[..], &DYNAMIC[..]] {
        for cut in 0..fixture.len() {
            let _ = gunzip(&fixture[..cut], 10_000);
        }
    }
}

#[test]
fn flipped_bytes_never_panic() {
    for fixture in [&STORED[..], &FIXED[..], &DYNAMIC[..]] {
        for i in 0..fixture.len() {
            for bit in 0..8 {
                let mut damaged = fixture.to_vec();
                damaged[i] ^= 1 << bit;
                let _ = gunzip(&damaged, 10_000);
            }
        }
    }
}

#[test]
fn output_over_max_is_refused() {
    assert_eq!(gunzip(&STORED, 34), None, "one short of the 35-byte text");
    assert_eq!(
        gunzip(&STORED, 35).as_deref(),
        Some(&b"stored block, no compression at all"[..])
    );
    assert_eq!(gunzip(&FIXED, 46), None);
    assert_eq!(
        gunzip(&FIXED, 47).as_deref(),
        Some(&b"hello hello hello hello hello hello hello hello"[..])
    );
    assert_eq!(gunzip(&DYNAMIC, 3759), None);
    assert_eq!(gunzip(&DYNAMIC, 3760).as_deref(), Some(dynamic_text().as_bytes()));
    assert_eq!(gunzip(&STORED, 0), None);
}

#[test]
fn trailing_bytes_after_the_member_are_refused() {
    let mut extra = STORED.to_vec();
    extra.push(0);
    assert_eq!(gunzip(&extra, 100), None);
    let mut extra = FIXED.to_vec();
    extra.extend_from_slice(&FIXED);
    assert_eq!(gunzip(&extra, 100), None, "two members are not one");
}
