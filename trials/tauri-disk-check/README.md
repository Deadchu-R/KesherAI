# Tauri trial: disk check window

A trial only, in its own Cargo workspace; not part of the app. The same Hebrew window and sample data as
`../cpui-disk-check`, in plain HTML, CSS and a short script (`ui/`). Only `tauri` `=2.13.1` and `tauri-build`
`=2.8.1` (MIT OR Apache-2.0), default features. No npm, no frontend framework. `icons/icon.ico` is a plain square.
It draws in the Microsoft Edge WebView2 runtime, which must be on the machine (part of Windows 11) and runs as
child processes, so memory is measured over the whole process tree.

## Dependency review (30.12.2026, before the first build)

- `Cargo.lock`: 373 third-party packages over all platforms, about 216 in the `x86_64-pc-windows-msvc` tree
  (with build dependencies).
- Licences (`cargo metadata`, whole lockfile): permissive, except MPL-2.0 in `cssparser`, `cssparser-macros`,
  `dtoa-short`, `selectors` and `option-ext`, all in the Windows tree. MPL-2.0 is file-level copyleft: used unchanged,
  a shipped build must carry the notice and say where their source is. `r-efi` offers a permissive choice.
  The WebView2 runtime itself is Microsoft's, under its own terms.
- Advisories (RustSec advisory-db 3231c62 against the locked versions): none open (the GTK3 "unmaintained"
  notices are withdrawn).
- Not reviewed: the source code of the crates themselves.
