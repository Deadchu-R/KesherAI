import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { startSSE } from "../sse.js";
import { streamTaskChat } from "../task-chat-stream.js";
import { isLocalRequest, pairedDeviceIdOf, pairedDeviceOf } from "../auth.js";
import { inboxRunId } from "../agent-activity.js";
import type { TaskEngine } from "../inbox-engine.js";
import type { KesherServices } from "../services.js";
import { etagMatches, lightTask, pageOf, searchGoalIds, summaryTask } from "../inbox-light.js";
import { InboxDeltas } from "../inbox-delta.js";
import { postMentionReply } from "../mention-reply.js";
import { cachedReading, SingleFlight } from "../single-flight.js";
import { validBranchName } from "../task-inbox.js";
import { inboxEta } from "../hub-connector.js";
import { decisionRefusal } from "../task-review.js";
import { rateWindow } from "../rate-window.js";
import { DIGEST_FILE } from "../inbox-digest.js";
import { usageQueryOf } from "../usage-log.js";
import { usageLogFromKesherd } from "../kesherd-usage-log.js";
import { inboxSettingsFromKesherd } from "../kesherd-inbox-settings.js";
import { askKesherdInboxEdit } from "../kesherd-inbox.js";
import { agentBoardOf, codexSettingsOf, CLAUDE_EFFORTS, CODEX_EFFORTS, isCodexModel, type CodexEffort, cleanAutonomousHours, localDayOf, inboxCounts, type CountPrompt, cardOfNote, cleanFailoverOrder, cleanStaleChain, DISPATCH_MODEL_PATTERN, dispatchConfigOf, parseTaskChatAsk, FAILOVER_DEFAULTS, FAILOVER_TARGETS, isClockTime, LEAD_ALERT_LIMITS, leadAlertSettings, leadMorningSettings, parseAssignTo, parseWorkList, type InboxTaskView } from "@kesher/shared";
import { workLineReader } from "../one-list-inputs.js";
import { promptOnlyRows, researchNumbers, type PromptInfo } from "../research-prompt-rows.js";

/**
 * The task inbox (inbox-runner.ts): the queue, a task's page, Run / Stop / Skip, answers to the PC's "Run this task
 * in Antigravity?" ask and to an agent's asked step, "+ Task", and Settings > Task inbox. Works the same from the phone
 * (remote): there Run answers the PC's ask, and only a request carrying a paired device's own key counts as an answer.
 * The project folder is chosen only on the computer.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 * @param inbox - The inbox.
 */
export async function taskInboxRoutes(app: FastifyInstance, s: KesherServices, inbox: TaskEngine, researchPrompts?: () => Promise<readonly CountPrompt[]>, promptRows?: () => Promise<readonly PromptInfo[]>): Promise<void> {
  const failed = (reply: FastifyReply, e: unknown) => {
    const code = (e as { code?: unknown }).code;
    return reply.code(typeof code === "number" && code >= 400 && code < 600 ? code : 400).send({ error: (e as Error).message });
  };
  /** The last list states, so a poll with `?since=` gets only the changed tasks (inbox-delta.ts). */
  const deltas = new InboxDeltas();
  /** The same for the summary list (`?fields=summary`): its own states, never mixed with the light ones. */
  const summaryDeltas = new InboxDeltas();
  /**
   * The inbox state, shared by the polls that overlap: the page, the phone, the lead bar and the connector each ask every
   * few seconds, and a slow state used to be redone for each of them while the last one still ran.
   */
  const stateFlight = new SingleFlight();
  const sharedState = (here: boolean, tz: number | undefined) => stateFlight.run(`${here}:${tz ?? ""}`, () => inbox.state(here, tz));
  /** The research prompts only feed the tab counts (a full prompt list is rebuilt on each read): at most every 5 s. */
  const countPrompts = researchPrompts ? cachedReading(() => researchPrompts().catch(() => [] as CountPrompt[]), 5000) : undefined;
  /** The reader's prompts as the list's research rows and numbers, read at most every 5 s too. */
  const readPrompts = promptRows ? cachedReading(() => promptRows().catch(() => [] as readonly PromptInfo[]), 5000) : undefined;
  /** Who answered, as verified: this computer, or the paired device whose key the request carried. */
  const verifiedBy = (req: FastifyRequest): string | undefined => (isLocalRequest(req) ? "pc" : pairedDeviceIdOf(req) ?? pairedDeviceOf(req));

  const workLines = workLineReader(() => inbox.workList());

  /** A task with the owner's name and note for its agent run (agent-labels.ts). */
  const labelled = <T extends InboxTaskView>(t: T): T => {
    const l = s.agentLabels?.get(inboxRunId(t.id));
    return l ? { ...t, label: l } : t;
  };

  /** The viewer's timezone offset from `?tz=` (minutes west of UTC, `Date.getTimezoneOffset()`), or undefined. */
  const tzOf = (req: FastifyRequest): number | undefined => {
    const q = (req.query as { tz?: unknown } | undefined)?.tz;
    const n = Number(q);
    return Number.isFinite(n) && Math.abs(n) <= 900 ? n : undefined;
  };

  /**
   * The inbox state with a LIGHT task list (inbox-light.ts; `?full=1` for the whole tasks). It carries an ETag: a poll
   * that sends `If-None-Match` and finds nothing new gets an empty 304. Every answer has `rev`; a poll with
   * `?since=<rev>` gets only the tasks changed since then (inbox-delta.ts).
   */
  app.get<{ Querystring: { full?: string; since?: string; fields?: string; limit?: string; offset?: string; status?: string } }>("/api/task-inbox", async (req, reply) => {
    const st = await sharedState(isLocalRequest(req), tzOf(req));
    const full = req.query.full === "1";
    // `?fields=summary` (2026-12-06): each task as small as a row needs (inbox-light.ts summaryTask); its own delta
    // states, so a summary `rev` changes exactly when a summary field does. Without it the answer is as before.
    const summary = !full && req.query.fields === "summary";
    const prompts = countPrompts ? await countPrompts() : [];
    const { tasks, ...rest } = st;
    // `?status=running,waiting`: only those tasks (the counts and estimates still cover all of them).
    const only = typeof req.query.status === "string" ? new Set(req.query.status.slice(0, 200).split(",")) : undefined;
    // `?limit=&offset=`: one page of the list, with `total`; a page is always whole (no `since`), a filtered list too.
    const cut = pageOf(only ? tasks.filter((t) => only.has(t.status)) : tasks, req.query.offset, req.query.limit);
    const page = only ? { ...cut, paged: true } : cut;
    const since = !full && !page.paged && typeof req.query.since === "string" && req.query.since.length <= 64 ? req.query.since : undefined;
    const readerRows = readPrompts ? await readPrompts() : [];
    const numbers = researchNumbers(readerRows);
    const research = promptOnlyRows(readerRows, new Set(tasks.map((t) => t.id)));
    const light = (t: (typeof tasks)[number]) => (full ? labelled(t) : summary ? summaryTask(labelled(t)) : lightTask(labelled(t)));
    const lineOf = workLines(tasks);
    const shape = (t: (typeof tasks)[number]) => {
      const workItem = lineOf(t);
      return { ...light(t), ...(numbers.has(t.id) ? { researchNo: numbers.get(t.id)! } : {}), ...(workItem ? { workItem } : {}) };
    };
    // Rounded to the minute, so polls within a minute get the same estimates (and the same ETag).
    const eta = inboxEta(tasks, Math.floor(Date.now() / 60_000) * 60_000, readerRows.map((p) => ({ ...(p.ref ? { ref: p.ref } : {}), deep: p.deep === true })), inbox.workItems?.now() ?? [], { ...(st.claude?.quota ? { quota: st.claude.quota } : {}), ...(st.claude?.cost ? { measuring: st.claude.cost } : {}), ...(st.settings?.claude ? { ceilings: { fiveHourMax: st.settings.claude.fiveHourMax, weekMax: st.settings.claude.weekMax } } : {}) });
    const head = { ...rest, eta, ...(research.length ? { research } : {}), counts: inboxCounts(tasks, prompts), ...(page.paged ? { total: page.total, offset: Math.max(0, Math.floor(Number(req.query.offset)) || 0) } : {}) };
    const ans = (summary ? summaryDeltas : deltas).answer(head, page.items.map(shape), since);
    if (ans.delta) return reply.header("cache-control", "no-store").type("application/json; charset=utf-8").send(ans.body);
    const etag = `W/"${full ? "f" : summary ? "s" : ""}${ans.rev}"`;
    reply.header("etag", etag).header("cache-control", "no-cache");
    if (etagMatches(req.headers["if-none-match"], etag)) return reply.code(304).send();
    return reply.type("application/json; charset=utf-8").send(ans.body);
  });

  /**
   * Search in the WHOLE goal (the summary list carries only its first 120 characters): `?q=` words, every one must be in
   * the goal. Answers only the matching task ids (at most 200), so the page adds them to its own title/status search.
   */
  app.get<{ Querystring: { q?: string } }>("/api/task-inbox/search", async (req, reply) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const { tasks } = await inbox.state(isLocalRequest(req), tzOf(req));
    return reply.header("cache-control", "no-store").send({ ids: searchGoalIds(tasks, q) });
  });

  /** The inbox digest (inbox-digest.ts): what finished, failed or waits per executor, and the quotas, written by the digest routine. */
  app.get("/api/task-inbox/digest", async (_req, reply) => {
    const text = await readFile(join(s.paths.root, DIGEST_FILE), "utf8").catch(() => "");
    return text ? reply.type("text/markdown; charset=utf-8").send(text) : reply.code(404).send({ error: "No digest yet: it is written by the digest routine (Routines page, Run now)." });
  });

  /** A task, with the dispatcher's preview (dispatch-score.ts): its top pick and why, so the choice can be checked on the PC. */
  app.get<{ Params: { id: string } }>("/api/task-inbox/tasks/:id", async (req, reply) => {
    try {
      const t = labelled(await inbox.task(req.params.id));
      const r = await inbox.dispatchPreview(req.params.id).catch(() => undefined);
      const top = r?.picks[0];
      return { ...t, ...(r ? { dispatch: { cls: r.cls, ...(top ? { top: top.executor, score: top.score, ...(top.model ? { model: top.model } : {}), reason: top.reason } : {}), picks: r.picks.length, excluded: r.excluded } } : {}) };
    } catch (e) {
      return failed(reply, e);
    }
  });

  /** The task's open pull request (one the autonomy loop opened and has not merged or closed), if it has one. */
  const openPrOf = async (taskId: string) => {
    const v = await s.autonomy?.view().catch(() => undefined);
    return v?.prs.find((p) => p.taskId === taskId && (p.stage === "needs-roee" || p.stage === "watching" || p.stage === "fixing"));
  };

  /**
   * The review pane (task-review.ts; WORK_LIST 04): the files an agent changed and the diff of its branch against its
   * base, capped, binary files listed only, no personal paths. Read only, so a paired phone may read it.
   */
  app.get<{ Params: { id: string } }>("/api/task-inbox/tasks/:id/review", async (req, reply) => {
    try {
      return await inbox.review(req.params.id, (await openPrOf(req.params.id))?.number);
    } catch (e) {
      return failed(reply, e);
    }
  });

  /**
   * The owner's answer in the review pane: `approve` (merges the task's open pull request, else marks it approved),
   * `reject` (closes the pull request, declines the task, keeps its branch for 14 days) or `changes` (body `note`: the task
   * goes back to its executor with the note). Only this computer or a paired phone's own key may answer, never silently:
   * a failed merge or close stops before the task changes.
   */
  app.post<{ Params: { id: string; decision: string }; Body: { note?: unknown } }>("/api/task-inbox/tasks/:id/review/:decision", async (req, reply) => {
    const by = verifiedBy(req);
    if (!by) return reply.code(403).send({ error: "Only your paired phone or this computer can answer a review." });
    const decision = ({ approve: "approved", reject: "rejected", changes: "changes" } as const)[req.params.decision as "approve" | "reject" | "changes"];
    if (!decision) return reply.code(400).send({ error: "Answer approve, reject or changes." });
    try {
      const id = req.params.id;
      const pr = decision === "changes" ? undefined : await openPrOf(id);
      // Checked first, so a refused answer never merges or closes anything.
      const t = await inbox.task(id);
      const why = decisionRefusal(t, decision);
      if (why) return reply.code(409).send({ error: why });
      if (pr && s.autonomy) await s.autonomy.act(pr.number, decision === "approved" ? "merge" : "close");
      await inbox.reviewDecide(id, decision, by, { note: req.body?.note, ...(pr ? { prNumber: pr.number } : {}) });
      return inbox.review(id);
    } catch (e) {
      return failed(reply, e);
    }
  });

  /** Why tasks fail (task-failure.ts): counts by side, code and executor for the last `days` days (7 by default, 1 to 90). */
  app.get<{ Querystring: { days?: string } }>("/api/task-inbox/failures", async (req) => inbox.failures(Math.min(90, Math.max(1, Math.round(Number(req.query.days)) || 7))));

  /**
   * "All agents in one place" (agent-board.ts): one status per task (working / waiting for you / done / failed / queued),
   * the counts, and the warnings for active tasks whose allowed paths overlap. Computed here because the summary list
   * leaves the paths out. Read only; the Tasks page strip and the chat card read it and act through the task's own routes.
   */
  app.get("/api/task-inbox/agent-board", async () => agentBoardOf(await inbox.list()));

  /** The dispatcher's run results (dispatch-runs.ts), summed per executor, model and task class. */
  app.get("/api/task-inbox/dispatch/stats", async () => ({ stats: await inbox.dispatchStats() }));
  /**
   * Measures a small CPU model as the dispatcher's helper (D3): 10 fixed sample tasks through it; ms per pick (p50/p95),
   * the engine's peak memory and how many answers parsed. `{model}`: a GGUF file name in the models folder.
   */
  app.post<{ Body: { model?: unknown } }>("/api/task-inbox/dispatch/measure", async (req, reply) => {
    const model = req.body?.model;
    if (typeof model !== "string" || !DISPATCH_MODEL_PATTERN.test(model)) return reply.code(400).send({ error: "model must be a GGUF file name from the models folder." });
    return inbox.dispatchMeasure(model).catch((e) => failed(reply, e));
  });
  /** The dispatcher's decision log (D6): the newest rows first, `?limit=` 1-1000 (default 100). */
  app.get<{ Querystring: { limit?: string } }>("/api/task-inbox/dispatch/log", async (req) => {
    const n = Number(req.query.limit ?? 100);
    return { rows: await inbox.dispatchLogRows(Number.isFinite(n) ? n : 100) };
  });

  /**
   * The dispatcher chat on the Tasks page (WORK_LIST D5): the hub's Task chat (hub-task-chat.ts) asked from KesherAI's
   * own page, here or on a paired phone over remote. Proposals only: nothing changes until the user presses Apply.
   */
  app.post("/api/task-inbox/chat", async (req, reply) => {
    const ask = parseTaskChatAsk(req.body);
    if (!ask) return reply.code(400).send({ error: "Write a message (or pick a proposal) first." });
    if (!s.hub) return reply.code(503).send({ error: "The task chat is not ready on this PC yet." });
    return s.hub.taskChat(ask);
  });

  /**
   * The lead chat "🧭 שיחת ניהול" (lead-chat.ts): the same ask and answer as the dispatcher chat above; each message is
   * routed to the task board, research, design, code (Claude Code only past the owner's Run and the quota guard) or the
   * Companion, and every change is a proposal the user confirms (and can undo) first.
   */
  app.post("/api/lead-chat", async (req, reply) => {
    const ask = parseTaskChatAsk(req.body);
    if (!ask) return reply.code(400).send({ error: "Write a message (or pick a proposal) first." });
    if (!s.hub) return reply.code(503).send({ error: "The lead chat is not ready on this PC yet." });
    return s.hub.leadChat(ask);
  });

  /**
   * The two chats above answered as a stream (task-chat-stream.ts): `{ partial }` events with the small CPU model's
   * reply so far (the page's "Writing…" bubble), then one `{ answer }` (the same as the plain route) or `{ error }`.
   * The checks answer as JSON before the stream starts. Works the same from a paired phone in remote. A page that
   * closes (or a phone that drops) aborts `sse.closed`, which stops the CPU model writing (no run to its token cap).
   */
  for (const [path, of] of [["/api/task-inbox/chat/stream", "taskChat"], ["/api/lead-chat/stream", "leadChat"]] as const) {
    app.post(path, async (req, reply) => {
      const ask = parseTaskChatAsk(req.body);
      if (!ask) return reply.code(400).send({ error: "Write a message (or pick a proposal) first." });
      const hub = s.hub;
      if (!hub) return reply.code(503).send({ error: "The chat is not ready on this PC yet." });
      const sse = startSSE(req, reply);
      await streamTaskChat(sse.send, (onPartial, signal) => hub[of](ask, onPartial, signal), { signal: sse.closed });
      sse.end();
    });
  }

  /**
   * The lead chat's live feed (Server-Sent Events, lead-feed.ts): each note the PC sends about a task as a status card
   * (`{ card }`), plus `{ tick }` when the page should read the board and the approvals again. A heartbeat keeps the
   * connection alive through remote; nothing is polled.
   */
  app.get("/api/lead-chat/live", async (req, reply) => {
    const sse = startSSE(req, reply);
    sse.send({ tick: Date.now() });
    const off = s.notifier.onNote((n) => {
      const card = cardOfNote({ title: n.title, body: n.body, ...(n.path ? { path: n.path } : {}), at: n.at, ...(n.progress ? { progress: n.progress } : {}) });
      if (card) sse.send({ card });
      sse.send({ tick: n.at });
    });
    const offChannel = s.leadInbox?.watch(() => sse.send({ channel: 1 }));
    const offMorning = s.leadMorning?.watch(() => sse.send({ morning: 1 }));
    const beat = setInterval(() => sse.send({ ping: 1 }), 25_000);
    sse.closed.addEventListener("abort", () => {
      off();
      offChannel?.();
      offMorning?.();
      clearInterval(beat);
    });
  });

  /** The lead chat's channel to Claude: what was sent "for Claude" and Claude's replies (lead-inbox.ts). */
  app.get("/api/lead-chat/channel", async () => s.leadInbox?.list() ?? []);
  /** The lead chat puts a request for Claude in the queue. Body: `{ kind, text }`. */
  app.post<{ Body: { kind?: string; text?: string } }>("/api/lead-chat/channel", async (req, reply) => {
    const text = String(req.body?.text ?? "").trim();
    if (!text || !s.leadInbox) return reply.code(400).send({ error: "Write what Claude should look at." });
    return s.leadInbox.send(String(req.body?.kind ?? "question"), text);
  });

  /**
   * The lead's morning pass (lead-morning.ts): the proposals waiting as approval cards, the owner's answer to one
   * (approve acts, reject and later are remembered) and "Check now". Each is its own call, no model, the same in remote.
   */
  app.get("/api/lead-chat/morning", async () => ({ proposals: s.leadMorning?.list() ?? [], remembered: s.leadMorning?.memorySize() ?? 0 }));
  app.post<{ Body: { id?: unknown; decision?: unknown } }>("/api/lead-chat/morning/decide", async (req, reply) => {
    const { id, decision } = req.body ?? {};
    if (typeof id !== "string" || id.length > 120 || (decision !== "approve" && decision !== "reject" && decision !== "later")) return reply.code(400).send({ error: "Pick a proposal and approve, reject or later." });
    try {
      if (!(await s.leadMorning?.decide(id, decision))) return reply.code(404).send({ error: "That proposal was already answered." });
      return { ok: true };
    } catch (e) {
      return failed(reply, e);
    }
  });
  app.post("/api/lead-chat/morning/run", async (_req, reply) => (s.leadMorning ? { proposals: await s.leadMorning.run().catch((e) => failed(reply, e)) } : reply.code(503).send({ error: "The lead is not ready on this PC yet." })));

  /** "Check now" / "Refresh now": `{ fresh: true }` also reads Antigravity's quota again (inbox-runner.ts sync). */
  app.post<{ Body: { fresh?: unknown } }>("/api/task-inbox/sync", async (req, reply) => {
    try {
      await inbox.sync({ fresh: req.body?.fresh === true });
      return { ok: true };
    } catch (e) {
      return failed(reply, e);
    }
  });

  app.post<{ Body: { title?: string; goal?: string; executor?: string; risk?: string; check?: string; acceptance?: string; kind?: string; priority?: string } }>("/api/task-inbox/tasks", async (req, reply) => {
    const b = req.body ?? {};
    return inbox.add({ title: String(b.title ?? ""), goal: String(b.goal ?? ""), ...(b.executor ? { executor: b.executor } : {}), ...(b.risk ? { risk: b.risk } : {}), ...(b.check ? { check: b.check } : {}), ...(b.acceptance ? { acceptance: b.acceptance } : {}), ...(b.kind ? { kind: b.kind } : {}), ...(b.priority ? { priority: String(b.priority) } : {}) }).catch((e) => failed(reply, e));
  });

  // Tasks > Gemini code (chat-code-view.ts): the lane's view and its actions. Every one is its own call (no model), and
  // they are the same on the phone in remote.
  app.get("/api/task-inbox/chat-code", async (_req, reply) => {
    reply.header("cache-control", "no-store");
    return inbox.chatCodeView();
  });
  const codeFields = (b: Record<string, unknown> | undefined) => ({
    title: String(b?.title ?? "").slice(0, 200),
    goal: String(b?.goal ?? "").slice(0, 6000),
    check: String(b?.check ?? "").slice(0, 300),
    paths: Array.isArray(b?.paths) ? b.paths.filter((p): p is string => typeof p === "string").slice(0, 20) : [],
    maxFiles: Math.round(Number(b?.maxFiles)) || 1,
    risk: String(b?.risk ?? "low"),
  });
  app.post<{ Body: Record<string, unknown> }>("/api/task-inbox/chat-code/check", async (req) => inbox.chatCodeCheck(codeFields(req.body)));
  // Same 30 per minute as the connector path, so a looping page or phone cannot fill the queue.
  const chatCodeRate = rateWindow(30, 60_000);
  app.post<{ Body: Record<string, unknown> }>("/api/task-inbox/chat-code/tasks", async (req, reply) => {
    if (!chatCodeRate.take()) return reply.code(429).send({ error: "Too many tasks added in a minute; try again shortly." });
    return inbox.chatCodeAdd(codeFields(req.body)).catch((e) => failed(reply, e));
  });
  app.post<{ Params: { id: string } }>("/api/task-inbox/chat-code/tasks/:id/release", async (req, reply) => inbox.chatCodeRelease(req.params.id).then(() => ({ ok: true }), (e) => failed(reply, e)));
  app.post<{ Params: { id: string } }>("/api/task-inbox/chat-code/tasks/:id/reoffer", async (req, reply) => inbox.chatCodeReoffer(req.params.id).then(() => ({ ok: true }), (e) => failed(reply, e)));

  /** A held task (made from the work list) becomes a normal waiting one. */
  app.post<{ Params: { id: string } }>("/api/task-inbox/tasks/:id/release", async (req, reply) => {
    if (!verifiedBy(req)) return reply.code(403).send({ error: "Only your paired phone or this computer can release a task." });
    return inbox.release(req.params.id).catch((e) => failed(reply, e));
  });

  /** Run on the PC itself. On the phone, Run is the answer to the PC's ask (`/run-answer`). */
  app.post<{ Params: { id: string } }>("/api/task-inbox/tasks/:id/run", async (req, reply) => inbox.run(req.params.id, { here: isLocalRequest(req) }).catch((e) => failed(reply, e)));

  /**
   * "Add to queue" / "Take out of the queue" (inbox-queue.ts): the tap is the user's own start for the task. From the
   * phone (remote) it counts with the paired device's own key.
   */
  app.post<{ Params: { id: string } }>("/api/task-inbox/tasks/:id/queue", async (req, reply) => {
    const by = verifiedBy(req);
    if (!by) return reply.code(403).send({ error: "Only your paired phone or this computer can queue a task." });
    return inbox.queueAdd(req.params.id, by).catch((e) => failed(reply, e));
  });
  app.post<{ Params: { id: string } }>("/api/task-inbox/tasks/:id/unqueue", async (req, reply) => inbox.queueRemove(req.params.id).catch((e) => failed(reply, e)));

  /** Asks again "Run this task in Antigravity?" (after the last ask expired or got "Not now"). */
  app.post<{ Params: { id: string } }>("/api/task-inbox/tasks/:id/ask", async (req, reply) => inbox.askRun(req.params.id).catch((e) => failed(reply, e)));

  /** The user's tap on the ask: Run or Not now. One answer, one task; nothing starts without a verified sender. */
  app.post<{ Body: { requestId?: string; decision?: string } }>("/api/task-inbox/run-answer", async (req, reply) => {
    const by = verifiedBy(req);
    if (!by) return reply.code(403).send({ error: "Only your paired phone or this computer can answer." });
    const requestId = String(req.body?.requestId ?? "");
    const d = req.body?.decision;
    const decision = d === "allow" || d === "skip" || d === "clear" ? d : "deny";
    try {
      // A chat agent's message to Antigravity, or an inbox task.
      if (await inbox.answerMessage(requestId, decision === "allow" ? "allow" : "deny", by)) return { ok: true };
      const t = await inbox.answerRun(requestId, decision, by);
      return t ?? reply.code(410).send({ error: "That ask has expired or was already answered. Ask again." });
    } catch (e) {
      return failed(reply, e);
    }
  });

  /** The owner's name and note for an inbox task's agent run (agent-labels.ts; empty fields clear them). */
  app.put<{ Params: { id: string }; Body: { name?: unknown; note?: unknown } }>("/api/task-inbox/tasks/:id/label", async (req, reply) => {
    const ok = await inbox.task(req.params.id).then(() => true, () => false);
    if (!ok || !s.agentLabels) return reply.code(404).send({ error: "No such task" });
    return { label: s.agentLabels.set(inboxRunId(req.params.id), { name: req.body?.name, note: req.body?.note }) };
  });
  /** The model an Antigravity task runs on (one of the state's `models`; "" = the default for its kind). */
  app.put<{ Params: { id: string }; Body: { model?: unknown } }>("/api/task-inbox/tasks/:id/model", async (req, reply) => {
    const model = typeof req.body?.model === "string" ? req.body.model.slice(0, 80) : "";
    return inbox.setModel(req.params.id, model).catch((e) => failed(reply, e));
  });
  /** "Only this executor" on or off (the failover never moves a task that has it). */
  // Sensitive / clean labels worked out again for every task (the chat card's "Check again"); labels only, nothing moves.
  app.post("/api/task-inbox/sensitivity/recheck", async (_req, reply) => inbox.recheckSensitivity().catch((e) => failed(reply, e)));
  // With kesherd on it writes these two edits (kesherd-inbox.ts); the runner takes the change before the answer.
  app.put<{ Params: { id: string }; Body: { category?: unknown } }>("/api/task-inbox/tasks/:id/category", async (req, reply) => {
    const category = String(req.body?.category ?? "");
    const written = await askKesherdInboxEdit(req.params.id, { category }, s);
    if (!written) return inbox.setCategory(req.params.id, category).catch((e) => failed(reply, e));
    // The state also works the dispatcher's line order out again, as setCategory does.
    await inbox.state(isLocalRequest(req)).catch(() => undefined);
    return written;
  });
  // What the task may change: only on this computer or a paired device (it is what a run is allowed to touch).
  app.put<{ Params: { id: string }; Body: { paths?: unknown } }>("/api/task-inbox/tasks/:id/paths", async (req, reply) => {
    if (!verifiedBy(req)) return reply.code(403).send({ error: "Only on this computer or a paired device." });
    return inbox.setAllowedPaths(req.params.id, req.body?.paths).catch((e) => failed(reply, e));
  });
  app.put<{ Params: { id: string }; Body: { on?: unknown } }>("/api/task-inbox/tasks/:id/only-this", async (req, reply) => {
    const on = req.body?.on === true;
    const written = await askKesherdInboxEdit(req.params.id, { on }, s);
    if (!written) return inbox.setOnlyThis(req.params.id, on).catch((e) => failed(reply, e));
    await inbox.task(req.params.id).catch(() => undefined);
    return written;
  });
  // Settings › Connections › Claude Code: check the install and the login again (Claude Code's own `auth status`).
  app.post("/api/task-inbox/claude/check", async (_req, reply) => (await inbox.claudeCheckNow()) ?? reply.code(404).send({ error: "Claude Code is not available here." }));
  // Settings › Task inbox › Codex: check the install and the sign-in again (`codex login status`; the login is never read).
  app.post("/api/task-inbox/codex/check", async (_req, reply) => (await inbox.codexCheckNow()) ?? reply.code(404).send({ error: "Codex is not available here." }));
  app.post<{ Params: { id: string } }>("/api/task-inbox/tasks/:id/stop", async (req) => ({ stopped: await inbox.stop(req.params.id) }));
  // "Already built": the feature is found in the code; the task ends as done with an optional commit or file note.
  app.post<{ Params: { id: string }; Body: { note?: unknown } }>("/api/task-inbox/tasks/:id/built", async (req, reply) => inbox.markBuilt(req.params.id, typeof req.body?.note === "string" ? req.body.note : undefined).catch((e) => failed(reply, e)));
  app.post<{ Params: { id: string } }>("/api/task-inbox/tasks/:id/skip", async (req, reply) => inbox.skip(req.params.id).catch((e) => failed(reply, e)));
  app.post<{ Params: { id: string }; Body: { to?: string } }>("/api/task-inbox/tasks/:id/reassign", async (req, reply) => {
    const ALL = ["local", "opus", "antigravity", "gemini", "opencode", "ghostcli", "gemini-code", "claude", "codex"] as const;
    const to = ALL.find((x) => x === req.body?.to);
    if (!to) return reply.code(400).send({ error: `to is ${ALL.join(", ")}.` });
    return inbox.reassign(req.params.id, to).catch((e) => failed(reply, e));
  });

  /** Claude's work list (docs/WORK_LIST.md on the inbox branch's project), its open items, for "Send to an agent". */
  app.get("/api/task-inbox/work-list", async () => {
    const text = await inbox.workList().catch(() => undefined);
    return { items: text === undefined ? [] : parseWorkList(text).filter((i) => i.status !== "done").slice(0, 200) };
  });

  /**
   * "Who does it": gives an inbox task (`:id`) or a work-list item (`w-…`) to another executor (task-assign.ts). A
   * running or finished task answers with a question (`ask`) until the user's yes comes back as `confirm`.
   */
  app.post<{ Params: { id: string }; Body: { to?: unknown; confirm?: unknown } }>("/api/task-inbox/assign/:id", async (req, reply) => {
    const to = parseAssignTo(req.body?.to);
    if (!to || !s.assignTask) return reply.code(400).send({ error: "Pick who does it." });
    if (!/^[\w-]{1,64}$/.test(req.params.id)) return reply.code(400).send({ error: "Bad task id." });
    return s.assignTask(req.params.id, to, req.body?.confirm === true);
  });

  /**
   * Allow once or deny an agent's step that the policy asked about; `allow-always` / `deny-always` also remember the
   * step's kind (the Always-allow or Blocked tier); `edit` with `edited` runs the owner's changed command instead (see
   * TaskInbox.editStep). Anything else counts as deny.
   */
  app.post<{ Params: { id: string }; Body: { requestId?: string; decision?: string; edited?: unknown } }>("/api/task-inbox/tasks/:id/answer", async (req, reply) => {
    if (!verifiedBy(req)) return reply.code(403).send({ error: "Only your paired phone or this computer can answer." });
    const d = req.body?.decision;
    // Edit: the owner's own command in place of the agent's, checked by the same policy before anything runs.
    if (d === "edit") {
      const r = await inbox.editStep(req.params.id, String(req.body?.requestId ?? ""), req.body?.edited).catch(() => ({ ok: false as const, code: 410, error: "That step is no longer waiting." }));
      return r.ok ? { ok: true } : reply.code(r.code).send({ error: r.error });
    }
    const decision = d === "allow" || d === "allow-always" || d === "deny-always" ? d : "deny";
    const ok = await inbox.answer(req.params.id, String(req.body?.requestId ?? ""), decision).catch(() => false);
    return ok ? { ok } : reply.code(410).send({ error: "That step is no longer waiting." });
  });

  /** The named agent's final report as one assistant message in the chat that named it (mention-reply.ts), once. */
  app.post<{ Params: { id: string }; Body: { chatId?: string } }>("/api/task-inbox/tasks/:id/mention-reply", async (req, reply) => {
    if (!verifiedBy(req)) return reply.code(403).send({ error: "Only your paired phone or this computer can do this." });
    const chatId = String(req.body?.chatId ?? "");
    if (!/^[\w-]{1,80}$/.test(chatId)) return reply.code(400).send({ error: "No chat" });
    try {
      return { result: await postMentionReply(s.library, chatId, await inbox.task(req.params.id)) };
    } catch (e) {
      return failed(reply, e);
    }
  });

  /** The remembered tiers of kinds of steps (Always-allow / Blocked); a paired phone may read them. */
  app.get("/api/task-inbox/step-rules", async () => ({ rules: await inbox.stepRules() }));
  /** Takes one remembered tier back (`?key=`), so that kind of step is asked again. Only the computer or a paired phone. */
  app.delete<{ Querystring: { key?: string } }>("/api/task-inbox/step-rules", async (req, reply) => {
    if (!verifiedBy(req)) return reply.code(403).send({ error: "Only your paired phone or this computer can change this." });
    const key = String(req.query.key ?? "");
    if (!key || key.length > 120) return reply.code(400).send({ error: "Which rule?" });
    if (!(await inbox.removeStepRule(key))) return reply.code(404).send({ error: "There is no such rule." });
    return { rules: await inbox.stepRules() };
  });

  // The usage log (usage-log.ts): read only, so a paired phone may read it too. Filters: level, executor, task, since (ms), grep.
  app.get<{ Querystring: Record<string, string | undefined> }>("/api/usage-log", async (req) => {
    const q = usageQueryOf(req.query);
    return (await usageLogFromKesherd(q, s)) ?? inbox.usageLog(q);
  });
  // The savings finder on demand (it also runs once a day): writes `suggestion` entries, applies nothing.
  app.post("/api/usage-log/savings", async () => ({ suggestions: await inbox.savingsPass() }));

  /** Settings > Task inbox. */
  // The research backlog (research-tasks.ts): what the loop will feed next, and the lead tasks waiting for a decision.
  app.get("/api/task-inbox/research", async () => inbox.researchBacklog());

  // "Stop what is stuck": the last stops for no progress (stuck-stops.ts), for the settings row, the chat card and the phone.
  app.get("/api/task-inbox/stuck-stops", async () => ({ stops: (await s.stuckStops?.recent()) ?? [] }));
  // The worktree cleanup by button (Settings > Task inbox; worktree-cleanup.ts): a preview, or `{ "remove": true }`.
  // Only folder names go back, no paths. One run at a time.
  let cleaning = false;
  app.post<{ Body: { remove?: unknown } | undefined }>("/api/task-inbox/worktree-cleanup", async (req, reply) => {
    if (!verifiedBy(req)) return reply.code(403).send({ error: "Only your paired phone or this computer can clean worktrees." });
    if (cleaning) return reply.code(409).send({ error: "A cleanup is already running." });
    cleaning = true;
    try {
      const r = await inbox.cleanupForChat(req.body?.remove !== true);
      return { dryRun: r.dryRun, kept: r.kept, removed: r.removed.map((i) => ({ name: basename(i.path), reason: i.reason, ...(i.branch ? { branch: i.branch } : {}) })) };
    } catch (e) {
      return failed(reply, e);
    } finally {
      cleaning = false;
    }
  });

  app.put<{ Body: Record<string, unknown> }>("/api/task-inbox/settings", async (req, reply) => {
    const b = req.body ?? {};
    const cur = s.config.taskInbox;
    const bool = (k: "enabled" | "paused" | "notWhileGame" | "notWhileEditor") => {
      if (typeof b[k] === "boolean") cur[k] = b[k] as boolean;
    };
    const int = (k: "fetchMinutes" | "dailyCap" | "maxMinutes" | "stallMinutes" | "maxRequests" | "gpuBusyPercent", min: number, max: number) => {
      if (b[k] === undefined) return;
      const n = Number(b[k]);
      if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${k} must be ${min}–${max}.`);
      cur[k] = n;
    };
    const list = (k: "allowedPaths" | "forbiddenPaths" | "commands", max: number) => {
      if (b[k] === undefined) return;
      if (!Array.isArray(b[k])) throw new Error(`${k} must be a list.`);
      const v = (b[k] as unknown[]).map((x) => String(x).trim()).filter(Boolean);
      if (v.length > max || v.some((x) => x.length > 120 || /[\n;|`$<>]/.test(x) || x.startsWith("/") || x.includes(".."))) throw new Error(`${k} has an entry that is not allowed.`);
      cur[k] = v;
    };
    try {
      // Limits, times and models alone may come back from kesherd as a patch, already applied (K98).
      if (!(await inboxSettingsFromKesherd(b, s))) {
      bool("enabled");
      bool("paused");
      bool("notWhileGame");
      bool("notWhileEditor");
      if (typeof b.loop === "boolean") cur.loop = b.loop;
      if (typeof b.feeder === "boolean") cur.feeder = b.feeder;
      // Starts the lead session again after a restart it did not come back from (lead-session.ts).
      if (typeof b.leadAutoResume === "boolean") cur.leadAutoResume = b.leadAutoResume;
      if (typeof b.nightSelfCheck === "boolean") cur.nightSelfCheck = b.nightSelfCheck;
      // Batch API (batch-runner.ts): night research through a provider's paid batch endpoint; off by default.
      if (typeof b.batchApi === "boolean") cur.batchApi = b.batchApi;
      // "Ask before the next task" per executor (inbox-queue.ts).
      if (b.askBeforeNext && typeof b.askBeforeNext === "object") {
        const a = b.askBeforeNext as Record<string, unknown>;
        for (const k of ["antigravity", "local"] as const) if (typeof a[k] === "boolean") cur.askBeforeNext = { ...cur.askBeforeNext, [k]: a[k] as boolean };
      }
      // Autonomous work hours (Settings > Task inbox): only enabled, from and to pass; the times are HH:MM.
      if (b.autonomousHours !== undefined) cur.autonomousHours = cleanAutonomousHours(b.autonomousHours, cur.autonomousHours);
      int("fetchMinutes", 1, 120);
      int("dailyCap", 0, 500);
      int("maxMinutes", 1, 480);
      int("stallMinutes", 1, 120);
      int("maxRequests", 1, 1000);
      if (b.hangMinutes !== undefined) {
        const n = Number(b.hangMinutes);
        if (!Number.isInteger(n) || (n !== 0 && (n < 10 || n > 240))) throw new Error("hangMinutes must be 0 or 10–240.");
        cur.hangMinutes = n;
      }
      // "Stop what is stuck": the switch, the minutes (1-120) and "on for today" (true = the local day, false clears it).
      if (b.stuckStop && typeof b.stuckStop === "object") {
        const v = b.stuckStop as Record<string, unknown>;
        const next = { ...cur.stuckStop };
        if (typeof v.enabled === "boolean") next.enabled = v.enabled;
        if (v.minutes !== undefined) {
          const n = Number(v.minutes);
          if (!Number.isInteger(n) || n < 1 || n > 120) throw new Error("stuckStop.minutes must be 1–120.");
          next.minutes = n;
        }
        if (v.today !== undefined) {
          if (v.today === true) next.ownerDay = localDayOf(Date.now());
          else delete next.ownerDay;
        }
        cur.stuckStop = next;
      }
      int("gpuBusyPercent", 0, 100);
      // null goes back to the project's own code folders.
      if (b.allowedPaths === null) {
        delete cur.allowedPaths;
        cur.detectPaths = true;
      } else list("allowedPaths", 40);
      list("forbiddenPaths", 60);
      list("commands", 40);
      // The check after every code task: null goes back to the project's own, "" runs none.
      if (b.baseCheck === null) delete cur.baseCheck;
      else if (b.baseCheck !== undefined) {
        const v = typeof b.baseCheck === "string" ? b.baseCheck.trim() : undefined;
        if (v === undefined || v.length > 200 || /[\n;|`$<>]/.test(v)) throw new Error("baseCheck is not allowed.");
        cur.baseCheck = v;
      }
      // OpenCode Go (Settings > Task inbox card): on/off, the two models (only the connection's own `opencode-go/…` ids), the daily cap.
      if (b.opencode && typeof b.opencode === "object") {
        const o = b.opencode as Record<string, unknown>;
        const oc = { ...cur.opencode };
        if (typeof o.enabled === "boolean") oc.enabled = o.enabled;
        if (typeof o.useFree === "boolean") oc.useFree = o.useFree;
        if (typeof o.useRelay === "boolean") oc.useRelay = o.useRelay;
        if (typeof o.freeTrainingOk === "boolean") oc.freeTrainingOk = o.freeTrainingOk;
        for (const k of ["small", "strong"] as const) {
          if (o[k] === undefined) continue;
          const m = String(o[k]).trim();
          if (m.length > 120 || !/^opencode-go\/[\w.:-]+$/.test(m)) throw new Error("Pick an OpenCode Go model (opencode-go/…).");
          oc[k] = m;
        }
        if (o.dailyCap !== undefined) {
          const n = Number(o.dailyCap);
          if (!Number.isInteger(n) || n < 0 || n > 100) throw new Error("The OpenCode Go daily limit must be 0–100.");
          oc.dailyCap = n;
        }
        if (o.thinking !== undefined) {
          if (o.thinking !== "low" && o.thinking !== "high" && o.thinking !== "") throw new Error("OpenCode Go thinking must be low, high or empty.");
          oc.thinking = o.thinking;
        }
        cur.opencode = oc;
      }
      // Quota failover (Settings › Task inbox › When a quota runs out): the two switches and the two fallback orders.
      if (b.failover && typeof b.failover === "object") {
        const o = b.failover as Record<string, unknown>;
        const fo = { ...FAILOVER_DEFAULTS, ...cur.failover };
        if (typeof o.enabled === "boolean") fo.enabled = o.enabled;
        if (typeof o.moveManual === "boolean") fo.moveManual = o.moveManual;
        if (typeof o.askFirst === "boolean") fo.askFirst = o.askFirst;
        for (const k of ["code", "research"] as const) {
          if (o[k] === undefined) continue;
          if (!Array.isArray(o[k]) || (o[k] as unknown[]).some((x) => !FAILOVER_TARGETS[k].includes(x as never))) throw new Error(`The ${k} fallback order has an executor that is not allowed.`);
          fo[k] = cleanFailoverOrder(k, o[k]);
        }
        cur.failover = { enabled: fo.enabled, moveManual: fo.moveManual, ...(fo.askFirst !== undefined ? { askFirst: fo.askFirst } : {}), code: cleanFailoverOrder("code", fo.code) as Array<"ghostcli" | "opencode" | "gemini-code" | "antigravity" | "local">, research: cleanFailoverOrder("research", fo.research) as Array<"gemini" | "ghostcli" | "antigravity"> };
      }
      // Settings › Task inbox › Alerts to Claude (lead-alerts.ts): on/off, how many failures (X) and the window in minutes.
      if (b.leadAlerts && typeof b.leadAlerts === "object") {
        const o = b.leadAlerts as Record<string, unknown>;
        const la = leadAlertSettings(cur.leadAlerts);
        if (typeof o.on === "boolean") la.on = o.on;
        for (const k of ["count", "windowMin"] as const) {
          if (o[k] === undefined) continue;
          const n = Number(o[k]);
          const r = LEAD_ALERT_LIMITS[k];
          if (!Number.isInteger(n) || n < r.min || n > r.max) throw new Error(`leadAlerts.${k} must be ${r.min}–${r.max}.`);
          la[k] = n;
        }
        cur.leadAlerts = la;
      }
      // Settings › Task inbox › Morning pass (lead-morning.ts): on/off and the time of day (HH:MM).
      if (b.leadMorning && typeof b.leadMorning === "object") {
        const o = b.leadMorning as Record<string, unknown>;
        const lm = leadMorningSettings(cur.leadMorning);
        if (typeof o.on === "boolean") lm.on = o.on;
        if (o.time !== undefined) {
          if (!isClockTime(o.time)) throw new Error("leadMorning.time must be HH:MM.");
          lm.time = o.time;
        }
        cur.leadMorning = lm;
      }
      // Settings › Task inbox › Dispatcher (dispatch-order.ts): on/off and how much it tries executors with few runs (0-1).
      if (b.dispatch && typeof b.dispatch === "object") {
        const o = b.dispatch as Record<string, unknown>;
        const dc = dispatchConfigOf(cur.dispatch);
        if (typeof o.on === "boolean") dc.on = o.on;
        if (o.exploration !== undefined) {
          const n = Number(o.exploration);
          if (!Number.isFinite(n)) throw new Error("The dispatcher's exploration must be a number from 0 to 1.");
          dc.exploration = Math.min(1, Math.max(0, n));
        }
        if (o.model !== undefined) {
          if (o.model === "" || o.model === null) delete dc.model;
          else if (typeof o.model === "string" && DISPATCH_MODEL_PATTERN.test(o.model)) dc.model = o.model;
          else throw new Error("The dispatcher's model must be a GGUF file name from the models folder.");
        }
        if (o.threads !== undefined) {
          const n = Number(o.threads);
          if (!Number.isFinite(n)) throw new Error("The dispatcher's threads must be a number from 1 to 16.");
          dc.threads = Math.min(16, Math.max(1, Math.floor(n)));
        }
        cur.dispatch = dc;
      }
      // Settings › Task inbox › "Hand partial work to the next agent" (task-handoff.ts; default on).
      if (typeof b.handoff === "boolean") cur.handoff = b.handoff;
      // Settings › Task inbox › the local model's reasoning in self-work runs.
      if (b.localThinking !== undefined) {
        if (b.localThinking !== "low" && b.localThinking !== "high" && b.localThinking !== "") throw new Error("The local model's thinking must be low, high or empty.");
        cur.localThinking = b.localThinking;
      }
      // Settings › Task inbox › "A screen change opens a design task" (design-auto.ts; default on).
      if (typeof b.autoDesign === "boolean") cur.autoDesign = b.autoDesign;
      // Settings › Task inbox › "Move tasks that wait for Run too long": hours (0 = off, at most one week).
      if (b.moveStaleHours !== undefined) {
        const n = Number(b.moveStaleHours);
        if (!Number.isFinite(n) || n < 0 || n > 168) throw new Error("The wait before moving a task must be 0–168 hours (0 = off).");
        cur.moveStaleHours = n;
      }
      // Settings › Task inbox › the backup chain of that move (cleaned: known steps, each once, auto and Claude kept).
      if (b.staleChain !== undefined) {
        if (!Array.isArray(b.staleChain)) throw new Error("The backup chain must be a list of agents.");
        cur.staleChain = cleanStaleChain(b.staleChain);
      }
      // GhostCLI (Settings › Task inbox card): on/off, the daily cap, the model order (only `ghostcli/…` ids), heavy tasks to it.
      if (b.ghostcli && typeof b.ghostcli === "object") {
        const o = b.ghostcli as Record<string, unknown>;
        const gc = { ...cur.ghostcli };
        if (typeof o.enabled === "boolean") gc.enabled = o.enabled;
        if (typeof o.takeHeavy === "boolean") gc.takeHeavy = o.takeHeavy;
        if (typeof o.goodHoursOnly === "boolean") gc.goodHoursOnly = o.goodHoursOnly;
        if (o.parallel !== undefined) {
          const n = Number(o.parallel);
          if (!Number.isInteger(n) || n < 1 || n > 12) throw new Error("GhostCLI tasks at once must be 1–12.");
          gc.parallel = n;
        }
        if (o.hours !== undefined) {
          const list = Array.isArray(o.hours) ? o.hours.map(Number) : [];
          if (list.length > 8 || list.some((n) => !Number.isInteger(n) || n < 0 || n > 7)) throw new Error("GhostCLI hours are bands 0–7.");
          gc.hours = [...new Set(list)].sort((a, b) => a - b);
        }
        if (o.dailyCap !== undefined) {
          const n = Number(o.dailyCap);
          if (!Number.isInteger(n) || n < 0 || n > 1000) throw new Error("The GhostCLI daily limit must be 0–1000.");
          gc.dailyCap = n;
        }
        if (o.models !== undefined) {
          const list = Array.isArray(o.models) ? o.models.map((m) => String(m).trim()).filter(Boolean) : [];
          if (list.length > 10 || list.some((m) => m.length > 120 || !/^ghostcli\/[\w./:-]+$/.test(m))) throw new Error("Pick GhostCLI models (ghostcli/…), at most 10.");
          gc.models = [...new Set(list)];
        }
        if (o.thinking !== undefined) {
          if (o.thinking !== "low" && o.thinking !== "high" && o.thinking !== "") throw new Error("GhostCLI thinking must be low, high or empty.");
          gc.thinking = o.thinking;
        }
        cur.ghostcli = gc;
      }
      // Gemini code (Settings › Task inbox card): on/off, the daily cap, the Flash model (a `gemini/…` id), whether tasks may go to the free tier.
      if (b.geminiCode && typeof b.geminiCode === "object") {
        const o = b.geminiCode as Record<string, unknown>;
        const gm = { ...cur.geminiCode };
        if (typeof o.enabled === "boolean") gm.enabled = o.enabled;
        if (typeof o.freeTrainingOk === "boolean") gm.freeTrainingOk = o.freeTrainingOk;
        if (o.dailyCap !== undefined) {
          const n = Number(o.dailyCap);
          if (!Number.isInteger(n) || n < 0 || n > 500) throw new Error("The Gemini code daily limit must be 0–500.");
          gm.dailyCap = n;
        }
        if (o.model !== undefined) {
          const m = String(o.model).trim();
          if (!/^gemini\/[\w.:-]{1,100}$/.test(m)) throw new Error("Pick a Gemini model (gemini/…).");
          gm.model = m;
        }
        if (o.thinking !== undefined) {
          if (o.thinking !== "low" && o.thinking !== "high" && o.thinking !== "") throw new Error("Gemini code thinking must be low, high or empty.");
          gm.thinking = o.thinking;
        }
        cur.geminiCode = gm as typeof cur.geminiCode;
      }
      // Gemini chat (Settings › Task inbox card): on/off and the daily cap of diffs taken in from a Gemini chat agent.
      if (b.geminiChat && typeof b.geminiChat === "object") {
        const o = b.geminiChat as Record<string, unknown>;
        const gc = { ...cur.geminiChat };
        if (typeof o.enabled === "boolean") gc.enabled = o.enabled;
        if (o.dailyCap !== undefined) {
          const n = Number(o.dailyCap);
          if (!Number.isInteger(n) || n < 0 || n > 200) throw new Error("The Gemini chat daily limit must be 0–200.");
          gc.dailyCap = n;
        }
        cur.geminiChat = gc as typeof cur.geminiChat;
      }
      // Claude Code (Settings › Task inbox card): on/off, Run tap per task, pulling unstarted tasks, the two quota thresholds, the model.
      if (b.claude && typeof b.claude === "object") {
        const o = b.claude as Record<string, unknown>;
        const cl = { ...cur.claude };
        if (typeof o.enabled === "boolean") cl.enabled = o.enabled;
        if (typeof o.askRun === "boolean") cl.askRun = o.askRun;
        if (typeof o.pullUnstarted === "boolean") cl.pullUnstarted = o.pullUnstarted;
        if (typeof o.cheapSmall === "boolean") cl.cheapSmall = o.cheapSmall;
        const n = (k: "fiveHourMax" | "weekMax", min: number, max: number) => {
          if (o[k] === undefined) return;
          const v = Number(o[k]);
          if (!Number.isInteger(v) || v < min || v > max) throw new Error(`The Claude Code ${k} must be ${min}–${max}.`);
          cl[k] = v;
        };
        n("fiveHourMax", 10, 100);
        n("weekMax", 10, 100);
        const cap = (k: "maxTurns" | "maxTokens" | "sameFailureStop", min: number, max: number) => {
          if (o[k] === undefined) return;
          const v = Number(o[k]);
          if (!Number.isInteger(v) || v < min || v > max) throw new Error(`The Claude Code ${k} must be ${min}–${max}.`);
          cl[k] = v;
        };
        cap("maxTurns", 5, 500);
        cap("maxTokens", 0, 2_000_000_000);
        cap("sameFailureStop", 0, 10);
        if (o.model !== undefined) {
          const m = String(o.model).trim();
          if (m.length > 80 || !/^[\w.:[\]-]*$/.test(m)) throw new Error("The Claude model name has odd characters.");
          cl.model = m;
        }
        if (o.effort !== undefined) {
          if (o.effort !== "" && !(CLAUDE_EFFORTS as readonly unknown[]).includes(o.effort)) throw new Error("Claude's reasoning must be low, medium, high or empty.");
          cl.effort = o.effort as typeof cl.effort;
        }
        cur.claude = cl;
      }
      // Codex (Settings › Task inbox › Codex; the ChatGPT Plus trial): on/off, the daily cap, the model, heavy tasks.
      if (b.codex && typeof b.codex === "object") {
        const o = b.codex as Record<string, unknown>;
        const cx = codexSettingsOf(cur.codex);
        if (typeof o.enabled === "boolean") cx.enabled = o.enabled;
        if (typeof o.takeHeavy === "boolean") cx.takeHeavy = o.takeHeavy;
        if (typeof o.pull === "boolean") cx.pull = o.pull;
        for (const k of ["effort", "askEffort"] as const) {
          if (o[k] === undefined) continue;
          if (!(CODEX_EFFORTS as readonly unknown[]).includes(o[k])) throw new Error("Codex's reasoning must be low, medium or high.");
          cx[k] = o[k] as CodexEffort;
        }
        if (o.askModel !== undefined) {
          const m = String(o.askModel).trim();
          if (m && !isCodexModel(m)) throw new Error("The Codex model name has odd characters.");
          cx.askModel = m;
        }
        if (o.askCap !== undefined) {
          const v = Number(o.askCap);
          if (!Number.isInteger(v) || v < 0 || v > 2000) throw new Error("The Codex quick-answer limit must be 0–2000.");
          cx.askCap = v;
        }
        if (o.dailyCap !== undefined) {
          const v = Number(o.dailyCap);
          if (!Number.isInteger(v) || v < 0 || v > 1000) throw new Error("The Codex daily limit must be 0–1000.");
          cx.dailyCap = v;
        }
        if (o.parallel !== undefined) {
          const v = Number(o.parallel);
          if (!Number.isInteger(v) || v < 1 || v > 12) throw new Error("Codex tasks at once must be 1–12.");
          cx.parallel = v;
        }
        if (o.model !== undefined) {
          const m = String(o.model).trim();
          if (m.length > 80 || !/^[\w.:/-]*$/.test(m)) throw new Error("The Codex model name has odd characters.");
          cx.model = m;
        }
        cur.codex = cx;
      }
      if (typeof b.model === "string") {
        if (b.model.length > 80 || !/^[\w .:/()-]*$/.test(b.model)) throw new Error("The model name has odd characters.");
        cur.model = b.model.trim();
      }
      if (typeof b.branch === "string") {
        const br = b.branch.trim();
        if (!validBranchName(br) || br.includes("/") || ["main", "master", "release"].includes(br)) throw new Error("That branch name is not allowed for the inbox.");
        cur.branch = br;
      }
      if (typeof b.repo === "string") {
        if (!isLocalRequest(req)) return reply.code(403).send({ error: "The project folder is chosen on the computer." });
        const r = b.repo.trim();
        if (r && (!isAbsolute(r) || !existsSync(join(r, ".git")))) throw new Error("That folder is not a git project.");
        if (r) cur.repo = r;
        else delete cur.repo;
      }
      }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    await s.saveConfig();
    if (!cur.enabled) await inbox.stopAll();
    inbox.start();
    void inbox.pumpOpencode().catch(() => undefined);
    void inbox.pumpGhostcli().catch(() => undefined);
    void inbox.pumpCodex().catch(() => undefined);
    return inbox.state(isLocalRequest(req), tzOf(req));
    });
}
