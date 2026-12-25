# Provider keys on the hub

## מה נחשב גמור
1. כבוי כברירת מחדל: בלי הסוד `HUB_KEYS_SECRET` (32 תווים לפחות) כל הנתיבים מחזירים 404.
2. לכל ספק ברשימה כתובת בסיס ונתיב קבועים, ודגל "מתווך": `no` (GhostCLI) או `unverified` (שמירה רק עם אישור מפורש של הבעלים).
3. מפתח מוצפן במנוחה (AES-GCM), לכתיבה בלבד: לא חוזר, לא נרשם ביומן, לא ב-git. התחברויות מנוי (Claude, Codex, Gemini) נדחות.
4. רק הבעלים המחובר שומר ומוחק; רק מחשב או טלפון מצומדים שקיבלו הרשאה משתמשים.
5. לכל מכשיר מגבלה לדקה וליום, וביטול בנפרד.
6. שומר הדליפות מסתיר מפתחות וסיסמאות גם בהאב, לפני שהבקשה יוצאת.
7. כשההאב לא מעביר בקשה, המחשב שולח בדרך הישירה עם המפתח שלו.
8. בדיקות: חשבון אחר ומכשיר לא מצומד לא מקבלים כלום.

## How others do it
Checked on 2026-12-25 through web search limited to the projects' own docs sites; the pages themselves could not be
opened from the build session (network rules), so treat the details as unverified.

- Cloudflare AI Gateway, "bring your own key": provider keys are saved once and kept in Secrets Store (open beta);
  requests then carry no provider key. The pricing page says the core features are free on all plans; we found no price
  statement for key storage or Secrets Store itself.
  https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/
  https://developers.cloudflare.com/ai-gateway/reference/pricing/  https://developers.cloudflare.com/secrets-store/
- LiteLLM proxy: clients get virtual keys with their own budgets and rate limits; provider keys are encrypted in its
  database with a salt key that cannot be rotated in place. It needs a server and a database.
  https://docs.litellm.ai/docs/proxy/virtual_keys  https://docs.litellm.ai/docs/proxy/security_encryption_faq

Neither is used here: no new account, sign-in or card, and no new dependency. The idea taken from both is one client
identity per device (here: the existing device token) with its own limits.

## What the owner should know
- The hub reads the prompts it forwards. Unlike the rest of the hub, this path is not end-to-end encrypted.
- No provider's terms were confirmed to allow this. Read them before saving a key.
- Changing `HUB_KEYS_SECRET` makes saved keys unreadable; save them again.
- Not built yet: a screen on the hub page, and the setting that makes KesherAI's providers use `fetchViaHub`.

## API
Signed-in owner (session cookie, same origin):
- `GET /api/provider-keys`: providers (with `hasKey`) and device grants. No key, not even a part of one.
- `POST /api/provider-keys` `{provider, key, confirm: true}`; `key: null` deletes.
- `POST /api/provider-keys/device` `{deviceId, perMinute, perDay}`; `perDay: null` takes the grant away.

Paired device (Bearer token): `POST /api/provider/<id>/chat/completions` (Anthropic: `/messages`).
An answer that came from the provider carries `x-kh-provider: 1`; without it, the computer goes direct.
