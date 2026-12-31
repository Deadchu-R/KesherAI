import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { isShortcut } from "./keyboard";
import { PageBoundary, SlowLoading } from "./PageBoundary";

const CommandPaletteView = lazy(() => import("./CommandPaletteView").then((m) => ({ default: m.CommandPaletteView })));

/** Opens the palette from anywhere (a button, another component). */
export function openPalette(): void {
  window.dispatchEvent(new Event("kesher:palette"));
}

/** Listens for palette shortcuts and loads the search dialog on demand. */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const back = useRef<Element | null>(null);

  useEffect(() => {
    const show = () => {
      back.current = document.activeElement;
      setOpen(true);
    };
    const key = (e: KeyboardEvent) => {
      if (!isShortcut(e, "palette")) return;
      // The code editor keeps its own Ctrl+K chords.
      if ((e.target as Element | null)?.closest?.(".monaco-editor")) return;
      e.preventDefault();
      setOpen((o) => {
        if (!o) back.current = document.activeElement;
        return !o;
      });
    };
    window.addEventListener("kesher:palette", show);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("kesher:palette", show);
      window.removeEventListener("keydown", key, true);
    };
  }, []);

  // The phone's Back button closes search while it is open.
  useEffect(() => {
    if (!open) return;
    history.pushState({ kesherDialog: true }, "");
    const onBack = () => setOpen(false);
    addEventListener("popstate", onBack);
    return () => {
      removeEventListener("popstate", onBack);
      if ((history.state as { kesherDialog?: boolean } | null)?.kesherDialog) history.back();
    };
  }, [open]);

  if (!open) return null;
  const close = () => {
    setOpen(false);
    (back.current as HTMLElement | null)?.focus?.();
  };

  return (
    <PageBoundary page="chrome:CommandPalette">
      <Suspense fallback={<SlowLoading />}>
        <CommandPaletteView close={close} dismiss={() => setOpen(false)} />
      </Suspense>
    </PageBoundary>
  );
}
