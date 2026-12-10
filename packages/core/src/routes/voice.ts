import type { FastifyInstance } from "fastify";
import { parseVoiceReply, shortSpoken, voiceSummaryPrompt, voiceTurnPrompt, VOICE_CUT_MAX, type AgentEvent } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { modelTurnFor } from "../conversations.js";
import { guestUntrusted } from "../shared-chat.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Ideas } from "../ideas.js";
import { IdeaAudio } from "../ideas-audio.js";
import { toWav, transcribeWith } from "../speech-tools.js";
import { ensureFfmpeg } from "../ffmpeg.js";
import { modelTurnFor as modelTurnForLocal } from "../model-turn.js";

/**
 * Voice mode's small local model (shared/voice-handoff.ts): it answers quick turns in one or two spoken sentences and
 * says when the chat's main model should do the work (the page then sends that as a normal message, so it shows in
 * the chat with its tool steps and approvals). The phone in remote uses the same routes: its audio is turned into
 * text on the PC (/api/speech/transcribe) and the voice model runs on the PC.
 *
 * Nothing here runs a tool or answers an approval. Without a small local model the routes answer 409 `{ fallback }`,
 * and the page sends every turn to the main model and reads its answer shortened.
 */
export function voiceRoutes(app: FastifyInstance, s: KesherServices): void {
  /** The voice model for a chat, or undefined for the fallback. */
  const modelOf = async (id: string) => {
    try {
      return await s.conversations.helpers.voiceModel(id);
    } catch {
      return undefined;
    }
  };

  // Which voice model this chat uses (asked when voice mode opens, so a model beside the chat's is loaded then).
  app.get<{ Params: { id: string } }>("/api/voice/:id/status", async (req) => {
    const m = await modelOf(req.params.id);
    return m ? { model: m.label, fallback: false } : { fallback: true };
  });

  // One quick turn: what to say, and the task for the main model when it hands off.
  app.post<{ Params: { id: string }; Body: { text?: string; working?: boolean; he?: boolean; cutOff?: string } }>("/api/voice/:id/turn", { bodyLimit: 32 * 1024 }, async (req, reply) => {
    const text = String(req.body?.text ?? "").trim().slice(0, 2000);
    if (!text) return reply.code(400).send({ error: "Say something first." });
    // An open chat's events come from memory; only a closed one is read from its file.
    const mem = s.library.summary(req.params.id) ? s.conversations.liveEvents(req.params.id) : undefined;
    const events: readonly AgentEvent[] | undefined = mem ?? (await s.library.getConversation(req.params.id))?.events;
    if (!events) return reply.code(404).send({ error: "Conversation not found" });
    const m = await modelOf(req.params.id);
    if (!m) return reply.code(409).send({ fallback: true, error: "No small voice model on this computer." });
    const he = req.body?.he === true;
    const recent = events
      .filter((e): e is typeof e & { type: "user" | "assistant"; text: string } => (e.type === "user" || e.type === "assistant") && typeof (e as { text?: unknown }).text === "string")
      .slice(-6)
      // A guest's message in a shared chat (shared-chat.ts) goes marked as untrusted, with its speaker.
      .map((e) => ({ role: e.type, text: (e.type === "user" && guestUntrusted(e.text)) || e.text }));
    try {
      const r = await modelTurnFor(s.registry, m.modelId)({ messages: [{ role: "user", content: voiceTurnPrompt({ text, recent, working: req.body?.working === true, he, ...(typeof req.body?.cutOff === "string" ? { cutOff: req.body.cutOff.slice(0, VOICE_CUT_MAX) } : {}) }) }], tools: [] }, AbortSignal.timeout(20_000), () => undefined);
      return { ...parseVoiceReply(r.text, he), model: m.label };
    } catch (err) {
      return reply.code(409).send({ fallback: true, error: (err as Error).message });
    }
  });

  /**
   * Offline-first wrist voice capture: the phone posts a raw PCM clip (base64) received from the watch via
   * DataClient transferFile. The clip is saved under the OS temp dir and queued into the local transcription
   * pipeline (Ideas.process) so the transcribed prompt enters KesherAI without cloud round-trips.
   */
   app.post<{ Body: { id?: string; data?: string } }>("/api/wear-voice", { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
   const data = typeof req.body?.data === "string" ? req.body.data : "";
   if (!data) return reply.code(400).send({ error: "Missing audio data." });
   const id = String(req.body?.id ?? Date.now()).replace(/[^a-zA-Z0-9_-]/g, "");
   const dir = join(tmpdir(), "kesher-wear-voice");
   mkdirSync(dir, { recursive: true });
   const file = join(dir, `${id}.pcm`);
   try {
   writeFileSync(file, Buffer.from(data, "base64"));
   } catch (err) {
   return reply.code(500).send({ error: (err as Error).message });
   }
   try {
   const root = join(s.paths.root, "ideas");
   const audio = new IdeaAudio(join(s.paths.root, "ideas-audio"));
   const policy = () => ({ mode: s.config.ideas.keepAudio, days: s.config.ideas.keepAudioDays, capBytes: Math.round(s.config.ideas.audioCapGb * 1024 ** 3) });
   const ideas = new Ideas(root, {
   audio,
   audioPolicy: policy,
   ask: async (system, user, signal) => {
   const chatId = s.config.activeModels.chat;
   if (!chatId) throw Object.assign(new Error("Choose a chat model first."), { statusCode: 409 });
   return (await modelTurnForLocal(s.registry, chatId)({ messages: [{ role: "system", content: system }, { role: "user", content: user }], tools: [] }, signal ?? AbortSignal.timeout(30 * 60_000), () => undefined)).text;
   },
   transcribe: async (f, lang, language) => {
   const ffmpeg = () => ensureFfmpeg({ dir: s.paths.engines, downloads: s.downloads });
   const wav = await toWav(f, ffmpeg);
   const r = await transcribeWith({ whisper: s.whisper, speech: () => s.config.speech, providers: () => s.config.providers, ffmpeg }, wav, ".wav", language ?? s.config.speech?.language ?? "auto", false, { hint: lang });
   return { text: r.text, ...(r.detected ? { language: r.detected.lang } : {}) };
   },
   projects: () => s.library.listProjects().map((p) => p.name),
    search: (q) => s.conversationSearch.search(q, 6, { forModel: true }),
    startResearch: async () => "",
    settle: async () => "done",
    saveNote: async () => "",
    addTask: async () => "",
    });
    await ideas.process(id, file, 1, undefined, { keepAudio: true });
   return { ok: true, file };
   } catch (err) {
   return reply.code(500).send({ error: (err as Error).message });
   }
   });

      // A finished main answer said in one or two sentences (the full answer stays on screen).
      app.post<{ Params: { id: string }; Body: { text?: string; he?: boolean } }>("/api/voice/:id/summary", { bodyLimit: 256 * 1024 }, async (req, reply) => {
    const text = String(req.body?.text ?? "").slice(0, 20_000);
    const he = req.body?.he === true;
    if (!text.trim()) return { say: "" };
    const m = await modelOf(req.params.id);
    if (!m) return reply.code(409).send({ fallback: true, say: shortSpoken(text, he) });
    try {
      const r = await modelTurnFor(s.registry, m.modelId)({ messages: [{ role: "user", content: voiceSummaryPrompt(text, he) }], tools: [] }, AbortSignal.timeout(20_000), () => undefined);
      return { say: shortSpoken(r.text, he) || shortSpoken(text, he) };
    } catch {
      return { say: shortSpoken(text, he) };
    }
  });
}
