/**
 * The answer in light mode (a game runs, the big model is unloaded) when the small CPU model has no turn to give:
 * the message must NOT fall through to the chat's own local model, which could load into the game's card. A fixed
 * one-line answer goes through the gate's slot instead, in the language of the message.
 */
import type { GateTurn } from "@kesher/agent";
import { hasHebrew } from "@kesher/shared";

/** The line shown, Hebrew for a Hebrew message and English otherwise. */
export function busyLine(text: string): string {
  return hasHebrew(text) ? "המודל הקטן עסוק כרגע (משחק רץ ושומר על כרטיס המסך). נסו שוב בעוד רגע." : "The small model is busy right now (a game is running and the graphics card is kept free). Try again in a moment.";
}

/**
 * A gate turn that answers with {@link busyLine} and calls no tool and no model.
 *
 * @param text - The user's message (picks the language).
 * @returns A turn for the gate slot of the router's answer.
 */
export function busyGateTurn(text: string): GateTurn {
  const line = busyLine(text);
  return {
    modelId: "kesher/busy",
    tools: [],
    model: async (_request, _signal, onText) => {
      onText(line);
      return { text: line, toolCalls: [] };
    },
  };
}
