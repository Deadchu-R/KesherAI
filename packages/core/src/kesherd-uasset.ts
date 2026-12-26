/**
 * The summary of an Unreal package (its main asset, class, kind and parent class) from kesherd's
 * `POST /v1/uasset-summary` (docs/KESHERD.md, K20). With `kesherd.enabled` off, kesherd not running, too old, too slow
 * or an odd answer, the TypeScript parser ({@link parseUassetHeader}, {@link uassetSummary}) answers as before.
 */
import { isKesherdUassetSummary } from "@kesher/shared";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";
import { parseUassetHeader, uassetSummary, type UassetSummary } from "./uasset.js";

/** How to reach kesherd, when the setting is on. */
export interface KesherdUassetOptions {
  /** `kesherd.enabled`; off makes no request. */
  enabled: boolean;
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: KesherdLink;
  /** fetch (a fake in tests). */
  fetch?: typeof fetch;
  /** How long to wait for kesherd (default 5 s). */
  timeoutMs?: number;
}

/** The most kesherd takes (its own cap). */
const MAX_BYTES = 4 * 1024 * 1024;

/**
 * Asks kesherd what a package is.
 *
 * @param bytes - The start of the package file.
 * @param fileName - The file's name without extension.
 * @param o - Whether and where kesherd runs.
 * @returns The summary in the TypeScript's shape (a missing text is left out); undefined when kesherd cannot answer.
 */
export async function askKesherdUassetSummary(bytes: Uint8Array, fileName: string | undefined, o: KesherdUassetOptions): Promise<UassetSummary | undefined> {
  if (!o.enabled || bytes.length === 0 || bytes.length > MAX_BYTES) return undefined;
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const query = fileName ? `?${new URLSearchParams({ name: fileName }).toString()}` : "";
    const r = await (o.fetch ?? fetch)(`${target.url}/v1/uasset-summary${query}`, {
      method: "POST",
      headers: { authorization: `Bearer ${target.token}`, "content-type": "application/octet-stream" },
      body: bytes as BodyInit,
      signal: AbortSignal.timeout(o.timeoutMs ?? 5_000),
    });
    if (!r.ok) {
      await r.body?.cancel();
      return undefined;
    }
    const body: unknown = await r.json();
    if (!isKesherdUassetSummary(body)) return undefined;
    return { ...(body.name ? { name: body.name } : {}), ...(body.className ? { className: body.className } : {}), ...(body.kind ? { kind: body.kind } : {}), ...(body.parent ? { parent: body.parent } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * The summary of a package: kesherd's when it answers, else the TypeScript parser's.
 *
 * @param bytes - The start of the package file.
 * @param fileName - The file's name without extension.
 * @param o - Whether and where kesherd runs.
 * @returns What the package is; empty when nothing could be read.
 */
export async function uassetSummaryOfBytes(bytes: Uint8Array, fileName: string | undefined, o: KesherdUassetOptions): Promise<UassetSummary> {
  return (await askKesherdUassetSummary(bytes, fileName, o)) ?? uassetSummary(parseUassetHeader(bytes), fileName);
}
