# kesherd Claude API provider (optional, BYO key)

Status: core logic only (`packages/providers/src/kesherd-claude`, std only, tested). Not wired into kesherd yet.

## Rules (Roee, 20.12)
- Off by default. Built only as the optional provider module; kesherd core has no dependency on it.
- The key lives only in the OS keyring / Android Keystore (`KeyStore` trait, the one place it is read). Never in git, logs, config files or `Debug` output (`Secret` prints `***`).
- Never picked for the owner's own tasks (he uses the subscription) unless `allow_owner_tasks` is turned on too.
- Same router and rules: cheap default model (Haiku class), quota shown (Hebrew + English labels), daily cap.
- Capabilities: streaming, tool use, images. Works in remote because the key is read on the daemon host.

## Left
- SDK calls with github.com/anthropics/anthropic-sdk-rust behind a `Transport` trait and an optional cargo feature (adds a dependency: needs approval; no network was used here).
- Real keyring adapters (Windows Credential Manager, macOS Keychain, Secret Service, Android Keystore).
- Settings UI (Hebrew + English) and router registration once `apps/kesherd` has a provider router.
- Research on how LM Studio, Open WebUI and LobeHub expose BYO-key Claude (not done: no network).
