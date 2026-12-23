// Sends the packed browser extension to Edge Add-ons. Used by the
// extension-store workflow, which runs it only when the store's secrets are set. No dependency: fetch.
//   node scripts/store-publish.mjs edge extension.zip       (env EDGE_PRODUCT_ID, EDGE_CLIENT_ID, EDGE_API_KEY)
// The store's FIRST submission is made by hand in its dashboard (docs/store/README.md); this sends new versions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const EDGE_API = "https://api.addons.microsoftedge.microsoft.com";

/**
 * The Edge Add-ons requests (Publish API v1.1: an API key and a client id in headers).
 *
 * @param {{ productId: string, clientId: string, apiKey: string }} c
 */
export function edgeRequests(c) {
  const base = `${EDGE_API}/v1/products/${encodeURIComponent(c.productId)}/submissions`;
  const headers = { Authorization: `ApiKey ${c.apiKey}`, "X-ClientID": c.clientId };
  return {
    upload: (zip) => ({ url: `${base}/draft/package`, init: { method: "POST", headers: { ...headers, "Content-Type": "application/zip" }, body: zip } }),
    uploadStatus: (op) => ({ url: `${base}/draft/package/operations/${encodeURIComponent(op)}`, init: { headers } }),
    publish: (notes) => ({ url: base, init: { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ notes }) } }),
    publishStatus: (op) => ({ url: `${base}/operations/${encodeURIComponent(op)}`, init: { headers } }),
  };
}

/** One call; a refusal stops the run with the store's words (the request's headers are never printed). */
async function call(fetchImpl, req, what) {
  const res = await fetchImpl(req.url, req.init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${what}: the store answered ${res.status} ${text.slice(0, 600)}`);
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }
  return { json, location: res.headers.get("location") ?? "" };
}

/** Edge answers 202 with the operation's id in Location (an id, or an address ending in it). */
function operationId(location, what) {
  const id = location.split("/").filter(Boolean).pop();
  if (!id) throw new Error(`${what}: no operation id in the store's answer`);
  return id;
}

/** Asks until `done` says so (every 5 s, three minutes at most). */
async function poll(fetchImpl, request, done, what, sleep) {
  for (let i = 0; i < 36; i++) {
    const { json } = await call(fetchImpl, request(), what);
    if (done(json)) return json;
    await sleep(5000);
  }
  throw new Error(`${what}: still not finished after three minutes`);
}

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Upload, wait, publish, wait. */
export async function publishEdge(creds, zip, { fetchImpl = fetch, sleep = wait, notes = "Automatic update" } = {}) {
  const req = edgeRequests(creds);
  const finished = (j) => {
    if (j.status === "Failed") throw new Error(`Edge refused it: ${j.message ?? ""} ${j.errorCode ?? ""} ${JSON.stringify(j.errors ?? [])}`.slice(0, 600));
    return j.status === "Succeeded";
  };
  const up = operationId((await call(fetchImpl, req.upload(zip), "Edge upload")).location, "Edge upload");
  await poll(fetchImpl, () => req.uploadStatus(up), finished, "Edge upload", sleep);
  const pub = operationId((await call(fetchImpl, req.publish(notes), "Edge publish")).location, "Edge publish");
  await poll(fetchImpl, () => req.publishStatus(pub), finished, "Edge publish", sleep);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [store, file] = process.argv.slice(2);
  const need = (name) => {
    const v = process.env[name];
    if (!v) throw new Error(`${name} is not set`);
    return v;
  };
  if (store === "edge") await publishEdge({ productId: need("EDGE_PRODUCT_ID"), clientId: need("EDGE_CLIENT_ID"), apiKey: need("EDGE_API_KEY") }, readFileSync(file));
  else throw new Error("Usage: store-publish.mjs edge <zip>");
  console.log(`::notice::Sent to Edge Add-ons; it goes live after the store's review.`);
}
