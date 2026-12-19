# kesherd: porting the provider router and sidecar lifecycle

Status: plan only. Nothing is ported yet.

Why only a plan: this task's write scope is `apps/**`, `packages/*/src/**`, `plugins/**`, `docs/**`. A new Rust
crate (for example `native/kesherd/`) is outside that scope. No `kesherd` crate exists in the repo today. The
only mentions are in `docs/research/r-20261219-66.md` and `docs/research/r-20261215-102.md`.

## What gets ported (existing TypeScript, `packages/providers/src`)
- `registry.ts`, `provider.ts`, `presets.ts`: provider selection and routing.
- `openai-compatible.ts`, `sse.ts`, `think-split.ts`, `text-tool-calls.ts`: streaming chat (SSE) and tool-call parsing.
- `local-engine.ts`: llama.cpp / MLX sidecar start, stop and health. Model args come from `packages/shared/src/model-args.ts`.
- `rate-limit.ts`, `cache-keeper.ts`, `cache-ttl.ts`: keep in TypeScript for the first step.

## Steps
1. Add crate `native/kesherd` (tokio, axum, reqwest). Wire it into the Cargo workspace. Needs a scope change.
2. Define the HTTP contract: `POST /v1/chat` streams SSE with the same event shapes as `packages/shared`.
3. Port the router for the OpenAI-compatible provider first. Then add the sidecar: spawn `llama-server` or `mlx_lm.server`,
   poll `/health`, stop on drop and on exit (kill the process tree on Windows).
4. Feature flag: setting `kesherd.enabled` (default off). In `packages/core`, route chat to kesherd when it is on.
   Fall back to the TypeScript path when kesherd is not reachable.
5. Check: streaming chat through kesherd with the flag on; sidecar start and stop test (spawn, health ok, stop, port free).

## Open
- The Rust crate location and scope permission.
- Whether `local-engine.ts` behaviour (model switching in `model-switch.ts`) moves in step 3 or later.
