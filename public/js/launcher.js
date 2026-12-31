// The screen's launch ladder (seam: open path). Every browser effect is injected.
/** @import {LinkPurpose, LinkSet, OpenMode, ScreenView} from "../../src/shared/protocol.ts" */
/** @import {LauncherDeps, Minted, ScreenLauncher} from "./types.js" */
import { firstFile, onStage, opensApart } from "./core/states.js";
import { DOWNLOAD_REUSE_MS, DOWNLOAD_STARTS_PER_LINK, RELINK_WAIT_MS } from "./core/timing.js";
import { PAIRING_OVER } from "./shared/session.js";

/** @param {LauncherDeps} deps @returns {ScreenLauncher} */
export function createLauncher(deps) {
  /** @type {Set<string>} */
  const used = new Set();
  /** Every file name this session put in Downloads, in order: a link's last segment. @type {Set<string>} */
  const saved = new Set();
  /** @type {{
   *   protocol: string | null, pendingPdf: {url: string, item: number, mode: OpenMode} | null,
   *   pdfWindow: ReturnType<ScreenLauncher["pdfWindow"]>,
   *   reported: boolean, needsClick: boolean, haveLink: boolean, spent: Set<number>, approvedAt: number | null,
   *   download: {url: string, item: number, at: number, starts: number} | null, ids: string[],
   *   recovering: ReturnType<typeof setTimeout> | undefined
   * }} */
  const s = {
    protocol: null,
    pendingPdf: null,
    pdfWindow: null,
    reported: false,
    needsClick: false,
    haveLink: false,
    spent: new Set(),
    approvedAt: null,
    download: null,
    ids: [],
    recovering: undefined,
  };

  function reportOnce(/** @type {OpenMode} */ mode) {
    if (s.reported) return;
    s.reported = deps.report(mode);
  }

  function openPdf(/** @type {{url: string, item: number, mode: OpenMode}} */ view) {
    const win = deps.openWindow(view.url, view.item, view.mode);
    if (win) {
      used.add(view.url);
      // An item the page shows itself leaves the window of the one that led to be closed.
      if (win !== true) s.pdfWindow = win;
      s.pendingPdf = null;
      s.needsClick = false;
      reportOnce(view.mode);
    } else {
      // A popup blocker refused: keep the link for the Open control, whose click is the gesture.
      s.pendingPdf = view;
      s.needsClick = true;
    }
  }

  function launchProtocol(/** @type {string} */ url) {
    used.add(url);
    s.protocol = url;
    deps.assign(url);
    reportOnce("protocol");
    // Without activation the browser may refuse the external-protocol launch silently; the Open control retries under a click.
    if (!deps.hasGesture()) s.needsClick = true;
  }

  /** @param {LinkSet} links @param {number} [item] -1 when the sender did not say (the first file) @param {string} [id] whose, wherever it stands now */
  function launch(links, item = -1, id) {
    if (id && s.ids[0]) item = s.ids.indexOf(id);
    if (id && item < 0) return;
    s.haveLink = true;
    if (links.protocol && !used.has(links.protocol)) launchProtocol(links.protocol);
    for (const mode of /** @type {const} */ (["pdf", "view"])) {
      const url = links[mode];
      if (url && !used.has(url)) openPdf({ url, item, mode });
    }
    if (links.download && !used.has(links.download)) {
      used.add(links.download);
      s.download = { url: links.download, item, at: Date.now(), starts: 1 };
      saved.add(links.download.slice(links.download.lastIndexOf("/") + 1));
      deps.startDownload(links.download);
    }
    deps.onChange();
  }

  /** By its id too: its place may be another's by the time this arrives. */
  const ask = (
    /** @type {LinkPurpose} */ purpose,
    /** @type {number | undefined} */ item,
    /** @type {number} */ approvedAt,
  ) => deps.api.post("/api/screen/link", { purpose, item, id: s.ids[item ?? -1], approvedAt }, deps.sid(), true);

  /**
   * A link request names the session of the view it was decided on; without one (no approved session) nothing is sent.
   * @param {OpenMode} purpose @param {number} [item] @param {number | null} [at] @returns {Promise<Minted>}
   */
  async function request(purpose, item, at = s.approvedAt) {
    if (at === null) return "failed";
    const res = await ask(purpose, item, at);
    if (!res.ok) {
      if (res.error !== "mint_limit") return "failed";
      s.spent.add(item ?? -1);
      deps.onChange();
      return "spent";
    }
    launch(res.value.links, res.value.item ?? item, res.value.id);
    return "ok";
  }

  /** @param {number} [item] @returns {Promise<Minted>} */
  async function download(item) {
    const last = s.download;
    if (
      last &&
      (item === undefined || last.item === item) &&
      last.starts < DOWNLOAD_STARTS_PER_LINK &&
      Date.now() - last.at < DOWNLOAD_REUSE_MS
    ) {
      last.starts += 1;
      deps.startDownload(last.url);
      return "ok";
    }
    return request("download", item);
  }

  function reset() {
    clearTimeout(s.recovering);
    s.recovering = undefined;
    closePdf();
    used.clear();
    saved.clear();
    Object.assign(s, {
      protocol: null,
      pendingPdf: null,
      reported: false,
      needsClick: false,
      haveLink: false,
      spent: new Set(),
      download: null,
    });
    deps.onChange();
  }

  function closePdf() {
    try {
      s.pdfWindow?.close();
    } catch {
      // already closed
    }
    s.pdfWindow = null;
  }

  return {
    launch,

    click() {
      if (s.pendingPdf) openPdf(s.pendingPdf);
      else if (s.protocol) {
        deps.assign(s.protocol);
        s.needsClick = false;
      }
      deps.onChange();
    },

    download,
    // A converted item's pages: the answer carries the link; no `open` frame, nothing launched.
    async bundle(item) {
      const approvedAt = s.approvedAt;
      if (approvedAt === null) return null;
      const res = await ask("bundle", item, approvedAt);
      return res.ok ? (res.value.links.bundle ?? null) : null;
    },
    showPdf: (item) => request("pdf", item),
    // No mode change and no fallback metric (seam: pairing).
    relink: (item) => request("protocol", item),
    spent: (item) => s.spent.has(item ?? -1),

    onView(view) {
      s.approvedAt = view.approvedAt;
      // What is kept by an item's place is another item's once one before it was taken out or put back.
      const ids = view.items.map((i) => i.id);
      if (s.ids.some((id, i) => id !== ids[i])) Object.assign(s, { spent: new Set(), download: null });
      // The file that led has its window and its link: neither is the next one's.
      if (s.ids[0] && s.ids[0] !== ids[0]) {
        closePdf();
        Object.assign(s, { pendingPdf: null, needsClick: false, haveLink: false, reported: false });
      }
      s.ids = ids;
      // A links-only session mints nothing at approval, so there is no link to recover; nor does a deck the
      // page shows itself, whose session starts on its first bundle read or report. A photo or video has only this link.
      if (
        view.state === "approved" &&
        !s.haveLink &&
        s.recovering === undefined &&
        firstFile(view.items) &&
        (view.mode === "demo" || opensApart(view) || onStage(firstFile(view.items)))
      ) {
        // The `open` frame never came (a reload, a dropped socket): ask for the link again.
        const at = view.approvedAt;
        s.recovering = setTimeout(() => {
          s.recovering = undefined;
          if (!s.haveLink) void request("protocol", undefined, at);
        }, RELINK_WAIT_MS);
      }
      // A blocked window still waits for its click: another item may have opened the session.
      if (view.state === "open" && !s.pendingPdf) s.needsClick = false;
      if (PAIRING_OVER.includes(view.state)) {
        if (s.haveLink || s.pdfWindow || s.needsClick) reset();
      }
    },

    needsClick: () => s.needsClick,
    // Read before the end resets the ladder.
    left: () => ({ ppt: !!s.protocol, downloads: [...saved].map(decodeURIComponent) }),
    pdfWindow: () => s.pdfWindow,
    closePdf,
    reset,
  };
}
