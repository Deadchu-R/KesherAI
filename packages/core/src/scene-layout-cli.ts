import { readFile } from "node:fs/promises";
import { unityToUnrealLayout, unrealToUnityLayout } from "./scene-layout.js";

const [direction, file, path, ...extra] = process.argv.slice(2);
const toUnreal = direction === "to-unreal" && path?.startsWith("/Game/");
const toUnity = direction === "to-unity" && path === undefined;
if (!file || (!toUnreal && !toUnity) || extra.length) {
  console.error("Usage / שימוש:\n  scene-layout-cli to-unreal <scene.unity> </Game/Maps/Level>\n  scene-layout-cli to-unity <level.json>");
  process.exitCode = 1;
} else {
  try {
    const text = await readFile(file, "utf8");
    if (toUnreal && path) {
      if (!/^\s*%YAML 1\.1\b/.test(text)) throw new Error("Expected Unity Force Text");
      console.log(JSON.stringify(unityToUnrealLayout(text, path), null, 2));
    } else {
      process.stdout.write(unrealToUnityLayout(JSON.parse(text)));
    }
  } catch {
    console.error("Could not translate the scene layout.\nלא ניתן להמיר את פריסת הסצנה.");
    process.exitCode = 1;
  }
}
