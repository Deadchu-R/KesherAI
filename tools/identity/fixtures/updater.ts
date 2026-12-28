/**
 * CX6.1 (docs/RUST_TASKS.md): a recording of the updater: which releases pass the signature and hash checks, and how a
 * bad update is rolled back, as the TypeScript does it today. Made-up releases signed with keys made for this run,
 * served in this process, unpacked into temporary folders; no network, installer or real app.
 *
 * Writes `updater.jsonl`; `packages/core/src/updater.scenarios.test.ts` holds it to the TypeScript. One line per part:
 * `check` (what a release is offered as), `apply` (downloads, the files and the pointer after it), `trial` (the desktop
 * app starting new parts, and going back) and `guard` (the self-check after an installer update). The manifest and
 * floor rules are in `parts-manifest.ts`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/updater.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - HTTP to the release: `manifest.json`, `manifest.sig`, each part's zip, with time limits.
 * - Ed25519 verification with the built-in public keys, SHA-256 of each download.
 * - Files under the data folder: `parts/active.json`, the part folders and their `.complete`, the download folder,
 *   the version floor, the last update, the guard's state and the installer's mark.
 * - Restarting the server with the new parts; the self-check (server, health, page, models, hub); running the previous
 *   installer; notifications; the clock and waiting.
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { strToU8, zipSync } from "../../../packages/core/node_modules/fflate/esm/index.mjs";
import { confirmParts, startParts } from "../../../apps/desktop/src/parts-active.js";
import { buildManifest, signManifest, type PartName } from "../../../packages/core/src/parts-manifest.js";
import { PartsUpdater, pointerFile, type PartsState } from "../../../packages/core/src/parts-update.js";
import { UpdateGuard, type HealthResults } from "../../../packages/core/src/update-guard.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const root = await mkdtemp(join(tmpdir(), "updater-"));
let made = 0;
const fresh = async () => {
  const dir = join(root, String(++made));
  await mkdir(dir);
  return dir;
};
function keys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { priv: privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32).toString("base64"), pub: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64") };
}
const good = keys();
const other = keys();

/** A release: stored zips with one fixed file time (so their hashes are the same everywhere), a signed manifest. */
function release(version: string, minShell: string, files: Record<PartName, Record<string, string>>, priv = good.priv) {
  const names = Object.keys(files) as PartName[];
  const zips = Object.fromEntries(names.map((n) => [n, zipSync(Object.fromEntries(Object.entries(files[n]).map(([k, v]) => [k, strToU8(v)])), { level: 0, mtime: new Date(2026, 0, 1) })])) as Record<PartName, Uint8Array>;
  const manifest = buildManifest(version, minShell, names.map((name) => ({ name, file: `${name}-${version}.zip`, bytes: zips[name] })));
  const assets = new Map<string, Uint8Array | string>([["manifest.json", JSON.stringify(manifest)], ["manifest.sig", signManifest(manifest, priv)]]);
  for (const n of names) assets.set(`${n}-${version}.zip`, zips[n]);
  return assets;
}
const files = (core: string, ui = "page 1") => ({ core: { "server.js": core }, ui: { "index.html": ui, "assets/app.js": "app" } });

interface Made {
  updater: PartsUpdater;
  data: string;
  asked: string[];
  events: string[];
  assets: Map<string, Uint8Array | string>;
}
function updater(data: string, assets: Map<string, Uint8Array | string>, o: { active?: { version: string; hashes: Record<PartName, string> }; shell?: string; keys?: string[]; restart?: boolean } = {}): Made {
  const asked: string[] = [];
  const events: string[] = [];
  const fetch = (async (url: string) => {
    const name = String(url).split("/").pop()!;
    asked.push(name);
    const a = assets.get(name);
    return a === undefined ? new Response("no", { status: 404 }) : new Response(a);
  }) as unknown as typeof globalThis.fetch;
  const u = new PartsUpdater({
    dataDir: data,
    repo: "example/example",
    keys: o.keys ?? [good.pub],
    shellVersion: o.shell ?? "1.0.0",
    ...(o.active ? { active: o.active } : {}),
    ...(o.restart === false ? {} : { restartServer: async () => void events.push("restart") }),
    onFallback: (r) => events.push(`fallback: ${r}`),
    fetch,
  });
  return { updater: u, data, asked, events, assets };
}
const state = (s: PartsState) => ({ ...s, ...(s.checkedAt ? { checkedAt: "(time)" } : {}), ...(s.last ? { last: { ...s.last, at: "(time)" } } : {}) });
/** Every file under the data folder, the pointer without its time. */
async function disk(data: string) {
  const out: string[] = [];
  const walk = async (d: string) => {
    for (const n of (await readdir(d).catch(() => [] as string[])).sort()) {
      const p = join(d, n);
      if ((await stat(p)).isDirectory()) await walk(p);
      else out.push(relative(data, p).replaceAll("\\", "/"));
    }
  };
  await walk(data);
  const pointer = await readFile(pointerFile(data), "utf8").then((t) => JSON.parse(t) as { trial?: { at?: string } }, () => null);
  if (pointer?.trial) pointer.trial.at = "(time)";
  const floor = await readFile(join(data, "parts-floor.json"), "utf8").catch(() => null);
  return { files: out, pointer, floor };
}
/** Applies and waits for the end. */
async function apply(m: Made) {
  await m.updater.apply();
  for (let n = 0; n < 500 && ["checking", "downloading", "unpacking", "swapping"].includes(m.updater.state().phase); n++) await new Promise((r) => setTimeout(r, 10));
  // The restart (or the fallback) is the last thing of the run.
  await new Promise((r) => setTimeout(r, 100));
  return { state: state(m.updater.state()), asked: m.asked.splice(0), events: m.events.splice(0), ...(await disk(m.data)) };
}

// --- check ----------------------------------------------------------------------------------------------------------

const check: Obj = { t: "check" };
const one = async (name: string, assets: Map<string, Uint8Array | string>, o: Parameters<typeof updater>[2] & { floor?: string } = {}) => {
  const data = await fresh();
  if (o.floor) await writeFile(join(data, "parts-floor.json"), JSON.stringify({ version: o.floor }));
  const m = updater(data, assets, o);
  check[name] = { state: state(await m.updater.check()), asked: m.asked.sort() };
};
const with_ = (name: string, value: Uint8Array | string | undefined, base = release("1.1.0", "1.0.0", files("server 2"))) => {
  if (value === undefined) base.delete(name);
  else base.set(name, value);
  return base;
};
const manifestText = String(release("1.1.0", "1.0.0", files("server 2")).get("manifest.json"));
await one("newer", release("1.1.0", "1.0.0", files("server 2")));
await one("secondKey", release("1.1.0", "1.0.0", files("server 2"), other.priv), { keys: [good.pub, other.pub] });
await one("unknownKey", release("1.1.0", "1.0.0", files("server 2"), other.priv));
await one("manifestChanged", with_("manifest.json", manifestText.replace('"1.1.0"', '"1.2.0"')));
await one("signatureNotOne", with_("manifest.sig", "not a signature"));
await one("noSignature", with_("manifest.sig", undefined));
await one("manifestTooBig", with_("manifest.json", " ".repeat(256 * 1024 + 1)));
await one("sameVersion", release("1.0.0", "1.0.0", files("server 2")));
await one("olderThanRunning", release("0.9.0", "0.9.0", files("server 2")));
await one("olderThanAccepted", release("1.1.0", "1.0.0", files("server 2")), { floor: "1.2.0" });
await one("shellTooOld", release("1.1.0", "1.0.5", files("server 2")));
await one("noRestart", release("1.1.0", "1.0.0", files("server 2")), { restart: false });

// --- apply ----------------------------------------------------------------------------------------------------------

const applied: Obj = { t: "apply" };
{
  const data = await fresh();
  const first = updater(data, release("1.1.0", "1.0.0", files("server 2")));
  await first.updater.check();
  first.asked.length = 0;
  applied.first = await apply(first);
  const hashes = async () => {
    const p = JSON.parse(await readFile(pointerFile(data), "utf8")) as { parts: Record<PartName, { sha256: string }> };
    return { core: p.parts.core.sha256, ui: p.parts.ui.sha256 };
  };
  const startedState = updater(data, new Map(), { active: { version: "1.1.0", hashes: await hashes() } });
  await startedState.updater.load();
  applied.startedAfterRestart = state(startedState.updater.state());
  // Only the changed part is downloaded.
  const second = updater(data, release("1.2.0", "1.0.0", files("server 3")), { active: { version: "1.1.0", hashes: await hashes() } });
  applied.onlyCoreChanged = await apply(second);
  // The new version did not start: the app runs 1.1.0 again and offers the full installer.
  const back = updater(data, release("1.2.0", "1.0.0", files("server 3")), { active: { version: "1.1.0", hashes: await hashes() } });
  await back.updater.load();
  applied.newDidNotStart = { state: state(back.updater.state()), check: state(await back.updater.check()), apply: await apply(back) };
}
const zipNames = (v: string) => ({ core: `core-${v}.zip`, ui: `ui-${v}.zip` });
const bytes = (m: Map<string, Uint8Array | string>, n: string) => Buffer.from(m.get(n) as Uint8Array);
for (const [name, break_] of [
  ["changedByte", (m: Map<string, Uint8Array | string>, n: string) => {
    const b = bytes(m, n);
    b[40] = b[40]! ^ 1;
    m.set(n, b);
  }],
  ["longer", (m: Map<string, Uint8Array | string>, n: string) => void m.set(n, Buffer.concat([bytes(m, n), Buffer.from("x")]))],
  ["shorter", (m: Map<string, Uint8Array | string>, n: string) => void m.set(n, bytes(m, n).subarray(0, -1))],
  ["missing", (m: Map<string, Uint8Array | string>, n: string) => void m.delete(n)],
] as const) {
  const assets = release("1.1.0", "1.0.0", files("server 2"));
  break_(assets, zipNames("1.1.0").ui);
  applied[name] = await apply(updater(await fresh(), assets));
}
applied.unsafePath = await apply(updater(await fresh(), release("1.1.0", "1.0.0", { core: { "../outside.js": "x" }, ui: { "index.html": "page" } })));
applied.installerNeeded = await apply(updater(await fresh(), release("1.1.0", "1.0.5", files("server 2"))));

// --- the desktop app starts the parts -------------------------------------------------------------------------------

const trial: Obj = { t: "trial" };
async function starts(name: string, opts: { confirm?: boolean; previous?: boolean; damage?: boolean }) {
  const data = await fresh();
  let active: { version: string; hashes: Record<PartName, string> } | undefined;
  if (opts.previous) {
    await apply(updater(data, release("1.1.0", "1.0.0", files("server 2"))));
    confirmParts(data, "1.1.0");
    const p = JSON.parse(await readFile(pointerFile(data), "utf8")) as { parts: Record<PartName, { sha256: string }> };
    active = { version: "1.1.0", hashes: { core: p.parts.core.sha256, ui: p.parts.ui.sha256 } };
  }
  await apply(updater(data, release("1.2.0", "1.0.0", files("server 3", "page 3")), active ? { active } : {}));
  if (opts.damage) {
    const p = JSON.parse(await readFile(pointerFile(data), "utf8")) as { parts: Record<PartName, { dir: string }> };
    await rm(join(data, "parts", p.parts.ui.dir, ".complete"));
  }
  const steps: unknown[] = [];
  for (let n = 0; n < 3; n++) {
    const log: string[] = [];
    const a = startParts(data, "1.0.0", (l) => log.push(l));
    steps.push({ version: a?.version ?? null, log, pointer: (await disk(data)).pointer });
    if (n === 0 && opts.confirm && a) confirmParts(data, a.version);
  }
  trial[name] = steps;
}
await starts("healthy", { confirm: true });
await starts("neverHealthy", {});
await starts("neverHealthyWithPrevious", { previous: true });
await starts("unfinishedFiles", { damage: true });
{
  const data = await fresh();
  await mkdir(join(data, "parts"));
  await writeFile(pointerFile(data), "{");
  trial.brokenPointer = startParts(data, "1.0.0") ?? null;
}

// --- the self-check after an installer update -----------------------------------------------------------------------

const guard: Obj = { t: "guard" };
const healthy: HealthResults = { server: true, health: true, web: true, models: true, hub: true };
async function guarded(name: string, o: { running?: string; answers?: Array<HealthResults | "throws">; previous?: "kept" | "other" | "none"; reinstallFails?: boolean; pending?: boolean; mark?: boolean; hubUp?: boolean }) {
  const data = await fresh();
  const installer = join(data, "previous-setup.exe");
  await writeFile(installer, "not a program");
  const file = join(data, "guard.json");
  const events: unknown[] = [];
  let running = "1.0.0";
  let clock = 1_000_000;
  const answers = [...(o.answers ?? [healthy])];
  const make = () =>
    new UpdateGuard({
      file,
      version: async () => running,
      probe: async (needHub) => {
        events.push(`check${needHub ? " with the hub" : ""}`);
        const a = answers.length > 1 ? answers.shift()! : answers[0]!;
        if (a === "throws") throw new Error("made-up");
        return a;
      },
      hubUp: () => o.hubUp ?? false,
      previous: async () => (o.previous === "none" ? undefined : { version: o.previous === "other" ? "0.9.0" : "1.0.0", file: installer }),
      reinstall: async (f) => {
        events.push(`reinstall ${relative(data, f)}`);
        if (o.reinstallFails) throw new Error("made-up");
      },
      notify: (n) => void events.push(n),
      now: () => (clock += 1),
      windowMs: 100,
      everyMs: 10,
      sleep: async (ms) => void (clock += ms * 4),
    });
  const before = make();
  await before.load();
  if (o.pending !== false) await before.beforeInstall("1.1.0");
  if (o.mark) await writeFile(join(data, "install-started.json"), JSON.stringify({ from: "1.0.0", to: "1.1.0", at: 500 }));
  running = o.running ?? "1.1.0";
  const g = make();
  const decision = await g.onStart();
  const after = () => ({ view: g.view(), skips: g.isBad("1.1.0"), hold: g.releaseHoldNow() ?? null });
  const saved = async () => JSON.parse(await readFile(file, "utf8").catch(() => "null")) as unknown;
  guard[name] = { decision, events: events.splice(0), ...after(), saved: await saved() };
  if (g.view().lastRollback?.reinstalled) {
    // The previous version runs again.
    running = "1.0.0";
    (guard[name] as Obj).nextStart = { decision: await g.onStart(), events: events.splice(0), ...after(), saved: await saved() };
  }
}
await guarded("passes", {});
await guarded("passesOnTheThirdTry", { answers: [{ ...healthy, server: false }, "throws", healthy] });
await guarded("noHealth", { answers: [{ ...healthy, health: false }], previous: "kept" });
await guarded("noPage", { answers: [{ ...healthy, web: false }], previous: "none" });
await guarded("noModels", { answers: [{ ...healthy, models: false }], previous: "other" });
await guarded("hubGone", { answers: [{ ...healthy, hub: false }], hubUp: true });
await guarded("hubWasDown", { answers: [{ ...healthy, hub: false }] });
await guarded("previousDoesNotStart", { answers: [{ ...healthy, server: false }], reinstallFails: true });
await guarded("didNotInstall", { running: "1.0.0" });
await guarded("didNotInstallOnlyMarked", { running: "1.0.0", pending: false, mark: true });
await guarded("nothingPending", { pending: false });

writeGolden("updater", [check, applied, trial, guard]);
await rm(root, { recursive: true, force: true, maxRetries: 5 });
