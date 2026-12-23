import { modelTurnFor } from "../conversations.js";
import type { FastifyInstance } from "fastify";
import { randomInt } from "node:crypto";
import { ChatRequestSchema, ImageRequestSchema, cleanRunChoice, features } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { FORWARDED_HEADER, choiceNote, heavyRefusal, mayRunHere, runImagesOnPeer } from "../heavy-route.js";
import { IMAGE_JOB_HEADER, ImageProgress, imageJobKey } from "../image-progress.js";
import { startSSE } from "../sse.js";

/**
 * Generation routes: streamed chat, images, and serving the assets they
 * produce.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function generateRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  /**
   * Streams a chat completion as Server-Sent Events. Each event is a
   * `ChatStreamEvent` JSON object (`delta`, then `done` or `error`).
   */
  app.post("/api/chat", async (req, reply) => {
    const parsed = ChatRequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message });
    const { modelId, ...rest } = parsed.data;

    let target;
    try {
      target = s.registry.resolve(modelId);
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
    if (!target.provider.chat) return reply.code(400).send({ error: `${modelId} is not a chat model` });

    const sse = startSSE(req, reply);
    try {
      for await (const event of target.provider.chat({ providerModelId: target.providerModelId, ...rest }, sse.closed)) {
        sse.send(event);
      }
    } catch (err) {
      if (!sse.closed.aborted) sse.send({ type: "error", message: err instanceof Error ? err.message : String(err) });
    } finally {
      sse.end();
    }
  });

  if (features.images) {
    /** LoRAs for the local image engine: name them in a prompt as `<lora:name:weight>`. */
    app.get("/api/loras", async () => ({ dir: s.sd.loraDir, loras: await s.sd.loras() }));
    app.delete<{ Params: { name: string } }>("/api/loras/:name", async (req, reply) =>
      (await s.sd.removeLora(req.params.name)) ? { ok: true } : reply.code(404).send({ error: "No such LoRA" }),
    );

    /** Making images larger (batch tools): status, setup, and one image at a time. */
    app.get("/api/images/upscale", async () => s.sd.upscaleStatus());
    app.post("/api/images/upscale/setup", async (_req, reply) => {
      void s.sd.prepareUpscaler().catch(() => undefined);
      return reply.code(202).send({ ok: true });
    });
    app.addContentTypeParser(["image/png"], { parseAs: "buffer", bodyLimit: 40 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    app.post("/api/images/upscale", async (req, reply) => {
      const png = req.body as Buffer;
      if (!Buffer.isBuffer(png) || png.subarray(1, 4).toString() !== "PNG") return reply.code(400).send({ error: "Send a PNG image as image/png." });
      if (!(await s.sd.upscaleStatus()).ready) return reply.code(409).send({ error: "needs-setup", code: "needs-setup" });
      const ac = new AbortController();
      reply.raw.on("close", () => !reply.raw.writableFinished && ac.abort());
      try {
        return reply.type("image/png").send(await s.sd.upscale(png, ac.signal));
      } catch (err) {
        return reply.code(500).send({ error: (err as Error).message });
      }
    });

    /** Generates images and stores them as assets. */
    // The Images page's step progress (image-progress.ts): the page names its request with a key of its own and asks
    // here while it waits; an unknown key answers an empty object (not yet started, or done).
    const progress = new ImageProgress();
    app.get<{ Params: { key: string } }>("/api/images/progress/:key", async (req) => progress.get(req.params.key) ?? {});
    app.post("/api/images", { bodyLimit: 60 * 1024 * 1024 }, async (req, reply) => {
      const parsed = ImageRequestSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.message });
      const key = imageJobKey(req.headers[IMAGE_JOB_HEADER]);
      let finished = false;
      const report = key ? (p: Parameters<ImageProgress["set"]>[1]) => { if (!finished) progress.set(key, p); } : undefined;
      const { modelId: asked, seed, initImage, mask, ...rest } = parsed.data;
      // A request another computer sent on (heavy-route.ts) runs here or is refused, never sent on again; when its
      // model is not on this computer, this computer's own picture model draws it.
      const forwarded = req.headers[FORWARDED_HEADER] === "1";
      const known = (id: string) => { try { s.registry.resolve(id); return true; } catch { return false; } };
      const modelId = forwarded && !known(asked) && s.config.activeModels.image ? s.config.activeModels.image : asked;
      let note = "";
      const png = (b64?: string) => (b64 ? new Uint8Array(Buffer.from(b64.replace(/^data:[^,]+,/, ""), "base64")) : undefined);
      try {
        const { provider, providerModelId } = s.registry.resolve(modelId);
        if (!provider.generateImage) return reply.code(400).send({ error: `${modelId} is not an image model` });
        // The laptop guard (CH-15, heavy-route.ts): a local picture model never runs on a laptop on battery or a
        // computer short of graphics memory; the request (its starting picture and mask too) goes to the computer that
        // can carry it, or is refused.
        if (provider.location === "local") {
          // A picture asked for from a chat (`?conversation=`) follows that chat's computer choice; a refused choice is
          // said in the answer (`note`), never dropped silently. A forwarded request is never sent on, so no choice.
          const chat = (req.query as { conversation?: unknown } | undefined)?.conversation;
          const runOn = !forwarded && typeof chat === "string" ? cleanRunChoice(s.library.summary(chat)?.runOn) : undefined;
          const t = await s.devices.target({ kind: "image" }, runOn);
          const he = String(req.headers["accept-language"] ?? "").startsWith("he");
          note = choiceNote(t, he ? "he" : "en");
          const peer = !forwarded && t.target === "peer" && t.id ? s.devices.peer(t.id) : undefined;
          if (peer) {
            const ac = new AbortController();
            reply.raw.on("close", () => !reply.raw.writableFinished && ac.abort());
            const save = async (data: Uint8Array, mime: string, from: string) => (await s.assets.save(data, mime, { sourceModelId: `device:${from}` })).id;
            report?.({ device: peer.name, phase: "queued" });
            const ids = await runImagesOnPeer({ saveAsset: save }, peer, { ...parsed.data }, ac.signal, report && ((p) => report({ ...p, device: peer.name })), he ? "he" : "en");
            const assets = (await Promise.all(ids.map(async (id) => (await s.assets.get(id))?.asset))).filter((a) => !!a);
            return { assets, device: peer.name, ...(note ? { note } : {}) };
          }
          if (!mayRunHere(t)) {
            return reply.code(409).send({ error: [note, heavyRefusal({ ...t, target: "none" }, "image", he ? "he" : "en")].filter(Boolean).join(" "), code: "device-guard" });
          }
        }
        // Image models read English: a Hebrew (or other non-Latin) prompt is translated by the active chat model.
        if (/[\u0590-\u05FF\u0600-\u06FF\u0400-\u04FF]/.test(rest.prompt) && provider.id === "sdcpp" && s.config.activeModels.chat) {
          const lora = rest.prompt.match(/<lora:[^>]+>/g) ?? [];
          const r = await modelTurnFor(s.registry, s.config.activeModels.chat)(
            { messages: [{ role: "system", content: "Translate the user's picture request into a short English image prompt (subject, setting, style, lighting). Reply with the prompt only." }, { role: "user", content: rest.prompt.replace(/<lora:[^>]+>/g, "") }], tools: [] },
            AbortSignal.timeout(90_000),
            () => undefined,
          ).catch(() => undefined);
          const en = r?.text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim().replace(/^["'“]|["'”]$/g, "");
          if (en && /[a-z]/i.test(en)) rest.prompt = [en.slice(0, 600), ...lora].join(" ");
        }
        const init = png(initImage);
        const maskPng = init ? png(mask) : undefined;
        const files = await provider.generateImage({ providerModelId, seed: seed ?? randomInt(2 ** 31), ...rest, ...(init ? { initImage: init } : {}), ...(maskPng ? { mask: maskPng } : {}), ...(report ? { onProgress: report } : {}) });
        const assets = await Promise.all(
          files.map((f) => s.assets.save(f.data, f.mimeType, { sourceModelId: modelId, ...(f.meta ? { meta: f.meta } : {}) })),
        );
        return note ? { assets, note } : { assets };
      } catch (err) {
        return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
      } finally {
        finished = true;
        if (key) progress.done(key);
      }
    });
  }

  app.get<{ Params: { id: string } }>("/api/assets/:id", async (req, reply) => {
    const found = await s.assets.get(req.params.id);
    if (!found) return reply.code(404).send({ error: "Asset not found" });
    return reply.type(found.asset.mimeType).header("cache-control", "private, max-age=31536000, immutable").send(found.data);
  });
}
