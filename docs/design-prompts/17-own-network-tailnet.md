# Board OwnNetwork: "My Tailscale network" setting, chat card and panel (new board, gets the newest marker)

Screen: Settings › Privacy, the new section "My Tailscale network" / "רשת ה-Tailscale שלי" (`apps/web/src/settings/OwnNetwork.tsx`, id `#own-network`) on the computer and on the phone (the same page over remote), plus its in-chat card and side panel (tool `own_network_status` → the `own-network` surface). Code: commit 018079d. New board, no old board to keep beside it.

## What it does
The user names their own Tailscale network (tailnet). Only `*.ts.net` machines inside it count as their own network (a model there is a "server", not the cloud, for Auto's "local only" and the privacy rules); any other ts.net address, such as someone's public Funnel, counts as the cloud. It saves straight away (no model turn).
- Title: "My Tailscale network" / "רשת ה-Tailscale שלי", with a line lock icon (no emoji).
- Explanation: "Only machines in this network (*.ts.net) count as yours; any other ts.net address counts as the cloud." / "רק מחשבים ברשת הזו (‎*.ts.net‎) נחשבים שלך; כל כתובת ts.net אחרת נחשבת ענן."
- Field label: "Network name (e.g. tail1234 or tail1234.ts.net)" / "שם הרשת (למשל tail1234 או tail1234.ts.net)"; the field is LTR, placeholder `tail1234.ts.net`.
- Live check under the field: invalid → "That is not a Tailscale network name. Letters, digits and hyphens, like tail1234." / "זה לא שם של רשת Tailscale. אותיות, ספרות ומקפים, כמו tail1234." (error, with an icon, not colour alone); a full name, machine name or URL → muted "Will be saved as `tail1234`" / "יישמר כ `tail1234`".
- One button: "Save" / "שמור"; "Clear" / "נקה" when the field is emptied while a name is saved; disabled while saving, when invalid or unchanged.
- Saved line (card and panel): "My network: `tail1234`" / "הרשת שלי: `tail1234`", or "Not set: no ts.net address counts as yours." / "לא הוגדרה: אף כתובת ts.net לא נחשבת שלך."

## Content (each a separate visible frame)
1. Settings › Privacy section, nothing set (empty field, Save disabled).
2. Typing a full address (`my-pc.tail1234.ts.net`) → "Will be saved as tail1234", Save enabled.
3. Invalid name → the error line, field marked invalid, Save disabled.
4. Saved (`tail1234`), with the "Saved." toast; and the Clear state (field emptied, button reads Clear).
5. Saving (button busy/disabled).
6. In the chat: the card at 390 px, saved and not-set versions, plus loading and error (with Retry).
7. In the chat: the side panel (explanation, saved line, form) at 390 px and 1280 px, and its full-screen view.

## Layout
- 390 px (phone and the phone in remote) and 1280 px; Hebrew RTL and English LTR at both.
- Field and button 44 px tall, field text 16 px, field never wider than its card. The long Hebrew label and explanation wrap inside the card.
- Network names, `*.ts.net` and addresses isolated LTR (`<bdi dir="ltr">`, mono).

## Rules (short)
The app's own tokens (`--panel`, `--panel-2`, `--raised`, accent ring), line icons, no emoji in titles, no orange glow, no marker on the design; the big "השינוי הכי חדש" note beside the board (never on it), earlier boards gray "עודכן". Status never by colour alone. Every frame visible on the canvas. No text leaves its box at 390 px or 1280 px.
