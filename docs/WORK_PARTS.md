# Work parts: every open category split for parallel agents (27.12)

Source: the open rows of [WORK_LIST.md](WORK_LIST.md) (its marks are not changed here), in its priority order.
Planning only: "built" means found by a targeted search, not run or tested. Hours are rough guesses.

**Columns.** Part · Rows (the K number, task id or short row name in WORK_LIST) · Files (the only files the part writes,
plus its own new tests) · Waits for · Done means · h · Max (agents on this part at once) · Who.
**Who:** C = Claude only (security, keys, deleting, starting programs); G = GhostCLI or Codex, Claude reviews;
L = local model is enough (small, no risk); P = runs on the owner's computer or phone; O = the owner.
**One writer.** Parts of one category never write the same file at once. Shared files (this file, WORK_LIST,
`tool-exposure.ts`, the chat tool registries, `server.ts`) go to whoever merges; a part hands over its lines.
**Every code part is also done only when** `pnpm -s typecheck && pnpm -s test` pass (cargo test and clippy for Rust), and
a new screen has its design board and works on the phone over remote.
**Paths:** `core` = `packages/core/src`, `web` = `apps/web/src`, `shared` = `packages/shared/src`,
`kc` = `apps/kesherd/crates/kesher-core/src`.

Rows marked 🟨 "code done, waiting for a check" are not parts: they are in the category 1 table (checks).

## 16 Rust (top priority; max 6 agents, then 1 for 6b)
The full tables are "Parts per stage" in [KESHERD.md](KESHERD.md); this is only what seems left on this branch. Many
K rows still marked ⬜ in WORK_LIST have landed (commits for 6A-6D, 6F, 6G, 6I-6K, 6M, 6N, 7A, 7B, 7G-7I, 8D-8F).

| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| 6E | K137, K139 rest | `kc/games/unity_{cli,fast,hub}.rs`; `core/unity-cli.ts`, `unity-fast.ts`, `kesherd-unity.ts` | - | a real Unity run matches | 2 | 1 | C P |
| 6H | K72 move and delete | `kc/port/` new models file; `core/routes/models.ts` | - | compared on a made-up model tree; checked on Windows | 4 | 1 | C P |
| 7F | K92 rest | `kc/port/` new extensions file | - | registry lists match | 1 | 1 | G |
| 8A | K49, K51 rest | `kc/port/docs.rs`, `import_read.rs` | - | what stays in the app is listed with the reason | 2 | 1 | G |
| 8B | K52-K54 rest | `kc/port/journal_*.rs`, `skills_list.rs`, new personas file | - | file-only routes moved, identity tests | 4 | 1 | G |
| 8C | K58 | `kc/port/` new study avatar file | - | fake programs: same argv | 4 | 1 | G |
| W | wiring of the above | `kc/guard.rs`, `guard_tests.rs`, `rpc-v1.json`, `core/kesherd-port.ts`, `routes/*.ts`, KESHERD.md | each part | green together; every landed part is called | 4 | 1 | C |
| T0-T4 | stage 6b (tools out of the core) | see KESHERD "Stage 6b" | all parts above merged | the core never names a tool | 19 | 1 (2 in T2/T3 prep) | C (T2, T3: G) |

Taken by the PC: K43, K40 tests. K10/K104: only the Windows CI check of the locked save is left (P).
**Waits for the owner:** K84, K88, K89 stay in the app for now (decision 27.12).

## 0a Autonomy (max 6 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| A1 | Antigravity quota from `agy usage` / ACP | `core/antigravity-quota.ts` | - | live number shown, old reader as fallback | 3 | 1 | C |
| A2 | Shared claim list, PC and cloud | new `core/claim-list.ts`, `docs/INBOX.md`; hook in `inbox-runner.ts` | spec first | two runners cannot take one item (test) | 6 | 1 | C |
| A3 | GhostCLI code tasks with the PC off | new workflow in `.github/workflows/`, `apps/hub/src` new module | O: the key as a repo secret | a task sent with the PC off ends on a branch | 8 | 1 | C |
| A4 | r-20261202-59, r-20261214-60 (reviewed, not merged): redo or drop | their branches | A2 merged if it touches the runner | merged or closed with the reason | 3 | 1 | C |
| A5 | OpenAI Batch next to Anthropic (r-236 rest) | new `packages/providers/src/batch-openai.ts` | O: paid key | submit, poll, collect on a fake server | 3 | 1 | C |
| A6 | Delete a rejected review branch after 14 days | `core/` task review module (`keepUntil` reader) | - | only rejected, expired branches go (test) | 2 | 1 | C |
| A7 | Policy line on the autonomy board; effort, budget, Companion boards | `tools/design/scenarios/*.json` (one per board) | - | boards render, he/en, 390 and 1280 | 3 | 3 | G L |
| A8 | Research (no code): Antigravity cloud automation | RESEARCH_LOG.md | - | answer with sources | 1 | 1 | G |

**Built already:** r-236 Anthropic Batch (`packages/providers/src/batch-anthropic.ts`) and Boomerang (`core/delegate.ts`);
update and jobs MCP views (`apps/hub/src/connector-views.ts`); `.kesher/automerge.yml` (`core/automerge-policy.ts`).
**Waits for the owner:** one-list core job that starts tasks by itself; a `.kesher/automerge.yml` for this repo; the
self-release switch; the release trial (a release from the PC); token-savings deck only if he still wants it.

## 0b Remote control (max 3 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| B1 | Cursor path drawn in the overlay; eased path before drag (CD-2/CD-3) | `apps/desktop/src` overlay, `core/computer.ts` | - | the path shows on a Windows run | 4 | 1 | C P |
| B2 | Native capture: JS selector and napi binding rest | `native/remote-capture`, `core/remote-desktop*.ts` | check the 8.12 wiring first | picks native or old path by setting; cargo test | 4 | 1 | C |
| B3 | Real-device checks: two monitors, mixed scaling, take-over, capture numbers, click check | none (results in WORK_LIST by the merger) | a release on the PC | numbers and pass or fail written | 2 | 1 | P O |

macOS and Linux control are under 15 (PF-6, PF-7).

## 16 Redesign, design alignment (max 4 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| R1 | Desktop gets the phone's new design (home, four-item bar, More) | `web/App.tsx`, the navigation files, `styles.css` | boards r-20261225-29, -30 | matches the boards at 1280 | 10 | 1 | C |
| R2 | PersonalHome rest (suggestion, drag, "smaller", why, free time, Now/Continue); Calm Home 2-4 | `web/MyScreenSurface.tsx`, `HomeToolBlocks.tsx`, home page files | R1 (shares navigation); O: the board made on the PC | board items on screen, saved layout kept | 8 | 1 | G |
| R3 | Full design refresh: unified menu's remaining places | the pages not named in R1, R2 | R1 | no hand-made choice rows left | 6 | 1 | G |
| R4 | Gemini boards check; overflow scenario for Light profile; page-card state words | `scripts/ui-overflow-check.mjs`, `tools/design/scenarios` | - | scenarios pass at 390 | 3 | 1 | L |
| R5 | Trial without Electron (Tauri / WebView2): memory and open time | new `apps/` trial folder only | O: OK to add the dependency | measured numbers against today's app | 6 | 1 | C P |

**Waits for the owner or another agent:** phone app redesign (row says another agent; R2 does not touch `apps/android`).

## 0c Watch approvals (max 1 agent)
No code part left. Checks only (category 1): watch approvals, watch chats, watch app install from the phone (P O).

## 1 Check what shipped (not code; max 1 agent per device)
The largest open group: the 🟨 rows. An agent can prepare a checklist and read logs; the check itself needs the device.

| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| V1 | PC app checks (0a, 0b, 10, `[perf]` lines, game guard, updates) | new checklist in docs/ | the release installed | each row pass or fail with a log line | 4 | 1 | P O |
| V2 | Phone and remote checks (390 px; editors, approvals, hub, Nano, Study) | checklist | release on the phone | same | 4 | 1 | O |
| V3 | Watch, second computer, real engines (Unity, Unreal, Godot), macOS, Linux | checklist | the hardware | same | 4 | 1 | O P |
| V4 | Boards not yet rendered; overflow runs the rows ask for | `tools/design` output only | a web build | rendered, no overflow | 3 | 1 | P L |
