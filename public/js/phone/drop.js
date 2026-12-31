// How a file reaches the phone page: the picker, a drop anywhere on it, and a row's own buttons. Each feeds core/add.js,
// asked for at the first tap so it loads while the picker is open; a failed load asks again.

import { didntLoad } from "../core/did-not-load.js";
import { toast } from "../core/toast.js";
import { byId } from "../core/ui.js";
import { c } from "./page.js";

/** @param {{render: () => void}} page */
export function createDrop({ render }) {
  const filePick = /** @type {HTMLInputElement} */ (byId("file-pick"));
  /** The state offers a file picker (so a dropped file is welcome too). */
  let canAdd = false;
  let adder = /** @type {Promise<ReturnType<typeof import("../core/add.js").mount>> | null} */ (null);
  const loadAdd = () =>
    (adder ??= import("../core/add.js")
      .then((m) => m.mount(c, { render }))
      .catch((e) => {
        adder = null;
        throw e;
      }));

  /** Picked or dropped files: each a row at once; if core/add.js cannot load, a toast with Reload. */
  function choose(/** @type {ArrayLike<File>} */ files) {
    if (!files.length) return;
    c.error = null;
    c.retry = null;
    // Copied now: the next pick clears the input.
    const picks = Array.from(files);
    loadAdd().then(
      (add) => add.choose(picks),
      () => toast(didntLoad("Upload")),
    );
  }

  /** Opens the native picker; it needs this click as its user gesture. The add module loads while it is open. */
  function pickFile() {
    c.error = null;
    c.retry = null;
    filePick.value = "";
    loadAdd().catch(() => {});
    render();
    filePick.click();
  }

  /** A row's own buttons: Try Again, Resume, and Cancel or Remove. */
  function rowAction(/** @type {string} */ act, /** @type {string} */ key) {
    if (act === "choose") return pickFile();
    const rec = c.adds.find((a) => a.key === key);
    loadAdd().then(
      (add) => {
        if (act === "retry" && rec) add.retry(rec);
        else if (rec) add.cancel(rec);
        // A staged file after a reload: this page holds no record of it.
        else void add.unstage(key);
      },
      () => toast(didntLoad("Upload")),
    );
  }

  filePick.addEventListener("change", () => {
    if (filePick.files?.length) choose(filePick.files);
  });

  // Its hint: core/drag.js, lazy.
  const onDrag = (/** @type {DragEvent} */ e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    // A member's own library takes files as the Library does (library/dnd.js).
    if (c.reload) return;
    e.preventDefault();
    if (e.type === "drop" && canAdd) choose(e.dataTransfer.files);
    import("../core/drag.js").then(
      (m) => m.hint(e.type, canAdd),
      () => {},
    );
  };
  for (const type of ["dragenter", "dragover", "dragleave", "drop"])
    addEventListener(type, /** @type {any} */ (onDrag));

  return {
    pickFile,
    rowAction,
    /** Ends the adds in flight (an approve, a cancel or another code is final for them); the uploader is one pairing's, and goes too. */
    stop() {
      const was = adder;
      adder = null;
      return was?.then((add) => add.stop());
    },
    /** Whether the state shown takes a file. */
    allow: (/** @type {boolean} */ on) => (canAdd = on),
  };
}
