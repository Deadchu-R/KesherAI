/**
 * CX4.1 (docs/RUST_TASKS.md): a recording of the Drive and OneDrive sync, so that no file is lost or doubled, as the
 * TypeScript does it today. A real library in a temporary folder, a cloud in memory, and fake Google and Microsoft
 * servers on 127.0.0.1; made-up data only.
 *
 * Writes `sync.jsonl`; `packages/core/src/sync.scenarios.test.ts` holds it to the TypeScript. One line per part:
 * `passes` (what a sync pass moves each way, failures and retries), `changes` (the push a little after a change or a
 * delete), `google` and `onedrive` (the requests and the files the cloud ends with). The delete guard of Drive is in
 * `drive-guard.ts`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/sync.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - HTTP to the cloud: token refresh, list (paged), download, create, update, trash or recycle bin, folder creation.
 * - The library: its items with `updatedAt`, read one, apply a remote one, the change events (also deletes).
 * - The app config: the saved refresh token, `lastSync`, `lastError`, and saving it.
 * - The clock and a 2 s debounce timer per item; random bytes (the multipart boundary).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { DriveSync, type CloudStore, type SyncStatus } from "../../../packages/core/src/drive-sync.js";
import { GoogleDrive, type RemoteItem } from "../../../packages/core/src/google.js";
import { Library } from "../../../packages/core/src/library.js";
import { OneDrive } from "../../../packages/core/src/onedrive.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;
type Kind = "projects" | "conversations";

const root = await mkdtemp(join(tmpdir(), "sync-rec-"));
const attempt = async (fn: () => Promise<unknown>): Promise<unknown> => {
  try {
    return { ok: (await fn()) ?? null };
  } catch (e) {
    return { refused: (e as Error).message };
  }
};
const T = (second: number, ms = 0) => new Date(Date.UTC(2000, 0, 1, 0, 0, second, ms)).toISOString();
const item = (kind: Kind, id: string, updatedAt: string, title: string): Obj & { id: string; updatedAt: string } => (kind === "projects" ? { id, name: title, createdAt: T(0), updatedAt } : { id, title, projectId: null, createdAt: T(0), updatedAt, messages: [] });

/** A cloud in memory. `fail` names the calls that throw once (`download c-remote`). */
class Cloud implements CloudStore {
  connected = true;
  readonly files = new Map<string, { kind: Kind; id: string; value: Obj & { updatedAt: string } }>();
  readonly calls: string[] = [];
  readonly fail = new Set<string>();
  private next = 1;
  put(kind: Kind, id: string, updatedAt: string, title: string) {
    this.files.set(`f${this.next++}`, { kind, id, value: item(kind, id, updatedAt, title) });
  }
  private hit(call: string) {
    this.calls.push(call);
    if (this.fail.delete(call)) throw new Error(`made-up failure: ${call}`);
  }
  async list(): Promise<RemoteItem[]> {
    this.hit("list");
    return [...this.files].map(([fileId, f]) => ({ fileId, kind: f.kind, id: f.id, updatedAt: f.value.updatedAt }));
  }
  async download(fileId: string) {
    const f = this.files.get(fileId)!;
    this.hit(`download ${f.id}`);
    return structuredClone(f.value);
  }
  async upload(kind: Kind, id: string, value: { updatedAt: string }) {
    this.hit(`upload ${id}`);
    const old = [...this.files].find(([, f]) => f.kind === kind && f.id === id)?.[0];
    this.files.set(old ?? `f${this.next++}`, { kind, id, value: structuredClone(value) as Obj & { updatedAt: string } });
  }
  async remove(kind: Kind, id: string) {
    this.hit(`remove ${id}`);
    for (const [k, f] of this.files) if (f.kind === kind && f.id === id) this.files.delete(k);
  }
  state() {
    return [...this.files.values()].map((f) => `${f.kind}/${f.id} ${f.value.updatedAt} ${String(f.value.title ?? f.value.name)}`).sort();
  }
}

let made = 0;
async function world() {
  const dir = join(root, String(++made));
  const library = new Library(dir, () => undefined);
  await library.load();
  const cloud = new Cloud();
  const config: SyncStatus = {};
  let saves = 0;
  const sync = new DriveSync(cloud, library, config, async () => void saves++);
  const local = async () => {
    const out: string[] = [];
    for (const i of library.items()) {
      const v = (await library.read(i.kind, i.id)) as Obj | undefined;
      out.push(`${i.kind}/${i.id} ${i.updatedAt} ${String(v?.title ?? v?.name)}`);
    }
    return out.sort();
  };
  const files = async () => Object.fromEntries(await Promise.all((["projects", "conversations"] as const).map(async (k) => [k, (await readdir(join(dir, k)).catch(() => [])).sort()])));
  const snapshot = async () => ({ calls: cloud.calls.splice(0), local: await local(), cloud: cloud.state(), files: await files(), status: { ...(config.lastSync ? { lastSync: "(time)" } : {}), ...(config.lastError ? { lastError: config.lastError } : {}), ...(config.pendingDeletes ? { pendingDeletes: [...config.pendingDeletes] } : {}) }, saves });
  return { library, cloud, config, sync, snapshot };
}
type World = Awaited<ReturnType<typeof world>>;
/** Local items made before anything is connected (so nothing is pushed by the change itself). */
async function seed(w: World, items: Array<[Kind, string, string, string]>) {
  w.cloud.connected = false;
  for (const [kind, id, at, title] of items) await w.library.applyRemote(kind, item(kind, id, at, title) as never);
  w.cloud.connected = true;
}

// --- sync passes ----------------------------------------------------------------------------------------------------

const passes: Obj = { t: "passes" };
{
  const w = await world();
  await seed(w, [["conversations", "c-local", T(1), "local only"], ["conversations", "c-newer-here", T(9), "here"], ["conversations", "c-newer-there", T(1), "old here"], ["conversations", "c-same-second", T(5, 100), "here"], ["projects", "p-local", T(2), "project here"]]);
  w.cloud.put("conversations", "c-remote", T(3), "remote only");
  w.cloud.put("conversations", "c-newer-here", T(2), "old there");
  w.cloud.put("conversations", "c-newer-there", T(8), "there");
  w.cloud.put("conversations", "c-same-second", T(5, 900), "there");
  w.cloud.put("projects", "p-remote", T(4), "project there");
  passes.first = { result: await attempt(() => w.sync.syncNow()), ...(await w.snapshot()) };
  passes.again = { result: await attempt(() => w.sync.syncNow()), ...(await w.snapshot()) };
  const both = await Promise.all([attempt(() => w.sync.syncNow()), attempt(() => w.sync.syncNow())]);
  passes.twoAtOnce = { both, ...(await w.snapshot()) };
}
for (const [name, broken] of [["listFails", "list"], ["downloadFails", "download c-2"], ["uploadFails", "upload c-4"]] as const) {
  const w = await world();
  await seed(w, [["conversations", "c-3", T(3), "three"], ["conversations", "c-4", T(4), "four"]]);
  w.cloud.put("conversations", "c-1", T(1), "one");
  w.cloud.put("conversations", "c-2", T(2), "two");
  w.cloud.fail.add(broken);
  const failed = { result: await attempt(() => w.sync.syncNow()), ...(await w.snapshot()) };
  passes[name] = { failed, retry: { result: await attempt(() => w.sync.syncNow()), ...(await w.snapshot()) } };
}
{
  const w = await world();
  w.cloud.put("conversations", "c-twice", T(2), "first copy");
  w.cloud.put("conversations", "c-twice", T(6), "second copy");
  passes.sameIdTwiceThere = { result: await attempt(() => w.sync.syncNow()), ...(await w.snapshot()) };
}

// --- after a change -------------------------------------------------------------------------------------------------

const changes: Obj = { t: "changes" };
/** Past the 2 s debounce and the push. */
const pushed = () => new Promise((r) => setTimeout(r, 2600));
await Promise.all(
  (
    [
      ["twoSavesOnePush", async (w: World) => {
        await w.library.saveConversation(item("conversations", "c-1", T(1), "first") as never);
        await w.library.saveConversation(item("conversations", "c-1", T(2), "second") as never);
      }],
      ["notConnected", async (w: World) => {
        w.cloud.connected = false;
        await w.library.saveConversation(item("conversations", "c-1", T(1), "first") as never);
        await pushed();
        w.cloud.connected = true;
      }],
      ["delete", async (w: World) => {
        await seed(w, [["conversations", "c-1", T(1), "one"]]);
        w.cloud.put("conversations", "c-1", T(1), "one");
        await w.library.deleteConversation("c-1");
      }],
      ["saveThenDelete", async (w: World) => {
        await w.library.saveConversation(item("conversations", "c-1", T(1), "one") as never);
        await w.library.deleteConversation("c-1");
      }],
      ["deleteFails", async (w: World) => {
        await seed(w, [["conversations", "c-1", T(1), "one"]]);
        w.cloud.put("conversations", "c-1", T(1), "one");
        w.cloud.fail.add("remove c-1");
        await w.library.deleteConversation("c-1");
      }],
      ["pushFails", async (w: World) => {
        w.cloud.fail.add("upload c-1");
        await w.library.saveConversation(item("conversations", "c-1", T(1), "one") as never);
      }],
    ] as Array<[string, (w: World) => Promise<void>]>
  ).map(async ([name, act]) => {
    const w = await world();
    await act(w);
    await pushed();
    const push = await w.snapshot();
    changes[name] = { push, nextPass: { result: await attempt(() => w.sync.syncNow()), ...(await w.snapshot()) } };
  }),
);
// Written in this order, whatever finished first.
const ordered = Object.fromEntries(["t", "twoSavesOnePush", "notConnected", "delete", "saveThenDelete", "deleteFails", "pushFails"].map((k) => [k, changes[k]]));

// --- the two clouds over HTTP ---------------------------------------------------------------------------------------

interface Stored {
  id: string;
  name: string;
  folder: string;
  appProperties?: Record<string, string>;
  modified?: string;
  content?: unknown;
  trashed?: boolean;
}
const drive: Stored[] = [];
let seen: string[] = [];
let ids = 0;
let pageSize = 1000;
let refuse = 0;

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const url = new URL(req.url!, "http://127.0.0.1");
    const path = url.pathname;
    const method = req.method!;
    const json = (status: number, v: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    if (path.endsWith("/token")) {
      seen.push("token");
      return void json(200, { access_token: "example-access", refresh_token: "example-refresh", expires_in: 3600 });
    }
    const q = [...url.searchParams].filter(([k]) => k !== "fields" && k !== "$select" && k !== "pageSize" && k !== "$top").map(([k, v]) => `${k}=${v}`);
    seen.push(`${method} ${decodeURIComponent(path)}${q.length ? ` ${q.join(" ")}` : ""}`);
    if (refuse) return void json(refuse, { error: "made-up" });
    // Google Drive
    if (path === "/drive/files" && method === "GET") {
      const query = url.searchParams.get("q")!;
      const name = /name\s*=\s*'([^']*)'/.exec(query)?.[1];
      const parent = /'([^']*)' in parents/.exec(query)?.[1];
      const found = drive.filter((f) => !f.trashed && (name === undefined || f.name === name) && (parent === undefined || f.folder === parent));
      const from = Number(url.searchParams.get("pageToken") ?? 0);
      return void json(200, { files: found.slice(from, from + pageSize).map(({ id, name: n, appProperties }) => ({ id, name: n, appProperties })), ...(from + pageSize < found.length ? { nextPageToken: String(from + pageSize) } : {}) });
    }
    if (path === "/drive/files" && method === "POST") {
      const meta = JSON.parse(body) as { name: string; parents?: string[] };
      const f = { id: `g${++ids}`, name: meta.name, folder: meta.parents?.[0] ?? "root" };
      drive.push(f);
      return void json(200, f);
    }
    if (path.startsWith("/upload/files")) {
      const [meta, content] = body.split(/--kesher[0-9a-f]+(?:--)?/).slice(1, 3).map((p) => JSON.parse(p.slice(p.indexOf("\r\n\r\n") + 4))) as [{ name: string; parents?: string[]; appProperties?: Record<string, string> }, unknown];
      let f = drive.find((x) => x.id === path.split("/")[3]);
      if (!f) drive.push((f = { id: `g${++ids}`, name: meta.name, folder: meta.parents?.[0] ?? "root" }));
      Object.assign(f, { appProperties: meta.appProperties, content });
      return void json(200, { id: f.id });
    }
    if (path.startsWith("/drive/files/")) {
      const f = drive.find((x) => x.id === path.split("/")[3]);
      if (!f) return void json(404, {});
      if (method === "GET") return void json(200, f.content);
      Object.assign(f, JSON.parse(body));
      return void json(200, { id: f.id });
    }
    // Microsoft Graph
    const approot = "/graph/me/drive/special/approot:/";
    if (path.startsWith(approot)) {
      const rest = path.slice(approot.length);
      if (rest.endsWith(":/children")) {
        const kind = rest.slice(0, -":/children".length);
        const found = drive.filter((f) => !f.trashed && f.folder === kind);
        if (!found.length) return void json(404, {});
        const from = Number(url.searchParams.get("skip") ?? 0);
        const next = from + pageSize < found.length ? { "@odata.nextLink": `${base}${approot}${kind}:/children?skip=${from + pageSize}` } : {};
        return void json(200, { value: found.slice(from, from + pageSize).map((f) => ({ id: f.id, name: f.name, fileSystemInfo: { lastModifiedDateTime: f.modified } })), ...next });
      }
      const [kind, name] = (method === "PUT" ? rest.slice(0, -":/content".length) : rest).split("/") as [string, string];
      let f = drive.find((x) => !x.trashed && x.folder === kind && x.name === decodeURIComponent(name));
      if (method === "DELETE") {
        if (!f) return void json(404, {});
        f.trashed = true;
        return void res.writeHead(204).end();
      }
      if (!f) drive.push((f = { id: `o${++ids}`, name: decodeURIComponent(name), folder: kind }));
      Object.assign(f, { content: JSON.parse(body), modified: T(59) });
      return void json(200, { id: f.id });
    }
    if (path.startsWith("/graph/me/drive/items/")) {
      const [id, tail] = path.slice("/graph/me/drive/items/".length).split("/");
      const f = drive.find((x) => x.id === id);
      if (!f) return void json(404, {});
      if (tail === "content") return void json(200, f.content);
      f.modified = (JSON.parse(body) as { fileSystemInfo: { lastModifiedDateTime: string } }).fileSystemInfo.lastModifiedDateTime;
      return void json(200, { id });
    }
    json(404, {});
  });
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const listed = () => drive.map((f) => `${f.id} ${f.folder}/${f.name}${f.appProperties?.updatedAt ?? f.modified ? ` ${f.appProperties?.updatedAt ?? f.modified}` : ""}${f.trashed ? " (trashed)" : ""}`);
const clouds: Record<string, () => CloudStore> = {
  google: () => new GoogleDrive({ clientId: "example-client", refreshToken: "example-refresh" }, async () => undefined, { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, api: `${base}/drive`, upload: `${base}/upload` }),
  onedrive: () => new OneDrive({ clientId: "example-client", refreshToken: "example-refresh" }, async () => undefined, { login: base, graph: `${base}/graph` }),
};
const overHttp: Obj[] = [];
for (const [name, client] of Object.entries(clouds)) {
  drive.length = 0;
  ids = 0;
  pageSize = 1000;
  seen = [];
  const out: Obj = { t: name };
  const step = async (label: string, fn: () => Promise<unknown>) => {
    const result = await attempt(fn);
    out[label] = { result, asked: seen.splice(0), files: listed() };
  };
  const a = client();
  await step("emptyList", () => a.list());
  await step("create", () => a.upload("conversations", "c-1", item("conversations", "c-1", T(1), "one")));
  await step("update", () => a.upload("conversations", "c-1", item("conversations", "c-1", T(2), "one, changed")));
  const b = client();
  await step("updateFromAnotherStart", () => b.upload("conversations", "c-1", item("conversations", "c-1", T(3), "one again")));
  await step("createProject", () => b.upload("projects", "p 1/é", item("projects", "p 1/é", T(4), "project")));
  pageSize = 1;
  await step("pagedList", () => b.list());
  pageSize = 1000;
  await step("download", async () => b.download((await b.list()).find((i) => i.id === "c-1")!.fileId));
  await step("remove", () => b.remove("conversations", "c-1"));
  await step("removeAgain", () => b.remove("conversations", "c-1"));
  await step("createAfterRemove", () => b.upload("conversations", "c-1", item("conversations", "c-1", T(5), "one, back")));
  refuse = 500;
  await step("serverError", () => b.upload("conversations", "c-2", item("conversations", "c-2", T(6), "two")));
  refuse = 0;
  await step("afterError", () => b.upload("conversations", "c-2", item("conversations", "c-2", T(6), "two")));
  overHttp.push(out);
}
server.closeAllConnections();
server.close();

/** Without the port, and without the time a save put on a chat (every time of the recording is in 2000-01-01). */
const norm = (v: unknown) => JSON.parse(JSON.stringify(v).replaceAll(base, "<server>"), (_k, x: unknown) => (typeof x === "string" ? x.replace(/(?!2000-01-01T)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "(saved now)") : x)) as unknown;
writeGolden("sync", [passes, ordered, ...overHttp].map(norm));
await rm(root, { recursive: true, force: true, maxRetries: 5 });
