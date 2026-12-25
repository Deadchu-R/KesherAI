# Computer redesign: Home, side menu, "More"

Brings the phone's design (0.6.687, `tools/design/scenarios/phone-redesign.json`) to the computer. No restyling until
the desktop boards are approved. What must survive is pinned in `apps/web/src/home-nav.render.test.ts`.

## Files to change
| Screen | Files (apps/web/src) |
| --- | --- |
| Home | `App.tsx` (`Home()`, `ApprovalsPill`), `.home*` rules in `styles.css` |
| Side menu | `Sidebar.tsx`, `SidebarShortcuts.tsx`, `SidebarEdit.tsx`, `.sidebar` / `.nav-*` / `.side-*` rules |
| "More" (top bar ☰) | `AppBar.tsx`; entries come from `AppMenu.tsx` (`useAppMenu`) |

`Home()` is inside `App.tsx` (600 lines): move it to its own `Home.tsx` first, as a commit with no visual change.

## What the phone already gives
The phone screens are plain DOM in `apps/android/www` (`phone-home.js`, `phone-more.js`, `phone-shell.css`), not React,
so no component can be imported. What carries over is the design and the content order:
- Home: computer card (name, GPU, temperature, loaded model; main button; two secondary), then "Waiting for you · N"
  (approval cards with Allow / Deny, question rows), then a row of quick actions.
- More: titled groups of full-width "name ... value" rows (computers, this device, everything else).
- Look: cards with 14px radius and a 4px status edge, small muted group headings, status pills.
- The server calls Home uses already exist: `/api/pc-status`, `/api/approvals`, `/api/inbox/waits`,
  `/api/inbox/answer`. On the computer, `usePending()` already feeds the approvals pill.
- `PhoneTabs.tsx` is the web app's narrow-screen bar, not the Android tabs: leave it unless a board says otherwise.

## Must survive
- Home: greeting with the name, the About-you card, message box (Enter sends, Shift+Enter new line, no auto focus on
  touch), `#/?ask=` prefill, attachments, web, persona, model with Auto and Gate, approvals mode, incognito.
- Under the box: ideas, five recent chats, pinned tools, in the user's order and with hidden ones left out
  (`homeOrder`, `homeHide`).
- Side menu: one "new" button for the side you are on; pins in the user's order (`/api/pins`; long press and drag);
  shortcuts (add, edit, move, remove); edit mode; search; projects and sharing; recent, routine, test, run and archived
  chats; account, updates, language, settings; the phone-app buttons; resize grip (arrows, Home, double click).
- "More": the same entries as the side menu, then edit, settings, health, language, view switch, updates, restart,
  computers, disconnect. The conditional ones depend on the phone app, remote, or desktop app.
- Settings → Appearance: `navOrder` / `navHide` order the tool groups (`AppsPage.tsx`, `orderGroups`).
- Keys: Ctrl+K (changeable), Ctrl+\ in a chat, Ctrl+Tab and Ctrl+1..9 (`PageTabs.tsx`), Escape clears search and closes
  the edit dialog; controller buttons through `data-pad` (≡, B, Y).

## Risks
- Three menus share `useAppMenu`; a change made in one screen's markup only would split them again.
- `data-pad`, `data-slide-menu`, `data-edit-id` and `data-drag-id` drive the controller, swipe and drag: keep them.
- `App.tsx` moves focus to the page heading when focus is in `nav.sidebar`: keep that element and class.
- Appearance CSS and themes target today's class names; renaming them breaks users' saved looks.
- RTL and the 390px width use the same components: check both.
- Not covered by the tests: ☰ items (the menu renders only when open), drag and long press, key handlers in effects
  (pinned as source text, so a moved handler needs its test line moved). Check these by hand or with design scenarios.
