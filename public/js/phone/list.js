// The phone page's list: in a session, the items shown (the files to tick are the chooser's, phone/choose.js). It also
// asks the server for the files and their folders, and says which ticked files Approve waits for.
/** @import {Item, ListFolder} from "../../../src/shared/protocol.ts" */
import { thumbOf } from "../core/demo.js";
import { loadFiles } from "../core/files.js";
import { linkRow, picFace, splitAt } from "../core/rows.js";
import { byId, el } from "../core/ui.js";
import { api, c, look } from "./page.js";

/** @param {{render: () => void, fail: (code: import("../../../src/shared/protocol.ts").ErrorCode, retry?: (() => void) | null) => void}} page */
export function createList({ render, fail }) {
  const fileList = byId("file-list");
  let listing = false;
  /** The folders the listed files sit in, as GET /api/files last answered. @type {ListFolder[]} */
  let folders = [];

  /** An added file's staged id: the ids ticked besides the list's own. */
  const isStaged = (/** @type {string} */ id) => !!c.view?.staged.some((r) => r.id === id);

  /** The staged files Approve waits for: ticked and still arriving. */
  const heldIds = () => c.selected.filter((id) => c.view?.staged.some((r) => r.id === id && !r.ready));
  /** An add just picked and not yet on the server, which Approve waits for too. @param {import("../types.js").AddRec} a */
  const unstaged = (a) => !a.fileId && (a.state === "preparing" || a.state === "uploading");

  /** How many files Approve waits for (D10). */
  const holding = () => heldIds().length + c.adds.filter(unstaged).length;

  /**
   * How far the files Approve waits for are, together: their bytes sent over their bytes, from the adds this page sends
   * (a refused or failed add is never waited for; a staged file this page has no add for, after a reload, adds none).
   */
  function heldShare() {
    const ids = heldIds();
    const held = c.adds.filter((a) => (a.fileId ? ids.includes(a.fileId) : unstaged(a)));
    const total = held.reduce((n, a) => n + a.size, 0);
    return total ? held.reduce((n, a) => n + a.size * Math.min(1, a.fraction ?? 0), 0) / total : 0;
  }

  /** With the remote (`tap`), a file's row is a button that puts it on the screen. */
  function buildItems(/** @type {Item[]} */ items, /** @type {boolean} */ tap) {
    const had = document.activeElement?.getAttribute("data-id");
    const split = splitAt(items);
    fileList.replaceChildren(
      ...items.map((item, i) => {
        const face = picFace(item, thumbOf(item, look()));
        // A link opens here, in a new tab: never a `shown` command (LINK-01), never marked as on the screen. With the
        // remote, its tap asks the screen to open it instead (LINK-02, core/link-ask.js).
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

  /** The list again: the chooser ticks it afresh once it is in (all of a demo's, none of a live one's). */
  async function listFiles() {
    c.files = null;
    render();
    listing = true;
    const res = await loadFiles(api, /** @type {string} */ (c.pid));
    listing = false;
    if (!res.ok) return fail(res.error, listFiles);
    folders = res.folders;
    c.files = res.files;
    render();
    c.account = c.info?.mode === "live" && (await signedInToOneDrive());
    render();
  }

  /** Only the Graph source has an account to disconnect; the mock and demo sources answer `source: mock`. */
  async function signedInToOneDrive() {
    const res = await api.get("/api/me");
    return res.ok && res.value?.source === "graph" && res.value?.signedIn === true;
  }

  return {
    buildItems,
    isStaged,
    holding,
    heldShare,
    listFiles,
    /** The folders of the list in `c.files`. */
    folders: () => folders,
    /** The list is an owner's (a guest's is its own added files), and asked for once: a confirmed push can beat the answer. */
    listOwn: (/** @type {import("../../../src/shared/protocol.ts").PhoneView["kind"]} */ kind) => {
      if (kind !== "guest" && !c.files && !listing) listFiles();
    },
  };
}
