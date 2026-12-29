import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { DriveSync, type CloudStore, type SyncStatus } from "./drive-sync.js";
import { GoogleDrive, type RemoteItem } from "./google.js";
import { Library } from "./library.js";
import { OneDrive } from "./onedrive.js";

const at = (s: number) => `2000-01-01T00:00:${String(s).padStart(2, "0")}.000Z`;
const chat = (updatedAt: string, title: string) => ({ id: "c-1", title, projectId: null, createdAt: at(0), updatedAt, messages: [] });
const save = async () => undefined;

/** One library and a cloud in memory that holds at most one file per chat unless two writers race. */
async function world(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "cloud-safety-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const library = new Library(dir, () => undefined);
  await library.load();
  const files: Array<{ fileId: string; value: ReturnType<typeof chat> }> = [];
  let next = 0;
  const put = (value: ReturnType<typeof chat>) => files.push({ fileId: `f${++next}`, value });
  const cloud = {
    connected: true,
    list: async (): Promise<RemoteItem[]> => files.map((f) => ({ fileId: f.fileId, kind: "conversations", id: f.value.id, updatedAt: f.value.updatedAt })),
    download: async (fileId: string): Promise<unknown> => structuredClone(files.find((f) => f.fileId === fileId)!.value),
    upload: async (_kind, id, value) => {
      const old = files.find((f) => f.value.id === id);
      // As a real cloud: whether the file exists is asked first, and the write lands later.
      await new Promise((r) => setTimeout(r, 50));
      if (old) old.value = value as ReturnType<typeof chat>;
      else put(value as ReturnType<typeof chat>);
    },
    remove: async (_kind, id) => {
      for (let i = files.length - 1; i >= 0; i--) if (files[i]!.value.id === id) files.splice(i, 1);
    },
  } satisfies CloudStore;
  const title = async () => (await library.read("conversations", "c-1"))?.title;
  return { library, cloud, files, put, title };
}

test("a chat saved while its older cloud copy is downloading is kept and sent", async (t) => {
  const w = await world(t);
  w.put(chat(at(5), "there"));
  const download = w.cloud.download;
  w.cloud.download = async (fileId) => {
    const value = await download(fileId);
    await w.library.saveConversation(chat(at(1), "typed meanwhile"));
    return value;
  };
  const sync = new DriveSync(w.cloud, w.library, {}, save);
  assert.deepEqual(await sync.syncNow(), { downloaded: 0, uploaded: 1 });
  assert.equal(await w.title(), "typed meanwhile");
  assert.equal(w.files[0]!.value.title, "typed meanwhile");
});

test("a file time newer than its content does not overwrite a newer chat", async (t) => {
  const w = await world(t);
  await w.library.applyRemote("conversations", chat(at(9), "newer here"));
  w.put(chat(at(5), "older content"));
  const list = w.cloud.list;
  w.cloud.list = async () => (await list()).map((r) => ({ ...r, updatedAt: at(30) }));
  const sync = new DriveSync(w.cloud, w.library, {}, save);
  assert.deepEqual(await sync.syncNow(), { downloaded: 0, uploaded: 1 });
  assert.equal(await w.title(), "newer here");
  assert.equal(w.files[0]!.value.title, "newer here");
});

test("a delayed push and a pass at once make one cloud file", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const w = await world(t);
  const upload = w.cloud.upload;
  const waiting: Array<() => void> = [];
  w.cloud.upload = async (kind, id, value) => {
    const exists = w.files.some((f) => f.value.id === id);
    await new Promise<void>((r) => waiting.push(r));
    if (exists) await upload(kind, id, value);
    else w.put(value as ReturnType<typeof chat>);
  };
  t.mock.method(w.cloud, "remove", async () => undefined);
  const sync = new DriveSync(w.cloud, w.library, {}, save);
  await w.library.saveConversation(chat(at(1), "one"));
  t.mock.timers.tick(2000);
  const pass = sync.syncNow();
  let done = false;
  void pass.then(() => (done = true));
  while (!done) {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    waiting.splice(0).forEach((r) => r());
  }
  assert.equal(w.files.length, 1);
});

test("a delete made while signed out is kept, and the item does not come back", async (t) => {
  const w = await world(t);
  await w.library.applyRemote("conversations", chat(at(1), "one"));
  w.put(chat(at(1), "one"));
  w.cloud.connected = false;
  // Synced once, then signed out.
  const config: SyncStatus = { lastSync: at(1) };
  const sync = new DriveSync(w.cloud, w.library, config, save);
  await w.library.deleteConversation("c-1");
  w.cloud.connected = true;
  assert.deepEqual(await sync.syncNow(), { downloaded: 0, uploaded: 0 });
  assert.deepEqual([w.library.items(), w.files, config.pendingDeletes], [[], [], undefined]);
});

interface Stored {
  id: string;
  name: string;
  parent: string;
  trashed: boolean;
}

/** A made-up Google Drive and Microsoft Graph on loopback. */
async function fakeClouds(t: TestContext) {
  const drive: Stored[] = [{ id: "folder", name: "KesherAI", parent: "root", trashed: false }];
  let made = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const url = new URL(req.url!, "http://127.0.0.1");
      const path = url.pathname;
      const json = (status: number, v: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
      const trashed = (f: Stored): boolean => f.trashed || drive.some((p) => p.id === f.parent && p.trashed);
      if (path === "/token") return json(200, { access_token: "example-access", expires_in: 3600 });
      if (path === "/graph/me/drive/special/approot:/projects:/children") return json(404, {});
      if (path === "/graph/me/drive/special/approot:/conversations:/children") {
        if (url.searchParams.has("skip")) return json(404, {});
        return json(200, { value: [], "@odata.nextLink": `${base}${path}?skip=1` });
      }
      if (path === "/drive/files" && req.method === "GET") {
        const q = url.searchParams.get("q")!;
        const name = /name\s*=\s*'([^']*)'/.exec(q)?.[1];
        const parent = /'([^']*)' in parents/.exec(q)?.[1];
        const files = drive.filter((f) => !trashed(f) && (!name || f.name === name) && (!parent || f.parent === parent));
        return json(200, { files: files.map((f) => ({ id: f.id, name: f.name, appProperties: { kind: "conversations", id: "c-1", updatedAt: at(1) } })) });
      }
      if (path === "/drive/files") {
        const meta = JSON.parse(body) as { name: string };
        const f = { id: `g${++made}`, name: meta.name, parent: "root", trashed: false };
        drive.push(f);
        return json(200, f);
      }
      if (path.startsWith("/upload/files")) {
        const meta = JSON.parse(body.split("\r\n\r\n")[1]!.split("\r\n--")[0]!) as { name: string; parents?: string[] };
        let f = drive.find((x) => x.id === path.split("/")[3]);
        if (!f && req.method === "PATCH") return json(404, {});
        if (!f) drive.push((f = { id: `g${++made}`, name: meta.name, parent: meta.parents![0]!, trashed: false }));
        return json(200, { id: f.id, trashed: trashed(f) });
      }
      const f = drive.find((x) => x.id === path.split("/")[3]);
      if (!f) return json(404, {});
      if (req.method === "PATCH") Object.assign(f, JSON.parse(body));
      return json(200, { id: f.id, trashed: trashed(f) });
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => void server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const account = () => ({ clientId: "example-client", refreshToken: "example-refresh" });
  const google = new GoogleDrive(account(), save, { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, api: `${base}/drive`, upload: `${base}/upload` });
  const onedrive = new OneDrive(account(), save, { login: base, graph: `${base}/graph` });
  const live = () => drive.filter((f) => f.name.endsWith(".json") && !f.trashed && !drive.some((p) => p.id === f.parent && p.trashed));
  return { drive, google, onedrive, live };
}

test("OneDrive: a later list page that is missing fails the list", async (t) => {
  const { onedrive } = await fakeClouds(t);
  await assert.rejects(onedrive.list(), /404/);
});

test("Drive: a delete trashes every file of that name", async (t) => {
  const { drive, google, live } = await fakeClouds(t);
  for (const id of ["a", "b"]) drive.push({ id, name: "conversations-c-1.json", parent: "folder", trashed: false });
  await google.remove("conversations", "c-1");
  assert.deepEqual(live(), []);
});

for (const how of ["trashed", "deleted for good", "trashed with its folder"]) {
  test(`Drive: a file another computer ${how} is made again`, async (t) => {
    const { drive, google, live } = await fakeClouds(t);
    await google.upload("conversations", "c-1", chat(at(1), "one"));
    if (how === "trashed") drive[1]!.trashed = true;
    else if (how === "deleted for good") drive.splice(1, 1);
    else drive[0]!.trashed = true;
    await google.upload("conversations", "c-1", chat(at(2), "two"));
    assert.equal(live().length, 1);
    await google.upload("conversations", "c-1", chat(at(3), "three"));
    assert.equal(live().length, 1);
  });
}
