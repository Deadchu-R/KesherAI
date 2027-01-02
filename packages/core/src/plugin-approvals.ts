/**
 * The approvals of plugins kesherd runs (docs/security/plugin-host.md): what the owner agreed to when turning each one
 * on. The app alone writes the file, at the data folder's root: outside every plugin's folder and data folder. It is
 * sealed with the system's protection where there is one, and then an unsealed file counts for nothing.
 */
import { readFile, rm } from "node:fs/promises";
import type { PluginApproval } from "./kesherd-plugins.js";
import { sealText, unsealText } from "./config.js";
import { writeFileSafe } from "./replace-file.js";

function isApproval(v: unknown): v is PluginApproval {
  const a = v as Partial<PluginApproval> | null;
  return typeof a?.fingerprint === "string" && Array.isArray(a.permissions) && a.permissions.every((p) => typeof p === "string");
}

/** The approvals in one file, by plugin id. */
export class PluginApprovals {
  private chain: Promise<unknown> = Promise.resolve();

  /** @param file - Where they are kept. */
  constructor(private readonly file: string) {}

  /**
   * The approval of a plugin; none when it has none or the file cannot be trusted.
   *
   * @param id - The plugin.
   */
  async get(id: string): Promise<PluginApproval | undefined> {
    await this.chain;
    return (await this.read())?.get(id);
  }

  /**
   * Keeps or drops a plugin's approval.
   *
   * @param id - The plugin.
   * @param approval - What was agreed to; undefined drops it.
   */
  set(id: string, approval: PluginApproval | undefined): Promise<void> {
    const write = this.chain.then(async () => {
      const saved = await this.read();
      // What cannot be read now might be readable later, with the approval still in it: dropping drops the file.
      if (!saved && !approval) return rm(this.file, { force: true });
      const all = saved ?? new Map<string, PluginApproval>();
      if (!approval && !all.has(id)) return;
      if (approval) all.set(id, approval);
      else all.delete(id);
      await writeFileSafe(this.file, sealText(JSON.stringify(Object.fromEntries(all))));
    });
    this.chain = write.catch(() => undefined);
    return write;
  }

  /** What the file holds; undefined when there is one that cannot be trusted or read. */
  private async read(): Promise<Map<string, PluginApproval> | undefined> {
    try {
      const saved = await readFile(this.file, "utf8");
      // With the system's protection on, only what was sealed by it is read.
      if (sealText("x") !== "x" && unsealText(saved) === saved) return undefined;
      const all = JSON.parse(unsealText(saved) ?? "") as Record<string, unknown>;
      return new Map(Object.entries(all).filter((e): e is [string, PluginApproval] => isApproval(e[1])));
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "ENOENT" ? new Map() : undefined;
    }
  }
}
