import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateFit, gpuBandwidth, parseNvidiaSmi, parseWindowsGpus, pickHardwareFrom, type HardwareInfo } from "./hardware.js";

const GB = 1024 ** 3;
const hw = (gpus: HardwareInfo["gpus"]): HardwareInfo => ({ platform: "win32", cpu: "x", ramTotal: 32 * GB, ramFree: 16 * GB, gpus, unifiedMemory: false });

test("NVIDIA: nvidia-smi lines give name, memory in bytes, bus order and compute capability", () => {
  const out = "0, NVIDIA GeForce RTX 3090, 24576, 23000, 8.6\n1, NVIDIA GeForce RTX 4060, 8188, 8000, 8.9\n";
  const gpus = parseNvidiaSmi(out);
  assert.equal(gpus.length, 2);
  assert.deepEqual(gpus[0], { name: "NVIDIA GeForce RTX 3090", vramTotal: 24576 * 1024 ** 2, vramFree: 23000 * 1024 ** 2, index: 0, computeCap: 8.6, vendor: "nvidia" });
  assert.equal(gpus[1]!.index, 1);
  assert.equal(gpuBandwidth(hw(gpus)), 936);
});

test("NVIDIA: an old driver without compute_cap, and unified memory ([N/A]) uses the RAM", () => {
  const old = parseNvidiaSmi("0, Quadro P2000, 5120, 5000\n");
  assert.equal(old[0]!.computeCap, undefined);
  const spark = parseNvidiaSmi("0, NVIDIA GB10, [N/A], [N/A], 12.1\n", { total: 128 * GB, free: 100 * GB });
  assert.equal(spark[0]!.vramTotal, 128 * GB);
  assert.equal(spark[0]!.vramFree, 100 * GB);
  assert.deepEqual(parseNvidiaSmi(""), []);
});

test("Windows: AMD and Intel come from the PCI vendor id; NVIDIA and unknown cards are left out", () => {
  const out = [
    "AMD Radeon RX 7900 XTX|25753026560|PCI\\VEN_1002&DEV_744C&SUBSYS_0E111002",
    "Intel(R) Arc(TM) A770 Graphics|17163091968|PCI\\VEN_8086&DEV_56A0&SUBSYS_1020172F",
    "Intel(R) UHD Graphics 770||PCI\\VEN_8086&DEV_4680",
    "NVIDIA GeForce RTX 3090|25769803776|PCI\\VEN_10DE&DEV_2204",
    "Microsoft Basic Display Adapter||ROOT\\BASIC",
    "",
  ].join("\r\n");
  const gpus = parseWindowsGpus(out);
  assert.deepEqual(gpus.map((g) => g.vendor), ["amd", "intel", "intel"]);
  assert.equal(gpus[0]!.vramTotal, 25753026560);
  assert.equal(gpus[2]!.vramTotal, 0);
  assert.equal(gpuBandwidth(hw([gpus[0]!])), 960);
  assert.equal(gpuBandwidth(hw([gpus[1]!])), 560);
  // Built-in graphics with no memory of their own count as the processor.
  assert.equal(gpuBandwidth(hw([gpus[2]!])), 0);
});

test("pickHardwareFrom bridges HardwareInfo to PickHardware", () => {
  const GB = 1024 ** 3;
  const gpus = parseNvidiaSmi("0, NVIDIA GeForce RTX 3090, 24576, 23000, 8.6\n");
  const info: HardwareInfo = { platform: "win32", cpu: "x", ramTotal: 94 * GB, ramFree: 80 * GB, gpus, unifiedMemory: false };
  const pick = pickHardwareFrom(info);
  assert.equal(pick.vramGb, 24576 * 1024 ** 2 / 1024 ** 3);
  assert.equal(pick.ramGb, 94);
  const unified: HardwareInfo = { ...info, unifiedMemory: true, gpus: [] };
  assert.equal(pickHardwareFrom(unified).vramGb, 94);
});

test("a mixed machine fits a model on the card with the most memory", () => {
  const gpus = [...parseNvidiaSmi("0, NVIDIA GeForce RTX 3060, 12288, 12000, 8.6\n"), ...parseWindowsGpus("Intel(R) UHD Graphics||PCI\\VEN_8086&DEV_4680")];
  assert.equal(estimateFit(6 * GB, hw(gpus)), "fits");
  assert.equal(estimateFit(40 * GB, hw(gpus)), "too-big");
});
