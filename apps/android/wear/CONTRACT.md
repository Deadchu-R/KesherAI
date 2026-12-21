# Phone <-> watch messages (Wearable Data Layer)

One place for the messages between the phone app (`plugins/notify`: `WearBridge.java`, `WearAnswerService.java`) and
the Wear OS app (`CardService.kt`, `MainActivity.kt`). All are `MessageClient` messages with a UTF-8 JSON body; nothing
is polled. The same paths live in `WearPaths.kt`, `WearBridge.java` and `WATCH_PATHS` (packages/core/src/watch-card.ts).

| Path | Direction | Body | Meaning |
| --- | --- | --- | --- |
| `/kesher/approval` | phone -> watch | a card (below) | Show this ask; one card per `id` (a newer one replaces it). |
| `/kesher/approval/clear` | phone -> watch | `{id}` | The ask was answered or ended elsewhere: take the card away. |
| `/kesher/answer/seen` | watch -> phone | `{id}` | The card was really posted (notifications allowed on the watch); only then does the phone keep its own bridged note off the watch for 24 h. |
| `/kesher/answer` | watch -> phone | `{id, path}` | An answer: `path` must be one of that open card's button paths; the phone posts it once to the computer. |
| `/kesher/answered` | phone -> watch | `{id, status}` | How it went: 2xx sent, 410 already answered (or not an open card), anything else failed. |
| `/kesher/state` | watch -> phone | `{notif}` | Whether the watch app may show notifications now (permission and channel). While `notif` is false the phone does not hold its bridged note back, and the "Send test notification" check says so. |
| `/kesher/status` | phone -> watch | a status (below) | The status line for the Tile: counts and the next schedule change, words already written. Silent. |
| `/kesher/pc/ask` | watch -> phone | empty | "Which computer do I pair with?" (direct watch keys, below). |
| `/kesher/pc/address` | phone -> watch | `{base}` | The computer's home address only (an http(s) origin, never a key, never the internet link). |
| `/kesher/rpc` | watch -> phone | `{id, method, path}` | A call the phone makes to the computer for the watch, with the phone's key. Only the watch scope passes (`WearRelay.rpcPath` in the notify plugin's core): `GET api/watch/approvals`, `GET api/watch/status`, `POST api/watch/approvals/<conv>/<request>/approve\|deny` (sent with `?via=watch`; the computer still refuses Approve on a high-risk ask), and the watch's chats (Roee 12.12, phone's key only): `GET api/watch/chats`, `GET api/watch/chats/<id>`, `POST api/watch/chats/<id>/messages` (the request carries `text`, 1-1000 characters; the phone posts `{text}`), `POST api/watch/chats/<id>/stop`. Anything else answers 403 on the phone and never reaches the computer. |
| `/kesher/rpc/result` | phone -> watch | `{id, status, body}` | Its answer: the computer's status (-1 unreachable, 403 refused on the phone) and body (at most 64 KB). |

The phone acts on no other watch -> phone path (`WearRelay.allowed`); the manifest filter lists the same ones.

Showing an ask once: a phone note whose ask also went to the watch app as a card carries the bridge tag `kesher:card`
(other notes keep `kesher:<channel>`), and every bridged note has the dismissal id `kesher:<id>`, so a swipe on one
side takes the other's copy away. The watch app sets `BridgingManager` to leave `kesher:card` out of bridging while its
notifications are on (`Notices.bridging`, on opening the app and on every card), and lets it bridge again when they are
off. The phone's own 24 h hold (`/kesher/answer/seen`) still applies on top.

The phone posts a watch's answer with `via=watch` added to the path (`?via=watch`, or `&via=watch` after `?d=`), so
the computer's answers log (packages/core/src/ask-answers.ts) can say it came from the watch; the path the watch sends
stays exactly the card's.

## The card (`v: 1`, built by the computer: `watchCardOf` in packages/core/src/watch-card.ts)

`{v, id, title (<=60), q? (<=120), risk: "high"|"normal", phoneOnly?: true, open?: "#/…", expiresAt? (ms), buttons}`;
each button `{kind: "deny"|"approve"|"stop", label (<=20), path, hold}`. A `stop` is "Stop task" on a running task's note (its card may come on any channel): held like an approve, dropped from a high-risk card, its path is `api/quick-stop/<code>` (one-time, 15 min, voided when the task ends).

Rules both sides keep:
- Deny first and the default focus; an `approve` (anything that says yes) needs a 1.5 s press-and-hold on the watch.
- A high-risk ask never carries an `approve`: its yes stays on the phone (where the number match and the phone's unlock
  guard it). The card says `phoneOnly`, and the watch shows Deny and "Open on phone". The watch also drops any
  `approve` from a high-risk card itself, should one come.
- "Open on phone" starts `kesherai://open?path=<encoded open>` on the phone (RemoteActivityHelper); the phone app
  shows that page (apps/web/src/main.tsx accepts only an app page `#/…`).
- Approve is refused on a locked watch (off the wrist) and on a watch without a screen lock. Nothing is sent after
  `expiresAt`; a card without one gets 15 minutes on the watch (the computer's one-time codes last that long).
- A card never carries the step's text, a command's output or a file.
- Unknown `v`, an empty `id`, or no buttons (and not `phoneOnly`): the watch ignores the card.

## The status (`v: 1`, built by the computer: `watchStatusMessage` in packages/shared/src/watch-status.ts)

`{v, tasks, approvals, quiet, next?: {use: "autonomous"|"quiet", active, at, hhmm, days, wd}, short (<=12), tasksShort (<=2, optional: "0"…"9+", the tasks-only complication), line: {he, en} (<=120), until (ms)}`.
The words are written by the computer in both languages; the watch picks one, shows it on the Tile only while
`now < until`, and keeps nothing else. Counts and a clock time only: no titles, no text.

## The shared test fixture

`src/test/resources/watch-contract.json` holds the paths, the open link, the answer body, example messages with the
card each must build, and cards the watch must refuse. `packages/core/src/watch-card.test.ts` checks the computer
builds those cards; `src/test/kotlin/.../CardContractTest.kt` checks the watch reads them. Change the fixture and both
sides together.

## Direct watch keys (PC, watch and phone sides built)

For a watch that talks to the computer itself (Wi-Fi/LTE, without the phone), the computer mints a key per watch
(packages/core/src/watch-tokens.ts, routes in packages/core/src/routes/watch-pairing.ts, Settings → Phone → Watches).

- Pairing: the PC shows an 8-digit code and a QR code with `{v: 1, k: "kesher-watch", code, port, computer}` (no key in
  it). The watch sends `POST /api/watch/redeem {code, device}` once, on the home network or Tailscale (refused through
  the internet link), and gets `{id, token, computer}`. A code works once, 5 minutes, voided after 5 wrong tries.
- The key (`kw_…`) goes in `Authorization: Bearer`. It opens only `GET /api/watch/approvals` (`{approvals: [{conversationId,
  requestId, title (<=60), tool, risk: "low"|"high", at}]}`, never the step's text) and
  `POST /api/watch/approvals/<conversationId>/<requestId>/approve|deny` (200 ok, 403 an approve of a high-risk one,
  410 already answered). Everything else answers 403; a revoked or expired key answers 401.
- The PC keeps only the key's SHA-256, in a list sealed with the system's protection (DPAPI / Keychain / keyring via
  Electron safeStorage). "Revoke watch" (one or all) works at once; a key unused for 30 days stops working.

On the devices (built; Tink and DataStore approved 12.12):
- Watch (`WatchKey.kt`, logic in `WatchPairing.kt`, screen `PairScreen.kt`): "Pair with computer" under the cards asks the
  phone for the address (`/kesher/pc/ask`), takes the 8-digit code, redeems it and keeps `{base, id, token, computer}`
  in one DataStore file encrypted with a Tink AEAD (AES-256-GCM; keyset sealed by an Android Keystore key), never in
  plain SharedPreferences or logs. The key goes only in `Authorization: Bearer` to that address. A 401 forgets it at
  once and the screen says "pair again"; a new address from the phone drops the key (re-pair). The screen shows the
  computer's name and how many approvals wait there; answering them from the watch (`WatchKey.answer`, never an
  approve of a high-risk one) still needs its buttons, which must keep the press-and-hold and unlocked-watch rules.
- Phone (`WearAnswerService` + `WearRelay` in `src/core`): acts only on the allowlisted watch -> phone paths, posts an
  answer only for an open card's path, and answers `/kesher/pc/ask`. Its own `kd_` key moved from plain preferences to
  `SecureStore` (Tink AEAD + DataStore, same scheme); a key written plain by pairing is moved in on the next read.
- Dismissal sync through BridgingManager (`androidx.wear:wear-phone-interactions`, approved 12.12): a note whose ask
  also went to the watch as a card carries the bridge tag `kesher:card`, and the watch app (`Notices.bridging`) leaves
  that tag out of bridging, so the ask shows once; the 24 h "card shown" hold above stays as the fallback.
- iOS: there is no iOS app in this repo yet. Its companion keeps the `kw_` key as a Keychain generic password
  (`kSecClassGenericPassword`, service `dev.kesherai.watch`, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, no
  iCloud sync), sends it the same way and deletes it on a 401.

Where this meets the DataClient / WatchConnectivity bridge (r-20261205-136, built separately): this side uses only
`MessageClient` messages and the phone's `WearableListenerService`. A DataClient sync layer or an iOS
WatchConnectivity session must not carry the `kw_`/`kd_` keys (each device keeps its own, encrypted), and should send
the computer's address the same way as `/kesher/pc/address` (an origin only), so the watch's pairing works with either.

Watch chats (Roee 12.12: the watch may write to chats through the phone's key). Built on the phone and the computer
(night 12-13), with the watch screens: "Chats" under the cards (ChatsScreen.kt: list, one chat, Reply by voice or
keyboard through the system input screen, quick replies, Stop while it works; ChatRelay.kt waits for `/kesher/rpc/result`). Computer: packages/core/src/routes/watch-chats.ts. A watch's own
`kw_` key never opens these (watch-tokens.ts `watchScopeAllows`); only the phone's relay does.
- `GET api/watch/chats` -> `{chats: [{id, title, at, busy}]}`: at most 15, pinned first then newest, no agent runs or
  test chats, titles cut to 60.
- `GET api/watch/chats/<id>` -> `{id, title, busy, messages: [{role: "user"|"assistant", text}]}`: the last 6 text
  messages, each cut to 600 characters (ends with "…" when cut). 404 for an unknown chat.
- `POST api/watch/chats/<id>/messages` with `{text}` (1-1000 characters) -> `{ok}`; 400 empty, 413 too long, 404
  unknown, 409 when the chat refuses (busy with something it cannot queue). The phone counts it as written on the phone
  (its answer notifies the phone).
- `POST api/watch/chats/<id>/stop` -> `{ok}`; 404 unknown.
The relay request is `{id, method, path, text?}`; `text` is read only for the messages call. This is the scope
r-20261205-135 and r-20261205-136 build on.

Compact sync bridge (r-20261205-136): `packages/shared/src/watch-sync.ts` defines one envelope for both platforms,
`{v: 1, kind: "chats"|"chat"|"note", ...}`: the chat list (at most 15), one chat (last 6 messages, 600 characters each)
and a watch voice note (transcript text only, at most 2400 characters, no audio), all under 60 KB. Android carries it on
the Wearable `DataClient` at `/kesher/sync/<kind>` (`WatchDataSync.kt`, DataMap key `json`); iOS on `WatchConnectivity`
(`apps/ios/WatchBridge/PhoneWatchBridge.swift`: `updateApplicationContext` for the newest list/chat, `transferUserInfo`
for queued notes). Neither carries the `kw_`/`kd_` keys; both refuse a payload that holds one.
