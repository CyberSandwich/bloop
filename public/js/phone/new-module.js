// New Module where files are chosen on the phone (lazy: phone/choose.js asks for it at the tap), at Approve and in the
// + sheet of a running session: the Library's own menu (library/new-module.js). The chosen kind's file goes into the
// owner's library by the Library's upload, the list is read again, as approve takes only what the server listed, and
// the new row is ticked and brought into view. Approve, or the sheet's Add, stays the owner's tap.
import { itemsFull, noRoom } from "../core/copy-add.js";
import { CHOOSER } from "../core/copy-chooser.js";
import { C } from "../core/copy-library-chrome.js";
import { openFileMenu } from "../core/menu-sheet.js";
import { styled } from "../core/sheet.js";
import { toast } from "../core/toast.js";
import { createUploader } from "../core/upload.js";
import { ticksOf, withTicks } from "../library/chosen.js";
import { NEW_MODULE, newModuleItems } from "../library/new-module.js";
import { store } from "../library/state.js";
import { MAX_ITEMS } from "../shared/session.js";
import { c } from "./page.js";
import { askList } from "./pairing-list.js";

/**
 * The file's id in the library once the server holds it, else null. The same game made before is stored again, unasked.
 * @param {File} file @param {(on: boolean) => void} hold told whether the file is on its way: not while it waits for a
 *   network, as Approve does not wait for another file then
 * @returns {Promise<string | null>}
 */
const upload = (file, hold) =>
  new Promise((done) => {
    /** @type {number | undefined} */
    let id;
    let waited = false;
    const uploader = createUploader({
      onChange: (batch) => {
        const snap = batch.files.find((f) => f.id === id);
        if (!snap) return;
        hold(snap.state !== "waiting");
        if (snap.state === "waiting" && !waited) {
          waited = true;
          toast({ title: "Waiting for Network", body: file.name, named: true });
        }
        const held = snap.state === "saved" || snap.state === "unsettled";
        if (!held && !["refused", "canceled", "duplicate"].includes(snap.state)) return;
        id = undefined;
        uploader.dispose();
        done(held ? (snap.fileId ?? null) : null);
      },
    });
    id = uploader.add([file], undefined, undefined, true)[0];
  });

/**
 * @param {typeof c} page
 * @param {{render: () => void}} io
 * @returns {() => Promise<void>} opens the menu
 */
export function mount(page, { render }) {
  let making = false;

  /** The session's items, what is ticked, and the files still on their way, which are ticked once they land. */
  const taken = () =>
    (page.addOpen ? (page.view?.items.length ?? 0) : 0) +
    page.selected.length +
    page.adds.filter((a) => a.state !== "failed" && !page.selected.includes(a.fileId ?? "")).length;

  /** Approve and Add wait while the file is on its way (phone/list.js `holding`). @param {boolean} on */
  const hold = (on) => {
    if (!!page.making === on) return;
    page.making = on;
    render();
  };

  /** @param {File} file */
  async function keep(file) {
    if (making) return;
    making = true;
    const inSheet = page.addOpen;
    try {
      hold(true);
      const fileId = await upload(file, hold);
      if (!fileId) return void toast({ title: "Couldn't Make the File", body: file.name, tone: "error" });
      const res = await askList();
      // The upload names the file; the list, the ticks and approve name its version too (`<file id>:<version>`).
      const entry = res.ok && res.files.find((e) => e.id.split(":")[0] === fileId);
      if (!entry) return void toast({ title: CHOOSER.moduleNotListed, body: file.name, tone: "warning" });
      // The sheet was closed meanwhile: the file stays in the library.
      if (inSheet && !page.addOpen) return;
      // A search would hide the new row.
      page.files = [...(page.files ?? []).filter((e) => e.id !== entry.id), entry];
      // The library's own list names the file alone.
      await page.reload?.();
      const id = page.reload ? fileId : entry.id;
      const s = store.get();
      store.set({ ...withTicks(s, new Set([...ticksOf(s), id])), q: "", found: null });
      render();
      store.flush();
      document.querySelector(`.fm-row[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" });
    } finally {
      making = false;
      // After the tick, so no frame offers Approve without it.
      hold(false);
    }
  }

  return async () => {
    if (making) return;
    if (taken() >= MAX_ITEMS) return void toast({ title: noRoom, body: itemsFull, tone: "warning" });
    await styled("/css/library-menus.css");
    const opener = /** @type {HTMLElement | null} */ (document.querySelector('[data-act="new-module"]')) ?? undefined;
    openFileMenu(store.get().layout === "phone", {
      ...(opener ? { opener } : {}),
      label: NEW_MODULE,
      items: newModuleItems(keep),
      done: C.act.done,
      titled: true,
    });
  };
}
