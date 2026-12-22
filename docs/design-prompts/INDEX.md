# Gemini design-board prompts (2026-12-06)

One markdown file per board. Claude sends each through `kesher_add_design` (Designs tab, Gemini design area); Gemini returns the board, KesherAI saves it in `tools/design/incoming/`, Claude reviews and publishes the render made on Roee's PC (never re-render in the sandbox). Nothing here is code: these are briefs only.

## Rules shared by every prompt (the files repeat the short form)
- Follow docs/DESIGN_RULES.md (tokens, spacing and type scale, radii, states, icons, motion, RTL) in every board.
- The interface's own style: the same tokens as the app (`--bg`, `--panel`, `--panel-2`, `--raised`, accent ring, line icons, no emoji in titles), see docs/DESIGN_PRINCIPLES.md. Layers get lighter as they rise; no pure black or white.
- Show Hebrew (RTL, `dir="rtl"`, logical properties) AND English (LTR) side by side, each at 390 px (phone) and 1280 px (computer). Where the screen also lives in the chat, add the in-chat card/panel view.
- Every design visible directly on the canvas: no "tap to open", no collapsed frames, no hover-only states (draw hover and focus as separate small frames).
- No orange glow behind the newest board, no auto-zoom, no marker covering a design. The newest/updated boards get a big note BESIDE the board (never on it): "השינוי הכי חדש" (earlier ones gray "עודכן"); for a redesign, the old board stays next to the new one.
- No text may leave its box at 390 px or 1280 px: long names wrap or truncate with a visible full-text alternative; paths, versions and IDs are isolated LTR (`<bdi dir="ltr">`).
- Touch: 44 x 44 px targets, 8 px apart (12 px between approve and reject), 16 px text fields. Status is never colour alone. Show all four states where they apply: loading, empty, error, done.
- Everything acts by itself without the chat unless it needs the model.
- For the redesign (#93, not before): providers that can load skills use antialgorithm (github.com/mankidev/antialgorithm, MIT) to move past the first generic choice, and run its `check.py` on the board's SVG (text out of its box, contrast, size) before returning it. Plan: docs/REDESIGN_PLAN.md "Later".

## The boards (status: N = new board, U = update of an existing board, gets the newest marker)

| # | Board id | File | Status |
| --- | --- | --- | --- |
| 1 | PcHealthDiskImportRules | [01-disk-rules-card.md](01-disk-rules-card.md) | N |
| 2 | PcHealthDiskDriveChips | [02-disk-drive-chips.md](02-disk-drive-chips.md) | N |
| 3 | GeminiBatch | [03-gemini-batch-card.md](03-gemini-batch-card.md) | N |
| 4 | AgentOverlayMinimize | [04-agent-overlay-minimize.md](04-agent-overlay-minimize.md) | U |
| 5 | ModelTeamCheck | [05-team-check-row.md](05-team-check-row.md) | U |
| 6 | LogsIgnoredSurging | [06-ignored-but-surging-pill.md](06-ignored-but-surging-pill.md) | U |
| 7 | ServerLinkConfirm | [07-deep-link-confirm-card.md](07-deep-link-confirm-card.md) | N |
| 8 | QuickChatWindow | [08-quick-chat-window.md](08-quick-chat-window.md) | N |
| 9 | RemoteWakeNote | [09-wake-screen-note.md](09-wake-screen-note.md) | U |
| 10 | WearTileComplication | [10-wear-tile-complication.md](10-wear-tile-complication.md) | N |
| 11 | ResearchMoveMode | [11-research-move-button.md](11-research-move-button.md) | U |
| 12 | ModelLoadSettings3090 | [12-rtx3090-preset.md](12-rtx3090-preset.md) | U |
| 13 | RunsAttemptsFold | [13-runs-attempts-fold.md](13-runs-attempts-fold.md) | U |
| 14 | TaskChatWriting | [14-task-chat-writing-bubble.md](14-task-chat-writing-bubble.md) | U |
| 15 | RemoteCardScreensOff | [15-remote-card-screens-off.md](15-remote-card-screens-off.md) | U (queued r-20261207-25) |
| 16 | CompanionStatus | [16-companion-signin-start.md](16-companion-signin-start.md) | U (queued r-20261207-26) |
| 17 | OwnNetwork | [17-own-network-tailnet.md](17-own-network-tailnet.md) | N (queued r-20261207-32) |
| 18 | UpdateInParts | [18-update-in-parts.md](18-update-in-parts.md) | N (queued r-20261207-37) |
| 19 | ProcessorModelsInMemory | [19-processor-models-in-memory.md](19-processor-models-in-memory.md) | U of ProcessorCardHealth, old board beside it (queued r-20261207-38) |
| 20 | GamePausesLocal | [20-game-pauses-local.md](20-game-pauses-local.md) | U of the light profile board, old board beside it (scenario only, not rendered) |
| 21 | UpdateWaitsFor | [21-update-waits-for.md](21-update-waits-for.md) | U of UpdateInParts frame 5 and the Updates page, old boards beside it (scenario only, not rendered) |

Scenario files that already exist for some of these (render side, not part of the prompt): `tools/design/scenarios/pc-health-disk-extra.json`, `gemini-batch.json`, `agent-overlay.json`.
