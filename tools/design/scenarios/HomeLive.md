# HomeLive — מסך הבית הרחב: מחכה לך, רץ עכשיו ומצב המחשב

Boards for `apps/web/src/HomeLive.tsx` (the live half of the wide Desktop Home, board `DesktopRedesignHome`), at the state of commit `c993fb8` on `main` (remote phone home: the phone board's cards first, RM2). Each frame has a Hebrew RTL and an English LTR version at 390 px (phone) and 1280 px (desktop), and every board also shows the in-chat view (the home as a card in the chat, and opened into the chat's side panel).

The component is the two columns under the wide Home's message box, not a page of its own: it renders into `.home-cols` (a grid, `minmax(min(360px, 100%), 1fr)`, gap `--sp-4`) and portals the connection pill into the header's `pill` slot. The desktop layout is unchanged by `c993fb8`; what changed is the phone on the computer (`phone` prop, `isRemote()` at phone width): the start screen is titled KesherAI, shows "Connected" with the network route, the computer's card, each waiting item as a whole card, and shortcuts, and the message box follows. The saved personal Home layout is unchanged.

## Frames

| Frame | What it shows |
|---|---|
| `HomeLive` (desktop, 1280) | The two columns as before: `HomeNeeds` thin rows (3), `HomeRunning` one line, `HomeStrip` one line. |
| `HomeLivePhone` (390) | The remote phone home: title KesherAI, "Connected" with the route, `PcCard` (computer name, GPU %, model loaded, Remote control / PC health), waiting items as whole `NeedCard`s, shortcuts, then the message box. |
| `HomeLivePhoneEn` (390) | The same phone home in English LTR. |
| `HomeLiveOld` (390) | The previous phone home (before `c993fb8`): the one-column home with thin rows and the strip. Shown next to the new one because the look changed. |
| `HomeLiveInChat` (≤560) | The in-chat view: the home as a card in the chat, opened into the chat's side panel. |

## Layout

- `.home-cols` is a grid of `repeat(auto-fit, minmax(min(360px, 100%), 1fr))` with gap `--sp-4`; each `section` is `min-width: 0`. At 1280 px the two columns sit side by side; at 390 px the grid collapses to one column and `HomeLive` renders with `phone`, so the phone home shows `PcCard` and the needs as cards instead of the strip and thin rows.
- On the phone home, order is fixed: live (PcCard + needs as cards), shortcuts, about, composer. The composer is last, after the cards.
- `PcCard` is a `Card` with tone `good` when the PC is reachable, `idle` when not; the name is `live.name ?? location.hostname`, GPU line is `כרטיס מסך {util}% · {temp}°` plus `מודל אחד טעון` / `אין מודל טעון`. Actions: `שליטה מרחוק` (#/remote) and `בריאות המחשב` (#/health), each a 44 px button.
- `HomeNeeds` with `cards` renders `.hm-needs.hm-cards` as a flex column, gap `--sp-2`, no border or background; each `NeedCard` is a full `Card` (warn for approvals, accent for questions) with its own answer buttons, not a thin row.
- Shortcuts (`.home-shortcuts`) are the pinned tools as 44 px buttons, flex-wrap, gap `--sp-2`.
- The connection pill portals into the header's `pill` slot; on the phone home it reads `מחובר` / `Connected` with the route (`מחובר · {route}` / `Connected · {route}`).

## Copy (exact strings)

Every string is copied from `apps/web/src/HomeLive.tsx`, `apps/web/src/Home.tsx`, `apps/web/src/HomeStrip.tsx` and `apps/web/src/HomeNeeds.tsx` at `c993fb8` (Hebrew verbatim, English as in the code).

| Hebrew | English |
|---|---|
| מחובר | Connected |
| מחובר · {route} | Connected · {route} |
| כרטיס מסך | GPU |
| מודל אחד טעון | one model loaded |
| אין מודל טעון | no model loaded |
| שליטה מרחוק | Remote control |
| בריאות המחשב | PC health |
| אישור | Approve |
| אשר | Allow |
| דחה | Deny |
| ענה | Answer |
| פתח | Open |
| מחכה לך | Waiting for you |
| רץ עכשיו | Running now |
| מחשב | PC |
| היום | Today |
| פרטים | Details |
| לסגור | Close |

## Check (acceptance)

Open each frame at 390 px and 1280 px, in Hebrew RTL and English LTR, and the `id="in-chat"` section at up to 560 px: no horizontal scroll (`scrollWidth <= clientWidth`), only theme tokens (`--panel`, `--border`, `--accent`, `--accent-soft`, `--good`, `--warn`, `--bad`, `--muted`, `--raised`), no hard-coded hex values, and every status has a word next to its colour.
