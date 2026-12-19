import { strict as assert } from "node:assert";
import { test } from "node:test";
import { checkNtfyWebhookTarget, ntfyWebhookUrl, sendNtfyWebhook, type NtfyWebhookPayload, type NtfyWebhookTarget } from "./ntfy_webhook.js";

/** What the stub fetch was called with. */
interface Call {
  url: string;
  init: RequestInit;
}

/** A fetch that records the call and answers with `status`. */
function stubFetch(status: number): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return { ok: status >= 200 && status < 300, status } as Response;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const target: NtfyWebhookTarget = { server: "https://ntfy.example", topic: "kesher-approvals-0123456789abcdef", token: "tk_secret" };

test("publishes the payload as JSON to the server root with the bearer token", async () => {
  const { fetchImpl, calls } = stubFetch(200);
  const payload: NtfyWebhookPayload = {
    title: "Approve?",
    message: "Run the build?",
    priority: 4,
    tags: ["hourglass"],
    click: "https://pc.example/#/chat/7",
    actions: [
      { label: "Approve", url: "https://pc.example/api/approvals/7/yes", method: "POST", clear: true },
      { label: "Deny", url: "https://pc.example/api/approvals/7/no" },
    ],
  };
  await sendNtfyWebhook(target, payload, { fetchImpl });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://ntfy.example/");
  const headers = (calls[0].init.headers ?? {}) as Record<string, string>;
  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers.Authorization, "Bearer tk_secret");
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.topic, target.topic);
  assert.equal(body.title, "Approve?");
  assert.equal(body.message, "Run the build?");
  assert.equal(body.priority, 4);
  assert.deepEqual(body.tags, ["hourglass"]);
  assert.equal(body.click, "https://pc.example/#/chat/7");
  assert.equal(body.actions.length, 2);
  assert.deepEqual(body.actions[0], { action: "http", label: "Approve", url: "https://pc.example/api/approvals/7/yes", method: "POST", clear: true });
  assert.deepEqual(body.actions[1], { action: "http", label: "Deny", url: "https://pc.example/api/approvals/7/no", method: "POST" });
});

test("omits the token header and the optional fields when they are not given", async () => {
  const { fetchImpl, calls } = stubFetch(200);
  await sendNtfyWebhook({ server: "https://ntfy.example/", topic: "t" }, { message: "hi" }, { fetchImpl });
  const headers = (calls[0].init.headers ?? {}) as Record<string, string>;
  assert.equal(headers.Authorization, undefined);
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(Object.keys(body).sort(), ["message", "topic"]);
});

test("rejects a bad target before any request goes out", async () => {
  const { fetchImpl, calls } = stubFetch(200);
  await assert.rejects(() => sendNtfyWebhook({ server: "ntfy.example", topic: "t" }, { message: "hi" }, { fetchImpl }), /http\(s\)/);
  await assert.rejects(() => sendNtfyWebhook({ server: "https://ntfy.example", topic: "  " }, { message: "hi" }, { fetchImpl }), /topic is empty/);
  // A token never goes over plain http to another computer.
  await assert.rejects(() => sendNtfyWebhook({ server: "http://ntfy.example", topic: "t", token: "tk_test" }, { message: "hi" }, { fetchImpl }), /must be https/);
  assert.equal(calls.length, 0);
  assert.doesNotThrow(() => checkNtfyWebhookTarget({ server: "http://ntfy.example", topic: "t" }));
  assert.doesNotThrow(() => checkNtfyWebhookTarget({ server: "http://127.0.0.1:8080", topic: "t", token: "tk_test" }));
  assert.doesNotThrow(() => checkNtfyWebhookTarget({ server: "http://localhost", topic: "t", token: "tk_test" }));
});

test("rejects a payload the watch could not act on", async () => {
  const { fetchImpl, calls } = stubFetch(200);
  await assert.rejects(() => sendNtfyWebhook(target, { message: "" }, { fetchImpl }), /no message/);
  await assert.rejects(() => sendNtfyWebhook(target, { message: "hi", priority: 9 }, { fetchImpl }), /1 to 5/);
  await assert.rejects(() => sendNtfyWebhook(target, { message: "hi", actions: [{ label: "", url: "" }] }, { fetchImpl }), /label and an address/);
  assert.equal(calls.length, 0);
});

test("throws with the status when ntfy refuses the message", async () => {
  const { fetchImpl } = stubFetch(403);
  await assert.rejects(() => sendNtfyWebhook(target, { message: "hi" }, { fetchImpl }), /403/);
});

test("the URL helper drops a trailing slash from the server", () => {
  assert.equal(ntfyWebhookUrl({ server: "https://ntfy.sh/", topic: "t" }), "https://ntfy.sh/");
  assert.equal(ntfyWebhookUrl({ server: "https://ntfy.sh", topic: "t" }), "https://ntfy.sh/");
  assert.doesNotThrow(() => checkNtfyWebhookTarget(target));
});
