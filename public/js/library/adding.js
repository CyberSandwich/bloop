// Adding files to /library: Upload and Add Files open the pickers, a paste of files and a drop from the computer (dnd.js
// hands its walked files to `intake.take`) go the same way. A picker opens in the tap itself (Safari refuses one a lazy
// hop later); what it chooses goes to the upload region (upload.js), loaded on the first intent.
/** @import {Host} from "./commands.js" */
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { openMenu } from "../core/menu.js";
import { toast } from "../core/toast.js";
import { byId } from "../core/ui.js";
import { register } from "./commands.js";
import { LIBRARY_ICONS } from "./icons.js";
import { ready } from "./pending.js";
import { ACCEPT } from "./preflight.js";
import { store } from "./state.js";

/** @type {Host} */
let host = { load() {}, ready: Promise.resolve() };

/** Files from the computer, walked to their files, and the folder they land in (null: the top). */
export const intake = {
  take: (/** @type {File[]} */ files, /** @type {string | null} */ to) =>
    void ready("upload", C.act.upload).then((up) => up?.take(files, to, host)),
};

const pickFiles = /** @type {HTMLInputElement} */ (byId("pick"));
const pickFolder = /** @type {HTMLInputElement} */ (byId("pick-dir"));
pickFiles.accept = ACCEPT;
/** The folder a pick lands in travels with the choice; a dialog closed without a choice leaves it until the next pick sets it. */
let landing = /** @type {string | null} */ (null);
for (const picker of [pickFiles, pickFolder])
  picker.addEventListener("change", () => {
    const files = [...(picker.files ?? [])];
    picker.value = "";
    if (files.length) intake.take(files, landing);
  });

/** Where a new item goes: the folder in view, else (Recents, a type, a search, Trash) the top. */
const here = () => {
  const s = store.get();
  return s.view === "files" && s.found === null ? s.folder : null;
};

/** Says why nothing can be added now (uploads paused, no space left); true when a pick may go on. */
function canAdd() {
  const answer = store.get().answer;
  if (!answer) return false;
  const { used, reserved, limit } = answer.quota;
  /** @type {import("../core/toast.js").Toast | null} */
  const why =
    answer.switches?.uploads !== "on"
      ? { title: C.up.paused, body: C.up.pausedBody, tone: "warning" }
      : used + reserved >= limit
        ? { title: C.up.full, body: C.up.fullBody, tone: "error" }
        : null;
  if (why) toast(why);
  return why === null;
}

/** @param {"files" | "folder"} what @param {string | null} to */
function pick(what, to) {
  if (!canAdd()) return;
  landing = to;
  (what === "folder" ? pickFolder : pickFiles).click();
}

/**
 * Upload with nothing said of what: the phone picks files at once (its pickers choose nothing else); a desk asks Files or
 * Folder in a small menu by the button (a dialog picks one or the other, never both).
 * @param {string | null} to @param {HTMLElement | null} opener
 */
function ask(to, opener) {
  if (store.get().layout === "phone" || !opener) return pick("files", to);
  openMenu({
    opener,
    label: C.act.upload,
    look: "fm-menu",
    items: [
      { label: M.pickFiles, icon: LIBRARY_ICONS.file, run: () => pick("files", to) },
      { label: M.pickFolder, icon: LIBRARY_ICONS.folder, run: () => pick("folder", to) },
    ],
  });
}

/** The control last pressed: a tap does not focus a button in Safari, so the focus alone cannot say which was tapped. */
let pressed = /** @type {Element | null} */ (null);
document.addEventListener("pointerdown", (e) => (pressed = e.target instanceof Element ? e.target : null), true);

/** The button a command was tapped on, or reached by the keyboard, for its menu. @param {string} act */
const opener = (act) => {
  const at =
    (pressed ?? document.activeElement)?.closest(`[data-act="${act}"]`) ??
    document.activeElement?.closest(`[data-act="${act}"]`);
  return at instanceof HTMLElement ? at : null;
};

register([
  {
    // "files" or "folder" from a menu that already asked; none from the bar's button, which asks.
    id: "upload",
    label: C.act.upload,
    keys: [],
    when: () => true,
    part: "upload",
    run(arg, page) {
      host = page;
      if (arg === "files" || arg === "folder") pick(arg, here());
      else ask(here(), opener("upload"));
    },
  },
  {
    // An empty folder's Add Files: into that folder ("root": the top).
    id: "upload-to",
    label: C.act.upload,
    keys: [],
    when: () => true,
    part: "upload",
    run(arg, page) {
      host = page;
      const to = !arg || arg === "root" ? null : arg;
      ask(to, opener("upload-to"));
    },
  },
]);

// A paste of files from the computer lands where a new item goes; a paste into a field is the field's.
document.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length === 0 || (e.target instanceof Element && e.target.closest("input, textarea"))) return;
  e.preventDefault();
  if (canAdd()) intake.take(files, here());
});
