import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { unityToUnrealLayout, unrealToUnityLayout } from "./scene-layout.js";

const [direction, input, extra] = process.argv.slice(2);
if (direction === "--help" || !input || extra || (direction !== "unity-to-unreal" && direction !== "unreal-to-unity")) {
  console.error("Usage / שימוש: scene-layout-cli.ts <unity-to-unreal|unreal-to-unity> <input-file|->");
  process.exitCode = direction === "--help" ? 0 : 1;
} else {
  try {
    const text = input === "-" ? readFileSync(0, "utf8") : await readFile(input, "utf8");
    const result = direction === "unity-to-unreal" ? `${JSON.stringify(unityToUnrealLayout(text), null, 2)}\n` : unrealToUnityLayout(JSON.parse(text.replace(/^\uFEFF/, "")));
    process.stdout.write(result);
  } catch (error) {
    console.error(`Layout translation failed / המרת הסצנה נכשלה: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
