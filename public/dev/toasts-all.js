// The gallery's "Toasts: All": every toast the app can raise, drawn by core/toast.js's own row builder in a scrolling
// column (the live stack holds three). Words come from the copy owners the call sites use; only sample values are typed.

const NAME = "Lecture 5.pptx";
const noop = () => {};

/** Every group's toasts, loaded on demand. @returns {Promise<[string, import("../js/core/toast.js").Toast[]][]>} */
async function groups() {
  const [
    { ICONS },
    { CHROME_ICONS },
    { MENU_ICONS },
    { W },
    { M },
    { C },
    { V },
    { COPY },
    { ACCOUNT, ADMIN },
    { ACTS },
    { OFFLINE_TOAST },
    { codeToast, limitToast, refusalToast },
    { didntLoad },
    { refusedToast },
    { serviceToasts },
    links,
    lazy,
  ] = await Promise.all([
    import("../js/core/icons.js"),
    import("../js/library/chrome-icons.js"),
    import("../js/library/menu-icons.js"),
    import("../js/core/copy-library-writes.js"),
    import("../js/core/copy-library-menus.js"),
    import("../js/core/copy-library-chrome.js"),
    import("../js/core/copy-library-pane.js"),
    import("../js/core/copy-auth.js"),
    import("../js/core/copy-account.js"),
    import("../js/core/copy-account-acts.js"),
    import("../js/shared/errors.js"),
    import("../js/core/refusal.js"),
    import("../js/core/did-not-load.js"),
    import("../js/library/preflight.js"),
    import("../js/library/upload.js"),
    import("../js/core/link-ask.js"),
    import("../js/core/lazy.js"),
  ]);
  const T = { ...ACCOUNT, ...ACTS };
  const undo = { label: M.cmd.undo, run: noop };
  const retry = { label: V.retry, run: noop };
  const green = /** @type {const} */ ("success");
  const amber = /** @type {const} */ ("warning");
  const red = /** @type {const} */ ("error");
  /** A write's toast: the event, then the item it acted on (or the count, for several). */
  const wrote = (/** @type {{title: string, body: string}} */ said, /** @type {any} */ glyph, extra = {}) => ({
    ...said,
    named: true,
    tone: green,
    icon: glyph,
    ...extra,
  });
  const one = [NAME];
  const three = [NAME, "Notes.pdf", "dataset.zip"];
  const file = { name: NAME, loaded: 0, size: 1 };
  const prepared = /** @type {any} */ ({ ...file, loaded: 1 });
  const service = serviceToasts([prepared, /** @type {any} */ (file)], noop);
  // The refusal codes uploads say (core/refusal.js OWN and CANT), each by its own words.
  const codes = [
    "too_large",
    "bad_type",
    "empty",
    "quota_exceeded",
    "library_full",
    "rate_limited",
    "service_busy",
    "auth_required",
    "internal",
    "unauthorized",
    "forbidden_origin",
    "unsupported_media_type",
    "upload_busy",
    "upload_gone",
    "upload_aborted",
    "size_mismatch",
    "length_required",
    "bad_request",
    "not_found",
    "macro_content",
    "encrypted",
    "bad_structure",
    "unknown",
  ];
  const rows = (/** @type {string} */ code) => ({
    ...codeToast(code === "macro_content" ? "Talk.pptm" : NAME, code, 50),
    tone: red,
  });
  const problems = /** @type {const} */ (["heic", "type", "empty", "large", "photo", "video"]);
  const sentFrom = { maxMB: 50 };
  const LONG_FOLDER = "Quarterly Planning 2026";

  return [
    [
      "Library: writes",
      [
        wrote(W.said(W.movedToTrash, one), CHROME_ICONS["trash-2"], {
          action: undo,
        }),
        wrote(W.said(W.movedToTrash, three), CHROME_ICONS["trash-2"], {
          action: undo,
        }),
        wrote(W.said(W.restored, one), MENU_ICONS["rotate-ccw"], {
          action: undo,
        }),
        wrote(W.said(W.restored, three), MENU_ICONS["rotate-ccw"], {
          action: undo,
        }),
        wrote(W.said(W.deleted, one), CHROME_ICONS["trash-2"]),
        wrote(W.said(W.deleted, three), CHROME_ICONS["trash-2"]),
        {
          title: W.trashEmptied,
          body: "",
          tone: green,
          icon: CHROME_ICONS["trash-2"],
        },
        wrote(W.said(W.moved, one, "Archive"), undefined, { action: undo }),
        wrote(W.said(W.moved, three, "Archive"), undefined, { action: undo }),
        wrote(W.said(W.moved, three, LONG_FOLDER), undefined, { action: undo }),
        wrote(W.said(W.merged, ["Week 4"], "Archive", "into"), undefined, {
          action: undo,
        }),
        wrote(W.said(W.copied, one, "Archive"), MENU_ICONS.copy, {
          action: undo,
        }),
        wrote(W.said(W.copied, three, "Archive"), MENU_ICONS.copy, {
          action: undo,
        }),
        wrote(W.said(W.copied, three, LONG_FOLDER), MENU_ICONS.copy, {
          action: undo,
        }),
        {
          title: W.renamed,
          body: "Lecture 6.pptx",
          named: true,
          tone: green,
          icon: MENU_ICONS.pencil,
          action: undo,
        },
        {
          title: W.linkAdded,
          body: "example.com",
          named: true,
          tone: green,
          icon: ICONS.link,
          action: undo,
        },
        { ...wrote(W.said(W.copied, one), MENU_ICONS.copy), ms: 0 },
        { ...wrote(W.said(W.copied, three), MENU_ICONS.copy), ms: 0 },
        {
          title: W.undone,
          body: "",
          tone: green,
          icon: CHROME_ICONS["undo-2"],
        },
        {
          title: W.redone,
          body: "",
          tone: green,
          icon: CHROME_ICONS["redo-2"],
        },
        {
          title: W.unchanged(1),
          body: W.unchangedWhy(["not_found"]),
          tone: amber,
        },
        {
          title: W.unchanged(3),
          body: W.unchangedWhy(["bad_request", "bad_request", "bad_request"]),
          tone: amber,
        },
        { title: W.unchanged(3), body: "", tone: amber, action: undo },
        { title: W.folderChanged, body: W.folderChangedLine, tone: amber },
        { title: W.gone, body: "", tone: amber },
        { ...OFFLINE_TOAST, icon: CHROME_ICONS["wifi-off"] },
        { title: W.noSpace, body: W.noSpaceLine, tone: red },
        { title: W.notSaved, body: W.notSavedLine, tone: red },
        { title: W.tooDeep, body: "", tone: red },
        { title: W.noLinkCopy, body: W.noLinkCopyLine, tone: red },
        { title: W.notALink, body: "", tone: red },
        { title: C.prefsLost.title, body: C.prefsLost.body, tone: red },
        {
          title: C.nPinned(1),
          body: "",
          tone: green,
          icon: MENU_ICONS.pin,
          action: undo,
        },
        {
          title: C.nPinned(2),
          body: "",
          tone: green,
          icon: MENU_ICONS.pin,
          action: undo,
        },
        { title: V.copied, body: "", tone: green, icon: MENU_ICONS.copy },
        { title: V.copyFailed, body: "", tone: red },
        { title: V.retryFailed, body: NAME, named: true, tone: red },
        { title: V.retryRefused, body: V.retryLater, tone: red },
        {
          title: V.saveReady,
          body: NAME,
          named: true,
          icon: MENU_ICONS.share,
          action: { label: V.save, run: noop },
        },
        { title: W.taken(NAME), body: "", tone: red },
        { title: W.refusal.chars, body: "", tone: red },
        { title: W.refusal.control, body: "", tone: red },
        { title: W.refusal.period, body: "", tone: red },
        { title: W.refusal.end, body: "", tone: red },
        { title: W.refusal.reserved("CON"), body: "", tone: red },
        { title: W.refusal.long, body: "", tone: red },
      ],
    ],
    [
      "Uploads",
      [
        {
          title: V.uploaded,
          body: NAME,
          named: true,
          tone: green,
          icon: CHROME_ICONS.upload,
        },
        {
          title: V.uploadedMany(3),
          body: "",
          tone: green,
          icon: CHROME_ICONS.upload,
        },
        ...service,
        {
          title: V.already,
          body: NAME,
          named: true,
          tone: amber,
          icon: MENU_ICONS.copy,
          action: { label: V.keepBoth, run: noop },
        },
        { title: C.up.paused, body: C.up.pausedBody, tone: amber },
        { title: C.up.full, body: C.up.fullBody, tone: red },
        refusedToast(
          [
            { name: NAME, code: "bad_type" },
            { name: "Notes.pdf", code: "empty" },
          ],
          50,
        ),
        limitToast(55, 50),
        ...codes.map(rows),
        { ...rows("internal"), action: retry },
      ],
    ],
    [
      "Phone",
      [
        ...problems.map((p) => refusalToast(p, sentFrom)),
        refusalToast("large", { ...sentFrom, video: true }),
        OFFLINE_TOAST,
        didntLoad("Length"),
      ],
    ],
    [
      "Remote",
      [
        links.OPENED,
        links.BLOCKED,
        links.REFUSED,
        links.CLOSED,
        links.SILENT,
        links.FAILED,
        lazy.refusedToast("Screen Unchanged", "internal"),
        lazy.refusedToast("End Time Unchanged", "rate_limited"),
        lazy.refusedToast("Screen Unchanged", "offline"),
      ],
    ],
    [
      "Account and log-in",
      [
        ...[COPY.failOther, COPY.failBlocked, ...Object.values(COPY.fail)].map(([title, body]) => ({
          title,
          body,
          tone: red,
        })),
        OFFLINE_TOAST,
        { title: T.emailChanged, body: T.emailChangedLine, tone: green },
        { title: T.auditEmpty, body: "" },
        { title: T.restoreLate, body: T.restoreLateLine, tone: red },
        { title: T.connected, body: T.connectedLine, tone: green },
        { title: T.connectFailed, body: COPY.tryLine, tone: red },
        { title: ADMIN.breakersDone, body: "", tone: green },
      ],
    ],
  ];
}

/** Lays every toast out in a scrolling column over the page. */
export async function showAllToasts() {
  const [{ rowOf }, built] = await Promise.all([import("../js/core/toast.js"), groups()]);
  const host = document.createElement("div");
  host.popover = "manual";
  host.style.cssText =
    "position:fixed;inset:0;width:auto;height:auto;margin:0;padding:var(--space-4);border:0;overflow:auto;background:var(--surface);color:var(--ink)";
  for (const [heading, list] of built) {
    if (!list.length) continue;
    const title = document.createElement("h2");
    title.textContent = heading;
    title.style.cssText =
      "margin:var(--space-4) 0 var(--space-2);font-size:var(--fs-13);color:var(--muted);text-align:center";
    // .toast-stack carries the glass tokens a toast mixes into; the column lays out in the flow, not at the screen's edge.
    const column = document.createElement("div");
    column.className = "toast-stack";
    column.style.cssText = "position:static;inset:auto;pointer-events:auto";
    for (const t of list) column.append(rowOf({ ...t, action: t.action && { ...t.action, run: () => {} } }));
    host.append(title, column);
  }
  document.body.append(host);
  host.showPopover();
}
