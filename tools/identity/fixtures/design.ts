/**
 * SD5.1 (docs/RUST_TASKS.md): a recording of the design records, renders and publishing as the TypeScript does them
 * today: a design arriving, decisions on it, its pictures, the canvas candidates, publishing to a folder, one by one or
 * as a batch with a Drive copy, and the chat's whiteboard. Made-up pages, the recording's own clock, a temporary folder,
 * stand-ins for the picture taker, the thumbnail maker, the task list and Drive.
 *
 * Writes `design.jsonl`; `packages/core/src/design.scenarios.test.ts` holds it to the TypeScript. One line per story:
 * each step with what was asked and what came back, what the stand-ins were asked, then the files left. The temporary
 * folder is written `ROOT` with `/` between names; a picture is `png WxH`. Ids are counted.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/design.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The clock, random ids.
 * - The proposal, settings, candidate and canvas files; folders under the publish folder; file times of incoming pages.
 * - The picture taker (a page and a width in, a PNG out), the thumbnail maker, the task list, notices, Drive (make a
 *   folder, upload a file), the design doc's version file, change notices to open windows.
 */
import { mock } from "node:test";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
let ids = 0;
let batches = 0;
let others = 0;
let made = 0;
let chance = 0;
const crypto = createRequire(import.meta.url)("node:crypto") as Record<string, unknown>;
crypto.randomBytes = (n: number) => Buffer.from((n === 3 ? ++ids : n === 2 ? ++batches : ++others).toString(16).padStart(n * 2, "0").slice(-n * 2), "hex");
crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}`;
syncBuiltinESMExports();
Math.random = () => (++chance % 1000) / 1000;
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });

const { DesignProposals } = await import("../../../packages/core/src/design-proposals.js");
const { designProposalRoutes } = await import("../../../packages/core/src/routes/design-proposals.js");
const { designPublishTools } = await import("../../../packages/core/src/design-publish-tool.js");
const { designCanvasTools } = await import("../../../packages/core/src/design-canvas-tool.js");
const { CanvasStore, canvasTools } = await import("../../../packages/core/src/canvas.js");
const { canvasRoutes } = await import("../../../packages/core/src/routes/canvas.js");

const top = await mkdtemp(join(tmpdir(), "design-"));
const lines: Obj[] = [];
let steps: unknown[] = [];
let calls: unknown[] = [];

const png = (w: number, h: number) => {
  const b = Buffer.alloc(32);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const picture = (b: Buffer) => (b.length === 32 && b.readUInt32BE(0) === 0x89504e47 ? `png ${b.readUInt32BE(16)}x${b.readUInt32BE(20)}` : b.toString("utf8"));
/** Paths made the same on every machine; `hide` masks the list's version, which there is made from the paths. */
function same(v: unknown, hide = false): unknown {
  if (typeof v === "string") return v.includes(top) ? v.split(top).join("ROOT").replace(/\\/g, "/") : v;
  if (Array.isArray(v)) return v.map((x) => same(x, hide));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [same(k) as string, hide && (k === "rev" || k === "etag") && typeof x === "string" ? "<rev>" : same(x, hide)]));
  return v;
}
const plain = (v: unknown) => (v === undefined ? null : (JSON.parse(JSON.stringify(v)) as unknown));
async function step(what: unknown, act: () => unknown, later = 1000): Promise<unknown> {
  mock.timers.setTime(Date.now() + later);
  let result: unknown;
  try {
    result = await act();
  } catch (e) {
    const x = e as { message: string; statusCode?: number; code?: unknown; approved?: unknown };
    result = { error: x.message, status: x.statusCode ?? x.code ?? null, ...(x.approved ? { approved: x.approved } : {}) };
  }
  steps.push({ what: same(what), result: same(plain(result)) });
  return result;
}

async function tree(dir: string, rel = ""): Promise<Array<[string, unknown]>> {
  const out: Array<[string, unknown]> = [];
  const entries = await readdir(join(dir, rel), { withFileTypes: true }).catch(() => []);
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await tree(dir, at)));
    else {
      const bytes = await readFile(join(dir, at));
      const text = picture(bytes);
      out.push([at, at.endsWith(".json") ? same(JSON.parse(text)) : same(text)]);
    }
  }
  return out;
}

async function story(name: string, run: (dir: string) => Promise<void>): Promise<void> {
  mock.timers.setTime(T0);
  ids = batches = others = made = chance = 0;
  steps = [];
  calls = [];
  const dir = join(top, `story${lines.length + 1}`);
  await mkdir(dir, { recursive: true });
  await run(dir);
  lines.push({ name, steps, calls: same(plain(calls)), files: await tree(dir) });
}

let shots: "ok" | "none" | "broken" = "ok";
const shoot = async (html: string, width: number) => {
  calls.push({ shoot: width, html });
  if (shots === "none") throw new Error("no-browser");
  if (shots === "broken") throw new Error("the page did not load\nat somewhere");
  return png(width * 2, width === 390 ? 1600 : 1800);
};
// A thumbnail is made again or taken from the cache by the files' own times, so each different one is noted once.
const once = (call: Obj) => {
  if (!calls.some((c) => JSON.stringify(c) === JSON.stringify(call))) calls.push(call);
};
const sharpThumb = async () => (input: Uint8Array) => ({
  resize: (o: Obj) => ({ webp: (q: Obj) => ({ toBuffer: async () => (once({ thumb: picture(Buffer.from(input)), ...o, ...q }), Buffer.from(`webp ${String(o.width)}x${String(o.height)}`)) }) }),
});
let tasks = 0;
const deps = (dir: string, more: Obj = {}) => ({
  dir: join(dir, "proposals"),
  defaultPublishDir: join(dir, "publish"),
  shoot,
  sharpThumb,
  notify: (title: string, body: string) => void calls.push({ notify: title, body }),
  addTask: async (t: Obj) => (calls.push({ task: t }), { id: `t${++tasks}` }),
  ...more,
});
type Store = InstanceType<typeof DesignProposals>;
const submit = (title: string, screen: string, more: Obj = {}) => ({ title, screen, kind: "new" as const, html: `<!doctype html><html><head><title>${title}</title></head><body><script>x()</script><h1>${screen}</h1></body></html>`, notes: `notes for ${screen}`, ...more });
async function add(store: Store, d: ReturnType<typeof submit>, later?: number): Promise<string[]> {
  const got = (await step(["add", d], () => store.add(d), later)) as string[];
  await store.idle();
  return got;
}
async function serve(store: Store) {
  const app = Fastify();
  await designProposalRoutes(app as never, store);
  return { app, call: (hide: boolean) => (method: string, url: string, body?: unknown, headers?: Record<string, string>) =>
    step([method, url, body ?? null, ...(headers ? [hide ? "with the last version" : headers] : [])], async () => {
      const res = await app.inject({ method: method as "GET", url, ...(body === undefined ? {} : { payload: body as Obj }), ...(headers ? { headers } : {}) });
      const type = String(res.headers["content-type"] ?? "");
      const etag = res.headers.etag;
      return same({ status: res.statusCode, ...(etag ? { etag } : {}), ...(type.includes("json") ? { body: res.json() as unknown } : { type, body: picture(res.rawPayload) }) }, hide);
    }) };
}

await story("records and decisions", async (dir) => {
  tasks = 0;
  shots = "ok";
  const store = new DesignProposals(deps(dir));
  const { app, call } = await serve(store);
  const go = call(false);
  await go("GET", "/api/design-proposals");
  const [a, b] = await add(store, submit("Boats list", "boats", { variants: [{ label: "B", html: "<p>wide</p>" }], taskId: "boats-screen" }));
  await add(store, submit("Boats list", "boats", { variants: [{ label: "B", html: "<p>wide</p>" }], taskId: "boats-screen" }));
  const [c] = await add(store, submit("Sails", "sails", { kind: "change" }), 60_000);
  await go("GET", "/api/design-proposals");
  const first = (await go("GET", "/api/design-proposals?fields=summary&limit=2")) as { etag: string };
  await go("GET", "/api/design-proposals?fields=summary&limit=2", undefined, { "if-none-match": first.etag });
  await go("GET", "/api/design-proposals?fields=canvas&offset=1");
  await go("GET", `/api/design-proposals/${a}/page`);
  await go("GET", `/api/design-proposals/${a}/shot/desktop`);
  await go("GET", `/api/design-proposals/${a}/shot/phone?size=thumb&v=1`);
  await go("GET", `/api/design-proposals/${a}/shot/tablet`);
  await go("GET", "/api/design-proposals/d-20261228-ffffff/page");
  await go("GET", "/api/design-proposals/nonsense/page");
  await go("POST", `/api/design-proposals/${a}/decide`, { state: "maybe" });
  await go("POST", `/api/design-proposals/${a}/decide`, { state: "changes" });
  await go("POST", `/api/design-proposals/${a}/decide`, { state: "accepted", task: true, note: "  keep \n the blue " });
  await go("POST", `/api/design-proposals/${b}/decide`, { state: "accepted" });
  await go("POST", `/api/design-proposals/${b}/decide`, { state: "accepted", approved: "keep" });
  await go("POST", `/api/design-proposals/${c}/decide`, { state: "changes", note: "bigger title" });
  await add(store, submit("Sails again", "sails", { kind: "change", taskId: `rev-${c}` }), 60_000);
  const [e] = await add(store, submit("Boats, new", "boats"), 60_000);
  await go("POST", `/api/design-proposals/${e}/decide`, { state: "accepted", approved: "replace" });
  await go("POST", `/api/design-proposals/${a}/decide`, { state: "rejected" });
  await go("POST", `/api/design-proposals/${e}/published`, { doc: "design\ndoc", version: " v2 " });
  await go("POST", `/api/design-proposals/${e}/published`, {});
  await go("POST", `/api/design-proposals/${c}/published`, {});
  await go("POST", "/api/design-proposals/published", { doc: "d" });
  await go("POST", "/api/design-proposals/published", { version: "v3", ids: [a, b, 7] });
  await go("POST", "/api/design-proposals/published/all", { version: "v4" });
  await go("POST", "/api/design-proposals/prompt", { screen: " ", kind: "new" });
  await go("POST", "/api/design-proposals/prompt", { screen: "boats", kind: "change", goal: "clearer", current: "a list" });
  await go("GET", "/api/design-proposals?fields=canvas");
  const [canvas] = designCanvasTools({ store: () => store });
  await step("canvas status", () => canvas!.run({}, {} as never));
  await step("no store", () => designCanvasTools({ store: () => undefined })[0]!.run({}, {} as never));
  await app.close();
});

await story("renders", async (dir) => {
  shots = "none";
  let can = false;
  const without = new DesignProposals(deps(dir, { shoot: undefined }));
  const [a] = await add(without, submit("Ropes", "ropes"));
  await step("no picture taker", async () => without.read(a!));
  const store = new DesignProposals(deps(dir, { canShoot: () => can }));
  const { app, call } = await serve(store);
  const go = call(false);
  await step("still not ready", async () => ({ done: await store.resumeRenders(), at: await store.read(a!) }));
  await step("ready but no browser", async () => ((can = true), { done: await store.resumeRenders(), at: await store.read(a!) }));
  shots = "broken";
  const [b] = await add(store, submit("Masts", "masts"));
  await step("a broken page", () => store.read(b!));
  await go("POST", `/api/design-proposals/${b}/decide`, { state: "accepted" });
  shots = "ok";
  await go("POST", `/api/design-proposals/${b}/render`);
  await store.idle();
  await step("rendered after all", async () => ({ done: await store.resumeRenders(), all: await store.list() }));
  await go("POST", "/api/design-proposals/d-20261228-ffffff/render");
  await step("asked again", async () => (await store.render(b!), store.read(b!)));
  await app.close();
  let release: (() => void) | undefined = undefined;
  const held = new DesignProposals(deps(join(dir, "game"), { whenNoGame: () => new Promise<void>((r) => (release = r)) }));
  const [g] = (await step("add during a game", () => held.add(submit("Hulls", "hulls")))) as string[];
  while (!release) await new Promise((r) => setImmediate(r));
  await step("waiting for the game to end", () => ({ held: held.heldByGame(g!), ahead: held.queueAhead(g!) ?? null }));
  (release as () => void)();
  await held.idle();
  await step("after the game", async () => ({ held: held.heldByGame(g!), at: await held.read(g!) }));
});

await story("publishing", async (dir) => {
  shots = "ok";
  let connected = false;
  let broken = true;
  let folders = 0;
  const drive = {
    get connected() { return connected; },
    chosenFolder: async () => "chosen",
    ensureFolder: async (name: string, fresh?: boolean, parent?: string) => (calls.push({ folder: name, fresh: fresh ?? null, parent: parent ?? null }), `f${++folders}`),
    uploadFile: async (path: string, folderId: string, _p?: undefined, name?: string) => {
      calls.push({ upload: path, folderId, name: name ?? null });
      if (broken && name === "board.html") throw new Error("the upload stopped");
      return { id: `u-${folderId}-${name}`, link: "", size: 32 };
    },
  };
  const incoming = join(dir, "incoming");
  await mkdir(incoming, { recursive: true });
  for (const [file, day] of [["Anchor_screen.html", 1], ["half-done.PARTIAL.html", 2], ["notes.txt", 3]] as const) {
    await writeFile(join(incoming, file), `<p>${file}</p>`);
    await utimes(join(incoming, file), T0 / 1000 - day * 3600, T0 / 1000 - day * 3600);
  }
  const base = join(dir, "base-version.txt");
  const store = new DesignProposals(deps(dir, { drive, incomingDirs: async () => [incoming, join(dir, "missing")], baseVersionFile: () => base }));
  const { app, call } = await serve(store);
  const go = call(true);
  const [a, b] = await add(store, submit("Flags", "flags", { variants: [{ label: "B", html: "<p>b</p>", notes: "other" }] }));
  const [c] = await add(store, submit("Oars", "oars", { taskId: "oars-1" }), 60_000);
  await go("GET", "/api/design-proposals/publish-folder");
  await go("POST", "/api/design-proposals/publish-folder/all");
  await go("POST", `/api/design-proposals/${a}/publish-folder`);
  await go("PUT", "/api/design-proposals/publish-folder/drive", { on: "yes" });
  await go("PUT", "/api/design-proposals/publish-folder/drive", { on: true });
  await go("POST", "/api/design-proposals/publish-folder/drive/retry");
  await go("PUT", "/api/design-proposals/publish-folder", { dir: "relative/folder" });
  await go("PUT", "/api/design-proposals/publish-folder", { dir: "/" });
  await go("PUT", "/api/design-proposals/publish-folder", { dir: join(incoming, "notes.txt") });
  await go("PUT", "/api/design-proposals/publish-folder", { dir: join(dir, "My Drive", "out") });
  await go("POST", `/api/design-proposals/${a}/decide`, { state: "accepted" });
  await go("POST", `/api/design-proposals/${a}/publish-folder`);
  await go("POST", `/api/design-proposals/${a}/publish-folder`);
  await go("POST", `/api/design-proposals/${b}/decide`, { state: "accepted", approved: "keep" });
  await go("POST", `/api/design-proposals/${c}/decide`, { state: "accepted" });
  connected = true;
  await go("PUT", "/api/design-proposals/publish-folder/drive", { on: true });
  await go("POST", "/api/design-proposals/publish-folder/all");
  const [status, retry] = designPublishTools({ store: () => store });
  await step("publish status", () => status!.run({}, {} as never));
  broken = false;
  await step("finish the Drive copy", () => retry!.run({}, {} as never));
  await step("nothing left", () => retry!.run({}, {} as never));
  await go("PUT", "/api/design-proposals/publish-folder/drive", { on: false });
  await go("POST", "/api/design-proposals/publish-folder/incoming", { file: "Anchor_screen.html" });
  await go("POST", "/api/design-proposals/publish-folder/incoming", { file: "../notes.txt" });
  await go("GET", "/api/design-proposals/publish-folder");
  await step("no design doc yet", () => store.syncPublished());
  await step("first version seen", async () => (await writeFile(base, "v1\n"), store.syncPublished()));
  await step("a new version publishes what waits", async () => (await writeFile(base, "v2\n"), store.syncPublished()));
  await step("the same version", () => store.syncPublished());
  await go("PUT", "/api/design-proposals/publish-folder", { dir: "" });
  await app.close();
});

await story("whiteboard", async (dir) => {
  const store = new CanvasStore(join(dir, "canvas"));
  const heard: unknown[] = [];
  store.on("change:chat-c1", (rev: number) => heard.push(rev));
  const app = Fastify();
  await canvasRoutes(app as never, store, (id) => (id === "c1" ? "Harbour plan" : undefined));
  const go = (method: string, url: string, body?: unknown) =>
    step([method, url, body ?? null], async () => {
      const res = await app.inject({ method: method as "GET", url, ...(body === undefined ? {} : { payload: body as Obj }) });
      return { status: res.statusCode, body: res.json() as unknown };
    });
  await go("POST", "/api/conversations/c1/canvas");
  await go("POST", "/api/conversations/nothing/canvas");
  await go("POST", "/api/canvases", { title: "Loose" });
  const [tool] = canvasTools(store, "c1", () => "Harbour plan");
  const use = (input: Obj) => step(["tool", input], () => tool!.run(input, {} as never));
  await use({});
  await use({ action: "add", shapes: [{ id: "dock", text: "Dock" }, { id: "boat", text: "Boat", kind: "ellipse", color: "blue" }, { id: "n1", text: "remember", kind: "note" }, { id: "t", text: "title", kind: "text", x: 10, y: -90 }], arrows: [{ from: "dock", to: "boat", text: "holds" }, { from: "boat", to: "n1" }, { from: "dock", to: "n1" }] });
  await use({ action: "add", shapes: [{ id: "dock", text: "again" }] });
  await use({ action: "add", shapes: [{ id: "bad id", text: "x" }] });
  await use({ action: "add", arrows: [{ from: "dock", to: "nowhere" }] });
  await use({ action: "add" });
  await use({ action: "change", id: "boat", text: "Ship", color: "red" });
  await use({ action: "change", id: "boat", color: "plaid" });
  const drawn = [{ id: "dock", type: "rectangle", x: 0, y: 0, width: 200, height: 100 }, { id: "dt", type: "text", containerId: "dock", text: "Dock", x: 5, y: 5 }, { id: "line", type: "arrow", startBinding: { elementId: "dock" }, endBinding: { elementId: "boat" } }, { bad: true }, null];
  await go("PUT", "/api/canvases/chat-c1", { elements: drawn, rev: 2, drawn: ["dock", 4] });
  await go("PUT", "/api/canvases/chat-c1", { elements: [], rev: 0 });
  await go("PUT", "/api/canvases/chat-c1", { elements: "no", rev: 3 });
  await go("PUT", "/api/canvases/chat-c1", { title: "Harbour" });
  await use({ action: "change", id: "dock", text: "Pier", color: "green" });
  await use({ action: "change", id: "gone", text: "x" });
  await use({ action: "read" });
  await use({ action: "delete", ids: ["dock"] });
  await use({ action: "paint" });
  await go("GET", "/api/canvases/chat-c1");
  await go("GET", "/api/canvases");
  await go("GET", "/api/canvases/bad.id");
  await go("DELETE", `/api/canvases/${"00000000-0000-4000-8000-000000000001"}`);
  await go("GET", `/api/canvases/${"00000000-0000-4000-8000-000000000001"}`);
  await go("GET", `/api/canvases/${"00000000-0000-4000-8000-000000000001"}/events`);
  await step("change notices", () => heard);
  await app.close();
});

mock.timers.reset();
await rm(top, { recursive: true, force: true });
writeGolden("design", lines);
process.exit(0);
