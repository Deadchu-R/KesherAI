# Board ServerLinkConfirm: confirm before switching server (new)

Screen: a card/dialog in the phone app launcher (and web) shown when a `kesherai://connect?server=...` link opens from another app.

## What it does
Instead of silently pointing the app at that server, it asks. The in-app QR scan still pairs directly (not this card).

## Content
- Title: "Connect to another server?" / "להתחבר לשרת אחר?"
- Body: "A link from another app wants KesherAI to connect to:" / "קישור מאפליקציה אחרת מבקש שהאפליקציה תתחבר אל:" then the host in a large isolated LTR block (host and port; the full address under it, wrapping, never escaping the box); a state line for the kind of address (own network, Tailscale, public internet) with icon + words.
- Warning line when the host is a public address or differs from the current server: "If you did not expect this, press Cancel." / "אם לא ציפית לזה, לחץ ביטול."
- Buttons: "Cancel" / "ביטול" (first and default focus, no focus on Connect), "Connect" / "התחבר" (12 px apart, 44 px high).
- Variants: current server shown for comparison ("Now: ..."), invalid link ("This link is not valid" with only "Close"), link without a host.
- States: shown, connecting (named), error (could not reach, with "Go back").

## Layout
- 390: bottom sheet in the thumb zone; 1280: centered dialog max 480 px. Hebrew and English at both widths. Add the in-chat variant if the link arrives as a chat card (same content, compact).
