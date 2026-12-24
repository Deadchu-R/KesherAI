/**
 * The C# language server held and framed by kesherd (K71, lsp.rs), while `kesherd.enabled` is on. The editors'
 * sharing, the one `initialize` and the idle stop stay in lsp.ts. kesherd builds the command line; the app names only
 * the project. A server that could not be started there is started by the app; one that was lost is reported as
 * ended, and the next editor starts a new one.
 */
import { askKesherdFor } from "./kesherd-port.js";
import type { LspElsewhere } from "./lsp.js";
import type { KesherServices } from "./services.js";

/** kesherd holds a request open this long for the server's next message. */
const WAIT_SECONDS = 4;
/** The request's own limit, with room for the wait and a large answer. */
const RECEIVE_MS = 15_000;

/**
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @returns How {@link import("./lsp.js").LanguageServers} starts a server in kesherd.
 */
export function lspInKesherd(s: Pick<KesherServices, "config" | "paths" | "kesherd">): LspElsewhere {
  const post = (path: string, body: unknown) => askKesherdFor(path, s, undefined, { method: "POST", body });
  return async (project, onMessage, onExit) => {
    const opened = await post("/v1/lsp/open", { project });
    const session = opened === undefined ? undefined : (JSON.parse(opened) as { session?: unknown }).session;
    if (typeof session !== "number") return undefined;
    let over = false;
    // One message at a time, so they arrive in the order they were sent.
    let sent: Promise<unknown> = Promise.resolve();
    const end = () => {
      if (over) return;
      over = true;
      sent = sent.then(() => post("/v1/lsp/close", { session }));
      onExit();
    };
    void (async () => {
      while (!over) {
        const text = await askKesherdFor(`/v1/lsp/messages?session=${session}&wait=${WAIT_SECONDS}`, s, undefined, undefined, RECEIVE_MS);
        // Messages that did not arrive cannot be asked for again: the server is given up.
        if (text === undefined) break;
        const answer = JSON.parse(text) as { messages: Array<{ json: string }>; open: boolean };
        if (over) return;
        for (const m of answer.messages) onMessage(m.json);
        if (!answer.open) break;
      }
      end();
    })().catch(end);
    return {
      send: (json) => {
        sent = sent.then(async () => {
          if (!over && (await post("/v1/lsp/send", { session, message: json })) === undefined) end();
        });
      },
      kill: end,
    };
  };
}
