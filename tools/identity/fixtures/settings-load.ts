/**
 * KS-02 (docs/rust-cards/R16-one-time-changes-made-on-load.md): what `loadConfig` makes of made-up old settings files:
 * the settings in memory and whether the file was written again. Made-up data only, in a temporary folder.
 *
 * Writes `settings-load.jsonl`; `packages/core/src/settings-load.identity.test.ts` holds it to the TypeScript. A new
 * token is written as `<new:length>`. Host calls: the file system, and random bytes for the two tokens.
 *
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/settings-load.ts`.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataPaths, loadConfig } from "../../../packages/core/src/config.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

/** A small file with no one-time change due, with `more` on top. */
const current = (more: Obj = {}): Obj => ({ defaultsKept: 3, autoRoute: { cloudKindsReset: true }, guard: { resumeCpuTemp: 80 }, lightProfile: { v: 3 }, remote: { token: "made-up-token" }, browserKey: "made-up-browser-key", ...more });
const provider = (id: string, baseUrl: string | undefined, location?: string): Obj => ({ id, type: "openai-compatible", ...(baseUrl === undefined ? {} : { baseUrl }), ...(location ? { location } : {}) });

/** Addresses saved as "server" or with no place, each with the tailnet the file names. */
const URLS = [
  "https://api.example.com/v1", "HTTPS://API.EXAMPLE.COM/v1", "http://localhost:11434/v1", "http://LocalHost/", "http://127.0.0.1:8000", "http://10.1.2.3", "http://172.16.0.1", "http://172.32.0.1", "http://192.168.1.2", "http://192.169.1.2",
  "http://100.64.0.1", "http://100.128.0.1", "http://169.254.1.1", "http://8.8.8.8", "http://my-pc", "http://my-pc.local", "http://box.lan:8000", "http://box.home", "http://box.internal", "http://box.local.example.com",
  "http://[::1]:8000", "http://[fe80::1]", "http://[fd12::1]", "http://[2001:db8::1]", "https://box.mine.ts.net/v1", "https://box.other.ts.net/v1", "https://box.mine.ts.net./v1", "https://mine.ts.net.example.com",
  "http://user:pass@api.example.com/", "http://api.example.com@127.0.0.1/", "http://127.0.0.1@api.example.com/", "http://127.0.0.1\\@api.example.com", "http:", "http://", "http://a b", "ftp://api.example.com", "ws://localhost", "localhost:1234", "",
  "http://134744072", "http://0x08080808", "http://8.8.2056", "http://127.1", "http://2130706433", "http://api%2Eexample%2Ecom", "http://api。example。com", "http://exa\tmple", " http://api.example.com", "http:api.example.com", "http://[::1", "http://host:99999",
];

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "settings-load-"));
  const lines: Obj[] = [];
  let n = 0;

  const load = async (before: Obj | undefined) => {
    const paths = dataPaths(join(root, String(++n)));
    if (before !== undefined) {
      await loadConfig(paths);
      await writeFile(paths.config, JSON.stringify(before));
    }
    const config = await loadConfig(paths);
    return { config, saved: before === undefined || (await readFile(paths.config, "utf8")) !== JSON.stringify(before) };
  };

  const run = async (why: string, before?: Obj) => {
    const line: Obj = { part: "load", why, ...(before === undefined ? {} : { before: JSON.stringify(before) }) };
    try {
      const { config, saved } = await load(before);
      const given = (before ?? {}) as { remote?: { token?: string }; browserKey?: string };
      if (!given.remote?.token) config.remote.token = `<new:${config.remote.token!.length}>`;
      if (!given.browserKey) config.browserKey = `<new:${config.browserKey!.length}>`;
      line.saved = saved;
      line.sha = createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 16);
    } catch {
      line.refused = true;
    }
    lines.push(line);
  };

  await run("a new install");
  await run("up to date: nothing is written", current());
  await run("an installed user's empty file keeps the old defaults", {});
  for (const defaultsKept of [1, 2, 3, 9]) await run(`kept up to ${defaultsKept}`, current({ defaultsKept }));
  await run("an installed user's own values stay", current({ defaultsKept: 0, privacy: { codeToTraining: false }, taskInbox: { autonomy: { autoMerge: false }, detectPaths: true, opencode: { freeTrainingOk: false } }, quickAsk: { daytime: false } }));
  for (const cloudKinds of [["research"], ["research", "code"], ["code"], []]) {
    await run(`cloud kinds ${cloudKinds.join(" ")}`, current({ autoRoute: { cloudKinds } }));
    await run(`cloud kinds ${cloudKinds.join(" ")}, already reset`, current({ autoRoute: { cloudKinds, cloudKindsReset: true } }));
  }
  for (const location of ["server", "cloud", "local", undefined]) await run(`a provider saved as ${location}`, current({ providers: [provider("a", "https://api.example.com/v1", location), provider("b", undefined, location), provider("c", "http://192.168.1.2/v1", location)] }));
  for (const ownTailnet of [undefined, "mine.ts.net", "mine", "https://box.mine.ts.net", "not a name!", ""]) {
    await run(`tailnet ${ownTailnet}`, current({ privacy: ownTailnet === undefined ? {} : { ownTailnet }, providers: ["https://box.mine.ts.net/v1", "https://box.other.ts.net/v1"].flatMap((u, i) => [provider(`s${i}`, u, "server"), provider(`n${i}`, u)]) }));
  }
  for (const guard of [{}, { maxCpuPercent: 0, maxCpuTemp: 0 }, { maxCpuPercent: 50, maxCpuTemp: 75 }, { maxCpuTemp: 105 }, { maxCpuTemp: 47 }, { resumeCpuTemp: 60, maxCpuTemp: 0 }]) {
    for (const pinCcd of [undefined, false, true]) await run(`processor limits ${JSON.stringify(guard)}, pinCcd ${pinCcd}`, current({ guard, cpuPool: pinCcd === undefined ? {} : { pinCcd } }));
  }
  const old = { enabled: true, unloadGpu: true, keepCpuPool: true, pauseInbox: false, reloadWhenDone: false };
  for (const v of [undefined, 0, 1, 2, 3, 4]) {
    for (const [name, light] of [["old defaults", old], ["a choice", { ...old, pauseInbox: true }], ["empty", {}]] as const) {
      for (const chatOnCpu of [true, false]) await run(`game mode v${v}, ${name}, chatOnCpu ${chatOnCpu}`, current({ lightProfile: { ...light, chatOnCpu, ...(v === undefined ? {} : { v }) } }));
    }
  }
  for (const [name, remote, browserKey] of [["no tokens", {}, undefined], ["empty tokens", { token: "" }, ""], ["only a token", { token: "made-up-token" }, undefined], ["only a browser key", {}, "made-up-browser-key"]] as const) {
    await run(name, current({ remote, browserKey }));
  }
  await run("a wrong type: refused", current({ port: "example" }));
  await run("an out of range value: refused", current({ guard: { maxTemp: 500 } }));
  await run("an old default over something that is not a group", current({ defaultsKept: 0, privacy: null }));

  for (const ownTailnet of [undefined, "mine.ts.net"]) {
    for (const url of URLS) {
      const { config } = await load(current({ privacy: ownTailnet ? { ownTailnet } : {}, providers: [provider("s", url, "server"), provider("n", url)] }));
      lines.push({ part: "url", url, ...(ownTailnet ? { tailnet: ownTailnet } : {}), places: config.providers.map((p) => p.location ?? null) });
    }
  }

  await rm(root, { recursive: true, force: true });
  writeGolden("settings-load", lines);
}
await main();
