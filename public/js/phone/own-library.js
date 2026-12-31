// A member's own library where files are chosen to be shown (lazy: phone/choose.js asks for it once the account is known to
// have one): the Library's own read, adding, Your Page and marks over the chooser's list, so a row does here all it does there. What
// may be presented stays the pairing's list (`/api/files`), which names a file with its version (`<id>:<version>`).
/** @import {Keeper} from "../library/state.js" */
/** @import {Host} from "../library/commands.js" */
import { ticksOf, withTicks } from "../library/chosen.js";
import { mountOwn } from "../library/own.js";
import { closure } from "../library/places.js";
import { mountRead } from "../library/read.js";

/**
 * Reads the library into the store, and again at each write.
 * @param {import("../core/api.js").Api} api @param {Keeper} store @param {Host} host
 * @param {() => void} came the library is in: at once, or late, where the first read failed and the network came back
 * @returns {Promise<void>} once the first read is over; without an answer the pairing's list serves until one comes
 */
export async function start(api, store, host, came) {
  const load = mountRead(api, store);
  /** The marks this page has met, once the library is in. @type {Set<string> | null} */
  let marks = null;
  await new Promise((/** @type {(over: void) => void} */ over) => {
    store.on(["answer", "error"], (s) => {
      if (marks) return;
      if (s.answer?.files) {
        marks = new Set(s.preselected);
        host.load = load;
        mountOwn(store, host);
        came();
      } else if (s.error) store.set({ error: null });
      else return;
      over();
    });
  });

  // What is preselected here is meant for now too, so it is ticked.
  store.on(["preselected"], (s) => {
    if (!marks) return;
    const had = marks;
    const fresh = s.preselected.filter((id) => !had.has(id));
    marks = new Set(s.preselected);
    const { tree } = s;
    if (tree && fresh.length)
      store.set(withTicks(s, new Set([...ticksOf(s), ...fresh.flatMap((id) => closure(tree, id))])));
  });
}
