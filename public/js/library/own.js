// What a member's own library adds to the list, wherever it is shown: adding files, Your Page, Preselect for Approval and its
// marks, and the uploads this page lost or another began. The Library has it from the start; the page where files are chosen
// once the account is known to have a library (phone/own-library.js).
/** @import {Host} from "./commands.js" */
import "./adding.js";
import "./marks.js";
import { mountPreselect } from "./preselect.js";
import { need } from "./regions.js";
import { idle } from "./viewing.js";
import { mountYourPage } from "./your-page.js";

/** @param {import("./state.js").Keeper} state @param {Host} host */
export function mountOwn(state, host) {
  mountYourPage(state, host);
  mountPreselect();
  // Uploads the page lost (a reload) are listed as paused rows, and a conversion under way is followed: the upload
  // region starts once the page is idle.
  idle(() => void need("upload"));
}
