// What a member's own library adds to the list, wherever it is shown: adding files, Your Page, Preselect for Approval and its
// marks, and the uploads this page lost or another began. The Library has it from the start; the page where files are chosen
// once the account is known to have a library (phone/own-library.js).
/** @import {Host} from "./commands.js" */
import "./adding.js";
import "./marks.js";
import { PICTURE_MS } from "../shared/units.js";
import { mountPreselect } from "./preselect.js";
import { need } from "./regions.js";
import { idle } from "./viewing.js";
import { mountYourPage } from "./your-page.js";

/** @param {import("./state.js").Keeper} state @param {Host} host */
export function mountOwn(state, host) {
  mountYourPage(state, host);
  mountPreselect();
  // The pictures' addresses run out while a page stands open: the library is read again for new ones. One that fails
  // sooner is missing for another reason, which a read would not mend.
  let read = Date.now();
  state.on(["read"], () => {
    read = Date.now();
  });
  // A picture's error does not bubble: it is caught on its way down.
  document.addEventListener(
    "error",
    (e) => {
      if (e.target instanceof HTMLImageElement && Date.now() - read >= PICTURE_MS) void host.load();
    },
    true,
  );
  // Uploads the page lost (a reload) are listed as paused rows, and a conversion under way is followed: the upload
  // region starts once the page is idle.
  idle(() => void need("upload"));
}
