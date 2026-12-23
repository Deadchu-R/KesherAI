/**
 * Training models from KesherAI (moved out of server.ts, board t49): a picture LoRA through ComfyUI's training nodes
 * (training.ts), datasets from the user's chats and pages, and an experimental chat-model LoRA (chat-trainer.ts).
 */
import type { FastifyInstance } from "fastify";
import { slug, type Training } from "../training.js";
import { CHAT_BASES, type ChatTrainer } from "../chat-trainer.js";
import { KIND_SPECS, type RunKindId, type TrainingRunner } from "../training-runner.js";
import { join } from "node:path";

/**
 * Routes for training.
 *
 * @param app - Fastify instance.
 * @param d - The trainers, and the graphics card's memory in GB.
 */
export async function trainingRoutes(app: FastifyInstance, d: { training: Training; chatTrainer: ChatTrainer; vramGb: () => Promise<number>; runner: TrainingRunner; datasetDir: () => string; fast?: (url: string) => Promise<string | undefined> }): Promise<void> {
  // One training at a time on the graphics card, whichever of the three trainers runs it.
  const busy = () => d.chatTrainer.running() || d.training.list().some((j) => j.status === "running") || d.runner.list().some((j) => j.status === "running");
  const BUSY = "A training is already running; wait for it to finish or stop it.";
  // What each kind needs, whether this computer can train it now (and what blocks it), and the jobs of the generic runner.
  app.get("/api/training/catalog", async () => ({ kinds: await d.runner.catalog(), jobs: d.runner.list() }));
  // Body: { kind, name, dataset (a dataset name from /api/training/datasets), steps?, dryRun? }. A dry run answers with the plan and changes nothing.
  app.post<{ Body: { kind?: string; name?: string; dataset?: string; steps?: number; dryRun?: boolean } }>("/api/training/run", async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.kind !== "string" || !Object.hasOwn(KIND_SPECS, b.kind)) return reply.code(400).send({ error: "Unknown kind of training." });
    // A dataset is named, never a path: the name is made safe, so nothing outside the datasets folder can be asked for.
    if (b.dryRun !== true && busy()) return reply.code(400).send({ error: BUSY });
    try {
      return await d.runner.start({ kind: b.kind as RunKindId, name: String(b.name ?? ""), dataset: join(d.datasetDir(), `${slug(String(b.dataset ?? ""))}.jsonl`), ...(typeof b.steps === "number" && Number.isFinite(b.steps) ? { steps: b.steps } : {}), dryRun: b.dryRun === true });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.get("/api/training/chat", async () => ({ ...d.chatTrainer.status(), bases: CHAT_BASES, vramGb: await d.vramGb() }));
  app.post("/api/training/chat/install", async () => {
    void d.chatTrainer.install();
    return d.chatTrainer.status();
  });
  app.post<{ Body: { name?: string; dataset?: string; base?: string; steps?: number; rank?: number } }>("/api/training/chat", async (req, reply) => {
    const ds = (await d.training.datasets()).find((d) => d.name === req.body?.dataset);
    if (!ds) return reply.code(400).send({ error: "Choose a dataset." });
    if (busy()) return reply.code(400).send({ error: BUSY });
    try {
      await d.chatTrainer.train({ name: slug(String(req.body?.name ?? ds.name)), dataset: ds.file, base: String(req.body?.base ?? ""), ...(typeof req.body?.steps === "number" ? { steps: req.body.steps } : {}), ...(typeof req.body?.rank === "number" ? { rank: req.body.rank } : {}) });
      return d.chatTrainer.status();
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.get("/api/training/datasets", async (req, reply) => {
    // kesherd reads the same folder when it is on (kesherd-port.ts).
    const read = await d.fast?.(req.url);
    if (read !== undefined) return reply.type("application/json; charset=utf-8").send(read);
    return d.training.datasets();
  });
  app.post<{ Body: { name?: string; chats?: string[]; documents?: boolean } }>("/api/training/datasets", async (req, reply) => {
    try {
      return await d.training.buildChatDataset({ name: String(req.body?.name ?? "my-texts"), chats: Array.isArray(req.body?.chats) ? req.body.chats.filter((x) => typeof x === "string") : [], documents: req.body?.documents === true });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.get("/api/training", async () => ({ kinds: await d.training.kinds(), jobs: d.training.list() }));
  app.post<{ Body: { name?: string; trigger?: string; base?: string; steps?: number; rank?: number; images?: Array<{ data?: string; mimeType?: string }> } }>("/api/training/image-lora", { bodyLimit: 300 * 1024 * 1024 }, async (req, reply) => {
    const b = req.body ?? {};
    const images = (b.images ?? []).filter((i) => typeof i.data === "string" && /^image\/(png|jpeg|webp)$/.test(i.mimeType ?? "")).map((i) => ({ data: Buffer.from(i.data!, "base64"), mimeType: i.mimeType! }));
    if (busy()) return reply.code(400).send({ error: BUSY });
    try {
      return await d.training.startImageLora({ name: String(b.name ?? ""), trigger: String(b.trigger ?? ""), base: String(b.base ?? ""), images, ...(typeof b.steps === "number" ? { steps: b.steps } : {}), ...(typeof b.rank === "number" ? { rank: b.rank } : {}) });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.post("/api/training/stop", async () => {
    d.training.stop();
    d.runner.stop();
    d.chatTrainer.stop();
    return { ok: true };
  });
}
