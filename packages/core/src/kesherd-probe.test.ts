import assert from "node:assert/strict";
import { test } from "node:test";
import { isLoopbackUrl, kesherdLine, kesherdTarget, probeKesherd } from "./kesherd-probe.js";
import { KesherConfigSchema } from "./config.js";
import { SETTABLE } from "./chat-tools-settings.js";

const TOKEN = "test-token-0123456789";
const target = { url: "http://127.0.0.1:7429", token: TOKEN };

/** A fake fetch that records the calls and answers with `answer`. */
function fakeFetch(answer: () => Response | Promise<Response>) {
  const calls: Array<{ url: string; auth?: string }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), auth: (init?.headers as Record<string, string> | undefined)?.authorization });
    return answer();
  }) as typeof fetch;
  return { f, calls };
}

test("off by default: the setting exists, is off, and the chat may change it", () => {
  assert.equal(KesherConfigSchema.parse({}).kesherd.enabled, false);
  assert.ok(SETTABLE["kesherd.enabled"]);
});

test("off: no request at all", async () => {
  const { f, calls } = fakeFetch(() => new Response("{}"));
  const s = await probeKesherd({ enabled: false, target, fetch: f });
  assert.equal(s.state, "off");
  assert.equal(calls.length, 0);
});

test("running: reads /v1/version with the bearer token and shows v0.1", async () => {
  const { f, calls } = fakeFetch(() => Response.json({ name: "kesherd", version: "0.1.0", rpc: "v1", os: "windows", arch: "x86_64" }));
  const s = await probeKesherd({ enabled: true, target, fetch: f });
  assert.deepEqual(s, { enabled: true, state: "running", version: "0.1.0", rpc: "v1", line: "kesherd: v0.1" });
  assert.deepEqual(calls, [{ url: "http://127.0.0.1:7429/v1/version", auth: `Bearer ${TOKEN}` }]);
});

test("not running, token refused, odd answers", async () => {
  const down = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
  assert.equal((await probeKesherd({ enabled: true, target, fetch: down.f })).line, "kesherd: not running");
  const refused = fakeFetch(() => new Response("{}", { status: 401 }));
  assert.equal((await probeKesherd({ enabled: true, target, fetch: refused.f })).state, "token-refused");
  const odd = fakeFetch(() => Response.json({ hello: 1 }));
  assert.equal((await probeKesherd({ enabled: true, target, fetch: odd.f })).state, "error");
});

test("never sends the token off this computer, and needs a token", async () => {
  const { f, calls } = fakeFetch(() => new Response("{}"));
  assert.equal((await probeKesherd({ enabled: true, target: { url: "http://192.168.1.4:7429", token: TOKEN }, fetch: f })).state, "bad-url");
  assert.equal((await probeKesherd({ enabled: true, target: { url: "http://127.0.0.1:7429" }, fetch: f })).state, "no-token");
  assert.equal(calls.length, 0);
  assert.equal(isLoopbackUrl("http://localhost:7429"), true);
  assert.equal(isLoopbackUrl("http://[::1]:7429"), true);
  assert.equal(isLoopbackUrl("https://127.0.0.1:7429"), false);
  assert.equal(isLoopbackUrl("http://127.0.0.1.evil.example"), false);
  assert.equal(isLoopbackUrl("http://user:pw@127.0.0.1"), false);
});

test("target: setting, else KESHERD_URL, else the default; token only from the environment", () => {
  assert.deepEqual(kesherdTarget({}, {}), { url: "http://127.0.0.1:7429" });
  assert.deepEqual(kesherdTarget({}, { KESHERD_URL: "http://127.0.0.1:9000/", KESHERD_TOKEN: ` ${TOKEN} ` }), { url: "http://127.0.0.1:9000", token: TOKEN });
  assert.equal(kesherdTarget({ url: "http://localhost:7500" }, { KESHERD_URL: "http://127.0.0.1:9000" }).url, "http://localhost:7500");
  assert.equal(kesherdLine("running", "1.12.3"), "kesherd: v1.12");
});
