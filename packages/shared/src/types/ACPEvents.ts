/**
 * AG-UI / ACP typed event schema for the social-to-map pipeline (Roee, 14.12).
 *
 * Three event kinds flow from the extraction daemon to the UI over the agent
 * event stream:
 *
 * - {@link PipelineProgressEvent}: extraction stage updates (fetching,
 *   transcribing, geocoding, …) so the UI can stream live progress.
 * - {@link ReviewCardsEvent}: multi-pin review cards — candidate places the
 *   user can edit before anything is written.
 * - {@link ApprovalRequestEvent}: daemon-validated approvals — pin writes are
 *   blocked until the user confirms explicitly (an approval decision event
 *   answers the request).
 */

/** The base every pipeline event extends: a type tag and a timestamp. */
export interface ACPBaseEvent {
  /** Discriminant of the event, e.g. "pipeline.progress". */
  type: ACPEventType;
  /** Unix epoch milliseconds of when the daemon emitted the event. */
  timestamp: number;
  /** The run this event belongs to. */
  runId: string;
}

/** Every event type this schema defines. */
export type ACPEventType =
  | "pipeline.progress"
  | "pipeline.review_cards"
  | "pipeline.approval_request"
  | "pipeline.approval_decision";

/** The extraction stages the pipeline streams through. */
export type PipelineStage =
  | "fetching"
  | "transcribing"
  | "geocoding"
  | "review"
  | "done";

/**
 * Pipeline progress: the UI streams this to show which stage the extraction
 * is in now (fetching, transcribing, geocoding, …).
 */
export interface PipelineProgressEvent extends ACPBaseEvent {
  type: "pipeline.progress";
  payload: {
    /** The stage that is running now. */
    stage: PipelineStage;
    /** Human-readable detail, e.g. "geocoding 12/40 places". */
    note?: string;
    /** 0..1 overall progress, when the daemon can estimate it. */
    fraction?: number;
  };
}

/** One candidate place on a review card (a map pin before it is written). */
export interface ReviewPin {
  /** Stable id within the card set, e.g. "pin-3". */
  id: string;
  /** Place name as extracted from the post. */
  name: string;
  /** [lat, lng], when geocoding found a match. */
  latLng?: [number, number];
  /** Geocoding confidence 0..1, when known. */
  confidence?: number;
  /** The user's edit of the pin's note, kept across redraws. */
  note?: string;
}

/**
 * Multi-pin review cards: a batch of candidate places shown for review.
 * Nothing here is written until an approval decision arrives.
 */
export interface ReviewCardsEvent extends ACPBaseEvent {
  type: "pipeline.review_cards";
  payload: {
    /** The card's id; the approval request references it. */
    cardId: string;
    /** All candidate pins on the card. */
    pins: ReviewPin[];
  };
}

/**
 * Daemon-validated approval request: the daemon checked the proposed pin
 * writes (bounds, duplicates, schema) and asks the user to confirm. Pin
 * writes stay blocked until the matching {@link ApprovalDecisionEvent}.
 */
export interface ApprovalRequestEvent extends ACPBaseEvent {
  type: "pipeline.approval_request";
  payload: {
    /** The review card this request is about. */
    cardId: string;
    /** The pins proposed for writing, daemon-validated. */
    pins: ReviewPin[];
    /** What the daemon's validation said about them. */
    validation: {
      /** Whether the pins passed the daemon's checks. */
      ok: boolean;
      /** Warnings or errors, one line each. */
      messages?: string[];
    };
    /** Unix epoch ms after which the request expires (the UI greys it out). */
    expiresAt?: number;
  };
}

/** The user's explicit answers to an approval request. */
export type ApprovalDecisionKind = "approved" | "rejected" | "edited";

/**
 * The user's decision: only after this does the daemon write pins. With
 * "edited", `pins` carries the user's corrected set.
 */
export interface ApprovalDecisionEvent extends ACPBaseEvent {
  type: "pipeline.approval_decision";
  payload: {
    /** The card the decision answers. */
    cardId: string;
    /** What the user chose. */
    decision: ApprovalDecisionKind;
    /** The (possibly edited) pins to write, for "approved" and "edited". */
    pins?: ReviewPin[];
  };
}

/** Any event of this schema. */
export type ACPEvent =
  | PipelineProgressEvent
  | ReviewCardsEvent
  | ApprovalRequestEvent
  | ApprovalDecisionEvent;
