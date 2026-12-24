import { useEffect, useState } from "react";
import { api, isRemote } from "../../api";
import { needingSignIn, signInDone, type ConnectorLike } from "../../chat/connector-sign-in";
import { lazyChat } from "./lazyChat";

const McpSignInCard = lazyChat(async () => ({ default: (await import("../../chat/McpSignInCard")).McpSignInCard }));
const DISMISSED_KEY = "kesher.connectorSignIn.dismissed";

function readDismissed(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(DISMISSED_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

/** Polls for connector sign-in requests and loads the sign-in card when one needs to be shown. */
export function ConnectorSignIn() {
  const [servers, setServers] = useState<ConnectorLike[]>([]);
  const [dismissed, setDismissed] = useState(readDismissed);
  const [watching, setWatching] = useState<ReadonlySet<string>>(new Set());
  const remote = isRemote();
  useEffect(() => {
    let alive = true;
    const load = () => void api<{ servers: ConnectorLike[] }>("/api/mcp").then((r) => alive && setServers(r.servers), () => undefined);
    load();
    const t = setInterval(() => !document.hidden && load(), watching.size ? 2000 : 8000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [watching.size]);
  const waiting = needingSignIn(servers, dismissed);
  const shown = servers.filter((s) => !dismissed.has(s.id) && (watching.has(s.id) || waiting.includes(s)));
  if (!shown.length) return null;

  const hide = (id: string) => {
    const next = new Set(dismissed).add(id);
    setDismissed(next);
    try {
      sessionStorage.setItem(DISMISSED_KEY, JSON.stringify([...next]));
    } catch {
      /* private mode */
    }
  };
  const unwatch = (id: string) => setWatching((w) => {
    const next = new Set(w);
    next.delete(id);
    return next;
  });
  return (
    <div className="connector-signin-list">
      {shown.map((s) => (
        <McpSignInCard
          key={s.id}
          server={s}
          remote={remote}
          onStart={() => setWatching((w) => new Set(w).add(s.id))}
          onDone={() => setTimeout(() => unwatch(s.id), 6000)}
          onHide={() => (signInDone(s.status) ? unwatch(s.id) : hide(s.id))}
        />
      ))}
    </div>
  );
}
