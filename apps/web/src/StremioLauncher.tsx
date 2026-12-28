import { useState } from "react";
import { getLocale, he$ } from "./i18n";
import { stremioAndroidIntent, stremioDeepLink, type StremioTarget } from "./stremio-links";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { Select } from "./ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

type Destination = "movie" | "series" | "episode" | "discover" | "addon";
type NativeLauncher = { openStremio(options: { link: string }): Promise<void> };

/** Opens a selected Stremio destination on the device showing the page. */
export function StremioLauncher() {
  const [destination, setDestination] = useState<Destination>("movie");
  const [error, setError] = useState("");
  const usesManifest = destination === "addon" || destination === "discover";

  function launch(data: FormData) {
    setError("");
    const manifest = String(data.get("manifest") ?? "");
    let target: StremioTarget;
    if (destination === "addon") {
      target = { kind: "addon", manifest };
    } else if (destination === "discover") {
      target = { kind: "discover", manifest, type: String(data.get("type") ?? ""), catalogId: String(data.get("catalogId") ?? "") };
    } else {
      target = {
        kind: "detail",
        type: destination === "movie" ? "movie" : "series",
        id: String(data.get("id") ?? ""),
        ...(destination === "episode" ? { videoId: String(data.get("videoId") ?? ""), autoPlay: true } : {}),
      };
    }

    let link: string;
    try {
      link = stremioDeepLink(target);
    } catch {
      setError(L("בדקו את המזהים או את כתובת ה־manifest.json.", "Check the IDs or manifest.json address."));
      return;
    }

    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { KesherNotify?: NativeLauncher } } }).Capacitor;
    const launcher = cap?.Plugins?.KesherNotify;
    if (cap?.isNativePlatform?.() && launcher) {
      void launcher.openStremio({ link }).catch(() => setError(L("לא ניתן לפתוח את הקישור ב־Stremio במכשיר הזה.", "Stremio could not open this link on this device.")));
    } else {
      window.location.href = /Android/i.test(navigator.userAgent) ? stremioAndroidIntent(target) : link;
    }
  }

  return (
    <Card as="section" variant="card" className="stack stremio-launcher">
      <strong>{L("פתיחה ב־Stremio במכשיר הזה", "Open in Stremio on this device")}</strong>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); launch(new FormData(event.currentTarget)); }}>
        <label className="stack">
          {L("יעד", "Destination")}
          <Select aria-label={L("יעד", "Destination")} value={destination} onChange={(event) => { setDestination(event.target.value as Destination); setError(""); }}>
            <option value="movie">{L("סרט", "Movie")}</option>
            <option value="series">{L("סדרה", "Series")}</option>
            <option value="episode">{L("פרק עם הפעלה אוטומטית", "Episode with autoplay")}</option>
            <option value="discover">{L("קטלוג", "Catalog")}</option>
            <option value="addon">{L("התקנת תוסף", "Install add-on")}</option>
          </Select>
        </label>
        {usesManifest ? (
          <label key="manifest" className="stack">{L("כתובת manifest.json", "manifest.json address")}<input name="manifest" type="url" dir="ltr" required /></label>
        ) : (
          <label key="id" className="stack">{L("מזהה כותר ב־Stremio", "Stremio title ID")}<input name="id" dir="ltr" placeholder="tt0944947" required /></label>
        )}
        {destination === "episode" && (
          <label className="stack">{L("מזהה פרק ב־Stremio", "Stremio episode ID")}<input name="videoId" dir="ltr" placeholder="tt0944947:1:1" required /></label>
        )}
        {destination === "discover" && (
          <>
            <label className="stack">{L("סוג מדיה", "Media type")}<input name="type" dir="ltr" defaultValue="movie" required /></label>
            <label className="stack">{L("מזהה קטלוג", "Catalog ID")}<input name="catalogId" dir="ltr" placeholder="top" required /></label>
          </>
        )}
        <div className="row wrap">
          <Button type="submit" variant="primary">{L("פתיחה ב־Stremio", "Open in Stremio")}</Button>
          {error && <span role="alert">{error}</span>}
        </div>
      </form>
    </Card>
  );
}
