# CPUI trial: the agent status window (NUI1)

A trial only, in its own Cargo workspace; not part of the shipped build. Spec: `SPEC.md`, design board: `board/`.

- Switch: set `KESHER_CPUI_OVERLAY` to the built program before starting the desktop app. Unset (default): the old window.
- Build: `cargo build --release --locked`. Only direct dependency: `cpui =0.4.3` (see the CPUI1 dependency review on
  `wip/cpui-trial`; `Cargo.lock` is the one reviewed there, with the package name changed).
- Code: `apps/desktop/src/native-overlay.ts` (switch and line protocol), `apps/desktop/src/agent-overlay.ts`, `src/`.
- Flags for checks only, never passed by the app: `--capturable`, `--probe`.
- Windows check: `measure/` and `.github/workflows/nui1-trial.yml` (pushes to `wip/nui1-cpui-0101`).
- Known gap: in the probe field, dragging from left of a line that mixes Hebrew and English selects only up to the
  start of the English run. The status window itself has no text field.
