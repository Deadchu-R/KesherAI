# R223: zip_write (part SD4.3, task LIB-04, executor: Codex)

## Goal
A small ZIP writer of our own, for Word files: `pub fn write_zip(files: &[(&str, &[u8])]) -> Result<Vec<u8>, String>`, deflated with `flate2` (already in `kesher-core`), CRC-32 from `flate2::Crc`. A library nothing calls yet.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/zip_write.rs` (with its tests)
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod zip_write;`

## Done when
- What it writes is read back the same by both `crate::zip::read_zip` and `crate::zip_disk::DiskZip`, including an empty file, a Hebrew name (UTF-8 flag set) and 1 MB of repeated and of random bytes.
- It refuses a name that `crate::zip::safe_entry_name` refuses, two equal names, and more than 65,000 files or 4 GB (no ZIP64 writing).
- The same input gives the same bytes (no clock: a fixed date).
- `cargo test -p kesher-core zip_write` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass in `apps/kesherd`.

## Rules
- No new library, no `Cargo.toml` change. No other files.
