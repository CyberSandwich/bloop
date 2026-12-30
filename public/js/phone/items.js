// A session's items on the phone (lazy: phone.js asks for it once the claim is in, so it is ready at the approval): one
// row each, and the ask a link's row makes of the screen (core/link-ask.js).
/** @import {Item, PhoneView} from "../../../src/shared/protocol.ts" */
import { thumbOf } from "../core/demo.js";
import { linkRow, picFace, splitAt } from "../core/rows.js";
import { byId, el } from "../core/ui.js";
import { c, look } from "./page.js";
import { linked } from "./states.js";

/**
 * @param {(view: PhoneView) => void} onView
 * @returns {(v: PhoneView | null, tap: boolean) => void} called at each render: the view whose items show, or null for
 *   none, and whether the remote takes a tap
 */
export function mount(onView) {
  const fileList = byId("file-list");
  /** Link rows show and ask the screen (LINK-02). */
  let asks = false;
  let asked = false;
  /** core/link-ask.js, once in: while it is not, a link's row opens on the phone. @type {(() => void) | null} */
  let answered = null;

  /** With the remote (`tap`), a file's row is a button that puts it on the screen. */
  function buildItems(/** @type {Item[]} */ items, /** @type {boolean} */ tap) {
    const had = document.activeElement?.getAttribute("data-id");
    const split = splitAt(items);
    fileList.replaceChildren(
      ...items.map((item, i) => {
        const face = picFace(item, thumbOf(item, look()));
        // Never a `shown` command (LINK-01), never marked as on the screen: its tap asks the screen to open it (LINK-02,
        // core/link-ask.js), and opens it here only while that has not loaded.
        if (item.kind === "link")
          return el("li", { "data-link": item.id, ...(i === split ? { class: "split" } : {}) }, [
            linkRow(item.url, "row", face),
          ]);
        const button = tap && item.kind === "file";
        /** @type {Record<string, string>} */
        const attrs = button ? { type: "button", class: "row", "data-id": item.id } : { class: "row" };
        return el("li", {}, [el(button ? "button" : "div", attrs, face)]);
      }),
    );
    if (had) /** @type {HTMLElement | null} */ (fileList.querySelector(`[data-id="${had}"]`))?.focus();
  }

  return function sync(v, tap) {
    if (v) {
      // Rebuilt by content: a rebuild loses focus.
      const [rows, source] = [String(tap), JSON.stringify(v.items)];
      if (c.rows !== rows || c.source !== source) buildItems(v.items, tap);
      [c.rows, c.source] = [rows, source];
    }
    asks = linked(v);
    if (asks && !asked) {
      asked = true;
      import("../core/link-ask.js").then(
        (m) => {
          answered = m.mount(c, onView, () => asks);
        },
        () => {},
      );
    }
    answered?.();
  };
}
