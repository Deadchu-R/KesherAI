# GPUI trial: disk check window

A trial only, in its own Cargo workspace; not part of the app. The same Hebrew window and sample data as
`../cpui-disk-check`, drawn with `gpui` and `gpui_platform`, both pinned to `=0.3.0` (Apache-2.0).
`unicode-segmentation` `=1.14.0` is already in gpui's tree; the copied text field uses it.

GPUI ships no text field and no right-to-left layout. The field is gpui's own `examples/input.rs` (Apache-2.0),
right-aligned here; rows are reversed by hand and Hebrew strings are wrapped in RLE/PDF.

## Dependency review (30.12.2026, before the first build)

- `Cargo.lock`: 584 third-party packages over all platforms, about 260 in the `x86_64-pc-windows-msvc` tree
  (with build dependencies).
- Licences (`cargo metadata`, whole lockfile): permissive, except MPL-2.0 (`cbindgen`, `dwrote`, `option-ext`),
  none of which is in the Windows tree. `self_cell` (Apache-2.0 OR GPL-2.0) and `r-efi` (MIT OR Apache-2.0 OR LGPL)
  offer a permissive choice. A shipped build would need the notices.
- Advisories (RustSec advisory-db 3231c62 against the locked versions): no vulnerability or unsoundness advisory.
  Two "unmaintained" notices: `ttf-parser` (RUSTSEC-2026-0192, in the Windows tree), `paste` (RUSTSEC-2024-0436,
  not in it).
- Not reviewed: the source code of the crates themselves.

## Seen on the runner

Labels read correctly right to left (with the hand-made reversal and RLE/PDF). The copied text field does not: it lays
typed Hebrew out as a left-to-right line, so the word order is wrong, and arrows move in logical order.
