import type { FastifyInstance } from "fastify";
import { homedir, userInfo } from "node:os";
import { parseTailnet, privacyModeOf } from "@kesher/shared";
import { setOwnTailnet } from "@kesher/providers";
import type { KesherServices } from "../services.js";
import { checkText, setPrivacyGuard } from "../privacy-guard.js";
import { codeFolderAnswer, codeFolderKey, codeMayTrain } from "../code-consent.js";
import { isTsNetUrl } from "../config.js";
import { askKesherdFor, kesherdOr, sendFromKesherd } from "../kesherd-port.js";

/** This computer's user name (empty when the system cannot say). */
function osUser(): string | undefined {
  try {
    return userInfo().username || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Cleans the "never send" list from a request: trimmed lines of 2–200 characters, no duplicates, at most 200.
 *
 * @param v - The list as sent (an array of strings).
 */
export function cleanNeverSend(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    const t = typeof x === "string" ? x.trim() : "";
    if (t.length >= 2 && t.length <= 200 && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
    if (out.length >= 200) break;
  }
  return out;
}

/**
 * Settings › Privacy and the chat's check before sending (privacy-guard.ts). Both work from the phone too: no mode
 * turns the guard off, so changing it from a paired phone cannot open a leak. This computer's user name and home
 * folder stay on the server (never in an answer).
 *
 * @param app - The server.
 * @param s - The services.
 */
export function privacyRoutes(app: FastifyInstance, s: KesherServices): void {
  const user = osUser();
  const home = homedir();
  setPrivacyGuard(() => ({ mode: privacyModeOf(s.config.privacy?.mode), neverSend: s.config.privacy?.neverSend ?? [], ...(user ? { username: user } : {}), home, codeMayTrain: (folder, modelId, unattended) => codeMayTrain(s.config, folder, modelId, unattended) }));

  // The question at the folder pickers (computer and phone): may this folder's code go to services that train on it?
  const folderOf = (v: unknown): string => (typeof v === "string" && v.length <= 1000 ? v.trim() : "");
  const codeState = (folder: string) => ({ everywhere: s.config.privacy?.codeToTraining === true, answer: codeFolderAnswer(s.config, folder) ?? null });
  app.get<{ Querystring: { folder?: string } }>("/api/privacy/code-folder", async (req, reply) => {
    const folder = folderOf(req.query.folder);
    return folder ? codeState(folder) : reply.code(400).send({ error: "A folder is needed." });
  });
  app.put<{ Body: { folder?: unknown; allow?: unknown } }>("/api/privacy/code-folder", async (req, reply) => {
    const folder = folderOf(req.body?.folder);
    if (!folder || typeof req.body?.allow !== "boolean") return reply.code(400).send({ error: "A folder and allow (true or false) are needed." });
    s.config.privacy = { ...s.config.privacy, codeFolders: { ...s.config.privacy.codeFolders, [codeFolderKey(folder)]: req.body.allow } };
    await s.saveConfig();
    return codeState(folder);
  });

  app.get("/api/privacy", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/privacy", reply), reply, () => ({ mode: privacyModeOf(s.config.privacy?.mode), neverSend: s.config.privacy?.neverSend ?? [] })));
  app.put<{ Body: { mode?: unknown; neverSend?: unknown } }>("/api/privacy", async (req) => {
    const b = req.body ?? {};
    const was = s.config.privacy;
    s.config.privacy = { ...was, mode: b.mode === undefined ? privacyModeOf(was.mode) : privacyModeOf(b.mode), neverSend: b.neverSend === undefined ? was.neverSend : cleanNeverSend(b.neverSend) };
    await s.saveConfig();
    return s.config.privacy;
  });

  // Settings › Privacy "My Tailscale network" (also the phone and the `own_network` chat surface): which `*.ts.net`
  // machines are the user's own. Only a valid tailnet name (or empty, to clear) is saved.
  app.get("/api/own-network", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/own-network", reply), reply, () => ({ tailnet: s.config.privacy?.ownTailnet ?? "" })));
  app.put<{ Body: { tailnet?: unknown } }>("/api/own-network", async (req, reply) => {
    const tailnet = typeof req.body?.tailnet === "string" ? parseTailnet(req.body.tailnet) : null;
    if (tailnet === null) return reply.code(400).send({ error: "Not a tailnet name: type it like tail1234 or tail1234.ts.net." });
    const was = s.config.privacy;
    s.config.privacy = { ...was, ownTailnet: tailnet || undefined };
    setOwnTailnet(tailnet);
    await s.saveConfig();
    // Connections with no saved location on a `*.ts.net` address are made again, so "server" / "cloud" follows at once.
    for (const { config } of s.registry.list()) {
      if (config.type === "openai-compatible" && config.location === undefined && config.baseUrl && isTsNetUrl(config.baseUrl)) {
        try {
          s.registry.add(config);
        } catch {
          // Leave it as it was; the next start reads the setting.
        }
      }
    }
    return { tailnet };
  });

  // The chat asks before sending to a model that may train: what the message holds, and its hidden form.
  app.post<{ Body: { modelId?: unknown; text?: unknown } }>("/api/privacy/check", async (req, reply) => {
    const modelId = typeof req.body?.modelId === "string" ? req.body.modelId.slice(0, 300) : "";
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    if (!modelId || text.length > 400_000) return reply.code(400).send({ error: "A model id and a text of at most 400,000 characters are needed." });
    return checkText(modelId, text);
  });
}
