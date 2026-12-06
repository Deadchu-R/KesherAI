# Board WearTileComplication: Wear OS tile and complication (new)

Screen: the Wear OS watch app (round and square watches, about 192 px wide of screen), with Tile, Complication and the approval screen. This board is not 390/1280: draw watch frames, and ALSO a 390 px phone frame showing the paired "Watch" section in the phone app and a 1280 frame of that same settings card. Hebrew (RTL) and English for every frame.

## What it does
The watch shows the number of pending approvals. A normal approval can be approved or denied on the watch with a one-time code. A HIGH-RISK approval can NOT be approved on the watch: only Deny and "Open on phone" (opens `kesherai://open`).

## Content
- Complication (small round, a long-text one): the pending count as a large number and a label "Waiting" / "ממתינים"; zero state shows a check icon and "All clear" / "הכול פנוי".
- Tile: big count, the top item's title (2 lines max, ellipsis), buttons "Open" / "פתח" and "Deny"; an empty tile; a "not connected" tile ("Phone is far" / "הטלפון רחוק").
- Approval screen, normal action: what will happen (short), Approve and Deny (12 px apart, big touch targets), a countdown ring.
- Approval screen, high-risk: a clear icon + "High risk: approve on the phone" / "סיכון גבוה: אשר בטלפון", buttons "Deny" and "Open on phone" only; no Approve.
- Screen-lock rule: "Unlock the watch to answer" / "פתח את השעון כדי לענות".
- Phone settings card "Watch" / "שעון": paired state, the pending count preview, the high-risk rule explained in one sentence.
- Never colour alone; text legible on a round screen (nothing near the clipped corners).
