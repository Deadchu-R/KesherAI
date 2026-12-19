/**
 * Which content store a model file belongs to. A hard link needs both names on one drive, so each models folder
 * KesherAI downloads into (the download folder, and the heavy-data drive's `models` folder) keeps its own store in a
 * `.store` folder inside it. Files elsewhere (ComfyUI's folders, an engine's archive) get none and stay plain files.
 */
import { join, normalize, sep } from "node:path";
import { ModelStore } from "@kesher/downloads";

/** The store folder's name inside a models folder. */
export const STORE_DIR = ".store";

const stores = new Map<string, ModelStore>();

/**
 * The content store for a download's destination.
 *
 * @param dest - The file's final path.
 * @param modelsDir - KesherAI's download folder.
 * @param heavyDir - The heavy-data folder, when one is set (its models go to `<heavy>/models`).
 * @returns The store of the models folder that holds `dest`, or undefined (not under one, or inside a store already).
 */
export function modelStoreFor(dest: string, modelsDir: string, heavyDir?: string): ModelStore | undefined {
  const d = normalize(dest);
  const roots = [modelsDir, ...(heavyDir ? [join(heavyDir, "models")] : [])].map((r) => normalize(r));
  // The longest root first: a heavy folder inside the download folder (or the other way) picks the nearer one.
  const root = roots.sort((a, b) => b.length - a.length).find((r) => d.startsWith(r + sep));
  if (!root || d.slice(root.length + 1).split(sep)[0] === STORE_DIR) return undefined;
  let s = stores.get(root);
  if (!s) stores.set(root, (s = new ModelStore(join(root, STORE_DIR))));
  return s;
}

/**
 * Frees the space of stored copies no model uses any more (after a model was deleted), in every known models folder.
 *
 * @param modelsDir - KesherAI's download folder.
 * @param heavyDir - The heavy-data folder, when one is set.
 * @returns Bytes freed.
 */
export async function pruneModelStores(modelsDir: string, heavyDir?: string): Promise<number> {
  let freed = 0;
  for (const r of [modelsDir, ...(heavyDir ? [join(heavyDir, "models")] : [])]) freed += await new ModelStore(join(r, STORE_DIR)).prune().catch(() => 0);
  return freed;
}
