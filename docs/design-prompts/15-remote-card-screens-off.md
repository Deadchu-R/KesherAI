# Board RemoteCardScreensOff: the in-chat remote-control card when the PC's screens are off (update, gets the newest marker)

Screen: the `remote-control` card inside a chat message (`RemoteSurface.tsx`, `RemoteCard`), which opens the remote viewer (`RemotePage`) in the side panel. Code: commit 01f0f2b. Keep the existing remote card board and the RemoteWakeNote board (prompt 09) next to the new frames: old board beside the new one.

## What it does
While a remote session is on and the session's last picture was black, the card turns into a compact note: "The computer's screens are off" / "מסכי המחשב כבויים". Its open button is renamed "Open viewer" / "פתיחת הצפייה" (it is "Open" / "פתיחה" otherwise). "Wake the screen" / "העיר את המסך" appears only in the browser tab that started the session (it holds the session token); every other tab or device shows the note and "Open viewer" only, no wake button. Tapping wake: "Waking..." then "Screen is on" / "המסך פעיל" for a moment, or "Try again" if it failed. The card reads the state only while a session is on; an old card in a long chat stays still.

## Content (each a separate visible frame)
1. Normal card: icon, "Control the computer" / "שליטה במחשב מהטלפון", line with state and monitor count, "Open ›".
2. Screens off, starting tab: title, note "The computer's screens are off", "Wake the screen" (primary, 44 px) and "Open viewer" (secondary).
3. Screens off, any other tab or device: same note, only "Open viewer"; no empty gap where the wake button would be.
4. Waking (button busy, spinner plus the word), 5. Screen is on (one line, then back to normal), 6. Wake failed: error line plus "Try again".
7. No monitor found (`screens: none`): the note says so, "Open viewer" only.

## Layout
- In the chat at 390 px (phone, also the phone in remote connected to the PC) and at 1280 px (computer chat column); Hebrew RTL and English LTR at both.
- Long Hebrew note and both buttons wrap inside the card; the two buttons stack under 360 px of card width, never overflow.
- Status never by colour alone (icon plus the words). Screen readers hear the state change once.

## Rules (short)
The app's own tokens (`--panel`, `--panel-2`, `--raised`, accent ring), line icons, no emoji in titles, no orange glow, no marker on the design; the big "השינוי הכי חדש" note beside the board (never on it). 44 x 44 px targets, 8 px apart. Every frame visible on the canvas, no hover-only or "tap to open" frames.
