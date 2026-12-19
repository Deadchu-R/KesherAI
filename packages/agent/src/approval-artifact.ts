/**
 * What an approval card shows about the file a step writes or runs (r-20261201-45): its SHA-256 and where it came
 * from, so the user approves these exact bytes and sees when they came from outside. A file a command runs (a script,
 * an installer) is hashed on disk; on Windows its Mark of the Web (the `Zone.Identifier` stream: zone 3 = the
 * internet, and the address it was downloaded from) is read as its provenance. A file the model writes is hashed from
 * the content it sends. The provenance is untrusted: it says where the bytes claim to come from, and is shown as such.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { ApprovalArtifact } from "@kesher/shared";
import { commandWords, splitCompound } from "./command-parse.js";

/** Files bigger than this are not hashed for a card (the step is still asked, without a digest). */
export const ARTIFACT_MAX_BYTES = 512 * 1024 * 1024;

/** File kinds a command runs as code (scripts, installers, programs, archives that install). */
const RUNNABLE = /\.(exe|msi|msix|appx|bat|cmd|ps1|vbs|js|mjs|cjs|ts|py|sh|bash|jar|appimage|deb|rpm|dmg|pkg|apk|run|bin)$/i;

/**
 * The files a command would run: every word of every part of the chain that names a runnable file kind (quotes taken
 * off), at most 3.
 *
 * @param command - The command line.
 * @returns The words, as written.
 */
export function runnableFiles(command: string): string[] {
  const out: string[] = [];
  for (const part of splitCompound(command)) {
    for (const w of commandWords(part)) {
      const word = w.replace(/^["']|["']$/g, "");
      if (RUNNABLE.test(word) && !/^[a-z]+:\/\//i.test(word) && !out.includes(word)) out.push(word);
      if (out.length >= 3) return out;
    }
  }
  return out;
}

/**
 * Reads Windows' Mark of the Web text: the zone and the addresses the file was downloaded from.
 *
 * @param text - The `Zone.Identifier` stream's text.
 * @returns `{ zone, url?, referrer? }`, or undefined when it has no zone.
 */
export function parseZoneIdentifier(text: string): { zone: number; url?: string; referrer?: string } | undefined {
  const get = (k: string) => new RegExp(`^${k}=(.*)$`, "mi").exec(text)?.[1]?.trim();
  const zone = Number(get("ZoneId"));
  if (!Number.isInteger(zone)) return undefined;
  const url = get("HostUrl"), referrer = get("ReferrerUrl");
  const ok = (u?: string) => (u && /^https?:\/\//i.test(u) ? u.slice(0, 500) : undefined);
  return { zone, ...(ok(url) ? { url: ok(url) } : {}), ...(ok(referrer) ? { referrer: ok(referrer) } : {}) };
}

/** SHA-256 of a file, streamed. */
async function hashFile(path: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest("hex");
}

/**
 * The artifact of a step that needs approval, or undefined when it has none (any other tool, a missing or too big
 * file). Never throws.
 *
 * @param name - The tool.
 * @param input - Its input.
 * @param folder - The folder it works in (relative paths are taken from here).
 * @param platform - `process.platform` (the Mark of the Web is read on Windows only).
 * @returns The artifact.
 */
export async function approvalArtifact(name: string, input: Record<string, unknown>, folder: string, platform: string = process.platform): Promise<ApprovalArtifact | undefined> {
  try {
    if (name === "write_file" && typeof input.content === "string" && typeof input.path === "string") {
      const bytes = Buffer.from(input.content, "utf8");
      return { path: input.path, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, source: "model" };
    }
    if (name !== "run_command" || typeof input.command !== "string") return undefined;
    for (const word of runnableFiles(input.command)) {
      const path = isAbsolute(word) ? word : resolve(folder, word);
      const st = await stat(path).catch(() => undefined);
      if (!st?.isFile() || st.size > ARTIFACT_MAX_BYTES) continue;
      const motw = platform === "win32" ? parseZoneIdentifier(await readFile(`${path}:Zone.Identifier`, "utf8").catch(() => "")) : undefined;
      const fromWeb = !!motw && motw.zone >= 3;
      return {
        path: word,
        sha256: await hashFile(path),
        bytes: st.size,
        source: fromWeb ? "download" : "local",
        ...(motw ? { zone: motw.zone } : {}),
        ...(motw?.url ? { url: motw.url } : {}),
        ...(motw?.referrer ? { referrer: motw.referrer } : {}),
      };
    }
  } catch { /* no digest: the card is still shown */ }
  return undefined;
}

/**
 * The lines the card adds under the step's preview: the digest, the size, and where the file claims to come from
 * (marked untrusted).
 *
 * @param a - The artifact.
 * @returns Text to append to the preview.
 */
export function artifactLines(a: ApprovalArtifact): string {
  const size = a.bytes >= 1024 * 1024 ? `${(a.bytes / 1024 / 1024).toFixed(1)} MB` : a.bytes >= 1024 ? `${(a.bytes / 1024).toFixed(1)} KB` : `${a.bytes} B`;
  const from = a.source === "model" ? "written by the model in this chat"
    : a.source === "download" ? `downloaded from the internet${a.url ? ` (${a.url})` : ""}${a.referrer ? `, via ${a.referrer}` : ""}: untrusted, check it before you approve`
    : a.zone !== undefined ? `on this computer (zone ${a.zone})` : "on this computer (no download mark)";
  return `\n\nFile: ${a.path} · ${size}\nSHA-256: ${a.sha256}\nComes from (as the file says; not verified): ${from}`;
}
