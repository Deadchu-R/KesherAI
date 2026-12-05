import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { getLocale, type Locale } from "./i18n";

/**
 * A surface is a UI root that needs its own lang/dir and portal container:
 * the main app, the Alt+K side panel, or any ShadowRoot embed.
 */
export interface SurfaceContextValue {
  /** Current locale ("he" | "en"). */
  locale: Locale;
  /** Text direction derived from the locale. */
  dir: "rtl" | "ltr";
  /** Container for portalled menus/tooltips inside this surface. */
  portalContainer: HTMLElement | null;
}

const SurfaceContext = createContext<SurfaceContextValue | null>(null);

/**
 * Returns the nearest surface context. Throws when called outside a
 * SurfaceProvider (which should never happen in the app or Alt+K panel).
 */
export function useSurface(): SurfaceContextValue {
  const ctx = useContext(SurfaceContext);
  if (!ctx) throw new Error("useSurface must be used within a SurfaceProvider");
  return ctx;
}

export interface SurfaceProviderProps {
  children: ReactNode;
  /** Override the locale; defaults to the global getLocale(). */
  locale?: Locale;
  /** An existing container for portals (e.g. a ShadowRoot host). */
  portalContainer?: HTMLElement | null;
}

/**
 * Unifies lang/dir attributes and a local portal mount for any UI surface.
 * Sets `lang` and `dir` on its wrapper so portalled content inherits them,
 * and exposes a container ref for menus/tooltips that must stay inside the
 * surface (Alt+K panel, ShadowRoot embeds).
 */
export function SurfaceProvider({ children, locale, portalContainer }: SurfaceProviderProps) {
  const [loc, setLoc] = useState<Locale>(locale ?? getLocale());
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [container, setContainer] = useState<HTMLElement | null>(portalContainer ?? null);

  useEffect(() => {
    if (locale !== undefined) {
      setLoc(locale);
      return;
    }
    // Sync with global locale changes (AppBar toggles language via setLocale).
    const id = setInterval(() => {
      const next = getLocale();
      setLoc((prev) => (prev === next ? prev : next));
    }, 250);
    return () => clearInterval(id);
  }, [locale]);

  useEffect(() => {
    if (portalContainer !== undefined) {
      setContainer(portalContainer);
      return;
    }
    setContainer(innerRef.current);
  }, [portalContainer]);

  const dir = loc === "he" ? "rtl" : "ltr";

  return (
    <SurfaceContext.Provider value={{ locale: loc, dir, portalContainer: container }}>
      <div ref={innerRef} lang={loc} dir={dir} data-surface="">
        {children}
      </div>
    </SurfaceContext.Provider>
  );
}