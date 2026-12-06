// Binds the upload engine to the pill: the controls (Cancel, Check Again, Add to Up Next, Choose File), when a face comes
// and goes, the refusal toasts, and the sheet. What each state says is upload-copy.js and upload-faces.js; the engine's
// logic is upload.js. This only reads its snapshots.
/** @import {Batch, FileSnap} from "./upload/rec.js" */
import { styled } from "./lazy.js";
import { closeButton } from "./modal.js";
import { toast } from "./toast.js";
import { el, setText } from "./ui.js";
import { sheetLine, T } from "./upload-copy.js";
import { duplicateFace, glyphOf, pausedFace, SAVED_MS, severalFace, singleFace } from "./upload-faces.js";

const LONG_WAIT_MS = 120_000;
/** Files out of the pill's count: waiting for a file, refused, ended, or a duplicate the person has to answer. */
const NOT_LIVE = ["paused", "refused", "canceled", "duplicate", "skipped"];

/**
 * Starts the engine and its pill on a page.
 * @param {object} [options]
 * @param {number} [options.maxMB] the file cap the "File Too Large" line names
 * @param {((fileId: string) => Promise<unknown>) | null} [options.upNext] ticks a file; null where Up Next is full
 * @param {(name: string) => boolean} [options.canTick] whether a file of this name can join Up Next once saved: one
 *   a screen shows only from its rendition cannot until that is made
 * @param {{append: (node: Node) => void}} [options.host]
 * @param {{focus: () => void} | null} [options.trigger] what opened the upload: it takes the focus when the pill leaves
 * @param {((batch: Batch) => void) | null} [options.onBatch] told of every change, for a page that draws the files itself
 */
export async function mountUploads({
  maxMB,
  upNext = null,
  canTick = () => true,
  host = document.body,
  trigger = null,
  onBatch = null,
} = {}) {
  const [{ createUploader }, { pill }] = await Promise.all([
    import("./upload.js"),
    import("./pill.js"),
    styled("/css/upload.css"),
  ]);
  /** @type {ReturnType<typeof pill> | null} */
  let face = null;
  /** @type {unknown} */
  let leaveTimer = null;
  /** @type {unknown} */
  let longWait = null;
  let held = false;
  let waitingLong = false;
  /** @type {Awaited<ReturnType<typeof makeSheet>> | null} */
  let sheet = null;
  /** @type {Batch | null} */
  let last = null;
  /** Files whose pill has come and gone, and refusals and cancels already told. @type {Set<number>} */
  const told = new Set();
  /** The sheet's line for each refused file. @type {Map<number, string>} */
  const reasons = new Map();
  /** @type {number | null} */
  let picking = null;
  let ticking = false;
  /** Files added onto Up Next, each ticked once it is saved: true when it has been. @type {Map<number, boolean>} */
  const ticks = new Map();
  let batchTitle = "";
  /** The fill never goes back while a batch runs, whoever leaves it. */
  let peak = 0;
  let heard = "";
  // One polite region for the page's life: a region made with the pill may not be announced for its first words.
  const region = el("span", { class: "sr", role: "status" });
  host.append(region);

  const picker = Object.assign(document.createElement("input"), { type: "file", hidden: true });
  picker.addEventListener("change", () => {
    const [file] = picker.files ?? [];
    if (file && picking !== null) void uploader.resume(picking, file);
    picker.value = "";
  });

  const uploader = createUploader({ onChange: render });

  /** @type {Map<string, HTMLElement>} */
  const kept = new Map();
  /**
   * The same button on every render of a file: one swapped between pointerdown and pointerup never gets its click,
   * and a rebuilt one loses the keyboard's focus.
   * @param {string} key @param {() => HTMLElement} make
   */
  const keep = (key, make) => {
    const node = kept.get(key) ?? make();
    kept.set(key, node);
    return node;
  };
  /** @param {string} label @param {() => void} run @param {string} [feature] the data-feature id of a control the page adds */
  const button = (label, run, feature) => {
    const b = el(
      "button",
      { class: "btn text up-act", type: "button", ...(feature ? { "data-feature": feature } : {}) },
      [label],
    );
    b.addEventListener("click", run);
    return b;
  };
  /** The X that ends one file; the caller names it. @param {string} feature @param {() => void} run */
  const ender = (feature, run) => {
    const b = closeButton("", feature ? { "data-feature": feature } : {});
    // In the batch's sheet it ends the file, not the sheet (core/modal.js closes on any [data-close]).
    b.removeAttribute("data-close");
    b.addEventListener("click", run);
    return b;
  };

  /** A refused file the service or the network failed, asked for again; its refusal is told again if it fails again. @param {FileSnap} f */
  const redo = (f) => {
    told.delete(f.id);
    reasons.delete(f.id);
    uploader.retry(f.id);
  };

  /** @type {import("./upload-faces.js").Controls} */
  const controls = {
    again: (f) => keep(`again:${f.id}`, () => button(T.button.checkAgain, () => uploader.recheck(f.id))),
    retry: (f) => keep(`retry:${f.id}`, () => button(T.button.retry, () => redo(f))),
    keepBoth(f, where) {
      const b = keep(`both:${where}:${f.id}`, () =>
        button(T.button.keepBoth, () => uploader.keepBoth(f.id), "upload-keep-both"),
      );
      b.setAttribute("aria-label", T.aria.keepBoth(f.name));
      return b;
    },
    /** Skip is the close of a duplicate's pill: the file is not added. */
    skipper(f, where) {
      const b = keep(`skip:${where}:${f.id}`, () => ender("upload-skip", () => uploader.skip(f.id)));
      b.setAttribute("aria-label", T.aria.skip(f.name));
      return b;
    },
    /** Pause while bytes are moving or waiting, Resume once paused; nothing else has either. */
    holder(f, where) {
      const resuming = f.state === "user-paused";
      if (!resuming && f.state !== "uploading" && f.state !== "waiting") return [];
      const b = keep(`${resuming ? "resume" : "pause"}:${where}:${f.id}`, () =>
        resuming
          ? button(T.button.resume, () => uploader.resumeUpload(f.id), "upload-resume")
          : button(T.button.pause, () => uploader.pauseUpload(f.id), "upload-pause"),
      );
      b.setAttribute("aria-label", (resuming ? T.aria.resume : T.aria.pause)(f.name));
      return [b];
    },
    closer(f, where) {
      const b = keep(`close:${where}:${f.id}`, () => ender("", () => uploader.cancel(f.id)));
      b.setAttribute("aria-label", T.aria.cancel(f.name));
      return b;
    },
    choose: (f) =>
      keep(`choose:${f.id}`, () =>
        button(T.button.choose, () => {
          picking = f.id;
          picker.click();
        }),
      ),
    cancelAll: () =>
      keep("cancel-all", () =>
        button(T.button.cancelAll, () => {
          for (const f of last?.files ?? []) uploader.cancel(f.id);
        }),
      ),
  };

  /** What a refusal says: its words are loaded when there is one to say, and a plain line stands in if they cannot be.
   * @param {string} name @param {string} code @returns {Promise<{title: string, body: string}>} */
  const refusal = (name, code) =>
    import("./refusal.js").then(
      ({ codeToast }) => codeToast(name, code, maxMB),
      () => T.cantAdd(name),
    );

  /** @param {{props: Record<string, any>, say: string, leaveMs: number | null}} next */
  function show({ props, say, leaveMs }) {
    clearTimeout(/** @type {any} */ (leaveTimer));
    if (say !== heard) {
      heard = say;
      setText(region, say);
    }
    if (face) face.update({ wrap: false, ...props });
    else {
      face = pill({ host, ...props });
      for (const type of ["pointerenter", "focusin"]) face.node.addEventListener(type, () => (held = true));
      for (const type of ["pointerleave", "focusout"]) face.node.addEventListener(type, () => (held = false));
    }
    if (leaveMs !== null) leaveIn(leaveMs);
  }
  /** Leaves after `ms`, held off while the pointer or focus is on it; what it showed is not shown again. @param {number} ms */
  function leaveIn(ms) {
    clearTimeout(/** @type {any} */ (leaveTimer));
    leaveTimer = setTimeout(() => {
      if (held) return leaveIn(1000);
      for (const f of last?.files ?? []) if (!["paused", "unsettled", "duplicate"].includes(f.state)) told.add(f.id);
      // The sheet first: closing a dialog gives focus back to what opened it, which the pill is about to remove.
      sheet?.hide();
      hide();
    }, ms);
  }
  /** The pill goes; focus inside it (Cancel, Add to Up Next) goes back to what opened the upload, not to the page. */
  function hide() {
    clearTimeout(/** @type {any} */ (leaveTimer));
    const at = document.activeElement;
    if (at && (face?.node.contains(at) || sheet?.contains(at))) trigger?.focus();
    face?.leave();
    face = null;
    heard = "";
    setText(region, "");
    peak = 0;
  }
  /** @param {number | null} v a fill @returns {number | null} the fill, or the highest this batch has shown */
  function level(v) {
    if (v === null && !peak) return null;
    peak = Math.max(peak, v ?? 0);
    return peak;
  }

  /** The Add to Up Next button of a saved file, while it is offered. @param {FileSnap} f */
  function nextAction(f) {
    const { fileId } = f;
    if (f.state !== "saved" || !upNext || !fileId || ticks.has(f.id) || !canTick(f.name)) return null;
    return keep(`next:${f.id}`, () =>
      button(T.button.upNext, async () => {
        if (ticking) return;
        ticking = true;
        try {
          await upNext(fileId);
        } catch {
          // the page that ticks says why it could not
          return;
        } finally {
          ticking = false;
        }
        face?.update({ title: T.addedUpNext, slot: [] });
        leaveIn(SAVED_MS);
      }),
    );
  }

  /** The sheet's code is loaded when it is first asked for. */
  async function makeSheet() {
    const { createSheet, controlsOf } = await import("./upload-sheet.js");
    return createSheet({
      host,
      glyph: glyphOf,
      line: (f) => sheetLine(f, reasons.get(f.id) ?? ""),
      control: (f) => controlsOf(f, controls),
      close: button(T.button.close, () => sheet?.hide()),
    });
  }
  async function openSheet() {
    sheet ??= await makeSheet();
    paintSheet();
    sheet.show();
  }
  function paintSheet() {
    sheet?.paint(last?.files.filter((f) => !["paused", "canceled", "skipped"].includes(f.state)) ?? [], batchTitle);
  }

  /**
   * Each cancel, and each refusal once. A batch's refusals wait for its end and are one toast that opens the sheet,
   * where each file has its own line.
   * @param {Batch} batch
   */
  async function tell(batch) {
    const fresh = (/** @type {string} */ state) => batch.files.filter((f) => f.state === state && !told.has(f.id));
    const canceled = fresh("canceled");
    const refused = batch.files.length > 1 && batch.active ? [] : fresh("refused");
    for (const f of [...canceled, ...refused]) told.add(f.id);
    for (const f of canceled) toast({ title: T.canceled, body: T.canceledBody(f.name) });
    if (!refused.length) return;
    const said = await Promise.all(refused.map((f) => refusal(f.name, f.error ?? "")));
    for (const [i, f] of refused.entries()) reasons.set(f.id, said[i]?.body || said[i]?.title || "");
    if (last) render(last);
    if (refused.length > 1) {
      batchTitle = T.refusedMany(refused.length);
      toast({ title: batchTitle, body: "", error: true, action: { label: T.seeWhy, run: openSheet } });
    } else {
      const [one] = refused;
      const act = one?.retry ? { action: { label: T.button.retry, run: () => redo(one) } } : {};
      toast({ ...(said[0] ?? { title: "", body: "" }), error: true, ...act });
    }
  }

  /** @param {Batch} batch */
  function render(batch) {
    last = batch;
    for (const f of batch.files) {
      if (f.state !== "saved" || !f.fileId || ticks.get(f.id) !== false || !canTick(f.name)) continue;
      ticks.set(f.id, true);
      void upNext?.(f.fileId);
    }
    onBatch?.(batch);
    void tell(batch);
    const live = batch.files.filter((f) => !NOT_LIVE.includes(f.state) && !told.has(f.id));
    const waiting = live.some((f) => f.state === "waiting");
    if (waiting && !longWait && !waitingLong)
      longWait = setTimeout(() => {
        waitingLong = true;
        longWait = null;
        if (last) render(last);
      }, LONG_WAIT_MS);
    if (!waiting) {
      clearTimeout(/** @type {any} */ (longWait));
      longWait = null;
      waitingLong = false;
    }
    const [one] = live;
    const rest = batch.files.find((f) => f.state === "paused");
    const twin = batch.files.find((f) => f.state === "duplicate");
    if (live.length === 1 && one)
      show(singleFace(one, { added: !!ticks.get(one.id), action: nextAction(one), waitingLong, level, controls }));
    else if (live.length) {
      const several = severalFace(live, batch, { level, open: openSheet, controls });
      batchTitle = several.title;
      show(several);
    } else if (twin) show(duplicateFace(twin, controls));
    else if (rest) show(pausedFace(rest, controls));
    else hide();
    if (sheet?.isOpen()) paintSheet();
  }

  return {
    /**
     * @param {Iterable<File>} files
     * @param {{tick?: boolean, folder?: string}} [how] tick: each file goes to Up Next once saved; folder: the library folder it lands in
     * @returns {number[]} the files' ids, in order
     */
    add(files, { tick = false, folder } = {}) {
      const ids = uploader.add(Array.from(files), folder);
      if (tick) for (const id of ids) ticks.set(id, false);
      return ids;
    },
    /** @param {number} id */
    cancel: (id) => uploader.cancel(id),
    dispose() {
      clearTimeout(/** @type {any} */ (leaveTimer));
      clearTimeout(/** @type {any} */ (longWait));
      uploader.dispose();
      hide();
      sheet?.remove();
      region.remove();
    },
  };
}
