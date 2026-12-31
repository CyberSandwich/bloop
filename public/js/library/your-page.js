// Your Page's own parts (page-space.js) come when its space is first opened, or changed from elsewhere (a drop on its name in the
// sidebar), since they make a change public; the first load holds only the wait for that. What waits there from an earlier
// visit is asked for before anything here can change it, as only its owner's Confirm may make that public.
/** @import {Host} from "./commands.js" */
import { createApi } from "../core/api.js";
import { F } from "../core/copy-library.js";
import { didntLoad } from "../core/did-not-load.js";
import { styled } from "../core/sheet.js";
import { toast } from "../core/toast.js";
import { atPage } from "./places.js";

const api = createApi();

/** @param {import("./state.js").Keeper} state @param {Host} host */
export function mountYourPage(state, host) {
  let asked = false;
  /** What lay on it at the first look. @type {string | null} */
  let first = null;
  /** Whether the server said that nothing waits on it. No answer, or one that a change overtook, is a no. @type {Promise<boolean> | null} */
  let clean = null;
  const start = () => {
    const s = state.get();
    if (asked || s.answer?.switches?.public !== "on") return;
    const lies = s.tree && JSON.stringify((s.tree.page?.all ?? []).map((it) => it.id));
    first ??= lies;
    // Opened, its own first read tells what waits.
    const here = atPage(s);
    if (!here) clean ??= api.call("GET", "/api/page").then((res) => res.ok && res.value.waits === false);
    if (!here && (lies === null || lies === first)) return;
    asked = true;
    Promise.all([
      import("./page-space.js"),
      here ? false : clean,
      styled("/css/page-card.css"),
      styled("/css/your-page.css"),
      // Its bar's Private or Public is the switch.
      styled("/css/switch.css"),
    ]).then(
      ([m, nothing]) => m.startYourPage(state, host, nothing === true),
      () => {
        asked = false;
        toast(didntLoad(F.ownPage));
      },
    );
  };
  state.on(["tree", "view", "folder", "space"], start);
  start();
}
