---
paths:
  - "apps/web/**"
  - "apps/desktop/**"
  - "packages/core/src/routes/**"
---
# Interface rules (apps/web, apps/desktop, the server's routes)

- The interface works on the computer and on the phone (390 px wide).
- Text a user sees: Hebrew and English. Short components use `L(he, en)` with `getLocale()`; shared words go in
  `apps/web/src/i18n-en.ts` and `i18n-he.ts` (only the language in use is downloaded).
- Anything that does not need the model works without the chat (Roee, 29.11): a surface or page acts by itself through
  its own API call (change month, filter, refresh, pause, retry, change time) — never by sending a chat message or
  waiting for a model turn. The chat is for what needs the model.
- Every page (new or changed) also works inside the chat (Roee, 28.11): register it as a chat surface (card in the
  message, side panel, full screen; phone behaviour) following the "How to add a surface" notes at the top of
  `apps/web/src/surfaces.ts`, and its design board shows the in-chat view too.
