// Binds the upload engine to the pill: titles and lines per state, Cancel, Check Again, Add to Up
// Next, the batch's sheet, the paused row's Choose File, and the refusal toasts. All logic is in upload.js; this only
// reads its snapshots.
/** @typedef {import("./upload.js").Batch} Batch */
/** @typedef {import("./upload.js").FileSnap} FileSnap */
import { ICONS } from "./icons.js";
import { styled } from "./lazy.js";
import { toast } from "./toast.js";
import { el, icon, setText } from "./ui.js";

const SAVED_MS = 2000;
const ACTION_MS = 8000;
const LONG_WAIT_MS = 120_000;

/** @param {string} name */
const glyphOf = (name) =>
  /\.pptx?$/i.test(name)
    ? ICONS.presentation
    : /\.(mp4|mov|webm)$/i.test(name)
      ? ICONS.film
      : /\.(jpe?g|png|gif|webp|heic)$/i.test(name)
        ? ICONS.image
        : ICONS["file-text"];

/**
 * Starts the engine and its pill on a page.
 * @param {object} [options]
 * @param {number} [options.maxMB] the file cap the "File Too Large" line names
 * @param {((fileId: string) => Promise<unknown>) | null} [options.upNext] ticks a file; null where Up Next is full
 * @param {{append: (node: Node) => void}} [options.host]
 * @param {{focus: () => void} | null} [options.trigger] what opened the upload: it takes the focus when the pill leaves
 * @param {((batch: Batch) => void) | null} [options.onBatch] told of every change, for a page that draws the files itself
 */
export async function mountUploads({
  maxMB,
  upNext = null,
  host = document.body,
  trigger = null,
  onBatch = null,
} = {}) {
  const [{ createUploader }, { formatBytes, progressLine }, { pill, CLOSE }] = await Promise.all([
    import("./upload.js"),
    import("./upload-format.js"),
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
  /** @param {FileSnap} f @param {string} where */
  const keepBoth = (f, where) => {
    const b = keep(`both:${where}:${f.id}`, () =>
      button("Keep Both", () => uploader.keepBoth(f.id), "upload-keep-both"),
    );
    b.setAttribute("aria-label", `Keep Both Copies of ${f.name}`);
    return b;
  };
  /** Skip is the close of a duplicate's pill: the file is not added. @param {FileSnap} f @param {string} where */
  const skipper = (f, where) => {
    const b = keep(`skip:${where}:${f.id}`, () => {
      const made = el("button", { class: "up-close", type: "button", "data-feature": "upload-skip" }, [icon(CLOSE)]);
      made.addEventListener("click", () => uploader.skip(f.id));
      return made;
    });
    b.setAttribute("aria-label", `Skip ${f.name}`);
    return b;
  };
  /** Pause while bytes are moving or waiting, Resume once paused; nothing else has either. @param {FileSnap} f @param {string} where @returns {HTMLElement[]} */
  const holder = (f, where) => {
    const resuming = f.state === "user-paused";
    if (!resuming && f.state !== "uploading" && f.state !== "waiting") return [];
    const b = keep(`${resuming ? "resume" : "pause"}:${where}:${f.id}`, () =>
      resuming
        ? button("Resume", () => uploader.resumeUpload(f.id), "upload-resume")
        : button("Pause", () => uploader.pauseUpload(f.id), "upload-pause"),
    );
    b.setAttribute("aria-label", `${resuming ? "Resume" : "Pause"} Upload of ${f.name}`);
    return [b];
  };
  /** @param {FileSnap} f @param {string} where the pill or the sheet */
  const closer = (f, where) => {
    const b = keep(`close:${where}:${f.id}`, () => {
      const made = el("button", { class: "up-close", type: "button" }, [icon(CLOSE)]);
      made.addEventListener("click", () => uploader.cancel(f.id));
      return made;
    });
    b.setAttribute("aria-label", `Cancel Upload of ${f.name}`);
    return b;
  };
  /** @param {FileSnap} f */
  const again = (f) => keep(`again:${f.id}`, () => button("Check Again", () => uploader.recheck(f.id)));
  /** A refused file the service or the network failed, asked for again; its refusal is told again if it fails again. @param {FileSnap} f */
  const redo = (f) => {
    told.delete(f.id);
    reasons.delete(f.id);
    uploader.retry(f.id);
  };
  /** @param {FileSnap} f */
  const retry = (f) => keep(`retry:${f.id}`, () => button("Retry", () => redo(f)));
  const cancelAll = () =>
    keep("cancel-all", () =>
      button("Cancel All", () => {
        for (const f of last?.files ?? []) uploader.cancel(f.id);
      }),
    );

  /** What a refusal says: its words are loaded when there is one to say, and a plain line stands in if they cannot be.
   * @param {string} name @param {string} code @returns {Promise<{title: string, body: string}>} */
  const refusal = (name, code) =>
    import("./upload-refusals.js").then(
      ({ refusalToast }) => refusalToast(name, code, maxMB),
      () => ({ title: `${name} Can't Be Added`, body: "Try again in a moment." }),
    );

  /** @param {Parameters<typeof pill>[0]} next @param {string} say what the polite region says, once */
  function show(next, say) {
    clearTimeout(/** @type {any} */ (leaveTimer));
    if (say !== heard) {
      heard = say;
      setText(region, say);
    }
    if (face) face.update({ wrap: false, ...next });
    else {
      face = pill({ host, ...next });
      for (const type of ["pointerenter", "focusin"]) face.node.addEventListener(type, () => (held = true));
      for (const type of ["pointerleave", "focusout"]) face.node.addEventListener(type, () => (held = false));
    }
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

  /** @param {FileSnap} f no byte has moved yet */
  const starting = (f) => f.state === "queued" || f.state === "fingerprinting" || f.state === "starting";

  /** @param {FileSnap} f the line under a file's title, by its state: its own time left, never the batch's */
  function lineOf(f) {
    if (f.state === "uploading") return progressLine(f.loaded, f.size, f.etaMs ?? null);
    if (f.state === "user-paused") return `Paused · ${formatBytes(f.loaded, f.size)}`;
    if (f.state === "waiting")
      return waitingLong ? "Keep this page open. It finishes when you're back online." : "Waiting for Network";
    return starting(f) ? "Starting" : f.name;
  }

  /** @param {FileSnap} f */
  function single(f) {
    const done = f.state === "saved";
    const settling = f.state === "checking" || f.state === "unsettled";
    const fileId = f.fileId;
    const action =
      done && upNext && fileId && !ticks.has(f.id)
        ? keep(`next:${f.id}`, () =>
            button("Add to Up Next", async () => {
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
              face?.update({ title: "Added to Up Next", slot: [] });
              leaveIn(SAVED_MS);
            }),
          )
        : null;
    const text = lineOf(f);
    const title =
      f.state === "checking"
        ? "Checking Your File"
        : f.state === "unsettled"
          ? "Still Checking Your File"
          : done
            ? ticks.get(f.id)
              ? "Added to Up Next"
              : "Saved"
            : f.name;
    show(
      {
        title,
        wrap: f.state === "unsettled",
        line: text,
        label: `Uploading ${f.name}`,
        glyph: glyphOf(f.name),
        fill: starting(f) ? level(null) : level(settling || done ? 1 : f.fraction),
        sheen: !["waiting", "unsettled", "user-paused"].includes(f.state) && !done,
        press: null,
        slot:
          f.state === "unsettled"
            ? [again(f)]
            : settling || done
              ? action
                ? [action]
                : []
              : [...holder(f, "pill"), closer(f, "pill")],
      },
      f.state === "waiting" ? text : f.state === "user-paused" ? "Upload Paused" : title,
    );
    if (done) leaveIn(action ? ACTION_MS : SAVED_MS);
  }

  /** @param {FileSnap} f a file's line in the sheet */
  const sheetLine = (f) =>
    f.state === "saved"
      ? "Saved"
      : f.state === "uploading"
        ? formatBytes(f.loaded, f.size)
        : f.state === "user-paused"
          ? `Paused · ${formatBytes(f.loaded, f.size)}`
          : f.state === "checking"
            ? "Checking Your File"
            : f.state === "unsettled"
              ? "Still Checking Your File"
              : f.state === "refused"
                ? (reasons.get(f.id) ?? "")
                : f.state === "duplicate"
                  ? "Already in Your Library"
                  : "Waiting";

  /** @param {FileSnap} f the control on a file's row in the sheet */
  const control = (f) =>
    f.state === "unsettled"
      ? again(f)
      : f.state === "duplicate"
        ? [keepBoth(f, "sheet"), skipper(f, "sheet")]
        : f.state === "refused"
          ? f.retry
            ? retry(f)
            : null
          : ["saved", "checking"].includes(f.state)
            ? null
            : [...holder(f, "sheet"), closer(f, "sheet")];
  /** The sheet's code is loaded when it is first asked for. */
  async function makeSheet() {
    const { createSheet } = await import("./upload-sheet.js");
    return createSheet({
      host,
      glyph: glyphOf,
      line: sheetLine,
      control,
      close: button("Close", () => sheet?.hide()),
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

  /** @param {FileSnap[]} files @param {Batch} batch */
  function several(files, batch) {
    const saved = files.filter((f) => f.state === "saved").length;
    const active = batch.active;
    batchTitle = active ? `Uploading ${files.length} Files` : `${saved} ${saved === 1 ? "File" : "Files"} Saved`;
    const waiting = files.some((f) => f.state === "waiting");
    show(
      {
        title: batchTitle,
        label: `Uploading ${files.length} Files`,
        line: active ? progressLine(batch.loaded, batch.total, batch.etaMs) : "",
        glyph: ICONS["file-text"],
        fill: level(active ? batch.fraction : 1),
        sheen: active,
        press: openSheet,
        slot: active ? [cancelAll()] : [],
      },
      waiting ? "Waiting for Network" : batchTitle,
    );
    if (!active) leaveIn(SAVED_MS);
  }

  /** A file the owner already has saved: Keep Both is the action, the close is Skip. @param {FileSnap} f */
  function duplicate(f) {
    const title = "Already in Your Library";
    show(
      {
        title,
        line: f.twinFolder ? `${f.name} in ${f.twinFolder}` : f.name,
        label: `${title}: ${f.name}`,
        glyph: glyphOf(f.name),
        fill: null,
        sheen: false,
        press: null,
        slot: [keepBoth(f, "pill"), skipper(f, "pill")],
      },
      `${title}: ${f.name}`,
    );
  }

  /** @param {FileSnap} f */
  function paused(f) {
    const title = `${f.name} Is Paused`;
    show(
      {
        title,
        wrap: true,
        line: "Choose the file again to finish.",
        label: title,
        glyph: glyphOf(f.name),
        fill: null,
        sheen: false,
        press: null,
        slot: [
          keep(`choose:${f.id}`, () =>
            button("Choose File", () => {
              picking = f.id;
              picker.click();
            }),
          ),
          closer(f, "pill"),
        ],
      },
      title,
    );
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
    for (const f of canceled) toast({ title: "Upload Canceled", body: `${f.name} wasn't added.` });
    if (!refused.length) return;
    const said = await Promise.all(refused.map((f) => refusal(f.name, f.error ?? "")));
    for (const [i, f] of refused.entries()) reasons.set(f.id, said[i]?.body || said[i]?.title || "");
    if (last) render(last);
    if (refused.length > 1) {
      batchTitle = `${refused.length} Files Couldn't Be Added`;
      toast({ title: batchTitle, body: "", error: true, action: { label: "See Why", run: openSheet } });
    } else {
      const [one] = refused;
      const act = one?.retry ? { action: { label: "Retry", run: () => redo(one) } } : {};
      toast({ ...(said[0] ?? { title: "", body: "" }), error: true, ...act });
    }
  }

  /** @param {Batch} batch */
  function render(batch) {
    last = batch;
    for (const f of batch.files) {
      if (f.state !== "saved" || !f.fileId || ticks.get(f.id) !== false) continue;
      ticks.set(f.id, true);
      void upNext?.(f.fileId);
    }
    onBatch?.(batch);
    void tell(batch);
    const live = batch.files.filter(
      (f) => !["paused", "refused", "canceled", "duplicate", "skipped"].includes(f.state) && !told.has(f.id),
    );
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
    if (live.length === 1 && one) single(one);
    else if (live.length) several(live, batch);
    else if (twin) duplicate(twin);
    else if (rest) paused(rest);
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
