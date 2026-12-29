# PrivacyLevels — מה מותר לספקים לראות

Design board for [docs/PRIVACY_LEVELS_PLAN.md](../../../docs/PRIVACY_LEVELS_PLAN.md) (not built). Static page
`PrivacyLevels.html`, Hebrew RTL: the card under the leak guard in Settings › Privacy.

| Frame (section id) | Device | What it shows |
| --- | --- | --- |
| `wide-strict` | Computer | The default preset: today's behaviour |
| `wide-balanced`, `wide-open` | Computer | The other presets; rows show their level, read-only |
| `wide-custom` | Computer | Custom: a level list per provider, "pick by itself" box, "may train" tag |
| `wide-boxes` | Computer | Level 4 on a training provider: per-kind boxes, the keys box locked |
| `phone` | Phone and remote, 390 px | Strict, custom, level 4, and the confirm dialog when opening more |
| `in-chat` | In chat, up to 560 px | The chat card that opens the same form |

Notes for the build: presets and rows stack in one column on the phone and in the chat panel; touch targets are 44 px;
the safe button is the primary one in the confirm dialog; a locked box says why in words, not colour alone. When the
card is built, `privacy-levels.json` shoots the real screen in Hebrew and English and goes into
`tools/design/waiting.json` if the owner has not approved it yet.
