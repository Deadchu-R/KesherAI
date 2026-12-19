import { basename, join } from "node:path";
import { OPENCODE_PROVIDER } from "@kesher/shared";
import { LeadChain, LeadLimitError, type LeadRunner } from "../lead-chain.js";
import { LeadSession } from "../lead-session.js";
import type { KesherServices } from "../services.js";
import { claudeCode, codexCode } from "./build-inbox.js";

/** The checks every lead may run, whatever provider supplies its model. */
const LEAD_COMMANDS = ["pnpm -s typecheck", "pnpm -s test", "pnpm -s lint", "node tools/test-changed.js"];
/** The longest lead run (then the night watchdog or the next resume starts a new one). */
const LEAD_RUN_MS = 2 * 3600_000;

/**
 * A lead in one of KesherAI's own code chats (auto mode, unattended) on `model`: the OpenCode Go connection or the local
 * model. The chat has KesherAI's tools, so no step needs a provider's CLI or sign-in. Resolves when the turn ends.
 *
 * @param s - The services (the chats).
 * @param repo - The project folder.
 * @param model - The chat model id.
 * @param prompt - What the lead is told.
 * @param seen - Called on each step (a life sign).
 */
async function chatLead(s: KesherServices, repo: string, model: string, prompt: string, seen: () => void): Promise<void> {
  const chats = s.conversations;
  const c = await chats.create({ kind: "code", workspace: repo, mode: "auto", title: "Lead (KesherAI)", modelId: model });
  const session = async () => (await chats.open(c.id))?.session;
  (await session())?.setUnattended(true);
  await chats.send(c.id, prompt);
  const startedAt = Date.now();
  let steps = 0;
  for (;;) {
    await new Promise((r) => setTimeout(r, 5000));
    const ss = await session();
    if (!ss) throw new Error("the lead chat is gone");
    const events = ss.events;
    const calls = events.filter((e) => e.type === "tool_call").length;
    if (calls > steps) {
      steps = calls;
      seen();
    }
    const status = ss.info().status;
    if (status === "running" || status === "waiting") {
      if (Date.now() - startedAt > LEAD_RUN_MS) return void chats.stop(c.id);
      continue;
    }
    if (status === "idle" && !events.some((e) => e.type === "assistant") && Date.now() - startedAt < 15_000) continue;
    if (status === "error") {
      const last = [...events].reverse().find((e) => e.type === "status" && e.status === "error");
      throw new Error((last && last.type === "status" && last.message) || "the lead model failed");
    }
    return;
  }
}

/**
 * Builds the provider-neutral lead (lead-chain.ts) and the lead session (lead-session.ts), and starts the session's
 * one-minute look: the drain notice to an active lead, and the resume after a restart. A lead that does not come back is
 * started again on the first provider of `taskInbox.leadChain` that can run now (default: Claude Code, Codex, OpenCode
 * Go, the local model in the local-model hours), in the task inbox's project, told where its plan is, only when the owner
 * turned on `taskInbox.leadAutoResume` (off by default: then only the phone notice and the channel note). The main app only.
 *
 * @param root - The data folder (the resume note is `lead-session.json` there).
 * @param s - The services (the lead channel, the notifier, the drain, the config, the chats, the engine; read when used).
 * @returns The lead session, loaded; the chain is `s.leadChain`.
 */
export async function buildLeadSession(root: string, s: KesherServices): Promise<LeadSession> {
  const claude = claudeCode({ root });
  const codex = codexCode({ root });
  const repo = () => {
    const r = s.config.taskInbox?.repo;
    if (!r) throw new Error("no project folder (Task inbox › project) to run the lead in");
    return r;
  };
  const seen = () => lead.seen();
  const localModel = () => {
    const st = s.engine.status();
    return st.running && st.modelPath && !st.job ? `llamacpp/${basename(st.modelPath).replace(/\.gguf$/i, "").replace(/[\s/]+/g, "-")}` : undefined;
  };
  const opencodeModel = () => (s.config.providers.find((x) => x.id === OPENCODE_PROVIDER)?.apiKey ? (s.config.taskInbox?.opencode?.strong ?? "opencode-go/mimo-v2.6-pro") : undefined);
  const runners: Record<"claude" | "codex" | "opencode" | "local", LeadRunner> = {
    claude: {
      check: async () => {
        const st = await claude.check();
        return !st.installed ? "not installed" : st.loggedIn === false ? "signed out" : undefined;
      },
      run: async (prompt) => {
        const end = await claude.run({ worktree: repo(), prompt, model: "", commands: LEAD_COMMANDS, signal: AbortSignal.timeout(LEAD_RUN_MS), attach: () => undefined, onEvent: seen });
        if (end.limit) throw new LeadLimitError("the Claude plan's limit is reached");
        if (end.result?.ok === false || (!end.result && end.code !== 0)) throw new Error(end.stderr.trim().slice(-160) || "the Claude Code run failed");
      },
    },
    codex: {
      check: async () => {
        const st = await codex.check();
        return !st.installed ? "not installed" : st.loggedIn === false ? "signed out" : st.account === "api-key" ? "signed in with an API key (refused)" : undefined;
      },
      run: async (prompt) => {
        const end = await codex.run({ worktree: repo(), prompt, model: "", signal: AbortSignal.timeout(LEAD_RUN_MS), onEvent: seen });
        if (end.limit) throw new LeadLimitError("the Codex plan's limit is reached");
        if (!end.ok) throw new Error(end.error ?? "the Codex run failed");
      },
    },
    opencode: {
      check: async () => (opencodeModel() ? undefined : "no OpenCode Go connection"),
      run: (prompt) => chatLead(s, repo(), opencodeModel() ?? "", prompt, seen),
    },
    local: {
      check: async () => (localModel() ? undefined : "no local model loaded"),
      run: (prompt) => chatLead(s, repo(), localModel() ?? "", prompt, seen),
    },
  };
  const notify = (text: string) => void s.notifier.send({ phone: true, title: "שיחת הניהול", body: text, path: "#/lead" }).catch(() => undefined);
  const chain = new LeadChain({
    runners,
    chain: () => s.config.taskInbox?.leadChain,
    game: () => s.gameSignal?.blocksLocal() ?? false,
    notify,
  });
  s.leadChain = chain;
  const lead: LeadSession = new LeadSession({
    file: join(root, "lead-session.json"),
    post: (text) => void s.leadInbox?.send("question", text),
    notify,
    draining: () => s.updateDrain?.pending ?? false,
    wake: async (prompt) => {
      if (s.config.taskInbox?.leadAutoResume !== true) throw new Error("automatic restart of the lead is off (taskInbox.leadAutoResume)");
      repo();
      await chain.wake(prompt);
    },
  });
  await lead.load();
  // Stopped by the server's close (server.ts), so no tick runs against closed services.
  lead.start(60_000);
  return lead;
}
