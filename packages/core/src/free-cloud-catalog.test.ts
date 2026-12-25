import { test } from "node:test";
import assert from "node:assert/strict";
import { FREE_PROVIDERS, FREE_PROVIDER_IDS, freeProvider, validAccountId, freeBaseUrl, paidModelReason, parseModelList, modelListUrl } from "./free-cloud-catalog.js";

test("freeProvider: known id returns its info, unknown id returns undefined", () => {
  const groq = freeProvider("fc-groq");
  assert.ok(groq);
  assert.equal(groq.id, "fc-groq");
  assert.equal(groq.name, "Groq");
  assert.equal(groq.defaultModel, "llama-3.3-70b-versatile");
  assert.equal(freeProvider("fc-nope"), undefined);
  assert.equal(freeProvider(""), undefined);
  assert.equal(freeProvider("fc-groq "), undefined);
});

test("FREE_PROVIDER_IDS: matches FREE_PROVIDERS order and has no duplicates", () => {
  assert.deepEqual(FREE_PROVIDER_IDS, FREE_PROVIDERS.map((p) => p.id));
  assert.equal(new Set(FREE_PROVIDER_IDS).size, FREE_PROVIDER_IDS.length);
  assert.ok(FREE_PROVIDER_IDS.length > 0);
  for (const id of FREE_PROVIDER_IDS) assert.ok(freeProvider(id), id);
});

test("validAccountId: empty, undefined, normal id, spaces and slashes", () => {
  assert.equal(validAccountId(""), false);
  assert.equal(validAccountId(undefined), false);
  assert.equal(validAccountId("0123456789abcdef0123456789abcdef"), true);
  assert.equal(validAccountId("abcd1234"), true);
  assert.equal(validAccountId("short"), false);
  assert.equal(validAccountId("has space here"), false);
  assert.equal(validAccountId("has/slash"), false);
  assert.equal(validAccountId("has-dash"), false);
  assert.equal(validAccountId("a".repeat(65)), false);
});

test("freeBaseUrl: each listed provider id", () => {
  assert.equal(freeBaseUrl("fc-groq"), "https://api.groq.com/openai/v1");
  assert.equal(freeBaseUrl("fc-openrouter"), "https://openrouter.ai/api/v1");
  assert.equal(freeBaseUrl("fc-mistral"), "https://api.mistral.ai/v1");
  assert.equal(freeBaseUrl("fc-zhipu"), "https://open.bigmodel.cn/api/paas/v4");
  assert.equal(freeBaseUrl("fc-zhipu", { region: "cn" }), "https://open.bigmodel.cn/api/paas/v4");
  assert.equal(freeBaseUrl("fc-zhipu", { region: "global" }), "https://api.z.ai/api/paas/v4");
  assert.equal(freeBaseUrl("fc-cloudflare"), undefined);
  assert.equal(freeBaseUrl("fc-cloudflare", { accountId: "0123456789abcdef0123456789abcdef" }), "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1");
  assert.equal(freeBaseUrl("fc-cloudflare", { accountId: "bad id" }), undefined);
  assert.equal(freeBaseUrl("fc-unknown"), undefined);
});

test("paidModelReason: free models return undefined, priced ones return a reason", () => {
  assert.equal(paidModelReason("fc-groq", "llama-3.3-70b-versatile"), undefined);
  assert.equal(paidModelReason("fc-openrouter", "openrouter/free"), undefined);
  assert.equal(paidModelReason("fc-openrouter", "meta-llama/llama-3.3-70b-instruct:free"), undefined);
  assert.equal(paidModelReason("fc-zhipu", "glm-4-flash"), undefined);
  assert.equal(paidModelReason("fc-zhipu", "glm-4.5-flash"), undefined);
  assert.match(paidModelReason("fc-openrouter", "openai/gpt-4o") ?? "", /not a :free/);
  assert.match(paidModelReason("fc-zhipu", "glm-4-plus") ?? "", /Flash/);
  assert.match(paidModelReason("fc-groq", "some-model", { priced: true }) ?? "", /costs money/);
});

test("parseModelList: valid list, empty object, null and wrong shape", () => {
  assert.deepEqual(parseModelList("fc-groq", { data: [{ id: "llama-3.3-70b-versatile" }] }), [{ id: "llama-3.3-70b-versatile", free: true }]);
  assert.deepEqual(parseModelList("fc-groq", {}), []);
  assert.deepEqual(parseModelList("fc-groq", null), []);
  assert.deepEqual(parseModelList("fc-groq", { data: "nope" }), []);
  assert.deepEqual(parseModelList("fc-groq", "nope"), []);
  assert.deepEqual(parseModelList("fc-groq", { data: [{ id: "mistral-embed" }] }), []);
  assert.deepEqual(parseModelList("fc-openrouter", { data: [{ id: "a/b:free", pricing: { prompt: "0", completion: "0" } }, { id: "a/c", pricing: { prompt: "0.000002", completion: "0.000004" } }] }).map((m) => [m.id, m.free]), [["a/b:free", true], ["a/c", false]]);
  assert.deepEqual(parseModelList("fc-cloudflare", { result: [{ id: "uuid-1", name: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" }] }), [{ id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", free: true }]);
});

test("modelListUrl: base url with and without trailing slash, Cloudflare search", () => {
  assert.equal(modelListUrl("fc-groq", "https://api.groq.com/openai/v1"), "https://api.groq.com/openai/v1/models");
  assert.equal(modelListUrl("fc-groq", "https://api.groq.com/openai/v1/"), "https://api.groq.com/openai/v1/models");
  assert.equal(modelListUrl("fc-cloudflare", "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1"), "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/models/search?task=Text%20Generation&per_page=100");
});
