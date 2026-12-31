// A phone's way into a session by its join code: it looks with a pass, which only this page holds, and a tap turns the pass
// into a seat, whose key stays on the phone until the server says that it opens nothing (no clock of the phone's decides
// that: a session may be made longer unheard), so a tab closed and opened again has its seat back. One nobody comes back to
// is old-seat.js.
// No DOM here: join.js draws, a test runs it against the Worker.
/** @import {JoinView} from "../../../src/shared/contract/join.ts" */
import { refOf } from "../core/store.js";

/** Where a phone keeps its seat, a `Kept` as JSON; the library puts the owner's own there (library/two-phones.js). */
export const SEAT_KEY = "bloop.seat";
const HELD = /** @type {JoinView} */ ({ state: "open", paused: false, seated: true });

/**
 * `endsAt`: the end it heard last (old-seat.js). `own`: the owner's, of a game with no Screen.
 * @typedef {{key: string, code: string, endsAt?: number, own?: boolean}} Kept
 * @typedef {{ok: true, credential: string, view: JoinView} | {ok: false, error: string}} Way
 */

/**
 * @param {{
 *   api: {get: (path: string, auth: string) => Promise<any>,
 *     post: (path: string, body: object, auth: string | null, timeout: boolean) => Promise<any>},
 *   store: {get: (key: string) => string | null, set: (key: string, value: string) => void, remove: (key: string) => void},
 * }} deps
 */
export function joinSeat({ api, store }) {
  /** What a tap is sent with: the pass of this page, once a code let it look, or the seat it has already. @type {string | null} */
  let pass = null;

  /** The seat this phone holds. @returns {Kept | null} */
  function kept() {
    try {
      const seat = JSON.parse(store.get(SEAT_KEY) ?? "null");
      return seat?.key ? seat : null;
    } catch {
      return null;
    }
  }

  /** Drops the seat if `dead` is its key: another session's pass is not. @param {string} dead */
  const forget = (dead) => void (kept()?.key === dead && store.remove(SEAT_KEY));

  /** Whether a refusal says that the seat is no more. @param {Way} way */
  const gone = (way) => !way.ok && (way.error === "pairing_invalid" || way.error === "screen_gone");

  /** @param {Kept} seat @returns {Promise<Way>} */
  async function back(seat) {
    const res = await api.get("/j/state", seat.key);
    if (res.ok) return { ok: true, credential: seat.key, view: res.value };
    // Told to wait, not that the seat is gone: it shows, and the channel or the next poll says how it stands.
    if (res.error === "rate_limited") return { ok: true, credential: seat.key, view: HELD };
    if (gone(res)) forget(seat.key);
    return res;
  }

  return {
    kept,
    forget,
    back,
    /** The page opened: its seat of before, or a look through the code. Takes no seat (CROWD-07). @param {string | null} code @returns {Promise<Way>} */
    async enter(code) {
      const seat = kept();
      if (seat && (code === null || code === seat.code)) {
        const way = await back(seat);
        if (way.ok) pass = seat.key;
        // A seat that is gone under this page's own code: the code is dead with it, so nothing more is asked.
        if (!gone(way) || code === seat.code) return way;
      }
      if (code === null) return { ok: false, error: "code_unknown" };
      const res = await api.post("/j/open", { code }, null, true);
      if (!res.ok) return res;
      const /** @type {string} */ looking = res.value.pass;
      pass = looking;
      // A new code of the session this phone already sits in: one phone, one seat.
      const held = kept();
      if (held && refOf(held.key) === refOf(looking)) {
        const way = await back(held);
        if (way.ok) {
          pass = held.key;
          store.set(SEAT_KEY, JSON.stringify({ ...held, code }));
        }
        if (!gone(way)) return way;
      }
      return { ok: true, credential: looking, view: res.value.view };
    },
    /**
     * The tap: a seat, or with one a side of the game. Sent again after a lost answer it is the same one, under its first name.
     * @param {string} code @param {string} [name] as it was typed; none for a side, whose seat has one @returns {Promise<Way>}
     */
    async take(code, name) {
      if (!pass) return { ok: false, error: "code_unknown" };
      // Nothing typed is not sent, so that a server from before nicknames still takes the tap.
      const res = await api.post("/j/seat", name ? { name } : {}, pass, true);
      if (!res.ok) return res;
      const { key, view } = res.value;
      pass = key;
      store.set(SEAT_KEY, JSON.stringify({ key, code }));
      return { ok: true, credential: key, view };
    },
  };
}
