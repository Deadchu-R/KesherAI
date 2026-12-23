import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = join(import.meta.dirname, "../../..");
interface Req { url: string; init: { method?: string; headers: Record<string, string>; body?: unknown } }
interface StorePublish {
  edgeRequests(c: object): { upload(z: Uint8Array): Req; publish(n: string): Req; uploadStatus(o: string): Req };
  publishEdge(c: object, z: Uint8Array, o: object): Promise<void>;
}
const store = (await import(pathToFileURL(join(root, "scripts/store-publish.mjs")).href)) as StorePublish;
const zip = new Uint8Array([80, 75, 3, 4]);
const edge = { productId: "prod-1", clientId: "client-1", apiKey: "key-1" };

/** A fake store: answers in order, remembers what was asked. */
function fake(answers: Array<{ status?: number; body?: object; location?: string }>) {
  const seen: Array<{ url: string; method: string }> = [];
  const fetchImpl = async (url: string, init: { method?: string }) => {
    seen.push({ url, method: init.method ?? "GET" });
    const a = answers.shift() ?? { status: 500 };
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status ?? 200, headers: a.location ? { location: a.location } : {} });
  };
  return { seen, opts: { fetchImpl, sleep: async () => undefined } };
}

test("Edge requests: the draft package and the submission, with the key and client id in headers only", () => {
  const r = store.edgeRequests(edge);
  const up = r.upload(zip);
  assert.equal(up.url, "https://api.addons.microsoftedge.microsoft.com/v1/products/prod-1/submissions/draft/package");
  assert.deepEqual(up.init.headers, { Authorization: "ApiKey key-1", "X-ClientID": "client-1", "Content-Type": "application/zip" });
  assert.equal(up.init.body, zip);
  const pub = r.publish("n");
  assert.equal(pub.url, "https://api.addons.microsoftedge.microsoft.com/v1/products/prod-1/submissions");
  assert.equal(pub.init.body, '{"notes":"n"}');
  assert.doesNotMatch(up.url + pub.url + r.uploadStatus("op").url, /key-1|client-1/);
});

test("Edge publishing: upload, wait, publish, wait; a refusal stops it", async () => {
  const ok = fake([{ status: 202, location: "op-1" }, { body: { status: "InProgress" } }, { body: { status: "Succeeded" } }, { status: 202, location: "https://x/operations/op-2" }, { body: { status: "Succeeded" } }]);
  await store.publishEdge(edge, zip, ok.opts);
  assert.deepEqual(ok.seen.map((s) => `${s.method} ${s.url.split("/submissions")[1]}`), ["POST /draft/package", "GET /draft/package/operations/op-1", "GET /draft/package/operations/op-1", "POST ", "GET /operations/op-2"]);
  const bad = fake([{ status: 202, location: "op-1" }, { body: { status: "Failed", message: "manifest" } }]);
  await assert.rejects(store.publishEdge(edge, zip, bad.opts), /Edge refused it: manifest/);
  assert.equal(bad.seen.length, 2, "nothing is published after a failed upload");
});

test("the workflow skips the store without its secrets", () => {
  const yml = readFileSync(join(root, ".github/workflows/extension-store.yml"), "utf8");
  for (const [job, secret] of [["edge", "EDGE_API_KEY"]] as const) {
    const block = yml.slice(yml.indexOf(`\n  ${job}:\n`)).split(/\n  \w+:\n/)[1]!;
    assert.ok(block.includes(`secrets.${secret} != ''`), `${job}: HAS_KEY looks at ${secret}`);
    for (const step of block.split("\n      - ").slice(1)) {
      if (/uses: (pnpm|actions\/setup-node)|store-publish|pack-extension/.test(step)) assert.ok(step.includes("env.HAS_KEY == 'true'"), `${job}: a step runs without the secrets: ${step.slice(0, 40)}`);
    }
  }
});
