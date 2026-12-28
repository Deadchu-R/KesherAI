/** Golden cases for uia_script.rs (MC3.4): uia-script.ts. */
import { releaseScript, UIA_SCRIPT } from "../../../packages/core/src/uia-script.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

// The worker's script reaches Windows with Unix line ends whatever this checkout has.
add("script", null, UIA_SCRIPT.replace(/\r\n/g, "\n"));
const keys: [number, boolean][][] = [[], [[16, false]], [[17, false], [46, true]], [[300.9, false], [-1, true], [4294967296 + 5, false], [-2.7, false], [0, true]]];
for (const k of keys) {
  for (const mouse of [false, true]) add("release", [k, mouse], releaseScript(k.map(([vk, ext]) => (ext ? { vk, ext } : { vk })), mouse).replace(/\r\n/g, "\n"));
}

writeGolden("uia-script", cases);
