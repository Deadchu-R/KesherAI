import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync } from "fflate";
import { packExtension } from "./routes/browser.js";

const root = join(import.meta.dirname, "../../..");
interface Req { url: string; init: { method?: string; headers: Record<string, string>; body?: unknown } }
interface StorePublish {
  FIREFOX_ID: string;
  amoJwt(issuer: string, secret: string, now: number, jti: string): string;
  edgeRequests(c: object): { upload(z: Uint8Array): Req; publish(n: string): Req; uploadStatus(o: string): Req };
  amoRequests(c: object): { upload(z: Uint8Array): Req; createVersion(u: string): Req };
  publishEdge(c: object, z: Uint8Array, o: object): Promise<void>;
  publishFirefox(c: object, z: Uint8Array, o: object): Promise<void>;
}
const store = (await import(pathToFileURL(join(root, "scripts/store-publish.mjs")).href)) as StorePublish;
const zip = new Uint8Array([80, 75, 3, 4]);
const edge = { productId: "prod-1", clientId: "client-1", apiKey: "key-1" };
const amo = { issuer: "user:1:2", secret: "s3cret" };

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

test("the AMO token is HS256, short-lived and one-use", () => {
  const [head, body, sig] = store.amoJwt("iss", "sec", 1000, "id-1").split(".") as [string, string, string];
  assert.deepEqual(JSON.parse(Buffer.from(head, "base64url").toString()), { alg: "HS256", typ: "JWT" });
  assert.deepEqual(JSON.parse(Buffer.from(body, "base64url").toString()), { iss: "iss", jti: "id-1", iat: 1000, exp: 1060 });
  assert.equal(sig, createHmac("sha256", "sec").update(`${head}.${body}`).digest("base64url"));
});

test("AMO requests: a listed upload, then a new version of this add-on", async () => {
  const r = store.amoRequests(amo);
  const up = r.upload(zip);
  assert.equal(up.url, "https://addons.mozilla.org/api/v5/addons/upload/");
  assert.match(up.init.headers.Authorization!, /^JWT [\w-]+\.[\w-]+\.[\w-]+$/);
  const form = up.init.body as FormData;
  assert.equal(form.get("channel"), "listed");
  assert.equal((form.get("upload") as Blob).size, zip.length);
  const v = r.createVersion("u-1");
  assert.equal(v.url, `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(store.FIREFOX_ID)}/versions/`);
  assert.equal(v.init.body, '{"upload":"u-1"}');

  const ok = fake([{ status: 201, body: { uuid: "u-1" } }, { body: { processed: false } }, { body: { processed: true, valid: true } }, { status: 201 }]);
  await store.publishFirefox(amo, zip, ok.opts);
  assert.equal(ok.seen.length, 4);
  const bad = fake([{ status: 201, body: { uuid: "u-1" } }, { body: { processed: true, valid: false } }]);
  await assert.rejects(store.publishFirefox(amo, zip, bad.opts), /validation failed/);
  await assert.rejects(store.publishFirefox(amo, zip, fake([{ status: 401 }]).opts), /401/);
});

test("the add-on id is the one in the packed Firefox manifest", async () => {
  const files = unzipSync(await packExtension(join(root, "apps/browser-extension"), "firefox"));
  const manifest = JSON.parse(Buffer.from(files["manifest.json"]!).toString("utf8"));
  assert.equal(manifest.browser_specific_settings.gecko.id, store.FIREFOX_ID);
});

test("the workflow skips each store without its secrets", () => {
  const yml = readFileSync(join(root, ".github/workflows/extension-store.yml"), "utf8");
  for (const [job, secret] of [["edge", "EDGE_API_KEY"], ["firefox", "AMO_JWT_SECRET"]] as const) {
    const block = yml.slice(yml.indexOf(`\n  ${job}:\n`)).split(/\n {2}\w+:\n/)[1]!;
    assert.ok(block.includes(`secrets.${secret} != ''`), `${job}: HAS_KEY looks at ${secret}`);
    for (const step of block.split("\n      - ").slice(1)) {
      if (/uses: (pnpm|actions\/setup-node)|store-publish|pack-extension/.test(step)) assert.ok(step.includes("env.HAS_KEY == 'true'"), `${job}: a step runs without the secrets: ${step.slice(0, 40)}`);
    }
  }
});

test("docs/store/listing.md gives a reason for every permission in the manifest", () => {
  const manifest = JSON.parse(readFileSync(join(root, "apps/browser-extension/manifest.json"), "utf8")) as Record<string, string[] | undefined>;
  const listing = readFileSync(join(root, "docs/store/listing.md"), "utf8");
  const all = ["permissions", "optional_permissions", "host_permissions", "optional_host_permissions"].flatMap((k) => manifest[k] ?? []);
  assert.ok(all.length >= 9);
  for (const p of all) assert.ok(listing.includes(`\n- \`${p}\`: `), `a line for ${p}`);
  const summaries = [...listing.matchAll(/^- \*\*(?:English|עברית):\*\* (.+)$/gm)].map((m) => m[1]!);
  assert.equal(summaries.length, 2);
  for (const s of summaries) assert.ok(s.length <= 132, `${s.length} characters: ${s}`);
});
