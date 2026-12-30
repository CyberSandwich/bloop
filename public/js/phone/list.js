// The phone page's list: asks the server for the files and their folders, and says which ticked files Approve waits
// for. The rows to tick are the chooser's (phone/choose.js), a session's the items' (phone/items.js).
/** @import {ListFolder} from "../../../src/shared/protocol.ts" */
import { loadFiles } from "../core/files.js";
import { api, c } from "./page.js";

/** @param {{render: () => void, fail: (code: import("../../../src/shared/protocol.ts").ErrorCode, retry?: (() => void) | null) => void}} page */
export function createList({ render, fail }) {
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

  /** The list again: the chooser ticks it afresh once it is in (a demo's deck, none of a live one's). */
  async function listFiles() {
    c.files = null;
    render();
    listing = true;
    const res = await loadFiles(api, /** @type {string} */ (c.pid));
    listing = false;
    if (!res.ok) {
      if (res.error === "auth_required") {
        const me = await api.get("/api/me");
        c.graph = me.ok && me.value?.source === "graph";
      }
      return fail(res.error, listFiles);
    }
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
