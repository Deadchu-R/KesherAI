/**
 * R195: the second part of mcpb.ts (placeholders, start command, hashes and the extension store), recorded for
 * apps/kesherd/crates/kesher-core/tests/mcpb_2.rs. `KESHER_GOLDEN_WRITE=1` writes the fixture again. Made-up only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { bundleHash, defaultPaths, expandTemplate, ExtensionStore, parseManifest, startCommand } from "./mcpb.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const MANIFEST = JSON.stringify({
  manifest_version: "0.3",
  name: "Made Up Kit!",
  version: "1.0.0",
  description: "made-up",
  author: { name: "A" },
  server: {
    type: "node",
    entry_point: "server/index.js",
    mcp_config: {
      command: "node",
      args: ["${__dirname}/server/index.js", "${user_config.folders}", "--k=${user_config.key}", "${user_config.gone}", "${nope}", "a${/}b", "${}"],
      env: { KEY: "${user_config.key}", EMPTY: "${user_config.gone}", HOME_DIR: "${HOME}/x", PATH: "/bad" },
      platform_overrides: { linux: { env: { EXTRA: "${DOCUMENTS}" } }, win32: { command: "node.exe", args: ["w"] } },
    },
  },
  user_config: {
    folders: { type: "directory", title: "Folders", multiple: true, default: ["${HOME}/d"] },
    key: { type: "string", title: "מפתח", required: true, sensitive: true },
    count: { type: "number", title: "Count", min: 1, max: 5 },
  },
});
// The store answers with this computer's override, so its bundle has none: the same on every system.
const STORE_MANIFEST = MANIFEST.replace(/,"platform_overrides":\{.*?\}\}(?=\}\},"user_config")/, "");
const FILES: Array<[string, string]> = [["manifest.json", STORE_MANIFEST], ["server/index.js", "// made-up"], ["Zed.txt", "z"], ["a.txt", "a"], ["é.txt", "é"]];

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  const add = (op: string, input: unknown, result: unknown) => out.push({ op, in: input, out: result ?? null });
  const bytes = new Map(FILES.map(([n, t]) => [n, new TextEncoder().encode(t)]));
  add("files", null, FILES);
  add("bundleHash", null, bundleHash(bytes));
  for (const name of ["Made Up Kit!", "", "שלום", "a".repeat(40), "-x--y-", "abcdefghijklmnopqrstuvwxyz-abc"]) add("idOf", name, ExtensionStore.idOf(name));
  const paths = defaultPaths("/h");
  const manifest = parseManifest(MANIFEST);
  for (const values of [{}, { folders: ["/a", "/b"], key: "k", gone: "" }, { folders: "/one", key: 5, gone: true }]) {
    for (const platform of ["linux", "win32", "darwin"]) add("start", { values, platform }, JSON.parse(JSON.stringify(startCommand(manifest, "/ext/app", values as never, { platform, paths })).replaceAll("\\\\", "/")));
  }
  for (const text of ["", "${", "${}", "x${__dirname}y${HOME}${pathSeparator}${user_config.a}${z}", "${a${HOME}"]) {
    add("expand", text, expandTemplate(text, { dir: "/e", values: { a: ["1", "2"] }, paths }).replaceAll(sep, "/"));
  }

  const dir = await mkdtemp(join(tmpdir(), "kesher-mcpb2-"));
  const upserts: unknown[] = [];
  const host = { upsert: async (c: unknown) => void upserts.push(c), remove: async (id: string) => void upserts.push({ removed: id }) };
  const seal = { seal: (t: string) => `sealed:${t}`, unseal: (t: string) => (t.startsWith("sealed:") ? t.slice(7) : undefined) };
  const store = new ExtensionStore(dir, host, seal, paths);
  const clean = (x: unknown) =>
    JSON.parse(JSON.stringify(x ?? null).replaceAll(JSON.stringify(dir).slice(1, -1), "{DIR}").replaceAll("\\\\", "/").replace(/"installedAt":"[^"]*"/g, '"installedAt":"{AT}"'));
  const step = async (op: string, input: unknown, run: () => Promise<unknown>) => {
    const result = await run().then(
      (value) => ({ value }),
      (e: Error) => ({ error: e.message }),
    );
    add(op, input, clean({ ...result, upserts: upserts.splice(0) }));
    return (result as { value?: { runHash?: string; env?: unknown } }).value;
  };
  const id = "ext-made-up-kit";
  const cfg = { id, name: "n", transport: "stdio" as const, command: "mcpb", args: [], env: {}, enabled: true, managed: { kind: "extension" as const, id } };
  try {
    const info = await step("install", {}, () => store.installFiles(bytes));
    await step("resolve", cfg, () => store.resolve(cfg));
    await step("configure", { count: 9, key: "made-up" }, () => store.configure(id, { count: 9, key: "made-up" }));
    await step("configure", { count: "3", key: "made-up" }, () => store.configure(id, { count: "3", key: "made-up" }));
    await step("configure", { key: "••••", folders: ["/a"] }, () => store.configure(id, { key: "••••", folders: ["/a"] }));
    await step("approve", "wrong", () => store.approve(id, "wrong"));
    await step("approve", info!.runHash, () => store.approve(id, info!.runHash));
    // The variables come from this computer's own safe list, so only the declared ones are recorded.
    await step("resolve", cfg, async () => {
      const got = await store.resolve(cfg);
      return { ...got, env: Object.fromEntries(["KEY", "HOME_DIR", "EXTRA", "PATH", "EMPTY"].filter((k) => got.env?.[k]?.startsWith(k === "PATH" ? "/bad" : "")).map((k) => [k, got.env![k]])) };
    });
    await step("network", true, () => store.setNetwork(id, true));
    await step("install", { count: 2 }, () => store.installFiles(bytes, { count: 2 }));
    await step("list", null, () => store.list());
    await step("approve", null, () => store.approve(id, undefined));
    await step("uninstall", null, () => store.uninstall(id));
    await step("list", null, () => store.list());
    await step("bad", "../x", () => store.approve("../x", undefined));
    await step("noManifest", null, () => store.installFiles(new Map()));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return out;
}

test("mcpb.ts's store gives what was recorded for Rust", async () => {
  const now = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("mcpb_2", now);
  assert.deepEqual(readGolden("mcpb_2").map((c) => JSON.stringify(c)), now.map((c) => JSON.stringify(c)));
});
