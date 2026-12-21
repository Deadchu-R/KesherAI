# kesherd: optional Claude API provider (bring your own key)

Code: `packages/providers/src/kesherd-claude/` (its own crate, not a member of `apps/kesherd`'s workspace, so the core
has no dependency on it).

## Rules
- Off by default (`Config::default().enabled == false`). Cheap default model: `claude-haiku-5-5`.
- The key is read only through the `KeyStore` trait (OS keyring on desktop, Android Keystore on the phone). It is not in
  `Config`, env, files, git or logs; `Secret` prints `***`.
- The owner's own tasks never use it unless `allow_owner_tasks` is on (Roee keeps using Claude by subscription).
- Daily token cap (`daily_token_cap`) counted from the streamed `Usage` events; the quota label comes in Hebrew and
  English (`quota_label`). The router calls `route()` and gets `Use` or `Skip(reason)`: `off`, `owner`, `no-key`, `cap`.
- Streaming, tool use and images are the `Event` and `Block` types. Remote works the same: the daemon holds the key.

## Wire
`Transport` is the seam. The official `anthropic-sdk-rust` implements it in the build that enables this module; it was
not added here (no network, no new dependency without asking). Same for the keyring and Keystore adapters.

## Research (BYO-key Claude in local-first apps)
Not done in this change (no network): compare LM Studio, Open WebUI and LobeHub, and record it in RESEARCH_LOG.md.

## Left
SDK `Transport`, keyring and Keystore `KeyStore` adapters, the settings page (Hebrew and English), the research note.
`cargo test --manifest-path packages/providers/src/kesherd-claude/Cargo.toml` was not run by the agent (blocked).
