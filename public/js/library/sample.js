// Add the Sample Deck (design-surfaces.md "Library"): one POST with an idempotency key, so a doubled tap adds one deck.
import { load } from "./nav.js";
import { refuse, send } from "./writes.js";
export function start() {
  /** @type {string | null} */
  let key = null;
  async function add() {
    key ??= crypto.randomUUID();
    const answer = await send("POST", "/api/library/sample", {}, { "Idempotency-Key": key });
    if (!answer.ok) return refuse(answer);
    key = null;
    await load();
  }
  return { add };
}
