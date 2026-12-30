# CPUI trial: disk check window (CPUI1)

A trial only, in its own Cargo workspace; not part of `apps/kesherd`. One Hebrew window drawn with
[`cpui`](https://github.com/DEEIX-AI/cpui) (Apache-2.0), pinned to `=0.4.3`, which is the only direct dependency.
std cannot read drive sizes, so the drives are fixed sample data.
`.github/workflows/cpui-trial.yml` builds, measures and screenshots it on pushes to `wip/cpui-trial`.

## Dependency review (30.12.2026, before the first build)

- `cpui` 0.4.3 exists on crates.io and is not yanked. `Cargo.lock`: 311 third-party packages over all platforms,
  86 of them in the `x86_64-pc-windows-msvc` tree (with build dependencies). Features: defaults only (none).
- Licences (`cargo metadata`, whole lockfile): all permissive (MIT, Apache-2.0, BSD, Zlib, ISC, Unicode-3.0, 0BSD,
  Unlicense, CC0-1.0, or a choice of these). `r-efi` offers LGPL only as one option of MIT OR Apache-2.0.
  No copyleft licence is required. Expressions with a required second part: `dpi` (Apache-2.0 AND MIT),
  `encoding_rs` (AND BSD-3-Clause), `unicode-ident` and `unicode-properties` (AND Unicode-3.0).
  A shipped build would need their notices.
- Advisories (RustSec advisory-db at commit 3231c62, matched against the locked versions): no vulnerability or
  unsoundness advisory. Four "unmaintained" notices, none in the Windows tree: `ttf-parser` (RUSTSEC-2026-0192),
  `zvariant` (0370), `zbus_names` (0371), `zvariant_derive` (0372).
- Not reviewed: the source code of the crates themselves.

## Comparison round (30.12.2026)

Same strings as `../gpui-disk-check`: each "number GB" is wrapped in LRM marks (it showed "GB 476" before), a mixed
Hebrew/English line and a `text_input` field were added. `../measure.ps1` measures and screenshots every trial.
