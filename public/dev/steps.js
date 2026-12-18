// What a person does to reach a state, driven on the page that is showing (states.js).

/** The first element for `selector`, or null after `ms`. @param {string} selector */
async function appears(selector, ms = 8000) {
  for (let waited = 0; waited < ms; waited += 50) {
    const found = document.querySelector(selector);
    if (found) return found;
    await new Promise((done) => setTimeout(done, 50));
  }
  return null;
}

/** @param {[string, number][]} named files of that many bytes, as the clipboard or a drag carries them */
const carried = (named) => {
  const data = new DataTransfer();
  for (const [name, size] of named) data.items.add(new File([new Uint8Array(size)], name));
  return data;
};

/**
 * @param {{wait?: string, sel?: string[], click?: string, clickAll?: string, dblclick?: string, act?: string, arg?: string, type?: [string, string], swipe?: [string, number],
 *   drag?: [string, number][], paste?: [string, number][], pick?: [string, number][], offline?: string,
 *   contextmenu?: [string, number, number], toasts?: "tones" | "info" | "all", style?: [string, string, string], key?: [string, string]}[]} steps
 *   contextmenu: a right-click at dx, dy from the element's bottom left, once the regions after first paint are in; key: a
 *   key pressed in the element (a typed name saved with Enter); style: a custom property set on an element
 *   (a pane dragged wide, which the page keeps in no store yet)
 *   dblclick: a double-click on the element (a desk's way to open a row); act: a tap on a command's button once the dock is in,
 *   for a command the window in front has no button for (the page's own dispatch takes it), on the item `arg` (a tap on a row
 *   before the dock is in reaches no command); swipe: a drag of dx px across the element; drag: files held over the page; paste: files pasted onto it; pick: files
 *   chosen in the phone's file input once its list shows; offline: the connection drops once the selector shows
 *   wait: the step starts once the selector shows (a command whose region loads on first use has not acted before then);
 *   sel: the rows selected as a keyboard or the desk's click would, which the phone's tap (it opens) never does
 */
export async function walk(steps) {
  for (const step of steps) {
    // The page repaints in a microtask after a step's tap: the next step looks at what it drew.
    await new Promise((done) => setTimeout(done, 0));
    if (step.wait) await appears(step.wait);
    if (step.sel && (await appears("#side [data-act]"))) (await import("../js/library/commands.js")).select(step.sel);
    // The top row's Add File (the chooser's), or a guest's Add a File in the dock.
    if (step.pick && (await appears("[data-act=add-file]:enabled, [data-action=send-file]"))) {
      const input = /** @type {HTMLInputElement} */ (document.getElementById("file-pick"));
      input.files = carried(step.pick).files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    // A drop or paste is taken once the list has loaded (on /library, once the regions that take it are in).
    if (step.drag || step.paste) await appears(location.pathname === "/library" ? "#side [data-act]" : "#list .fm-row");
    if (step.drag)
      document.body.dispatchEvent(new DragEvent("dragenter", { bubbles: true, dataTransfer: carried(step.drag) }));
    if (step.paste)
      document.body.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: carried(step.paste) }));
    if (step.offline && (await appears(step.offline))) dispatchEvent(new Event("offline"));
    if (step.swipe) {
      const node = await appears(step.swipe[0]);
      if (node) {
        const box = node.getBoundingClientRect();
        const at = (/** @type {string} */ type, /** @type {number} */ dx) =>
          node.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              isPrimary: true,
              clientX: box.left + box.width / 2 + dx,
              clientY: box.top + box.height / 2,
            }),
          );
        at("pointerdown", 0);
        at("pointermove", step.swipe[1] / 2);
        at("pointerup", step.swipe[1]);
        // The next one starts after the page has changed.
        await new Promise((done) => setTimeout(done, 300));
      }
    }
    if (step.type) {
      const field = /** @type {HTMLInputElement | null} */ (await appears(step.type[0]));
      if (field) {
        field.value = step.type[1];
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    if (step.act && (await appears("#side [data-act]"))) {
      // The sidebar is in once the commands the lazy regions register are (the dock may hold no bar to wait for).
      const tap = document.createElement("button");
      tap.dataset.act = step.act;
      if (step.arg) tap.dataset.arg = step.arg;
      document.body.append(tap);
      tap.click();
      tap.remove();
    }
    if (step.contextmenu && (await appears("#side [data-act]"))) {
      const [selector, dx, dy] = step.contextmenu;
      const target = await appears(selector);
      const box = target?.getBoundingClientRect();
      if (target && box)
        target.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: box.left + dx,
            clientY: box.bottom + dy,
          }),
        );
    }
    if (step.key)
      (await appears(step.key[0]))?.dispatchEvent(
        new KeyboardEvent("keydown", { key: step.key[1], bubbles: true, cancelable: true }),
      );
    if (step.click) /** @type {HTMLElement | null} */ (await appears(step.click))?.click();
    if (step.style) {
      const [selector, name, value] = step.style;
      /** @type {HTMLElement | null} */ (await appears(selector))?.style.setProperty(name, value);
    }
    // Toasts held with no timer (the stack holds three): "tones" is a success, a warning and an error over the upload pill
    // mid-progress; "info" is the plain one and one with Undo.
    if (step.toasts === "all" && (await appears("#side [data-act]"))) (await import("./toasts-all.js")).showAllToasts();
    else if (step.toasts && (await appears("#side [data-act]"))) {
      // The words come from the copy owners, so the gallery shows what the app says.
      const [{ toast }, { pill }, { ICONS }, { CHROME_ICONS }, { styled }, { W }, { OFFLINE_TOAST }] =
        await Promise.all([
          import("../js/core/toast.js"),
          import("../js/core/pill.js"),
          import("../js/core/icons.js"),
          import("../js/library/chrome-icons.js"),
          import("../js/core/lazy.js"),
          import("../js/core/copy-library-writes.js"),
          import("../js/shared/errors.js"),
        ]);
      const held = { ms: 0, body: "" };
      if (step.toasts === "info") {
        toast({ ...held, title: W.copied, body: "Lecture 5.pptx", named: true });
        toast({
          ...held,
          ...W.said(W.movedToTrash, ["dataset.zip"]),
          named: true,
          icon: CHROME_ICONS["trash-2"],
          action: { label: "Undo", run: () => {} },
        });
      } else {
        await styled("/css/upload.css");
        pill({
          title: "Lecture 5.pptx",
          line: "2.1 of 4.8 MB",
          fill: 0.43,
          label: "Uploading Lecture 5.pptx",
          glyph: ICONS["file-text"],
          sheen: true,
          slot: [],
        });
        toast({ ...held, title: "5 Uploaded", tone: "success", icon: CHROME_ICONS.upload });
        toast({ ...held, ...OFFLINE_TOAST, icon: CHROME_ICONS["wifi-off"] });
        toast({ ...held, title: W.notSaved, body: W.notSavedLine, tone: "error" });
      }
    }
    if (step.dblclick)
      /** @type {HTMLElement | null} */ (await appears(step.dblclick))?.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true }),
      );
    if (step.clickAll) {
      await appears(step.clickAll);
      /** @type {HTMLElement} */ for (const node of document.querySelectorAll(step.clickAll)) node.click();
    }
  }
}
