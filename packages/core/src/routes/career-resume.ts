import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { canonicalResumeSchema } from "@kesher/shared";
import type { FastifyInstance } from "fastify";
import { importResume } from "../career-import.js";
import { replaceFile, uniqueTmp } from "../replace-file.js";

const MAX_UPLOAD = 12 * 1024 * 1024;
const importErrors = new Set(["invalid-file", "no-pdf-text", "too-large", "no-linkedin-entries"]);
const revisionOf = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * Preview imports and save the reviewed JSON Resume to the server's local data folder.
 * @param app - The authenticated app API.
 * @param root - KesherAI data folder.
 */
export function careerResumeRoutes(app: FastifyInstance, root: string): void {
  const file = join(root, "canonical_cv.json");
  let writes = Promise.resolve();
  const read = async () => {
    const raw = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    return raw === undefined
      ? { resume: {}, revision: "" }
      : { resume: canonicalResumeSchema.parse(JSON.parse(raw)), revision: revisionOf(raw) };
  };

  app.get("/api/career/resume", async (_req, reply) => {
    reply.header("cache-control", "no-store");
    return read();
  });

  app.post<{ Body: { name?: unknown; data?: unknown } }>("/api/career/resume/import", { bodyLimit: Math.ceil(MAX_UPLOAD * 4 / 3) + 4096 }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const { name, data } = req.body ?? {};
    if (typeof name !== "string" || name.length > 255 || typeof data !== "string" || !data) {
      return reply.code(400).send({ code: "invalid-file" });
    }
    const extension = extname(name).toLowerCase();
    if (![".pdf", ".zip", ".csv"].includes(extension)) return reply.code(400).send({ code: "unsupported-file" });
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > MAX_UPLOAD) return reply.code(413).send({ code: "too-large" });
    if (!bytes.length) return reply.code(400).send({ code: "invalid-file" });
    try {
      const draft = await importResume(extension, name, bytes);
      if (!draft.entries.length) return reply.code(400).send({ code: "invalid-file" });
      return draft;
    } catch (error) {
      const code = error instanceof Error && importErrors.has(error.message) ? error.message : "invalid-file";
      return reply.code(400).send({ code });
    }
  });

  app.put<{ Body: { revision?: unknown; resume?: unknown } }>("/api/career/resume", { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const { revision, resume } = req.body ?? {};
    const parsed = canonicalResumeSchema.safeParse(resume);
    if (!parsed.success || typeof revision !== "string") return reply.code(400).send({ code: "invalid-profile" });
    const raw = JSON.stringify(parsed.data, null, 2) + "\n";
    const next = writes.then(async () => {
      const current = await read();
      if (current.revision !== revision) return reply.code(409).send({ code: "profile-conflict" });
      const tmp = uniqueTmp(file);
      try {
        await writeFile(tmp, raw, { mode: 0o600, flag: "wx" });
        await replaceFile(tmp, file);
      } finally {
        await rm(tmp, { force: true }).catch(() => undefined);
      }
      return reply.send({ resume: parsed.data, revision: revisionOf(raw) });
    });
    writes = next.then(() => undefined, () => undefined);
    return next;
  });
}
