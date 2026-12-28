/**
 * KS1.1 (docs/RUST_TASKS.md): a recording of every save `config.ts` makes, as the settings file before and after, as
 * the TypeScript does it today. Made-up settings, addresses and secrets only, in a temporary folder.
 *
 * Writes `config-saves.jsonl`; `packages/core/src/config-saves.scenarios.test.ts` holds it to the TypeScript. The first
 * line is the whole file of a new install. Every later line gives the file put there (`before`) and what the file says
 * afterwards as its difference from the new install's (`set`: paths with another value, `gone`: paths not in it), or
 * `unchanged` when the bytes are the same. Lists are compared whole.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/config-saves.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Files: make the data folders, read the settings file, write a new file beside it (mode 0600), rename it over the
 *   old one (retried on EPERM, EACCES and EBUSY), remove it when that fails, chmod.
 * - The secret box of the desktop app: `seal(text)` and `unseal(text)`; both can fail.
 * - Secure random bytes: the shared token (24) and the browser extension's key (12).
 * - The process id and the clock, in the name of the file written beside.
 * - config-keep.ts (old defaults of an installed user), the schema's defaults, cpu-safety.ts and heavy-app.ts (the two
 *   one-time migrations), and the address rules (`isOwnNetworkUrl`, the user's own tailnet).
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataPaths, loadConfig, saveConfig, useSecretBox, type KesherConfig } from "../../../packages/core/src/config.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

/** The new install's random values, named. */
const RANDOM: Array<[key: RegExp, name: string]> = [
  [/("token": )"[\w-]{32}"/, '$1"<24 random bytes>"'],
  [/("browserKey": )"[\w-]{16}"/, '$1"<12 random bytes>"'],
];
const masked = (text: string) => RANDOM.reduce((t, [key, name]) => t.replace(key, name), text);

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** What `after` says that `base` does not, by path. */
function difference(base: unknown, after: unknown, path: string, set: Obj, gone: string[]): void {
  if (isObj(base) && isObj(after)) {
    for (const key of Object.keys(base)) if (!(key in after)) gone.push(path ? `${path}.${key}` : key);
    for (const [key, value] of Object.entries(after)) {
      const at = path ? `${path}.${key}` : key;
      if (key in base) difference(base[key], value, at, set, gone);
      else set[at] = value;
    }
  } else if (JSON.stringify(base) !== JSON.stringify(after)) set[path] = after;
}

/** A made-up box: the sealed form is the text reversed. `foreign` cannot be opened, as from another computer. */
const BOX = {
  seal: (t: string) => {
    if (t.startsWith("cannot-seal")) throw new Error("the system cannot encrypt now");
    return [...t].reverse().join("");
  },
  unseal: (t: string) => {
    if (t.startsWith("foreign")) throw new Error("sealed elsewhere");
    return [...t].reverse().join("");
  },
};

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "config-saves-"));
  const lines: Obj[] = [];
  let n = 0;
  const fresh = () => dataPaths(join(root, String(++n)));

  const first = fresh();
  await loadConfig(first);
  const newText = await readFile(first.config, "utf8");
  const base = JSON.parse(masked(newText)) as Obj;
  lines.push({ part: "new", why: "a new install: no file yet", file: masked(newText) });

  const after = (text: string, before: string | undefined): Obj => {
    if (before !== undefined && text === before) return { unchanged: true };
    const set: Obj = {};
    const gone: string[] = [];
    difference(base, JSON.parse(masked(text)), "", set, gone);
    return { set, gone, endsWithNewline: text.endsWith("\n"), indented: text.startsWith('{\n  "') };
  };

  /** Puts `before` in place, loads it, then (with `change`) saves a changed config. */
  const run = async (why: string, before: string | Obj, change?: { what: string; apply: (c: KesherConfig) => void }, box = false) => {
    const paths = fresh();
    await loadConfig(paths);
    const text = typeof before === "string" ? before : JSON.stringify(before);
    await writeFile(paths.config, text);
    useSecretBox(box ? BOX : undefined);
    const line: Obj = { part: "save", why, before: text, ...(box ? { box: true } : {}) };
    try {
      const config = await loadConfig(paths);
      const loaded = await readFile(paths.config, "utf8");
      line.load = after(loaded, text);
      if (change) {
        change.apply(config);
        await saveConfig(paths, config);
        line.change = change.what;
        line.save = after(await readFile(paths.config, "utf8"), loaded);
      }
    } catch {
      line.refused = true;
      line.load = after(await readFile(paths.config, "utf8"), text);
    }
    line.leftBeside = (await readdir(paths.root)).filter((f) => f.endsWith(".tmp")).length;
    useSecretBox(undefined);
    lines.push(line);
  };

  /** A small settings file with no one-time change due, with `more` on top. */
  const current = (more: Obj = {}): Obj => ({ defaultsKept: base.defaultsKept, autoRoute: { cloudKindsReset: true }, guard: { resumeCpuTemp: 80 }, lightProfile: { v: 3 }, remote: { token: "made-up-token" }, browserKey: "made-up-browser-key", ...more });
  const provider = (id: string, baseUrl: string, location?: string): Obj => ({ id, type: "openai-compatible", baseUrl, ...(location ? { location } : {}) });

  await run("up to date: nothing is written", current());
  await run("an installed user's empty file keeps the old defaults", {});
  await run("an installed user who is part of the way", { defaultsKept: 2 });
  await run("an installed user's own values stay", { privacy: { codeToTraining: false }, taskInbox: { autonomy: { autoMerge: false }, detectPaths: true } });
  await run("the old cloud kinds default is reset once", current({ autoRoute: { cloudKinds: ["research"] } }));
  await run("a chosen list of cloud kinds stays", current({ autoRoute: { cloudKinds: ["research", "code"] } }));
  await run("a reset that already happened is not repeated", current({ autoRoute: { cloudKinds: ["research"], cloudKindsReset: true } }));
  const providers = [
    provider("example-cloud", "https://api.example.com/v1", "server"),
    provider("example-unset", "http://api.example.com/v1"),
    provider("example-lan", "http://192.168.7.20:8000/v1", "server"),
    provider("example-loop", "http://127.0.0.1:8000/v1"),
    provider("example-tail", "https://box.example.ts.net/v1", "server"),
    provider("example-local", "http://localhost:11434/v1", "local"),
  ];
  await run("providers on the internet are marked as cloud", current({ providers }));
  await run("with a tailnet named, another tailnet's address is cloud", current({ providers, privacy: { ownTailnet: "own.ts.net" } }));
  await run("old processor limits", current({ guard: {}, cpuPool: { pinCcd: false } }));
  await run("a chosen temperature limit stays", current({ guard: { maxCpuTemp: 75, maxCpuPercent: 50 } }));
  await run("game mode: the second version", current({ lightProfile: { v: 2, chatOnCpu: true } }));
  await run("game mode: the first defaults", current({ lightProfile: { keepCpuPool: true, pauseInbox: false, reloadWhenDone: false, chatOnCpu: true, stopRuns: true, unloadGpu: true, enabled: true } }));
  await run("no token and no browser key: both are made", current({ remote: {}, browserKey: undefined }));
  await run("fields the schema does not know are not in the next save", current({ example: { kept: true }, port: 7421, remote: { token: "made-up-token", example: 1 }, providers: [{ ...provider("example-lan", "http://192.168.7.20:8000/v1"), example: 2 }] }), { what: "port = 7422", apply: (c) => void (c.port = 7422) });
  await run("a change in memory is written as it is", current(), {
    what: "port = 7500; providers gains example; user.name = Dana; google emptied; a field the schema does not know added",
    apply: (c) => {
      c.port = 7500;
      c.providers.push({ id: "example", type: "openai-compatible", baseUrl: "http://127.0.0.1:9/v1" } as KesherConfig["providers"][number]);
      (c.user as Obj).name = "Dana";
      c.google = {};
      (c as unknown as Obj).example = 1;
    },
  });
  await run("an undefined value is left out", current(), { what: "guard = undefined", apply: (c) => void ((c as unknown as Obj).guard = undefined) });
  await run("not JSON and no good copy: moved aside, new settings", '{"port": 1,');
  await run("an empty file and no good copy: moved aside, new settings", "");
  await run("a wrong type: refused, the file stays", current({ port: "example" }));
  await run("an out of range value: refused, the file stays", current({ guard: { maxTemp: 500 } }));

  const secrets = {
    providers: [{ ...provider("example-cloud", "https://api.example.com/v1", "cloud"), apiKey: "made-up-provider-key" }],
    huggingFaceToken: "made-up-hf",
    webKeys: { tavily: "made-up-tavily", brave: "" },
    telegram: { token: "made-up-telegram" },
    figma: { token: "made-up-figma" },
    github: { token: "made-up-github" },
    civitai: { token: "made-up-civitai" },
    hub: { token: "made-up-hub", key: "made-up-hub-key", relays: { ablyKey: "made-up-ably", supabaseKey: "made-up-supabase" } },
    google: { refreshToken: "made-up-refresh", clientSecret: "made-up-client" },
    remote: { token: "made-up-token", guestGoogle: { clientId: "example", clientSecret: "made-up-guest" } },
    travel: { amadeusKey: "made-up-a", amadeusSecret: "made-up-b", duffelToken: "made-up-c", travelpayoutsToken: "made-up-d" },
    browserKey: "made-up-browser-key",
  };
  const touch = { what: "port = 7422", apply: (c: KesherConfig) => void (c.port = 7422) };
  await run("plain secrets without a box stay plain", current(secrets), touch);
  await run("plain secrets are sealed on the next save", current(secrets), touch, true);
  await run("a secret the system cannot encrypt now stays plain", current({ github: { token: "cannot-seal-made-up" } }), touch, true);
  const sealed = { github: { token: "enc:v1:terces-pu-edam" }, civitai: { token: "enc:v1:foreign-made-up" } };
  await run("sealed secrets are read; one sealed elsewhere is kept as it was", current(sealed), touch, true);
  await run("sealed secrets without a box are kept as they were", current(sealed), touch);
  await run("a new value replaces one that could not be read", current(sealed), { what: "civitai.token = made-up-new", apply: (c) => void (c.civitai = { token: "made-up-new" }) }, true);

  // Two saves at once: the second is the file.
  const paths = fresh();
  const config = await loadConfig(paths);
  const a = structuredClone(config);
  a.port = 7001;
  const b = structuredClone(config);
  b.port = 7002;
  await Promise.all([saveConfig(paths, a), saveConfig(paths, b)]);
  lines.push({ part: "together", saves: [7001, 7002], port: (JSON.parse(await readFile(paths.config, "utf8")) as Obj).port, leftBeside: (await readdir(paths.root)).filter((f) => f.endsWith(".tmp")).length });

  await rm(root, { recursive: true, force: true });
  writeGolden("config-saves", lines);
}
await main();
