# Board CompanionStatus: "Start when I sign in" off Windows, tray card only on Windows (update, gets the newest marker)

Screen: the Companion page (`#/companion`, `CompanionPage.tsx`) on the computer and on the phone (also in remote), plus its in-chat card (`CompanionChatCard`). Code: commits ed7325a and 33b9c1e. Keep the existing CompanionStatus board (scenario `tools/design/scenarios/companion.json`) next to the new frames: old board beside the new one.

## What it does
The Companion now says which system it runs on. The sign-in start switch is named by the Companion's computer, not by the device viewing the page (the page may be open on the phone):
- Windows (or an older Companion that does not say): "Start with Windows" / "התחל עם Windows", and the card "The PC's tray icon menu (by the clock)" / "תפריט סמל המגש במחשב (ליד השעון)" with its three lines.
- macOS or Linux: "Start when I sign in" / "התחל כשאני נכנס למחשב", and the tray menu card is gone (no empty gap, the chat section moves up).

## Content (each a separate visible frame)
1. Windows Companion: status, buttons, "Start with Windows" switch (on), tray menu card.
2. macOS Companion: same page, "Start when I sign in" switch (off), no tray card.
3. Linux Companion: "Start when I sign in" switch (on), no tray card.
4. Switch busy (disabled while the command runs) and Companion gone (switch disabled, phone link hidden).
5. In the chat: the Companion card at 390 px showing the macOS/Linux label.

## Layout
- 390 px (phone and the phone in remote) and 1280 px; Hebrew RTL and English LTR at both.
- The switch row is 44 px tall; the longer Hebrew label "התחל כשאני נכנס למחשב" wraps inside its row next to the checkbox, never leaves the box.
- System names and paths isolated LTR (`<bdi dir="ltr">`).

## Rules (short)
The app's own tokens (`--panel`, `--panel-2`, `--raised`, accent ring), line icons, no emoji in titles, no orange glow, no marker on the design; the big "השינוי הכי חדש" note beside the board (never on it). Status never by colour alone. Every frame visible on the canvas.
