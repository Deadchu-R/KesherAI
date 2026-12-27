import { useState } from "react";
import { api } from "./api";
import { toast } from "./library";
import { L } from "./travel-ui";
import { flightSaveBody, staySaveBody, tourSaveBody } from "./travel-save-body";
import type { FlightRowData, FlightRowsData } from "./flight-filters";
import type { StayCardData, StaysData } from "./stays-surface";
import type { TourCardData, ToursData } from "./tours-surface";
import { Button } from "./ui/Button";

/**
 * "☆ Save" for a card: saves through `POST /api/travel/saved` (computer and phone, in the page and in the chat).
 *
 * @param props - `body`: what to save (travel-saved.ts `flightSaveBody` / `staySaveBody`), or undefined when it cannot be saved.
 */
export function SaveButton({ body }: { body: Record<string, unknown> | undefined }) {
  const [done, setDone] = useState(false);
  if (!body) return null;
  const save = () => void api("/api/travel/saved", { method: "POST", body }).then(() => (setDone(true), toast(L("נשמר בשמורים", "Saved"))), (e: Error) => toast(e.message));
  return <Button variant="quiet" className="ts-save" aria-pressed={done} onClick={save}>{done ? "★" : "☆"} {done ? L("נשמר", "Saved") : L("שמור", "Save")}</Button>;
}

/** "☆ Save" for a flight option (the Travel page's cards and details sheet). */
export function SaveFlight({ r, data }: { r: FlightRowData; data: Pick<FlightRowsData, "query"> }) {
  return <SaveButton body={flightSaveBody(r, data)} />;
}

/** "☆ Save" for a stay (the stays panel, in the page and in the chat). */
export function SaveStay({ s, d }: { s: StayCardData; d: Pick<StaysData, "query"> }) {
  return <SaveButton body={staySaveBody(s, d)} />;
}

/** "☆ Save" for a tour with a price (the tours panel, in the page and in the chat). */
export function SaveTour({ t, d }: { t: TourCardData; d: Pick<ToursData, "query"> }) {
  return <SaveButton body={tourSaveBody(t, d)} />;
}
