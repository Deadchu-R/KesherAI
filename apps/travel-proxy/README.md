# travel-proxy

Small proxy in front of Travelpayouts. One partner token for all app users; the token never leaves the server.

## Deploy (Fly.io)
```
cd apps/travel-proxy
fly launch --no-deploy --copy-config
fly secrets set TP_TOKEN=... TP_MARKER=... TP_TRS=... PROXY_CLIENT_KEYS=key1,key2
fly deploy
```
Then open `https://kesher-travel-proxy.fly.dev/health` (expect `{"ok":true,...}`).
Secrets live only in `fly secrets` (never in git). Railway: same Dockerfile, set the same variables in the dashboard.

## Abuse protection
- Every call except `/health` needs the `x-api-key` header, matching `PROXY_CLIENT_KEYS` (else 401).
- Per-key limit `RATE_LIMIT_PER_MIN` (default 60), then 429.
- Only three read-only upstream paths are allowed; the caller's own token/marker/trs params are dropped.

## Alerts
- Uptime: Fly checks `/health` every 30s; add an external monitor (UptimeRobot/Better Stack) on the public URL.
- 429s: alert on a log drain / Fly metrics rule matching `status=429` rate; also watch upstream 429s from Travelpayouts.

## Secret scan
Run `gitleaks detect --redact` in CI or locally; the repo holds only the variable names above, no values.
