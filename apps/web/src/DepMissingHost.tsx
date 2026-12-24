/**
 * Shows the one-tap Install card whenever any page's request finds that a part is missing (a 424 with
 * KESHER_DEP_MISSING, reported by api.ts). One host for the whole app, so every page, on the computer and on the
 * phone through remote, gets the same calm card without its own code. The card sits above the page's bottom edge and
 * never covers the menu bar; a card that was installed (or closed) leaves by itself.
 */
import { lazy, Suspense, useEffect, useState } from "react";
import { onMissingDep } from "./dep-missing";

// The card loads when a part is missing.
const DepInstallCard = lazy(() => import("./DepInstallCard").then((m) => ({ default: m.DepInstallCard })));

/** The host (mounted once in App.tsx). */
export function DepMissingHost() {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    const stop = onMissingDep((id) => setIds((cur) => (cur.includes(id) ? cur : [...cur, id])));
    return () => stop();
  }, []);
  if (!ids.length) return null;
  return (
    <div className="dep-host" aria-label="Optional parts">
      <Suspense fallback={null}>
        {ids.map((id) => <DepInstallCard key={id} id={id} onClose={() => setIds((cur) => cur.filter((x) => x !== id))} />)}
      </Suspense>
    </div>
  );
}
