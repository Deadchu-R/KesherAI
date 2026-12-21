# XSS checklist

- **Source:** Claude-BugHunter, "web-vuln checklists for local hub + phone remote" (Gemini research r-20261221-10, `docs/research/r-20261221-10.md`).
- **Author / license:** Written by KesherAI for this product, inspired by the class names of the Claude-BugHunter checklists (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). The original text was not available when this was written, so the items are KesherAI's own, not a copy or translation. Compare with the original if it is found.
- **KesherAI adaptation:** the interface (React, `apps/web/src`) shows model output, web pages, shared chats and proposals from guests; the phone app and desktop app load the same pages. There is no cloud origin, but one script in the page can use the stored key.
- Repo pointers are in `packages/core/src/` unless noted. Mark each item pass / fail / n.a. with where you checked.

## Checks
- [ ] No `dangerouslySetInnerHTML` or `innerHTML` on model output, chat text, file names, device names or guest input without sanitizing (search `apps/web/src`; each hit has a reason).
- [ ] Markdown rendering drops raw HTML and `javascript:` / `data:` links.
- [ ] Generated pages (designs, mini apps, web builds) run in a sandboxed iframe with their own CSP: `routes/mini-apps.ts` sends `MINI_APP_PAGE_CSP; sandbox ...`; design proposals are sanitized and wrapped by `lockedPage` (`design-proposals.ts`).
- [ ] The interface's Content-Security-Policy (`server/options.ts`) has no `unsafe-eval` and no wildcard script source.
- [ ] A page that held the real token in its URL cannot send it away: plugin files use their own key (`PLUGIN_FILES_KEY` in `auth.ts`), not the shared token.
- [ ] Device names are cleaned on save (`cleanName` in `device-keys.ts`), but are still escaped when shown (log, notifications, phone push).
- [ ] Guest-sent text (`routes/guests.ts`) is escaped everywhere the owner sees it.
- [ ] Notification text (`phone-push.ts`, `notify.ts`) is plain text.
- [ ] The key is not kept where a script can read it more than needed; a page opened from the web never receives it.

## Evidence to keep
The input string, the screen, and the DOM result. A harmless marker (`<b>x</b>`) is enough; no real payloads against real data.
