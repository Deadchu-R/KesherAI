import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTypeperfGpu } from "./gpu-watch.js";
import { parseWinProcs } from "./llama-procs.js";
import { sensorSources, useKesherdSensors } from "./kesherd-sensors.js";

test("kesherd's sensor answers are read, and anything else is left to the app", async () => {
  const answers: Record<string, string> = {
    "/api/pc/power": '{"battery":true,"power":"battery"}',
    "/api/pc/gpu-list": '{"lines":"AMD Radeon|8|pci\\\\ven_1002"}',
    // What port/sensors.rs writes (its test has the same text).
    "/api/pc/gpu-counters": JSON.stringify({ csv: '"time","\\\\pc\\GPU Process Memory(pid_4_luid)\\Dedicated Usage","\\\\pc\\GPU Engine(pid_4_engtype_3D)\\Utilization Percentage"\n"now","2097152","1.5"\n' }),
  };
  const s = sensorSources(async (p) => answers[p]);
  assert.deepEqual(await s.power(), { battery: true, power: "battery" });
  assert.equal(await s.gpuList(), "AMD Radeon|8|pci\\ven_1002");
  assert.deepEqual(parseTypeperfGpu((await s.gpuCounters())!, new Map()), [{ name: "pid 4", vramMb: 2, gpuPct: 1.5 }]);
  for (const bad of [undefined, "", "null", "{}", '{"battery":"yes","lines":1}', "not json"]) {
    const none = sensorSources(async () => bad);
    assert.deepEqual([await none.power(), await none.gpuList(), await none.gpuCounters()], [undefined, undefined, undefined], String(bad));
  }
});

test("the program list and the full-screen app are read, and an odd answer is left to the app", async () => {
  // What port/pc_watch.rs writes (its test has the same list).
  const programs = '{"programs":[{"name":"Idle"},{"name":"GTA5","path":"C:\\\\g\\\\GTA5.EXE","pid":7,"cpuSec":1.2,"ramMb":2}]}';
  const s = sensorSources(async (p) => (p === "/api/pc/programs" ? programs : '{"app":""}'));
  assert.deepEqual(await s.programs(), [{ name: "Idle" }, { name: "GTA5", path: "C:\\g\\GTA5.EXE", pid: 7, cpuSec: 1.2, ramMb: 2 }]);
  assert.equal(await s.fullscreen(), "", "no window covers the screen: PowerShell is not asked");
  for (const bad of [undefined, "{}", '{"programs":[]}', '{"programs":[{"pid":1}]}', '{"programs":[{"name":"a","pid":"1"}]}', '{"programs":[null]}']) {
    const none = sensorSources(async () => bad);
    assert.deepEqual([await none.programs(), await none.fullscreen()], [undefined, undefined], String(bad));
  }
});

test("the open Unity editors are read, and an odd answer is left to the app", async () => {
  const s = sensorSources(async () => '{"projects":["C:\\\\g\\\\My Game"],"unnamed":true}');
  assert.deepEqual(await s.unityEditors(), { projects: ["C:\\g\\My Game"], unnamed: true });
  for (const bad of [undefined, "{}", '{"projects":[1],"unnamed":false}', '{"projects":[]}']) assert.equal(await sensorSources(async () => bad).unityEditors(), undefined, String(bad));
});

test("the llama-server list reaches the app's own parser, and an odd answer is left to the app", async () => {
  // What port/pc_watch.rs writes (its test has the same shape).
  const answer = '{"servers":[{"ProcessId":10,"ParentProcessId":4,"WorkingSetSize":3145728,"PrivatePageCount":2097152,"CommandLine":"llama-server.exe -m x"}]}';
  const text = await sensorSources(async () => answer).llamaServers();
  assert.deepEqual(parseWinProcs(text!), [{ pid: 10, ppid: 4, rssMb: 3, privateMb: 2, cmd: "llama-server.exe -m x" }]);
  assert.equal(await sensorSources(async () => '{"servers":[]}').llamaServers(), "[]", "none running: PowerShell is not asked");
  for (const bad of [undefined, "{}", '{"servers":[{"ProcessId":10}]}', '{"servers":[null]}']) assert.equal(await sensorSources(async () => bad).llamaServers(), undefined, String(bad));
});

test("with kesherd.enabled off nothing is asked", async () => {
  const s = useKesherdSensors({ config: { kesherd: { enabled: false } }, paths: { root: "/x" } } as unknown as Parameters<typeof useKesherdSensors>[0]);
  assert.equal(await s.power(), undefined);
  assert.equal(await s.gpuCounters(), undefined);
  assert.equal(await s.programs(), undefined);
  assert.equal(await s.fullscreen(), undefined);
});
