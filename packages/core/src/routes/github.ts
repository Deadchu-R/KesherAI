import type { FastifyInstance, FastifyRequest } from "fastify";
import type { KesherServices } from "../services.js";
import { randomUUID } from "node:crypto";
import { isLocalRequest, pairedDeviceOf } from "../auth.js";
import { cleanRepoName, cloneRepo, defaultCloneParent } from "../github-clone.js";

/**
 * "Connect with GitHub": sign-in through Git Credential Manager (on this computer) or with a device code (also from
 * a paired phone: the code shows there and the link opens there), status, the repositories the account reaches,
 * sign-out, and the user's own OAuth App client id for builds without the project's. No answer carries the token.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function githubRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  /** This computer, or a paired device with its own key (the phone keeps its rights). */
  const trusted = (req: FastifyRequest) => isLocalRequest(req) || !!pairedDeviceOf(req);

  // `gcm`: whether Git Credential Manager can sign in here (only from this computer: its window opens on the PC).
  app.get("/api/github", async (req) => ({ ...s.github.status(), gcm: isLocalRequest(req) && (await s.github.gcmAvailable()) }));

  app.get("/api/github/repos", async (_req, reply) => {
    try {
      return await s.github.repos();
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post("/api/github/connect-gcm", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Git Credential Manager signs in on the computer that runs KesherAI; on the phone, use the code." });
    if (!(await s.github.gcmAvailable())) return reply.code(400).send({ error: "Git Credential Manager is not set up for git here (Git for Windows installs it)." });
    s.github.startGcm();
    return s.github.status();
  });

  app.post("/api/github/connect", async (req, reply) => {
    if (!trusted(req)) return reply.code(403).send({ error: "Connect GitHub from the computer that runs KesherAI or a paired phone." });
    try {
      return await s.github.start();
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post("/api/github/cancel", async (req, reply) => {
    if (!trusted(req)) return reply.code(403).send({ error: "Only on this computer or a paired device." });
    s.github.cancel();
    return { ok: true };
  });

  app.post("/api/github/disconnect", async (req, reply) => {
    if (!trusted(req)) return reply.code(403).send({ error: "Disconnect GitHub from the computer that runs KesherAI or a paired phone." });
    await s.github.disconnect();
    await s.mcp.connect("github").catch(() => undefined);
    return { ok: true };
  });

  // Switch account: with GCM its window opens on the PC, so only from this computer; with a code also from a paired phone.
  app.post("/api/github/switch", async (req, reply) => {
    if (!trusted(req)) return reply.code(403).send({ error: "Switch the GitHub account from the computer that runs KesherAI or a paired phone." });
    if (s.github.status().via === "gcm" && !isLocalRequest(req)) return reply.code(403).send({ error: "Git Credential Manager signs in on the computer that runs KesherAI: switch the account there." });
    try {
      const r = await s.github.switchAccount();
      await s.mcp.connect("github").catch(() => undefined);
      return r;
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // The clone picker: every repository the account reaches (up to 100, most recently pushed first).
  app.get("/api/github/repos/all", async (_req, reply) => {
    try {
      return { repos: await s.github.repoList(), defaultParent: defaultCloneParent() };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** One clone at a time: each runs git for up to 15 minutes, so repeated taps (or a paired phone) cannot start many. */
  let cloning = false;
  // Clone one repository onto this PC and add it to Projects. From a paired phone only into the default folder.
  app.post<{ Body: { repo?: string; parent?: string } }>("/api/github/clone", async (req, reply) => {
    if (!trusted(req)) return reply.code(403).send({ error: "Clone from the computer that runs KesherAI or a paired phone." });
    const local = isLocalRequest(req);
    if (!local && req.body?.parent?.trim()) return reply.code(403).send({ error: "From the phone, clones go to the default folder; choose another folder on the PC." });
    const repo = cleanRepoName(req.body?.repo);
    if (!repo) return reply.code(400).send({ error: "That is not a GitHub repository name (owner/name)." });
    if (!s.github.connected) return reply.code(400).send({ error: "Not signed in to GitHub." });
    if (cloning) return reply.code(409).send({ error: "Another clone is still running; wait for it to finish." });
    cloning = true;
    try {
      if (!(await s.github.repoList()).some((r) => r.name.toLowerCase() === repo.toLowerCase())) return reply.code(400).send({ error: "This account does not reach that repository." });
      const { folder } = await cloneRepo({ repo, ...(local && req.body?.parent ? { parent: req.body.parent } : {}), ...(s.github.pushToken() ? { token: s.github.pushToken()! } : {}) });
      const now = new Date().toISOString();
      const project = await s.library.saveProject({ id: randomUUID(), name: repo.split("/")[1]!, workspace: folder, createdAt: now, updatedAt: now });
      return { folder: local ? folder : undefined, projectId: project.id, name: project.name };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    } finally {
      cloning = false;
    }
  });

  app.put<{ Body: { clientId?: string } }>("/api/github/client", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Change this from the computer that runs KesherAI." });
    const id = req.body?.clientId?.trim();
    if (id) s.config.github.clientId = id;
    else delete s.config.github.clientId;
    await s.saveConfig();
    return s.github.status();
  });
}
