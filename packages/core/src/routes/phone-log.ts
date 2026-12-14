import type { FastifyInstance } from "fastify";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";

/** How many phone logs the computer keeps (the oldest go). */
export const PHONE_LOG_KEEP = 20;
/** The most text one phone log may hold. */
export const PHONE_LOG_MAX = 200_000;

/**
 * Takes personal data out of a phone log line, again on the computer (the phone already does it): e-mail addresses,
 * tokens and keys, a URL's query, user folders, long numbers (phone or card) and long secrets-looking strings.
 *
 * @param text - The log text.
 */
export function cleanPhoneLog(text: string): string {
  return String(text ?? "")
    .slice(0, PHONE_LOG_MAX)
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(/\b(Bearer|token|key|apikey|api_key|password|secret)([=: ]+)[^\s&"',]+/gi, "$1$2<hidden>")
    .replace(/(https?:\/\/[^\s?#"']+)\?[^\s"']*/g, "$1?<query>")
    .replace(/\b(?:sk|pk|ghp|gho|xox[abp]|AIza)[-_A-Za-z0-9]{12,}/g, "<key>")
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/gi, "<user folder>")
    .replace(/\/(home|Users)\/[^/\s]+/g, "/$1/<user>")
    .replace(/\+?\d[\d -]{8,}\d/g, "<number>")
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, "<long string>");
}

/**
 * The phone app's logs on the computer (Roee 14.12: logs from the phone, sent to the computer, so failures on the
 * phone can be read here):
 * - POST /api/phone/log `{ text, app?, device? }` → `{ ok, name }`, kept under the data folder's phone-logs (the last 20).
 * - GET /api/phone/logs → `{ logs: [{ name, size }] }`, and GET /api/phone/logs/:name → the text; only on this computer.
 *
 * @param app - The server.
 * @param s - Services (the data folder).
 */
export async function phoneLogRoutes(app: FastifyInstance, s: Pick<KesherServices, "paths">): Promise<void> {
  const dir = join(s.paths.root, "phone-logs");
  const names = async () => (await readdir(dir).catch(() => [] as string[])).filter((n) => /^phone-[\dT-]+\.txt$/.test(n)).sort();
  app.post<{ Body: { text?: unknown; app?: unknown; device?: unknown } }>("/api/phone/log", { bodyLimit: 1024 * 1024 }, async (req, reply) => {
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    if (!text.trim()) return reply.code(400).send({ error: "The log is empty." });
    const head = `app ${String(req.body?.app ?? "?").slice(0, 40)} · ${String(req.body?.device ?? "?").slice(0, 60)} · received ${new Date().toISOString()}\n`;
    await mkdir(dir, { recursive: true });
    const name = `phone-${new Date().toISOString().replace(/[:.]/g, "-").replace("Z", "")}.txt`;
    await writeFile(join(dir, name), cleanPhoneLog(head + text));
    const all = await names();
    for (const old of all.slice(0, Math.max(0, all.length - PHONE_LOG_KEEP))) await rm(join(dir, old), { force: true });
    return { ok: true, name };
  });
  app.get("/api/phone/logs", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on the computer that runs KesherAI." });
    const all = await names();
    return { logs: all.reverse().map((name) => ({ name })) };
  });
  app.get<{ Params: { name: string } }>("/api/phone/logs/:name", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on the computer that runs KesherAI." });
    if (!(await names()).includes(req.params.name)) return reply.code(404).send({ error: "No such log." });
    return reply.type("text/plain; charset=utf-8").send(await readFile(join(dir, req.params.name), "utf8"));
  });
}
