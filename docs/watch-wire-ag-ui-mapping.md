# Watch Wire Schema & AG-UI Interrupt Mapping

This document pairs with `packages/shared/src/watch-wire.schema.json` (v1). It explains how each watch wire message maps to an AG-UI interrupt or event so the phone and computer can translate between the two without re-inventing the shape on either side.

## Size contract

Every encoded message on the Wearable Data Layer MUST be **≤ 16 384 bytes** (UTF-8). The JSON Schema enforces field-level bounds that keep the worst-case payload well under this limit:

| Message | Worst-case size estimate | Notes |
| --- | --- | --- |
| RunSummary | ~350 B | Bounded title (60) + summary line (120) + enums and timestamps. |
| ApprovalRequest | ~900 B | 4 buttons × (kind + label≤20 + path≤200 + hold) + title/question. Matches the v1 card in `apps/android/wear/CONTRACT.md`. |
| ApprovalDecision | ~230 B | id + path + timestamp. Same shape as `/kesher/answer`. |
| VoiceSubmission | ~560 B | Text ≤ 500 chars + language tag + timestamp. Audio never travels; transcription happens on the watch. |
| PinnedAction | ~300 B | Label ≤ 20 + path ≤ 200 + icon name + timestamp. Fits complication/tile tap payloads. |

The envelope (`v`, `kind`, `payload`) adds < 60 B. Total per message stays below 1 KB in practice, leaving headroom for transport framing.

## AG-UI interrupt mapping

AG-UI defines a small set of interrupts/events that flow between agent and UI. The watch is a *secondary* UI: it receives only what fits on a wrist and sends back only decisions and short voice replies. The phone translates as follows:

| Watch wire message | AG-UI counterpart | Direction | Translation notes |
| --- | --- | --- | --- |
| `RunSummary` | `RUN_STARTED` / `RUN_FINISHED` / `RUN_ERROR` | Agent → UI | Phone collapses the stream into one summary per run. `state` maps directly; `progress` comes from step counts when available, else 0/1. |
| `ApprovalRequest` | `APPROVAL_REQUESTED` | Agent → UI | Mirrors the existing approval card. `risk=high` forces `phoneOnly=true`; the watch shows Deny + "Open on phone" per CONTRACT.md. |
| `ApprovalDecision` | `APPROVAL_RESPONDED` | UI → Agent | Phone forwards `{id, path}` as the AG-UI response. `answeredAt` is local-only (not part of AG-UI) and used for expiry checks. |
| `VoiceSubmission` | `USER_MESSAGE` (text) | UI → Agent | Phone wraps the transcribed text into a regular user turn tagged with `source=watch`. No audio bytes cross the wire. |
| `PinnedAction` | `CUSTOM_EVENT` (`pinned_action`) | Bidirectional | Agent pushes pinned actions via a custom event; the watch stores up to 4. A tap sends back a `CUSTOM_EVENT` with the same `id`, which the phone turns into the matching API call (e.g. `api/quick-stop/<code>`). |

### What does NOT travel

- Raw step text, command output, file contents, images or audio.
- Secrets, tokens, paths outside the app, or user PII.
- Full AG-UI event streams: the watch sees only the collapsed summary.

### Versioning

Both sides read `v` first. An unknown version is dropped silently (the watch keeps showing the last known good state). Schema changes bump `v` and update this doc + the schema together.

## Open questions / future work

- Apple Watch support would reuse the same JSON schema but deliver it via WCSession; the mapping table stays identical.
- If AG-UI adds a native `VOICE_INPUT` event, map `VoiceSubmission` to it instead of `USER_MESSAGE`.
- Pinned actions may later carry a tiny icon bitmap (≤ 1 KB); the schema already reserves `icon` as a string name for now.