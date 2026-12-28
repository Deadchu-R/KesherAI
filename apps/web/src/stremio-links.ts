type MediaType = "movie" | "series";

/** The identifiers and add-on addresses Stremio uses to resolve a destination. */
export type StremioTarget =
  | { kind: "detail"; type: MediaType; id: string; videoId?: string; autoPlay?: boolean }
  | { kind: "discover"; type: string; manifest: string; catalogId: string }
  | { kind: "addon"; manifest: string };

const ANDROID_PACKAGE = "com.stremio.one";

function segment(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") throw new Error("Missing or invalid Stremio ID.");
  return encodeURIComponent(trimmed);
}

function manifestUrl(value: string): string {
  const url = new URL(value.trim());
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.includes("#") || !url.pathname.endsWith("/manifest.json")) {
    throw new Error("Use an HTTP or HTTPS Stremio manifest.json address.");
  }
  return url.href;
}

/** Builds the native Stremio URI for a title (optionally a video), catalog, or add-on manifest. */
export function stremioDeepLink(target: StremioTarget): string {
  switch (target.kind) {
    case "detail": {
      const video = target.videoId === undefined ? "" : `/${segment(target.videoId)}`;
      return `stremio:///detail/${target.type}/${segment(target.id)}${video}${target.autoPlay ? "?autoPlay=true" : ""}`;
    }
    case "discover":
      return `stremio:///discover/${encodeURIComponent(manifestUrl(target.manifest))}/${segment(target.type)}/${segment(target.catalogId)}`;
    case "addon":
      return manifestUrl(target.manifest).replace(/^https?:/, "stremio:");
  }
}

/** Builds a browser intent for the Android Stremio app from a Stremio target. */
export function stremioAndroidIntent(target: StremioTarget): string {
  const link = stremioDeepLink(target);
  return `intent:${link.slice("stremio:".length)}#Intent;scheme=stremio;action=android.intent.action.VIEW;package=${ANDROID_PACKAGE};end`;
}
