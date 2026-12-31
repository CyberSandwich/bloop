// The phone's file chooser (lazy: phone.js asks for it beside the claim): the file manager's own list, search pull,
// hover, preview pane, large view and fit-step buttons, mounted on /a's shell with the Library's store in its chooser mode
// (library/state.js `chooser`). The store's ticks (`sel`) are the one record of what is chosen; `c.selected`, what
// Approve sends, is read from them: the files among them the server knows, a ticked folder standing for its files.
/** @import {Tree} from "../library/tree.js" */
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
import { addedRows } from "../core/add-rows.js";
import { addLine, CHOOSER } from "../core/copy-chooser.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { didntLoad } from "../core/did-not-load.js";
import { PHONE_ACCEPT } from "../core/drop.js";
import { fit } from "../core/placement.js";
import { styled } from "../core/sheet.js";
import { still } from "../core/still.js";
import { LIBRARY_KEY } from "../core/store.js";
import { press } from "../core/switch.js";
import { toast, untoast } from "../core/toast.js";
import { byId, el } from "../core/ui.js";
import { mountAround } from "../library/around.js";
import { fitSteps } from "../library/bar-button.js";
import { ticksOf, withTicks } from "../library/chosen.js";
import { CHROME_ICONS } from "../library/chrome-icons.js";
import { allowGuests, commandById, perform, register } from "../library/commands.js";
import * as dispatch from "../library/dispatch.js";
import { glyphsOf } from "../library/glyph.js";
import { paintUp } from "../library/list.js";
import { addMenu } from "../library/menus.js";
import { destOf } from "../library/places.js";
import "../library/present-picks.js";
import { mountRead } from "../library/read.js";
import { AROUND } from "../library/regions.js";
import { mountShell } from "../library/shell.js";
import { choosing, store } from "../library/state.js";
import { beside, build, orderOf, tickable } from "../library/tree.js";
import { HELD } from "../shared/errors.js";
import { MINUTE_MS } from "../shared/units.js";
import { BARE, KEEPING } from "./bare.js";
import { dress } from "./dress.js";
import { batchOf, feedOf, idOf, lifted, sentOf } from "./feed.js";
import { followed, returning } from "./followed.js";
import { lift } from "./over.js";
import { mountOwnIds } from "./own-ids.js";
import { api, c, look, store as tab } from "./page.js";
import { askList, firstTicks, idHere, isAway, runs, sendable, soon, unlisted, wasCut } from "./pairing-list.js";
import { mountPicked } from "./picked.js";
import { mountSession } from "./session-list.js";
import { mountWarnings } from "./warnings.js";

/** The Library's sheets (its page's own two, what stands around the list, the pane), then the chooser's. */
const SHEETS = [
  "/css/library-tokens.css",
  "/css/library.css",
  ...AROUND,
  "/css/library-pane.css",
  "/css/switch.css",
  "/css/choose.css",
];

/** All that can be added. */
const ADDS = ["upload", "new-folder", "add-link", "new-module"];
/** Two taps on a file this soon after each other are meant to open it. */
const TWICE_MS = 500;

const glyph = glyphsOf(CHROME_ICONS);

/** How often the list is read again while a file in it is preparing, or one ticked is not in it. */
const REREAD_MS = 10_000;
/** A write that has no answer by then holds Present up no longer. */
const WRITE_MS = 2000;

/**
 * @param {{render: () => void, setView: (view: PhoneView) => void, list: {listFiles: () => void, folders: () => import("../../../src/shared/protocol.ts").ListFolder[]},
 *   drop: {pickFile: () => void, rowAction: (act: string, key: string) => void}}} page
 * @returns {Promise<(on: boolean, add: boolean, session: PhoneView | null, over?: boolean) => void>} the sync
 *   phone.js runs at each render: whether the state is the chooser's, whether it takes a file, and the session whose items show in it instead (phone/session-list.js)
 */
export async function mount({ render, setView, list, drop }) {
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
  /** @type {HTMLInputElement} */ (byId("file-pick")).accept = PHONE_ACCEPT;
  /** Files are being chosen now. */
  let front = false;
  /** The state takes a file: Add File applies. */
  let adding = false;
  /** Live, a link is kept in the owner's Library: a guest has none, and OneDrive (`c.account`) lists none. */
  const linking = () => !demo() && c.info?.kind === "owner" && !c.account;
  /** A guest and a demo have no library on the server, whoever is signed in here: the phone keeps their folders and links itself. */
  const keeper = () => c.info?.kind === "guest" || demo();
  /** @type {import("../library/commands.js").Host} */
  const host = { load: () => list.listFiles(), ready: Promise.resolve() };

  let known = "";
  /** What hangs on whose list it is, once a claim has said so: this may stand before, and the next code's may be another's. */
  function learn() {
    const whose = c.info ? `${c.info.mode} ${c.info.kind}` : known;
    if (whose === known) return;
    known = whose;
    // A demo's dates are made up by its catalog, so it shows none (design.md section 6).
    store.set({ cols: demo() ? ["size"] : ["mod", "size"] });
  }

  // Newest first, folders on top as the Library has them.
  store.set({
    chooser: true,
    // On from the start: choosing is what the page is for. Off, a click looks at a file, and the ticks stay.
    selmode: true,
    // Until the account is known to keep a library (own-library.js).
    bare: true,
    acts: addActs,
    present: presentOne,
    // A held row that can be ticked: what comes of it (feed.js; what cannot be ticked says why).
    heldLine: "Opens in PowerPoint only",
    dress,
    sort: { key: "mod", dir: -1 },
    cols: ["mod", "size"],
  });
  learn();
  await mountShell(store, host, shell, files, Promise.resolve(dispatch), { history: false });
  mountWarnings(store);

  /**
   * A member's own list, with modules open to them: never a guest's or a demo's, whose lists do not say so. A session that runs
   * takes what the library has (phone/add.js): no new file or link from this phone, a new module yes.
   */
  const making = () => !!c.modules && c.info?.kind === "owner" && (adding || runs());
  /** @type {Promise<() => Promise<void>> | null} */
  let maker = null;
  /** New Module, loaded at its first tap (phone/new-module.js). */
  function newModule() {
    maker ??= import("./new-module.js").then((m) => m.mount(c, { render }));
    maker.then(
      (open) => open(),
      () => {
        maker = null;
        toast(didntLoad(M.newModule));
      },
    );
  }

  const addsNow = () => ADDS.filter((id) => commandById(id)?.when(store.get(), undefined));

  register([
    {
      // The phone's one Add, for all a wider window lists side by side; of one thing alone it asks nothing.
      id: "add",
      label: C.add,
      keys: [],
      when: () => addsNow().length > 0,
      run() {
        const [one, more] = addsNow();
        if (one && !more) return perform(one, undefined, host);
        const opener = document.querySelector('[data-act="add"]');
        if (opener instanceof HTMLElement) addMenu({ opener });
      },
    },
  ]);
  /** The folder an empty one's Add named for the files picked next, else the one in view ("files:<id>", library/menus.js). @type {string | undefined} */
  let named;
  // The page's own, in place of the Library's of the same name while there is no library: what is added is this pairing's.
  /** @type {import("../library/commands.js").Command[]} */
  const own = [
    { id: "new-module", label: M.newModule, keys: [], when: making, run: newModule },
    {
      id: "upload",
      label: CHOOSER.addFile,
      keys: [],
      when: () => adding,
      run(arg) {
        named = arg?.split(":")[1];
        drop.pickFile();
      },
    },
  ];
  /** Folder and Link where the phone keeps them: the first tap brings in what does, and the Library's own then runs. @param {string} id @param {string} label */
  const kept = async (id, label) => {
    if (await openKept()) perform(id, undefined, host);
    else toast(didntLoad(label));
  };
  allowGuests(BARE, [
    ...own,
    {
      id: "new-folder",
      label: C.act.newFolder,
      keys: [],
      when: () => adding && keeper(),
      run: () => void kept("new-folder", C.act.newFolder),
    },
    {
      id: "add-link",
      label: CHOOSER.addLink,
      keys: [],
      when: () => adding && (linking() || keeper()),
      run: () => void (keeper() ? kept("add-link", CHOOSER.addLink) : addLink()),
    },
  ]);

  /** One Add Link at a time: its question, then its save. */
  let linkBusy = false;
  /** Add Link: the Library's own question and route, then the list's word on the saved link, which ticks it. */
  async function addLink() {
    if (linkBusy) return;
    linkBusy = true;
    try {
      const part = await import("../library/ask-link.js").catch(() => null);
      if (!part) return toast(didntLoad(CHOOSER.addLink));
      const link = await part.askLink((to) => (to.startsWith("https://") ? null : CHOOSER.httpsOnly));
      if (!link) return;
      const { url, name } = link;
      const headers = { "Idempotency-Key": crypto.randomUUID() };
      const sent = { url, folderId: null, ...(name ? { name } : {}) };
      const made = await api.call("POST", "/api/library/links", { body: sent, headers });
      const body = name || new URL(url).hostname;
      if (!made.ok) return toast({ title: CHOOSER.linkNotAdded, body, tone: "error" });
      // Read again, since approve takes only what the server listed; the rows already here stay as they are.
      const res = await askList();
      const entry = res.ok && res.files.find((e) => e.id === made.value.id);
      if (!entry) return toast({ title: CHOOSER.linkNotShown, body, tone: "warning" });
      c.files = [...(c.files ?? []), entry];
      await c.reload?.();
      const s = store.get();
      store.set(withTicks(s, new Set([...ticksOf(s), idHere(entry.id)])));
      render();
    } finally {
      linkBusy = false;
    }
  }

  /** What a file this phone added has besides: where it is or why it failed, then Try Again, Resume, and Cancel or Remove. @param {string} id */
  function addActs(id) {
    const a = addedRows(c).find((r) => idOf(r) === id);
    // A file of the phone's own library goes to its Trash.
    if (!a || c.sessionLibrary?.knows(id)) return [];
    const off = a.state === "failed";
    const act = (/** @type {string} */ name) => () => drop.rowAction(name, a.key);
    return [
      ...(a.state === "ready" ? [] : [{ label: addLine(a), disabled: true, run() {} }, /** @type {const} */ ("-")]),
      ...(a.retry ? [{ label: CHOOSER.retry, run: act("retry") }] : []),
      ...(a.state === "paused" ? [{ label: CHOOSER.resume, run: act("choose") }] : []),
      { label: off ? CHOOSER.remove : CHOOSER.cancel, danger: true, run: act("cancel") },
    ];
  }

  /** Present in the large view: the file shown joins what is ticked, and all of it goes to the screen. @param {string} id */
  function presentOne(id) {
    const s = store.get();
    if (!tickable(s.tree?.byId.get(id))) return;
    if (!ticksOf(s).has(id)) perform("toggle", id, host);
    store.flush();
    /** @type {HTMLElement | null} */ (go.querySelector('[data-action="approve"], [data-action="add-items"]'))?.click();
  }

  // The top row: Back, the ticked files filling the room, the switch, and the page's act (actions.js). Where they do not all
  // fit, the row steps down its fit ladder (bar-button.js fitSteps): the usage goes first, then the ticked files' pictures,
  // their count staying (choose.css). On a phone the switch stands in the files' place.
  const picked = mountPicked(store);
  /** What a click on a file does, one side of the switch: looks at it, or picks it. @param {boolean} on @param {string} icon @param {string} name */
  const side = (on, icon, name) => {
    const b = el(
      "button",
      { class: "tab", type: "button", "aria-label": name, title: name, "aria-pressed": String(on) },
      [el("span", { class: "fm-lbl" }, [name]), glyph(icon)],
    );
    b.addEventListener("click", () => store.set({ selmode: on }));
    return b;
  };
  const mode = el("div", { class: "tabs glass fm-mode", role: "group", "aria-label": CHOOSER.clicks }, [
    side(false, "eye", CHOOSER.view),
    side(true, "square-check", CHOOSER.select),
  ]);
  const go = byId("dock-bar");
  // The Library's usage, beside the ticked files while both fit whole; it is the first to give its room (fm-g1).
  const usage = el("div", { class: "framed fm-store fm-g1", id: "store" });
  go.before(picked, usage, mode);
  usage.hidden = true;
  // After the pill has drawn what is ticked: it may need the usage's room, or give it back.
  store.on(["sel", "tree"], () => fitSteps(top));
  // The dock's Select turns it on too.
  store.on(["selmode"], (s) => press(mode, /** @type {HTMLElement} */ (mode.children[s.selmode ? 1 : 0])));
  fit.add(top, () => fitSteps(top));
  store.set({ act: go });
  mountAround(store, host);
  // A member's own files are the library's rows, which then has to be in.
  const ids = mountOwnIds(() => {
    session.grow();
    if (!keeper()) void openLibrary();
  });
  const session = mountSession({ setView }, ids.of);
  // A file tapped twice while Select is on was meant to open: where that is switched is said, and shown.
  let tapped = { id: "", at: 0 };
  /** @type {Parameters<typeof toast>[0] | null} */
  let told = null;
  store.on(["selmode"], (s) => {
    if (!s.selmode && told) untoast(told);
  });
  files.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const row = target?.closest(".fm-row");
    const id = row instanceof HTMLElement && !target?.closest("button, input") ? (row.dataset.id ?? "") : "";
    const again = id !== "" && id === tapped.id && e.timeStamp - tapped.at < TWICE_MS;
    tapped = again ? { id: "", at: 0 } : { id, at: e.timeStamp };
    const s = store.get();
    if (!again || !choosing(s) || !s.selmode || s.tree?.byId.get(id)?.isFolder) return;
    if (told) untoast(told);
    told = {
      ...CHOOSER.selecting(s.layout === "phone"),
      tone: "warning",
      action: { label: CHOOSER.view, run: () => store.set({ selmode: false }) },
    };
    toast(told);
    if (!still()) mode.animate({ scale: [1, 1.08, 1, 1.08, 1] }, { duration: 700, easing: "ease-in-out" });
  });
  // On a phone the page's act stands in the dock's bar; wherever that has no place for it, it is the top row's again.
  store.on(["layout", "view", "moving", "tree", "selmode"], (s) => {
    picked.hidden = !front || s.layout === "phone";
    if (!go.isConnected) top.append(go);
    fitSteps(top);
  });
  /** What can be added is the page's to know, not the store's: the sidebar and the dock draw again when it changes. */
  let could = "";
  function offer() {
    const now = addsNow().join();
    if (now === could) return;
    could = now;
    const s = store.get();
    store.set({ shut: new Set(s.shut), docked: new Set(s.docked) });
  }

  /** The ticks as they last stood. @type {ReadonlySet<string>} */
  let had = new Set();
  // The pane previews the first ticked row until another is clicked, and goes with the last tick.
  store.on(["sel", "tree"], (s) => {
    if (!choosing(s)) return;
    const cleared = had.size > 0 && s.sel.size === 0;
    if (!s.tree || (!cleared && s.peek && s.tree.byId.get(s.peek)?.days === 0)) return;
    const peek = orderOf(s).find((id) => s.sel.has(id)) ?? null;
    if (peek !== s.peek) store.set({ peek });
  });

  /** A tap on one file that takes no tick: the menu of one this phone added (it has the reason), else why, in words. */
  store.on(["sel"], (s) => {
    if (!choosing(s)) return;
    const [id, more] = [...s.sel].filter((k) => !had.has(k));
    const it = id !== undefined && more === undefined ? s.tree?.byId.get(id) : undefined;
    if (!it || it.isFolder || tickable(it)) return;
    if (s.mine.has(it.id)) perform("more", it.id, host);
    else if (it.status === "ready") toast({ title: CHOOSER.noShow, body: it.name, named: true, tone: "warning" });
    else toast({ title: V.held, body: it.status === "failed" ? HELD : it.name, tone: "warning" });
  });
  // An upload's ring follows its share sent, in place.
  store.on(["sent", "tree"], (s) => paintUp(byId("list"), s.sent));

  // Ticking and looking send nothing, and a claim the server hears nothing on runs out under the person choosing: it is
  // told at most once a minute that they are (machine.ts nextDeadline).
  let toldAt = Date.now();
  const here = () => {
    // Off the chooser there is no claim left to renew.
    if (!front || Date.now() - toldAt < MINUTE_MS) return;
    toldAt = Date.now();
    void c.channel?.refresh();
  };
  store.on(["sel", "peek"], here);
  addEventListener("scroll", here, { capture: true, passive: true });

  const back = returning();
  /** What became of ticked files, by the one's name or how many. @param {string} title @param {readonly string[]} ids */
  function tellOf(title, ids) {
    const one = ids.length === 1 ? (store.get().tree?.byId.get(ids[0] ?? "")?.name ?? "") : "";
    toast({ title, body: one || `${ids.length} files`, named: !!one, tone: "warning" });
  }
  // The ticks are what Approve sends: the files among them that the server lists or holds staged, never a failed one.
  // A folder's own tick follows its files'. In Trash they rest.
  store.on(["sel", "tree"], (s) => {
    if (!choosing(s)) return;
    if (s.tree) {
      const { sel, lost } = back.take(s.tree, had, s.sel);
      store.set(followed(s.tree, sel));
      if (lost.length) tellOf(CHOOSER.later, lost);
    }
    had = store.get().sel;
    settle();
  });
  // How far the Library's uploads are is the act's to show while it waits for them.
  store.on(["batch"], (s) => {
    if (!c.coming?.n) return;
    c.coming = { n: c.coming.n, share: s.batch ?? 1 };
    render();
  });
  /** What is ticked, as Approve sends it, and what of it is still on its way. */
  function settle() {
    const s = store.get();
    const sel = ticksOf(s);
    const next = s.tree ? sendable(s.tree, sel) : [];
    const n = c.reload && s.tree ? unlisted(s.tree, sel).length : 0;
    if (next.join() === c.selected.join() && n === (c.coming?.n ?? 0)) return;
    c.selected = next;
    c.coming = { n, share: s.batch ?? 1 };
    render();
    if (n) void relist();
  }

  /** The library is still on its way. */
  let coming = false;
  /** The library was asked for: once, whichever list said that there is one. */
  let opened = false;
  /** The list is drawn anew, by whose it now is. */
  function redraw() {
    coming = false;
    could = "";
    fed = { entries: null, folders: null, adds: "" };
    session.grow();
    if (!front) return;
    offer();
    feed();
  }
  /** The member's own library in place of the pairing's list, or behind a session's: its read, its menus and all they do (own-library.js). */
  async function openLibrary() {
    if (opened) return;
    [opened, coming] = [true, true];
    const part = await import("./own-library.js").catch(() => null);
    await part?.start(api, store.behind, host, () => {
      /** The number of a read the pairing's list was asked for beside. */
      let listed = 0;
      c.reload = async (beside) => {
        if (beside) listed = store.behind.get().reads + 1;
        await host.load();
      };
      c.settled = settled;
      // Ticked before it came: the library names a file alone, the pairing with its version.
      const s = store.behind.get();
      store.behind.set({ bare: false, ...withTicks(s, new Set([...ticksOf(s)].map(idHere))) });
      // What a write changed may be presented as it now is: the pairing's list is read again, for every read but this first
      // and those it was asked for beside.
      const first = s.read;
      store.on(["read"], ({ read }) => {
        if (read !== first && read !== listed) void relist();
      });
      redraw();
    });
    if (coming) redraw();
  }
  const settled = () =>
    Promise.race([
      Promise.allSettled(host.writing ?? []),
      new Promise((/** @type {(over: void) => void} */ over) => setTimeout(over, WRITE_MS)),
    ]);

  /** The files added here that the phone's own library has: rows of its own, or in its Trash. @type {ReadonlySet<string>} */
  let shelved = new Set();
  /** What the pairing held when that library last read it. */
  let heldSig = "";
  const stagedSig = () => JSON.stringify(c.view?.staged);
  /** The files on their way, beside a library's own rows. @param {ReturnType<typeof addsNamed>} adds @param {number} now */
  function layBeside(adds, now) {
    beside.rows = feedOf({ entries: [], adds: adds.filter((a) => !shelved.has(idOf(a))), view: look() }, now).files;
  }
  /** @type {Promise<boolean> | null} */
  let keeping = null;
  /** The library a guest's phone keeps for its session, in place of the pairing's list; false where it did not come. */
  function openKept() {
    keeping ??= keep().then((is) => {
      if (is) return true;
      keeping = null;
      delete c.sessionLibrary;
      redraw();
      return false;
    });
    return keeping;
  }
  async function keep() {
    // On a page that comes back to it the list is drawn once, as what it is.
    coming = !store.get().tree;
    const [part, links] = await Promise.all([import("./session-library.js"), import("../library/ask-link.js")]).catch(
      () => [],
    );
    const prefs = () => {
      const { sort, trashSort, cols } = store.behind.get();
      return { sort, trashSort, cols };
    };
    // A demo's own files, which everyone's list has; a guest's has none.
    const catalog = () =>
      feedOf({ entries: c.files ?? [], folders: list.folders(), adds: [], view: look() }, Date.now());
    const lib = part?.openSessionLibrary(c, { store: tab, api, origin: location.origin, prefs, catalog });
    if (!lib || !links) return false;
    coming = true;
    c.sessionLibrary = lib;
    const meet = () => {
      shelved = new Set(addedRows(c).map(idOf).filter(lib.knows));
      layBeside(addsNamed(), Date.now());
    };
    meet();
    heldSig = stagedSig();
    const load = mountRead(api, store.behind);
    const is = await new Promise((/** @type {(is: boolean) => void} */ over) => {
      store.behind.on(["answer", "error"], (s) => {
        if (s.answer?.files || s.error) over(!s.error);
      });
    });
    if (!is) return false;
    meet();
    store.behind.on(["read"], meet);
    host.load = load;
    c.settled = settled;
    c.into = () => destOf(store.behind.get(), named);
    // The screen opens an https address of a public host alone; the sheet says so as it is typed.
    links.limit.also = (url) => {
      if (lib.takes(url)) return null;
      return url.startsWith("https://") ? CHOOSER.linkNotShown : CHOOSER.httpsOnly;
    };
    allowGuests(KEEPING, own);
    store.behind.set({ keeps: true });
    redraw();
    // Over a session that runs, its files' folders wait for which file each item is.
    if (!front) ids.sync(c.view);
    return true;
  }
  let relists = 0;
  /**
   * The pairing's list again. What is ticked, saved and still not in it can't be on a screen (an http link, say): its tick
   * goes, with the reason. An answer that did not come is asked for again while anything waits for it.
   */
  async function relist() {
    const { pid } = c;
    if (!front || !pid) return;
    const mine = ++relists;
    const landed = new Set(unlistedNow().filter((id) => store.get().tree?.byId.get(id)?.status !== "uploading"));
    const res = await askList();
    // Another code scanned meanwhile has its list by itself.
    if (!front || c.pid !== pid) return;
    if (res.ok) {
      c.files = res.files;
      c.preselected = res.preselected;
      if (mine === relists) letGo(landed);
      render();
      settle();
    }
    // Asked again for an answer that did not come, and for a file this one has as not converted yet.
    if (mine === relists && unlistedNow().some((id) => !res.ok || soon(id))) setTimeout(() => void relist(), REREAD_MS);
  }
  const unlistedNow = () => {
    const { tree } = store.get();
    return tree ? unlisted(tree, ticksOf(store.get())) : [];
  };
  /** @param {ReadonlySet<string>} landed */
  function letGo(landed) {
    const off = unlistedNow().filter((id) => landed.has(id) && !soon(id));
    const s = store.get();
    if (!off.length || !s.tree) return;
    const sel = new Set([...ticksOf(s)].filter((id) => !off.includes(id)));
    store.set(withTicks(s, sel));
    if (wasCut()) return void toast({ title: CHOOSER.noShow, body: CHOOSER.newest, tone: "warning" });
    tellOf(CHOOSER.noShow, off);
  }

  /** What the feed was last built from. */
  let fed = { entries: /** @type {unknown} */ (null), folders: /** @type {unknown} */ (null), adds: "" };
  let sentSig = "";
  /** The list has had its first ticks (a demo's deck, a live one's preselected); a new list (Disconnect) has them again. */
  let seeded = false;
  /** The staged ids this page has met, so one the owner unticked is never ticked again. */
  const met = new Set();

  /**
   * The ticks on a new tree: those whose rows are still there and `tickable` (a file on its way stays ticked, and holds
   * Approve), a new list's first ones, and each staged file the owner has not met.
   * @param {Tree} tree
   */
  function ticksOn(tree) {
    const was = store.get();
    // One the Library is sending is in no list yet, and stays ticked.
    const sent = (/** @type {string} */ id) => was.tree?.byId.get(id)?.status === "uploading";
    const sel = new Set([...ticksOf(was)].filter((id) => tickable(tree.byId.get(id)) || sent(id)));
    if (!seeded) {
      seeded = true;
      for (const id of firstTicks(tree)) sel.add(id);
    }
    for (const r of c.view?.staged ?? []) {
      // An interrupted file holds no tick, and gets one again once it is on its way.
      if (tree.byId.get(r.id)?.status === "failed") met.delete(r.id);
      else if (!met.has(r.id)) {
        met.add(r.id);
        sel.add(r.id);
      }
    }
    return sel;
  }

  let again = false;
  /**
   * While a listed file is preparing, the list is read again, so its row says when it no longer is; not for one held to the
   * next day. A member's library follows its own (library/upload.js), and each of its reads asks for this list.
   */
  function follow() {
    if (again || c.reload || !c.files?.some((e) => e.kind === "file" && e.preparing && !e.held)) return;
    again = true;
    setTimeout(() => void reread(), REREAD_MS);
  }
  async function reread() {
    const was = c.files;
    // Off the chooser nothing is read; the next feed starts it again.
    const res = !front || document.hidden || c.reload ? null : await askList();
    again = false;
    if (!front) return;
    // A list that changed meanwhile stands. Else each row takes its own news. None comes under the finger, and only a
    // preparing one that is no longer listed (its conversion failed) goes.
    if (res?.ok && was && c.files === was) {
      const news = new Map(res.files.map((e) => [e.id, e]));
      const next = was.flatMap((e) => {
        if (e.kind !== "file" || !e.preparing) return e;
        const now = news.get(e.id);
        return now?.kind === "file" && now.preparing && now.held === e.held ? e : (now ?? []);
      });
      if (next.length < was.length || next.some((e, i) => e !== was[i])) {
        c.files = next;
        render();
      }
    }
    follow();
  }

  /**
   * The files added here, as the list names them. An interrupted upload has no reason of its own: its row says the ⋯ menu's
   * words. One whose folder went meanwhile lands at the top.
   */
  function addsNamed() {
    const { tree } = store.behind.get();
    return addedRows(c).map((a) => ({
      ...a,
      ...(a.state === "paused" && { reason: addLine(a) }),
      ...(a.folderId && tree?.byId.get(a.folderId)?.days !== 0 && { folderId: "" }),
    }));
  }

  let restored = false;
  /** What this tab kept for the session before a reload: asked for once. */
  function restore() {
    if (restored || !keeper() || !tab.get(LIBRARY_KEY)) return;
    restored = true;
    void openKept();
  }
  /** The list's rows from the page's files, folders and adds, built again only when one of them changed. */
  function feed() {
    const adds = addsNamed();
    const sent = sentOf(adds);
    if (JSON.stringify(sent) !== sentSig) {
      sentSig = JSON.stringify(sent);
      store.set({ sent, batch: batchOf(adds) });
    }
    const entries = c.files;
    // No list yet, or a new one on its way: the skeleton.
    if (!entries) {
      seeded = false;
      // Once: the library's own read may be in before the list is, and stays.
      const drawn = fed.entries && store.get().tree;
      fed = { entries: null, folders: null, adds: "" };
      if (!drawn) return;
      back.forget();
      return store.set({ tree: null, loading: true, sel: new Set() });
    }
    follow();
    // A later list may be the first to say so, where nobody had answered whose files they are.
    if (c.library) void openLibrary();
    restore();
    // The library's own list comes once, as itself: until then the skeleton stands.
    if (coming) return;
    const lib = c.reload ?? c.sessionLibrary;
    // What the pairing holds changed: the phone's own library reads it, as no server tells it to.
    if (c.sessionLibrary && heldSig !== stagedSig()) {
      heldSig = stagedSig();
      void host.load();
    }
    // An add's share sent is `sent`'s, painted in place; a change in anything else redraws its row.
    const face = adds.map((a) => [
      ...[a.key, a.fileId, a.name, a.type, a.size, a.thumb, a.state, a.reason, a.retry],
      a.folderId,
    ]);
    const was = { entries, folders: list.folders(), adds: JSON.stringify(face) };
    if (was.entries === fed.entries && was.folders === fed.folders && was.adds === fed.adds) return;
    // The library draws itself: only what this phone stages beside it changes its rows here.
    const drawn = lib && fed.entries && fed.adds === was.adds;
    fed = was;
    // After the render this runs in: one from inside it is painted over by the older words, and Present stays "Uploading".
    if (drawn) return queueMicrotask(settle);
    const now = Date.now();
    const shown = lifted(entries, list.folders() ?? [], c.preselected ?? []);
    if (lib) layBeside(adds, now);
    const tree = build(lib ? store.get().answer : feedOf({ ...shown, adds, view: look() }, now), now);
    const mine = new Set(adds.map(idOf));
    const sel = ticksOn(tree);
    // A read that failed while the skeleton stood is no error of the rows drawn here.
    store.set({ tree, loading: false, error: null, now, mine, ...withTicks(store.get(), sel) });
  }

  /** What the bar at the top counts with no library behind the list: the account's, or a guest's own files of what one session holds. */
  function quotaNow() {
    if (c.info?.kind !== "guest") return c.quota;
    return c.view && { used: c.view.staged.reduce((n, r) => n + r.size, 0), total: c.view.sessionMaxBytes };
  }

  return function sync(on, add, v, over = false) {
    lift(over);
    learn();
    if (on) session.sync(null);
    front = on;
    app.classList.toggle("fm-app", on);
    top.classList.toggle("fm-top", on);
    main.hidden = on && !over;
    // The one list: over the session it stands in its own page, else in the app's.
    shell.hidden = !on && !v;
    if (!on && v) {
      if (shell.parentElement !== main) main.append(shell);
    } else if (shell.parentElement !== app) byId("dock").before(shell);
    const away = isAway(on);
    // What was drawn while away had nothing to offer.
    if (store.get().away && !away) could = "";
    if (!v) store.set({ away });
    // Presented: the choice is made, and what is ticked next is a new one, from the files where Trash was in view. A session's
    // list in front has ticks of its own.
    if (!on && runs()) {
      const was = store.behind.get();
      back.forget();
      if (was.view === "trash")
        store.behind.set({
          view: "files",
          folder: null,
          space: null,
          group: null,
          anchor: null,
          focus: null,
          multi: false,
        });
      if (was.view === "trash" || ticksOf(was).size)
        store.behind.set({ sel: new Set(), kept: null, ...(was.kept && { selmode: true }) });
    }
    mode.hidden = !on;
    // While it presents there is nothing left to select. A phone's bar holds the act itself, so it stays there.
    byId("dock").hidden = !on || (c.approving && store.get().layout !== "phone");
    picked.hidden = !on || store.get().layout === "phone";
    const lib = c.library || c.sessionLibrary;
    const quota = lib ? null : quotaNow();
    usage.hidden = !on || !(quota || lib);
    // The page's words stand over the list while choosing.
    const home = on ? files : main;
    if (flow.parentElement !== home) home.prepend(flow);
    if (on) {
      adding = add;
      offer();
      const was = store.get().answer?.quota;
      if (quota && (was?.used !== quota.used || was.limit !== quota.total))
        store.set({ answer: { quota: { used: quota.used, reserved: 0, limit: quota.total } } });
    }
    // Back alone (off the chooser) fits, which takes every step off.
    fitSteps(top);
    if (on) return feed();
    if (v) restore();
    session.sync(v);
    ids.sync(v);
  };
}
