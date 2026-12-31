// The phone page's list: asks the server for the files and their folders, and says which ticked files Approve waits
// for. The rows to tick are the chooser's (phone/choose.js), a session's the items' (phone/items.js).
/** @import {ListFolder} from "../../../src/shared/protocol.ts" */
import { loadFiles } from "../core/files.js";
import { api, c } from "./page.js";
import { shareOf } from "./share.js";

/** What is ticked, as the server takes it. A guest's links go by their addresses: no list of the server's has them. */
export function ticked() {
  const kept = c.sessionLibrary;
  const isStaged = (/** @type {string} */ id) => !!c.view?.staged.some((r) => r.id === id);
  const staged = c.selected.filter(isStaged);
  const links = kept?.links(c.selected) ?? [];
  return {
    ids: c.selected.filter((id) => !isStaged(id) && !kept?.isLink(id)),
    ...(staged.length && { staged }),
    ...(links.length && { links }),
  };
}

/** @param {{render: () => void, fail: (code: import("../../../src/shared/protocol.ts").ErrorCode, retry?: (() => void) | null) => void}} page */
export function createList({ render, fail }) {
  /** The pairing whose list is on its way. @type {string | null} */
  let listing = null;
  /** The folders the listed files sit in, as GET /api/files last answered. @type {ListFolder[]} */
  let folders = [];

  /** The staged files Approve waits for: ticked and still arriving. */
  const heldIds = () => c.selected.filter((id) => c.view?.staged.some((r) => r.id === id && !r.ready));
  /** An add just picked and not yet on the server, which Approve waits for too. @param {import("../types.js").AddRec} a */
  const unstaged = (a) => !a.fileId && (a.state === "preparing" || a.state === "uploading");

  /** How many files Approve waits for (D10), a new module's among them. */
  const holding = () => heldIds().length + c.adds.filter(unstaged).length + (c.making ? 1 : 0) + (c.coming?.n ?? 0);

  /**
   * How far the files Approve waits for are, together: their bytes sent over their bytes, from the adds this page sends
   * (a refused or failed add is never waited for; a staged file this page has no add for, after a reload, adds none).
   */
  function heldShare() {
    const ids = heldIds();
    const held = c.adds.filter((a) => (a.fileId ? ids.includes(a.fileId) : unstaged(a)));
    return shareOf(held) ?? c.coming?.share ?? 0;
  }

  /**
   * The list again: the chooser ticks it afresh once it is in (a demo's deck, a live one's preselected).
   * @param {(code: import("../../../src/shared/protocol.ts").ErrorCode) => void} [lost] told of a failure in place of the page
   */
  async function listFiles(lost) {
    const pid = /** @type {string} */ (c.pid);
    c.files = null;
    render();
    listing = pid;
    c.listedAt = Date.now();
    /** The account's pairing: its library and its storage are for no other. */
    const own = c.info?.mode === "live" && c.info.kind === "owner";
    const whose = () => api.get("/api/me");
    // Whose files they are is asked in the same go, so the list comes once and as what it is: once more where no answer came,
    // since the library hangs on it. The library that is in already has said so, and is read again for what changed since.
    const [res, me] = await Promise.all([
      loadFiles(api, pid),
      own && !c.reload ? whose().then((r) => (r.ok ? r : whose())) : null,
      c.reload?.(true),
    ]);
    // Another code was scanned meanwhile, and its list is asked for by itself.
    if (c.pid !== pid) return;
    listing = null;
    const who = me?.ok ? me.value : null;
    if (!res.ok) {
      if (lost) return lost(res.error);
      if (res.error === "auth_required") c.graph = who?.source === "graph";
      return fail(res.error, () => listFiles());
    }
    folders = res.folders;
    c.files = res.files;
    c.modules = res.modules;
    c.preselected = res.preselected;
    // No answer takes nothing back of what an earlier one said; a demo and a guest have none of it, whoever is signed in here.
    if (!own || (me ? me.ok : !c.reload)) {
      c.quota = who?.quota ?? null;
      // Only the Graph source has an account to disconnect; the mock and demo sources answer `source: mock`.
      c.account = who?.source === "graph" && who?.signedIn === true;
      c.library = who?.source === "library";
    }
    render();
  }

  return {
    holding,
    heldShare,
    listFiles,
    /** The folders of the list in `c.files`. */
    folders: () => folders,
    /** Asked for once: a confirmed push can beat the answer. */
    listOwn: () => {
      if (!c.files && listing !== c.pid) listFiles();
    },
  };
}
