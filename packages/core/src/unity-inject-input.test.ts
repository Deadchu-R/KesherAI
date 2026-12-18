import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnityCli, type CliRunner } from "./unity-cli.js";
import { unityTools } from "./unity-tools.js";

test("unity_inject_input: sends device/control payloads through the bridge", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-inject-input-"));
  const project = join(root, "Game");
  await mkdir(join(project, "Assets"), { recursive: true });
  const calls: string[][] = [];
  const run: CliRunner = async (args) => {
    calls.push(args);
    return { code: 0, stdout: '{"ok":true}', stderr: "" };
  };
  const u = new UnityCli({ projects: [project], active: project }, async () => undefined, run);
  const tools = Object.fromEntries(unityTools(u, join(root, "out"), async () => "a").map((t) => [t.spec.name, t]));
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined };

  // Gamepad stick
  const gp = await tools.unity_inject_input!.run({ device: "gamepad", control: "leftStick", value: [0, 1] }, ctx);
  assert.match(gp.output, /Injected/);
  const gpCall = calls.at(-1)!;
  assert.equal(gpCall[0], "command");
  assert.equal(gpCall[1], "inject_input");
  const gpPayload = JSON.parse(gpCall.at(-1)!);
  assert.deepEqual(gpPayload, { device: "gamepad", control: "leftStick", value: [0, 1] });

  // Keyboard press
  const kb = await tools.unity_inject_input!.run({ device: "keyboard", key: "Space", action: "press" }, ctx);
  assert.match(kb.output, /Injected/);
  const kbPayload = JSON.parse(calls.at(-1)!.at(-1)!);
  assert.deepEqual(kbPayload, { device: "keyboard", key: "Space", action: "press" });

  // Keyboard release defaults when action omitted
  await tools.unity_inject_input!.run({ device: "keyboard", key: "W" }, ctx);
  const kbDefault = JSON.parse(calls.at(-1)!.at(-1)!);
  assert.equal(kbDefault.action, "press");

  // Mouse delta
  const ms = await tools.unity_inject_input!.run({ device: "mouse", control: "delta", value: [5, -3] }, ctx);
  assert.match(ms.output, /Injected/);

  // Validation: missing control for analog device
  const noCtrl = await tools.unity_inject_input!.run({ device: "gamepad" }, ctx);
  assert.match(noCtrl.output, /control name/i);

  // Validation: missing key for keyboard
  const noKey = await tools.unity_inject_input!.run({ device: "keyboard" }, ctx);
  assert.match(noKey.output, /key name/i);

  // Validation: bad device
  const badDev = await tools.unity_inject_input!.run({ device: "xbox" }, ctx);
  assert.match(badDev.output, /device must be/i);

  assert.equal(tools.unity_inject_input!.risk, "exec");
});