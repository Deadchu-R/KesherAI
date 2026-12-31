/**
 * R178: the TypeScript's preset catalog, cached-tool-list key, runtime downloads and `GET /api/mcp`, recorded for
 * apps/kesherd/crates/kesher-core/tests/mcp_catalog.rs. `KESHER_GOLDEN_WRITE=1` writes the fixture again.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_PRESETS, McpManager, configKey, isLazy, unityRelay, type McpServerConfig } from "./mcp.js";
import { nodeDownload, uvAsset } from "./runtimes.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const SYSTEMS: Array<[NodeJS.Platform, string]> = [["win32", "x64"], ["win32", "arm64"], ["darwin", "arm64"], ["darwin", "x64"], ["linux", "x64"], ["linux", "arm64"]];

const SERVERS = [
  { id: "a", name: "א", transport: "stdio", command: "uvx", args: ["--x", "שלום"], enabled: false },
  { id: "b", name: "B", transport: "stdio", command: "relay", env: { KEY: "made-up", EMPTY: "" }, managed: { kind: "plugin", id: "p" }, enabled: false },
  { id: "c", name: "C", transport: "http", url: "https://example.invalid/mcp", headers: { Authorization: "Bearer made-up" }, preset: "unity", enabled: false },
  { id: "d", name: "D", transport: "stdio", command: "x", preset: "unity", enabled: false },
] as McpServerConfig[];

async function listed(): Promise<unknown> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-mcpcat-"));
  try {
    await writeFile(join(dir, "mcp.json"), JSON.stringify({ servers: SERVERS }));
    const m = new McpManager(join(dir, "mcp.json"), join(dir, "auth.json"));
    await m.load();
    return m.list();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [{ kind: "presets", out: MCP_PRESETS.map((p) => (p.id === "unity" ? { ...p, command: "{UNITY_RELAY}" } : p)) }];
  for (const [platform, arch] of SYSTEMS) out.push({ kind: "relay", platform, arch, out: unityRelay(platform, arch, platform === "win32" ? "C:\\Users\\a" : "/home/a") });
  for (const s of SERVERS) out.push({ kind: "key", server: s, key: configKey(s), lazy: isLazy(s) });
  const index = [
    { version: "v25.1.0", lts: false as const, files: ["win-x64-zip", "win-arm64-zip", "osx-arm64-tar", "osx-x64-tar", "linux-x64", "linux-arm64"] },
    { version: "v24.11.0", lts: "Krypton", files: ["win-x64-zip", "osx-arm64-tar", "linux-x64"] },
    { version: "v22.1.0", lts: "Jod", files: ["win-arm64-zip", "osx-x64-tar"] },
  ];
  const names = ["x86_64-pc-windows-msvc.zip", "aarch64-pc-windows-msvc.zip", "aarch64-apple-darwin.tar.gz", "x86_64-apple-darwin.tar.gz", "x86_64-unknown-linux-gnu.tar.gz"].map((n) => ({ name: `uv-${n}` }));
  for (const [platform, arch] of SYSTEMS) out.push({ kind: "download", platform, arch, index, assets: names, node: nodeDownload(index, platform, arch) ?? null, uv: uvAsset(names, platform, arch)?.name ?? null });
  out.push({ kind: "list", servers: SERVERS, out: await listed() });
  return out;
}

test("the MCP catalog, the cache key, the runtime downloads and the list are as recorded for Rust", async () => {
  const now = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("mcp_catalog", now);
  assert.deepEqual(readGolden("mcp_catalog").map((c) => JSON.stringify(c)), now.map((c) => JSON.stringify(c)));
});
