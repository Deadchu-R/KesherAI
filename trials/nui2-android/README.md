# NUI2: can CPUI run on Android?

Trial only, on `wip/nui2-android-0101`. Nothing here ships. Sample data only.
The same small Hebrew screen (title, a mixed Hebrew/English line, 500 rows, a dialog, a text box and a send
button) is built twice: `cpui/` (CPUI 0.5.0, Apache-2.0) and `web/` (a bare WebView, no libraries).
`.github/workflows/nui2-android.yml` runs only for `wip/nui2-*` pushes and uses no secrets.

## Answer

Yes, it builds and runs: x86_64 and arm64 built on the first try, no crash, in the emulator (Android 14, API 34).
It is not a replacement for the phone app. The blockers are around the screen, not the drawing: no
accessibility tree, a keyboard integration with gaps, no layout mirroring, and none of the phone app's features.

## Numbers

Emulator on a GitHub runner, 720x1600, software graphics. Two images (AOSP keyboard, Gboard), several runs.
These are not phone numbers; compare the two columns only.

| | CPUI | WebView |
|---|---|---|
| Opening, cold, to first drawn frame (median of 10 per run, 7 runs x 2 images) | 0.19 to 0.55 s | 0.79 to 1.41 s |
| Opening, last run (AOSP / Gboard) | 0.21 / 0.33 s | 1.06 / 0.95 s |
| Memory idle (PSS; WebView = app + renderer, shared zygote not counted) | 16 to 17 MiB | 97 to 121 MiB |
| Memory after scrolling | about 23 MiB | 100 to 125 MiB |
| Scrolling, 20 swipes: average frames a second | 61 to 62 | 34 to 50 |
| Scrolling, 20 swipes: CPU time | 2.4 to 5.5 s | 5.6 to 7.7 s |
| Idle CPU over 10 s | 0 | 0 to 20 ms |
| APK | 4.6 MB arm64, 5.2 MB x86_64 (library stored uncompressed; 2.1 MB gzipped) | 13 KB (uses the system WebView) |

Today's released phone app (`android-latest`) is 65.5 MB, so 4.6 MB of CPUI would not change its size much.
Memory would drop only in an app that loads no WebView at all.

## Same screen, what behaved differently

CPUI 0.5.0 as released. The keyboard rows changed with the patch described under "Keyboard patch".

| Check | CPUI | WebView |
|---|---|---|
| Hebrew and mixed Hebrew/English text | Reads right to left, same as web | Same |
| Number and unit without direction marks | "GB 476" | "GB 476" (same text, same rule) |
| Right-to-left layout | Not mirrored: dialog title sits left; rows must be ordered by hand | `dir=rtl` |
| Typing Hebrew, digits, English; delete; send (AOSP on-screen keyboard) | Works | Works |
| Long press on mixed text | Selection handles and Cut / Copy / Paste / Select All | Handles and Cut / Copy / Select all |
| Suggestions, AOSP keyboard | None | Yes ("Hell / Help / Hello") |
| Autocorrect on space, AOSP keyboard | None ("helo " stays) | Yes ("Help ", in the last two runs) |
| Suggestions and picking one, Gboard | Works | Works |
| Gboard done key while a word is underlined | Does not send, second press neither | Sends |
| First letter capital | No | Yes |
| Keyboard covering the text box | No | No (the app adds the inset itself) |
| Back key: closes the dialog, then leaves the app | Works, only with `enableOnBackInvokedCallback="true"` in the manifest (needed below target 36) | Works |
| Accessibility tree (`uiautomator dump`) | 6 nodes, no text at all | 513 nodes, all text |
| Font size 130%, rotation | Follows both | Follows both |
| Same swipes | List travels less far | Flings further |

Why the keyboard differs: CPUI's `CpuiInputView` declares `TYPE_TEXT_FLAG_NO_SUGGESTIONS`, and
`CpuiInputConnection` deletes committed text from its buffer, so a keyboard has no surrounding text to correct.
AOSP obeys the flag; Gboard still suggested for the word being typed.

## Keyboard patch (`cpui/java`)

The four Java files are copied from CPUI 0.5.0 (Apache-2.0; `cpui/java-licence/` has its LICENSE and NOTICE).
Three are changed, and each says how at its top. No Rust code of CPUI is changed.

- `CpuiInputView`: no `NO_SUGGESTIONS` flag, auto-correct on (passwords still have no suggestions).
- `CpuiInputConnection`: the word being composed goes into the field as ordinary text and is replaced with
  backspaces as it changes. CPUI drops a composition, and any key, when focus moves or Enter arrives.
- `CpuiActivity`: a tap in the field ends the composition, since it may move the caret.

| CPUI in the emulator | Before | After |
|---|---|---|
| AOSP keyboard: suggestions, picking one, autocorrect on space | No | Yes |
| Gboard done key on an unfinished word | Does not send | Sends |
| Send button on an unfinished word, Gboard | Word lost | Sends |
| Send button on an unfinished word, AOSP | Sent (nothing was composed) | Sends |
| Typing again after send; caret moved to the start mid-word | | Same result as the WebView |
| Typing Hebrew, delete, done (AOSP) | Works | Works |

Still different from the WebView:

- Backspace after an autocorrect deletes the space; it does not bring the typed word back.
- The keyboard sees only the word being composed: no automatic capital, no correction of earlier words,
  and no context for next-word guesses. Fixing this means CPUI telling Java the field's text and caret,
  which is a change to its Rust code, not a small patch.
- The composed word has no underline.
- A composed emoji that is later corrected could lose the wrong number of characters (read from the code,
  not tried): the patch counts code points and CPUI deletes whole characters.

## Right-to-left layout: estimate only, not built

Not a small patch. CPUI 0.5.0 has no layout direction: rows are placed left to right, and about 54 lines in
25 source files use left and right edges or x offsets directly. Mirroring means vendoring the whole crate.
A guess, not measured: 4 to 8 agent hours for rows, alignment and padding; 2 to 3 days with popups,
scrollbars, sliders, icons and gestures, plus upkeep against new CPUI releases. CPUI lists it as planned.
For one simple screen, ordering rows by hand (as `cpui/src/lib.rs` does) is enough, except that the
dialog's built-in title stays on the left.

## What today's phone app has that a CPUI app would lack

From `apps/android` (Capacitor plugins) and CPUI 0.5.0's docs (read, not run):

- Video and audio players, camera and QR scanning, maps, and every other screen of the web interface.
  CPUI lists embedded video as planned. A CPUI app is a second interface to write, not the same one.
- Notifications: CPUI has `cpui-notify` (not tried). The live connection and UnifiedPush delivery are ours to rewrite.
- No CPUI equivalent, each needs its own Java bridge: background service, screen sharing, speech to text and
  text to speech, on-device models (text and images), share target and home-screen widget, updater,
  Tailscale, Wake-on-LAN, Google sign-in, `kesherai://` links, the Wear companion.
- Files: CPUI has `cpui-documents` pickers (not tried).
- Accessibility (TalkBack): nothing is exposed in this trial.
- CPUI calls Android support experimental, verified in the emulator.

## Not tested

- A real phone, arm64 running (built only), Samsung's keyboard, Android below or above 14.
- Gboard in Hebrew (the emulator kept Gboard in English) and Hebrew suggestions on any keyboard
  (the AOSP image has no Hebrew dictionary).
- The back gesture: the injected swipe triggered it in neither app.
- A Hebrew system locale (the Hebrew run set the keyboard only; the system stayed en-US).
- TalkBack itself, voice typing, swipe typing, emoji, paste, caret movement by touch.
- Network, images, long chat text, notifications, battery, heat.
- CPUI's licences tree and RustSec advisories for 0.5.0.

## Screenshots

In `screenshots/`: `start-and-keyboard`, `hebrew-typed-aosp`, `hebrew-selected-aosp`, `suggestion-gboard`,
`done-key-gboard`, and after the patch `patched-suggest-autocorrect-aosp`, `patched-send-and-caret-aosp` (`.webp`).

## Run it again

Push a change under this folder to a `wip/nui2-*` branch. `run-emulator.sh` drives both apps with fixed tap
positions for a 720x1600 screen; results come back as check-run annotations and as artifacts.
