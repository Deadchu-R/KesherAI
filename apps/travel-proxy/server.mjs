// Travelpayouts proxy: keeps the partner token (TP_TOKEN), marker (TP_MARKER) and TRS (TP_TRS) on the server,
// so app users never hold them. Zero dependencies. Secrets come only from environment variables.
/* global URL, URLSearchParams, fetch, AbortSignal, console */
import http from "node:http";
import process from "node:process";

const { TP_TOKEN, TP_MARKER, TP_TRS } = process.env;
const PORT = Number(process.env.PORT || 8080);
const CLIENT_KEYS = new Set((process.env.PROXY_CLIENT_KEYS || "").split(",").map((s) => s.trim()).filter(Boolean));
const LIMIT = Number(process.env.RATE_LIMIT_PER_MIN || 60);
const UPSTREAM = "https://api.travelpayouts.com";
// Only these upstream paths may be called (no open proxy).
const ALLOWED = [/^\/aviasales\/v3\/prices_for_dates$/, /^\/v1\/prices\/cheap$/, /^\/v2\/prices\/latest$/];
const hits = new Map();

/** Fixed-window per-key rate limit; returns false when the caller is over the limit. */
function allow(key) {
  const minute = Math.floor(Date.now() / 60000);
  const h = hits.get(key);
  if (!h || h.minute !== minute) { hits.set(key, { minute, n: 1 }); return true; }
  h.n += 1;
  return h.n <= LIMIT;
}

function send(res, code, body) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://x");
  if (url.pathname === "/health") return send(res, 200, { ok: true, configured: Boolean(TP_TOKEN && TP_MARKER) });
  if (req.method !== "GET") return send(res, 405, { error: "method" });
  const key = String(req.headers["x-api-key"] || "");
  if (!CLIENT_KEYS.size || !CLIENT_KEYS.has(key)) return send(res, 401, { error: "unauthorized" });
  if (!allow(key)) { res.setHeader("retry-after", "60"); return send(res, 429, { error: "rate limited" }); }
  if (!ALLOWED.some((r) => r.test(url.pathname))) return send(res, 404, { error: "not found" });
  const q = new URLSearchParams(url.search);
  q.delete("token"); q.delete("marker"); q.delete("trs");
  q.set("marker", TP_MARKER || "");
  if (TP_TRS) q.set("trs", TP_TRS);
  try {
    const r = await fetch(`${UPSTREAM}${url.pathname}?${q}`, { headers: { "x-access-token": TP_TOKEN || "" }, signal: AbortSignal.timeout(15000) });
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") || "application/json" });
    res.end(await r.text());
  } catch {
    send(res, 502, { error: "upstream" });
  }
});
server.listen(PORT, () => console.log(`travel-proxy on :${PORT}`));
