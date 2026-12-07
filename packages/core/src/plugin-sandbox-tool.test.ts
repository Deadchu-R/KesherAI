import { test } from "node:test";
import assert from "node:assert/strict";
import { pluginSandboxText, pluginSandboxTools } from "./plugin-sandbox-tool.js";
import type { PluginInfo } from "./claude-plugin-store.js";
import type { ExtensionInfo } from "./mcpb.js";

const plug = (name: string, state: string, network = false) => ({ name, sandbox: { state, network } }) as unknown as PluginInfo;

test("text says what is sandboxed, what is not and the network", () => {
  const t = pluginSandboxText({ enabled: true, platform: "win32", active: false, reason: "unsupported-os" }, [plug("a", "unsupported-os"), plug("b", "none")]);
  assert.match(t, /NOT sandboxed \(unsupported-os\)/);
  assert.match(t, /- a: not sandboxed \(unsupported-os\), network blocked/);
  assert.ok(!t.includes("- b"));
  assert.match(pluginSandboxText({ enabled: true, platform: "linux", tool: "bwrap", active: true }, [plug("c", "on", true)]), /- c: sandboxed, network allowed/);
  // A .mcpb extension's server is listed too.
  const ext = { displayName: "Files", sandbox: { state: "on", network: false } } as unknown as ExtensionInfo;
  assert.match(pluginSandboxText({ enabled: true, platform: "linux", tool: "bwrap", active: true }, [], [ext]), /- extension Files: sandboxed, network blocked/);
});

test("the tool opens the plugin-sandbox surface with the read time", async () => {
  const [tool] = pluginSandboxTools({ plugins: async () => [], status: async () => undefined, now: () => 7 });
  const r = (await tool!.run({}, {} as never)) as { output: string; surface: unknown };
  assert.deepEqual(r.surface, { kind: "plugin-sandbox", data: { at: 7 } });
  assert.equal(tool!.spec.name, "plugin_sandbox_status");
});
