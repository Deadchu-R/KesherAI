# Implementation plan: hybrid keep-cache context engine (provider projection)

1. New `packages/agent/src/projection.ts`: `projectProviderHistory(messages, opts)` — the copy of the
   conversation that reaches the provider, built only from the stored conversation (never mutating it).
2. Tool-call deduplication: an older result of the same call (same tool + same arguments) becomes a marker
   line that keeps its id, so the model can open it again with `tool_output`; pinned ids stay.
3. Observation Masking with M = 10 at task boundaries: outside the newest 10 tool observations, older ones
   become a marker line — computed against the current task's boundary and frozen inside the task, so the
   prompt's start stays stable and the engine keeps its cache; pinned and already-marked results stay.
4. Compaction below 90K tokens on Haiku 5.5: cut at a turn boundary, the model's summary plus the pinned
   results of the removed part stand in, and every compaction returns a restore checkpoint; the canonical
   local history is never changed.
5. Tests in `packages/agent/src/projection.test.ts`, then `pnpm -s typecheck && pnpm -s test`; wire the
   projection into `AgentSession.fitContext` only if the existing suite stays green.
6. Off by default (`AgentSessionOptions.observationMasking`); when on, `tool_output` is offered so every
   masked or deduplicated result can be opened again. Security/permission errors, keys and secrets, and
   output asked for in full (`tool_output`, `full: true`) are never masked or deduplicated. No savings are
   logged in docs/token-savings until a measured number exists.
