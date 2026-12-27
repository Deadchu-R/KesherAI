import { useEffect, useState } from "react";
import { isRemote } from "../api";
import { getLocale, he$ } from "../i18n";
import { BrowserPanel } from "../BrowserPanel";
import { RemoteBrowserView } from "../RemoteBrowserView";
import { BROWSER_START_EVENT, takeBrowserStart } from "../open-in-browser";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The Browser tool (Tools → "דפדפן / Browser", Roee 29.11), usable without a chat and also inside one (page-surface.ts).
 * On the computer: KesherAI's browser pane on the whole page (BrowserPanel). On the phone (remote): a start card for
 * "Open the PC's browser", the live view of that pane (RemoteBrowserView), started only by the user's tap.
 */
export function BrowserPage() {
  // Started by something the user just tapped elsewhere ("Open Gemini"): the live view opens without a second tap.
  const [live, setLive] = useState(() => isRemote() && takeBrowserStart());
  useEffect(() => {
    const start = () => takeBrowserStart() && setLive(true);
    window.addEventListener(BROWSER_START_EVENT, start);
    return () => window.removeEventListener(BROWSER_START_EVENT, start);
  }, []);
  if (!isRemote())
    return (
      <div className="page browser-page">
        <BrowserPanel />
      </div>
    );
  return (
    <div className="page browser-page">
      <div className="page-head">
        <h1>🧭 {L("דפדפן", "Browser")}</h1>
        <p className="muted">{L("הדפדפן של KesherAI רץ במחשב, עם ההתחברויות שלו. מכאן אפשר לראות אותו חי ולשלוט בו — למשל כדי להתחבר לחשבון גוגל בלי להיות ליד המחשב.", "KesherAI's browser runs on the computer, with its own sign-ins. From here you can see it live and control it, for example to sign in to a Google account without being at the computer.")}</p>
      </div>
      <Button variant="primary" className="browser-remote-start" onClick={() => setLive(true)}>🖥 {L("פתח את הדפדפן של המחשב", "Open the PC's browser")}</Button>
      <p className="muted small">{L("מה שמקלידים נשלח לדף בלבד ולא נשמר בשום מקום. השליטה היא בלשונית שלכם; המודל ממשיך בלשוניות משלו ברקע ולא נוגע בה.", "What you type goes to the page only and is kept nowhere. You control your own tab; the model goes on in its own tabs in the background and never touches yours.")}</p>
      {live && <RemoteBrowserView onEnd={() => setLive(false)} />}
    </div>
  );
}
