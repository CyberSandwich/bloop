// The phone's file chooser (lazy: phone.js asks for it once the claim is in): the file manager's own list, search pull,
// hover, preview pane, large view and fit-step buttons, mounted on /a's shell with the Library's store in its chooser mode
// (library/state.js `chooser`). The store's ticks (`sel`) are the one record of what is chosen; `c.selected`, what
// Approve sends, is read from them: the files among them the server knows, a ticked folder standing for its files.
/** @import {Tree} from "../library/tree.js" */
import { addedRows } from "../core/add-rows.js";
import { addLine, CHOOSER } from "../core/copy-chooser.js";
import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { styled } from "../core/lazy.js";
import { openFileMenu } from "../core/menu-sheet.js";
import { fit, layoutFor } from "../core/placement.js";
import { byId, el } from "../core/ui.js";
import { buttonEl, faceOf, fitSteps } from "../library/bar-button.js";
import { spreadColumns } from "../library/columns.js";
import { perform, pressOf, register } from "../library/commands.js";
import { listen } from "../library/dispatch.js";
import { setLinkSource } from "../library/links.js";
import { mountList, paintUp } from "../library/list.js";
import { mountListMotion } from "../library/list-motion.js";
import { wirePress } from "../library/press.js";
import { mountPull } from "../library/pull.js";
import { need } from "../library/regions.js";
import { store } from "../library/state.js";
import { build, leaves, orderOf } from "../library/tree.js";
import { feedOf, idOf, sentOf } from "./feed.js";
import { c, look } from "./page.js";
import { mountPicked } from "./picked.js";

/** The Library's sheets the chooser draws with (its shell, list, top row, motion and pane), then its own. */
const SHEETS = [
  "/css/library-tokens.css",
  "/css/library.css",
  "/css/library-chrome.css",
  "/css/library-motion.css",
  "/css/library-pane.css",
  "/css/choose.css",
];

/** The top row's adds, on the Library's fit ladder after the logo (1) and the ticked files (2): Add Link gives way to its icon first, then Add File; Back (a.html) is last. */
const ADDS = [
  { id: "add-link", icon: "link", step: 3 },
  { id: "add-file", icon: "upload", step: 4 },
];

/**
 * @param {{render: () => void, list: {listFiles: () => void, folders: () => import("../../../src/shared/protocol.ts").ListFolder[]},
 *   drop: {pickFile: () => void, rowAction: (act: string, key: string) => void}}} page
 * @returns {Promise<(on: boolean, add: boolean) => void>} the sync phone.js runs at each render: whether the state is
 *   the chooser's, and whether it takes a file
 */
export async function mount({ render, list, drop }) {
  await Promise.all(SHEETS.map(styled));
  const [app, top, main, shell, files, flow] = [
    byId("app"),
    byId("top"),
    byId("main"),
    byId("fm-main"),
    byId("files"),
    byId("flow"),
  ];
  const demo = () => c.info?.mode === "demo";
  /** The state takes a file: Add File applies. */
  let adding = false;
  /** @type {import("../library/commands.js").Host} */
  const host = { load: () => list.listFiles(), ready: Promise.resolve() };

  // Newest first, folders on top as the Library has them. A demo's dates are made up by its catalog, so it shows none
  // (design.md section 6).
  store.set({ chooser: true, sort: { key: "mod", dir: -1 }, cols: demo() ? ["size"] : ["mod", "size"] });
  // Previews of the phone's files come with their own links (chooser plan, 5.4); until then the pane and the large view
  // show a file's tile and details.
  setLinkSource(() => Promise.resolve(null));
  mountList(store);
  mountPull(store, byId("pull"));
  mountListMotion(store);
  wirePress(store);
  listen(host, { history: false });
  // The Library's keys listen at the document (Enter opens, Space shows large): Back, the adds and the dock's Approve and
  // Cancel keep Enter and Space for themselves.
  for (const bar of [top, byId("dock")])
    bar.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && e.stopPropagation());
  fit.add(shell, (width) => {
    const layout = layoutFor(width);
    shell.dataset.layout = layout;
    store.set({ layout });
  });
  fit.add(files, () => spreadColumns(files));

  register([
    { id: "add-file", label: CHOOSER.addFile, keys: [], when: () => adding, run: () => drop.pickFile() },
    // A link has nowhere to be staged yet: shown in a demo, never live, off until link staging lands.
    { id: "add-link", label: CHOOSER.addLink, keys: [], when: () => false, run() {} },
    {
      // A long press on a row: its large view (library/large.js, with its sheets), or, for a file it cannot show (any
      // deck until the phone's files have previews), its details sheet as in the Library: the info region comes too.
      id: "row-press",
      label: M.cmd.large,
      keys: [],
      when: () => true,
      run(arg) {
        if (arg === undefined) return;
        void Promise.all([need("large"), need("info")]).then(([m]) => m && perform("large", pressOf(arg).id, host));
      },
    },
    {
      // The ⋯ of a file this phone added (list.js draws it on those rows alone).
      id: "more",
      label: F.more,
      keys: [],
      when: (s, arg) => arg !== undefined && s.mine.has(arg),
      run(arg) {
        if (arg) addMenu(arg);
      },
    },
  ]);

  /** An added file's menu: where it is or why it failed, then Try Again, Resume, and Cancel or Remove. @param {string} id */
  function addMenu(id) {
    const a = addedRows(c).find((r) => idOf(r) === id);
    const opener = document.querySelector(`.fm-row[data-id="${CSS.escape(id)}"] [data-act="more"]`);
    if (!a || !(opener instanceof HTMLElement)) return;
    const off = a.state === "failed" || a.state === "refused";
    const act = (/** @type {string} */ name) => () => drop.rowAction(name, a.key);
    const items = [
      ...(a.state === "ready" ? [] : [{ label: addLine(a), disabled: true, run() {} }, /** @type {const} */ ("-")]),
      ...(a.retry ? [{ label: CHOOSER.retry, run: act("retry") }] : []),
      ...(a.state === "paused" ? [{ label: CHOOSER.resume, run: act("choose") }] : []),
      { label: off ? CHOOSER.remove : CHOOSER.cancel, danger: true, run: act("cancel") },
    ];
    // The Library's row menu: a sheet on the phone, else the popover, both drawn by its menus' sheet.
    void styled("/css/library-menus.css").then(() =>
      openFileMenu(store.get().layout === "phone", { opener, label: a.name, items, done: C.act.done, titled: true }),
    );
  }

  // The top row: Back is the page's, then the logo, the ticked files filling the room, and the adds, each its own pill.
  // Where they do not all fit, the row steps down its fit ladder (bar-button.js fitSteps, ADDS and a.html's Back carry
  // their steps): the logo goes first, then the ticked files.
  const picked = mountPicked(store);
  picked.classList.add("fm-g2");
  const logo = el("span", { class: "framed logo fm-g1", id: "b-home" }, [
    el("img", { src: "/favicon.svg", width: "32", height: "32", alt: "bloop" }),
  ]);
  top.append(logo, picked);
  /** The adds drawn, and what they were drawn from. @type {HTMLElement[]} */
  let adds = [];
  let addsDrawn = "";
  function paintAdds() {
    const sig = `${demo()}:${adding}`;
    if (sig === addsDrawn) return;
    addsDrawn = sig;
    const s = store.get();
    for (const b of adds) b.remove();
    adds = ADDS.filter((b) => b.id !== "add-link" || demo()).map((b) => buttonEl(faceOf(b, s)));
    top.append(...adds);
  }
  fit.add(top, () => fitSteps(top));

  // The pane previews the first ticked row until another is clicked, and says No Files Selected while there is none.
  store.on(["sel", "tree"], (s) => {
    if (!s.tree || (s.peek && s.tree.byId.has(s.peek))) return;
    const peek = orderOf(s).find((id) => s.sel.has(id)) ?? null;
    if (peek !== s.peek) store.set({ peek });
  });
  // The preview pane loads with the list off the phone: it previews the first row, or says none is there.
  let paneAsked = false;
  store.on(["tree", "layout"], (s) => {
    if (paneAsked || !s.tree || s.layout === "phone") return;
    paneAsked = true;
    void need("pane").then((m) => m?.mountPane(store, host));
  });

  // An upload's ring follows its share sent, in place.
  store.on(["sent", "tree"], (s) => paintUp(byId("list"), s.sent));

  // The ticks are what Approve sends: the files among them that the server lists or holds staged, never a failed one.
  store.on(["sel", "tree"], (s) => {
    const next = s.tree ? sendable(s.tree, s.sel) : [];
    if (next.join() === c.selected.join()) return;
    c.selected = next;
    render();
  });

  /** What the feed was last built from. */
  let fed = { entries: /** @type {unknown} */ (null), folders: /** @type {unknown} */ (null), adds: "" };
  let sentSig = "";
  /** The list has had its first ticks (a demo's all, a live one's none); a new list (Disconnect) has them again. */
  let seeded = false;
  /** The staged ids this page has met, so one the owner unticked is never ticked again. */
  const met = new Set();

  /**
   * The ticks on a new tree: those whose rows are still there and not failed (a file on its way stays ticked, and holds
   * Approve), a new list's first ones, and each staged file the owner has not met.
   * @param {Tree} tree
   */
  function ticksOn(tree) {
    const sel = new Set([...store.get().sel].filter((id) => (tree.byId.get(id)?.status ?? "failed") !== "failed"));
    if (!seeded) {
      seeded = true;
      if (demo()) for (const it of tree.all) sel.add(it.id);
    }
    for (const r of c.view?.staged ?? []) {
      if (met.has(r.id)) continue;
      met.add(r.id);
      if (c.info?.kind !== "guest") sel.add(r.id);
    }
    return sel;
  }

  /** @param {Tree} tree @param {ReadonlySet<string>} sel */
  function sendable(tree, sel) {
    const known = new Set([...(c.files ?? []).map((e) => e.id), ...(c.view?.staged ?? []).map((r) => r.id)]);
    return leaves(tree, sel).filter((id) => known.has(id) && tree.byId.get(id)?.status !== "failed");
  }

  /** The list's rows from the page's files, folders and adds, built again only when one of them changed. */
  function feed() {
    const adds = addedRows(c);
    const sent = sentOf(adds);
    if (JSON.stringify(sent) !== sentSig) {
      sentSig = JSON.stringify(sent);
      store.set({ sent });
    }
    const entries = c.files;
    // No list yet, or a new one on its way: the skeleton.
    if (!entries) {
      seeded = false;
      fed = { entries: null, folders: null, adds: "" };
      if (store.get().tree) store.set({ tree: null, loading: true, sel: new Set() });
      return;
    }
    // An add's share sent is `sent`'s, painted in place; a change in anything else redraws its row.
    const face = adds.map((a) => [a.key, a.fileId, a.name, a.type, a.size, a.thumb, a.state, a.reason, a.retry]);
    const was = { entries, folders: list.folders(), adds: JSON.stringify(face) };
    if (was.entries === fed.entries && was.folders === fed.folders && was.adds === fed.adds) return;
    fed = was;
    const now = Date.now();
    const tree = build(feedOf({ entries, folders: list.folders(), adds, view: look() }, now), now);
    store.set({ tree, loading: false, now, mine: new Set(adds.map(idOf)), sel: ticksOn(tree) });
  }

  /** @param {boolean} on @param {boolean} add */
  return function sync(on, add) {
    app.classList.toggle("fm-app", on);
    top.classList.toggle("fm-top", on);
    main.hidden = on;
    shell.hidden = !on;
    for (const node of [picked, logo, ...adds]) node.hidden = !on;
    // The page's words (a guest's line, the unregistered warning) stand over the list while choosing.
    const home = on ? files : main;
    if (flow.parentElement !== home) home.prepend(flow);
    if (on) {
      adding = add;
      paintAdds();
    }
    // Back alone (off the chooser) fits, which takes every step off.
    fitSteps(top);
    if (on) feed();
  };
}
