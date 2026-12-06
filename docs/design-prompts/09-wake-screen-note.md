# Board RemoteWakeNote: black picture note and "Wake the screen" (update, gets the newest marker)

Screen: the remote desktop viewer on the phone (`RemoteViewer`) and the chat card `remote-control`. Keep the existing remote board next to the new frames.

## What it does
When the PC's monitors are off, KesherAI keeps the machine awake while the phone watches. If the picture is black it says why and offers one tap to wake the screen (a mouse nudge in place, no click). With no display at all the session stays alive and retries.

## Content (draw as separate visible frames)
1. Black-picture note over the viewer: icon + "The computer's screens are off" / "מסכי המחשב כבויים", sub line "Keeping it awake while you watch." / "המחשב נשאר ער בזמן הצפייה.", primary button "Wake the screen" / "העיר את המסך" (44 px), secondary "Stop".
2. After tapping: "Waking..." then the picture back, a one-line confirmation "Screen is on" / "המסך פעיל".
3. No display at all: "No screen found. Trying again..." / "לא נמצא מסך. מנסה שוב..." with a retry countdown and "Retry now".
4. Wake failed: error line and "Try again".
5. The note is never colour alone, sits centered over a dark viewer area (not pure black UI), and does not cover the Stop button or the "someone is in control" bar.
- Chat card variant: compact: status, "Wake the screen", "Open viewer".

## Layout
- 390 portrait and landscape, 1280 viewer window; Hebrew and English at both; text wraps inside its box.
