# Board AgentOverlayMinimize: agents overlay shrinks to a dot (update, gets the newest marker)

Screen: the green running-agents bar. Phone: the bar at the bottom of the screen. PC: the small always-on-top window. Keep the old board (full bar/card/thin row) next to the new one.

## What it does
A "-" button shrinks the overlay to a small corner dot. Optional "shrink by itself after a quiet time" (setting `autoMinSec`). When a run waits for approval it opens again by itself.

## Content (draw each as its own visible frame)
1. Card mode: "3 agents running on the PC" / "3 סוכנים רצים במחשב", running list, the "-" button.
2. Thin row mode: one line with the count and the newest status.
3. Dot mode: a 44 px touch target containing a 16 px green dot and the count as a number; on the phone it sits at the bottom corner, layered UNDER any open window or sheet (show a sheet open over it); on the PC it is a small window in the screen corner.
4. Waiting-for-approval mode: the dot grows into the card with a "Waiting for your approval" line and Approve / Deny, a countdown if any.
5. Settings line: "Shrink by itself after [30 s / 1 min / 5 min / never]" / "הקטן אוטומטית אחרי ...".
6. The dot must show state by shape/number, not colour alone (a small exclamation mark when something waits).
- RTL: the dot sits at the physical bottom corner on the start side logically; show both languages so the position is clear.

## Layout
- 390: bottom bar and the dot above the typing bar and the keyboard inset; never covering the send button (move up when the keyboard is open).
- 1280: the PC window frame (title-less, 260 x 80 card, 40 px dot).
- Hebrew and English at both widths, plus the in-chat card (agents count + "Open agents").
