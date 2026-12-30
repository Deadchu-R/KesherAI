# Rust split: library ports by card

One row per port of a TypeScript file to a Rust library nothing calls yet (cards: `docs/rust-cards/`).

| Row | Port | Files | Check | Status |
|---|---|---|---|---|
| R198 | `git-blobs.ts` (`parseBatch`, `batchReader`, `pairReader`) and `github.ts` (`GITHUB_SCOPES`, offline part of `GitHubAuth`) -> `kc/git_blobs.rs`, `tests/git_blobs.rs`, `core/git-blobs.identity.test.ts`, `tests/fixtures/git_blobs.jsonl` | golden fixture: same output as TypeScript | `cargo test -p kesher-core --test git_blobs`, clippy clean | built |
