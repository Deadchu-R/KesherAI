# Tauri / WebView2 trial (R5)

A measuring trial, not a product: KesherAI's built server (run with Node) and web interface in a WebView2 window,
against the Electron app. It is outside the pnpm workspace (no `package.json`), CI and releases. Numbers and what it
lacks: `docs/RESEARCH_LOG.md`, "R5: a trial without Electron".

Measure (Windows, on the runner: `.github/workflows/r5-trial.yml`, pushes to `wip/r5-trial` only):
`pnpm build`, `pnpm --filter @kesher/desktop exec electron-builder --config electron-builder.config.cjs --win --dir`,
`cargo build --release --manifest-path apps/tauri-trial/Cargo.toml`, `node apps/tauri-trial/measure.mjs 5`.
