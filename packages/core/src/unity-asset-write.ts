/**
 * `unity_asset_write`: put a generated file into a Unity project's `Assets` folder with Unity closed (or open). Unity
 * only imports a file once it has a `.meta` beside it, and invents a random GUID when it makes that `.meta` itself, so
 * a prefab or material that points at the file by GUID would break whenever the project is re-imported. This writes the
 * file and a `.meta` whose GUID comes from the asset's path (the same path always gives the same GUID), plus a
 * `.meta` for each new folder, so results from ComfyUI or a chat land without the editor.
 *
 * Safety: only paths under `Assets/` inside the project, never `..`, never an existing file (a new name is chosen by
 * the caller), at most {@link MAX_ASSET_BYTES}, no link in the way, and an existing `.meta` is never replaced.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@kesher/agent";

/** The biggest file written. */
export const MAX_ASSET_BYTES = 16 * 1024 * 1024;

/**
 * The GUID Unity reads from a `.meta`: 32 lower-case hex characters taken from the asset's project path, so the same
 * path always gives the same GUID.
 *
 * @param assetPath - Project-relative path with `/` such as `Assets/Art/wall.png`.
 */
export function assetGuid(assetPath: string): string {
  return createHash("sha256").update(`kesherai:${assetPath.toLowerCase()}`).digest("hex").slice(0, 32);
}

/**
 * The text of a `.meta` for a file, with the importer that fits its extension (a folder has its own form).
 *
 * @param assetPath - Project-relative path with `/`.
 * @param isFolder - True for a folder's `.meta`.
 */
export function metaText(assetPath: string, isFolder = false): string {
  const head = `fileFormatVersion: 2\nguid: ${assetGuid(assetPath)}\n`;
  if (isFolder) return `${head}folderAsset: yes\nDefaultImporter:\n  externalObjects: {}\n  userData: \n  assetBundleName: \n  assetBundleVariant: \n`;
  const ext = (assetPath.split(".").pop() ?? "").toLowerCase();
  if (ext === "cs") return `${head}MonoImporter:\n  externalObjects: {}\n  serializedVersion: 2\n  defaultReferences: []\n  executionOrder: 0\n  icon: {instanceID: 0}\n  userData: \n  assetBundleName: \n  assetBundleVariant: \n`;
  if (ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "tga") return `${head}TextureImporter:\n  internalIDToNameTable: []\n  externalObjects: {}\n  serializedVersion: 12\n  userData: \n  assetBundleName: \n  assetBundleVariant: \n`;
  return `${head}DefaultImporter:\n  externalObjects: {}\n  userData: \n  assetBundleName: \n  assetBundleVariant: \n`;
}

/**
 * Checks a path and turns it into a full path inside the project.
 *
 * @param project - The Unity project folder.
 * @param file - The project path the caller gave (`Assets/...`; either slash).
 * @returns The project-relative path (with `/`) and the full path, or the reason it is refused.
 */
export function assetTarget(project: string, file: string): { rel: string; full: string } | { error: string } {
  const rel = file.trim().replace(/\\/g, "/");
  if (/^([a-z]:|\/)/i.test(rel) || rel.split("/").includes("..")) return { error: "Give the path inside the project (Assets/...), not an outside path." };
  if (!/^Assets\/[^/]/.test(rel) || rel.endsWith("/")) return { error: "Give a file path under Assets/, such as Assets/Art/wall.png." };
  if (/\.meta$/i.test(rel)) return { error: "The .meta is written by this tool; give the asset itself." };
  if (/[<>:"|?*]/.test(rel) || [...rel].some((c) => c.charCodeAt(0) < 32)) return { error: "That path has characters Unity or Windows do not accept." };
  const full = resolve(project, ...rel.split("/"));
  const back = relative(resolve(project), full);
  return back.startsWith("..") || back.split(sep).includes("..") ? { error: "That path leaves the project." } : { rel, full };
}

/** Whether something (even a link) is at the path. */
async function exists(path: string): Promise<boolean> {
  return !!(await lstat(path).catch(() => undefined));
}

/**
 * Writes the file and the `.meta` files that are missing.
 *
 * @param project - The Unity project folder.
 * @param file - The project path (`Assets/...`).
 * @param data - The file's bytes.
 * @returns A line for the model: what was written and the GUID, or why not.
 */
export async function writeUnityAsset(project: string, file: string, data: Buffer): Promise<string> {
  const t = assetTarget(project, file);
  if ("error" in t) return t.error;
  if (data.length > MAX_ASSET_BYTES) return `That file is ${Math.round(data.length / 1048576)} MB; only files up to ${MAX_ASSET_BYTES / 1048576} MB are written.`;
  if (await exists(t.full)) return `${t.rel} already exists; give a new name so nothing is overwritten.`;
  // Every folder from Assets down gets its own .meta when it is new; a link in the way stops the write.
  const parts = t.rel.split("/").slice(0, -1);
  let dir = resolve(project);
  let relDir = "";
  for (const part of parts) {
    dir = join(dir, part);
    relDir = relDir ? `${relDir}/${part}` : part;
    const st = await lstat(dir).catch(() => undefined);
    if (st && !st.isDirectory()) return `${relDir} is a link or a file, not a folder; nothing was written.`;
    if (!st) {
      await mkdir(dir);
      if (relDir !== "Assets") await writeFile(`${dir}.meta`, metaText(relDir, true), { flag: "wx" }).catch(() => undefined);
    }
  }
  await writeFile(t.full, data, { flag: "wx" });
  await writeFile(`${t.full}.meta`, metaText(t.rel), { flag: "wx" }).catch(() => undefined);
  return `Wrote ${t.rel} (${data.length} bytes) with a .meta, guid ${assetGuid(t.rel)}. Unity imports it the next time it is open.`;
}

/**
 * The `unity_asset_write` tool.
 *
 * @param project - The active Unity project folder.
 * @param need - Throws the "pick a project first" message when there is none.
 */
export function unityAssetWriteTools(project: () => string | undefined, need: () => void): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "unity_asset_write",
        description: "Write a new file (text or base64) into the Unity project's Assets folder with a .meta that has a stable GUID, so it works with Unity closed. Never overwrites. For scripts prefer unity_write_script.",
        inputSchema: {
          type: "object",
          properties: {
            file: { type: "string", description: "New project path such as Assets/Art/wall.png." },
            text: { type: "string", description: "The file's text (UTF-8)." },
            base64: { type: "string", description: "The file's bytes in base64, for a picture or other binary." },
          },
          required: ["file"],
        },
      },
      run: async (input) => {
        need();
        const file = typeof input.file === "string" ? input.file : "";
        const text = typeof input.text === "string" ? input.text : undefined;
        const b64 = typeof input.base64 === "string" ? input.base64 : undefined;
        if ((text === undefined) === (b64 === undefined)) return { output: "Give either text or base64, not both and not neither." };
        if (b64 !== undefined && (b64.length > MAX_ASSET_BYTES * 1.4 || !/^[A-Za-z0-9+/=\s]*$/.test(b64))) return { output: "That is not valid base64 or it is too big." };
        const data = text !== undefined ? Buffer.from(text, "utf8") : Buffer.from(b64!, "base64");
        return { output: await writeUnityAsset(project()!, file, data) };
      },
    },
  ];
}
