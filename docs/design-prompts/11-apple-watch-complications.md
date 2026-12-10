# Board AppleWatchComplications: Apple Watch Complications, Smart Stack & Control Widget (new)

Screen: the Apple Watch face with three widget families (Circular Small / Inline / Rectangular complications, Smart Stack relevance, and the watchOS 26 Control Widget). This board is not 390/1280: draw a 44 mm round watch frame (~198 px content width) showing all three surfaces side by side, plus a 390 px phone frame showing the paired iOS companion screen that mirrors the Wear OS status line. Use the KesherAI gold (#D4A843) for active states and graphite (#2C2C2E) backgrounds; avoid purple/indigo defaults.

## What to show

- **WidgetKit Complications** (left): Circular Small shows only the pending-approval count as a number with a gold ring when > 0; Inline shows `2▶ 1!` in the same format as `watchShortText`; Rectangular shows the full `watchStatusLine` (tasks · approvals · next schedule) truncated to two lines. All three use the shared `WatchStatusMessage` payload from `packages/shared/src/watch-status.ts`. Zero state: check icon + "All clear" / "הכול פנוי".
- **Smart Stack Relevance** (center): the same Rectangular complication promoted into the Smart Stack when `approvals > 0` OR (`tasks > 0` AND a schedule edge arrives within 15 minutes). The relevance score is computed on the phone before push: `score = approvals * 10 + tasks + (nextWithin15Min ? 5 : 0)`. Only one promotion per 4-hour budget window; the phone queues the highest-scoring moment and drops lower ones. Label the stack card "KesherAI" with the gold ring accent.
- **Control Widget** (right, watchOS 26+): a single toggle button labeled "Stop task / עצור משימה" that fires the existing `quick-stop` route via the iOS companion. Disabled when no task runs (greyed out, label "No tasks / אין משימות"). Uses the same `WatchStatus.tasks` count to gate availability. No text input, no chat, no approval actions — those stay on the phone per the Wear OS precedent.

## Budget rules (hard limits)

- **Timeline refresh**: at most 4 per hour per complication family. The phone batches updates: when multiple fields change within 60 s, it sends one `WatchStatusMessage` and requests one timeline reload for all three families. Schedule-edge refreshes are pre-scheduled at `next.at - 60_000` so they don't consume a push slot.
- **Push budget**: at most 50 pushes per day across all families. The phone tracks the daily counter (reset at local midnight) and drops non-critical updates when the remaining budget falls below 8. Critical updates (`approvals` crossing 0→1 or 1→0, `quick-stop` becoming available/unavailable) always consume a slot; routine count changes are coalesced.
- **RelevanceKit promotions**: at most 1 Smart Stack promotion per 4-hour window. The phone keeps a sliding-window counter and only promotes when the current score exceeds the last promoted score by ≥ 3.
- **Staleness**: every complication carries `until` from `WatchStatusMessage.until`; the widget renders a greyed-out dash ("-") once expired and does not request a refresh until the next push arrives.

## Data contract

The iOS companion receives the exact same `WatchStatusMessage` JSON over `WCSession.transferUserInfo` that the Wear OS app receives over the Data Layer (`apps/android/wear/CONTRACT.md`). No new fields. The Swift widget extension reads it from the shared App Group container; the Control Widget reads only `tasks` and the `quick-stop` token from the same container.

## Acceptance

- [ ] WidgetKit complications render correctly in Circular Small, Inline and Rectangular families using `watchShortText`, `watchTasksText` and `watchStatusLine`.
- [ ] Smart Stack promotes only when the relevance score threshold is met, at most once per 4 h.
- [ ] Control Widget toggles `quick-stop` and disables when `tasks === 0`.
- [ ] Timeline refreshes ≤ 4/hour per family; pushes ≤ 50/day total; verified by a unit test against a simulated 24 h event stream.
- [ ] Zero-state and stale-state render without requesting extra refreshes.

## Notes for the designer

- Match the Wear OS visual language: gold ring for pending, play mark (▶) for running, bang (!) for high-risk approval. See `apps/android/wear/src/main/res/drawable/kesher_pending.xml`.
- Hebrew text uses the same strings as `packages/shared/src/watch-status.ts` (`watchStatusLine(s, "he")`); do not invent new translations.
- The Control Widget is watchOS 26+ only; older watches show only the complications and Smart Stack. Mark this clearly in the design.