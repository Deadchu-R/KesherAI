# Board LogsIgnoredSurging: "Ignored, but surging" pill (update, gets the newest marker)

Screen: Logs page (patterns list and recent errors). Keep the existing Logs board next to the new one.

## What it does
A log pattern the user chose to ignore comes back, flagged, when its last 3 trend slices run at 3x the earlier rate (and 6+ lines).

## Content
- The pattern row (text of the line, isolated LTR, truncated with the full text on expand), count, a tiny trend sparkline with the last three slices emphasised.
- The pill: icon (arrow up) + words "Ignored, but surging" / "הוזנח, אבל מזנק", amber-toned but readable by text and icon; next to it "x3.4 vs before" / "פי 3.4 מקודם" in tabular numbers.
- Actions: "Keep ignoring" / "המשך להתעלם" (resets the baseline), "Show lines" / "הצג שורות", "Stop ignoring" / "הפסק להתעלם".
- Also in the recent-errors list and in the in-chat logs card (compact: pill + count).
- Draw only the pill and its row; the phone note for a new error pattern is future work and is not drawn.
- States: no surging patterns (empty with a short line), one surging, many (list order by rate), loading.

## Layout
- 390: row is two lines (text, then pill + number), actions in an overflow menu with a visible "More" button (44 px).
- 1280: single row with the sparkline at the end.
- Hebrew and English at both widths plus the in-chat card.
