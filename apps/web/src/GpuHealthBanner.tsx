import { useEffect, useState } from "react";
import { api } from "./api";
import { WarnBox } from "./ui/Rows";
import { startPolling } from "./poll";

/** What GET /api/gpu-health answers (gpu-health.ts `GpuHealth`): only the warnings are read here. */
interface GpuHealthView {
  warnings: Array<{ kind: string; message: string }>;
}

/** A non-blocking notice about low graphics memory or a non-WHQL / test-signed driver; nothing when all is fine. */
export function GpuHealthBanner() {
  const [h, setH] = useState<GpuHealthView | null>(null);
  useEffect(() => {
    const load = () => void api<GpuHealthView>("/api/gpu-health").then(setH, () => undefined);
    load();
    return startPolling(load, 30_000, { whenHidden: "pause", skipFirst: true });
  }, []);
  if (!h || h.warnings.length === 0) return null;
  return <>{h.warnings.map((w) => <WarnBox key={w.kind + w.message}>{w.message}</WarnBox>)}</>;
}
