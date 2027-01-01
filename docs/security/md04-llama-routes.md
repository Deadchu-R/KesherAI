# MD-04: llama.cpp routes in kesherd (`port/engine_llama.rs`, `src/engine_llama/`)

The author's own review, not an independent one. The module is unwired: it mounts no route and has no host outside
the tests, so it can start nothing, read no file and reach no network today.

## What it can ask a host to do
- Load, measure or check a model: the path comes from the request and must lie in the models folder or a folder the
  user added (`allowed`, the lexical rule of `model-scan.ts` `insideAny`) and be a GGUF file. As in the app, a link
  inside such a folder is followed.
- Send the engine's key: only to the address the host gives for its own engine (`endpoint`). The key is not logged,
  saved or answered.
- Ask GitHub for llama.cpp's releases: fixed addresses; a tag taken from a release text must be `b` and digits.
- Downloads and installs: only as the answer to the user's own request (`Job`), with models taken from the app's
  catalogs, never a repository or address from the request.

## To do when it is wired
- (MD-53: the rules for the path routes are in `guard_rules/models.rs`; see `md53-models-owner.md`.)
- A `guard::RULES` line for every route that takes `modelPath` or `path`. `guard_tests.rs` counts path takes in
  `port/` and `endpoints/` only, so it does not see `src/engine_llama/`.
- The app's own checks before these routes (who may change settings, start downloads or delete) stay in front (W-3).
- A real host must keep the download manager's tap rule and the heavy gate for models of 8 GB and more.
- `curated-models.json` may name a repository for a pick (as in the app): the host reads it from the data folder only.

No finding needed a change in the code.
