// The Library page's own region: what stands around its list (around.js), what a member's library adds (own.js), and what no
// other page has, the way to Admin and what a public page's Save to Library sends here. None is part of first paint (the
// list is), so they load after it (their styles are in the lazy table).
/** @import {createStore} from "./state.js" */
/** @import {Host} from "./commands.js" */
import { M } from "../core/copy-library-menus.js";
import { didntLoad } from "../core/did-not-load.js";
import { toast } from "../core/toast.js";
import { mountAround } from "./around.js";
import { mountOwn } from "./own.js";
import { need } from "./regions.js";
import { mountAdmin } from "./storage.js";
import { idle } from "./viewing.js";

/** @param {ReturnType<typeof createStore>} state @param {Host} host */
export function mountChrome(state, host) {
  mountAround(state, host);
  mountOwn(state, host);
  mountAdmin(state);
  // A public page's Save to Library (page/save.js) arrives in the address.
  if (/[?&](save|folders)=/.test(location.search))
    void need("fromPage").then((m) => (m ? m.save(state, host) : toast(didntLoad(M.cmd.save))));
  idle(() => void import("../join/old-seat.js").then((m) => m.dropOld()).catch(() => {}));
}
