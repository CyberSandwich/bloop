// What becomes of a kept seat (join/seat.js) once its page is closed: it carries its session's end, and past that a later
// visit to /j, /code or the library drops it, once the server says that it opens nothing: a session may be made longer
// unheard, and the phone's clock may be wrong. Lazy.
import { createApi } from "../core/api.js";
import { pidStore } from "../core/store.js";
import { joinSeat, SEAT_KEY } from "./seat.js";

/** @typedef {Parameters<typeof joinSeat>[0]} Deps */

const seatIn = (/** @type {Deps["store"]} */ store, api = createApi()) => joinSeat({ api, store });

/** The end as the newest view tells it. @param {string} key whose view it was; a pass is no seat @param {number | undefined} endsAt */
export function noteEnd(key, endsAt, /** @type {Deps["store"]} */ store = pidStore()) {
  const seat = seatIn(store).kept();
  if (endsAt && seat?.key === key && seat.endsAt !== endsAt) store.set(SEAT_KEY, JSON.stringify({ ...seat, endsAt }));
}

/** One whose end was never heard counts as past it. @param {Partial<Deps>} [deps] */
export async function dropOld({ api, store = pidStore() } = {}) {
  const seat = seatIn(store, /** @type {ReturnType<typeof createApi> | undefined} */ (api));
  const held = seat.kept();
  const { endsAt } = held ?? {};
  if (!held || (endsAt && Date.now() < endsAt)) return;
  const way = await seat.back(held);
  if (way?.ok && way.view.state === "open" && !way.view.paused) noteEnd(held.key, way.view.endsAt, store);
}

/** After a log-out: the owner's own key goes (library/two-phones.js), a friend's seat, which needs no account, stays. */
export function dropOwn(store = pidStore()) {
  if (seatIn(store).kept()?.own) store.remove(SEAT_KEY);
}

/**
 * After a log-out the member asked for, not after a log-in that ran out: the games played in the library go
 * (library/module-view.js), so whoever uses this browser next finds none.
 */
export function dropGames() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith("bloop.module.")) localStorage.removeItem(key);
  } catch {
    // storage blocked: nothing was kept
  }
}
