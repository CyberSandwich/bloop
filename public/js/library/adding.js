// Adding files to /library: Add Files opens the pickers, a paste of files and a drop from the computer (dnd.js
// hands its walked files to `intake.take`) go the same way. A picker opens in the tap itself (Safari refuses one a lazy
// hop later); what it chooses goes to the upload region (upload.js), loaded on the first intent.
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { libraryAccept, PICTURE_ACCEPT } from "../core/drop.js";
import { ICONS } from "../core/icons.js";
import { openMenu } from "../core/menu.js";
import { toast } from "../core/toast.js";
import { byId, el } from "../core/ui.js";
import { register } from "./commands.js";
import { LIBRARY_ICONS } from "./icons.js";
import { ready } from "./pending.js";
import { destOf } from "./places.js";
import { store } from "./state.js";

/** Files from the computer, walked to their files, and the folder they land in (null: the top). */
export const intake = {
  take: (/** @type {File[]} */ files, /** @type {string | null} */ to, newModule = false) =>
    void ready("upload", C.act.upload).then((up) => up?.take(files, to, newModule)),
};

const pickFiles = /** @type {HTMLInputElement} */ (byId("pick-files"));
const pickFolder = /** @type {HTMLInputElement} */ (byId("pick-dir"));
/** The folder a pick lands in travels with the choice; a dialog closed without a choice leaves it until the next pick sets it. */
let landing = /** @type {string | null} */ (null);
for (const picker of [pickFiles, pickFolder])
  picker.addEventListener("change", () => {
    const files = [...(picker.files ?? [])];
    picker.value = "";
    if (files.length) intake.take(files, landing);
  });

/** Says why nothing can be added now (uploads paused, no space left); true when a pick may go on. */
function canAdd() {
  const { answer, away, show } = store.get();
  // Nor over a session's list, which takes what the library has.
  if (!answer || away || show) return false;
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
  pickFiles.accept = libraryAccept(store.get().answer?.switches);
  (what === "folder" ? pickFolder : pickFiles).click();
}

/**
 * One picture from the computer, stored. Called in the tap, as `pick`. `done` runs once a file was chosen: its id, or null
 * when it did not land.
 * @param {(id: string | null) => void} done
 * @param {{parent?: "picture" | null, prepare?: (file: File) => Promise<File | null>}} [how] `parent` "picture": the page's
 *   own picture, in no list; `prepare`: what is sent in place of the chosen file, null when nothing is
 */
export function pickPicture(done, { parent = null, prepare } = {}) {
  if (!canAdd()) return;
  const picker = el("input", { type: "file", accept: PICTURE_ACCEPT });
  picker.addEventListener("change", async () => {
    const [chosen] = picker.files ?? [];
    if (!chosen) return;
    const file = prepare ? await prepare(chosen) : chosen;
    const up = file && (await ready("upload", C.act.upload));
    done(up ? await up.replace(file, { id: "", parent }, true) : null);
  });
  picker.click();
}

/**
 * Add Files with nothing said of what: the phone picks files at once (its pickers choose nothing else); a desk asks Files or
 * Folder in a small menu by the button (a dialog picks one or the other, never both).
 * @param {HTMLElement | null} opener
 */
function ask(opener) {
  const to = destOf(store.get());
  if (store.get().layout === "phone" || !opener) return pick("files", to);
  openMenu({
    opener,
    label: C.act.upload,
    look: "fm-menu",
    items: [
      { label: M.pickFiles, icon: ICONS.file, run: () => pick("files", to) },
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
    // "files" or "folder" from a menu that already asked, with where they go when that is not the folder in view
    // ("files:<id>", "files:root"); none from the bar's button, which asks.
    id: "upload",
    label: C.act.upload,
    keys: [],
    when: () => true,
    part: "upload",
    run(arg) {
      const [what, to] = (arg ?? "").split(":");
      if (what === "files" || what === "folder") pick(what, destOf(store.get(), to));
      else ask(opener("upload"));
    },
  },
]);

// A paste of files from the computer lands where a new item goes; a paste into a field is the field's.
document.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length === 0 || (e.target instanceof Element && e.target.closest("input, textarea"))) return;
  e.preventDefault();
  if (canAdd()) intake.take(files, destOf(store.get()));
});
