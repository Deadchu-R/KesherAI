/** One daemon-resolved candidate. IDs are scoped to a single review. */
export interface PlacePin {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
}

export type PlaceStage = "fetching" | "transcribing" | "geocoding";

/** ACP extension notification for one extraction session. */
export interface PlaceUpdate {
  method: "session/update";
  params: {
    sessionId: string;
    update: { sessionUpdate: "agent_message_chunk"; content: { type: "text"; text: string }; _meta: { agUi: PlaceEvent } };
  };
}

/** AG-UI events carried as the payload of an ACP session update. */
export type PlaceEvent =
  | { type: "STEP_STARTED"; stepName: PlaceStage }
  | { type: "CUSTOM"; name: "places.review"; value: { reviewId: string; pins: PlacePin[] } }
  | { type: "CUSTOM"; name: "places.saved"; value: { reviewId: string; pins: PlacePin[] } };

/** Only IDs return to the daemon. Coordinates always come from its pending review. */
export interface PlaceApproval {
  reviewId: string;
  confirmed: true;
  pinIds: string[];
}
