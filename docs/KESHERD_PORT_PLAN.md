# kesherd port plan: PTYs, ripgrep search, git worktrees (r-20261219-71)

Status: plan only. No Rust code was added in this task (see "Why no code yet").

Update: `apps/kesherd` exists (docs/KESHERD.md). Of step 3, the read-only worktree list is done; create and remove stay in TypeScript.

Source: research r-20261219-66 (broad move to Rust). `kesherd` does not exist in the repo yet.

## Scope of the first kesherd slice
1. **PTY host**: spawn/resize/write/kill pseudo-terminals for agent sessions (`portable-pty` crate), stream output over a local socket.
2. **Code search**: embed the ripgrep libraries (`grep-searcher`, `grep-regex`, `ignore`) and expose `search(pattern, glob, max_results)`, honoring .gitignore.
3. **Worktree manager**: create/list/remove isolated worktrees under the heavy-folder root (E:\KesherAI\worktrees), using `git` CLI first, `gix` later.

## Protocol
Line-delimited JSON over a named pipe (Windows) or unix socket. The TypeScript agent keeps its tool names in `packages/agent/src/tools.ts` and forwards them to kesherd. A TS fallback stays until the E2E tests pass.

## E2E tests (the acceptance)
- Start kesherd, open a PTY, run `echo ok`, read `ok`, resize, kill; no orphan process.
- Search a fixture tree: matches, ignored files skipped, result cap respected.
- Create a worktree on a new branch, edit a file in it, confirm the main checkout is untouched, remove it.

## Why no code yet
The task limits changes to `apps/**`, `packages/*/src/**`, `plugins/**`, `docs/**`. A Rust crate needs a `Cargo.toml` and a workspace folder (for example `native/kesherd/`), plus new dependencies, which need approval. Without network access the crates cannot be fetched or built here either.

## Needed to proceed
- Approval for `native/kesherd/` and the crate list above.
- Then: step 1 PTY host + test, step 2 search + test, step 3 worktrees + test, step 4 TS client with fallback.
