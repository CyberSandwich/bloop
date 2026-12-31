// Present Here: the tab that chose the files is the demo's screen too. An approval puts the first file on that screen; here it
// is taken off again, and the session's files wait on this page for a Present (core/remote-ui.js).
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
import { nextSeq } from "../core/demo.js";
import { api, c } from "./page.js";

/** @param {PhoneView} view as approved @param {(view: PhoneView) => void} setView @returns {Promise<boolean>} false: the file is on the screen still */
export async function listFirst(view, setView) {
  if (view.shown?.present) {
    const off = { ...view.shown, present: false, seq: nextSeq(view.seq, Date.now() + c.skew) };
    const res = await api.post("/api/control", off, c.pid, true);
    if (!res.ok) return false;
    view = res.value;
  }
  c.listAsked = true;
  setView(view);
  return true;
}
