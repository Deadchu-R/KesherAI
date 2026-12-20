# kesherd: optional Claude API provider (BYO key) — plan

Status (20.12): the provider logic (config off by default, `KeyStore` trait, router rule, daily cap, key redaction) is in
`packages/providers/src/kesherd-claude/` as a standalone dependency-free crate with unit tests. No `kesherd` crate exists
in this repo yet, so it is not wired in. The `anthropic-sdk-rust` calls (streaming, tools, images), the keyring-backed
`KeyStore` and the settings UI are still open (they need network to add and check the dependency).
Run the tests: `cargo test --manifest-path packages/providers/src/kesherd-claude/Cargo.toml`.

## Rules (from Roee, 20.12)
- Optional provider, **off by default**. Built only in the optional provider module (cargo feature `provider-claude-api`); the core crate has no dependency on it.
- SDK: the official `anthropic-sdk-rust` (github.com/anthropics/anthropic-sdk-rust). Pin the version and check its license and that it is the official repo before adding it (not verified here: no network).
- API key only in the OS keyring (Windows Credential Manager, macOS Keychain, libsecret) and Android Keystore. Never in git, logs, config files or crash reports. Redact `x-api-key` and `sk-ant-*` in every log line.
- Features: streaming, tool use, images.
- Same provider router and rules as the other providers: cheap default model (Haiku class), quotas shown in the UI, daily cap (default low, stops the provider when reached).
- Roee's own tasks use his subscription (Claude Code / app). The router must never choose this provider unless the user has turned it on: no fallback, no "auto" pick, and no use for self-work.
- Settings in Hebrew and English; works in remote (the key stays on the machine that runs kesherd, the phone only sends the toggle and the key once, over the existing paired channel, into the keyring).

## Design
1. `ProviderConfig { enabled: false, model: <cheap default>, daily_cap_usd, daily_cap_tokens }`. Stored in the plain config; the key is not.
2. `KeyStore` trait with `get/set/delete`; the real one uses the keyring crate, tests use an in-memory fake. The provider reads the key only through `KeyStore` at request time and keeps it in a zeroizing buffer.
3. Router: `eligible(provider) = config.enabled && key_present && under_cap`. Task source `self-work` and `owner` are never eligible unless an explicit per-task override is set.
4. Usage ledger per day (tokens and cost from the API `usage` field), exposed to the settings page and the status line.

## Tests to write (cargo test in the provider module)
- `default_config_is_disabled`.
- `router_skips_provider_when_disabled`, and `router_skips_for_owner_tasks_unless_enabled`.
- `key_is_read_only_from_keystore`: a fake keystore holds the test key; the env var and config file with the same name are ignored; the key never appears in `Debug`/log output.
- `daily_cap_blocks_next_request`.
- Streaming, tool-use and image request/response mapping against recorded fixtures (no network).

## Research still to do (needs network; not done)
How LM Studio, Open WebUI and LobeHub expose a BYO Anthropic key (where the key lives, per-provider toggle, model list, quota display). Write the result to `docs/RESEARCH_LOG.md` with the "Language and weight" rule.

## Open
- Where the `kesherd` crate lives, so the provider module and its tests can be added.
- The web/desktop settings page (Hebrew + English) and the server route that stores the toggle; the existing TypeScript Anthropic provider is in `packages/providers/src/anthropic.ts`.
