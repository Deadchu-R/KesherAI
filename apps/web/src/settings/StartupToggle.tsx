import { useEffect, useState } from "react";
import { desktop } from "../library";
import { t } from "../i18n";
import { Switch } from "../ui/Switch";

/** Desktop app: start with the computer, in the background (no window), so the phone and other computers can always reach it. */
export function StartupToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    void desktop()?.startup?.().then(setOn, () => undefined);
  }, []);
  if (on === null || !desktop()?.startup) return null;
  return (
    <Switch checked={on} onChange={(on) => void desktop()!.startup!(on).then(setOn)} label={t("startWithComputer")} />
  );
}
