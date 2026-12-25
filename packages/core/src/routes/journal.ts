import { askKesherdFor } from "../kesherd-port.js";
import type { JournalHit } from "../journal.js";
import { buildRecording, keepRecordingPiece, recordingDir, recordingResponse } from "../meeting-recording.js";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import type { MeetingSegment } from "../journal.js";
import { keepCallPiece, separateSpeakers } from "../meeting-speakers.js";
import { meetingAudioDir } from "../speakers.js";
import { pickLanguage, transcribeWith } from "../speech-tools.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import type { ActionItem, Capture, CaptureReader, Entity, JournalSettings } from "../journal.js";

/**
 * "My day" (the journal): settings, the day, replay pictures, reflect,
 * entities, actions and search. It stays on this computer: the phone sees it only when the user allowed that on
 * the computer (settings are only changed here), and can always pause it.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function journalRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const local = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isLocalRequest(req) && !(await s.journal.phoneAllowed())) return reply.code(403).send({ error: "Your day's journal is only available on the computer it records, unless you allow the phone there.", code: "phone-off" });
  };
  const onlyHere = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "The journal's settings are changed on the computer it records." });
  };
  const opts = { preHandler: local };
  // kesherd reads the days' captures when it is on (docs/KESHERD.md, "The lists and totals").
  const captures: CaptureReader = async (days, text) => {
    const found = await askKesherdFor("/api/journal/captures", s, undefined, { method: "POST", body: { days, text } }, 11_000);
    return found === undefined ? undefined : (JSON.parse(found) as { days: Capture[][] }).days;
  };

  app.get("/api/journal", opts, async () => s.journal.info());
  app.put<{ Body: Partial<JournalSettings> }>("/api/journal/settings", { preHandler: onlyHere }, async (req) => s.journal.update(req.body ?? {}));
  // Pausing only adds privacy: the phone can always do it (resuming, only where the phone may see the day).
  app.post<{ Body: { minutes?: number } }>("/api/journal/pause", async (req, reply) => {
    const m = Number(req.body?.minutes ?? 30);
    if (!(m > 0) && !isLocalRequest(req) && !(await s.journal.phoneAllowed())) return reply.code(403).send({ error: "Resume it on the computer." });
    const st = await s.journal.update({ pausedUntil: m > 0 ? Date.now() + Math.min(m, 7 * 24 * 60) * 60_000 : 0 });
    return isLocalRequest(req) || (await s.journal.phoneAllowed()) ? st : { pausedUntil: st.pausedUntil };
  });
  app.post<{ Body: { minutes?: number } }>("/api/journal/forget-recent", opts, async (req) => ({ removed: await s.journal.forgetRecent(Math.min(24 * 60, Math.max(1, Number(req.body?.minutes ?? 15)))) }));

  app.get<{ Params: { day: string } }>("/api/journal/day/:day", opts, async (req) => s.journal.day(req.params.day, captures));
  app.delete<{ Params: { day: string } }>("/api/journal/day/:day", opts, async (req) => {
    await s.journal.forgetDay(req.params.day);
    return { ok: true };
  });
  app.post<{ Params: { day: string }; Body: { all?: boolean } }>("/api/journal/day/:day/summarize", opts, async (req) => s.journal.summarize(req.params.day, !!req.body?.all));
  app.get<{ Params: { day: string } }>("/api/journal/week/:day", opts, async (req) => s.journal.week(req.params.day, captures));
  app.get<{ Params: { day: string; file: string } }>("/api/journal/frame/:day/:file", opts, async (req, reply) => {
    const img = await s.journal.frame(req.params.day, req.params.file);
    if (!img) return reply.code(404).send({ error: "This picture is no longer kept." });
    const png = img[0] === 0x89 && img[1] === 0x50;
    return reply.type(png ? "image/png" : "image/jpeg").header("cache-control", "private, max-age=86400").send(img);
  });

  // Meetings: the app records the call (microphone + the call's sound), sends each half-minute piece to
  // /api/speech/transcribe, and adds the text here; at the end the model writes it up.
  app.post<{ Body: { title?: string } }>("/api/journal/meetings", opts, async (req) => s.journal.startMeeting(String(req.body?.title ?? "")));
  app.get<{ Params: { day: string } }>("/api/journal/meetings/:day", opts, async (req, reply) => {
    const { day } = req.params;
    const found = /^\d{4}-\d{2}-\d{2}$/.test(day) ? await askKesherdFor(`/api/journal/meetings/${day}`, s) : undefined;
    return found === undefined ? s.journal.meetings(day) : reply.type("application/json; charset=utf-8").send(found);
  });
  app.post<{ Params: { day: string; id: string }; Body: { t?: number; text?: string; who?: string } }>("/api/journal/meetings/:day/:id/segment", opts, async (req, reply) => {
    try {
      const who = req.body?.who === "me" || req.body?.who === "others" ? req.body.who : undefined;
      const m = await s.journal.addSegment(req.params.day, req.params.id, Number(req.body?.t ?? Date.now()), String(req.body?.text ?? ""), who);
      return { segments: m.segments.length };
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
  });
  // A piece of audio (WAV): transcribed here; the call's pieces are kept until the write-up when
  // speaker separation is on, so the people on the call can be told apart.
  app.post<{ Params: { day: string; id: string }; Querystring: { t?: string; who?: string; app?: string } }>("/api/journal/meetings/:day/:id/audio", opts, async (req, reply) => {
    const wav = req.body as Buffer;
    if (!Buffer.isBuffer(wav) || wav.length < 1000) return reply.code(400).send({ error: "Send a WAV recording as audio/wav." });
    const m = await s.journal.meeting(req.params.day, req.params.id);
    if (!m) return reply.code(404).send({ error: "No such meeting." });
    const who = req.query.who === "me" || req.query.who === "others" ? req.query.who : undefined;
    const t = Number(req.query.t ?? Date.now());
    const local = await s.whisper.status();
    const usesLocal = s.config.speech.stt === "local" || (s.config.speech.stt === "auto" && local.engine && local.model);
    const separate = who === "others" && s.config.meetings.speakers && s.speakers.status().ready;
    try {
      let text: string;
      let parts: MeetingSegment["parts"];
      if (separate && usesLocal && local.engine && local.model) {
        parts = await s.whisper.transcribeParts(wav, await pickLanguage({ whisper: s.whisper, speech: () => s.config.speech, providers: () => s.config.providers }, wav, s.config.speech.language, req.query.app));
        text = parts.map((p) => p.text).join(" ");
      } else {
        if (usesLocal && (!local.engine || !local.model)) return reply.code(409).send({ error: "needs-setup", code: "needs-setup" });
        text = (await transcribeWith({ whisper: s.whisper, speech: () => s.config.speech, providers: () => s.config.providers }, wav, ".wav", s.config.speech.language, false, { hint: req.query.app })).text;
      }
      if (separate && text.trim()) await keepCallPiece(meetingAudioDir(join(s.paths.root, "journal"), m.id), t, wav);
      if (s.config.meetings.keepRecording) await keepRecordingPiece(recordingDir(join(s.paths.root, "journal"), m.id), t, who, wav);
      await s.journal.addSegment(req.params.day, req.params.id, t, text, who, parts);
      return { text };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  /** Speaker separation for meetings: on or off, and its one-time download. */
  app.get("/api/journal/speakers", opts, async () => ({ on: s.config.meetings.speakers, ...s.speakers.status() }));
  app.put<{ Body: { on?: boolean } }>("/api/journal/speakers", opts, async (req) => {
    s.config.meetings.speakers = req.body?.on !== false;
    await s.saveConfig();
    return { on: s.config.meetings.speakers, ...s.speakers.status() };
  });
  app.post("/api/journal/speakers/setup", opts, async (_req, reply) => {
    void s.speakers.prepare().catch(() => undefined);
    return reply.code(202).send({ ok: true });
  });

  app.post<{ Params: { day: string; id: string } }>("/api/journal/meetings/:day/:id/finish", opts, async (req, reply) => {
    try {
      const m = await s.journal.meeting(req.params.day, req.params.id);
      const dir = m && meetingAudioDir(join(s.paths.root, "journal"), m.id);
      if (m && dir && s.speakers.status().ready) {
        const others = await separateSpeakers(s.speakers, dir, m.segments.filter((x) => x.who === "others"), AbortSignal.timeout(3_600_000)).catch(() => undefined);
        if (others?.length) await s.journal.replaceOthers(req.params.day, req.params.id, others);
      }
      if (dir) await rm(dir, { recursive: true, force: true });
      // The kept recording: one file on the meeting's timeline, for playback with the transcript.
      const rec = m && (await buildRecording(recordingDir(join(s.paths.root, "journal"), m.id)).catch(() => undefined));
      if (rec) await s.journal.setRecording(req.params.day, req.params.id, rec);
      return await s.journal.finishMeeting(req.params.day, req.params.id);
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
  });
  /** The meeting's kept recording (Range requests work, so the player can jump). */
  app.get<{ Params: { day: string; id: string } }>("/api/journal/meetings/:day/:id/recording", opts, async (req, reply) => {
    const r = await recordingResponse(recordingDir(join(s.paths.root, "journal"), req.params.id), req.headers.range);
    if (!r) return reply.code(404).send({ error: "This meeting has no kept recording." });
    return reply.code(r.status).headers(r.headers).send(r.body);
  });
  /** Deletes only the recording (the transcript and write-up stay). */
  app.delete<{ Params: { day: string; id: string } }>("/api/journal/meetings/:day/:id/recording", opts, async (req) => {
    await rm(recordingDir(join(s.paths.root, "journal"), req.params.id), { recursive: true, force: true });
    await s.journal.setRecording(req.params.day, req.params.id, undefined).catch(() => undefined);
    return { ok: true };
  });
  /** Keep meeting recordings, and for how many days: `{ keep?, days? }` (1–3650). */
  app.put<{ Body: { keep?: boolean; days?: number } }>("/api/journal/recordings", opts, async (req, reply) => {
    const b = req.body ?? {};
    if (b.days !== undefined && !(Number.isInteger(b.days) && b.days >= 1 && b.days <= 3650)) return reply.code(400).send({ error: "Keep recordings 1 to 3650 days." });
    if (b.keep !== undefined) s.config.meetings.keepRecording = !!b.keep;
    if (b.days !== undefined) s.config.meetings.keepRecordingDays = b.days;
    await s.saveConfig();
    // A shorter time takes effect now, not at the next start.
    if (b.days !== undefined) void s.journal.cleanup().catch(() => undefined);
    return { keep: s.config.meetings.keepRecording, days: s.config.meetings.keepRecordingDays };
  });
  app.get("/api/journal/recordings", opts, async () => ({ keep: s.config.meetings.keepRecording, days: s.config.meetings.keepRecordingDays }));

  app.delete<{ Params: { day: string; id: string } }>("/api/journal/meetings/:day/:id", opts, async (req) => {
    await rm(recordingDir(join(s.paths.root, "journal"), req.params.id), { recursive: true, force: true });
    await rm(meetingAudioDir(join(s.paths.root, "journal"), req.params.id), { recursive: true, force: true });
    await s.journal.deleteMeeting(req.params.day, req.params.id).catch(() => undefined);
    return { ok: true };
  });

  app.get("/api/journal/actions", opts, async (_req, reply) => {
    const found = await askKesherdFor("/api/journal/actions", s);
    return found === undefined ? s.journal.openActions() : reply.type("application/json; charset=utf-8").send(found);
  });
  app.patch<{ Params: { day: string; id: string }; Body: { state: ActionItem["state"] } }>("/api/journal/actions/:day/:id", opts, async (req, reply) => {
    if (!["open", "done", "dismissed"].includes(req.body?.state)) return reply.code(400).send({ error: "state must be open, done or dismissed" });
    return s.journal.setAction(req.params.day, req.params.id, req.body.state);
  });

  app.get("/api/journal/entities", opts, async () => s.journal.listEntities());
  app.patch<{ Params: { id: string }; Body: { name?: string; kind?: Entity["kind"]; hidden?: boolean; parent?: string | null; merge?: string[] } }>("/api/journal/entities/:id", opts, async (req, reply) => {
    const e = await s.journal.editEntity(req.params.id, req.body ?? {});
    return e ?? reply.code(404).send({ error: "No such entity" });
  });

  /** Searches the journal and every saved conversation. */
  app.get<{ Querystring: { q?: string } }>("/api/journal/search", opts, async (req) => {
    const q = (req.query.q ?? "").trim();
    if (!q) return { journal: [], conversations: [] };
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const conversations: Array<{ id: string; title: string; snippet: string; updatedAt: string }> = [];
    // kesherd reads the chat files off the app's event loop when it is on (docs/KESHERD.md, "The lists and totals").
    const chats = s.library.listConversations();
    const text = await askKesherdFor("/api/journal/search", s, undefined, { method: "POST", body: { words, ids: chats.map((c) => c.id) } }, 11_000);
    if (text !== undefined) {
      const byId = new Map(chats.map((c) => [c.id, c]));
      for (const hit of (JSON.parse(text) as { conversations: Array<{ id: string; snippet: string }> }).conversations) {
        const c = byId.get(hit.id);
        if (c) conversations.push({ id: c.id, title: c.title, snippet: hit.snippet, updatedAt: c.updatedAt });
      }
    }
    for (const c of text === undefined ? chats : []) {
      if (conversations.length >= 30) break;
      const full = await s.library.getConversation(c.id);
      const body = `${c.title}\n${(full?.messages ?? []).map((m) => (typeof m.content === "string" ? m.content : "")).join("\n")}`;
      const low = body.toLowerCase();
      if (!words.every((w) => low.includes(w))) continue;
      const i = Math.max(0, low.indexOf(words[0]!) - 60);
      conversations.push({ id: c.id, title: c.title, snippet: (i ? "…" : "") + body.slice(i, i + 200).replace(/\s+/g, " "), updatedAt: c.updatedAt });
    }
    const journal = await s.journal.search(q, 60, async (ask) => {
      const found = await askKesherdFor("/api/journal/search/days", s, undefined, { method: "POST", body: ask }, 11_000);
      return found === undefined ? undefined : (JSON.parse(found) as { results: JournalHit[] }).results;
    });
    return { journal, conversations };
  });
}
