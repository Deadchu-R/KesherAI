/**
 * Animated line-art: one stroke language for icons and illustrations (design task 16, preview only).
 *
 * Every shape is a stroked path with `pathLength="1"`, so one CSS rule draws any of them in
 * (`stroke-dashoffset` 1 → 0, see motion-art.css). No library, no images, no JavaScript timers:
 * the motion is CSS and stops under `prefers-reduced-motion`. Colours come from the design tokens
 * (`currentColor` and `--accent`), so the art follows the theme.
 *
 * The icons are drawn here in the style of an animated icon set (24 px grid, 1.75 stroke, round caps).
 * Adopting the Kubai Icons package (MIT) instead is a later step that needs Roee's OK (docs/MOTION_ART.md).
 */
import type { CSSProperties } from "react";

/** Path data per icon, on a 24 × 24 grid. The first path draws first; the rest follow with a short delay. */
export const LINE_ICONS = {
  chat: ["M4 5.5h16v10H10l-4 3.5v-3.5H4z", "M8 9.5h8", "M8 12.5h5"],
  search: ["M10.5 4a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13z", "M15.5 15.5L20 20"],
  folder: ["M3.5 6.5h6l2 2h9v10h-17z", "M3.5 11h17"],
  check: ["M12 3.5a8.5 8.5 0 1 1 0 17a8.5 8.5 0 1 1 0-17z", "M8 12.2l2.8 2.8L16.2 9.4"],
  upload: ["M12 15V4.5", "M7.5 9L12 4.5L16.5 9", "M4.5 14.5v5h15v-5"],
  spark: ["M12 3.5l1.9 5.6l5.6 1.9l-5.6 1.9L12 18.5l-1.9-5.6L4.5 11l5.6-1.9z", "M18.5 16.5v4", "M16.5 18.5h4"],
  book: ["M12 6.5C10 5 7 4.5 4 5v13.5c3-.5 6 0 8 1.5", "M12 6.5c2-1.5 5-2 8-1.5v13.5c-3-.5-6 0-8 1.5", "M12 6.5V20"],
  bell: ["M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z", "M10 20.5h4"],
  link: ["M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1", "M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"],
} as const;

export type LineIconName = keyof typeof LINE_ICONS;

/** One animated icon. `play` sets when it draws: on mount, on hover of the nearest `.la-host`, or never (static). */
export function LineIcon({ name, size = 24, play = "mount", label }: { name: LineIconName; size?: number; play?: "mount" | "hover" | "static"; label?: string }) {
  return (
    <svg className={`la la-${play}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {LINE_ICONS[name].map((d, i) => <path key={i} d={d} pathLength={1} style={{ "--la-i": i } as CSSProperties} />)}
    </svg>
  );
}

/** Empty state: an open tray with a soft line floating down into it, drawn once, then the line idles. */
export function EmptyArt({ size = 160 }: { size?: number }) {
  return (
    <svg className="la la-mount la-art" width={size} height={size * 0.75} viewBox="0 0 160 120" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M24 70l14-30h84l14 30v32H24z" pathLength={1} style={{ "--la-i": 0 } as CSSProperties} />
      <path d="M24 70h34l6 10h32l6-10h34" pathLength={1} style={{ "--la-i": 1 } as CSSProperties} />
      <g className="la-float">
        <path className="la-accent" d="M70 18h20M74 26h12" pathLength={1} style={{ "--la-i": 2 } as CSSProperties} />
      </g>
    </svg>
  );
}

/** Loading: two dots joined by a line that keeps drawing (KesherAI = "connection"). Loops until removed. */
export function LoadingArt({ size = 120, label = "Loading" }: { size?: number; label?: string }) {
  return (
    <svg className="la la-art la-loading" width={size} height={size / 2} viewBox="0 0 120 60" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" role="progressbar" aria-busy="true" aria-label={label}>
      <circle cx="16" cy="30" r="7" />
      <circle cx="104" cy="30" r="7" />
      <path className="la-accent la-loop" d="M24 30C44 8 76 52 96 30" pathLength={1} />
    </svg>
  );
}

/** Explainer: three steps (ask → the PC works → the answer comes back), drawn one after another. */
export function ExplainerArt({ size = 300 }: { size?: number }) {
  return (
    <svg className="la la-mount la-art" width={size} height={size * 0.4} viewBox="0 0 300 120" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {/* phone */}
      <path d="M30 24h36v72H30z" pathLength={1} style={{ "--la-i": 0 } as CSSProperties} />
      <path d="M40 46h16M40 54h10" pathLength={1} style={{ "--la-i": 1 } as CSSProperties} />
      {/* phone → PC */}
      <path className="la-accent" d="M76 60h46M114 52l8 8l-8 8" pathLength={1} style={{ "--la-i": 2 } as CSSProperties} />
      {/* PC */}
      <path d="M132 34h64v44h-64zM152 92h24M164 78v14" pathLength={1} style={{ "--la-i": 3 } as CSSProperties} />
      <path className="la-accent" d="M164 46l3.2 8.8l8.8 3.2l-8.8 3.2L164 70l-3.2-8.8l-8.8-3.2l8.8-3.2z" pathLength={1} style={{ "--la-i": 4 } as CSSProperties} />
      {/* PC → answer */}
      <path className="la-accent" d="M206 60h28M226 52l8 8l-8 8" pathLength={1} style={{ "--la-i": 5 } as CSSProperties} />
      <path d="M246 40h36v40h-36z" pathLength={1} style={{ "--la-i": 6 } as CSSProperties} />
      <path d="M254 60l6 6l14-14" pathLength={1} style={{ "--la-i": 7 } as CSSProperties} />
    </svg>
  );
}
